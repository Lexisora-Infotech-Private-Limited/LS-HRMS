import { Body, Controller, Get, Injectable, Logger, Param, Post, Put } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { ApprovalDelegation } from '@prisma/client';
import {
  APPROVER_PERMS,
  DEFAULT_APPROVAL_SLA,
  approvalSlaSettingsSchema,
  createDelegationSchema,
  delegationStatus,
  delegationWindowError,
  slaState,
  windowsOverlap,
  zonedDateKey,
  type ApprovalInboxDto,
  type ApprovalSlaSettings,
  type CreateDelegationInput,
  type DelegationDto,
} from '@lexisora/shared';
import { PrismaService } from '../prisma/prisma.service';
import { requireContext, runAsTenant } from '../context/request-context';
import { AppError, badRequest, conflict, forbidden, notFound } from '../http/errors';
import { hasPerm, RequirePerm } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../settings/settings.service';
import { ApprovalCountsService } from '../registry/registries';
import { tenantsForCron } from '../region/region-cache';
import { OrgService, canActWith, type ChainPerson } from './org.service';

/**
 * What each approval domain (leave, attendance corrections, timesheets, expenses…) does when a
 * delegation starts or ends. Domains register in onModuleInit; core never imports them.
 */
export type DelegationHandler = {
  /** Move pending items waiting on `fromId` to `toId`, only the kinds `toId` may decide and never the delegate's own requests. Returns how many moved. */
  reassign(fromId: string, toId: string): Promise<number>;
  /** The delegation from `fromId` to `toId` is over: send pending items on `toId` back to whoever normal routing picks now. Returns how many moved. */
  release(fromId: string, toId: string): Promise<number>;
};

