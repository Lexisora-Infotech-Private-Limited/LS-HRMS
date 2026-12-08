import { describe, expect, it } from 'vitest';
import { offDayCorrectionError, reversedTimesError, unrecordedLopDays } from './day-calc';
import { enumParam, matchEnum, optDateParam, optMonthParam } from './query-params';
import { attendanceMismatch, leaveDayConflicts, monthTimesheetStatus, requiredWeeks, submitOpenDay } from './timesheet-calc';
import { daysBetween, isDateKey, isMonthKey, overdueReminder } from './time-utils';

describe('query validation (bad input is a 400, never a 500)', () => {
  it('real calendar dates only', () => {
    expect(isDateKey('2026-12-07')).toBe(true);
    expect(isDateKey('2028-02-29')).toBe(true);
    expect(isDateKey('2026-02-29')).toBe(false);
    expect(isDateKey('2026-13-45')).toBe(false);
    expect(isDateKey('2026-04-31')).toBe(false);
    expect(isDateKey('7-12-2026')).toBe(false);
  });
  it('real months only', () => {
    expect(isMonthKey('2026-12')).toBe(true);
    expect(isMonthKey('2026-13')).toBe(false);
    expect(isMonthKey('2026-00')).toBe(false);
    expect(isMonthKey('2026-1')).toBe(false);
  });
  it('absent params fall back, bad ones throw 400', () => {
    expect(optDateParam(undefined)).toBeUndefined();
    expect(optDateParam('2026-12-07')).toBe('2026-12-07');
    expect(() => optDateParam('2026-13-45')).toThrow(/real date/);
    expect(optMonthParam(undefined, '2026-12')).toBe('2026-12');
    expect(() => optMonthParam('2026-13', '2026-12')).toThrow(/real month/);
    try {
      optMonthParam('2026-13', '2026-12');
    } catch (e) {
      expect((e as { getStatus(): number }).getStatus()).toBe(400);
    }
  });
  it('enum params are checked against the real enum (case-insensitive)', () => {
    const statuses = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];
    expect(matchEnum('approved', statuses)).toBe('APPROVED');
    expect(matchEnum('all', statuses, ['ALL'])).toBe('ALL');
    expect(matchEnum('FOO', statuses)).toBeNull();
    expect(enumParam(undefined, statuses, { fallback: 'PENDING' })).toBe('PENDING');
    expect(() => enumParam('FOO', statuses)).toThrow(/must be one of PENDING, APPROVED/);
  });
});

describe('payroll input: past working days with no attendance row are LOP', () => {
  // Dec 2026: Sat/Sun off, 25 Dec holiday. Today 10 Dec → counted up to 9 Dec.
  const isOff = (d: string) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) || d === '2026-12-25';
  const days = daysBetween('2026-12-01', '2026-12-31');
  it('counts unrecorded past working days, not off days / future days', () => {
    // 1–9 Dec: 7 working days (5 + 2), none recorded.
    expect(unrecordedLopDays({ days, lastPast: '2026-12-09', recorded: new Set(), isOff, leaveUnits: () => 0 })).toBe(7);
  });
  it('rows, leave and regularized days are not counted twice', () => {
    const recorded = new Set(['2026-12-01', '2026-12-02']);
    const leaveUnits = (d: string) => (d === '2026-12-03' ? 1 : d === '2026-12-04' ? 0.5 : 0);
    expect(unrecordedLopDays({ days, lastPast: '2026-12-09', recorded, isOff, leaveUnits, regularized: new Set(['2026-12-07']) })).toBe(2.5);
  });
  it('joining mid-month: only days from the joining date are passed in', () => {
    expect(unrecordedLopDays({ days: daysBetween('2026-12-08', '2026-12-31'), lastPast: '2026-12-09', recorded: new Set(), isOff, leaveUnits: () => 0 })).toBe(2);
  });
});

