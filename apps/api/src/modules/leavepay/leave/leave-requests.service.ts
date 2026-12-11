import { Injectable } from '@nestjs/common';
import type { LeaveRequestStatus, Prisma } from '@prisma/client';
import type {
  LeaveApplyInput,
  LeaveBalanceView,
  LeaveListQuery,
  LeaveOnBehalfInput,
  LeavePreview,
  LeaveRequestDetail,
  LeaveRequestRow,
  LeaveSettings,
  Paginated,
  TeamRequestRow,
  UpcomingItem,
} from '@lexisora/shared';
import { HALF_DAY_SINGLE_ONLY, LEAVE_ATTACHMENT_ACCEPT, LEAVE_ATTACHMENT_MAX_BYTES, LEAVE_REQUEST_STATUSES } from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { requireContext } from '../../../core/context/request-context';
import { hasPerm } from '../../../core/auth/decorators';
import { AppError, badRequest, forbidden, notFound } from '../../../core/http/errors';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { EventsService } from '../../../core/registry/events.service';
import { SequenceService } from '../../../core/registry/sequence.service';
import { SettingsService } from '../../../core/settings/settings.service';
import { OrgService } from '../../../core/org/org.service';
import { addDays, dayMonth, dd, diffDays, dk, eachDay, periodOf, rangeLabel, todayKey, yearOf, type DateKey } from '../common/dates';
import { WorkCalendarService } from '../common/calendar.service';
import { PeriodLockService } from '../../time/services/period-lock.service';
import { istInstant, overdueReminder } from '../../time/lib/time-utils';
import { consumeCompOff, creditDaysFor, cyclePeriodKeys, expandLeaveDays, fmtDays, markLop, mergeSessions, nextCycleAvailable, periodInfo, remainingAccrual, round2, sessionsConflict, splitPaid, unitsByYear, type Session } from './leave-calc';
import { LeaveLedgerService } from './leave-ledger.service';
import {
  ACTIVE_STATUSES,
  canViewLeaveAttachment,
  DEFAULT_LEAVE_SETTINGS,
  LATE_ARRIVAL,
  LEAVE_SETTINGS_KEY,
  payrollClosedLabel,
  requestDatesLabel,
  requestInclude,
  requestStatusLabel,
  toRequestRow,
  isAutoApproveDesignation,
  AUTO_APPROVE_SOURCE,
  type BreakdownDay,
  type Viewer,
} from './leave.common';

export type ApplyCore = Omit<LeaveApplyInput, 'notifyEmployeeIds'> & { notifyEmployeeIds?: string[] };

/** Permissions that let someone decide a time-off request routed to them. */
export const LEAVE_DECIDER_PERMS = ['leave.approve', 'leave.manage'] as const;

/** Admin / CEO (all permissions): approves time off at any step of two-level approval, final. */
export function isAdminCtx(ctx: ReturnType<typeof requireContext>): boolean {
  return ctx.permissions.has('*') || ctx.roleKey === 'admin';
}

/** `?status=` (already checked by leaveListQuery): ALL / empty → no filter, else the listed statuses. */
export function statusFilter(status: string | undefined): LeaveRequestStatus[] | null {
  if (!status || status.trim().toUpperCase() === 'ALL') return null;
  const known = new Set<string>(LEAVE_REQUEST_STATUSES);
  const list = [...new Set(status.split(',').map((x) => x.trim().toUpperCase()))];
  const bad = list.find((x) => !known.has(x));
  if (bad) throw badRequest(`Unknown status ${bad} · use ALL or ${LEAVE_REQUEST_STATUSES.join(', ')}`, 'INVALID_QUERY');
  return list as LeaveRequestStatus[];
}

/** " in 2027" when a request spans leave years (so the message says which year ran short). */
const byYearLabel = (year: number, thisYear: number) => (year !== thisYear ? ` in ${year}` : '');

const LATE_HALF_DAY_LOCKED = 'This half day was booked for a late arrival · ask your manager to excuse the late mark (My attendance → Fix) and it is removed automatically';

type Computed = {
  preview: LeavePreview;
  days: BreakdownDay[];
  emp: { id: string; fullName: string; managerId: string | null; userId: string | null; employmentType: string };
  type: { id: string; code: string; name: string; isCompOff: boolean; documentRequiredAfterDays: number | null };
};

