import { Injectable } from '@nestjs/common';
import type { AttendanceRegularization } from '@prisma/client';
import { REGULARIZATION_TYPE_LABEL, type RegularizationInput, type RegularizationRow } from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { OrgService } from '../../../core/org/org.service';
import { hasPerm } from '../../../core/auth/decorators';
import { requireContext, type RequestContext } from '../../../core/context/request-context';
import { AppError, forbidden, notFound } from '../../../core/http/errors';
import { CrossReader } from '../cross';
import { attachmentError, CORRECTION_ATTACHMENT } from '../lib/attachments';
import { canExcuseLate } from '../lib/day-calc';
import { addDays, dateOf, dayLabel, istHm, istInstant, istKeyOf, keyOf, monthOf, monthRange, parseHm } from '../lib/time-utils';
import { AttendanceService } from './attendance.service';
import { PeriodLockService } from './period-lock.service';
import { PolicyService } from './policy.service';

/** Permissions that let someone decide an attendance correction routed to them (see RegularizationsController). */
export const CORRECTION_DECIDER_PERMS = ['attendance.regularize.approve', 'attendance.manage'] as const;

/** Attendance regularization (spec-time F). */
@Injectable()
export class RegularizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attendance: AttendanceService,
    private readonly policies: PolicyService,
    private readonly locks: PeriodLockService,
    private readonly cross: CrossReader,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly org: OrgService,
  ) {}

  async create(input: RegularizationInput): Promise<RegularizationRow> {
    const ctx = requireContext();
    const employeeId = this.org.myEmployeeId();
    const emp = await this.policies.employee(employeeId);
    if (!emp) throw notFound('Employee');
    const today = istKeyOf(new Date());
    if (input.date > today) throw new AppError(422, 'REGULARIZATION_FUTURE', "You can't regularize a future date");
    // Same policy column as My attendance shows for that day (HYBRID / WFH days use the effective one).
    const { policy } = await this.attendance.resolve(emp, input.date);
    if (input.date < addDays(today, -policy.regularizationWindowDays)) {
      throw new AppError(422, 'REGULARIZATION_WINDOW', `Corrections must be requested within ${policy.regularizationWindowDays} days`);
    }
    await this.locks.assertOpen(input.date);
    const leave = await this.cross.leaveDays([employeeId], input.date, input.date);
    if (leave.reduce((s, l) => s + l.units, 0) >= 1) throw new AppError(409, 'ON_LEAVE', 'You were on approved leave that day');
    const pending = await this.prisma.attendanceRegularization.findFirst({ where: { employeeId, date: dateOf(input.date), status: 'PENDING' } });
    if (pending) throw new AppError(409, 'REGULARIZATION_PENDING', 'A correction for this date is already pending');
    const { from, to } = monthRange(monthOf(input.date));
    const used = await this.prisma.attendanceRegularization.count({ where: { employeeId, date: { gte: dateOf(from), lte: dateOf(to) }, status: { in: ['PENDING', 'APPROVED'] } } });
    if (used >= policy.maxRegularizationsPerMonth) {
      throw new AppError(422, 'REGULARIZATION_LIMIT', `You've used all ${policy.maxRegularizationsPerMonth} corrections for this month`);
    }
    let inAt: Date | null = null;
    let outAt: Date | null = null;
    if (input.type === 'LATE_EXCUSE') {
      // Any late mark that counts toward the month — also an early leave counted as late (late by 0).
      const day = await this.prisma.attendanceDay.findFirst({ where: { employeeId, date: dateOf(input.date) }, select: { isLate: true, lateExcused: true } });
      if (!day || !canExcuseLate(day)) throw new AppError(422, 'NOT_LATE', 'There is no late mark to excuse on this date');
    } else {
      inAt = input.correctedIn ? istInstant(input.date, parseHm(input.correctedIn)) : null;
      outAt = input.correctedOut ? istInstant(input.date, parseHm(input.correctedOut)) : null;
      if (inAt && outAt && outAt <= inAt) outAt = new Date(outAt.getTime() + 86_400_000); // night shift out after midnight
      // The corrected day must end up as one complete span: a missing side comes from what was recorded.
      const span = await this.correctedSpan(employeeId, input.date, inAt, outAt);
      if (span.openNow) throw new AppError(422, 'PUNCHED_IN', "You're punched in right now · punch out first, then correct the day");
      if (!span.inAt || !span.outAt) throw new AppError(422, 'REGULARIZATION_INCOMPLETE', span.inAt ? 'Enter the punch-out time too' : 'Enter the punch-in time too', { fieldErrors: { [span.inAt ? 'correctedOut' : 'correctedIn']: ['Required for this correction'] } });
      if (span.outAt <= span.inAt) throw new AppError(422, 'REGULARIZATION_SPAN', 'The punch-out must be after the punch-in');
      if (span.outAt.getTime() - span.inAt.getTime() > 16 * 3600_000) throw new AppError(422, 'REGULARIZATION_SPAN', 'The corrected span can be at most 16 hours');
    }
    if (input.attachmentFileId) {
      const f = await this.prisma.fileObject.findFirst({ where: { id: input.attachmentFileId }, select: { ownerUserId: true, mime: true, size: true } });
      const err = attachmentError(f, ctx.userId, CORRECTION_ATTACHMENT);
      if (err) throw new AppError(422, 'ATTACHMENT_INVALID', err, { fieldErrors: { attachmentFileId: [err] } });
    }
    // First manager up the line who can approve corrections (a manager without that permission is
    // skipped); nobody → null, and HR (attendance.manage) gets it, as before.
    const approver = (await this.org.approverUpChain(employeeId, emp.managerId, CORRECTION_DECIDER_PERMS))?.id ?? null;
    const row = await this.prisma.attendanceRegularization.create({
      data: {
        employeeId,
        date: dateOf(input.date),
        type: input.type,
        requestedIn: inAt,
        requestedOut: outAt,
        reason: input.reason,
        attachmentFileId: input.attachmentFileId ?? null,
        approverEmployeeId: approver,
      } as any,
    });
    await this.audit.record({ action: 'regularization.requested', entity: 'AttendanceRegularization', entityId: row.id, meta: { date: input.date, type: input.type } });
    const approverUsers = approver ? await this.notifications.usersForEmployees([approver]) : await this.notifications.usersWithPermission('attendance.manage');
    await this.notifications.notify({
      userIds: approverUsers,
      type: 'regularization.requested',
      title: `${emp.fullName} requested an attendance correction for ${dayLabel(input.date)}`,
      body: `${REGULARIZATION_TYPE_LABEL[input.type]} · ${input.reason}`,
      link: '/approvals?tab=corrections',
      from: emp.fullName,
      email: true,
    });
    for (const u of approverUsers) this.realtime.toUser(u, 'approvals.counts', {});
    return (await this.rows([row]))[0]!;
  }

  async mine(month?: string): Promise<RegularizationRow[]> {
    const employeeId = this.org.myEmployeeId();
    const where: any = { employeeId };
    if (month) {
      const { from, to } = monthRange(month);
      where.date = { gte: dateOf(from), lte: dateOf(to) };
    }
    return this.rows(await this.prisma.attendanceRegularization.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50 }));
  }

  async cancel(id: string) {
    const employeeId = this.org.myEmployeeId();
    const r = await this.prisma.attendanceRegularization.findFirst({ where: { id, employeeId } });
    if (!r) throw notFound('Correction request');
    if (r.status !== 'PENDING') throw new AppError(409, 'NOT_PENDING', 'Only pending requests can be cancelled');
    const upd = await this.prisma.attendanceRegularization.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CANCELLED', decidedAt: new Date() } });
    if (!upd.count) throw new AppError(409, 'NOT_PENDING', 'This request was decided in the meantime · refresh to see the result');
    await this.audit.record({ action: 'regularization.cancelled', entity: 'AttendanceRegularization', entityId: id });
    return { ok: true };
  }

  /** Scope: HR (attendance.manage) sees all; others see requests routed to them. */
  private scopeWhere(ctx: RequestContext) {
    if (hasPerm(ctx, 'attendance.manage')) return {};
    return { approverEmployeeId: ctx.employeeId ?? '__none__' };
  }

  async list(status: string): Promise<RegularizationRow[]> {
    const ctx = requireContext();
    const where: any = { ...this.scopeWhere(ctx), ...(status && status !== 'ALL' ? { status } : {}) };
    if (ctx.employeeId) where.employeeId = { not: ctx.employeeId };
    return this.rows(await this.prisma.attendanceRegularization.findMany({ where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 100 }));
  }

  async pendingCount(ctx: RequestContext): Promise<number> {
    const where: any = { status: 'PENDING', ...this.scopeWhere(ctx) };
    if (ctx.employeeId) where.employeeId = { not: ctx.employeeId };
    return this.prisma.attendanceRegularization.count({ where });
  }

  private async loadForDecision(id: string) {
    const ctx = requireContext();
    const r = await this.prisma.attendanceRegularization.findFirst({ where: { id } });
    if (!r) throw notFound('Correction request');
    if (r.employeeId === ctx.employeeId) throw forbidden("You can't decide your own correction request");
    if (!hasPerm(ctx, 'attendance.manage') && r.approverEmployeeId !== ctx.employeeId) throw forbidden('This request is not routed to you');
    if (r.status !== 'PENDING') throw new AppError(409, 'NOT_PENDING', 'This request has already been decided');
    return { ctx, r };
  }

  /** Move a correction out of PENDING only if it still is (409 NOT_PENDING when someone got there first). */
  private async claim(id: string, data: { status: 'APPROVED' | 'REJECTED'; decidedAt: Date; decidedByName: string | null; decisionComment: string | null }) {
    const upd = await this.prisma.attendanceRegularization.updateMany({ where: { id, status: 'PENDING' }, data });
    if (!upd.count) throw new AppError(409, 'NOT_PENDING', 'This request was already decided or cancelled by the employee · refresh the list');
  }

  /**
   * The span a correction leaves the day with: requested in/out, else the first recorded punch-in /
   * last real punch-out. openNow = today's session is still running (correct it after punching out).
   */
  private async correctedSpan(employeeId: string, date: string, requestedIn: Date | null, requestedOut: Date | null) {
    const sessions = await this.prisma.workSession.findMany({ where: { employeeId, attendanceDate: dateOf(date) }, orderBy: { startedAt: 'asc' } });
    const openNow = date === istKeyOf(new Date()) && sessions.some((s) => !s.endedAt);
    return {
      sessions,
      openNow,
      inAt: requestedIn ?? sessions[0]?.startedAt ?? null,
      outAt: requestedOut ?? sessions.filter((s) => s.endedAt && !s.autoClosed).at(-1)?.endedAt ?? null,
    };
  }

  async approve(id: string, comment?: string | null) {
    const { ctx, r } = await this.loadForDecision(id);
    const date = keyOf(r.date);
    await this.locks.assertOpen(date);
    let span: Awaited<ReturnType<RegularizationService['correctedSpan']>> | null = null;
    if (r.requestedIn || r.requestedOut) {
      span = await this.correctedSpan(r.employeeId, date, r.requestedIn, r.requestedOut);
      if (span.openNow) throw new AppError(409, 'PUNCHED_IN', `${(await this.policies.employee(r.employeeId))?.fullName ?? 'The employee'} is punched in right now · approve after they punch out`);
      // Never leave an open session behind (it would block their next punch-in).
      if (!span.inAt || !span.outAt || span.outAt <= span.inAt) throw new AppError(422, 'REGULARIZATION_INCOMPLETE', 'This correction has no complete in–out span · reject it and ask for both times');
    }
    // Claim the decision first, only while still pending: the employee cancelling (or a second approver)
    // at the same moment → exactly one wins, the other gets NOT_PENDING and no punches are rewritten.
    await this.claim(id, { status: 'APPROVED', decidedAt: new Date(), decidedByName: ctx.userName ?? null, decisionComment: comment ?? null });
    // Replace conflicting punches: accepted punches on that day in the corrected direction are superseded.
    if (span) {
      const { sessions } = span;
      const inAt = span.inAt!;
      const outAt = span.outAt!;
      const punchIds = sessions.flatMap((s) => [s.inPunchId, s.outPunchId].filter((x): x is string => !!x));
      if (punchIds.length) await this.prisma.attendancePunch.updateMany({ where: { id: { in: punchIds } }, data: { status: 'SUPERSEDED' } });
      await this.prisma.workSession.deleteMany({ where: { employeeId: r.employeeId, attendanceDate: r.date } });
      const pin = await this.prisma.attendancePunch.create({
        data: { employeeId: r.employeeId, attendanceDate: r.date, punchedAt: inAt, direction: 'IN', source: 'REGULARIZATION', status: 'ACCEPTED', regularizationId: r.id, createdByName: ctx.userName ?? null } as any,
      });
      const pout = await this.prisma.attendancePunch.create({
        data: { employeeId: r.employeeId, attendanceDate: r.date, punchedAt: outAt, direction: 'OUT', source: 'REGULARIZATION', status: 'ACCEPTED', regularizationId: r.id, createdByName: ctx.userName ?? null } as any,
      });
      await this.prisma.workSession.create({
        data: { employeeId: r.employeeId, attendanceDate: r.date, inPunchId: pin.id, outPunchId: pout.id, startedAt: inAt, endedAt: outAt, source: 'REGULARIZATION' } as any,
      });
    }
    const saved = await this.prisma.attendanceRegularization.findFirstOrThrow({ where: { id } });
    await this.attendance.recomputeDay(r.employeeId, date);
    await this.audit.record({ action: 'regularization.approved', entity: 'AttendanceRegularization', entityId: id, meta: { date, type: r.type } });
    await this.notifyEmployee(saved, `Attendance correction for ${dayLabel(date)} approved`, comment);
    return (await this.rows([saved]))[0]!;
  }

  async reject(id: string, comment: string) {
    const { ctx, r } = await this.loadForDecision(id);
    await this.claim(id, { status: 'REJECTED', decidedAt: new Date(), decidedByName: ctx.userName ?? null, decisionComment: comment });
    const saved = await this.prisma.attendanceRegularization.findFirstOrThrow({ where: { id } });
    await this.audit.record({ action: 'regularization.rejected', entity: 'AttendanceRegularization', entityId: id, meta: { date: keyOf(r.date), comment } });
    await this.notifyEmployee(saved, `Attendance correction for ${dayLabel(keyOf(r.date))} rejected`, comment);
    return (await this.rows([saved]))[0]!;
  }

  private async notifyEmployee(r: AttendanceRegularization, title: string, comment?: string | null) {
    const ctx = requireContext();
    const users = await this.notifications.usersForEmployees([r.employeeId]);
    await this.notifications.notify({ userIds: users, type: 'regularization.decided', title, body: comment ?? undefined, link: '/attendance', from: ctx.userName ?? 'Manager' });
    if (ctx.userId) this.realtime.toUser(ctx.userId, 'approvals.counts', {});
  }

  async rows(list: AttendanceRegularization[]): Promise<RegularizationRow[]> {
    if (!list.length) return [];
    const empIds = [...new Set(list.flatMap((r) => [r.employeeId, r.approverEmployeeId].filter((x): x is string => !!x)))];
    const emps = await this.prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, fullName: true } });
    const names = new Map(emps.map((e) => [e.id, e.fullName]));
    // What was recorded before the correction: the day as computed (pending) / the superseded punches (decided).
    const days = await this.prisma.attendanceDay.findMany({ where: { OR: list.map((r) => ({ employeeId: r.employeeId, date: r.date })) }, select: { employeeId: true, date: true, firstInAt: true, lastOutAt: true } });
    const dayOf = (r: AttendanceRegularization) => days.find((d) => d.employeeId === r.employeeId && keyOf(d.date) === keyOf(r.date));
    // Approve rewrites a locked day and always fails there; tell the approver up front (L15).
    const lockedDates = new Set<string>();
    for (const date of new Set(list.filter((r) => r.status === 'PENDING').map((r) => keyOf(r.date)))) {
      if (await this.locks.isLocked(date)) lockedDates.add(date);
    }
    const out: RegularizationRow[] = [];
    for (const r of list) {
      const date = keyOf(r.date);
      const recorded = r.status === 'PENDING' ? dayOf(r) : null;
      const devicePunches =
        r.status === 'PENDING'
          ? (await this.prisma.attendancePunch.count({ where: { employeeId: r.employeeId, attendanceDate: r.date, source: { in: ['BIOMETRIC', 'DESKTOP'] }, status: 'ACCEPTED', createdAt: { gt: r.createdAt } } })) > 0
          : false;
      out.push({
        id: r.id,
        employeeId: r.employeeId,
        employeeName: names.get(r.employeeId) ?? '—',
        date,
        dateLabel: dayLabel(date),
        type: r.type,
        typeLabel: REGULARIZATION_TYPE_LABEL[r.type],
        requestedIn: istHm(r.requestedIn),
        requestedOut: istHm(r.requestedOut),
        reason: r.reason,
        status: r.status,
        approverName: r.approverEmployeeId ? (names.get(r.approverEmployeeId) ?? null) : 'HR',
        decidedByName: r.decidedByName,
        decisionComment: r.decisionComment,
        createdAt: r.createdAt.toISOString(),
        devicePunchesNow: devicePunches,
        attachmentFileId: r.attachmentFileId,
        recordedIn: istHm(recorded?.firstInAt ?? null),
        recordedOut: istHm(recorded?.lastOutAt ?? null),
        periodLocked: r.status === 'PENDING' && lockedDates.has(date),
      });
    }
    return out;
  }
}
