import { Injectable } from '@nestjs/common';
import type { TimesheetApprovalStep } from '@prisma/client';
import { TIMESHEET_STATUS_LABEL, type ApprovalDetail, type ApprovalList, type ApprovalRow, type ApproveStepInput, type ReviewItem, type ScreenshotThumb, type TimesheetStatusKey } from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { EventsService } from '../../../core/registry/events.service';
import { hasPerm } from '../../../core/auth/decorators';
import { requireContext, type RequestContext } from '../../../core/context/request-context';
import { AppError, forbidden, notFound } from '../../../core/http/errors';
import { CrossReader } from '../cross';
import { claimsInStepScope } from '../lib/timesheet-calc';
import { dayLabel, hm, istHm, keyOf, weekLabel } from '../lib/time-utils';
import { PolicyService } from './policy.service';
import { RegularizationService } from './regularization.service';
import { TIMESHEET_L2_PERMS, TimesheetService } from './timesheet.service';
import { OrgService } from '../../../core/org/org.service';

/** What each timesheet approval level needs (delegation hands over only what the delegate may decide). */
const LEVEL_PERMS: Record<number, readonly string[]> = { 1: ['timesheet.approve.l1'], 2: TIMESHEET_L2_PERMS };

const SHOTS_PAGE = 24;

export function isApprovalAdmin(ctx: RequestContext): boolean {
  return ctx.permissions.has('*') || ctx.roleKey === 'admin';
}