describe('payroll input: timesheet status of the month', () => {
  const isWorking = (d: string) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
  const weeks = requiredWeeks(daysBetween('2026-11-01', '2026-11-30'), isWorking);
  it('weeks with a working day need a sheet (Sun 1 Nov alone is not one)', () => {
    expect(weeks).toEqual(['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
  });
  it('no sheets at all is MISSING, never APPROVED', () => {
    const r = monthTimesheetStatus(weeks, [], '2026-12-07');
    expect(r.status).toBe('MISSING');
    expect(r.missingPeriods).toHaveLength(5);
    expect(r.missingPeriods[0]).toBe('2026-11-02..2026-11-08');
    expect(r.pendingPeriods).toEqual([]);
  });
  it('APPROVED only when every required week is approved', () => {
    const all = weeks.map((w) => ({ weekStart: w, status: 'APPROVED' }));
    expect(monthTimesheetStatus(weeks, all, '2026-12-08').status).toBe('APPROVED');
    const one = all.map((s, i) => (i === 2 ? { ...s, status: 'PENDING_RM' } : s));
    expect(monthTimesheetStatus(weeks, one, '2026-12-08')).toMatchObject({ status: 'PENDING', pendingPeriods: ['2026-11-16..2026-11-22'] });
    const draft = all.map((s, i) => (i === 1 ? { ...s, status: 'DRAFT' } : s));
    expect(monthTimesheetStatus(weeks, draft, '2026-12-08')).toMatchObject({ status: 'MISSING', missingPeriods: ['2026-11-09..2026-11-15'] });
  });
  it('a week not over yet is pending, not missing', () => {
    expect(monthTimesheetStatus(['2026-12-07'], [], '2026-12-09')).toMatchObject({ status: 'PENDING', missingPeriods: [] });
  });
});

describe('attendance corrections', () => {
  const day = { startMinute: 9 * 60 + 30, endMinute: 18 * 60 + 30 };
  const night = { startMinute: 22 * 60, endMinute: 6 * 60 };
  it('reversed times are rejected unless the shift crosses midnight', () => {
    expect(reversedTimesError(600, 1080, day)).toBeNull();
    expect(reversedTimesError(1080, 600, day)).toMatch(/after the punch-in/);
    expect(reversedTimesError(600, 600, day)).toMatch(/after the punch-in/);
    expect(reversedTimesError(1320, 360, night)).toBeNull();
  });
  it('weekly off / holiday needs no correction unless it has punches', () => {
    expect(offDayCorrectionError({ weeklyOff: true, holidayName: null, hasPunches: false })).toBe("It's a weekly off · no correction needed");
    expect(offDayCorrectionError({ weeklyOff: false, holidayName: 'Christmas', hasPunches: false })).toBe('Christmas is a holiday · no correction needed');
    expect(offDayCorrectionError({ weeklyOff: true, holidayName: null, hasPunches: true })).toBeNull();
    expect(offDayCorrectionError({ weeklyOff: false, holidayName: null, hasPunches: false })).toBeNull();
  });
});

describe('timesheet vs attendance', () => {
  it('time on a full-day leave is a conflict; half-day leave is not', () => {
    expect(leaveDayConflicts([
      { date: '2026-12-01', leaveFraction: 1, minutes: 60 },
      { date: '2026-12-02', leaveFraction: 0.5, minutes: 240 },
      { date: '2026-12-03', leaveFraction: 1, minutes: 0 },
    ])).toEqual(['2026-12-01']);
  });
  it('absent with no punches + logged time is flagged for the approver', () => {
    expect(attendanceMismatch({ minutes: 480, attendanceStatus: 'ABSENT', hasPunches: false, leaveFraction: 0 })).toBe(true);
    expect(attendanceMismatch({ minutes: 480, attendanceStatus: 'ABSENT', hasPunches: true, leaveFraction: 0 })).toBe(false);
    expect(attendanceMismatch({ minutes: 0, attendanceStatus: 'ABSENT', hasPunches: false, leaveFraction: 0 })).toBe(false);
    expect(attendanceMismatch({ minutes: 480, attendanceStatus: 'PRESENT', hasPunches: true, leaveFraction: 0 })).toBe(false);
    expect(attendanceMismatch({ minutes: 60, attendanceStatus: 'LEAVE', hasPunches: false, leaveFraction: 1 })).toBe(true);
  });
  it('submission opens on the last working day up to Friday', () => {
    expect(submitOpenDay('2026-12-21', (d) => d === '2026-12-25')).toBe('2026-12-24');
    expect(submitOpenDay('2026-11-30', () => false)).toBe('2026-12-04');
    expect(submitOpenDay('2026-11-30', () => true)).toBe('2026-12-04');
  });
});

describe('overdue pending reminders', () => {
  it('due once the start date has passed; HR from 3 days past', () => {
    expect(overdueReminder('2026-12-07', '2026-12-07')).toEqual({ due: false, daysPast: 0, notifyHr: false });
    expect(overdueReminder('2026-12-06', '2026-12-07')).toEqual({ due: true, daysPast: 1, notifyHr: false });
    expect(overdueReminder('2026-12-04', '2026-12-07')).toEqual({ due: true, daysPast: 3, notifyHr: true });
    expect(overdueReminder('2026-12-10', '2026-12-07').due).toBe(false);
  });
});