const SLA_KEY = 'approvals.sla';
const dayOf = (k: string) => new Date(`${k}T00:00:00.000Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

const PERSON = { id: true, fullName: true, status: true, managerId: true, user: { select: { status: true, role: { select: { permissions: true } } } } } as const;

@Injectable()
export class DelegationService {
  private readonly log = new Logger('Delegation');
  private readonly handlers: { name: string; h: DelegationHandler }[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly settings: SettingsService,
    private readonly counts: ApprovalCountsService,
  ) {}

  register(name: string, h: DelegationHandler) {
    this.handlers.push({ name, h });
  }

  private today() {
    return zonedDateKey(new Date());
  }

  // ── Settings ─────────────────────────────────────────────────────────────

  sla(): Promise<ApprovalSlaSettings> {
    return this.settings.get(SLA_KEY, DEFAULT_APPROVAL_SLA);
  }

  async saveSla(input: ApprovalSlaSettings): Promise<ApprovalSlaSettings> {
    const v = approvalSlaSettingsSchema.parse(input);
    await this.settings.set(SLA_KEY, v);
    await this.audit.record({ action: 'approvals.sla.updated', entity: 'Setting', entityId: SLA_KEY, meta: v as any });
    return v;
  }

  // ── Delegations ──────────────────────────────────────────────────────────

  private async names(ids: string[]) {
    const rows = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, fullName: true } });
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }

  private async toDtos(rows: ApprovalDelegation[]): Promise<DelegationDto[]> {
    const ctx = requireContext();
    const manage = hasPerm(ctx, 'approvals.delegate.manage');
    const names = await this.names(rows.flatMap((r) => [r.fromEmployeeId, r.toEmployeeId]));
    const today = this.today();
    return rows.map((r) => {
      const status = delegationStatus({ startsOn: keyOf(r.startsOn), endsOn: keyOf(r.endsOn), revokedAt: r.revokedAt }, today);
      return {
        id: r.id,
        fromEmployeeId: r.fromEmployeeId,
        fromName: names.get(r.fromEmployeeId) ?? 'Former employee',
        toEmployeeId: r.toEmployeeId,
        toName: names.get(r.toEmployeeId) ?? 'Former employee',
        startsOn: keyOf(r.startsOn),
        endsOn: keyOf(r.endsOn),
        reason: r.reason,
        status,
        createdByName: r.createdByName,
        createdAt: r.createdAt.toISOString(),
        canRevoke: (status === 'ACTIVE' || status === 'SCHEDULED') && (manage || r.fromEmployeeId === ctx.employeeId),
      };
    });
  }

  /** Mine (given or received), plus every current one for HR. Ended ones: last 60 days. */
  async list(): Promise<DelegationDto[]> {
    const ctx = requireContext();
    const since = new Date(Date.now() - 60 * 86_400_000);
    const mine = ctx.employeeId ? { OR: [{ fromEmployeeId: ctx.employeeId }, { toEmployeeId: ctx.employeeId }] } : { id: '__none__' };
    const recent = { OR: [{ endsOn: { gte: since } }, { createdAt: { gte: since } }] };
    const where = hasPerm(ctx, 'approvals.delegate.manage') ? recent : { AND: [mine, recent] };
    const rows = await this.prisma.approvalDelegation.findMany({ where, orderBy: [{ startsOn: 'desc' }], take: 100 });
    return this.toDtos(rows);
  }

  async create(input: CreateDelegationInput): Promise<DelegationDto> {
    const ctx = requireContext();
    const i = createDelegationSchema.parse(input);
    const fromId = i.fromEmployeeId && i.fromEmployeeId !== ctx.employeeId ? i.fromEmployeeId : ctx.employeeId;
    if (!fromId) throw new AppError(400, 'NO_EMPLOYEE', 'Your account is not linked to an employee record');
    if (fromId !== ctx.employeeId && !hasPerm(ctx, 'approvals.delegate.manage')) throw forbidden('Only HR can set a delegation for someone else');
    if (fromId === i.toEmployeeId) throw badRequest('Choose someone other than the person who is away', 'DELEGATE_SELF', { fieldErrors: { toEmployeeId: ['Choose someone else'] } });
    const today = this.today();
    const err = delegationWindowError(i.startsOn, i.endsOn, today);
    if (err) throw badRequest(err, 'DELEGATION_WINDOW', { fieldErrors: { [err.includes('end') ? 'endsOn' : 'startsOn']: [err] } });

    const [from, to] = (await Promise.all([fromId, i.toEmployeeId].map((id) => this.prisma.employee.findUnique({ where: { id }, select: PERSON })))) as (ChainPerson | null)[];
    if (!from || from.status === 'EXITED') throw notFound('Employee');
    if (!to || !canActWith(to, APPROVER_PERMS)) {
      throw new AppError(422, 'DELEGATE_CANNOT_APPROVE', `${to?.fullName ?? 'This person'} can't approve requests. Choose a manager, lead or HR colleague`, { fieldErrors: { toEmployeeId: ['Has no approval rights'] } });
    }

    const window = { startsOn: i.startsOn, endsOn: i.endsOn };
    const live = await this.prisma.approvalDelegation.findMany({
      where: { revokedAt: null, endsOn: { gte: dayOf(today) }, OR: [{ fromEmployeeId: { in: [fromId, to.id] } }, { toEmployeeId: fromId }] },
    });
    for (const d of live) {
      const w = { startsOn: keyOf(d.startsOn), endsOn: keyOf(d.endsOn) };
      if (!windowsOverlap(window, w)) continue;
      if (d.fromEmployeeId === fromId) throw conflict(`${from.fullName} already has a delegation from ${w.startsOn} to ${w.endsOn} · cancel it first`, 'DELEGATION_OVERLAP');
      if (d.fromEmployeeId === to.id) throw conflict(`${to.fullName} is away during these dates (delegated from ${w.startsOn} to ${w.endsOn})`, 'DELEGATE_AWAY');
      throw conflict(`${from.fullName} is covering someone else's approvals during these dates`, 'DELEGATION_CHAIN');
    }

    const row = await this.prisma.approvalDelegation.create({
      data: { fromEmployeeId: fromId, toEmployeeId: to.id, startsOn: dayOf(i.startsOn), endsOn: dayOf(i.endsOn), reason: i.reason ?? null, createdByName: ctx.userName ?? null } as any,
    });
    await this.audit.record({ action: 'approvals.delegation.created', entity: 'ApprovalDelegation', entityId: row.id, meta: { from: fromId, to: to.id, startsOn: i.startsOn, endsOn: i.endsOn } });
    const users = await this.notifications.usersForEmployees([to.id, fromId === ctx.employeeId ? null : fromId]);
    await this.notifications.notify({
      userIds: users,
      type: 'approvals.delegated',
      title: `${to.fullName} approves for ${from.fullName} from ${i.startsOn} to ${i.endsOn}`,
      body: `Requests that would go to ${from.fullName} go to ${to.fullName} during these dates${i.reason ? ` · ${i.reason}` : ''}`,
      link: '/inbox',
      from: ctx.userName ?? undefined,
      email: true,
    });
    if (i.startsOn <= today) await this.activate(row);
    return (await this.toDtos([(await this.prisma.approvalDelegation.findUnique({ where: { id: row.id } }))!]))[0]!;
  }

  async revoke(id: string): Promise<DelegationDto> {
    const ctx = requireContext();
    const d = await this.prisma.approvalDelegation.findFirst({ where: { id } });
    if (!d) throw notFound('Delegation');
    if (d.fromEmployeeId !== ctx.employeeId && !hasPerm(ctx, 'approvals.delegate.manage')) throw forbidden('Only the person who is away, or HR, can cancel this');
    if (d.revokedAt || d.endedAt || keyOf(d.endsOn) < this.today()) throw conflict('This delegation has already ended', 'DELEGATION_ENDED');
    const upd = await this.prisma.approvalDelegation.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date(), revokedByName: ctx.userName ?? null } });
    if (!upd.count) throw conflict('This delegation was cancelled in the meantime', 'DELEGATION_ENDED');
    await this.audit.record({ action: 'approvals.delegation.revoked', entity: 'ApprovalDelegation', entityId: id });
    await this.end({ ...d, revokedAt: new Date() }, 'cancelled');
    return (await this.toDtos([(await this.prisma.approvalDelegation.findUnique({ where: { id } }))!]))[0]!;
  }

  /** Start day reached: move the away person's pending items to the delegate. */
  private async activate(d: ApprovalDelegation): Promise<number> {
    const claimed = await this.prisma.approvalDelegation.updateMany({ where: { id: d.id, activatedAt: null, revokedAt: null }, data: { activatedAt: new Date() } });
    if (!claimed.count) return 0;
    let moved = 0;
    for (const { name, h } of this.handlers) {
      try {
        moved += await h.reassign(d.fromEmployeeId, d.toEmployeeId);
      } catch (e) {
        this.log.error(`${name} reassign failed for delegation ${d.id}: ${(e as Error).message}`);
      }
    }
    await this.audit.record({ action: 'approvals.delegation.started', entity: 'ApprovalDelegation', entityId: d.id, meta: { moved } });
    await this.pushCounts([d.fromEmployeeId, d.toEmployeeId]);
    return moved;
  }

  /** Over (end passed or cancelled): what the delegate hasn't decided goes back. */
  private async end(d: ApprovalDelegation, why: 'ended' | 'cancelled'): Promise<number> {
    const claimed = await this.prisma.approvalDelegation.updateMany({ where: { id: d.id, endedAt: null }, data: { endedAt: new Date() } });
    if (!claimed.count) return 0;
    let moved = 0;
    if (d.activatedAt || why === 'cancelled') {
      for (const { name, h } of this.handlers) {
        try {
          moved += await h.release(d.fromEmployeeId, d.toEmployeeId);
        } catch (e) {
          this.log.error(`${name} release failed for delegation ${d.id}: ${(e as Error).message}`);
        }
      }
    }
    const names = await this.names([d.fromEmployeeId, d.toEmployeeId]);
    const users = await this.notifications.usersForEmployees([d.fromEmployeeId, d.toEmployeeId]);
    await this.notifications.notify({
      userIds: users,
      type: 'approvals.delegation.ended',
      title: `Delegation ${why}: ${names.get(d.toEmployeeId) ?? 'the delegate'} no longer approves for ${names.get(d.fromEmployeeId) ?? 'their colleague'}`,
      body: moved ? `${moved} pending request${moved === 1 ? '' : 's'} moved back to the usual approver` : undefined,
      link: '/inbox',
    });
    await this.audit.record({ action: 'approvals.delegation.ended', entity: 'ApprovalDelegation', entityId: d.id, meta: { why, moved } });
    await this.pushCounts([d.fromEmployeeId, d.toEmployeeId]);
    return moved;
  }

  private async pushCounts(employeeIds: string[]) {
    for (const u of await this.notifications.usersForEmployees(employeeIds)) this.realtime.toUser(u, 'approvals.counts', {});
  }

  /** Daily (and safe any time): start today's delegations, finish the ones that ended yesterday. */
  async sweep(today = this.today()): Promise<{ started: number; ended: number }> {
    const due = await this.prisma.approvalDelegation.findMany({ where: { activatedAt: null, revokedAt: null, startsOn: { lte: dayOf(today) }, endsOn: { gte: dayOf(today) } } });
    for (const d of due) await this.activate(d);
    const over = await this.prisma.approvalDelegation.findMany({ where: { endedAt: null, revokedAt: null, endsOn: { lt: dayOf(today) } } });
    for (const d of over) await this.end(d, 'ended');
    return { started: due.length, ended: over.length };
  }

  /** 00:05 tenant-local: delegations start and end at the day boundary. */
  @Cron('5 0 * * *', { timeZone: 'Asia/Kolkata' })
  async sweepAll() {
    const tenants = tenantsForCron(await this.prisma.raw.tenant.findMany({ select: { id: true } }));
    for (const t of tenants) {
      try {
        await runAsTenant(t.id, async () => {
          const r = await this.sweep();
          if (r.started || r.ended) this.log.log(`tenant ${t.id}: ${r.started} delegation(s) started, ${r.ended} ended`);
        });
      } catch (e) {
        this.log.error(`tenant ${t.id}: ${(e as Error).message}`);
      }
    }
  }

  // ── Inbox ────────────────────────────────────────────────────────────────

  async inbox(): Promise<ApprovalInboxDto> {
    const ctx = requireContext();
    const [counts, sla, all] = await Promise.all([this.counts.counts(), this.sla(), this.list()]);
    const now = new Date();
    const rows = counts
      .filter((c) => c.count > 0)
      .map((c) => {
        const oldestAt = c.oldestAt ? new Date(c.oldestAt).toISOString() : null;
        return { key: c.key, label: c.label, count: c.count, link: c.link, oldestAt, sla: slaState(oldestAt, now, sla.slaHours) };
      })
      .sort((a, b) => (a.oldestAt ?? '9999').localeCompare(b.oldestAt ?? '9999'));
    const delegations = all.filter((d) => (d.status === 'ACTIVE' || d.status === 'SCHEDULED') && (d.fromEmployeeId === ctx.employeeId || d.toEmployeeId === ctx.employeeId || hasPerm(ctx, 'approvals.delegate.manage')));
    return {
      rows,
      total: rows.reduce((s, r) => s + r.count, 0),
      late: rows.filter((r) => r.sla === 'late').reduce((s, r) => s + r.count, 0),
      sla,
      delegations,
      canManageDelegations: hasPerm(ctx, 'approvals.delegate.manage'),
    };
  }
}

@Controller()
export class DelegationController {
  constructor(private readonly svc: DelegationService) {}

  @Get('approvals/inbox')
  inbox() {
    return this.svc.inbox();
  }

  @Get('approvals/sla')
  sla() {
    return this.svc.sla();
  }

  @Put('approvals/sla')
  @RequirePerm('approvals.delegate.manage')
  saveSla(@Body(new ZodPipe(approvalSlaSettingsSchema)) dto: ApprovalSlaSettings) {
    return this.svc.saveSla(dto);
  }

  @Get('delegations')
  list() {
    return this.svc.list();
  }

  @Post('delegations')
  create(@Body(new ZodPipe(createDelegationSchema)) dto: CreateDelegationInput) {
    return this.svc.create(dto);
  }

  @Post('delegations/:id/revoke')
  revoke(@Param('id') id: string) {
    return this.svc.revoke(id);
  }
}