@Injectable()
export class LeaveRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LeaveLedgerService,
    private readonly calendar: WorkCalendarService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly events: EventsService,
    private readonly seq: SequenceService,
    private readonly settings: SettingsService,
    private readonly org: OrgService,
    // Exported by TimeModule, which LeavepayModule imports.
    private readonly locks: PeriodLockService,
  ) {}

  // ── helpers ────────────────────────────────────────────────────────────

  private async viewer(): Promise<Viewer> {
    const ctx = requireContext();
    const twoLevel = await this.twoLevel();
    return { employeeId: ctx.employeeId ?? null, isHr: hasPerm(ctx, 'leave.manage'), isAdmin: isAdminCtx(ctx), twoLevel, today: todayKey() };
  }

  /** Leave settings → "Require HR approval after the manager". */
  private async twoLevel(): Promise<boolean> {
    return !!(await this.leaveSettings()).hrApprovalRequired;
  }

  leaveSettings(): Promise<LeaveSettings> {
    return this.settings.get(LEAVE_SETTINGS_KEY, DEFAULT_LEAVE_SETTINGS);
  }

  private async names(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await this.prisma.employee.findMany({ where: { id: { in: list } }, select: { id: true, fullName: true } });
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }

  private async rows(reqs: Prisma.LeaveRequestGetPayload<{ include: typeof requestInclude }>[]): Promise<LeaveRequestRow[]> {
    const [names, closed, v] = await Promise.all([this.names(reqs.map((r) => r.approverEmployeeId)), this.payrollClosed(reqs), this.viewer()]);
    return reqs.map((r) => toRequestRow(r, r.approverEmployeeId ? (names.get(r.approverEmployeeId) ?? null) : null, v, closed.get(r.id) ?? null));
  }

  /**
   * For approved leave (and pending cancellations): the finalized/paid payroll run of that employee
   * whose period overlaps the leave dates, as a label. Such leave is settled in salary and stays.
   * Cancelling the run (payroll → Cancel run) reopens it, so this is read live, never stored.
   */
  private async payrollClosed(reqs: { id: string; employeeId: string; status: string; fromDate: Date; toDate: Date }[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const live = reqs.filter((r) => r.status === 'APPROVED' || r.status === 'CANCELLATION_PENDING');
    if (!live.length) return out;
    const minFrom = new Date(Math.min(...live.map((r) => r.fromDate.getTime())));
    const maxTo = new Date(Math.max(...live.map((r) => r.toDate.getTime())));
    const items = await this.prisma.payrollItem.findMany({
      where: { employeeId: { in: [...new Set(live.map((r) => r.employeeId))] }, run: { status: { in: ['FINALIZED', 'PAID'] }, periodStart: { lte: maxTo }, periodEnd: { gte: minFrom } } },
      select: { employeeId: true, run: { select: { periodStart: true, periodEnd: true, status: true } } },
      orderBy: { run: { periodStart: 'asc' } },
    });
    for (const r of live) {
      const hit = items.find((i) => i.employeeId === r.employeeId && i.run.periodStart <= r.toDate && i.run.periodEnd >= r.fromDate);
      if (hit) out.set(r.id, payrollClosedLabel(hit.run));
    }
    return out;
  }

  /** Message when a leave date is in a locked attendance period (null = all open). */
  private async lockedMessage(dates: string[], what: string): Promise<string | null> {
    const hit = await this.locks.firstLocked(dates);
    return hit ? `Attendance for ${dayMonth(hit)} is in a locked period, so this leave can't be ${what} · ask HR to unlock the period first` : null;
  }

  /** Leave on a date of a locked attendance period can't be approved, cancelled or added (422 PERIOD_LOCKED). */
  private async assertPeriodOpen(days: { date: string; units?: number }[], what: string) {
    const msg = await this.lockedMessage(days.filter((d) => (d.units ?? 1) > 0).map((d) => d.date), what);
    if (msg) throw new AppError(422, 'PERIOD_LOCKED', msg);
  }

  private async assertPayrollOpen(r: { id: string; employeeId: string; status: string; fromDate: Date; toDate: Date }) {
    const closed = (await this.payrollClosed([r])).get(r.id);
    if (closed) throw new AppError(409, 'PAYROLL_CLOSED', `${closed} for these dates, so this leave can no longer be cancelled. Ask payroll to correct it in the next run.`);
  }

  /**
   * Who decides this employee's time off: the first person up the reporting line who can approve
   * leave (source RM when it's the direct manager, UPLINE when a manager without leave.approve, such
   * as a Team Lead, was skipped), else the first HR/admin employee (FALLBACK).
   */
  /** The approver my requests route to right now (same rule as apply / preview). */
  async myApprover(employeeId: string): Promise<{ approver: { id: string; name: string; source: string } | null; autoApprove: boolean }> {
    const emp = await this.prisma.employee.findFirst({ where: { id: employeeId }, select: { id: true, managerId: true, designationId: true } });
    if (!emp) return { approver: null, autoApprove: false };
    if (isAutoApproveDesignation(await this.leaveSettings(), emp.designationId)) return { approver: null, autoApprove: true };
    return { approver: await this.resolveApprover(emp), autoApprove: false };
  }

  async resolveApprover(emp: { id: string; managerId: string | null }): Promise<{ id: string; name: string; source: string } | null> {
    const up = await this.org.approverUpChain(emp.id, emp.managerId, LEAVE_DECIDER_PERMS);
    if (up) return { id: up.id, name: up.name, source: up.delegatedFrom ? 'DELEGATED' : up.direct ? 'RM' : 'UPLINE' };
    const roles = await this.prisma.role.findMany({ where: { OR: [{ permissions: { has: 'leave.manage' } }, { permissions: { has: '*' } }] }, select: { id: true } });
    const hr = await this.prisma.employee.findFirst({
      where: { id: { not: emp.id }, status: { in: ['ACTIVE', 'NOTICE_PERIOD'] }, user: { roleId: { in: roles.map((r) => r.id) }, status: { not: 'DISABLED' } } },
      orderBy: { empCode: 'asc' },
      select: { id: true, fullName: true },
    });
    return hr ? { id: hr.id, name: hr.fullName, source: 'FALLBACK' } : null;
  }

  /**
   * Pending requests (and pending cancellations) whose approver can no longer decide them (left,
   * account disabled, or their role lost leave approval) move to whoever can now. Runs from the
   * leave jobs; safe to run any time. Returns how many were moved.
   */
  async rerouteStuck(): Promise<number> {
    const open = await this.prisma.leaveRequest.findMany({
      // A request already at the HR step (two-level approval) waits on HR, not on its approver.
      where: { OR: [{ status: 'CANCELLATION_PENDING' }, { status: 'PENDING', approvalStage: 'MANAGER' }], approverEmployeeId: { not: null }, autoReason: null } as any,
      select: { id: true, requestNo: true, employeeId: true, approverEmployeeId: true, employee: { select: { fullName: true, managerId: true } }, leaveType: { select: { name: true } } },
    });
    const canAct = new Map<string, boolean>();
    let moved = 0;
    for (const r of open) {
      const current = r.approverEmployeeId!;
      if (!canAct.has(current)) canAct.set(current, await this.org.canAct(current, LEAVE_DECIDER_PERMS));
      if (canAct.get(current)) continue;
      const next = await this.resolveApprover({ id: r.employeeId, managerId: r.employee.managerId });
      if (!next || next.id === current || next.id === r.employeeId) continue;
      await this.prisma.leaveRequest.update({ where: { id: r.id }, data: { approverEmployeeId: next.id, approverSource: 'REROUTED' } });
      await this.audit.record({ action: 'leave.request.rerouted', entity: 'LeaveRequest', entityId: r.id, meta: { from: current, to: next.id, reason: 'approver can no longer approve' } });
      const users = await this.notifications.usersForEmployees([next.id, r.employeeId]);
      await this.notifications.notify({ userIds: users, type: 'leave.rerouted', title: `Time-off request moved to ${next.name}`, body: `${r.employee.fullName} · ${r.leaveType.name} ${r.requestNo}: the previous approver can no longer approve leave`, link: '/leave?tab=team' });
      moved++;
    }
    return moved;
  }

  /**
   * Daily (IST morning): a request still PENDING whose first day has passed reminds its approver;
   * from 3 days past the start, HR (leave.manage) is told too (with no approver, HR straight away).
   * Non-destructive (nothing is approved or rejected) and idempotent per day: a user already sent
   * this reminder for this request today is skipped. Returns the number of requests reminded.
   */
  async remindOverdue(today = todayKey()): Promise<number> {
    const pending = await this.prisma.leaveRequest.findMany({
      where: { status: 'PENDING', fromDate: { lt: dd(today) }, autoReason: null },
      select: { id: true, requestNo: true, employeeId: true, approverEmployeeId: true, approvalStage: true, fromDate: true, toDate: true, halfDay: true, employee: { select: { fullName: true, userId: true } }, leaveType: { select: { name: true } } },
      orderBy: { fromDate: 'asc' },
    });
    if (!pending.length) return 0;
    const sent = await this.prisma.notification.findMany({ where: { type: { in: ['leave.overdue', 'leave.overdue.hr'] }, createdAt: { gte: istInstant(today, 0) } }, select: { type: true, userId: true, link: true } });
    const done = new Set(sent.map((n) => `${n.type}|${n.userId}|${n.link}`));
    let hr: string[] | null = null;
    let n = 0;
    for (const r of pending) {
      const due = overdueReminder(dk(r.fromDate), today);
      if (!due.due) continue;
      const link = `/leave?tab=team&request=${r.id}`;
      const what = `${r.leaveType.name} · ${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)} (${r.requestNo})`;
      const fresh = (type: string, users: string[]) => users.filter((u) => u !== r.employee.userId && !done.has(`${type}|${u}|${link}`));
      // At the HR step (two-level approval) the manager already approved: only HR is reminded.
      const atHr = (r as { approvalStage?: string }).approvalStage === 'HR';
      const approverUsers = fresh('leave.overdue', r.approverEmployeeId && !atHr ? await this.notifications.usersForEmployees([r.approverEmployeeId]) : []);
      if (approverUsers.length) {
        await this.notifications.notify({ userIds: approverUsers, type: 'leave.overdue', title: `${r.employee.fullName}'s time off started ${due.daysPast === 1 ? 'yesterday' : `${due.daysPast} days ago`} and is still waiting for you`, body: `${what} · approve or reject it so attendance and payroll are right`, link, from: 'Time off' });
      }
      let hrUsers: string[] = [];
      if (due.notifyHr || !r.approverEmployeeId || atHr) {
        hr ??= await this.notifications.usersWithPermission('leave.manage');
        hrUsers = fresh('leave.overdue.hr', hr);
        if (hrUsers.length) await this.notifications.notify({ userIds: hrUsers, type: 'leave.overdue.hr', title: `Time-off request pending ${due.daysPast} ${due.daysPast === 1 ? 'day' : 'days'} past its start: ${r.employee.fullName}`, body: `${what}${r.approverEmployeeId ? '' : ' · no approver is set'}`, link, from: 'Time off' });
      }
      if (approverUsers.length || hrUsers.length) n++;
    }
    return n;
  }

  /** Available comp-off units usable on `onDate` (approved grants not yet expired) minus pending CO requests. */
  private async compOffAvailable(employeeId: string, onDate: DateKey, coTypeId: string, excludeRequestId?: string): Promise<{ available: number; grants: { id: string; remaining: number; expiresOn: string }[] }> {
    const grants = await this.prisma.compOffGrant.findMany({ where: { employeeId, status: { in: ['APPROVED', 'PARTIALLY_USED'] }, remaining: { gt: 0 }, expiresOn: { gte: dd(onDate) } }, orderBy: { expiresOn: 'asc' } });
    const pending = await this.prisma.leaveRequest.findMany({ where: { employeeId, leaveTypeId: coTypeId, status: 'PENDING', ...(excludeRequestId ? { id: { not: excludeRequestId } } : {}) }, select: { paidDays: true } });
    const total = grants.reduce((s, g) => s + g.remaining, 0) - pending.reduce((s, p) => s + p.paidDays, 0);
    return { available: round2(total), grants: grants.map((g) => ({ id: g.id, remaining: g.remaining, expiresOn: dk(g.expiresOn) })) };
  }

  /**
   * Next leave cycle before it opens (see nextCycleAvailable): its ledger balance + the scheduled
   * credits of that cycle due by `upTo` that have not been posted yet (no completed batch) + the carry
   * forward the year-end will bring from this year (`paidThisYear` = this request's days in this year,
   * which lower the closing balance). Nothing is written: the credits and carry forward are posted by
   * the scheduler / year-end as usual, and the booking then simply sits in that year's ledger.
   */
  private async nextCycleAvailable(employeeId: string, type: { id: string; carryForwardMax: number | null }, year: number, upTo: DateKey, ledgerAvailable: number, paidThisYear: number): Promise<number> {
    const emp = await this.prisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { joiningDate: true, employmentType: true } });
    const join = emp.joiningDate ? dk(emp.joiningDate) : null;
    const rules = await this.prisma.leaveCreditRule.findMany({ where: { leaveTypeId: type.id, employmentType: emp.employmentType, active: true } });
    let unposted = 0;
    for (const r of rules) {
      const keys = cyclePeriodKeys(r.frequency, year, { from: dk(r.effectiveFrom), to: r.effectiveTo ? dk(r.effectiveTo) : null }).filter((k) => periodInfo(r.frequency, k).start <= upTo);
      if (!keys.length) continue;
      const batchType = r.frequency === 'YEARLY' ? 'ANNUAL' : r.frequency === 'QUARTERLY' ? 'QUARTERLY' : 'MONTHLY';
      const ran = new Set((await this.prisma.leaveCreditBatch.findMany({ where: { type: batchType, leaveTypeId: type.id, status: 'COMPLETED', periodKey: { in: keys.map((k) => `${k}:${r.employmentType}`) } }, select: { periodKey: true } })).map((b) => b.periodKey.slice(0, b.periodKey.lastIndexOf(':'))));
      for (const k of keys) if (!ran.has(k)) unposted += creditDaysFor(r, k, join);
    }
    const yearEndDone = !!(await this.prisma.leaveCreditBatch.findFirst({ where: { type: 'YEAR_END', periodKey: `ye:${year - 1}`, status: 'COMPLETED' }, select: { id: true } }));
    const closing = yearEndDone ? 0 : round2((await this.balanceAvailable(employeeId, type.id, year - 1)) - paidThisYear);
    return nextCycleAvailable({ ledgerAvailable, unpostedCredits: round2(unposted), yearEndDone, closing, carryForwardMax: type.carryForwardMax });
  }

  private async balanceAvailable(employeeId: string, leaveTypeId: string, year: number): Promise<number> {
    let b = await this.prisma.leaveBalance.findUnique({ where: { employeeId_leaveTypeId_year: { employeeId, leaveTypeId, year } } });
    if (!b) b = await this.ledger.recompute(employeeId, leaveTypeId, year);
    return b.available;
  }

  /** Available balance of a (non comp-off) type in a leave year. */
  availableFor(employeeId: string, leaveTypeId: string, year: number): Promise<number> {
    return this.balanceAvailable(employeeId, leaveTypeId, year);
  }

  // ── balances / history / upcoming ─────────────────────────────────────

  async balances(employeeId: string, year = yearOf(todayKey())): Promise<LeaveBalanceView[]> {
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { employmentType: true, joiningDate: true } });
    if (!emp) throw notFound('Employee');
    const types = await this.prisma.leaveType.findMany({ where: { active: true, hidden: false, appliesTo: { has: emp.employmentType } }, orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }] });
    const today = todayKey();
    const rules = await this.prisma.leaveCreditRule.findMany({ where: { active: true, employmentType: emp.employmentType, frequency: { in: ['MONTHLY', 'QUARTERLY'] } } });
    const out: LeaveBalanceView[] = [];
    for (const t of types) {
      let b = await this.prisma.leaveBalance.findUnique({ where: { employeeId_leaveTypeId_year: { employeeId, leaveTypeId: t.id, year } } });
      if (!b) b = await this.ledger.recompute(employeeId, t.id, year);
      let available = b.available;
      // Days carried forward are part of what can be taken this year, so they count in the
      // "/ total" too (otherwise a carry-forward shows as "25.5 / 18").
      let total = round2(b.entitlement + Math.max(0, b.opening));
      const metas: string[] = [];
      if (t.isCompOff) {
        const co = await this.compOffAvailable(employeeId, today, t.id);
        available = co.available;
        total = Math.max(total, available);
        const next = co.grants[0];
        if (next) metas.push(`${fmtDays(next.remaining)} expires ${dayMonth(next.expiresOn)}`);
      } else {
        if (b.opening > 0) metas.push(`incl. ${fmtDays(b.opening)} carried forward`);
        // Credits still to come after the current period (none in December, so no text then).
        const rule = rules.find((r) => r.leaveTypeId === t.id);
        const more = rule && year === yearOf(today) ? remainingAccrual(rule, today, emp.joiningDate ? dk(emp.joiningDate) : null) : 0;
        if (more > 0) metas.push(`${fmtDays(more)} more accruing by Dec`);
      }
      if (b.pending > 0) metas.push(`${fmtDays(b.pending)} pending approval`);
      // Late-mark penalties booked by payroll (see PayrollService.bookLatePenalties).
      const penalty = await this.prisma.leaveLedgerEntry.aggregate({ where: { employeeId, leaveTypeId: t.id, leaveYear: year, batchId: { startsWith: 'late-penalty:' } }, _sum: { days: true } });
      if ((penalty._sum.days ?? 0) < 0) metas.push(`${fmtDays(-(penalty._sum.days ?? 0))} taken for late marks`);
      // Half days attendance booked for late arrivals (LeaveLateArrivalService).
      const lateHalf = await this.prisma.leaveRequest.aggregate({ where: { employeeId, leaveTypeId: t.id, autoReason: LATE_ARRIVAL, status: { in: ['APPROVED', 'CANCELLATION_PENDING'] }, fromDate: { gte: dd(`${year}-01-01`), lte: dd(`${year}-12-31`) } }, _sum: { days: true } });
      if ((lateHalf._sum.days ?? 0) > 0) metas.push(`${fmtDays(lateHalf._sum.days ?? 0)} for late arrival`);
      out.push({ leaveTypeId: t.id, code: t.code, name: t.name, available, total, pending: b.pending, availed: b.availed, opening: b.opening, isCompOff: t.isCompOff, allowHalfDay: t.allowHalfDay, meta: metas.length ? metas.join(' · ') : null });
    }
    return out;
  }

  async myRequests(employeeId: string, q: LeaveListQuery): Promise<Paginated<LeaveRequestRow>> {
    const where: Prisma.LeaveRequestWhereInput = { employeeId };
    if (q.year) where.fromDate = { gte: dd(`${q.year}-01-01`), lte: dd(`${q.year}-12-31`) };
    const statuses = statusFilter(q.status);
    if (statuses) where.status = { in: statuses };
    const [total, reqs] = await Promise.all([
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.findMany({ where, include: requestInclude, orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return { items: await this.rows(reqs), total, page: q.page, pageSize: q.pageSize };
  }

  async upcoming(employeeId: string): Promise<UpcomingItem[]> {
    const today = todayKey();
    const until = addDays(today, 120);
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { workLocationId: true } });
    const hol = (await this.calendar.holidays(today, until)).filter((h) => !h.locationIds.length || (emp?.workLocationId && h.locationIds.includes(emp.workLocationId)));
    const items: UpcomingItem[] = [];
    // Group consecutive holidays with the same name ("Diwali 8 – 9 Nov").
    for (let i = 0; i < hol.length; i++) {
      const h = hol[i]!;
      let end = h.date;
      while (hol[i + 1] && hol[i + 1]!.name === h.name && diffDays(hol[i + 1]!.date, end) === 1) end = hol[++i]!.date;
      items.push({ kind: 'HOLIDAY', label: h.type === 'OPTIONAL' ? `${h.name} (optional)` : h.name, dates: rangeLabel(h.date, end), date: h.date });
    }
    const reqs = await this.prisma.leaveRequest.findMany({ where: { employeeId, status: { in: ['PENDING', 'APPROVED', 'CANCELLATION_PENDING'] }, toDate: { gte: dd(today) } }, include: { leaveType: true }, orderBy: { fromDate: 'asc' }, take: 6 });
    for (const r of reqs) {
      items.push({ kind: 'LEAVE', label: `Your ${r.leaveType.name.toLowerCase()}`, dates: requestDatesLabel(r.fromDate, r.toDate, r.halfDay), date: dk(r.fromDate), status: r.status === 'PENDING' ? requestStatusLabel('PENDING', (r as { approvalStage?: string }).approvalStage) : r.status === 'APPROVED' ? 'Approved' : 'Cancellation pending' });
    }
    return items.sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 8);
  }

  // ── preview / apply ───────────────────────────────────────────────────

  private async compute(employeeId: string, input: ApplyCore, opts: { onBehalf: boolean; excludeRequestId?: string; system?: boolean }): Promise<Computed> {
    const today = todayKey();
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, fullName: true, managerId: true, userId: true, employmentType: true, status: true, exitDate: true, designationId: true } });
    if (!emp) throw notFound('Employee');
    const settings = await this.leaveSettings();
    // Own requests of an auto-approve designation (CEO, MD…) need no approver.
    const autoApprove = !opts.system && !opts.onBehalf && isAutoApproveDesignation(settings, emp.designationId);
    const type = await this.prisma.leaveType.findUnique({ where: { id: input.leaveTypeId } });
    if (!type || !type.active) throw badRequest('Choose a valid leave type', 'LEAVE_TYPE_INVALID');
    const blocks: string[] = [];
    const warnings: string[] = [];
    if (!['ACTIVE', 'NOTICE_PERIOD'].includes(emp.status) && !opts.onBehalf) blocks.push('Only active employees can apply for time off');
    if (!type.appliesTo.includes(emp.employmentType)) blocks.push(`${type.name} doesn't apply to ${emp.employmentType === 'INTERN' ? 'interns' : 'your employment type'}`);
    if (type.hidden && !opts.onBehalf) blocks.push(`${type.name} can only be applied by HR`);

    const from = input.fromDate;
    const to = input.toDate;
    const single = from === to;
    // Never drop a half-day flag silently: on several days it is the fromSession / toSession instead.
    if (!single && input.halfDay && input.halfDay !== 'NONE') throw badRequest(HALF_DAY_SINGLE_ONLY, 'HALF_DAY_SINGLE_ONLY');
    const halfDay = single ? input.halfDay : 'NONE';
    const fromSession = single ? 'FULL' : input.fromSession;
    const toSession = single ? 'FULL' : input.toSession;
    if (!type.allowHalfDay && (halfDay !== 'NONE' || fromSession !== 'FULL' || toSession !== 'FULL')) blocks.push(`Half days are not allowed for ${type.name}`);

    const cal = await this.calendar.forEmployee(employeeId, addDays(from, -16), addDays(to, 16));
    // Existing active requests near the range: overlap + sandwich coverage.
    const existing = await this.prisma.leaveRequest.findMany({
      where: { employeeId, status: { in: [...ACTIVE_STATUSES] }, fromDate: { lte: dd(addDays(to, 16)) }, toDate: { gte: dd(addDays(from, -16)) }, ...(opts.excludeRequestId ? { id: { not: opts.excludeRequestId } } : {}) },
      include: { leaveType: { select: { sandwichWeeklyOffs: true, sandwichHolidays: true, name: true } } },
    });
    const coverage = new Map<string, Session>();
    const sandwichCoverage = new Map<string, Session>();
    // Every row on a date counts (a first-half and a second-half request, or a day split into a paid
    // and an unpaid half): both halves = the full day, so no third half day fits on that date.
    for (const r of existing) {
      for (const d of (r.dayBreakdown as BreakdownDay[]) ?? []) {
        if (d.units <= 0) continue;
        coverage.set(d.date, mergeSessions(coverage.get(d.date), d.session));
        if (r.leaveType.sandwichWeeklyOffs || r.leaveType.sandwichHolidays) sandwichCoverage.set(d.date, mergeSessions(sandwichCoverage.get(d.date), d.session));
      }
    }
    const ex = expandLeaveDays({
      from,
      to,
      halfDay,
      fromSession,
      toSession,
      calendar: cal.calendar,
      sandwichWeeklyOffs: type.sandwichWeeklyOffs,
      sandwichHolidays: type.sandwichHolidays,
      existingCoverage: (d) => sandwichCoverage.get(d) ?? null,
    });
    if (ex.error) blocks.push(ex.error);
    for (const d of ex.days) {
      if (d.units <= 0) continue;
      const other = coverage.get(d.date);
      if (other && sessionsConflict(other, d.session)) {
        blocks.push(`You already have time off on ${dayMonth(d.date)}`);
        break;
      }
    }
    if (emp.exitDate && to > dk(emp.exitDate)) blocks.push('Leave cannot extend past your last working day');
    const lockedMsg = await this.lockedMessage(ex.days.filter((d) => d.units > 0).map((d) => d.date), 'added');
    if (lockedMsg) blocks.push(lockedMsg);

    // Balance per leave year (cycle): each day is charged to its own year's balance. Days in the next
    // cycle (e.g. January leave applied in December) are checked against what that cycle will hold.
    const thisYear = yearOf(today);
    const paidByYear = new Map<number, number>();
    let paid = 0;
    let lop = 0;
    let available = 0;
    for (const [year, units] of unitsByYear(ex.days)) {
      let avail = type.isCompOff ? (await this.compOffAvailable(employeeId, from, type.id, opts.excludeRequestId)).available : await this.balanceAvailable(employeeId, type.id, year);
      if (!type.isCompOff && type.isPaid && year === thisYear + 1) {
        const lastDay = ex.days.filter((d) => d.units > 0 && yearOf(d.date) === year).at(-1)!.date;
        avail = await this.nextCycleAvailable(employeeId, type, year, lastDay, avail, paidByYear.get(thisYear) ?? 0);
      }
      available += avail;
      const s = splitPaid(units, avail, { isPaidType: type.isPaid, allowNegative: type.allowNegative, negativeLimit: type.negativeLimit, excessAction: type.isCompOff ? 'REJECT' : settings.excessBalanceAction });
      if (s.blocked) blocks.push(`Only ${fmtDays(Math.max(0, avail))} ${fmtDays(Math.max(0, avail)) === '1' ? 'day' : 'days'} of ${type.name.toLowerCase()} available${byYearLabel(year, thisYear)}`);
      paidByYear.set(year, s.paid);
      paid += s.paid;
      lop += s.lop;
    }
    paid = round2(paid);
    lop = round2(lop);
    const days = markLop(ex.days, lop) as BreakdownDay[];
    if (lop > 0 && type.isPaid) {
      const msg = `${fmtDays(lop)} ${lop === 1 ? 'day' : 'days'} will be unpaid (loss of pay)`;
      if (input.acceptLop) warnings.push(msg);
      else blocks.push(`${msg}. Tick "I understand" to continue`);
    }

    // Notice / backdating / limits (HR on-behalf bypasses notice and backdating).
    if (!opts.onBehalf) {
      const notice = diffDays(from, today);
      if (notice >= 0 && notice < type.minNoticeDays) {
        const m = `${type.name} needs ${type.minNoticeDays} days' notice`;
        if (type.noticeEnforcement === 'BLOCK') blocks.push(m);
        else warnings.push(m);
      }
      if (from < today && diffDays(today, from) > type.backdateLimitDays) {
        blocks.push(type.backdateLimitDays ? `${type.name} can be applied at most ${type.backdateLimitDays} days back; ask HR` : 'Past dates can only be applied by HR');
      }
    }
    if (type.maxConsecutiveDays && ex.totalDays > type.maxConsecutiveDays) blocks.push(`${type.name} allows at most ${fmtDays(type.maxConsecutiveDays)} consecutive days`);
    const documentRequired = !!type.documentRequiredAfterDays && ex.totalDays > type.documentRequiredAfterDays;
    if (documentRequired && !input.attachmentFileId) warnings.push(`Attach a supporting document for more than ${fmtDays(type.documentRequiredAfterDays!)} days`);

    // Team overlap (information only).
    if (emp.managerId) {
      const peers = await this.prisma.employee.findMany({ where: { managerId: emp.managerId, id: { not: emp.id }, status: { in: ['ACTIVE', 'NOTICE_PERIOD'] } }, select: { id: true } });
      if (peers.length) {
        const off = await this.prisma.leaveRequest.findMany({ where: { employeeId: { in: peers.map((p) => p.id) }, status: { in: ['PENDING', 'APPROVED'] }, fromDate: { lte: dd(to) }, toDate: { gte: dd(from) } }, select: { employeeId: true } });
        const n = new Set(off.map((o) => o.employeeId)).size;
        if (n && (n / peers.length) * 100 > settings.teamOverlapWarnPct) warnings.push(`${n} ${n === 1 ? 'teammate is' : 'teammates are'} also off in this period`);
      }
    }

    const approver = autoApprove ? null : await this.resolveApprover(emp);
    // System-booked and auto-approved requests are approved at once and need no approver.
    if (!approver && !opts.system && !autoApprove) blocks.push('No approver is configured; ask HR to set your Reporting Manager');

    const balanceAfter = round2(available - paid);
    const parts = [`${fmtDays(ex.totalDays)} ${ex.totalDays === 1 ? 'day' : 'days'}`];
    if (type.isPaid) parts.push(`balance after ${fmtDays(balanceAfter)}`);
    for (const e of ex.excluded.filter((x) => x.kind === 'HOLIDAY')) parts.push(`${e.holidayName ?? 'Holiday'} (${dayMonth(e.date)}) excluded`);
    if (ex.sandwichDays > 0) parts.push(`${fmtDays(ex.sandwichDays)} sandwich ${ex.sandwichDays === 1 ? 'day' : 'days'} counted`);
    if (lop > 0) parts.push(`${fmtDays(lop)} unpaid`);

    return {
      preview: {
        totalDays: ex.totalDays,
        paidDays: paid,
        lopDays: lop,
        sandwichDays: ex.sandwichDays,
        days: days.map((d) => ({ date: d.date, kind: d.kind, session: d.session, units: d.units, isSandwich: d.isSandwich, isPaid: d.isPaid, holidayName: d.holidayName })),
        available,
        balanceAfter,
        summary: ex.error ? ex.error : parts.join(' · '),
        warnings,
        blocks: [...new Set(blocks)],
        approver: approver ? { id: approver.id, name: approver.name } : null,
        autoApprove,
        documentRequired,
      },
      days,
      emp: { id: emp.id, fullName: emp.fullName, managerId: emp.managerId, userId: emp.userId, employmentType: emp.employmentType },
      type: { id: type.id, code: type.code, name: type.name, isCompOff: type.isCompOff, documentRequiredAfterDays: type.documentRequiredAfterDays },
    };
  }

  async preview(input: LeaveApplyInput, employeeId?: string): Promise<LeavePreview> {
    const onBehalf = !!employeeId && employeeId !== requireContext().employeeId;
    if (onBehalf && !hasPerm(requireContext(), 'leave.manage')) throw forbidden();
    const id = employeeId ?? this.org.myEmployeeId();
    return (await this.compute(id, input, { onBehalf })).preview;
  }

  async apply(input: LeaveApplyInput) {
    const employeeId = this.org.myEmployeeId();
    const req = await this.create(employeeId, input, { onBehalf: false });
    return req;
  }

  async applyOnBehalf(input: LeaveOnBehalfInput) {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'leave.manage')) throw forbidden();
    const req = await this.create(input.employeeId, input, { onBehalf: true });
    if (input.autoApprove) return this.approve(req.id, 'Applied by HR', { onBehalf: true });
    return req;
  }

  /**
   * The attached document must be a file the person applying uploaded themselves (a PDF or an
   * image). Otherwise anyone could attach another user's private file and expose it to the approver.
   */
  private async checkAttachment(fileId: string, userId: string | null) {
    const f = await this.prisma.fileObject.findFirst({ where: { id: fileId }, select: { ownerUserId: true, mime: true, size: true } });
    if (!f || !userId || f.ownerUserId !== userId) throw new AppError(422, 'ATTACHMENT_INVALID', 'The attached document was not found · upload it again');
    if (!LEAVE_ATTACHMENT_ACCEPT.split(',').includes(f.mime)) throw new AppError(422, 'ATTACHMENT_INVALID', 'Attach the document as a PDF or an image (PNG, JPG, WebP)');
    if (f.size > LEAVE_ATTACHMENT_MAX_BYTES) throw new AppError(422, 'ATTACHMENT_INVALID', 'The document is larger than 10 MB');
  }

  private async create(employeeId: string, input: ApplyCore, opts: { onBehalf: boolean; system?: { autoReason: string } }): Promise<LeaveRequestRow> {
    const c = await this.compute(employeeId, input, { ...opts, system: !!opts.system });
    if (c.preview.blocks.length) throw new AppError(422, 'LEAVE_BLOCKED', c.preview.blocks[0]!, { blocks: c.preview.blocks });
    if (c.preview.documentRequired && !input.attachmentFileId && !opts.onBehalf) {
      throw new AppError(422, 'LEAVE_BLOCKED', `Attach a supporting document for more than ${fmtDays(c.type.documentRequiredAfterDays!)} days`);
    }
    const ctx = requireContext();
    if (input.attachmentFileId) await this.checkAttachment(input.attachmentFileId, ctx.userId ?? null);
    const year = yearOf(input.fromDate);
    const requestNo = await this.seq.next('leave.request', { prefix: `LV-${year}-`, pad: 5, period: String(year) });
    const single = input.fromDate === input.toDate;
    const approver = c.preview.approver;
    const auto = !!c.preview.autoApprove;
    const approverRow = auto ? null : await this.resolveApprover(c.emp);
    const notify = [...new Set((input.notifyEmployeeIds ?? []).filter((x) => x !== approver?.id && x !== employeeId))];
    // Two-level approval: the manager step is skipped when there is no real manager to ask (the
    // request fell back to HR) or the approver is HR themselves; then one HR approval is enough.
    const hrFirst = !auto && !opts.system && !opts.onBehalf && (await this.twoLevel()) && (!approver || approverRow?.source === 'FALLBACK' || (await this.org.canAct(approver.id, ['leave.manage'])));
    const req = await this.prisma.leaveRequest.create({
      data: {
        requestNo,
        employeeId,
        leaveTypeId: c.type.id,
        fromDate: dd(input.fromDate),
        toDate: dd(input.toDate),
        halfDay: single ? input.halfDay : 'NONE',
        fromSession: single ? 'FULL' : input.fromSession,
        toSession: single ? 'FULL' : input.toSession,
        days: c.preview.totalDays,
        paidDays: c.preview.paidDays,
        lopDays: c.preview.lopDays,
        sandwichDays: c.preview.sandwichDays,
        dayBreakdown: c.days as unknown as Prisma.InputJsonValue,
        reason: input.reason || null,
        attachmentFileId: input.attachmentFileId ?? null,
        status: 'PENDING',
        approverEmployeeId: approver?.id ?? null,
        approverSource: opts.system ? 'SYSTEM' : opts.onBehalf ? 'HR_ON_BEHALF' : auto ? AUTO_APPROVE_SOURCE : (approverRow?.source ?? 'RM'),
        autoReason: opts.system?.autoReason ?? null,
        approvalStage: hrFirst ? 'HR' : 'MANAGER',
        notifyEmployeeIds: notify,
        appliedByUserId: ctx.userId ?? null,
      } as any,
      include: requestInclude,
    });
    await this.recomputeYears(employeeId, c.type.id, c.days);
    await this.audit.record({ action: opts.onBehalf ? 'leave.request.applied_on_behalf' : 'leave.request.submitted', entity: 'LeaveRequest', entityId: req.id, meta: { requestNo, days: req.days, type: c.type.code, from: input.fromDate, to: input.toDate } });
    const label = `${c.type.name} · ${requestDatesLabel(req.fromDate, req.toDate, req.halfDay)} (${fmtDays(req.days)} ${req.days === 1 ? 'day' : 'days'})`;
    if (!opts.onBehalf && approver) {
      // At the HR step straight away: every HR user is asked, not just the fallback approver.
      const approverUsers = hrFirst ? await this.hrUsersExcept(employeeId) : await this.notifications.usersForEmployees([approver.id]);
      await this.notifications.notify({ userIds: approverUsers, type: 'leave.request', title: `Time-off request from ${c.emp.fullName}${hrFirst ? ' needs HR approval' : ''}`, body: `${label}${req.reason ? ` · ${req.reason}` : ''}`, link: '/leave?tab=team', from: c.emp.fullName, email: true });
      const ccUsers = await this.notifications.usersForEmployees(notify);
      await this.notifications.notify({ userIds: ccUsers, type: 'leave.cc', title: `${c.emp.fullName} will be on time off`, body: label, link: '/leave', from: c.emp.fullName });
    }
    // Auto-approved leave waits for nobody: no "waiting for approval" message to integrations.
    if (!auto) this.events.emit('leave.requested', { requestId: req.id, employeeId });
    if (auto) {
      // CEO / MD…: approved straight away, no approver and no alert to anyone below them. Only the
      // people they chose in Notify hear about it.
      const fyi = await this.notifications.usersForEmployees(notify);
      if (fyi.length) await this.notifications.notify({ userIds: fyi, type: 'leave.cc', title: `${c.emp.fullName} will be on time off`, body: label, link: '/leave', from: c.emp.fullName });
      return this.approve(req.id, undefined, { onBehalf: true, auto: true });
    }
    return (await this.rows([req]))[0]!;
  }

  private async recomputeYears(employeeId: string, leaveTypeId: string, days: { date: string }[]) {
    const years = new Set(days.map((d) => yearOf(d.date)));
    if (!years.size) years.add(yearOf(todayKey()));
    for (const y of years) await this.ledger.recompute(employeeId, leaveTypeId, y);
  }

  // ── detail ────────────────────────────────────────────────────────────

  private async load(id: string) {
    const r = await this.prisma.leaveRequest.findUnique({ where: { id }, include: { ...requestInclude, leaveType: true } });
    if (!r) throw notFound('Leave request');
    return r;
  }

  private async canView(r: { employeeId: string; approverEmployeeId: string | null; notifyEmployeeIds: string[] }): Promise<boolean> {
    const ctx = requireContext();
    const me = ctx.employeeId;
    if (hasPerm(ctx, 'leave.manage')) return true;
    if (!me) return false;
    if (r.employeeId === me || r.approverEmployeeId === me || r.notifyEmployeeIds.includes(me)) return true;
    if (hasPerm(ctx, 'leave.approve')) return (await this.org.reportTree(me)).includes(r.employeeId);
    return false;
  }

  async detail(id: string): Promise<LeaveRequestDetail> {
    const r = await this.load(id);
    if (!(await this.canView(r))) throw forbidden();
    const [row] = await this.rows([r as any]);
    const names = await this.names(r.notifyEmployeeIds);
    const timeline: { at: string; text: string }[] = [{ at: r.createdAt.toISOString(), text: `Applied for ${fmtDays(r.days)} ${r.days === 1 ? 'day' : 'days'}` }];
    const mgr = r as { managerApprovedAt?: Date | null; managerApprovedByName?: string | null };
    if (mgr.managerApprovedAt) timeline.push({ at: mgr.managerApprovedAt.toISOString(), text: `Approved by ${mgr.managerApprovedByName ?? 'the Reporting Manager'} (Reporting Manager)${r.status === 'PENDING' ? ' · waiting for HR' : ''}` });
    if (r.decidedAt) timeline.push({ at: r.decidedAt.toISOString(), text: `${row!.statusLabel} by ${r.decidedByName ?? 'approver'}${r.decisionNote ? ` · “${r.decisionNote}”` : ''}` });
    if (r.cancelRequestedAt) timeline.push({ at: r.cancelRequestedAt.toISOString(), text: `Cancellation requested${r.cancelReason ? ` · ${r.cancelReason}` : ''}` });
    if (r.cancelledAt) timeline.push({ at: r.cancelledAt.toISOString(), text: 'Cancelled' });
    let balanceAfter: number | null = null;
    if (r.leaveType.isPaid) balanceAfter = r.leaveType.isCompOff ? (await this.compOffAvailable(r.employeeId, todayKey(), r.leaveTypeId)).available : await this.balanceAvailable(r.employeeId, r.leaveTypeId, yearOf(dk(r.fromDate)));
    const doc = r.attachmentFileId ? await this.prisma.fileObject.findFirst({ where: { id: r.attachmentFileId }, select: { filename: true } }) : null;
    return {
      ...row!,
      breakdown: ((r.dayBreakdown as BreakdownDay[]) ?? []).map((d) => ({ ...d })),
      notify: r.notifyEmployeeIds.map((nid) => ({ id: nid, name: names.get(nid) ?? '—' })),
      timeline,
      // row.attachmentFileId is already limited to viewers who may open the file (toRequestRow).
      attachment: r.attachmentFileId ? { name: doc?.filename ?? 'Supporting document', canView: !!row!.attachmentFileId } : null,
      balanceAfter,
      teamOverlap: await this.teamOverlap(r.employeeId, dk(r.fromDate), dk(r.toDate)),
    };
  }

  private async teamOverlap(employeeId: string, from: DateKey, to: DateKey): Promise<number> {
    const emp = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { managerId: true } });
    if (!emp?.managerId) return 0;
    const off = await this.prisma.leaveRequest.findMany({
      where: { employeeId: { not: employeeId }, employee: { managerId: emp.managerId }, status: { in: ['PENDING', 'APPROVED'] }, fromDate: { lte: dd(to) }, toDate: { gte: dd(from) } },
      select: { employeeId: true },
    });
    return new Set(off.map((o) => o.employeeId)).size;
  }

  // ── decisions ─────────────────────────────────────────────────────────

  private assertDecider(r: { employeeId: string; approverEmployeeId: string | null }, opts?: { onBehalf?: boolean }) {
    const ctx = requireContext();
    if (opts?.onBehalf) return;
    const me = ctx.employeeId;
    if (me && r.employeeId === me) throw forbidden("You can't approve your own request");
    if (hasPerm(ctx, 'leave.manage')) return;
    if (!me || r.approverEmployeeId !== me || !hasPerm(ctx, 'leave.approve')) throw forbidden('Only the approver can act on this request');
  }

  private async markPayrollStale(employeeId: string, dates: string[]) {
    const periods = [...new Set(dates.map(periodOf))];
    if (!periods.length) return;
    const runs = await this.prisma.payrollRun.findMany({ where: { period: { in: periods }, status: 'CALCULATED' }, select: { id: true } });
    if (!runs.length) return;
    await this.prisma.payrollItem.updateMany({ where: { runId: { in: runs.map((r) => r.id) }, employeeId, status: { in: ['READY', 'TIMESHEET_PENDING', 'ON_HOLD'] } }, data: { status: 'STALE' } });
  }

  /**
   * A request the system books for an employee and approves at once (the late-arrival half day).
   * Runs without an approver; `by` is shown as the decider.
   */
  async applySystem(employeeId: string, input: ApplyCore, autoReason: string, by: string): Promise<LeaveRequestRow> {
    const req = await this.create(employeeId, input, { onBehalf: true, system: { autoReason } });
    return this.approve(req.id, undefined, { onBehalf: true, system: { by } });
  }

  /** Undo a system-booked request (its reason went away: late mark excused, punch corrected). */
  async cancelSystem(id: string, reason: string): Promise<void> {
    const r = await this.load(id);
    if (r.status === 'PENDING') {
      const upd = await this.prisma.leaveRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date(), cancelReason: reason, version: { increment: 1 } } });
      if (!upd.count) return;
      await this.recomputeYears(r.employeeId, r.leaveTypeId, (r.dayBreakdown as BreakdownDay[]) ?? []);
      this.events.emit('leave.decided', { requestId: r.id, employeeId: r.employeeId, status: 'WITHDRAWN' });
    } else if (r.status === 'APPROVED' || r.status === 'CANCELLATION_PENDING') {
      await this.doCancel(r, reason);
    }
  }

  /** HR users (leave.manage) to ask at the HR step — never the applicant themselves. */
  private async hrUsersExcept(employeeId: string): Promise<string[]> {
    const [hr, own] = await Promise.all([this.notifications.usersWithPermission('leave.manage'), this.notifications.usersForEmployees([employeeId])]);
    return hr.filter((u) => !own.includes(u));
  }

  /**
   * Two-level approval, manager step: the Reporting Manager approved; the request stays PENDING and
   * moves to HR. Nothing is booked yet (balance, attendance, payroll happen at the final approval).
   */
  private async approveManagerStep(r: Awaited<ReturnType<LeaveRequestsService['load']>>, comment?: string): Promise<LeaveRequestRow> {
    const ctx = requireContext();
    const by = ctx.userName ?? 'Reporting Manager';
    const upd = await this.prisma.leaveRequest.updateMany({
      where: { id: r.id, version: r.version, status: 'PENDING', approvalStage: 'MANAGER' } as any,
      data: { approvalStage: 'HR', managerApprovedAt: new Date(), managerApprovedByName: by, version: { increment: 1 } } as any,
    });
    if (!upd.count) throw new AppError(409, 'CONFLICT', 'This request was changed by someone else; refresh and try again');
    await this.audit.record({ action: 'leave.request.manager_approved', entity: 'LeaveRequest', entityId: r.id, meta: { from: 'MANAGER', to: 'HR', comment: comment || null } });
    const what = `${r.leaveType.name} · ${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)} (${fmtDays(r.days)} ${r.days === 1 ? 'day' : 'days'})`;
    const hrUsers = await this.hrUsersExcept(r.employeeId);
    await this.notifications.notify({ userIds: hrUsers, type: 'leave.request', title: `Time-off request from ${r.employee.fullName} needs HR approval`, body: `${what} · approved by ${by}${comment ? ` · “${comment}”` : ''}`, link: '/leave?tab=team', from: by, email: true });
    const own = await this.notifications.usersForEmployees([r.employeeId]);
    await this.notifications.notify({ userIds: own, type: 'leave.decided', title: `Your ${r.leaveType.name.toLowerCase()} (${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)}) was approved by ${by}`, body: `Waiting for HR approval${comment ? `\n“${comment}”` : ''}`, link: '/leave', from: by });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id: r.id }, include: requestInclude })]))[0]!;
  }

  async approve(id: string, comment?: string, opts?: { onBehalf?: boolean; system?: { by: string }; auto?: boolean }): Promise<LeaveRequestRow> {
    const r = await this.load(id);
    if (r.status !== 'PENDING') throw new AppError(409, 'LEAVE_STATE', 'This request is no longer pending');
    // Two-level approval (HR bookings on behalf and system bookings are final straight away).
    let checked = false;
    if (!opts?.onBehalf && (await this.twoLevel())) {
      const ctx = requireContext();
      const me = ctx.employeeId ?? null;
      if (me && r.employeeId === me) throw forbidden("You can't approve your own request");
      const stage = (r as { approvalStage?: string }).approvalStage === 'HR' ? 'HR' : 'MANAGER';
      const admin = isAdminCtx(ctx);
      if (!admin) {
        if (stage === 'MANAGER') {
          if (!me || r.approverEmployeeId !== me || !hasPerm(ctx, 'leave.approve')) {
            throw forbidden(hasPerm(ctx, 'leave.manage') ? 'Waiting for the Reporting Manager to approve first' : 'Only the approver can act on this request');
          }
          // An approver who is also HR gives both approvals at once; anyone else hands over to HR.
          if (!hasPerm(ctx, 'leave.manage')) return this.approveManagerStep(r, comment);
        } else if (!hasPerm(ctx, 'leave.manage')) {
          throw forbidden('Waiting for HR to approve');
        }
      }
      // Admin at any step, HR at the HR step (or an HR approver): final approval below.
      checked = true;
    }
    if (!checked) this.assertDecider(r, opts);
    const ctx = requireContext();
    const days = ((r.dayBreakdown as BreakdownDay[]) ?? []).filter((d) => d.units > 0);
    // The period may have been locked after the request was raised.
    await this.assertPeriodOpen(days, 'approved');
    // Re-check comp-off availability at approval time (grants may have expired).
    let consumed: { grantId: string; units: number }[] = [];
    if (r.leaveType.isCompOff) {
      const co = await this.compOffAvailable(r.employeeId, dk(r.fromDate), r.leaveTypeId, r.id);
      const res = consumeCompOff(co.grants, r.paidDays, dk(r.fromDate));
      if (res.shortfall > 0) throw new AppError(422, 'LEAVE_BLOCKED', 'Not enough comp-off balance left for this request');
      consumed = res.consumed;
    }
    const upd = await this.prisma.leaveRequest.updateMany({ where: { id, version: r.version, status: 'PENDING' }, data: { status: 'APPROVED', decidedAt: new Date(), decidedByName: opts?.system?.by ?? (opts?.auto ? 'Auto-approved' : null) ?? ctx.userName ?? 'HR', decisionNote: comment || null, version: { increment: 1 } } });
    if (!upd.count) throw new AppError(409, 'CONFLICT', 'This request was changed by someone else; refresh and try again');
    await this.prisma.leaveRequestDay.createMany({
      data: days.map((d) => ({ requestId: r.id, employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, date: dd(d.date), session: d.session, dayKind: d.kind, units: d.units, isSandwich: d.isSandwich, isPaid: d.isPaid, leaveYear: yearOf(d.date), active: true })) as any,
    });
    for (const c of consumed) {
      await this.prisma.compOffConsumption.create({ data: { grantId: c.grantId, requestId: r.id, units: c.units } as any });
      const g = await this.prisma.compOffGrant.findUniqueOrThrow({ where: { id: c.grantId } });
      const remaining = round2(g.remaining - c.units);
      await this.prisma.compOffGrant.update({ where: { id: g.id }, data: { remaining, status: remaining <= 0 ? 'USED' : 'PARTIALLY_USED' } });
    }
    const paidByYear = new Map<number, number>();
    for (const d of days) if (d.isPaid) paidByYear.set(yearOf(d.date), (paidByYear.get(yearOf(d.date)) ?? 0) + d.units);
    if (r.leaveType.isPaid) {
      await this.ledger.post([...paidByYear].map(([y, u]) => ({ employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, leaveYear: y, txType: 'AVAIL' as const, days: -u, effectiveDate: dk(r.fromDate), requestId: r.id, note: r.requestNo })));
    }
    await this.recomputeYears(r.employeeId, r.leaveTypeId, days);
    await this.markPayrollStale(r.employeeId, days.map((d) => d.date));
    await this.audit.record({ action: opts?.system ? 'leave.request.system_booked' : opts?.auto ? 'leave.request.auto_approved' : opts?.onBehalf ? 'leave.request.approved_on_behalf' : 'leave.request.approved', entity: 'LeaveRequest', entityId: r.id, meta: { from: 'PENDING', to: 'APPROVED', days: r.days } });
    // System bookings send their own, specific notification; auto-approved ones need none (the applicant just saw it).
    if (!opts?.system && !opts?.auto) {
      const users = await this.notifications.usersForEmployees([r.employeeId]);
      await this.notifications.notify({ userIds: users, type: 'leave.decided', title: `Your ${r.leaveType.name.toLowerCase()} (${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)}) was approved`, body: comment || undefined, link: '/leave', from: ctx.userName ?? 'Reporting Manager', email: true });
    }
    this.events.emit('leave.decided', { requestId: r.id, employeeId: r.employeeId, status: 'APPROVED' });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })]))[0]!;
  }

  async reject(id: string, comment: string): Promise<LeaveRequestRow> {
    const r = await this.load(id);
    if (r.status !== 'PENDING') throw new AppError(409, 'LEAVE_STATE', 'This request is no longer pending');
    this.assertDecider(r);
    const ctx = requireContext();
    // Two-level approval: once the manager has approved, only HR / Admin can still turn it down.
    if ((r as { approvalStage?: string }).approvalStage === 'HR' && !hasPerm(ctx, 'leave.manage') && (await this.twoLevel())) throw forbidden('This request is already with HR');
    const upd = await this.prisma.leaveRequest.updateMany({ where: { id, version: r.version, status: 'PENDING' }, data: { status: 'REJECTED', decidedAt: new Date(), decidedByName: ctx.userName ?? 'Approver', decisionNote: comment, version: { increment: 1 } } });
    if (!upd.count) throw new AppError(409, 'CONFLICT', 'This request was changed by someone else; refresh and try again');
    await this.recomputeYears(r.employeeId, r.leaveTypeId, (r.dayBreakdown as BreakdownDay[]) ?? []);
    await this.audit.record({ action: 'leave.request.rejected', entity: 'LeaveRequest', entityId: r.id, meta: { from: 'PENDING', to: 'REJECTED', comment } });
    const users = await this.notifications.usersForEmployees([r.employeeId]);
    await this.notifications.notify({ userIds: users, type: 'leave.decided', title: `Your ${r.leaveType.name.toLowerCase()} (${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)}) was rejected`, body: comment, link: '/leave', from: ctx.userName ?? 'Reporting Manager', email: true });
    this.events.emit('leave.decided', { requestId: r.id, employeeId: r.employeeId, status: 'REJECTED' });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })]))[0]!;
  }

  async withdraw(id: string): Promise<LeaveRequestRow> {
    const r = await this.load(id);
    const me = requireContext().employeeId;
    if (r.employeeId !== me) throw forbidden('Only the applicant can withdraw a request');
    if (r.autoReason) throw forbidden(LATE_HALF_DAY_LOCKED);
    if (r.status !== 'PENDING') throw new AppError(409, 'LEAVE_STATE', 'Only pending requests can be withdrawn');
    const upd = await this.prisma.leaveRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date(), version: { increment: 1 } } });
    if (!upd.count) throw new AppError(409, 'LEAVE_STATE', 'Only pending requests can be withdrawn');
    await this.recomputeYears(r.employeeId, r.leaveTypeId, (r.dayBreakdown as BreakdownDay[]) ?? []);
    await this.audit.record({ action: 'leave.request.withdrawn', entity: 'LeaveRequest', entityId: r.id });
    const users = await this.notifications.usersForEmployees([r.approverEmployeeId]);
    await this.notifications.notify({ userIds: users, type: 'leave.withdrawn', title: `${r.employee.fullName} withdrew a time-off request`, body: `${r.leaveType.name} · ${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)}`, link: '/leave?tab=team', from: r.employee.fullName });
    this.events.emit('leave.decided', { requestId: r.id, employeeId: r.employeeId, status: 'WITHDRAWN' });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })]))[0]!;
  }

  /**
   * Owner cancel: pending → withdraw; approved future → cancel; approved started → cancellation
   * request. HR cancels someone else's leave directly; their own follows the owner rules. Leave in a
   * finalized/paid payroll period can't be cancelled at all (see toRequestRow).
   */
  async cancel(id: string, reason?: string): Promise<LeaveRequestRow> {
    const r = await this.load(id);
    const ctx = requireContext();
    const own = r.employeeId === ctx.employeeId;
    const hrForOther = hasPerm(ctx, 'leave.manage') && !own;
    if (!own && !hrForOther) throw forbidden();
    if (r.autoReason && !hrForOther) throw forbidden(LATE_HALF_DAY_LOCKED);
    if (r.status === 'PENDING' && own) return this.withdraw(id);
    if (r.status !== 'APPROVED') throw new AppError(409, 'LEAVE_STATE', 'Only approved requests can be cancelled');
    await this.assertPayrollOpen(r);
    // Auto-approved leave (CEO / MD…) has no approver to ask: cancelled straight away.
    if (hrForOther || dk(r.fromDate) > todayKey() || r.approverSource === AUTO_APPROVE_SOURCE) return this.doCancel(r, reason);
    await this.assertPeriodOpen((r.dayBreakdown as BreakdownDay[]) ?? [], 'cancelled');
    const upd = await this.prisma.leaveRequest.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'CANCELLATION_PENDING', cancelReason: reason || null, cancelRequestedAt: new Date(), version: { increment: 1 } } });
    if (!upd.count) throw new AppError(409, 'LEAVE_STATE', 'Only approved requests can be cancelled');
    await this.audit.record({ action: 'leave.request.cancel_requested', entity: 'LeaveRequest', entityId: r.id, meta: { reason: reason ?? null } });
    const users = await this.notifications.usersForEmployees([r.approverEmployeeId]);
    await this.notifications.notify({ userIds: users, type: 'leave.cancel_requested', title: `${r.employee.fullName} asked to cancel approved leave`, body: `${r.leaveType.name} · ${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)}${reason ? ` · ${reason}` : ''}`, link: '/leave?tab=team', from: r.employee.fullName, email: true });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })]))[0]!;
  }

  async decideCancellation(id: string, approve: boolean, comment?: string | null): Promise<LeaveRequestRow> {
    const r = await this.load(id);
    if (r.status !== 'CANCELLATION_PENDING') throw new AppError(409, 'LEAVE_STATE', 'No cancellation is pending on this request');
    this.assertDecider(r);
    if (approve) {
      // The request may have been raised before that month's payroll was finalized.
      await this.assertPayrollOpen(r);
      return this.doCancel(r, r.cancelReason ?? undefined);
    }
    // The comment typed in the Reject dialog is kept and sent to the employee (L21: it used to be dropped).
    const note = comment?.trim() || null;
    const upd = await this.prisma.leaveRequest.updateMany({ where: { id, status: 'CANCELLATION_PENDING' }, data: { status: 'APPROVED', version: { increment: 1 }, ...(note ? { decisionNote: `Cancellation declined: ${note}` } : {}) } });
    if (!upd.count) throw new AppError(409, 'LEAVE_STATE', 'No cancellation is pending on this request');
    await this.audit.record({ action: 'leave.request.cancel_rejected', entity: 'LeaveRequest', entityId: r.id, meta: { comment: note } });
    const users = await this.notifications.usersForEmployees([r.employeeId]);
    await this.notifications.notify({
      userIds: users,
      type: 'leave.decided',
      title: 'Your cancellation request was declined',
      body: `${r.leaveType.name} · ${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)} stays approved${note ? `\n“${note}”` : ''}`,
      link: '/leave',
      from: requireContext().userName ?? undefined,
    });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id }, include: requestInclude })]))[0]!;
  }

  private async doCancel(r: Awaited<ReturnType<LeaveRequestsService['load']>>, reason?: string): Promise<LeaveRequestRow> {
    const today = todayKey();
    // Cancelling gives the dates back to attendance: not inside a locked period.
    await this.assertPeriodOpen((r.dayBreakdown as BreakdownDay[]) ?? [], 'cancelled');
    // Claim the transition first, only from the status the caller checked: a double click (or HR and
    // the approver at once) cancels — and refunds the balance — exactly once; the other call fails.
    const claimed = await this.prisma.leaveRequest.updateMany({ where: { id: r.id, status: r.status }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason ?? r.cancelReason, version: { increment: 1 } } });
    if (!claimed.count) throw new AppError(409, 'LEAVE_STATE', 'This request was already cancelled or changed; refresh and try again');
    const days = await this.prisma.leaveRequestDay.findMany({ where: { requestId: r.id, active: true } });
    await this.prisma.leaveRequestDay.updateMany({ where: { requestId: r.id }, data: { active: false } });
    // Comp-off consumption reversal (only restorable while the grant is unexpired).
    const cons = await this.prisma.compOffConsumption.findMany({ where: { requestId: r.id, reversedAt: null } });
    let expiredUnits = 0;
    for (const c of cons) {
      const g = await this.prisma.compOffGrant.findUnique({ where: { id: c.grantId } });
      await this.prisma.compOffConsumption.update({ where: { id: c.id }, data: { reversedAt: new Date() } });
      if (!g) continue;
      if (dk(g.expiresOn) >= today) {
        const remaining = round2(g.remaining + c.units);
        await this.prisma.compOffGrant.update({ where: { id: g.id }, data: { remaining, status: remaining >= g.units ? 'APPROVED' : 'PARTIALLY_USED' } });
      } else expiredUnits += c.units;
    }
    const paidByYear = new Map<number, number>();
    for (const d of days) if (d.isPaid) paidByYear.set(d.leaveYear, (paidByYear.get(d.leaveYear) ?? 0) + d.units);
    if (r.leaveType.isPaid) {
      const entries = [...paidByYear].map(([y, u]) => ({ employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, leaveYear: y, txType: 'AVAIL_REVERSAL' as 'AVAIL_REVERSAL' | 'EXPIRY', days: u, effectiveDate: today, requestId: r.id, note: `Cancelled ${r.requestNo}` }));
      // Comp-off from an already-expired grant is not restored: the reversal is offset by an expiry.
      if (expiredUnits > 0) entries.push({ employeeId: r.employeeId, leaveTypeId: r.leaveTypeId, leaveYear: yearOf(today), txType: 'EXPIRY', days: -round2(expiredUnits), effectiveDate: today, requestId: r.id, note: 'Grant expired before cancellation' });
      await this.ledger.post(entries);
    }
    await this.recomputeYears(r.employeeId, r.leaveTypeId, days.map((d) => ({ date: dk(d.date) })));
    await this.markPayrollStale(r.employeeId, days.map((d) => dk(d.date)));
    await this.audit.record({ action: 'leave.request.cancelled', entity: 'LeaveRequest', entityId: r.id, meta: { reason: reason ?? null } });
    const ctx = requireContext();
    const notifyIds = ctx.employeeId === r.employeeId ? [r.approverEmployeeId] : [r.employeeId];
    const users = await this.notifications.usersForEmployees(notifyIds);
    await this.notifications.notify({ userIds: users, type: 'leave.cancelled', title: `Time off cancelled: ${r.employee.fullName}`, body: `${r.leaveType.name} · ${requestDatesLabel(r.fromDate, r.toDate, r.halfDay)}`, link: '/leave', from: ctx.userName ?? 'System' });
    this.events.emit('leave.decided', { requestId: r.id, employeeId: r.employeeId, status: 'CANCELLED' });
    return (await this.rows([await this.prisma.leaveRequest.findUniqueOrThrow({ where: { id: r.id }, include: requestInclude })]))[0]!;
  }

  // ── team / admin lists ────────────────────────────────────────────────

  /** Scope of employees whose requests the viewer may decide: HR → everyone; approver → reports tree + requests routed to them. */
  private async teamWhere(): Promise<Prisma.LeaveRequestWhereInput> {
    const ctx = requireContext();
    const me = ctx.employeeId ?? '__none__';
    if (hasPerm(ctx, 'leave.manage')) return { employeeId: { not: me } };
    const tree = await this.org.reportTree(me);
    return { OR: [{ approverEmployeeId: me }, { employeeId: { in: tree } }], employeeId: { not: me } };
  }

  async teamRequests(tab: 'PENDING' | 'HISTORY'): Promise<TeamRequestRow[]> {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'leave.approve') && !hasPerm(ctx, 'leave.manage')) throw forbidden();
    const scope = await this.teamWhere();
    // Two-level approval: for a manager (not HR), a request they already sent on to HR is no longer
    // waiting for them; it shows under history as "Pending HR" until HR decides.
    const withHr = !hasPerm(ctx, 'leave.manage') && (await this.twoLevel());
    const waiting: Prisma.LeaveRequestWhereInput = withHr
      ? ({ OR: [{ status: 'CANCELLATION_PENDING' }, { status: 'PENDING', approvalStage: 'MANAGER' }] } as any)
      : { status: { in: ['PENDING', 'CANCELLATION_PENDING'] } };
    const where: Prisma.LeaveRequestWhereInput =
      tab === 'PENDING'
        ? { AND: [scope, waiting] }
        : { AND: [scope, { NOT: waiting }, { fromDate: { gte: dd(addDays(todayKey(), -90)) } }] };
    const reqs = await this.prisma.leaveRequest.findMany({ where, include: { ...requestInclude, leaveType: true }, orderBy: tab === 'PENDING' ? { createdAt: 'asc' } : { fromDate: 'desc' }, take: 100 });
    const rows = await this.rows(reqs as any);
    const out: TeamRequestRow[] = [];
    for (let i = 0; i < reqs.length; i++) {
      const r = reqs[i]!;
      const bal = r.leaveType.isPaid ? (r.leaveType.isCompOff ? (await this.compOffAvailable(r.employeeId, todayKey(), r.leaveTypeId)).available : await this.balanceAvailable(r.employeeId, r.leaveTypeId, yearOf(dk(r.fromDate)))) : null;
      out.push({ ...rows[i]!, kind: 'LEAVE', balanceAfter: bal, teamOverlap: tab === 'PENDING' ? await this.teamOverlap(r.employeeId, dk(r.fromDate), dk(r.toDate)) : 0, evidence: null });
    }
    // Pending comp-off credit requests routed to me (or all for HR).
    if (tab === 'PENDING') {
      const me = ctx.employeeId ?? '__none__';
      const grants = await this.prisma.compOffGrant.findMany({ where: { status: 'PENDING', employeeId: { not: me }, ...(hasPerm(ctx, 'leave.manage') ? {} : { approverEmployeeId: me }) }, include: { employee: { select: { fullName: true, empCode: true, department: { select: { name: true } } } } }, orderBy: { createdAt: 'asc' } });
      const coType = await this.prisma.leaveType.findFirst({ where: { isCompOff: true } });
      for (const g of grants) {
        out.push({
          id: g.id,
          requestNo: 'Comp-off credit',
          employeeId: g.employeeId,
          employeeName: g.employee.fullName,
          employeeCode: g.employee.empCode,
          department: g.employee.department?.name ?? null,
          leaveTypeId: coType?.id ?? '',
          typeCode: 'CO',
          typeName: 'Comp-off credit',
          fromDate: dk(g.workedDate),
          toDate: dk(g.workedDate),
          dates: `Worked ${dayMonth(dk(g.workedDate))}`,
          days: g.units,
          lopDays: 0,
          reason: g.reason,
          status: 'PENDING',
          statusLabel: 'Pending RM',
          approverId: g.approverEmployeeId,
          approverName: null,
          appliedOn: g.createdAt.toISOString(),
          decidedAt: null,
          decisionNote: null,
          autoReason: null,
          hasAttachment: false,
          attachmentFileId: null,
          payrollClosed: null,
          approvalStage: 'MANAGER',
          managerApprovedByName: null,
          can: { withdraw: false, cancel: false, requestCancel: false, approve: true, reject: true, decideCancellation: false },
          kind: 'COMP_OFF',
          balanceAfter: null,
          teamOverlap: 0,
          evidence: g.workedMinutes ? `Worked ${Math.floor(g.workedMinutes / 60)}h ${String(g.workedMinutes % 60).padStart(2, '0')}m` : null,
        });
      }
    }
    return out;
  }

  /** When the longest-waiting request routed to this approver arrived (inbox ageing). */
  async pendingOldestFor(employeeId: string, hr = false): Promise<Date | null> {
    const r = await this.prisma.leaveRequest.findFirst({ where: await this.waitingOnWhere(employeeId, hr), orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
    return r?.createdAt ?? null;
  }

  /**
   * Requests waiting on this person: routed to them (at the manager step, with two-level approval),
   * plus — for HR with two-level approval — every request at the HR step (never their own).
   */
  private async waitingOnWhere(employeeId: string, hr: boolean): Promise<Prisma.LeaveRequestWhereInput> {
    const twoLevel = await this.twoLevel();
    const mine: Prisma.LeaveRequestWhereInput = twoLevel
      ? ({ approverEmployeeId: employeeId, OR: [{ status: 'CANCELLATION_PENDING' }, { status: 'PENDING', approvalStage: 'MANAGER' }] } as any)
      : { approverEmployeeId: employeeId, status: { in: ['PENDING', 'CANCELLATION_PENDING'] } };
    const hrStep = { status: 'PENDING', approvalStage: 'HR' } as any;
    return { employeeId: { not: employeeId }, ...(twoLevel && hr ? { OR: [mine, hrStep] } : mine) };
  }

  /** Delegation started: requests waiting on `fromId` go to `toId` (if `toId` may decide leave; never their own). */
  async delegateAway(fromId: string, toId: string): Promise<number> {
    if (!(await this.org.canAct(toId, LEAVE_DECIDER_PERMS))) return 0;
    const open = await this.prisma.leaveRequest.findMany({ where: { approverEmployeeId: fromId, status: { in: ['PENDING', 'CANCELLATION_PENDING'] }, employeeId: { not: toId } }, select: { id: true } });
    for (const r of open) {
      await this.prisma.leaveRequest.update({ where: { id: r.id }, data: { approverEmployeeId: toId, approverSource: 'DELEGATED' } });
      await this.audit.record({ action: 'leave.request.delegated', entity: 'LeaveRequest', entityId: r.id, meta: { from: fromId, to: toId } });
    }
    return open.length;
  }

  /** Delegation over: delegated requests still with `toId` go back to whoever normal routing picks now. */
  async delegationEnded(fromId: string, toId: string): Promise<number> {
    const open = await this.prisma.leaveRequest.findMany({
      where: { approverEmployeeId: toId, approverSource: 'DELEGATED', status: { in: ['PENDING', 'CANCELLATION_PENDING'] } },
      select: { id: true, employeeId: true, employee: { select: { managerId: true } } },
    });
    let moved = 0;
    for (const r of open) {
      const next = await this.resolveApprover({ id: r.employeeId, managerId: r.employee.managerId });
      if (!next || next.id === toId || next.id === r.employeeId) continue;
      await this.prisma.leaveRequest.update({ where: { id: r.id }, data: { approverEmployeeId: next.id, approverSource: next.source } });
      await this.audit.record({ action: 'leave.request.delegation_returned', entity: 'LeaveRequest', entityId: r.id, meta: { from: toId, to: next.id, delegatedFrom: fromId } });
      moved++;
    }
    return moved;
  }

  async pendingCountFor(employeeId: string, hr = false): Promise<number> {
    const [a, b] = await Promise.all([
      this.prisma.leaveRequest.count({ where: await this.waitingOnWhere(employeeId, hr) }),
      this.prisma.compOffGrant.count({ where: { approverEmployeeId: employeeId, status: 'PENDING' } }),
    ]);
    return a + b;
  }

  async adminRequests(q: LeaveListQuery): Promise<Paginated<LeaveRequestRow> & { counts: Record<string, number> }> {
    if (!hasPerm(requireContext(), 'leave.manage')) throw forbidden();
    const base: Prisma.LeaveRequestWhereInput = {};
    if (q.leaveTypeId) base.leaveTypeId = q.leaveTypeId;
    if (q.departmentId) base.employee = { departmentId: q.departmentId };
    if (q.q) base.OR = [{ employee: { fullName: { contains: q.q, mode: 'insensitive' } } }, { employee: { empCode: { contains: q.q, mode: 'insensitive' } } }, { requestNo: { contains: q.q, mode: 'insensitive' } }];
    if (q.from) base.toDate = { gte: dd(q.from) };
    if (q.to) base.fromDate = { lte: dd(q.to) };
    if (q.year) base.AND = [{ fromDate: { gte: dd(`${q.year}-01-01`), lte: dd(`${q.year}-12-31`) } }];
    const statuses = statusFilter(q.status);
    const where: Prisma.LeaveRequestWhereInput = { ...base, ...(statuses ? { status: { in: statuses } } : {}) };
    const [total, reqs, grouped] = await Promise.all([
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.findMany({ where, include: requestInclude, orderBy: [{ fromDate: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.leaveRequest.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    ]);
    const counts: Record<string, number> = { ALL: 0 };
    for (const g of grouped) {
      counts[g.status] = g._count._all;
      counts.ALL! += g._count._all;
    }
    return { items: await this.rows(reqs), total, page: q.page, pageSize: q.pageSize, counts };
  }

  /** Dates (YYYY-MM-DD) of an employee's approved leave in a range, with units and paid flag (used by payroll). */
  async approvedDays(employeeIds: string[], from: DateKey, to: DateKey) {
    const rows = await this.prisma.leaveRequestDay.findMany({ where: { employeeId: { in: employeeIds }, active: true, date: { gte: dd(from), lte: dd(to) } }, include: { request: { select: { leaveType: { select: { code: true } } } } } });
    return rows.map((r) => ({ employeeId: r.employeeId, date: dk(r.date), units: r.units, isPaid: r.isPaid, dayKind: r.dayKind, code: r.request.leaveType.code }));
  }

  /** Every date an employee is (going to be) on leave — for "On leave today" consumers. */
  async onLeave(employeeId: string, date = todayKey()) {
    const rows = await this.prisma.leaveRequestDay.findMany({ where: { employeeId, date: dd(date), active: true }, include: { request: { include: { leaveType: true } } } });
    const d = rows[0];
    // Two halves on the date (e.g. a day split into a paid and an unpaid half) = the whole day.
    const session = rows.some((x) => x.session === 'FULL') || new Set(rows.map((x) => x.session)).size > 1 ? 'FULL' : d?.session;
    return d ? { onLeave: true, session, type: d.request.leaveType.name } : { onLeave: false };
  }

  eachRequestDay(from: DateKey, to: DateKey) {
    return eachDay(from, to);
  }
}
