import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { AttendanceDay, PolicyAudience, PunchSource, WorkSession } from '@prisma/client';
import type {
  AwayBreakResult,
  TrackerAttendanceClock,
  AttendanceDayRow,
  AttendanceMonth,
  AttendanceTimeline,
  AttendanceToday,
  IdleSpanInput,
  IdleSpanResult,
  LatePrompt,
  PayrollInputRow,
  TeamToday,
  TimelineSegment,
  TimeDayStatus,
} from '@lexisora/shared';
import { DAY_STATUS_LABEL, isPunchExemptRole, PUNCH_EXEMPT_ROLE_KEYS } from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AuditService } from '../../../core/audit/audit.service';
import { EventsService } from '../../../core/registry/events.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { SettingsService } from '../../../core/settings/settings.service';
import { OrgService } from '../../../core/org/org.service';
import { getContext, type RequestContext } from '../../../core/context/request-context';
import { hasPerm } from '../../../core/auth/decorators';
import { AppError, forbidden, notFound } from '../../../core/http/errors';
import { CrossReader } from '../cross';
import {
  clockDeductedSeconds,
  computeDay,
  countsAsLateMark,
  inPrevNightShift,
  isCountedLate,
  isWeeklyOff,
  latePenaltyDays,
  overrideKeepsLateHalfDay,
  punchLateness,
  requiredMinutes,
  requiredWorkSeconds,
  secondHalfStart,
  shiftWindow,
  sourceLabel,
  summarizeMonth,
  unrecordedLopDays,
  type SourceKey,
} from '../lib/day-calc';
import { AWAY_PREFIX, freePart, idleSpanLabel, isOpenAway, splitByIdle, uncoveredMs } from '../lib/idle-spans';
import { monthTimesheetStatus, NOT_EMPTY_DRAFT, requiredWeeks } from '../lib/timesheet-calc';
import { KeyedLock } from '../lib/keyed-lock';
import { monthLockState } from '../lib/compliance';
import { TRACKER_NOT_PAIRED_MESSAGE, effectiveAudience, evaluatePunch, modeNote, trackerMode, webPunchAllowed, webPunchNeedsTracker, type GeoInput } from '../lib/policy';
import { addDays, dateOf, dayLabel, daysBetween, fmtMinute, istHm, istInstant, istKeyOf, keyOf, monthOf, monthRange, prevMonth, shortDur } from '../lib/time-utils';
import { PeriodLockService } from './period-lock.service';
import { EMP_SELECT, PolicyService, toLocationRules, toShiftLike, type EmployeeLite } from './policy.service';

export type PunchInput = {
  employeeId: string;
  /** Omit to toggle (biometric FIRST_LAST / ALTERNATE devices). */
  direction?: 'IN' | 'OUT';
  source: PunchSource;
  at?: Date;
  deviceId?: string | null;
  biometricDeviceId?: string | null;
  geo?: GeoInput;
  clientEventId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  locationId?: string | null;
  regularizationId?: string | null;
  /** Store the punch as UNKNOWN direction (FIRST_LAST biometric mode). */
  storeUnknownDirection?: boolean;
  /** Why a late punch-in is late (web / mobile ask before punching in; see latePrompt). */
  lateReason?: string | null;
  /** Acknowledged a late beyond the month's limit (first half becomes half-day leave). */
  lateAck?: boolean;
};

export type PunchOutcome = { ok: true; direction: 'IN' | 'OUT'; day: AttendanceDay | null; session: WorkSession; punchId: string; duplicate?: boolean };

const ACTIVE_STATUSES = ['ACTIVE', 'NOTICE_PERIOD'];
/** Why someone who isn't an active employee can't punch (web card and tracker). */
function inactiveMessage(status: string): string {
  if (status === 'ONBOARDING') return "You're still in onboarding, so you can't punch in yet. You become active on your joining date — if that has passed, ask HR to mark you active (People → Employees).";
  if (status === 'EXITED') return 'Your employment has ended, so you cannot punch in.';
  return 'Your employee record is not active. Ask HR to check your status (People → Employees).';
}
/** Sources where a person is at the screen and can be asked why they are late. */
const INTERACTIVE_SOURCES: PunchSource[] = ['WEB', 'MOBILE'];

