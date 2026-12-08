import { Injectable } from '@nestjs/common';
import type { OvertimeEntry, Prisma, ShiftSwapRequest } from '@prisma/client';
import {
  DEFAULT_OVERTIME_POLICY,
  OVERTIME_KIND_LABELS,
  SHIFT_SWAP_STATUS_LABELS,
  averageWeeklyHours,
  defaultWorkingTime,
  longestConsecutiveRun,
  overtimeFor,
  overtimePolicySchema,
  shortRestCount,
  workingTimeSettingsSchema,
  workingTimeSeverity,
  zonedDateKey,
  type ComplianceItem,
  type CreateOptOutInput,
  type CreateShiftSwapInput,
  type DecideOvertimeInput,
  type DecideShiftSwapInput,
  type OvertimeKind,
  type OvertimeListDto,
  type OvertimePolicy,
  type OvertimeRow,
  type ShiftSwapRow,
  type ShiftSwapStatus,
  type WorkingTimeDto,
  type WorkingTimeSettings,
} from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { requireContext, type RequestContext } from '../../../core/context/request-context';
import { hasPerm } from '../../../core/auth/decorators';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../../core/http/errors';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { SettingsService } from '../../../core/settings/settings.service';
import { EventsService } from '../../../core/registry/events.service';
import { OrgService } from '../../../core/org/org.service';
import { currentRegion } from '../../../core/region/region-cache';
import { addDays, dateOf, fmtMinute, keyOf } from '../lib/time-utils';
import { AttendanceService } from './attendance.service';
import { PeriodLockService } from './period-lock.service';
import { PolicyService } from './policy.service';
import { CORRECTION_DECIDER_PERMS } from './regularization.service';

const OT_KEY = 'time.overtime';
const WT_KEY = 'time.workingTime';
export const SWAP_TAG = 'Shift swap';

/** Shift length minus its unpaid break, in minutes (crosses midnight when end < start). */
export function shiftWorkMinutes(s: { startMinute: number; endMinute: number; breakMinutes: number }): number {
  const span = (s.endMinute - s.startMinute + 1440) % 1440 || 1440;
  return Math.max(0, span - s.breakMinutes);
}

/**
 * Overtime, shift swaps and working-time monitoring. Approvals follow the reporting line with
 * the same rights as attendance corrections (delegation honoured; HR = attendance.manage).
 */