/** Timesheet approvals (spec-time K): L1 per project lead, L2 reporting manager. */
@Injectable()
export class ApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sheets: TimesheetService,
    private readonly policies: PolicyService,
    private readonly regs: RegularizationService,
    private readonly cross: CrossReader,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly events: EventsService,
    private readonly org: OrgService,
  ) {}

  private stepScope(ctx: RequestContext, level?: number) {
    const where: any = { ...(level ? { level } : {}) };
    if (!isApprovalAdmin(ctx)) where.approverEmployeeId = ctx.employeeId ?? '__none__';
    return where;
  }

  /** Distinct timesheets waiting on the viewer (dashboard count). */
  async pendingCounts(ctx: RequestContext) {
    const own = ctx.employeeId ? { timesheet: { employeeId: { not: ctx.employeeId } } } : {};
    const [l1, l2] = await Promise.all([
      this.prisma.timesheetApprovalStep.count({ where: { ...this.stepScope(ctx, 1), status: 'PENDING', ...own } }),
      this.prisma.timesheetApprovalStep.count({ where: { ...this.stepScope(ctx, 2), status: 'PENDING', ...own } }),
    ]);
    return { l1, l2 };
  }

  /** When the longest-waiting step routed to the viewer was created (inbox ageing). */
  async pendingOldest(ctx: RequestContext): Promise<Date | null> {
    const own = ctx.employeeId ? { timesheet: { employeeId: { not: ctx.employeeId } } } : {};
    const s = await this.prisma.timesheetApprovalStep.findFirst({ where: { ...this.stepScope(ctx), status: 'PENDING', ...own }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return s?.createdAt ?? null;
  }

  /** Delegation started: steps waiting on `fromId` go to `toId`, per level only if `toId` may approve that level; never their own timesheet. */
  async delegateAway(fromId: string, toId: string): Promise<number> {
    let moved = 0;
    for (const level of [1, 2]) {
      if (!(await this.org.canAct(toId, LEVEL_PERMS[level]!))) continue;
      const upd = await this.prisma.timesheetApprovalStep.updateMany({ where: { approverEmployeeId: fromId, status: 'PENDING', level, timesheet: { employeeId: { not: toId } } }, data: { approverEmployeeId: toId } });
      moved += upd.count;
    }
    return moved;
  }

  /**
   * Delegation over: pending steps with `toId` go back to the project lead (L1) or the first
   * reporting-line approver (L2), when that is someone else. Escalated steps stay.
   */
  async delegationEnded(_fromId: string, toId: string): Promise<number> {
    const steps = await this.prisma.timesheetApprovalStep.findMany({ where: { approverEmployeeId: toId, status: 'PENDING', escalatedAt: null }, include: { timesheet: { select: { employeeId: true } } } });
    let moved = 0;
    for (const s of steps) {
      const owner = s.timesheet.employeeId;
      let natural: string | null = null;
      if (s.level === 1 && s.projectId) {
        natural = (await this.cross.projectMap([s.projectId])).get(s.projectId)?.leadEmployeeId ?? null;
        if (natural && !(await this.org.canAct(natural, LEVEL_PERMS[1]!))) natural = null;
      } else if (s.level === 2) {
        const emp = await this.prisma.employee.findUnique({ where: { id: owner }, select: { managerId: true } });
        natural = (await this.org.approverUpChain(owner, emp?.managerId ?? null, LEVEL_PERMS[2]!))?.id ?? null;
      }
      if (!natural || natural === toId || natural === owner) continue;
      await this.prisma.timesheetApprovalStep.update({ where: { id: s.id }, data: { approverEmployeeId: natural } });
      moved++;
    }
    return moved;
  }

  async list(level: number, status: string): Promise<ApprovalList> {
    const ctx = requireContext();
    const where: any = { ...this.stepScope(ctx, level) };
    if (status === 'PENDING') where.status = 'PENDING';
    else if (status === 'APPROVED') where.status = 'APPROVED';
    else if (status === 'RETURNED') where.status = 'RETURNED';
    else where.status = { in: ['PENDING', 'APPROVED', 'RETURNED'] };
    if (ctx.employeeId) where.timesheet = { employeeId: { not: ctx.employeeId } };
    const steps = await this.prisma.timesheetApprovalStep.findMany({ where, include: { timesheet: true }, orderBy: [{ createdAt: 'asc' }], take: 200 });
    const empIds = [...new Set(steps.map((s) => s.timesheet.employeeId))];
    const names = new Map((await this.prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, fullName: true } })).map((e) => [e.id, e.fullName]));
    const projects = await this.cross.projectMap(steps.map((s) => s.projectId).filter((x): x is string => !!x));
    const items: ApprovalRow[] = [];
    for (const s of steps) {
      const t = s.timesheet;
      const from = keyOf(t.weekStart);
      const to = keyOf(t.weekEnd);
      const flags = await this.flagCount(s);
      const st = t.status as TimesheetStatusKey;
      items.push({
        stepId: s.id,
        timesheetId: t.id,
        level: s.level,
        employeeId: t.employeeId,
        name: names.get(t.employeeId) ?? '—',
        week: weekLabel(from, to, true),
        weekStart: from,
        workedMinutes: t.totalMinutes,
        idleMinutes: t.idleMinutes,
        hours: hm(t.totalMinutes),
        idle: hm(t.idleMinutes),
        shots: t.screenshotCount,
        flags,
        status: st,
        statusLabel: s.status === 'RETURNED' ? 'Sent back' : TIMESHEET_STATUS_LABEL[st],
        stepStatus: s.status,
        projectName: s.projectId ? (projects.get(s.projectId)?.name ?? null) : null,
        pendingMinutes: t.pendingMinutes,
      });
    }
    const counts = await this.pendingCounts(ctx);
    const canCorrections = hasPerm(ctx, 'attendance.regularize.approve') || hasPerm(ctx, 'attendance.manage');
    return {
      items,
      counts: { ...counts, corrections: canCorrections ? await this.regs.pendingCount(ctx) : 0 },
      canL1: hasPerm(ctx, 'timesheet.approve.l1'),
      canL2: hasPerm(ctx, 'timesheet.approve.l2'),
      canCorrections,
      isAdmin: isApprovalAdmin(ctx),
    };
  }

  /** "To review" on a row: the items the step's detail lists as pending — a Project Lead's own project only. */
  private async flagCount(s: TimesheetApprovalStep & { timesheet: { id: string; employeeId: string; weekStart: Date; weekEnd: Date } }) {
    const scopeProjectId = s.level === 1 ? s.projectId : undefined;
    const ohWhere: any = { timesheetId: s.timesheetId, reviewStatus: 'PENDING_PL', ...(scopeProjectId !== undefined ? { projectId: scopeProjectId } : {}) };
    // Manual increases sit on cells; an L1 step counts only cells of its project's rows (as detail shows).
    const scopedCells =
      scopeProjectId !== undefined ? (await this.prisma.timesheetCell.findMany({ where: { line: { timesheetId: s.timesheetId, projectId: scopeProjectId } }, select: { id: true } })).map((c) => c.id) : null;
    const [oh, adj] = await Promise.all([
      this.prisma.outsideHoursEntry.count({ where: ohWhere }),
      this.prisma.timesheetAdjustment.count({ where: { timesheetId: s.timesheetId, kind: 'MANUAL_INCREASE', reviewStatus: 'PENDING_PL', ...(scopedCells ? { cellId: { in: scopedCells } } : {}) } }),
    ]);
    const claims = (await this.cross.idleClaims(s.timesheet.employeeId, keyOf(s.timesheet.weekStart), keyOf(s.timesheet.weekEnd))).filter((c) => c.status === 'PENDING');
    const tasks = scopeProjectId !== undefined ? await this.cross.taskMap(claims.map((c) => c.taskId).filter((x): x is string => !!x)) : new Map();
    const pending = claimsInStepScope(claims, (id) => tasks.get(id)?.projectId, scopeProjectId);
    const decided = pending.length ? await this.prisma.timesheetItemDecision.count({ where: { itemType: 'IDLE_CLAIM', refId: { in: pending.map((c) => c.id) } } }) : 0;
    return oh + adj + pending.length - decided;
  }

  private async loadStep(stepId: string) {
    const ctx = requireContext();
    const step = await this.prisma.timesheetApprovalStep.findFirst({ where: { id: stepId }, include: { timesheet: true } });
    if (!step) throw notFound('Approval step');
    const admin = isApprovalAdmin(ctx);
    if (!admin && step.approverEmployeeId !== ctx.employeeId) throw forbidden('This timesheet is not routed to you');
    return { ctx, step, admin };
  }

  async detail(stepId: string, q: { page?: number; date?: string; taskKey?: string }): Promise<ApprovalDetail> {
    const { ctx, step, admin } = await this.loadStep(stepId);
    const t = step.timesheet;
    const from = keyOf(t.weekStart);
    const to = keyOf(t.weekEnd);
    const scopeProjectId = step.level === 1 ? step.projectId : undefined;
    const week = await this.sheets.weekDto(t.id, { owner: false, ...(scopeProjectId !== undefined ? { scopeProjectId } : {}) });
    const full = await this.sheets.load(t.id);
    const scopedLines = full.lines.filter((l) => scopeProjectId === undefined || l.projectId === scopeProjectId);
    const otherProjectsMinutes = scopeProjectId === undefined ? 0 : full.lines.filter((l) => l.projectId !== scopeProjectId).reduce((s, l) => s + l.cells.reduce((a, c) => a + c.finalMinutes, 0), 0);
    const taskIds = scopedLines.map((l) => l.taskId).filter((x): x is string => !!x);
    const tasks = await this.cross.taskMap([...taskIds, ...full.lines.map((l) => l.taskId).filter((x): x is string => !!x)]);

    // items needing review
    const items: ReviewItem[] = [];
    const oh = await this.prisma.outsideHoursEntry.findMany({ where: { timesheetId: t.id, ...(scopeProjectId !== undefined ? { projectId: scopeProjectId } : {}) }, orderBy: { date: 'asc' } });
    for (const o of oh) {
      const d = keyOf(o.date);
      items.push({ type: 'OUTSIDE_HOURS', id: o.id, date: d, dateLabel: `${dayLabel(d)} · ${istHm(o.startAt)}–${istHm(o.endAt)}`, minutes: o.minutes, task: o.taskText, reason: o.reason, status: o.reviewStatus === 'PENDING_PL' ? 'PENDING' : o.reviewStatus });
    }
    const cellIds = new Map(scopedLines.flatMap((l) => l.cells.map((c) => [c.id, { line: l, date: keyOf(c.date) }] as const)));
    const adjs = await this.prisma.timesheetAdjustment.findMany({ where: { timesheetId: t.id, kind: 'MANUAL_INCREASE', reviewStatus: { in: ['PENDING_PL', 'ACCEPTED', 'REJECTED'] } }, orderBy: { createdAt: 'asc' } });
    for (const a of adjs) {
      const c = cellIds.get(a.cellId);
      if (!c) continue;
      items.push({ type: 'MANUAL_INCREASE', id: a.id, date: c.date, dateLabel: dayLabel(c.date), minutes: a.deltaMinutes, task: c.line.label, reason: a.reason, status: a.reviewStatus === 'PENDING_PL' ? 'PENDING' : a.reviewStatus });
    }
    const claims = await this.cross.idleClaims(t.employeeId, from, to);
    const claimDecisions = new Map(
      claims.length ? (await this.prisma.timesheetItemDecision.findMany({ where: { itemType: 'IDLE_CLAIM', refId: { in: claims.map((c) => c.id) } }, select: { refId: true, decision: true } })).map((d) => [d.refId, d.decision] as const) : [],
    );
    for (const c of claimsInStepScope(claims, (id) => tasks.get(id)?.projectId, scopeProjectId)) {
      const d = keyOf(c.workDate);
      // "Mark as idle" + reason (tracker 1.5.7+) vs "I was working": same review, labelled apart for the approver.
      const idleReason = c.claimType === 'IDLE';
      items.push({ type: 'IDLE_AS_WORK', id: c.id, date: d, dateLabel: `${dayLabel(d)} · ${istHm(c.startAt)}–${istHm(c.endAt)}`, minutes: c.minutes, task: (c.taskId && tasks.get(c.taskId)?.key) || (idleReason ? 'Idle · reason given' : 'Idle marked as work'), reason: idleReason ? `Idle · ${c.note ?? 'no reason'}` : c.note ?? '', status: claimDecisions.get(c.id) ?? c.status });
    }

    // screenshots mapped to tasks
    const scopeTaskIds = scopeProjectId !== undefined ? taskIds : undefined;
    const keyToId = new Map([...tasks.values()].map((x) => [x.key, x.id]));
    const filterTask = q.taskKey ? keyToId.get(q.taskKey) : undefined;
    const taskFilter = filterTask ? [filterTask] : scopeTaskIds;
    const page = Math.max(1, q.page ?? 1);
    const [total, shots, all] = await Promise.all([
      this.cross.screenshotCount(t.employeeId, from, to, { taskIds: taskFilter, date: q.date }),
      this.cross.screenshots(t.employeeId, from, to, { taskIds: taskFilter, date: q.date, skip: (page - 1) * SHOTS_PAGE, take: SHOTS_PAGE }),
      this.cross.screenshots(t.employeeId, from, to, { taskIds: scopeTaskIds }),
    ]);
    const byTaskMap = new Map<string, number>();
    const dayset = new Set<string>();
    for (const s of all) {
      const k = (s.taskId && tasks.get(s.taskId)?.key) || 'Untagged';
      byTaskMap.set(k, (byTaskMap.get(k) ?? 0) + 1);
      dayset.add(keyOf(s.workDate));
    }
    const thumbs: ScreenshotThumb[] = shots.map((s) => ({ id: s.id, capturedAt: s.capturedAt.toISOString(), time: istHm(s.capturedAt)!, taskKey: (s.taskId && tasks.get(s.taskId)?.key) || '—', fileId: s.thumbFileId ?? s.fileId, blurred: s.blurred }));

    const events = await this.prisma.timesheetEvent.findMany({ where: { timesheetId: t.id }, orderBy: { at: 'desc' }, take: 30 });
    const approver = await this.prisma.employee.findFirst({ where: { id: step.approverEmployeeId }, select: { fullName: true } });
    const projectName = step.projectId ? ((await this.cross.projects([step.projectId]))[0]?.name ?? null) : null;
    const workedMin = week.totals.worked;
    return {
      step: { id: step.id, level: step.level, status: step.status, projectId: step.projectId, projectName, approverName: approver?.fullName ?? null },
      timesheet: week,
      kpis: { worked: hm(scopeProjectId !== undefined ? workedMin : t.totalMinutes), idle: hm(t.idleMinutes), shots: scopeProjectId !== undefined ? all.length : t.screenshotCount || all.length },
      otherProjectsMinutes,
      items,
      screenshots: { total, page, pageSize: SHOTS_PAGE, items: thumbs, byTask: [...byTaskMap.entries()].map(([taskKey, count]) => ({ taskKey, count })).sort((a, b) => b.count - a.count), days: [...dayset].sort() },
      history: events.map((e) => ({ type: e.type, actor: e.actorName, level: e.level, comment: e.comment, at: e.at.toISOString() })),
      lateDataBanner: t.hasLateData ? 'New tracker data arrived after submission · totals shown are from the submitted snapshot' : null,
      canAct: step.status === 'PENDING' && (admin || step.approverEmployeeId === ctx.employeeId) && t.employeeId !== ctx.employeeId,
    };
  }

  /**
   * Accept / reject outside-hours entries, manual increases and idle claims (default: accept what
   * waits in scope). Accepted time starts counting in the sheet's totals; rejected time drops.
   */
  private applyDecisions(step: TimesheetApprovalStep, decisions: ApproveStepInput['decisions'], actor: string) {
    return this.sheets.applyReview(step.timesheetId, step.level === 1 ? { projectId: step.projectId } : {}, decisions, actor);
  }

  /** Accept/reject one outside-hours entry, manual increase or idle claim right away, ahead of the overall step approval. */
  async decideItem(stepId: string, item: { type: ApproveStepInput['decisions'][number]['type']; id: string; decision: 'ACCEPT' | 'REJECT'; note?: string | null }) {
    if (!['OUTSIDE_HOURS', 'IDLE_AS_WORK', 'MANUAL_INCREASE'].includes(item.type)) throw new AppError(400, 'INVALID_TYPE', 'Unknown item type');
    const { ctx, step } = await this.loadStep(stepId);
    const t = step.timesheet;
    if (t.employeeId === ctx.employeeId) throw forbidden("You can't approve your own timesheet");
    if (step.status !== 'PENDING') throw new AppError(409, 'STEP_DECIDED', 'This step has already been decided');
    const actor = ctx.userName ?? 'Approver';
    await this.sheets.decideItem(step.timesheetId, step.level === 1 ? { projectId: step.projectId } : {}, item, actor);
    return { ok: true, message: item.decision === 'ACCEPT' ? 'Accepted' : 'Rejected' };
  }

  async approve(stepId: string, input: ApproveStepInput) {
    const { ctx, step } = await this.loadStep(stepId);
    const t = step.timesheet;
    if (t.employeeId === ctx.employeeId) throw forbidden("You can't approve your own timesheet");
    if (step.status !== 'PENDING') throw new AppError(409, 'STEP_DECIDED', 'This step has already been decided');
    const actor = ctx.userName ?? 'Approver';
    const now = new Date();
    // Claim the step first (only while it is still pending): a double click / two tabs / an admin and the
    // approver at the same time → exactly one approval, the other gets STEP_DECIDED.
    const claimed = await this.prisma.timesheetApprovalStep.updateMany({ where: { id: step.id, status: 'PENDING' }, data: { status: 'APPROVED', actedByName: actor, actedAt: now, comment: input.comment ?? null } });
    if (!claimed.count) throw new AppError(409, 'STEP_DECIDED', 'This step has already been decided');
    try {
      await this.applyDecisions(step, input.decisions ?? [], actor);
    } catch (e) {
      // The item decisions failed: give the step back so it can be approved again.
      await this.prisma.timesheetApprovalStep.updateMany({ where: { id: step.id, status: 'APPROVED', actedAt: now }, data: { status: 'PENDING', actedByName: step.actedByName, actedAt: step.actedAt, comment: step.comment } });
      throw e;
    }
    await this.prisma.timesheetEvent.create({ data: { timesheetId: t.id, type: 'approved', actorName: actor, level: step.level, comment: input.comment ?? null } as any });
    const emp = (await this.policies.employee(t.employeeId))!;
    const label = weekLabel(keyOf(t.weekStart), keyOf(t.weekEnd), true);
    let message: string;
    let notifyApprover: string | null = null;
    if (step.level === 1) {
      // One at a time per sheet: when the last two Project Leads approve together, only one of them
      // sees "no L1 left" with no manager step yet, so exactly one L2 step is created.
      const next = await this.sheets.withSheetLock(t.id, async (): Promise<{ kind: 'WAIT' | 'ALREADY' | 'FINAL' } | { kind: 'L2'; approverEmployeeId: string }> => {
        const remaining = await this.prisma.timesheetApprovalStep.count({ where: { timesheetId: t.id, cycle: t.cycle, level: 1, status: 'PENDING' } });
        if (remaining) return { kind: 'WAIT' };
        if (await this.prisma.timesheetApprovalStep.count({ where: { timesheetId: t.id, cycle: t.cycle, level: 2 } })) return { kind: 'ALREADY' };
        const l1By = (await this.prisma.timesheetApprovalStep.findMany({ where: { timesheetId: t.id, cycle: t.cycle, level: 1, status: 'APPROVED' }, select: { approverEmployeeId: true } })).map((s) => s.approverEmployeeId);
        const l2 = await this.sheets.createL2(t, t.cycle, emp, l1By);
        if (l2 && l2.status === 'PENDING') {
          await this.prisma.timesheet.update({ where: { id: t.id }, data: { status: 'PENDING_RM' } });
          return { kind: 'L2', approverEmployeeId: l2.approverEmployeeId };
        }
        return { kind: 'FINAL' };
      });
      if (next.kind === 'WAIT') {
        message = `${emp.fullName} → your review is done · waiting on other Project Leads`;
      } else if (next.kind === 'L2') {
        notifyApprover = next.approverEmployeeId;
        message = `${emp.fullName} → forwarded to Reporting Manager`;
      } else if (next.kind === 'ALREADY') {
        message = `${emp.fullName} → your review is done · already with the Reporting Manager`;
      } else {
        await this.finalApprove(t.id, emp, label);
        message = `${emp.fullName} → approved, sent to payroll`;
      }
    } else {
      await this.finalApprove(t.id, emp, label);
      message = `${emp.fullName} → approved, sent to payroll`;
    }
    if (notifyApprover) {
      const users = await this.notifications.usersForEmployees([notifyApprover]);
      await this.notifications.notify({ userIds: users, type: 'approval', title: `${emp.fullName}'s timesheet (${label}) is ready for your sign-off`, body: `Project Lead review done by ${actor}.`, link: '/approvals', from: actor });
      for (const u of users) this.realtime.toUser(u, 'approvals.counts', {});
    }
    if (ctx.userId) this.realtime.toUser(ctx.userId, 'approvals.counts', {});
    if (emp.userId) this.realtime.toUser(emp.userId, 'timesheet.updated', { id: t.id });
    await this.audit.record({ action: 'timesheet.step.approved', entity: 'Timesheet', entityId: t.id, meta: { stepId: step.id, level: step.level, projectId: step.projectId, override: step.approverEmployeeId !== ctx.employeeId, decisions: (input.decisions ?? []) as any } });
    return { ok: true, message };
  }

  private async finalApprove(timesheetId: string, emp: { id: string; userId: string | null; fullName: string }, label: string) {
    // Anything no step covered (e.g. time on internal work when there is no Reporting Manager step) is accepted with the sheet.
    await this.sheets.applyReview(timesheetId, {}, [], requireContext().userName ?? 'Approver');
    // Only once: two approvals finishing together must not send the sheet to payroll twice.
    const done = await this.prisma.timesheet.updateMany({ where: { id: timesheetId, status: { notIn: ['APPROVED', 'LOCKED'] } }, data: { status: 'APPROVED', approvedAt: new Date() } });
    if (!done.count) return;
    const t = await this.prisma.timesheet.findFirstOrThrow({ where: { id: timesheetId } });
    this.events.emit('timesheet.approved', { timesheetId, employeeId: emp.id, weekStart: keyOf(t.weekStart) });
    if (emp.userId) {
      await this.notifications.notify({ userIds: [emp.userId], type: 'timesheet', title: `Timesheet ${label} approved, sent to payroll`, link: '/timesheet', from: requireContext().userName ?? 'Approver' });
    }
  }

  async returnStep(stepId: string, comment: string) {
    const { ctx, step } = await this.loadStep(stepId);
    const t = step.timesheet;
    if (t.employeeId === ctx.employeeId) throw forbidden("You can't review your own timesheet");
    if (step.status !== 'PENDING') throw new AppError(409, 'STEP_DECIDED', 'This step has already been decided');
    const actor = ctx.userName ?? 'Approver';
    const now = new Date();
    const claimed = await this.prisma.timesheetApprovalStep.updateMany({ where: { id: step.id, status: 'PENDING' }, data: { status: 'RETURNED', actedByName: actor, actedAt: now, comment } });
    if (!claimed.count) throw new AppError(409, 'STEP_DECIDED', 'This step has already been decided');
    const others = await this.prisma.timesheetApprovalStep.findMany({ where: { timesheetId: t.id, cycle: t.cycle, status: 'PENDING', id: { not: step.id } }, select: { approverEmployeeId: true } });
    await this.prisma.timesheetApprovalStep.updateMany({ where: { timesheetId: t.id, cycle: t.cycle, status: 'PENDING', id: { not: step.id } }, data: { status: 'CANCELLED' } });
    await this.prisma.timesheet.update({ where: { id: t.id }, data: { status: 'RETURNED', returnedComment: comment, returnedByName: actor, version: { increment: 1 } } });
    await this.prisma.timesheetEvent.create({ data: { timesheetId: t.id, type: 'returned', actorName: actor, level: step.level, comment } as any });
    const emp = (await this.policies.employee(t.employeeId))!;
    const label = weekLabel(keyOf(t.weekStart), keyOf(t.weekEnd), true);
    if (emp.userId) {
      await this.notifications.notify({ userIds: [emp.userId], type: 'timesheet', title: `Timesheet ${label} sent back by ${actor}`, body: comment, link: '/timesheet', from: actor, email: true });
      this.realtime.toUser(emp.userId, 'timesheet.updated', { id: t.id });
    }
    const users = await this.notifications.usersForEmployees(others.map((o) => o.approverEmployeeId));
    for (const u of [...users, ...(ctx.userId ? [ctx.userId] : [])]) this.realtime.toUser(u, 'approvals.counts', {});
    this.events.emit('timesheet.returned', { timesheetId: t.id, employeeId: t.employeeId, weekStart: keyOf(t.weekStart) });
    await this.audit.record({ action: 'timesheet.step.returned', entity: 'Timesheet', entityId: t.id, meta: { stepId: step.id, level: step.level, comment } });
    return { ok: true, message: `${emp.fullName} → sent back with comment` };
  }

  /** Hourly: remind approvers of overdue steps once. */
  async remindOverdue(now = new Date()) {
    const due = await this.prisma.timesheetApprovalStep.findMany({ where: { status: 'PENDING', dueAt: { lt: now }, escalatedAt: null }, include: { timesheet: true } });
    for (const s of due) {
      const users = await this.notifications.usersForEmployees([s.approverEmployeeId]);
      const name = (await this.prisma.employee.findFirst({ where: { id: s.timesheet.employeeId }, select: { fullName: true } }))?.fullName ?? 'An employee';
      await this.notifications.notify({ userIds: users, type: 'approval', title: `Overdue: ${name}'s timesheet ${weekLabel(keyOf(s.timesheet.weekStart), keyOf(s.timesheet.weekEnd), true)}`, link: '/approvals', from: 'Timesheets' });
      await this.prisma.timesheetApprovalStep.update({ where: { id: s.id }, data: { escalatedAt: now } });
    }
    return due.length;
  }
}