@Injectable()
export class AttendanceService {
  private readonly log = new Logger('Attendance');
  /** One punch at a time per employee (two tabs / header + page buttons / device + web). */
  private readonly punchLock = new KeyedLock();
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyService,
    private readonly locks: PeriodLockService,
    private readonly cross: CrossReader,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
    private readonly org: OrgService,
    private readonly settings: SettingsService,
  ) {}

  // ── context resolution ──────────────────────────────────────────────────────
  async resolve(emp: EmployeeLite, date: string, opts: { biometricToday?: boolean } = {}) {
    const [shiftRow, wfh, bio] = await Promise.all([
      this.policies.shiftFor(emp, date),
      this.prisma.attendanceRegularization.findFirst({ where: { employeeId: emp.id, date: dateOf(date), type: 'WFH_FORGOT', status: 'APPROVED' }, select: { id: true } }),
      opts.biometricToday !== undefined
        ? Promise.resolve(opts.biometricToday)
        : this.prisma.attendancePunch.count({ where: { employeeId: emp.id, attendanceDate: dateOf(date), source: 'BIOMETRIC', status: 'ACCEPTED' } }).then((n) => n > 0),
    ]);
    const audience: PolicyAudience = effectiveAudience(emp.workMode, { wfhOverride: !!wfh, biometricToday: bio });
    const [policy, location] = await Promise.all([this.policies.get(audience), this.policies.locationFor(emp, audience)]);
    return { shift: toShiftLike(shiftRow), shiftRow, audience, policy, location };
  }

  private async openSession(employeeId: string) {
    return this.prisma.workSession.findFirst({ where: { employeeId, endedAt: null }, orderBy: { startedAt: 'desc' } });
  }

  // ── punch ───────────────────────────────────────────────────────────────────
  /**
   * Record a punch (web, desktop tracker, biometric, regularization, system). Throws
   * AppError(403,'PUNCH_NOT_ALLOWED'|'GEOFENCE_OUTSIDE'|'GEO_REQUIRED', msg), 409 STATE_CONFLICT,
   * 409 PERIOD_LOCKED, 409 ON_LEAVE, 422 LATE_REASON_REQUIRED (web / mobile late punch-in without
   * a reason). Exported for the tracker module (desktop punches).
   */
  async punch(input: PunchInput): Promise<PunchOutcome> {
    return this.punchLock.run(input.employeeId, () => this.punchNow(input));
  }

  private async punchNow(input: PunchInput): Promise<PunchOutcome> {
    const emp = await this.policies.employee(input.employeeId);
    if (!emp) throw notFound('Employee');
    if (!ACTIVE_STATUSES.includes(emp.status)) throw new AppError(403, 'EMPLOYEE_INACTIVE', inactiveMessage(emp.status));
    const at = input.at ?? new Date();
    const ctx = getContext();

    if (input.clientEventId) {
      const dup = await this.prisma.attendancePunch.findFirst({ where: { source: input.source, clientEventId: input.clientEventId } });
      if (dup) {
        const s = await this.prisma.workSession.findFirst({ where: { OR: [{ inPunchId: dup.id }, { outPunchId: dup.id }] } });
        if (s && dup.status === 'ACCEPTED') {
          const day = await this.prisma.attendanceDay.findFirst({ where: { employeeId: emp.id, date: dup.attendanceDate } });
          return { ok: true, direction: dup.direction === 'OUT' ? 'OUT' : 'IN', day, session: s, punchId: dup.id, duplicate: true };
        }
      }
    }

    let open = await this.openSession(emp.id);
    if (open) open = await this.closeIfStale(open, at);
    // Day a new session belongs to: the calendar day, or yesterday while inside yesterday's night shift.
    const inDay = open ? istKeyOf(at) : await this.shiftDayOf(emp, at);
    // Biometric FIRST_LAST: the first tap of the day is IN, every later tap moves the day's OUT.
    if (input.storeUnknownDirection && !open && !input.direction) {
      const last = await this.prisma.workSession.findFirst({ where: { employeeId: emp.id, attendanceDate: dateOf(inDay), endedAt: { not: null } }, orderBy: { startedAt: 'desc' } });
      if (last && last.endedAt! <= at) return this.extendLastOut(emp.id, last, at, input);
    }
    const direction: 'IN' | 'OUT' = input.direction ?? (open ? 'OUT' : 'IN');

    // Biometric double taps within 60 s are superseded (no state change).
    if (input.source === 'BIOMETRIC') {
      const recent = await this.prisma.attendancePunch.findFirst({
        where: { employeeId: emp.id, source: 'BIOMETRIC', status: 'ACCEPTED', punchedAt: { gte: new Date(at.getTime() - 60_000), lte: new Date(at.getTime() + 60_000) } },
      });
      if (recent) {
        const p = await this.prisma.attendancePunch.create({
          data: { employeeId: emp.id, attendanceDate: recent.attendanceDate, punchedAt: at, direction: 'UNKNOWN', source: 'BIOMETRIC', status: 'SUPERSEDED', rejectReason: 'DUPLICATE', biometricDeviceId: input.biometricDeviceId ?? null, clientEventId: input.clientEventId ?? null, locationId: input.locationId ?? null } as any,
        });
        const s = (await this.prisma.workSession.findFirst({ where: { OR: [{ inPunchId: recent.id }, { outPunchId: recent.id }] } }))!;
        const day = await this.prisma.attendanceDay.findFirst({ where: { employeeId: emp.id, date: recent.attendanceDate } });
        return { ok: true, direction: recent.direction === 'OUT' ? 'OUT' : 'IN', day, session: s, punchId: p.id, duplicate: true };
      }
    }

    const date = direction === 'OUT' && open ? keyOf(open.attendanceDate) : inDay;
    const reject = async (code: string, message: string, status = 403, geo?: { geoStatus: string; distanceM: number | null }) => {
      await this.prisma.attendancePunch.create({
        data: {
          employeeId: emp.id,
          attendanceDate: dateOf(date),
          punchedAt: at,
          direction,
          source: input.source,
          status: 'REJECTED',
          rejectReason: code,
          lat: input.geo?.lat ?? null,
          lng: input.geo?.lng ?? null,
          accuracyM: input.geo?.accuracyM != null ? Math.round(input.geo.accuracyM) : null,
          distanceM: geo?.distanceM ?? null,
          geoStatus: geo?.geoStatus ?? 'NOT_REQUIRED',
          ipAddress: input.ip ?? null,
          userAgent: input.userAgent?.slice(0, 250) ?? null,
          trackerDeviceId: input.deviceId ?? null,
          biometricDeviceId: input.biometricDeviceId ?? null,
          createdByName: ctx?.userName ?? null,
        } as any,
      });
      await this.audit.record({ action: 'punch.rejected', entity: 'AttendancePunch', entityId: emp.id, meta: { code, source: input.source, direction, date, geo: geo ?? null } as any });
      throw new AppError(status, code, message);
    };

    if (input.source !== 'REGULARIZATION' && (await this.locks.isLocked(date))) await reject('PERIOD_LOCKED', 'This date is in a locked attendance period', 409);
    if (direction === 'IN' && input.source !== 'BIOMETRIC' && input.source !== 'REGULARIZATION') {
      const leave = await this.cross.leaveDays([emp.id], date, date);
      if (leave.reduce((s, l) => s + l.units, 0) >= 1) await reject('ON_LEAVE', "You're on approved leave today · cancel the leave first", 409);
    }

    const r = await this.resolve(emp, date, input.source === 'BIOMETRIC' ? { biometricToday: true } : {});
    const decision = evaluatePunch({ source: input.source, direction, audience: r.audience, policy: r.policy, location: toLocationRules(r.location), openSessionSource: open?.source ?? null, geo: input.geo });
    if (!decision.allowed) await reject(decision.code, decision.message, 403, decision.geo);
    // Web and the installed (mobile) app alike — today() blocks both buttons the same way.
    if ((input.source === 'WEB' || input.source === 'MOBILE') && direction === 'IN' && webPunchNeedsTracker(r.audience, r.policy.trackerRequired) && !(await this.cross.activeTrackerDevices([emp.id]))) {
      await reject('TRACKER_NOT_PAIRED', TRACKER_NOT_PAIRED_MESSAGE, 403);
    }
    const geo = decision.geo;

    if (direction === 'IN' && open) await reject('STATE_CONFLICT', 'You are already punched in', 409);
    if (direction === 'OUT' && !open) await reject('STATE_CONFLICT', 'You are not punched in', 409);

    // Late first punch-in at the screen (no punch is stored until answered): within the month's
    // limit, ask why (the permission); beyond it, show what happens and ask for an acknowledgement.
    let lateReason: string | null = null;
    if (direction === 'IN' && INTERACTIVE_SOURCES.includes(input.source)) {
      const prompt = await this.latePrompt(emp, date, at, r);
      if (prompt) {
        const reason = input.lateReason?.trim() || null;
        if (prompt.reasonRequired && !reason) throw new AppError(422, 'LATE_REASON_REQUIRED', `You're ${shortDur(prompt.lateByMinutes)} late · tell us why before punching in`, prompt);
        if (prompt.overLimit && !input.lateAck && !reason) {
          throw new AppError(422, 'LATE_CONFIRM_REQUIRED', `Late ${prompt.lateCount} times this month · only ${prompt.lateAllowed} allowed · the first half of today becomes half-day leave`, prompt);
        }
        lateReason = reason;
      }
    }

    const punch = await this.prisma.attendancePunch.create({
      data: {
        employeeId: emp.id,
        attendanceDate: dateOf(date),
        punchedAt: at,
        direction: input.storeUnknownDirection ? 'UNKNOWN' : direction,
        source: input.source,
        status: 'ACCEPTED',
        locationId: input.locationId ?? r.location?.id ?? null,
        lat: input.geo?.lat ?? null,
        lng: input.geo?.lng ?? null,
        accuracyM: input.geo?.accuracyM != null ? Math.round(input.geo.accuracyM) : null,
        distanceM: geo.distanceM,
        geoStatus: geo.geoStatus,
        ipAddress: input.ip ?? null,
        userAgent: input.userAgent?.slice(0, 250) ?? null,
        trackerDeviceId: input.deviceId ?? null,
        biometricDeviceId: input.biometricDeviceId ?? null,
        regularizationId: input.regularizationId ?? null,
        clientEventId: input.clientEventId ?? null,
        createdByName: ctx?.userName ?? null,
      } as any,
    });
    let session: WorkSession;
    if (direction === 'IN') {
      session = await this.prisma.workSession.create({ data: { employeeId: emp.id, attendanceDate: dateOf(date), inPunchId: punch.id, startedAt: at, source: input.source, deviceId: input.deviceId ?? null } as any });
    } else {
      session = await this.prisma.workSession.update({ where: { id: open!.id }, data: { endedAt: at < open!.startedAt ? open!.startedAt : at, outPunchId: punch.id } });
    }
    // A sign-out break still running ends with any punch (at the punch-out, or where its session ended).
    await this.closeAway(emp.id, at);
    let day = await this.recomputeDay(emp.id, date);
    if (lateReason && day) day = await this.prisma.attendanceDay.update({ where: { id: day.id }, data: { lateReason, lateReasonAt: new Date() } });
    await this.audit.record({ action: 'punch.accepted', entity: 'AttendancePunch', entityId: punch.id, meta: { source: input.source, direction, date, geoStatus: geo.geoStatus, ...(day?.isLate && direction === 'IN' ? { lateByMinutes: day.lateByMinutes, lateReason } : {}) } });
    this.events.emit('attendance.punched', { employeeId: emp.id, date, direction, source: input.source });
    if (emp.userId) this.realtime.toUser(emp.userId, 'attendance.state', { state: direction, sessionStart: direction === 'IN' ? at.toISOString() : null, source: input.source });
    return { ok: true, direction, day, session, punchId: punch.id };
  }

  /**
   * Business day of a punch-in at `at`: the previous day while `at` is inside that day's night shift
   * (shift 22:00–06:00: a late punch-in at 00:40 is yesterday's shift, as its punch-out already is),
   * otherwise the calendar day.
   */
  private async shiftDayOf(emp: EmployeeLite, at: Date): Promise<string> {
    const today = istKeyOf(at);
    const prev = addDays(today, -1);
    return inPrevNightShift(at, prev, toShiftLike(await this.policies.shiftFor(emp, prev))) ? prev : today;
  }

  /** FIRST_LAST biometric: a later tap moves the day's last OUT instead of opening a new session. */
  private async extendLastOut(employeeId: string, last: WorkSession, at: Date, input: PunchInput): Promise<PunchOutcome> {
    const date = keyOf(last.attendanceDate);
    const punch = await this.prisma.attendancePunch.create({
      data: { employeeId, attendanceDate: last.attendanceDate, punchedAt: at, direction: 'UNKNOWN', source: input.source, status: 'ACCEPTED', biometricDeviceId: input.biometricDeviceId ?? null, clientEventId: input.clientEventId ?? null, locationId: input.locationId ?? null } as any,
    });
    if (last.outPunchId) await this.prisma.attendancePunch.updateMany({ where: { id: last.outPunchId }, data: { status: 'SUPERSEDED' } });
    const session = await this.prisma.workSession.update({ where: { id: last.id }, data: { endedAt: at, outPunchId: punch.id, autoClosed: false } });
    const day = await this.recomputeDay(employeeId, date);
    await this.audit.record({ action: 'punch.accepted', entity: 'AttendancePunch', entityId: punch.id, meta: { source: input.source, direction: 'OUT', date, mode: 'FIRST_LAST' } });
    return { ok: true, direction: 'OUT', day, session, punchId: punch.id };
  }

  /**
   * Is a punch-in at `at` late enough to ask why? Only the first punch-in of a working day, when the
   * policy asks for reasons. Returns the figures for the "You're late" dialog, or null.
   */
  async latePrompt(emp: EmployeeLite, date: string, at: Date, r: Awaited<ReturnType<AttendanceService['resolve']>>): Promise<LatePrompt | null> {
    const earlier = await this.prisma.workSession.count({ where: { employeeId: emp.id, attendanceDate: dateOf(date) } });
    if (earlier) return null;
    const [holidays, leaveRows, ordinal] = await Promise.all([this.policies.holidaysBetween(date, date), this.cross.leaveDays([emp.id], date, date), this.lateOrdinal(emp.id, date)]);
    const offDay = isWeeklyOff(date, r.shift) || !!this.policies.holidayName(holidays, date, this.holidayLocation(emp, r));
    const leave = CrossReader.leaveOnDay(leaveRows);
    const late = punchLateness({ date, at, shift: r.shift, offDay, plannedFirstHalf: !!leave?.plannedFirstHalf && leave.fraction < 1, ordinal });
    if (!late.isLate) return null;
    // Within the limit the reason is the permission (when HR asks for one); beyond it there is nothing
    // to permit — the notice is shown either way so the half day never comes as a surprise.
    const reasonRequired = r.policy.lateReasonRequired && !late.overLimit;
    if (!reasonRequired && !late.overLimit) return null;
    return {
      punchAt: istHm(at)!,
      shiftStart: istHm(late.expectedStart)!,
      graceMinutes: r.shift.graceMinutes,
      lateAfter: istHm(new Date(late.expectedStart.getTime() + r.shift.graceMinutes * 60_000))!,
      lateByMinutes: late.lateByMinutes,
      halfDay: late.lateHalfDay,
      halfDayAfterMinutes: r.shift.halfDayIfLateByMinutes || null,
      lateCount: ordinal,
      lateAllowed: r.shift.lateMarksAllowed ?? 0,
      overLimit: late.overLimit,
      reasonRequired,
      consequence: await this.lateConsequence(emp.id, date, r, { halfDay: late.lateHalfDay, overLimit: late.overLimit, ordinal }),
    };
  }

  /**
   * Place a late arrival on `date` takes among the month's late arrivals (1 = first): counted lates
   * on earlier days of the month + 1. Drives the shift's monthly limit.
   */
  async lateOrdinal(employeeId: string, date: string): Promise<number> {
    const { from } = monthRange(monthOf(date));
    if (from >= date) return 1;
    const earlier = await this.prisma.attendanceDay.findMany({ where: { employeeId, date: { gte: dateOf(from), lt: dateOf(date) }, isLate: true }, select: { isLate: true, lateExcused: true, status: true } });
    return earlier.filter(isCountedLate).length + 1;
  }

  /** What this late arrival costs, in words, from the shift and policy (dialog + month card share it). */
  private async lateConsequence(
    employeeId: string,
    date: string,
    r: Awaited<ReturnType<AttendanceService['resolve']>>,
    late: { halfDay: boolean; overLimit: boolean; ordinal: number },
  ): Promise<string> {
    const p = r.policy;
    const allowed = r.shift.lateMarksAllowed ?? 0;
    if (late.halfDay) {
      const why = late.overLimit
        ? `Late ${late.ordinal} times this month and only ${allowed} ${allowed === 1 ? 'is' : 'are'} allowed`
        : `More than ${shortDur(r.shift.halfDayIfLateByMinutes ?? 0)} late`;
      if (p.lateHalfDayAsLeave && p.latePenaltySource !== 'NONE' && date >= keyOf(p.lateHalfDayLeaveFrom)) {
        const code = (await this.settings.get<{ latePenaltyLeaveCode?: string }>('leave.settings', {})).latePenaltyLeaveCode || 'CL';
        return p.latePenaltySource === 'LOP'
          ? `${why}: the first half of today is booked as half-day leave without pay.`
          : `${why}: the first half of today is booked as half-day ${code} (leave without pay when ${code} runs out). It shows in your time off.`;
      }
      return `${why}: only the second half of today counts (half day).`;
    }
    if (allowed > 0) {
      return late.ordinal < allowed
        ? `Late ${late.ordinal} of ${allowed} allowed this month · no leave is cut. From late ${allowed + 1}, the first half of that day becomes half-day leave.`
        : `Late ${late.ordinal} of ${allowed} allowed this month · no leave is cut. Your next late this month makes the first half of that day half-day leave.`;
    }
    if (p.latePenaltySource === 'NONE') return 'This is recorded as a late mark. Late marks cost no leave.';
    const { from } = monthRange(monthOf(date));
    const marks = (await this.prisma.attendanceDay.findMany({ where: { employeeId, date: { gte: dateOf(from), lt: dateOf(date) } }, select: { isLate: true, lateExcused: true, status: true, lateHalfDay: true } })).filter(countsAsLateMark).length + 1;
    const rule = `every ${p.lateMarksPerPenalty === 1 ? '' : `${p.lateMarksPerPenalty} `}late mark${p.lateMarksPerPenalty === 1 ? '' : 's'} cost${p.lateMarksPerPenalty === 1 ? 's' : ''} ${p.latePenaltyDays} day`;
    const from2 = p.latePenaltySource === 'LOP' ? 'as loss of pay' : 'from your leave (loss of pay when it runs out)';
    return `Late mark ${marks} this month · ${rule} ${from2}, settled when payroll runs.`;
  }

  /** Admin / CEO don't punch in (isPunchExemptRole): no reminders, never late or absent. */
  async isPunchExempt(userId: string | null | undefined): Promise<boolean> {
    if (!userId) return false;
    const u = await this.prisma.user.findFirst({ where: { id: userId }, select: { role: { select: { key: true } } } });
    return isPunchExemptRole(u?.role?.key);
  }

  /** Holidays follow the employee's work location (as in timesheets, leave and payroll). */
  private holidayLocation(emp: EmployeeLite, r: { location: { id: string } | null }): string | null {
    return emp.workLocationId ?? r.location?.id ?? null;
  }

  /** Add / change the late reason of one of my days (biometric and desktop punch-ins can't ask). */
  async setLateReason(employeeId: string, date: string, reason: string) {
    const day = await this.prisma.attendanceDay.findFirst({ where: { employeeId, date: dateOf(date) } });
    if (!day || !day.isLate) throw new AppError(422, 'NOT_LATE', 'You were not late that day');
    if (day.isLocked) throw new AppError(409, 'PERIOD_LOCKED', 'This date is in a locked attendance period');
    const emp = await this.policies.employee(employeeId);
    if (!emp) throw notFound('Employee');
    const r = await this.resolve(emp, date);
    const today = istKeyOf(new Date());
    if (date < addDays(today, -r.policy.regularizationWindowDays)) throw new AppError(422, 'REGULARIZATION_WINDOW', `Late reasons can be added within ${r.policy.regularizationWindowDays} days`);
    const saved = await this.prisma.attendanceDay.update({ where: { id: day.id }, data: { lateReason: reason.trim(), lateReasonAt: new Date() } });
    await this.audit.record({ action: 'attendance.late_reason', entity: 'AttendanceDay', entityId: day.id, meta: { date, reason: reason.trim() } });
    if (emp.userId) this.realtime.toUser(emp.userId, 'attendance.day.updated', { date });
    return { ok: true, date, lateReason: saved.lateReason };
  }

  /** An open session from a previous day past its auto-close point is closed before a new punch. */
  private async closeIfStale(open: WorkSession, now: Date): Promise<WorkSession | null> {
    const date = keyOf(open.attendanceDate);
    if (date >= istKeyOf(now)) return open;
    const emp = await this.policies.employee(open.employeeId);
    if (!emp) return open;
    const r = await this.resolve(emp, date);
    const { expectedEnd } = shiftWindow(date, r.shift);
    if (now.getTime() < expectedEnd.getTime() + r.policy.missedPunchAutoCloseHours * 3600_000) return open;
    await this.autoClose(open, expectedEnd);
    return null;
  }

  /** Auto-close a forgotten session (desktop: at the last tracker activity; others become MISSED_PUNCH). */
  async autoClose(open: WorkSession, expectedEnd: Date) {
    const date = keyOf(open.attendanceDate);
    let end = expectedEnd;
    if (open.source === 'DESKTOP') {
      const segs = await this.cross.segments(open.employeeId, date, date);
      const last = segs.filter((s) => s.endAt > open.startedAt).at(-1);
      end = last?.endAt ?? expectedEnd;
    }
    if (end < open.startedAt) end = open.startedAt;
    // Claim the session first: the cron and a page load can race to close the same one.
    const claimed = await this.prisma.workSession.updateMany({ where: { id: open.id, endedAt: null }, data: { endedAt: end, autoClosed: true } });
    if (!claimed.count) return this.prisma.attendanceDay.findFirst({ where: { employeeId: open.employeeId, date: open.attendanceDate } });
    const punch = await this.prisma.attendancePunch.create({
      data: { employeeId: open.employeeId, attendanceDate: open.attendanceDate, punchedAt: end, direction: 'OUT', source: 'SYSTEM', status: 'ACCEPTED', createdByName: 'System (auto-close)' } as any,
    });
    await this.prisma.workSession.update({ where: { id: open.id }, data: { outPunchId: punch.id } });
    await this.closeAway(open.employeeId, end);
    const day = await this.recomputeDay(open.employeeId, date);
    if (open.source !== 'DESKTOP') {
      const userId = await this.org.userIdOf(open.employeeId);
      if (userId && !(await this.isPunchExempt(userId))) {
        await this.notifications.notify({ userIds: [userId], type: 'attendance.missedPunch', title: `Missed punch on ${dayLabel(date)}`, body: 'You did not punch out. Request a correction before the period is locked.', link: '/attendance', email: true });
      }
    }
    return day;
  }

  // ── day computation ─────────────────────────────────────────────────────────
  /** Recompute one AttendanceDay from punches/sessions, shift, holiday, leave and tracker data. */
  async recomputeDay(employeeId: string, date: Date | string, opts: { cascade?: boolean } = {}): Promise<AttendanceDay | null> {
    const key = typeof date === 'string' ? date : keyOf(date);
    const emp = await this.policies.employee(employeeId);
    if (!emp) return null;
    if (emp.joiningDate && key < keyOf(emp.joiningDate)) return null;
    if (emp.exitDate && key > keyOf(emp.exitDate)) return null;
    const existing = await this.prisma.attendanceDay.findFirst({ where: { employeeId, date: dateOf(key) } });
    if (existing?.isLocked) return existing;

    const sessions = await this.prisma.workSession.findMany({ where: { employeeId, attendanceDate: dateOf(key) }, orderBy: { startedAt: 'asc' } });
    const r = await this.resolve(emp, key, { biometricToday: sessions.some((s) => s.source === 'BIOMETRIC') });
    const [holidays, leaveRows, tracker, excuse, idleSpans, punchExempt] = await Promise.all([
      this.policies.holidaysBetween(key, key),
      this.cross.leaveDays([employeeId], key, key),
      this.cross.daySummary(employeeId, key),
      this.prisma.attendanceRegularization.findFirst({ where: { employeeId, date: dateOf(key), type: 'LATE_EXCUSE', status: 'APPROVED' }, select: { id: true } }),
      this.prisma.attendanceIdleSpan.findMany({ where: { employeeId, attendanceDate: dateOf(key) }, select: { startedAt: true, endedAt: true, reason: true } }),
      this.isPunchExempt(emp.userId),
    ]);
    // Web idle by the reason picked on return: Meeting = work, Break = break, anything else = idle.
    const spanMin = (reason: (r: string) => boolean) =>
      idleSpans.filter((s) => reason(s.reason)).reduce((m, s) => m + (s.endedAt.getTime() - s.startedAt.getTime()) / 60_000, 0);
    const webIdle = idleSpans.length ? { breakMinutes: spanMin((r) => r === 'BREAK'), idleMinutes: spanMin((r) => r !== 'BREAK' && r !== 'MEETING') } : null;
    const untrackedBreakMinutes = tracker ? (await this.untrackedBreakSec(employeeId, key, idleSpans)) / 60 : 0;
    const limited = (r.shift.lateMarksAllowed ?? 0) > 0;
    const now = new Date();
    const res = computeDay({
      date: key,
      today: istKeyOf(now),
      now,
      shift: r.shift,
      holidayName: this.policies.holidayName(holidays, key, this.holidayLocation(emp, r)),
      leave: CrossReader.leaveOnDay(leaveRows),
      sessions: sessions.map((s) => ({ startedAt: s.startedAt, endedAt: s.endedAt, source: s.source as SourceKey, autoClosed: s.autoClosed })),
      tracker: tracker ? { workedSec: tracker.workedSec, breakSec: tracker.breakSec, idleSec: tracker.idleSec, idleDeductedSec: tracker.idleDeductedSec } : null,
      webIdle,
      untrackedBreakMinutes,
      lateExcused: !!excuse,
      lateOrdinal: limited && sessions.length && !punchExempt ? await this.lateOrdinal(employeeId, key) : 0,
      policy: r.policy,
      punchExempt,
    });
    const overridden = !!existing?.overriddenByName;
    const data = {
      status: overridden ? existing!.status : res.status,
      presentFraction: overridden ? existing!.presentFraction : res.presentFraction,
      firstInAt: res.firstInAt,
      lastOutAt: res.lastOutAt,
      primarySource: res.primarySource,
      sourcesMask: res.sourcesMask,
      workedMinutes: res.workedMinutes,
      presenceMinutes: res.presenceMinutes,
      breakMinutes: res.breakMinutes,
      idleMinutes: res.idleMinutes,
      isLate: res.isLate,
      lateByMinutes: res.lateByMinutes,
      lateExcused: res.lateExcused,
      // An HR override that leaves no worked half (present, absent, …) drops the late half day, so
      // leave removes the half-day leave booked for it and a later recompute doesn't book it again.
      lateHalfDay: res.lateHalfDay && (!overridden || overrideKeepsLateHalfDay(existing!.status, existing!.presentFraction)),
      isEarlyOut: res.isEarlyOut,
      leaveFraction: res.leaveFraction,
      leaveTypeCode: res.leaveTypeCode,
      idleDeductibleMinutes: res.idleDeductibleMinutes,
      shiftId: r.shiftRow?.id ?? null,
      effectiveMode: r.audience,
      locationId: r.location?.id ?? null,
      expectedStart: res.expectedStart,
      expectedEnd: res.expectedEnd,
      holidayName: res.holidayName,
      recomputedAt: now,
    };
    // Upsert: two recomputes of a new day (punch + event) must not both try to create it.
    const day = existing
      ? await this.prisma.attendanceDay.update({ where: { id: existing.id }, data })
      : await this.prisma.attendanceDay.upsert({ where: { employeeId_date: { employeeId, date: dateOf(key) } }, create: { employeeId, date: dateOf(key), ...data } as any, update: data });

    // Leave books / undoes the late-arrival half day from this (see LeaveLateArrivalService).
    this.events.emit('attendance.dayComputed', {
      employeeId,
      date: key,
      status: day.status,
      lateHalfDay: day.lateHalfDay,
      lateByMinutes: day.lateByMinutes,
      lateOverLimit: res.lateOverLimit,
      lateAllowed: r.shift.lateMarksAllowed ?? 0,
      audience: r.audience,
    });
    // Under a monthly late limit, a day that starts / stops counting as a late (punch, late excuse,
    // correction) moves every later late of the month up or down by one: recompute those.
    const counted = (d: Pick<AttendanceDay, 'isLate' | 'lateExcused' | 'status'> | null) => !!d && isCountedLate(d);
    if (limited && opts.cascade !== false && counted(existing) !== counted(day)) {
      const { to } = monthRange(monthOf(key));
      const today = istKeyOf(now);
      const later = await this.prisma.attendanceDay.findMany({
        where: { employeeId, date: { gt: dateOf(key), lte: dateOf(to < today ? to : today) }, isLate: true, isLocked: false },
        select: { date: true },
        orderBy: { date: 'asc' },
      });
      for (const l of later) await this.recomputeDay(employeeId, keyOf(l.date), { cascade: false });
    }
    if ((day.status === 'HOLIDAY_WORKED' || day.status === 'WEEKLY_OFF_WORKED') && existing?.status !== day.status) {
      this.events.emit('attendance.compoff.eligible', { employeeId, date: key, fraction: res.presenceMinutes >= r.shift.minFullDayMinutes ? 1 : 0.5 });
    }
    if (emp.userId) this.realtime.toUser(emp.userId, 'attendance.day.updated', { date: key });
    return day;
  }

  async recomputeRange(employeeIds: string[] | null, from: string, to: string): Promise<number> {
    const ids = employeeIds ?? (await this.prisma.employee.findMany({ where: { status: { in: ACTIVE_STATUSES as any } }, select: { id: true } })).map((e) => e.id);
    const today = istKeyOf(new Date());
    let n = 0;
    for (const id of ids) {
      for (const d of daysBetween(from, to < today ? to : today)) {
        // One bad employee-day must not stop the rest of the run.
        try {
          if (await this.recomputeDay(id, d)) n++;
        } catch (e) {
          this.log.error(`recompute ${id} ${d}: ${(e as Error).message}`);
        }
      }
    }
    return n;
  }

  /**
   * Days still "in progress" (PENDING) after they ended — the night job didn't run (server down,
   * deploy) or failed. Recomputing turns them into their real status. Safe to run any time.
   */
  async finalizeStale(employeeIds?: string[]): Promise<number> {
    const today = istKeyOf(new Date());
    const stale = await this.prisma.attendanceDay.findMany({
      where: { status: 'PENDING', date: { lt: dateOf(today) }, isLocked: false, ...(employeeIds ? { employeeId: { in: employeeIds } } : {}) },
      select: { employeeId: true, date: true },
      take: 5000,
    });
    let n = 0;
    for (const d of stale) {
      try {
        if (await this.recomputeDay(d.employeeId, keyOf(d.date))) n++;
      } catch (e) {
        this.log.error(`finalize ${d.employeeId} ${keyOf(d.date)}: ${(e as Error).message}`);
      }
    }
    return n;
  }

  /**
   * Nightly (and at start-up): materialise every past day of the current month (up to yesterday) that
   * has no attendance row — the night job only ever did "yesterday", so a night it didn't run left a
   * hole that payroll used to pay as a normal day. A working day with no punches becomes ABSENT, an
   * off day WEEKLY_OFF / HOLIDAY, leave LEAVE (same computeDay rules). Idempotent: days that already
   * have a row are untouched; days before joining / after exit and locked dates are skipped.
   */
  async backfillMissingDays(now = new Date()): Promise<number> {
    const yesterday = addDays(istKeyOf(now), -1);
    const { from } = monthRange(monthOf(yesterday));
    const emps = await this.prisma.employee.findMany({ where: { status: { in: ACTIVE_STATUSES as any } }, select: { id: true, joiningDate: true, exitDate: true } });
    if (!emps.length) return 0;
    const rows = await this.prisma.attendanceDay.findMany({ where: { date: { gte: dateOf(from), lte: dateOf(yesterday) } }, select: { employeeId: true, date: true } });
    const have = new Set(rows.map((r) => `${r.employeeId}|${keyOf(r.date)}`));
    const open: string[] = [];
    for (const d of daysBetween(from, yesterday)) if (!(await this.locks.isLocked(d))) open.push(d);
    let n = 0;
    for (const e of emps) {
      for (const d of open) {
        if (have.has(`${e.id}|${d}`) || (e.joiningDate && d < keyOf(e.joiningDate)) || (e.exitDate && d > keyOf(e.exitDate))) continue;
        try {
          if (await this.recomputeDay(e.id, d)) n++;
        } catch (err) {
          this.log.error(`backfill ${e.id} ${d}: ${(err as Error).message}`);
        }
      }
    }
    return n;
  }

  // ── read models ─────────────────────────────────────────────────────────────
  async today(employeeId: string): Promise<AttendanceToday> {
    const emp = await this.policies.employee(employeeId);
    if (!emp) throw notFound('Employee');
    const now = new Date();
    let open = await this.openSession(emp.id);
    if (open) open = await this.closeIfStale(open, now);
    // The day of the shift still open (a night shift's punch-in day after midnight), else the calendar day.
    const date = open ? keyOf(open.attendanceDate) : istKeyOf(now);
    const sessions = await this.prisma.workSession.findMany({ where: { employeeId: emp.id, attendanceDate: dateOf(date) } });
    const r = await this.resolve(emp, date, { biometricToday: sessions.some((s) => s.source === 'BIOMETRIC') || open?.source === 'BIOMETRIC' });
    const loc = toLocationRules(r.location);
    const [leave, holidays, dayRow, clock] = await Promise.all([
      this.cross.leaveDays([emp.id], date, date),
      this.policies.holidaysBetween(date, date),
      this.prisma.attendanceDay.findFirst({ where: { employeeId: emp.id, date: dateOf(date) } }),
      this.clockParts(emp.id, date, open, sessions, now),
    ]);
    const onLeave = leave.reduce((s, l) => s + l.units, 0) >= 1;
    const leaveDay = CrossReader.leaveOnDay(leave);
    const lateAllowed = r.shift.lateMarksAllowed ?? 0;
    const lateToday = !!dayRow && isCountedLate(dayRow) && dayRow.lateByMinutes > 0;
    const lateCount = lateToday ? await this.lateOrdinal(emp.id, date) : 0;
    const offDay = isWeeklyOff(date, r.shift) || !!this.policies.holidayName(holidays, date, this.holidayLocation(emp, r));
    const { expectedStart } = shiftWindow(date, r.shift);
    const lateStart = leaveDay?.plannedFirstHalf && leaveDay.fraction < 1 ? secondHalfStart(expectedStart, r.shift) : expectedStart;
    // Punch-in only: an open session can always be punched out here.
    const noTracker = !open && webPunchNeedsTracker(r.audience, r.policy.trackerRequired) && !(await this.cross.activeTrackerDevices([emp.id]));
    const webAllowed = webPunchAllowed(r.policy, loc) && ACTIVE_STATUSES.includes(emp.status) && !onLeave && !noTracker;
    const canPunchOut = !!open && (open.source === 'WEB' || open.source === 'DESKTOP' || open.source === 'MOBILE');
    // The desktop tracker asks on its own once it has tracked today; the web asks only without it.
    const trackerToday = await this.cross.hasSegments(emp.id, date);
    let blockReason: string | null = null;
    if (!webAllowed) {
      if (!ACTIVE_STATUSES.includes(emp.status)) blockReason = inactiveMessage(emp.status);
      else if (onLeave) blockReason = "You're on approved leave today.";
      else if (r.audience === 'OFFICE' || loc?.punchMode === 'BIOMETRIC_ONLY') blockReason = 'Web punch disabled. Use the fingerprint sensor at the office entrance.';
      else if (noTracker && webPunchAllowed(r.policy, loc)) blockReason = TRACKER_NOT_PAIRED_MESSAGE;
      else if (r.policy.allowDesktopPunch) blockReason = 'Punch from the desktop tracker.';
      else blockReason = 'Web punch is disabled by HR policy.';
    }
    return {
      state: open ? 'IN' : 'OUT',
      title: open ? (clock.breakSince ? 'On break' : 'Punched in') : sessions.length ? 'Punched out' : 'Not punched in',
      openSessionStart: clock.openSessionStart,
      openSessionSource: (open?.source as AttendanceToday['openSessionSource']) ?? null,
      workedSecondsClosed: clock.workedSecondsClosed,
      deductedSeconds: clock.deductedSeconds,
      breakSince: clock.breakSince,
      serverNow: clock.serverNow,
      shift: { id: r.shiftRow?.id ?? null, name: r.shift.name, start: fmtMinute(r.shift.startMinute), end: fmtMinute(r.shift.endMinute) },
      effectiveMode: r.audience,
      workMode: emp.workMode,
      location: { id: r.location?.id ?? null, name: r.location?.name ?? '—' },
      webPunchAllowed: webAllowed,
      canPunchOut,
      blockReason,
      trackerNotPaired: blockReason === TRACKER_NOT_PAIRED_MESSAGE,
      modeNote: modeNote(r.audience, r.policy, loc),
      modeChip: `${r.audience === 'OFFICE' ? 'Office' : 'Remote / WFH'} · ${r.location?.name ?? '—'}`,
      trackerRequired: r.audience === 'REMOTE' && r.policy.trackerRequired,
      idleThresholdMinutes: r.policy.autoIdleMinutes,
      webIdleWatch: r.policy.autoIdleEnabled && !!open && open.source !== 'DESKTOP' && !trackerToday,
      requiredSeconds: requiredWorkSeconds(r.shift, offDay, Math.max(onLeave ? 1 : 0, leaveDay?.fraction ?? 0)),
      shiftDoneOnWeb: canPunchOut && open!.source !== 'DESKTOP' && !trackerToday,
      late: {
        workingDay: !offDay && !onLeave,
        shiftStart: istHm(lateStart)!,
        graceMinutes: r.shift.graceMinutes,
        lateAfter: istHm(new Date(lateStart.getTime() + r.shift.graceMinutes * 60_000))!,
        halfDayAfterMinutes: r.shift.halfDayIfLateByMinutes || null,
        reasonRequired: r.policy.lateReasonRequired,
        isLate: !!dayRow?.isLate && !dayRow.lateExcused && dayRow.lateByMinutes > 0,
        lateByMinutes: dayRow?.lateExcused ? 0 : (dayRow?.lateByMinutes ?? 0),
        lateHalfDay: !!dayRow?.lateHalfDay,
        reason: dayRow?.lateReason ?? null,
        lateCount,
        lateAllowed,
        lateOverLimit: lateToday && !!dayRow?.lateHalfDay && lateAllowed > 0 && lateCount > lateAllowed,
      },
    };
  }

  // ── the worked clock (web header / Today card and the desktop tracker show the same) ────────
  /**
   * worked = workedSecondsClosed − deductedSeconds + whole seconds since openSessionStart (until
   * breakSince). Deducted = break + deducted idle recorded today (tracker, or web idle when the
   * tracker has none) + web breaks the tracker did not record (signed out while punched in).
   */
  private async clockParts(employeeId: string, date: string, open: WorkSession | null, sessions: WorkSession[], now: Date): Promise<TrackerAttendanceClock> {
    const closedSec = sessions.filter((s) => s.endedAt && s.id !== open?.id).reduce((s, x) => s + (x.endedAt!.getTime() - x.startedAt.getTime()) / 1000, 0);
    // Tracker data is kept per calendar day: a night shift still open after midnight spans two.
    const lastDay = istKeyOf(now) > date ? istKeyOf(now) : date;
    const [trackerDays, idleSpans, trackerBreak] = await Promise.all([
      this.cross.daySummaries([employeeId], date, lastDay),
      this.prisma.attendanceIdleSpan.findMany({ where: { employeeId, attendanceDate: dateOf(date) }, select: { clientId: true, startedAt: true, endedAt: true, reason: true } }),
      open ? this.cross.breakRunningSince(employeeId, open.startedAt) : Promise.resolve(null),
    ]);
    const trackerDay = trackerDays.length
      ? trackerDays.reduce(
          (t, d) => ({ workedSec: t.workedSec + d.workedSec, breakSec: t.breakSec + d.breakSec, idleSec: t.idleSec + d.idleSec, idleDeductedSec: (t.idleDeductedSec ?? 0) + (d.idleDeductedSec ?? d.idleSec) }),
          { workedSec: 0, breakSec: 0, idleSec: 0, idleDeductedSec: 0 as number | null },
        )
      : null;
    const away = open ? idleSpans.find((s) => isOpenAway(s) && s.startedAt >= open.startedAt) : undefined;
    const breakAt = [away?.startedAt, trackerBreak].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    // The clock stands still from breakAt, so break time recorded after it must not be taken off again:
    // e.g. on break, switched account (the tracker closed that break segment) and signed out — that
    // segment and the sign-out span both lie after the frozen break start.
    const beforeFreeze = breakAt ? idleSpans.map((s) => (s.endedAt > breakAt ? { ...s, endedAt: new Date(Math.max(s.startedAt.getTime(), breakAt.getTime())) } : s)) : idleSpans;
    const untracked = trackerDay ? await this.untrackedBreakSec(employeeId, date, beforeFreeze, lastDay) : 0;
    const afterFreezeSec = trackerDay && breakAt ? await this.trackerBreakSecAfter(employeeId, date, lastDay, breakAt) : 0;
    const lastBreakEnd = open
      ? idleSpans.filter((s) => s.reason === 'BREAK' && s.endedAt > s.startedAt && s.startedAt >= open.startedAt).reduce<Date | null>((m, s) => (!m || s.endedAt > m ? s.endedAt : m), null)
      : null;
    return {
      workedSecondsClosed: Math.round(closedSec),
      deductedSeconds: Math.max(0, clockDeductedSeconds(trackerDay, idleSpans, untracked) - Math.round(afterFreezeSec)),
      openSessionStart: open?.startedAt.toISOString() ?? null,
      breakSince: breakAt?.toISOString() ?? null,
      serverNow: now.toISOString(),
      lastBreakEnd: lastBreakEnd?.toISOString() ?? null,
    };
  }

  /** The clock for the desktop tracker (TrackerToday.clock): exactly the numbers today() gives the web. */
  async attendanceClock(employeeId: string): Promise<TrackerAttendanceClock> {
    const now = new Date();
    let open = await this.openSession(employeeId);
    // A session forgotten open from an earlier day is closed first, as today() does (else the tracker counts on).
    if (open) open = await this.closeIfStale(open, now);
    // Same day rule as today(): the open shift's day, else the calendar day.
    const date = open ? keyOf(open.attendanceDate) : istKeyOf(now);
    const sessions = await this.prisma.workSession.findMany({ where: { employeeId, attendanceDate: dateOf(date) } });
    return this.clockParts(employeeId, date, open, sessions, now);
  }

  /**
   * When today's work ends, for the tracker's "Punch out before …?" prompt: the shift end, mid-shift
   * on a planned second-half leave, null on a full leave, holiday or weekly off (nothing to warn about).
   */
  async workEndToday(employeeId: string): Promise<string | null> {
    return (await this.workDayToday(employeeId)).punchOutBy;
  }

  /**
   * Today's work plan for the desktop tracker: `punchOutBy` (see workEndToday) and `requiredSeconds`,
   * the worked time that completes the shift ("Your shift time is complete" pop-up; null = none due).
   */
  async workDayToday(employeeId: string): Promise<{ punchOutBy: string | null; requiredSeconds: number | null }> {
    const none = { punchOutBy: null, requiredSeconds: null };
    const emp = await this.policies.employee(employeeId);
    if (!emp) return none;
    const date = istKeyOf(new Date());
    const r = await this.resolve(emp, date);
    const [holidays, leaveRows] = await Promise.all([this.policies.holidaysBetween(date, date), this.cross.leaveDays([employeeId], date, date)]);
    if (isWeeklyOff(date, r.shift) || this.policies.holidayName(holidays, date, this.holidayLocation(emp, r))) return none;
    const leave = CrossReader.leaveOnDay(leaveRows);
    if (leave && leave.fraction >= 1) return none;
    const { expectedStart, expectedEnd } = shiftWindow(date, r.shift);
    return {
      punchOutBy: istHm(leave && leave.fraction < 1 && leave.plannedSecondHalf ? secondHalfStart(expectedStart, r.shift) : expectedEnd) ?? null,
      requiredSeconds: requiredWorkSeconds(r.shift, false, leave?.fraction ?? 0),
    };
  }

  /** Seconds of the day's web BREAK spans that no tracker segment covers (tracker days only). */
  private async untrackedBreakSec(employeeId: string, date: string, spans: { startedAt: Date; endedAt: Date; reason: string }[], lastDay = date): Promise<number> {
    const breaks = spans.filter((s) => s.reason === 'BREAK' && s.endedAt > s.startedAt);
    if (!breaks.length) return 0;
    const segs = await this.cross.segments(employeeId, date, lastDay);
    return uncoveredMs(breaks, segs.map((s) => ({ start: s.startAt.getTime(), end: s.endAt.getTime() }))) / 1000;
  }

  /** Seconds of tracker break segments lying after `from` (the part of each that does). */
  private async trackerBreakSecAfter(employeeId: string, date: string, lastDay: string, from: Date): Promise<number> {
    const segs = await this.cross.segments(employeeId, date, lastDay);
    const t = from.getTime();
    return segs.filter((s) => s.kind === 'BREAK').reduce((sum, s) => sum + Math.max(0, s.endAt.getTime() - Math.max(s.startAt.getTime(), t)), 0) / 1000;
  }

  // ── signed out while punched in = on break ("away break") ──────────────────
  private async openAway(employeeId: string) {
    const rows = await this.prisma.attendanceIdleSpan.findMany({ where: { employeeId, clientId: { startsWith: AWAY_PREFIX } }, orderBy: { startedAt: 'desc' }, take: 5 });
    return rows.find(isOpenAway) ?? null;
  }

  /**
   * End a running sign-out break at `at` (clipped to its session's end). Kept however short: the clock
   * is exact to the second, so even 20 s away (a quick account switch) must not count as work. Only an
   * empty one (ended where it started) is dropped. Does not recompute the day (callers do).
   * Returns the minutes kept, or null when none was running.
   */
  private async closeAway(employeeId: string, at: Date): Promise<number | null> {
    const away = await this.openAway(employeeId);
    if (!away) return null;
    const session = away.sessionId ? await this.prisma.workSession.findUnique({ where: { id: away.sessionId }, select: { endedAt: true } }) : null;
    let end = at;
    if (session?.endedAt && session.endedAt < end) end = session.endedAt;
    if (end.getTime() - away.startedAt.getTime() < 1_000) {
      await this.prisma.attendanceIdleSpan.deleteMany({ where: { id: away.id } });
      return 0;
    }
    await this.prisma.attendanceIdleSpan.update({ where: { id: away.id }, data: { endedAt: end } });
    return Math.round((end.getTime() - away.startedAt.getTime()) / 60_000);
  }

  /**
   * Signed out while punched in: the time until they are back counts as break (timer paused, Breaks
   * column, timeline). The desktop tracker starts its break too (unless the tracker itself signed out).
   */
  async startAwayBreak(employeeId: string, from: 'WEB' | 'DESKTOP'): Promise<AwayBreakResult> {
    const open = await this.openSession(employeeId);
    if (!open) return { ok: true, onBreak: false, breakSince: null, minutes: 0 };
    const running = await this.openAway(employeeId);
    if (running && running.sessionId === open.id) return { ok: true, onBreak: true, breakSince: running.startedAt.toISOString(), minutes: 0 };
    if (running) await this.closeAway(employeeId, new Date());
    const now = new Date();
    const at = now < open.startedAt ? open.startedAt : now;
    await this.prisma.attendanceIdleSpan.create({
      data: {
        employeeId,
        attendanceDate: open.attendanceDate,
        sessionId: open.id,
        clientId: `${AWAY_PREFIX}${randomUUID()}`,
        startedAt: at,
        endedAt: at,
        reason: 'BREAK',
        note: from === 'WEB' ? 'Signed out of the web portal' : 'Signed out of the tracker',
      } as any,
    });
    await this.audit.record({ action: 'attendance.away.started', entity: 'WorkSession', entityId: open.id, meta: { from } });
    if (from === 'WEB') this.events.emit('attendance.awayBreak', { employeeId, action: 'START', at: at.toISOString() });
    const userId = await this.org.userIdOf(employeeId);
    if (userId) this.realtime.toUser(userId, 'attendance.state', { state: 'IN', sessionStart: open.startedAt.toISOString(), source: open.source, breakSince: at.toISOString() });
    return { ok: true, onBreak: true, breakSince: at.toISOString(), minutes: 0 };
  }

  /**
   * Back (signed in again, or the tracker is working / ended its break): the sign-out break ends now.
   * `keepIfTrackerBreak` (web sign-in, tracker heartbeat): if they were on a tracker break when they left
   * (took a break, then signed out / switched account), they are still on that break: it goes on until
   * they end it in the tracker (its BREAK_END ends this at that exact second), so the clock carries on
   * from where it stopped, not from the sign-in.
   */
  async endAwayBreak(employeeId: string, at = new Date(), opts: { minAgeMs?: number; keepIfTrackerBreak?: boolean } = {}): Promise<AwayBreakResult> {
    const away = await this.openAway(employeeId);
    if (!away) return { ok: true, onBreak: false, breakSince: null, minutes: 0 };
    const still: AwayBreakResult = { ok: true, onBreak: true, breakSince: away.startedAt.toISOString(), minutes: 0 };
    // A signal from before the sign-out (e.g. an offline tracker event synced late), or one sent while
    // the tracker was still switching to its break, doesn't end it.
    if (at.getTime() - away.startedAt.getTime() < (opts.minAgeMs ?? 0)) return still;
    if (opts.keepIfTrackerBreak) {
      const session = away.sessionId ? await this.prisma.workSession.findUnique({ where: { id: away.sessionId }, select: { startedAt: true, endedAt: true } }) : null;
      const trackerBreak = session && !session.endedAt ? await this.cross.breakRunningSince(employeeId, session.startedAt) : null;
      if (trackerBreak && trackerBreak <= away.startedAt) return { ...still, breakSince: trackerBreak.toISOString() };
    }
    const minutes = (await this.closeAway(employeeId, at)) ?? 0;
    await this.recomputeDay(employeeId, keyOf(away.attendanceDate));
    await this.audit.record({ action: 'attendance.away.ended', entity: 'AttendanceIdleSpan', entityId: away.id, meta: { minutes } });
    this.events.emit('attendance.awayBreak', { employeeId, action: 'END', at: at.toISOString() });
    const userId = await this.org.userIdOf(employeeId);
    if (userId) this.realtime.toUser(userId, 'attendance.day.updated', { date: keyOf(away.attendanceDate) });
    return { ok: true, onBreak: false, breakSince: null, minutes };
  }

  // ── web idle ────────────────────────────────────────────────────────────────
  /**
   * Save idle time the web app saw (no input ≥ autoIdleMinutes) with the reason picked on return.
   * Clipped to the punched-in session it falls in and to time not saved yet; replays are ignored.
   */
  async recordIdle(employeeId: string, input: IdleSpanInput): Promise<IdleSpanResult> {
    const minutesOf = (s: { startedAt: Date; endedAt: Date }) => Math.round((s.endedAt.getTime() - s.startedAt.getTime()) / 60_000);
    const dup = await this.prisma.attendanceIdleSpan.findFirst({ where: { clientId: input.clientId } });
    if (dup) {
      if (dup.employeeId !== employeeId) throw forbidden('This idle entry belongs to someone else');
      return { ok: true, saved: false, minutes: minutesOf(dup), message: 'Idle time already saved' };
    }
    const now = new Date();
    const start = new Date(input.startedAt);
    const end = new Date(Math.min(Date.parse(input.endedAt), now.getTime()));
    if (end <= start) throw new AppError(422, 'IDLE_SPAN', 'The idle end must be after its start');
    if (end.getTime() - start.getTime() > 16 * 3600_000) throw new AppError(422, 'IDLE_SPAN', 'An idle span can be at most 16 hours');
    const session = await this.prisma.workSession.findFirst({
      where: { employeeId, startedAt: { lt: end }, OR: [{ endedAt: null }, { endedAt: { gt: start } }] },
      orderBy: { startedAt: 'desc' },
    });
    if (!session) throw new AppError(409, 'NO_SESSION', "You weren't punched in during that time");
    const date = keyOf(session.attendanceDate);
    await this.locks.assertOpen(date);
    const taken = await this.prisma.attendanceIdleSpan.findMany({ where: { employeeId, startedAt: { lt: end }, endedAt: { gt: start } } });
    const free = freePart(Math.max(start.getTime(), session.startedAt.getTime()), Math.min(end.getTime(), (session.endedAt ?? now).getTime()), taken);
    if (!free || free.to - free.from < 60_000) return { ok: true, saved: false, minutes: 0, message: 'That time is already on your timeline' };
    const row = await this.prisma.attendanceIdleSpan.create({
      data: {
        employeeId,
        attendanceDate: dateOf(date),
        sessionId: session.id,
        clientId: input.clientId,
        startedAt: new Date(free.from),
        endedAt: new Date(free.to),
        reason: input.reason,
        note: input.note || null,
      } as any,
    });
    const minutes = minutesOf(row);
    await this.audit.record({ action: 'attendance.idle.recorded', entity: 'AttendanceIdleSpan', entityId: row.id, meta: { date, reason: input.reason, minutes } });
    // Put it into the day's figures now (Idle / Breaks columns, active hours, payroll idle rule).
    await this.recomputeDay(employeeId, date);
    return { ok: true, saved: true, minutes, message: `${idleSpanLabel(row)} · saved to your timeline` };
  }

  /** Effective policy for an employee today (also consumed by the tracker via GET /attendance-policy/me). */
  async effective(employeeId: string) {
    const emp = await this.policies.employee(employeeId);
    if (!emp) throw notFound('Employee');
    const date = istKeyOf(new Date());
    const r = await this.resolve(emp, date);
    const loc = toLocationRules(r.location);
    const t = await this.today(employeeId);
    return {
      audience: r.audience,
      webPunchAllowed: t.webPunchAllowed,
      desktopPunchAllowed: trackerMode(r.policy, loc) === 'PUNCH',
      trackerMode: trackerMode(r.policy, loc),
      blockReason: t.blockReason,
      shift: t.shift,
      policy: r.policy,
    };
  }

  async month(employeeId: string, month: string): Promise<AttendanceMonth & { lockedUpTo: string | null }> {
    const emp = await this.policies.employee(employeeId);
    if (!emp) throw notFound('Employee');
    const { from, to } = monthRange(month);
    const today = istKeyOf(new Date());
    const start = emp.joiningDate && keyOf(emp.joiningDate) > from ? keyOf(emp.joiningDate) : from;
    const last = to < today ? to : today;
    const load = () => this.prisma.attendanceDay.findMany({ where: { employeeId, date: { gte: dateOf(from), lte: dateOf(to) } }, orderBy: { date: 'desc' } });
    let rows = await load();
    const have = new Set(rows.map((r) => keyOf(r.date)));
    // Lazily materialise missing past days (weekly offs, absences, holidays) so the month is complete,
    // and finish days still "in progress" after they ended (the night job didn't run for them).
    const missing = start <= last ? daysBetween(start, last).filter((d) => !have.has(d)) : [];
    const stale = rows.filter((d) => d.status === 'PENDING' && keyOf(d.date) < today && !d.isLocked).map((d) => keyOf(d.date));
    if (missing.length || stale.length) {
      for (const d of [...missing, ...stale]) await this.recomputeDay(employeeId, d);
      rows = await load();
    }
    const [regs, lockedUpTo, r, unclosed] = await Promise.all([
      this.prisma.attendanceRegularization.findMany({ where: { employeeId, date: { gte: dateOf(from), lte: dateOf(to) }, status: { in: ['PENDING', 'APPROVED'] } }, select: { date: true, status: true } }),
      // Checking only the month end missed a month locked up to the 15th: read the lock's own day.
      this.locks.lockedUpTo(month),
      this.resolve(emp, last >= start ? last : today),
      // Sessions never punched out (open, or auto-closed at shift end) → "open since" on missed-punch rows.
      this.prisma.workSession.findMany({ where: { employeeId, attendanceDate: { gte: dateOf(from), lte: dateOf(to) }, OR: [{ endedAt: null }, { autoClosed: true, source: { not: 'DESKTOP' } }] }, select: { attendanceDate: true, startedAt: true }, orderBy: { startedAt: 'asc' } }),
    ]);
    const pending = new Set(regs.filter((x) => x.status === 'PENDING').map((x) => keyOf(x.date)));
    const correctionsLeft = Math.max(0, r.policy.maxRegularizationsPerMonth - regs.length);
    const openSince = new Map<string, string>();
    for (const s of unclosed) if (!openSince.has(keyOf(s.attendanceDate))) openSince.set(keyOf(s.attendanceDate), istHm(s.startedAt)!);
    const window = r.policy.regularizationWindowDays;
    const { penaltyLateMarks, ...summary } = summarizeMonth(rows, 0);
    const holidays = await this.policies.holidaysBetween(from, to);
    const workingDays = daysBetween(start > from ? start : from, to).filter((d) => !isWeeklyOff(d, r.shift) && !this.policies.holidayName(holidays, d, this.holidayLocation(emp, r))).length;
    const days: AttendanceDayRow[] = rows
      .filter((d) => d.status !== 'WEEKLY_OFF')
      .map((d) => {
        const key = keyOf(d.date);
        const status = d.status as TimeDayStatus;
        const isToday = key === today;
        const inWindow = !d.isLocked && key <= today && key >= addDays(today, -window);
        const late = d.isLate && !d.lateExcused;
        return {
          id: d.id,
          date: key,
          dateLabel: dayLabel(key),
          in: istHm(d.firstInAt),
          out: istHm(d.lastOutAt),
          source: sourceLabel(d.sourcesMask, d.primarySource as SourceKey | null),
          breakMinutes: d.breakMinutes,
          idleMinutes: d.idleMinutes,
          workedMinutes: d.workedMinutes,
          status,
          statusLabel: dayStatusLabel(d, isToday),
          isToday,
          isLate: late,
          lateByMinutes: late ? d.lateByMinutes : 0,
          lateHalfDay: d.lateHalfDay,
          lateReason: d.lateReason,
          canAddLateReason: late && d.lateByMinutes > 0 && inWindow,
          isEarlyOut: d.isEarlyOut,
          openSince: status === 'MISSED_PUNCH' || (isToday && status === 'PENDING') ? (openSince.get(key) ?? null) : null,
          holidayName: d.holidayName,
          leaveTypeCode: d.leaveTypeCode,
          isLocked: d.isLocked,
          overridden: !!d.overriddenByName,
          pendingRegularization: pending.has(key),
          canRegularize: inWindow && !pending.has(key) && status !== 'LEAVE' && correctionsLeft > 0,
        };
      });
    return {
      employee: { id: emp.id, name: emp.fullName, empCode: emp.empCode, workMode: emp.workMode },
      summary: {
        month,
        ...summary,
        workingDays,
        latePenaltyDays: r.policy.latePenaltySource === 'NONE' ? 0 : latePenaltyDays(penaltyLateMarks, r.policy.lateMarksPerPenalty, r.policy.latePenaltyDays, r.shift.lateMarksAllowed),
        lateRules: {
          allowedMarks: r.shift.lateMarksAllowed ?? 0,
          allowedFrom: r.shift.lateMarksAllowedFrom ?? null,
          marksPerPenalty: r.policy.lateMarksPerPenalty,
          penaltyDays: r.policy.latePenaltyDays,
          source: r.policy.latePenaltySource as 'LEAVE_THEN_LOP' | 'LOP' | 'NONE',
          graceMinutes: r.shift.graceMinutes,
          halfDayAfterMinutes: r.shift.halfDayIfLateByMinutes || null,
          halfDayAsLeave: r.policy.lateHalfDayAsLeave && r.policy.latePenaltySource !== 'NONE',
        },
        correctionsLeft,
      },
      days,
      // locked = the whole month; lockedUpTo also names a partial lock ("Locked up to 15 Nov").
      ...monthLockState(lockedUpTo, to),
    };
  }

  async timeline(employeeId: string, date: string): Promise<AttendanceTimeline> {
    const emp = await this.policies.employee(employeeId);
    if (!emp) throw notFound('Employee');
    const r = await this.resolve(emp, date);
    const { expectedStart, expectedEnd } = shiftWindow(date, r.shift);
    const [segs, dayRow, leaveRows, holidays] = await Promise.all([
      this.cross.segments(employeeId, date, date),
      this.prisma.attendanceDay.findFirst({ where: { employeeId, date: dateOf(date) } }),
      this.cross.leaveDays([employeeId], date, date),
      this.policies.holidaysBetween(date, date),
    ]);
    const leaveDay = CrossReader.leaveOnDay(leaveRows);
    const lateStart = leaveDay?.plannedFirstHalf && leaveDay.fraction < 1 ? secondHalfStart(expectedStart, r.shift) : expectedStart;
    const workingDay = !isWeeklyOff(date, r.shift) && !this.policies.holidayName(holidays, date, this.holidayLocation(emp, r)) && !(leaveDay && leaveDay.fraction >= 1);
    const now = new Date();
    let segments: TimelineSegment[] = [];
    let source: AttendanceTimeline['source'] = 'none';
    if (segs.length) {
      source = 'tracker';
      const [tasks, sessions, webBreaks, claims] = await Promise.all([
        this.cross.taskMap(segs.map((s) => s.taskId).filter((x): x is string => !!x)),
        this.prisma.workSession.findMany({ where: { employeeId, attendanceDate: dateOf(date) }, orderBy: { startedAt: 'asc' } }),
        this.prisma.attendanceIdleSpan.findMany({ where: { employeeId, attendanceDate: dateOf(date), reason: 'BREAK' } }),
        this.cross.idleClaims(employeeId, date, date),
      ]);
      const claimOf = new Map(claims.filter((c) => c.segmentId).map((c) => [c.segmentId!, c.status]));
      segments = segs.map((s) => {
        // "I was working" on idle time (IDLE_WORK, or the older IDLE + CLAIMED_WORK) is work only once the
        // claim is approved; until then it counts as idle in the day's totals, so draw it in the idle colour.
        const claimed = s.kind === 'IDLE_WORK' || (s.kind === 'IDLE' && s.idleResolution === 'CLAIMED_WORK');
        const claim = claimed ? (claimOf.get(s.id) ?? 'PENDING') : null;
        const kind: TimelineSegment['kind'] =
          s.kind === 'WORK' || claim === 'APPROVED' ? 'active' : s.kind === 'BREAK' || (s.kind === 'IDLE' && s.idleResolution === 'AS_BREAK') ? 'break' : 'idle';
        const name = kind === 'active' ? 'Active' : kind === 'break' ? 'Break' : 'Auto-idle';
        const task = s.taskId ? tasks.get(s.taskId)?.key : null;
        const note = claim === 'APPROVED' ? ' · idle approved as work' : claim === 'REJECTED' ? ' · "I was working" rejected' : claim ? ' · you said you were working · waiting for approval' : '';
        return { kind, start: s.startAt.toISOString(), end: s.endAt.toISOString(), label: `${name} ${istHm(s.startAt)}–${istHm(s.endAt)}${task ? ` · ${task}` : ''}${note}` };
      });
      // Punched out and back in: the gap counts in the day's Breaks (gap breaks), so draw it as a break too.
      let prev: Date | null = null;
      for (const s of sessions) {
        if (prev && s.startedAt > prev) segments.push({ kind: 'break', start: prev.toISOString(), end: s.startedAt.toISOString(), label: `Break ${istHm(prev)}–${istHm(s.startedAt)} · punched out` });
        if (s.endedAt && (!prev || s.endedAt > prev)) prev = s.endedAt;
      }
      // Breaks saved on the web (signed out while punched in; one still running runs until now).
      for (const b of webBreaks) {
        const end = isOpenAway(b) ? (date === istKeyOf(now) ? now : b.endedAt) : b.endedAt;
        if (end > b.startedAt) segments.push({ kind: 'break', start: b.startedAt.toISOString(), end: end.toISOString(), label: idleSpanLabel({ ...b, endedAt: end }) + (end === now ? ' · still on break' : '') });
      }
      // Still punched in today: the tracker uploads every few minutes, so draw the time since its last
      // upload as active (a live idle span, if any, is drawn over it on the screen).
      const open = date === istKeyOf(now) ? sessions.find((s) => !s.endedAt) : undefined;
      if (open) {
        const lastSeg = Math.max(open.startedAt.getTime(), ...segs.filter((s) => s.endAt > open.startedAt).map((s) => s.endAt.getTime()));
        if (now.getTime() - lastSeg >= 60_000) {
          const from = new Date(lastSeg);
          segments.push({ kind: 'active', start: from.toISOString(), end: now.toISOString(), label: `Active ${istHm(from)}–now · tracker syncing` });
        }
      }
      segments.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    } else {
      const [sessions, saved] = await Promise.all([
        this.prisma.workSession.findMany({ where: { employeeId, attendanceDate: dateOf(date) }, orderBy: { startedAt: 'asc' } }),
        this.prisma.attendanceIdleSpan.findMany({ where: { employeeId, attendanceDate: dateOf(date) } }),
      ]);
      // A sign-out break still running is drawn up to now.
      const idle = saved.map((s) => (isOpenAway(s) && date === istKeyOf(now) ? { ...s, endedAt: now } : s));
      if (sessions.length) source = 'sessions';
      let prev: Date | null = null;
      for (const s of sessions) {
        if (prev && s.startedAt > prev) segments.push({ kind: 'break', start: prev.toISOString(), end: s.startedAt.toISOString(), label: `Break ${istHm(prev)}–${istHm(s.startedAt)}` });
        // Never punched out: an earlier day's open session, or one the system closed at shift end.
        const unclosed = (!s.endedAt && date !== istKeyOf(now)) || (s.autoClosed && s.source !== 'DESKTOP');
        if (unclosed) {
          const until = s.endedAt && s.endedAt > s.startedAt ? s.endedAt : expectedEnd > s.startedAt ? expectedEnd : new Date(s.startedAt.getTime() + 60_000);
          segments.push({ kind: 'missing', start: s.startedAt.toISOString(), end: until.toISOString(), label: `No punch-out after ${istHm(s.startedAt)} · not counted until corrected` });
          prev = until;
          continue;
        }
        const end = s.endedAt ?? (date === istKeyOf(now) ? now : s.startedAt);
        // Web idle spans show in the idle colour (Break in the break colour), labelled with the reason given.
        for (const p of splitByIdle(s.startedAt.getTime(), end.getTime(), idle)) {
          const a = new Date(p.start);
          const b = new Date(p.end);
          segments.push(
            p.idle
              ? { kind: p.idle.reason === 'BREAK' ? 'break' : 'idle', start: a.toISOString(), end: b.toISOString(), label: idleSpanLabel({ ...p.idle, startedAt: a, endedAt: b }) }
              : { kind: 'active', start: a.toISOString(), end: b.toISOString(), label: `Active ${istHm(a)}–${istHm(b)} · ${s.source.toLowerCase()}` },
          );
        }
        prev = end;
      }
    }
    const first = segments[0] ? new Date(segments[0].start) : expectedStart;
    const lastEnd = segments.length ? new Date(Math.max(...segments.map((s) => Date.parse(s.end)))) : expectedEnd;
    const axisStart = first < expectedStart ? first : expectedStart;
    const axisEnd = lastEnd > expectedEnd ? lastEnd : expectedEnd;
    const ticks: string[] = [];
    const span = axisEnd.getTime() - axisStart.getTime();
    for (let i = 0; i <= 6; i++) ticks.push(istHm(new Date(axisStart.getTime() + (span * i) / 6))!);
    return {
      date,
      axisStart: axisStart.toISOString(),
      axisEnd: axisEnd.toISOString(),
      ticks,
      segments,
      idleThresholdMinutes: r.policy.autoIdleMinutes,
      source,
      expectedStart: lateStart.toISOString(),
      lateAfter: new Date(lateStart.getTime() + r.shift.graceMinutes * 60_000).toISOString(),
      firstIn: dayRow?.firstInAt?.toISOString() ?? null,
      lateByMinutes: dayRow?.isLate && !dayRow.lateExcused ? dayRow.lateByMinutes : 0,
      workingDay,
    };
  }

  // ── scope ───────────────────────────────────────────────────────────────────
  /** Employees whose attendance the viewer may see (null = everyone). */
  async visibleEmployeeIds(ctx: RequestContext): Promise<string[] | null> {
    if (hasPerm(ctx, 'attendance.manage') || ctx.roleKey === 'admin') return null;
    const me = ctx.employeeId;
    if (!me) return [];
    if (!hasPerm(ctx, 'attendance.team')) return [me];
    const [reports, team] = await Promise.all([this.org.reportTree(me), this.cross.projectTeam(me)]);
    return [...new Set([me, ...reports, ...team])];
  }

  async assertCanView(ctx: RequestContext, employeeId: string) {
    if (employeeId === ctx.employeeId) return;
    const ids = await this.visibleEmployeeIds(ctx);
    if (ids && !ids.includes(employeeId)) throw forbidden("You can't view this employee's attendance");
  }

  async teamToday(ctx: RequestContext, date?: string): Promise<TeamToday> {
    const key = date ?? istKeyOf(new Date());
    const ids = await this.visibleEmployeeIds(ctx);
    const emps = await this.prisma.employee.findMany({
      where: {
        status: { in: ACTIVE_STATUSES as any },
        ...(ids ? { id: { in: ids.filter((x) => x !== ctx.employeeId) } } : {}),
        // Only people employed that day: not before joining, not after the exit date (L13: no "Not yet in" for them).
        AND: [{ OR: [{ joiningDate: null }, { joiningDate: { lte: dateOf(key) } }] }, { OR: [{ exitDate: null }, { exitDate: { gte: dateOf(key) } }] }],
      },
      select: { id: true, fullName: true, empCode: true, workMode: true, joiningDate: true, department: { select: { name: true } } },
      orderBy: { fullName: 'asc' },
    });
    const today = istKeyOf(new Date());
    const loadDays = () => this.prisma.attendanceDay.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, date: dateOf(key) } });
    let days = await loadDays();
    // Materialise missing rows (weekly off / holiday / absent come out right), and on a past date
    // finish rows left "in progress".
    if (key <= today) {
      const have = new Set(days.filter((d) => key === today || d.status !== 'PENDING' || d.isLocked).map((d) => d.employeeId));
      const todo = emps.filter((e) => !have.has(e.id) && (!e.joiningDate || keyOf(e.joiningDate) <= key));
      if (todo.length) {
        for (const e of todo) await this.recomputeDay(e.id, key).catch((err) => this.log.error(`team recompute ${e.id}: ${(err as Error).message}`));
        days = await loadDays();
      }
    }
    const leaves = await this.cross.leaveDays(emps.map((e) => e.id), key, key);
    const byEmp = new Map(days.map((d) => [d.employeeId, d]));
    const OFF = new Set(['WEEKLY_OFF', 'HOLIDAY']);
    const counts = { present: 0, late: 0, absent: 0, onLeave: 0, notYetIn: 0, total: emps.length };
    const rows = emps.map((e) => {
      const d = byEmp.get(e.id);
      const leaveUnits = leaves.filter((l) => l.employeeId === e.id).reduce((s, l) => s + l.units, 0);
      const late = !!d?.isLate && !d.lateExcused;
      let status: string;
      if (leaveUnits >= 1 || d?.status === 'LEAVE') {
        status = 'On leave';
        counts.onLeave++;
      } else if (d && OFF.has(d.status)) {
        status = d.status === 'HOLIDAY' && d.holidayName ? `Holiday · ${d.holidayName}` : DAY_STATUS_LABEL[d.status as TimeDayStatus];
      } else if (!d?.firstInAt) {
        // Not in: a working day still running is "Not yet in"; a finished one is absent.
        status = d && d.status !== 'PENDING' ? dayStatusLabel(d, key === today) : leaveUnits > 0 ? 'Half-day leave' : 'Not yet in';
        if (d?.status === 'ABSENT' || d?.status === 'MISSED_PUNCH') counts.absent++;
        else if (status === 'Not yet in' || status === 'Not punched in') counts.notYetIn++;
        else if (leaveUnits > 0) counts.onLeave++;
      } else {
        status = dayStatusLabel(d, key === today);
        // Punched in but the day closed as absent (too few hours) or missed punch: count it with
        // the absentees so the KPI cards match the row's status tag.
        if (d.status === 'ABSENT' || d.status === 'MISSED_PUNCH') counts.absent++;
        else counts.present++;
        if (late) counts.late++;
      }
      return {
        employeeId: e.id,
        name: e.fullName,
        empCode: e.empCode,
        department: e.department?.name ?? null,
        workMode: e.workMode,
        status,
        in: istHm(d?.firstInAt ?? null),
        out: istHm(d?.lastOutAt ?? null),
        source: d ? sourceLabel(d.sourcesMask, d.primarySource as SourceKey | null) : null,
        isLate: late,
        lateByMinutes: late ? d!.lateByMinutes : 0,
        lateHalfDay: !!d?.lateHalfDay,
        lateReason: d?.lateReason ?? null,
      };
    });
    return { date: key, counts, rows };
  }

  async overrideDay(id: string, input: { status: TimeDayStatus; presentFraction: number; reason: string }) {
    const day = await this.prisma.attendanceDay.findFirst({ where: { id } });
    if (!day) throw notFound('Attendance day');
    if (day.isLocked) throw new AppError(409, 'PERIOD_LOCKED', 'This date is in a locked attendance period');
    const ctx = getContext();
    // Same rule as corrections, leave and timesheets: nobody decides their own attendance.
    if (ctx?.employeeId && day.employeeId === ctx.employeeId) throw forbidden("You can't override your own attendance · ask another HR admin");
    await this.prisma.attendanceDay.update({ where: { id }, data: { status: input.status, presentFraction: input.presentFraction, overriddenByName: ctx?.userName ?? 'HR', overrideReason: input.reason } });
    await this.audit.record({ action: 'day.overridden', entity: 'AttendanceDay', entityId: id, meta: { before: { status: day.status, presentFraction: day.presentFraction }, after: input } as any });
    // Recompute keeps the override and tells leave (attendance.dayComputed): an override that leaves no
    // late half day removes the half-day leave booked for the late arrival (LeaveLateArrivalService).
    return (await this.recomputeDay(day.employeeId, keyOf(day.date))) ?? (await this.prisma.attendanceDay.findFirstOrThrow({ where: { id } }));
  }

  /** Profile → Attendance tab: Month | Present | Leave | Idle | Late for the last N months. */
  async profileSummary(employeeId: string, months = 12) {
    const out: { month: string; label: string; present: number; leave: number; idle: string; late: number }[] = [];
    let m = monthOf(istKeyOf(new Date()));
    for (let i = 0; i < months; i++) {
      const { from, to } = monthRange(m);
      const rows = await this.prisma.attendanceDay.findMany({ where: { employeeId, date: { gte: dateOf(from), lte: dateOf(to) } } });
      if (rows.length) {
        const s = summarizeMonth(rows);
        const [y, mm] = m.split('-').map(Number) as [number, number];
        out.push({ month: m, label: new Date(Date.UTC(y, mm - 1, 1)).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }), present: s.presentDays, leave: s.leaveDays, idle: shortDur(s.idleMinutes), late: s.lateMarks });
      }
      m = prevMonth(m);
    }
    return out;
  }

  /** Payroll input (consumed by leavepay's payroll run). */
  async payrollInput(month: string): Promise<PayrollInputRow[]> {
    const { from, to } = monthRange(month);
    const emps = (await this.prisma.employee.findMany({ where: { status: { in: ACTIVE_STATUSES as any } }, select: { id: true, joiningDate: true, exitDate: true, workMode: true, shiftId: true, workLocationId: true, employmentType: true } })) as any[];
    const locked = await this.locks.isLocked(to);
    const holidays = await this.policies.holidaysBetween(from, to);
    const leaves = await this.cross.leaveDays(emps.map((e) => e.id), from, to);
    const sheets = await this.prisma.timesheet.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, weekEnd: { gte: dateOf(from) }, weekStart: { lte: dateOf(to) }, ...NOT_EMPTY_DRAFT }, select: { employeeId: true, status: true, weekStart: true, weekEnd: true, idleMinutes: true } });
    // Approved corrections: a regularized day is never an unrecorded absence.
    const regs = await this.prisma.attendanceRegularization.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, status: 'APPROVED', date: { gte: dateOf(from), lte: dateOf(to) } }, select: { employeeId: true, date: true } });
    const today = istKeyOf(new Date());
    const yesterday = addDays(today, -1);
    const out: PayrollInputRow[] = [];
    for (const e of emps) {
      const days = await this.prisma.attendanceDay.findMany({ where: { employeeId: e.id, date: { gte: dateOf(from), lte: dateOf(to) } } });
      const shiftRow = await this.policies.shiftFor(e, to);
      const shift = toShiftLike(shiftRow);
      const start = e.joiningDate && keyOf(e.joiningDate) > from ? keyOf(e.joiningDate) : from;
      const end = e.exitDate && keyOf(e.exitDate) < to ? keyOf(e.exitDate) : to;
      const range = start <= end ? daysBetween(start, end) : [];
      const weeklyOffs = range.filter((d) => isWeeklyOff(d, shift)).length;
      const hol = range.filter((d) => !isWeeklyOff(d, shift) && this.policies.holidayName(holidays, d, e.workLocationId)).length;
      const workingDays = range.length - weeklyOffs - hol;
      const s = summarizeMonth(days);
      const myLeaves = leaves.filter((l) => l.employeeId === e.id);
      const paidLeave = myLeaves.filter((l) => l.isPaid).reduce((a, l) => a + l.units, 0);
      const unpaidLeave = myLeaves.filter((l) => !l.isPaid).reduce((a, l) => a + l.units, 0);
      const policy = await this.policies.get(e.workMode === 'OFFICE' ? 'OFFICE' : 'REMOTE');
      const penalty = policy.latePenaltySource === 'NONE' ? 0 : latePenaltyDays(s.penaltyLateMarks, policy.lateMarksPerPenalty, policy.latePenaltyDays, shift.lateMarksAllowed);
      const byDate = new Map(days.map((d) => [keyOf(d.date), d]));
      let lop = 0;
      for (const d of range) {
        if (isWeeklyOff(d, shift) || this.policies.holidayName(holidays, d, e.workLocationId)) continue;
        const row = byDate.get(d);
        const paidL = myLeaves.filter((l) => l.date === d && l.isPaid).reduce((a, l) => a + l.units, 0);
        if (!row) continue; // no row: counted below (past working day = absent; today / future = not LOP)
        if (row.status === 'PENDING') continue;
        lop += Math.max(0, 1 - row.presentFraction - Math.max(paidL, row.leaveTypeCode ? row.leaveFraction : 0));
      }
      // Past working days the nightly job never materialised are absences (same rule as that job).
      lop += unrecordedLopDays({
        days: range,
        lastPast: yesterday < end ? yesterday : end,
        recorded: new Set(byDate.keys()),
        isOff: (d) => isWeeklyOff(d, shift) || !!this.policies.holidayName(holidays, d, e.workLocationId),
        leaveUnits: (d) => myLeaves.filter((l) => l.date === d).reduce((a, l) => a + l.units, 0),
        regularized: new Set(regs.filter((r) => r.employeeId === e.id).map((r) => keyOf(r.date))),
      });
      lop += policy.latePenaltySource === 'LOP' ? penalty : 0;
      const mySheets = sheets.filter((t) => t.employeeId === e.id);
      const required = policy.timesheetRequired && e.employmentType !== 'INTERN';
      // Every week of the month with a working day needs an approved sheet; none / unsubmitted = missing.
      const weeks = requiredWeeks(range, (d) => !isWeeklyOff(d, shift) && !this.policies.holidayName(holidays, d, e.workLocationId) && myLeaves.filter((l) => l.date === d).reduce((a, l) => a + l.units, 0) < 1);
      const ts = monthTimesheetStatus(weeks, mySheets.map((t) => ({ weekStart: keyOf(t.weekStart), status: t.status })), today);
      const approvedIdle = mySheets.filter((t) => t.status === 'APPROVED' || t.status === 'LOCKED').reduce((a, t) => a + t.idleMinutes, 0);
      const idleDeductible = policy.deductIdleFromPayroll ? Math.max(0, days.reduce((a, d) => a + d.idleDeductibleMinutes, 0) - policy.monthlyIdleAllowanceMinutes) : 0;
      out.push({
        employeeId: e.id,
        workingDays,
        weeklyOffs,
        holidays: hol,
        presentDays: s.presentDays,
        paidLeaveDays: paidLeave,
        unpaidLeaveDays: unpaidLeave,
        lopDays: Math.round((lop + unpaidLeave) * 100) / 100,
        paidDays: Math.max(0, Math.round((workingDays - lop - unpaidLeave) * 100) / 100),
        lateMarks: s.penaltyLateMarks,
        latePenaltyDays: penalty,
        idleMinutes: approvedIdle || s.idleMinutes,
        idleDeductibleMinutes: idleDeductible,
        missedPunchDays: s.missedPunchDays,
        timesheetStatus: !required ? 'NOT_REQUIRED' : ts.status,
        pendingPeriods: required ? ts.pendingPeriods : [],
        missingPeriods: required ? ts.missingPeriods : [],
        locked,
      });
    }
    return out;
  }

  /** Cron: close sessions left open 6 h (policy) after shift end. */
  async autoCloseDue(now = new Date()): Promise<number> {
    const open = await this.prisma.workSession.findMany({ where: { endedAt: null } });
    let n = 0;
    for (const s of open) {
      const emp = await this.policies.employee(s.employeeId);
      if (!emp) continue;
      const date = keyOf(s.attendanceDate);
      const r = await this.resolve(emp, date);
      const { expectedEnd } = shiftWindow(date, r.shift);
      if (now.getTime() >= expectedEnd.getTime() + r.policy.missedPunchAutoCloseHours * 3600_000) {
        await this.autoClose(s, expectedEnd);
        n++;
      }
    }
    return n;
  }

  /**
   * Cron (policy.punchInReminder): once shift start + grace has passed on a working day, remind
   * whoever hasn't punched in (not on leave), once a day.
   */
  async punchInReminders(now = new Date()): Promise<number> {
    const today = istKeyOf(now);
    // Admin / CEO don't punch in: never reminded.
    const emps = (await this.prisma.employee.findMany({
      where: { status: { in: ACTIVE_STATUSES as any }, userId: { not: null }, user: { role: { key: { notIn: [...PUNCH_EXEMPT_ROLE_KEYS] } } } },
      select: EMP_SELECT,
    })) as EmployeeLite[];
    if (!emps.length) return 0;
    const [sessions, leaves, holidays, sent] = await Promise.all([
      this.prisma.workSession.findMany({ where: { attendanceDate: dateOf(today) }, select: { employeeId: true } }),
      this.cross.leaveDays(emps.map((e) => e.id), today, today),
      this.policies.holidaysBetween(today, today),
      this.prisma.notification.findMany({ where: { type: 'attendance.punchReminder', createdAt: { gte: istInstant(today, 0) } }, select: { userId: true } }),
    ]);
    const punched = new Set(sessions.map((s) => s.employeeId));
    const reminded = new Set(sent.map((s) => s.userId));
    let n = 0;
    for (const e of emps) {
      if (punched.has(e.id) || reminded.has(e.userId!) || (e.joiningDate && keyOf(e.joiningDate) > today)) continue;
      const leave = CrossReader.leaveOnDay(leaves.filter((l) => l.employeeId === e.id));
      if (leave && leave.fraction >= 1) continue;
      const r = await this.resolve(e, today);
      if (!r.policy.punchInReminder || isWeeklyOff(today, r.shift) || this.policies.holidayName(holidays, today, this.holidayLocation(e, r))) continue;
      const { expectedStart, expectedEnd } = shiftWindow(today, r.shift);
      const start = leave?.plannedFirstHalf ? secondHalfStart(expectedStart, r.shift) : expectedStart;
      const lateAfter = new Date(start.getTime() + r.shift.graceMinutes * 60_000);
      if (now < lateAfter || now > expectedEnd) continue;
      await this.notifications.notify({
        userIds: [e.userId!],
        type: 'attendance.punchReminder',
        title: "You haven't punched in yet",
        body: `Your shift started at ${istHm(start)} (grace till ${istHm(lateAfter)}). Punch in now — a late punch-in asks for the reason.`,
        link: '/attendance',
      });
      n++;
    }
    return n;
  }

  requiredMinutesFor(shift: Parameters<typeof requiredMinutes>[0]) {
    return requiredMinutes(shift);
  }
}

/** Status words for a stored day (lateness is shown separately as its own tag). */
export function dayStatusLabel(d: Pick<AttendanceDay, 'status' | 'firstInAt' | 'leaveTypeCode' | 'holidayName' | 'lateHalfDay'>, isToday: boolean): string {
  const s = d.status as TimeDayStatus;
  if (s === 'PENDING') return isToday ? (d.firstInAt ? 'In progress' : 'Not punched in') : 'Pending';
  if (s === 'LEAVE' && d.leaveTypeCode) return `Leave · ${d.leaveTypeCode}`;
  if (s === 'HALF_DAY_LEAVE' && d.leaveTypeCode) return `Half-day leave · ${d.leaveTypeCode}`;
  if (s === 'HOLIDAY' && d.holidayName) return `Holiday · ${d.holidayName}`;
  if (s === 'HOLIDAY_WORKED' && d.holidayName) return `Worked on ${d.holidayName}`;
  if (s === 'HALF_DAY' && d.lateHalfDay) return 'Half day · late';
  return DAY_STATUS_LABEL[s];
}