@Injectable()
export class WorkforceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly org: OrgService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly settings: SettingsService,
    private readonly events: EventsService,
    private readonly policies: PolicyService,
    private readonly attendance: AttendanceService,
    private readonly locks: PeriodLockService,
  ) {}

  private today() {
    return zonedDateKey(new Date());
  }

  private async names(ids: (string | null | undefined)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = list.length ? await this.prisma.employee.findMany({ where: { id: { in: list } }, select: { id: true, fullName: true } }) : [];
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }

  private async push(employeeIds: (string | null)[]) {
    for (const u of await this.notifications.usersForEmployees(employeeIds)) this.realtime.toUser(u, 'approvals.counts', {});
  }

  // ── Settings ─────────────────────────────────────────────────────────────

  overtimePolicy(): Promise<OvertimePolicy> {
    return this.settings.get(OT_KEY, DEFAULT_OVERTIME_POLICY);
  }

  async saveOvertimePolicy(input: OvertimePolicy): Promise<OvertimePolicy> {
    const v = overtimePolicySchema.parse(input);
    await this.settings.set(OT_KEY, v);
    await this.audit.record({ action: 'overtime.policy.updated', entity: 'Setting', entityId: OT_KEY, meta: v as any });
    return v;
  }

  workingTimeSettings(): Promise<WorkingTimeSettings> {
    return this.settings.get(WT_KEY, defaultWorkingTime(currentRegion()));
  }

  async saveWorkingTimeSettings(input: WorkingTimeSettings): Promise<WorkingTimeSettings> {
    const v = workingTimeSettingsSchema.parse(input);
    await this.settings.set(WT_KEY, v);
    await this.audit.record({ action: 'workingtime.settings.updated', entity: 'Setting', entityId: WT_KEY, meta: v as any });
    return v;
  }

  // ── Overtime ─────────────────────────────────────────────────────────────

  /**
   * Nightly, after days are finished: record overtime for `date` (tenant-local). Idempotent:
   * an entry already decided is never touched; a pending one is refreshed if the day changed.
   */
  async detectOvertime(date: string): Promise<number> {
    const p = await this.overtimePolicy();
    if (!p.enabled) return 0;
    const days = await this.prisma.attendanceDay.findMany({
      where: { date: dateOf(date), status: { in: ['PRESENT', 'HALF_DAY', 'WEEKLY_OFF_WORKED', 'HOLIDAY_WORKED'] }, workedMinutes: { gt: 0 } },
      select: { employeeId: true, status: true, workedMinutes: true, shiftId: true },
    });
    const shiftIds = [...new Set(days.map((d) => d.shiftId).filter((x): x is string => !!x))];
    const shifts = new Map((shiftIds.length ? await this.prisma.shift.findMany({ where: { id: { in: shiftIds } } }) : []).map((s) => [s.id, s]));
    let found = 0;
    for (const d of days) {
      const shift = d.shiftId ? shifts.get(d.shiftId) : null;
      const expected = shift ? shiftWorkMinutes(shift) : 480;
      const ot = overtimeFor({ status: d.status, workedMinutes: d.workedMinutes, expectedMinutes: expected }, p);
      const existing = await this.prisma.overtimeEntry.findUnique({ where: { employeeId_date: { employeeId: d.employeeId, date: dateOf(date) } } });
      if (existing && existing.status !== 'PENDING') continue;
      if (!ot) {
        if (existing) await this.prisma.overtimeEntry.delete({ where: { id: existing.id } });
        continue;
      }
      const emp = await this.prisma.employee.findUnique({ where: { id: d.employeeId }, select: { managerId: true } });
      const approver = (await this.org.approverUpChain(d.employeeId, emp?.managerId ?? null, CORRECTION_DECIDER_PERMS))?.id ?? null;
      const data = { kind: ot.kind, workedMinutes: d.workedMinutes, expectedMinutes: ot.kind === 'WORKDAY' ? expected : 0, overtimeMinutes: ot.minutes, approverEmployeeId: existing?.approverEmployeeId ?? approver };
      if (existing) await this.prisma.overtimeEntry.update({ where: { id: existing.id }, data });
      else {
        await this.prisma.overtimeEntry.create({ data: { employeeId: d.employeeId, date: dateOf(date), ...data } as any });
        found++;
      }
    }
    if (found) {
      const approvers = await this.prisma.overtimeEntry.findMany({ where: { date: dateOf(date), status: 'PENDING' }, select: { approverEmployeeId: true }, distinct: ['approverEmployeeId'] });
      for (const a of approvers) {
        const users = a.approverEmployeeId ? await this.notifications.usersForEmployees([a.approverEmployeeId]) : await this.notifications.usersWithPermission('attendance.manage');
        await this.notifications.notify({ userIds: users, type: 'overtime.found', title: 'Overtime to review', body: `Overtime from ${date} is waiting for your decision`, link: '/workforce?tab=team' });
      }
    }
    return found;
  }

  private overtimeScope(ctx: RequestContext): Prisma.OvertimeEntryWhereInput {
    const me = ctx.employeeId ?? '__none__';
    if (hasPerm(ctx, 'attendance.manage')) return { employeeId: { not: me } };
    return { approverEmployeeId: me, employeeId: { not: me } };
  }

  async myOvertime(month?: string): Promise<OvertimeListDto> {
    const employeeId = this.org.myEmployeeId();
    return this.overtimeList({ employeeId, ...monthWhere(month) });
  }

  async teamOvertime(status: string, month?: string): Promise<OvertimeListDto> {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'attendance.regularize.approve') && !hasPerm(ctx, 'attendance.manage')) throw forbidden();
    return this.overtimeList({ AND: [this.overtimeScope(ctx), status === 'ALL' ? {} : { status: status as any }, monthWhere(month)] });
  }

  private async overtimeList(where: Prisma.OvertimeEntryWhereInput): Promise<OvertimeListDto> {
    const rows = await this.prisma.overtimeEntry.findMany({ where, orderBy: { date: 'desc' }, take: 300 });
    return {
      rows: await this.overtimeRows(rows),
      pendingMinutes: rows.filter((r) => r.status === 'PENDING').reduce((s, r) => s + r.overtimeMinutes, 0),
      approvedMinutes: rows.filter((r) => r.status === 'APPROVED').reduce((s, r) => s + (r.approvedMinutes ?? r.overtimeMinutes), 0),
      policy: await this.overtimePolicy(),
    };
  }

  async noteOvertime(id: string, note: string): Promise<OvertimeRow> {
    const employeeId = this.org.myEmployeeId();
    const r = await this.prisma.overtimeEntry.findFirst({ where: { id, employeeId } });
    if (!r) throw notFound('Overtime');
    if (r.status !== 'PENDING') throw conflict('This overtime has already been decided', 'NOT_PENDING');
    const row = await this.prisma.overtimeEntry.update({ where: { id }, data: { employeeNote: note } });
    return (await this.overtimeRows([row]))[0]!;
  }

  async decideOvertime(id: string, input: DecideOvertimeInput): Promise<OvertimeRow> {
    const ctx = requireContext();
    const r = await this.prisma.overtimeEntry.findFirst({ where: { id } });
    if (!r) throw notFound('Overtime');
    if (r.employeeId === ctx.employeeId) throw forbidden("You can't approve your own overtime");
    if (!hasPerm(ctx, 'attendance.manage') && r.approverEmployeeId !== ctx.employeeId) throw forbidden('This overtime is not routed to you');
    if (input.approvedMinutes && input.approvedMinutes > r.overtimeMinutes) throw badRequest(`At most ${r.overtimeMinutes} minutes were worked over`, 'TOO_MANY_MINUTES');
    if (input.decision === 'REJECT' && !input.comment?.trim()) throw badRequest('Say why', 'COMMENT_REQUIRED', { fieldErrors: { comment: ['Required when rejecting'] } });
    if (await this.locks.isLocked(keyOf(r.date))) throw new AppError(409, 'PERIOD_LOCKED', 'This date is in a locked attendance period');
    const approved = input.decision === 'APPROVE' ? (input.approvedMinutes ?? r.overtimeMinutes) : null;
    const upd = await this.prisma.overtimeEntry.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', approvedMinutes: approved, decidedAt: new Date(), decidedByName: ctx.userName ?? null, decisionComment: input.comment ?? null },
    });
    if (!upd.count) throw conflict('This overtime was already decided', 'NOT_PENDING');
    await this.audit.record({ action: `overtime.${input.decision === 'APPROVE' ? 'approved' : 'rejected'}`, entity: 'OvertimeEntry', entityId: id, meta: { minutes: approved ?? r.overtimeMinutes } });
    if (approved) {
      const p = await this.overtimePolicy();
      // Payroll (leavepay) turns it into an earning when the policy pays overtime.
      if (p.payMode !== 'NONE') this.events.emit('overtime.approved', { entryId: id, employeeId: r.employeeId, date: keyOf(r.date), minutes: approved, kind: r.kind, policy: p });
    }
    const label = `${Math.floor((approved ?? r.overtimeMinutes) / 60)}h ${(approved ?? r.overtimeMinutes) % 60}m`;
    await this.notifications.notify({
      userIds: await this.notifications.usersForEmployees([r.employeeId]),
      type: `overtime.${input.decision.toLowerCase()}`,
      title: input.decision === 'APPROVE' ? `Overtime approved: ${label} on ${keyOf(r.date)}` : `Overtime not approved for ${keyOf(r.date)}`,
      body: input.comment ?? undefined,
      link: '/workforce',
    });
    await this.push([r.approverEmployeeId, ctx.employeeId ?? null]);
    return (await this.overtimeRows([(await this.prisma.overtimeEntry.findUnique({ where: { id } }))!]))[0]!;
  }

  async overtimePending(ctx: RequestContext): Promise<{ count: number; oldestAt: Date | null }> {
    if (!hasPerm(ctx, 'attendance.regularize.approve') && !hasPerm(ctx, 'attendance.manage')) return { count: 0, oldestAt: null };
    const where: Prisma.OvertimeEntryWhereInput = { AND: [this.overtimeScope(ctx), { status: 'PENDING' }] };
    const [count, oldest] = await Promise.all([this.prisma.overtimeEntry.count({ where }), this.prisma.overtimeEntry.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { createdAt: true } })]);
    return { count, oldestAt: oldest?.createdAt ?? null };
  }

  /** Delegation started: overtime and swaps waiting on `fromId` go to `toId` (if they may decide them; never their own). */
  async delegateAway(fromId: string, toId: string): Promise<number> {
    if (!(await this.org.canAct(toId, CORRECTION_DECIDER_PERMS))) return 0;
    const a = await this.prisma.overtimeEntry.updateMany({ where: { approverEmployeeId: fromId, status: 'PENDING', employeeId: { not: toId } }, data: { approverEmployeeId: toId } });
    const b = await this.prisma.shiftSwapRequest.updateMany({ where: { approverEmployeeId: fromId, status: 'PENDING_MANAGER', requesterId: { not: toId }, peerId: { not: toId } }, data: { approverEmployeeId: toId } });
    return a.count + b.count;
  }

  /** Delegation over: pending items on `toId` go back to whoever normal routing picks now. */
  async delegationEnded(_fromId: string, toId: string): Promise<number> {
    let moved = 0;
    const reroute = async (employeeId: string) => {
      const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { managerId: true } });
      return (await this.org.approverUpChain(employeeId, emp?.managerId ?? null, CORRECTION_DECIDER_PERMS))?.id ?? null;
    };
    for (const r of await this.prisma.overtimeEntry.findMany({ where: { approverEmployeeId: toId, status: 'PENDING' }, select: { id: true, employeeId: true } })) {
      const next = await reroute(r.employeeId);
      if (next === toId) continue;
      await this.prisma.overtimeEntry.update({ where: { id: r.id }, data: { approverEmployeeId: next } });
      moved++;
    }
    for (const r of await this.prisma.shiftSwapRequest.findMany({ where: { approverEmployeeId: toId, status: 'PENDING_MANAGER' }, select: { id: true, requesterId: true, peerId: true } })) {
      let next = await reroute(r.requesterId);
      if (next === r.peerId) next = null;
      if (next === toId) continue;
      await this.prisma.shiftSwapRequest.update({ where: { id: r.id }, data: { approverEmployeeId: next } });
      moved++;
    }
    return moved;
  }

  private async overtimeRows(list: OvertimeEntry[]): Promise<OvertimeRow[]> {
    const ctx = requireContext();
    const manage = hasPerm(ctx, 'attendance.manage');
    const names = await this.names(list.flatMap((r) => [r.employeeId, r.approverEmployeeId]));
    return list.map((r) => ({
      id: r.id,
      employeeId: r.employeeId,
      employeeName: names.get(r.employeeId) ?? 'Former employee',
      date: keyOf(r.date),
      kind: r.kind as OvertimeKind,
      kindLabel: OVERTIME_KIND_LABELS[r.kind as OvertimeKind] ?? r.kind,
      workedMinutes: r.workedMinutes,
      expectedMinutes: r.expectedMinutes,
      overtimeMinutes: r.overtimeMinutes,
      approvedMinutes: r.approvedMinutes,
      status: r.status,
      employeeNote: r.employeeNote,
      approverName: r.approverEmployeeId ? (names.get(r.approverEmployeeId) ?? null) : 'HR',
      decidedByName: r.decidedByName,
      decisionComment: r.decisionComment,
      canDecide: r.status === 'PENDING' && r.employeeId !== ctx.employeeId && (manage || r.approverEmployeeId === ctx.employeeId),
    }));
  }

  // ── Shift swaps ──────────────────────────────────────────────────────────

  async createSwap(input: CreateShiftSwapInput): Promise<ShiftSwapRow> {
    const me = this.org.myEmployeeId();
    if (input.peerEmployeeId === me) throw badRequest('Choose a colleague, not yourself', 'SWAP_SELF');
    if (input.date <= this.today()) throw badRequest('Swaps are for a future day', 'SWAP_PAST', { fieldErrors: { date: ['Choose a future day'] } });
    if (await this.locks.isLocked(input.date)) throw new AppError(409, 'PERIOD_LOCKED', 'This date is in a locked attendance period');
    const [a, b] = await Promise.all([me, input.peerEmployeeId].map((id) => this.prisma.employee.findUnique({ where: { id }, select: { id: true, fullName: true, shiftId: true, status: true, userId: true } })));
    if (!a || !b || b.status === 'EXITED') throw notFound('Colleague');
    const [sa, sb] = await Promise.all([this.policies.shiftFor(a, input.date), this.policies.shiftFor(b, input.date)]);
    if (!sa || !sb) throw badRequest('Both of you need a shift on that day', 'NO_SHIFT');
    if (sa.id === sb.id) throw badRequest(`You are both on ${sa.name} that day · nothing to swap`, 'SAME_SHIFT');
    const open = await this.prisma.shiftSwapRequest.findFirst({ where: { date: dateOf(input.date), status: { in: ['PENDING_PEER', 'PENDING_MANAGER'] }, OR: [{ requesterId: { in: [a.id, b.id] } }, { peerId: { in: [a.id, b.id] } }] } });
    if (open) throw conflict('One of you already has a swap request open for that day', 'SWAP_OPEN');
    const row = await this.prisma.shiftSwapRequest.create({ data: { requesterId: a.id, peerId: b.id, date: dateOf(input.date), requesterShiftId: sa.id, peerShiftId: sb.id, reason: input.reason ?? null } as any });
    await this.audit.record({ action: 'shiftswap.requested', entity: 'ShiftSwapRequest', entityId: row.id, meta: { peer: b.id, date: input.date } });
    await this.notifications.notify({
      userIds: b.userId ? [b.userId] : [],
      type: 'shiftswap.requested',
      title: `${a.fullName} asks to swap shifts on ${input.date}`,
      body: `You would work ${sa.name} (${fmtMinute(sa.startMinute)}–${fmtMinute(sa.endMinute)}) instead of ${sb.name}${input.reason ? ` · ${input.reason}` : ''}`,
      link: '/workforce?tab=swaps',
      from: a.fullName,
    });
    return (await this.swapRows([row]))[0]!;
  }

  async respondSwap(id: string, accept: boolean): Promise<ShiftSwapRow> {
    const me = this.org.myEmployeeId();
    const r = await this.prisma.shiftSwapRequest.findFirst({ where: { id, peerId: me } });
    if (!r) throw notFound('Swap request');
    if (r.status !== 'PENDING_PEER') throw conflict('This request is no longer waiting for you', 'NOT_PENDING');
    let approver: string | null = null;
    if (accept) {
      const req = await this.prisma.employee.findUnique({ where: { id: r.requesterId }, select: { managerId: true } });
      approver = (await this.org.approverUpChain(r.requesterId, req?.managerId ?? null, CORRECTION_DECIDER_PERMS))?.id ?? null;
      if (approver === me) approver = null; // the colleague can't approve their own swap → HR
    }
    await this.prisma.shiftSwapRequest.update({ where: { id }, data: { status: accept ? 'PENDING_MANAGER' : 'DECLINED', peerRespondedAt: new Date(), approverEmployeeId: approver } });
    await this.audit.record({ action: accept ? 'shiftswap.accepted' : 'shiftswap.declined_by_peer', entity: 'ShiftSwapRequest', entityId: id });
    const names = await this.names([r.requesterId, r.peerId]);
    await this.notifications.notify({ userIds: await this.notifications.usersForEmployees([r.requesterId]), type: 'shiftswap.peer', title: `${names.get(r.peerId)} ${accept ? 'agreed to' : 'declined'} your shift swap on ${keyOf(r.date)}`, body: accept ? 'Now waiting for approval' : undefined, link: '/workforce?tab=swaps' });
    if (accept) {
      const users = approver ? await this.notifications.usersForEmployees([approver]) : await this.notifications.usersWithPermission('attendance.manage');
      await this.notifications.notify({ userIds: users, type: 'shiftswap.approval', title: `Shift swap to approve: ${names.get(r.requesterId)} ↔ ${names.get(r.peerId)} on ${keyOf(r.date)}`, link: '/workforce?tab=swaps' });
      for (const u of users) this.realtime.toUser(u, 'approvals.counts', {});
    }
    return (await this.swapRows([(await this.prisma.shiftSwapRequest.findUnique({ where: { id } }))!]))[0]!;
  }

  async decideSwap(id: string, input: DecideShiftSwapInput): Promise<ShiftSwapRow> {
    const ctx = requireContext();
    const r = await this.prisma.shiftSwapRequest.findFirst({ where: { id } });
    if (!r) throw notFound('Swap request');
    if (r.requesterId === ctx.employeeId || r.peerId === ctx.employeeId) throw forbidden("You can't approve a swap you are part of");
    if (!hasPerm(ctx, 'attendance.manage') && r.approverEmployeeId !== ctx.employeeId) throw forbidden('This swap is not routed to you');
    if (r.status !== 'PENDING_MANAGER') throw conflict('This swap is not waiting for approval', 'NOT_PENDING');
    const date = keyOf(r.date);
    if (input.decision === 'APPROVE') {
      if (date <= this.today()) throw conflict('That day has started · the swap can no longer be applied', 'SWAP_PAST');
      if (await this.locks.isLocked(date)) throw new AppError(409, 'PERIOD_LOCKED', 'This date is in a locked attendance period');
    }
    const upd = await this.prisma.shiftSwapRequest.updateMany({ where: { id, status: 'PENDING_MANAGER' }, data: { status: input.decision === 'APPROVE' ? 'APPROVED' : 'DECLINED', decidedAt: new Date(), decidedByName: ctx.userName ?? null, decisionComment: input.comment ?? null } });
    if (!upd.count) throw conflict('This swap was decided in the meantime', 'NOT_PENDING');
    const names = await this.names([r.requesterId, r.peerId]);
    if (input.decision === 'APPROVE') {
      // One-day assignments win over the regular one for that date only (latest effectiveFrom).
      const tag = `${SWAP_TAG} · ${names.get(r.requesterId)} ↔ ${names.get(r.peerId)} · approved by ${ctx.userName ?? 'manager'}`.slice(0, 190);
      await this.prisma.shiftAssignment.createMany({
        data: [
          { tenantId: ctx.tenantId, employeeId: r.requesterId, shiftId: r.peerShiftId, effectiveFrom: r.date, effectiveTo: r.date, assignedByName: tag },
          { tenantId: ctx.tenantId, employeeId: r.peerId, shiftId: r.requesterShiftId, effectiveFrom: r.date, effectiveTo: r.date, assignedByName: tag },
        ],
      });
      await this.attendance.recomputeRange([r.requesterId, r.peerId], date, date).catch(() => 0);
    }
    await this.audit.record({ action: input.decision === 'APPROVE' ? 'shiftswap.approved' : 'shiftswap.declined', entity: 'ShiftSwapRequest', entityId: id, meta: { date } });
    await this.notifications.notify({
      userIds: await this.notifications.usersForEmployees([r.requesterId, r.peerId]),
      type: 'shiftswap.decided',
      title: `Shift swap on ${date} ${input.decision === 'APPROVE' ? 'approved' : 'declined'}: ${names.get(r.requesterId)} ↔ ${names.get(r.peerId)}`,
      body: input.comment ?? undefined,
      link: '/workforce?tab=swaps',
      email: true,
    });
    await this.push([r.approverEmployeeId, ctx.employeeId ?? null]);
    return (await this.swapRows([(await this.prisma.shiftSwapRequest.findUnique({ where: { id } }))!]))[0]!;
  }

  async cancelSwap(id: string): Promise<ShiftSwapRow> {
    const me = this.org.myEmployeeId();
    const r = await this.prisma.shiftSwapRequest.findFirst({ where: { id, requesterId: me } });
    if (!r) throw notFound('Swap request');
    const upd = await this.prisma.shiftSwapRequest.updateMany({ where: { id, status: { in: ['PENDING_PEER', 'PENDING_MANAGER'] } }, data: { status: 'CANCELLED' } });
    if (!upd.count) throw conflict('Only open requests can be cancelled', 'NOT_PENDING');
    await this.audit.record({ action: 'shiftswap.cancelled', entity: 'ShiftSwapRequest', entityId: id });
    await this.push([r.approverEmployeeId]);
    return (await this.swapRows([(await this.prisma.shiftSwapRequest.findUnique({ where: { id } }))!]))[0]!;
  }

  /** Mine (asked or asked of me) + those waiting for my approval (HR: all open). */
  async swaps(): Promise<ShiftSwapRow[]> {
    const ctx = requireContext();
    const me = ctx.employeeId ?? '__none__';
    const since = dateOf(addDays(this.today(), -60));
    const approverScope: Prisma.ShiftSwapRequestWhereInput[] = hasPerm(ctx, 'attendance.manage') ? [{ status: 'PENDING_MANAGER' }] : [{ approverEmployeeId: me }];
    const rows = await this.prisma.shiftSwapRequest.findMany({ where: { date: { gte: since }, OR: [{ requesterId: me }, { peerId: me }, ...approverScope] }, orderBy: { date: 'desc' }, take: 200 });
    return this.swapRows(rows);
  }

  async swapsPending(ctx: RequestContext): Promise<{ count: number; oldestAt: Date | null }> {
    const me = ctx.employeeId ?? '__none__';
    const manage = hasPerm(ctx, 'attendance.manage');
    const where: Prisma.ShiftSwapRequestWhereInput = {
      OR: [{ status: 'PENDING_PEER', peerId: me }, { status: 'PENDING_MANAGER', requesterId: { not: me }, peerId: { not: me }, ...(manage ? {} : { approverEmployeeId: me }) }],
    };
    const [count, oldest] = await Promise.all([this.prisma.shiftSwapRequest.count({ where }), this.prisma.shiftSwapRequest.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { createdAt: true } })]);
    return { count, oldestAt: oldest?.createdAt ?? null };
  }

  private async swapRows(list: ShiftSwapRequest[]): Promise<ShiftSwapRow[]> {
    const ctx = requireContext();
    const manage = hasPerm(ctx, 'attendance.manage');
    const names = await this.names(list.flatMap((r) => [r.requesterId, r.peerId, r.approverEmployeeId]));
    const shiftIds = [...new Set(list.flatMap((r) => [r.requesterShiftId, r.peerShiftId]))];
    const shifts = new Map((shiftIds.length ? await this.prisma.shift.findMany({ where: { id: { in: shiftIds } } }) : []).map((s) => [s.id, `${s.name} ${fmtMinute(s.startMinute)}–${fmtMinute(s.endMinute)}`]));
    return list.map((r) => {
      const status = r.status as ShiftSwapStatus;
      const party = r.requesterId === ctx.employeeId || r.peerId === ctx.employeeId;
      return {
        id: r.id,
        date: keyOf(r.date),
        requesterId: r.requesterId,
        requesterName: names.get(r.requesterId) ?? 'Former employee',
        requesterShift: shifts.get(r.requesterShiftId) ?? '—',
        peerId: r.peerId,
        peerName: names.get(r.peerId) ?? 'Former employee',
        peerShift: shifts.get(r.peerShiftId) ?? '—',
        reason: r.reason,
        status,
        statusLabel: SHIFT_SWAP_STATUS_LABELS[status],
        approverName: status === 'PENDING_MANAGER' || r.decidedByName ? (r.decidedByName ?? (r.approverEmployeeId ? (names.get(r.approverEmployeeId) ?? null) : 'HR')) : null,
        decisionComment: r.decisionComment,
        can: {
          respond: status === 'PENDING_PEER' && r.peerId === ctx.employeeId,
          decide: status === 'PENDING_MANAGER' && !party && (manage || r.approverEmployeeId === ctx.employeeId),
          cancel: (status === 'PENDING_PEER' || status === 'PENDING_MANAGER') && r.requesterId === ctx.employeeId,
        },
      };
    });
  }

  // ── Working time ─────────────────────────────────────────────────────────

  async workingTime(): Promise<WorkingTimeDto> {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'attendance.manage')) throw forbidden();
    const settings = await this.workingTimeSettings();
    const to = addDays(this.today(), -1);
    const from = addDays(to, -(settings.referenceWeeks * 7 - 1));
    const rows = settings.enabled ? await this.workingTimeRows(settings, from, to) : [];
    const optOuts = await this.prisma.workingTimeOptOut.findMany({ orderBy: { signedOn: 'desc' }, take: 300 });
    const names = await this.names(optOuts.map((o) => o.employeeId));
    return {
      settings,
      rows,
      optOuts: optOuts.map((o) => ({ id: o.id, employeeId: o.employeeId, employeeName: names.get(o.employeeId) ?? 'Former employee', signedOn: keyOf(o.signedOn), withdrawnOn: o.withdrawnOn ? keyOf(o.withdrawnOn) : null, note: o.note, fileId: o.fileId })),
      periodFrom: from,
      periodTo: to,
    };
  }

  private async workingTimeRows(settings: WorkingTimeSettings, from: string, to: string) {
    const days = await this.prisma.attendanceDay.findMany({
      where: { date: { gte: dateOf(from), lte: dateOf(to) }, workedMinutes: { gt: 0 } },
      select: { employeeId: true, date: true, workedMinutes: true, firstInAt: true, lastOutAt: true },
      orderBy: { date: 'asc' },
    });
    const optOuts = await this.prisma.workingTimeOptOut.findMany({ where: { signedOn: { lte: dateOf(to) }, OR: [{ withdrawnOn: null }, { withdrawnOn: { gt: dateOf(to) } }] }, select: { employeeId: true } });
    const opted = new Set(optOuts.map((o) => o.employeeId));
    const byEmp = new Map<string, typeof days>();
    for (const d of days) byEmp.set(d.employeeId, [...(byEmp.get(d.employeeId) ?? []), d]);
    const names = await this.names([...byEmp.keys()]);
    const recentFrom = addDays(to, -29);
    const out = [];
    for (const [employeeId, list] of byEmp) {
      const avg = averageWeeklyHours(list.map((d) => ({ date: keyOf(d.date), minutes: d.workedMinutes })), to, settings.referenceWeeks);
      const recent = list.filter((d) => keyOf(d.date) >= recentFrom);
      const spans = recent.filter((d) => d.firstInAt && d.lastOutAt).map((d) => ({ inAt: d.firstInAt!, outAt: d.lastOutAt! }));
      const r = { averageWeeklyHours: avg, optedOut: opted.has(employeeId), shortRests: shortRestCount(spans, settings.dailyRestHours), longestRun: longestConsecutiveRun(recent.map((d) => keyOf(d.date))) };
      const sev = workingTimeSeverity(r, settings);
      out.push({ employeeId, employeeName: names.get(employeeId) ?? 'Former employee', ...r, ...sev });
    }
    const rank = { overdue: 0, due: 1, ok: 2 } as const;
    return out.sort((a, b) => rank[a.severity] - rank[b.severity] || b.averageWeeklyHours - a.averageWeeklyHours);
  }

  async addOptOut(input: CreateOptOutInput) {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'attendance.manage')) throw forbidden();
    if (input.signedOn > this.today()) throw badRequest("The opt-out can't be signed in the future", 'OPTOUT_FUTURE');
    const active = await this.prisma.workingTimeOptOut.findFirst({ where: { employeeId: input.employeeId, withdrawnOn: null } });
    if (active) throw conflict('This employee already has an opt-out on file', 'OPTOUT_EXISTS');
    const row = await this.prisma.workingTimeOptOut.create({ data: { employeeId: input.employeeId, signedOn: dateOf(input.signedOn), fileId: input.fileId ?? null, note: input.note ?? null, recordedByName: ctx.userName ?? null } as any });
    await this.audit.record({ action: 'workingtime.optout.recorded', entity: 'WorkingTimeOptOut', entityId: row.id, meta: { employeeId: input.employeeId, signedOn: input.signedOn } });
    return { ok: true, id: row.id };
  }

  async withdrawOptOut(id: string, withdrawnOn: string) {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'attendance.manage')) throw forbidden();
    const r = await this.prisma.workingTimeOptOut.findFirst({ where: { id } });
    if (!r) throw notFound('Opt-out');
    if (r.withdrawnOn) throw conflict('Already withdrawn', 'OPTOUT_WITHDRAWN');
    if (withdrawnOn < keyOf(r.signedOn)) throw badRequest('Withdrawal must be on or after the signing date');
    await this.prisma.workingTimeOptOut.update({ where: { id }, data: { withdrawnOn: dateOf(withdrawnOn) } });
    await this.audit.record({ action: 'workingtime.optout.withdrawn', entity: 'WorkingTimeOptOut', entityId: id, meta: { withdrawnOn } });
    return { ok: true };
  }

  /** Compliance centre: working-time picture (HR only; when monitoring is on). */
  async complianceItems(ctx: RequestContext): Promise<ComplianceItem[]> {
    if (!hasPerm(ctx, 'attendance.manage') || !hasPerm(ctx, 'compliance.view')) return [];
    const s = await this.workingTimeSettings();
    if (!s.enabled) return [];
    const to = addDays(this.today(), -1);
    const rows = await this.workingTimeRows(s, addDays(to, -(s.referenceWeeks * 7 - 1)), to);
    const over = rows.filter((r) => r.severity === 'overdue');
    const close = rows.filter((r) => r.severity === 'due');
    const items: ComplianceItem[] = [];
    if (over.length) items.push({ key: 'wt-over', area: 'Working time', severity: 'overdue', title: `${over.length} ${over.length === 1 ? 'person is' : 'people are'} over the ${s.weeklyLimitHours} h weekly average without an opt-out`, detail: over.slice(0, 3).map((r) => `${r.employeeName} (${r.averageWeeklyHours} h)`).join(', '), count: over.length, dueDate: null, link: '/workforce?tab=working-time' });
    if (close.length) items.push({ key: 'wt-close', area: 'Working time', severity: 'due', title: `${close.length} ${close.length === 1 ? 'person needs' : 'people need'} a look: long hours, short rest or no day off`, detail: close.slice(0, 3).map((r) => r.employeeName).join(', '), count: close.length, dueDate: null, link: '/workforce?tab=working-time' });
    return items;
  }
}

function monthWhere(month?: string): Prisma.OvertimeEntryWhereInput {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return {};
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { date: { gte: dateOf(`${month}-01`), lt: dateOf(next) } };
}
