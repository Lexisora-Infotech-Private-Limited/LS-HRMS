import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_OVERTIME_POLICY,
  averageWeeklyHours,
  defaultWorkingTime,
  longestConsecutiveRun,
  overtimeFor,
  overtimePayPaise,
  shortRestCount,
  workingTimeSeverity,
} from '@lexisora/shared';
import { runWithContext } from '../../../core/context/request-context';
import { cacheRegion } from '../../../core/region/region-cache';
import { OrgService } from '../../../core/org/org.service';
import { fakeTable } from '../../../core/testing/fake-prisma';
import { WorkforceService, shiftWorkMinutes } from './workforce.service';

const TODAY = '2026-12-07';
const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T06:00:00Z`));
});
afterEach(() => {
  vi.useRealTimers();
  cacheRegion('t1', 'IN');
});

describe('overtime rules (pure)', () => {
  const p = { minMinutes: 30, roundDownTo: 15 };
  it('after-shift overtime counts from the threshold, rounded down', () => {
    expect(overtimeFor({ status: 'PRESENT', workedMinutes: 480 + 29, expectedMinutes: 480 }, p)).toBeNull();
    expect(overtimeFor({ status: 'PRESENT', workedMinutes: 480 + 44, expectedMinutes: 480 }, p)).toEqual({ kind: 'WORKDAY', minutes: 30 });
    expect(overtimeFor({ status: 'PRESENT', workedMinutes: 480 + 95, expectedMinutes: 480 }, p)).toEqual({ kind: 'WORKDAY', minutes: 90 });
  });
  it('all work on a weekly off or holiday is overtime; absences and leave never are', () => {
    expect(overtimeFor({ status: 'WEEKLY_OFF_WORKED', workedMinutes: 300, expectedMinutes: 480 }, p)).toEqual({ kind: 'WEEKLY_OFF', minutes: 300 });
    expect(overtimeFor({ status: 'HOLIDAY_WORKED', workedMinutes: 125, expectedMinutes: 0 }, p)).toEqual({ kind: 'HOLIDAY', minutes: 120 });
    expect(overtimeFor({ status: 'LEAVE', workedMinutes: 600, expectedMinutes: 480 }, p)).toBeNull();
    expect(overtimeFor({ status: 'ABSENT', workedMinutes: 0, expectedMinutes: 480 }, p)).toBeNull();
  });
  it('caps a day at 16 hours (bad punch data)', () => {
    expect(overtimeFor({ status: 'HOLIDAY_WORKED', workedMinutes: 2000, expectedMinutes: 0 }, { minMinutes: 30, roundDownTo: 1 })?.minutes).toBe(960);
  });
  it('pay: none, flat per hour, or hourly rate × multiplier (higher on off days)', () => {
    const base = { ...DEFAULT_OVERTIME_POLICY, standardMonthlyHours: 200 };
    expect(overtimePayPaise({ minutes: 120, kind: 'WORKDAY', grossMonthlyPaise: 40_00_000 }, base)).toBe(0); // NONE
    expect(overtimePayPaise({ minutes: 90, kind: 'WORKDAY', grossMonthlyPaise: null }, { ...base, payMode: 'FLAT', flatHourlyPaise: 20_000 })).toBe(30_000);
    // ₹40,000 / 200 h = ₹200/h → 2 h × 1.5 = ₹600; off day ×2 = ₹800
    expect(overtimePayPaise({ minutes: 120, kind: 'WORKDAY', grossMonthlyPaise: 40_00_000 }, { ...base, payMode: 'MULTIPLIER' })).toBe(60_000);
    expect(overtimePayPaise({ minutes: 120, kind: 'WEEKLY_OFF', grossMonthlyPaise: 40_00_000 }, { ...base, payMode: 'MULTIPLIER' })).toBe(80_000);
    expect(overtimePayPaise({ minutes: 120, kind: 'WORKDAY', grossMonthlyPaise: null }, { ...base, payMode: 'MULTIPLIER' })).toBe(0);
  });
  it('shift length minus break, across midnight too', () => {
    expect(shiftWorkMinutes({ startMinute: 570, endMinute: 1110, breakMinutes: 60 })).toBe(480);
    expect(shiftWorkMinutes({ startMinute: 1320, endMinute: 360, breakMinutes: 30 })).toBe(450);
  });
});

describe('working-time rules (pure)', () => {
  it('UK on by default with the regulations as defaults; elsewhere off', () => {
    expect(defaultWorkingTime('GB')).toMatchObject({ enabled: true, weeklyLimitHours: 48, referenceWeeks: 17, dailyRestHours: 11 });
    expect(defaultWorkingTime('IN').enabled).toBe(false);
  });
  it('average weekly hours over the reference period', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(i + 17).padStart(2, '0')}`, minutes: 600 })); // 14 × 10 h
    expect(averageWeeklyHours(days, '2026-11-30', 2)).toBe(70);
    expect(averageWeeklyHours(days, '2026-11-30', 4)).toBe(35); // older weeks have no attendance → 0 h
  });
  it('short rest between days and long runs without a day off', () => {
    const spans = [
      { inAt: '2026-12-01T09:00:00Z', outAt: '2026-12-01T22:00:00Z' },
      { inAt: '2026-12-02T07:00:00Z', outAt: '2026-12-02T17:00:00Z' }, // 9 h rest
      { inAt: '2026-12-03T09:00:00Z', outAt: '2026-12-03T17:00:00Z' }, // 16 h rest
    ];
    expect(shortRestCount(spans, 11)).toBe(1);
    expect(longestConsecutiveRun(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-06'])).toBe(3);
    expect(longestConsecutiveRun([])).toBe(0);
  });
  it('severity: over the limit without an opt-out is overdue; an opt-out removes that', () => {
    const s = defaultWorkingTime('GB');
    expect(workingTimeSeverity({ averageWeeklyHours: 50, optedOut: false, shortRests: 0, longestRun: 5 }, s).severity).toBe('overdue');
    expect(workingTimeSeverity({ averageWeeklyHours: 50, optedOut: true, shortRests: 0, longestRun: 5 }, s).severity).toBe('ok');
    expect(workingTimeSeverity({ averageWeeklyHours: 45, optedOut: false, shortRests: 0, longestRun: 5 }, s).severity).toBe('due');
    const r = workingTimeSeverity({ averageWeeklyHours: 30, optedOut: false, shortRests: 2, longestRun: 9 }, s);
    expect(r.severity).toBe('due');
    expect(r.notes).toHaveLength(2);
  });
});

const person = (id: string, fullName: string, managerId: string | null, permissions: string[], shiftId = 'sDay') => ({ id, fullName, managerId, shiftId, userId: `u-${id}`, status: 'ACTIVE', user: { status: 'ACTIVE', role: { permissions } } });

function setup(otPolicy = { ...DEFAULT_OVERTIME_POLICY, enabled: true }) {
  const prisma: any = {
    employee: fakeTable([
      person('e1', 'Asha Kumar', 'm1', ['attendance.self']),
      person('e2', 'Ravi Shah', 'm1', ['attendance.self'], 'sNight'),
      person('m1', 'Meena Rao', null, ['attendance.self', 'attendance.regularize.approve']),
    ]),
    approvalDelegation: fakeTable([]),
    attendanceDay: fakeTable([
      { employeeId: 'e1', date: d('2026-12-06'), status: 'PRESENT', workedMinutes: 480 + 70, shiftId: 'sDay' },
      { employeeId: 'e2', date: d('2026-12-06'), status: 'PRESENT', workedMinutes: 450, shiftId: 'sNight' },
      { employeeId: 'm1', date: d('2026-12-06'), status: 'WEEKLY_OFF_WORKED', workedMinutes: 240, shiftId: 'sDay' },
    ]),
    shift: fakeTable([
      { id: 'sDay', name: 'Day', startMinute: 570, endMinute: 1110, breakMinutes: 60 },
      { id: 'sNight', name: 'Night', startMinute: 1320, endMinute: 360, breakMinutes: 30 },
    ]),
    overtimeEntry: fakeTable([], { status: 'PENDING', approvedMinutes: null, employeeNote: null, decidedByName: null, decisionComment: null }),
    shiftSwapRequest: fakeTable([], { status: 'PENDING_PEER', approverEmployeeId: null, decidedByName: null, decisionComment: null }),
    shiftAssignment: { createMany: vi.fn(async () => ({ count: 2 })) },
    workingTimeOptOut: fakeTable([]),
  };
  prisma.overtimeEntry.findUnique = async ({ where }: any) => (where.employeeId_date ? prisma.overtimeEntry.rows.find((r: any) => r.employeeId === where.employeeId_date.employeeId && r.date.getTime() === where.employeeId_date.date.getTime()) : prisma.overtimeEntry.rows.find((r: any) => r.id === where.id)) ?? null;
  prisma.overtimeEntry.delete = async ({ where }: any) => prisma.overtimeEntry.rows.splice(prisma.overtimeEntry.rows.findIndex((r: any) => r.id === where.id), 1);
  const org = new OrgService(prisma);
  const notifications = { notify: vi.fn(async () => undefined), usersForEmployees: vi.fn(async (ids: (string | null)[]) => ids.filter(Boolean).map((i) => `u-${i}`)), usersWithPermission: vi.fn(async () => ['u-hr']) };
  const events = { emit: vi.fn() };
  const settings = { get: vi.fn(async (k: string, f: unknown) => (k === 'time.overtime' ? otPolicy : f)), set: vi.fn(async () => undefined) };
  const policies = { shiftFor: vi.fn(async (e: { shiftId: string }) => prisma.shift.rows.find((s: any) => s.id === e.shiftId)) };
  const attendance = { recomputeRange: vi.fn(async () => 2) };
  const locks = { isLocked: vi.fn(async () => false) };
  const svc = new WorkforceService(prisma, org, { record: vi.fn(async () => undefined) } as any, notifications as any, { toUser: vi.fn() } as any, settings as any, events as any, policies as any, attendance as any, locks as any);
  return { prisma, svc, events, attendance, notifications };
}
const as = <T,>(id: string, perms: string[], fn: () => Promise<T>) => runWithContext({ tenantId: 't1', userId: `u-${id}`, employeeId: id, userName: id, permissions: new Set(perms) }, fn);
const APPROVER = ['attendance.self', 'attendance.regularize.approve'];

describe('WorkforceService · overtime', () => {
  it('nothing happens while the company has overtime off (India default)', async () => {
    const { svc, prisma } = setup({ ...DEFAULT_OVERTIME_POLICY });
    expect(await as('m1', APPROVER, () => svc.detectOvertime('2026-12-06'))).toBe(0);
    expect(prisma.overtimeEntry.rows).toHaveLength(0);
  });

  it('finds overtime on the finished day and routes it up the reporting line; re-running is idempotent', async () => {
    const { svc, prisma } = setup();
    expect(await as('m1', APPROVER, () => svc.detectOvertime('2026-12-06'))).toBe(2); // e1 after shift, m1 weekly off; e2 exactly a shift
    const e1 = prisma.overtimeEntry.rows.find((r: any) => r.employeeId === 'e1');
    expect(e1).toMatchObject({ kind: 'WORKDAY', overtimeMinutes: 60, expectedMinutes: 480, approverEmployeeId: 'm1' });
    expect(prisma.overtimeEntry.rows.find((r: any) => r.employeeId === 'm1')).toMatchObject({ kind: 'WEEKLY_OFF', overtimeMinutes: 240, approverEmployeeId: null }); // nobody above → HR
    expect(await as('m1', APPROVER, () => svc.detectOvertime('2026-12-06'))).toBe(0);
    expect(prisma.overtimeEntry.rows).toHaveLength(2);
  });

  it('approval (possibly fewer minutes) tells payroll when the policy pays; never your own', async () => {
    const { svc, prisma, events } = setup({ ...DEFAULT_OVERTIME_POLICY, enabled: true, payMode: 'MULTIPLIER' });
    await as('m1', APPROVER, () => svc.detectOvertime('2026-12-06'));
    const e1 = prisma.overtimeEntry.rows.find((r: any) => r.employeeId === 'e1');
    const mine = prisma.overtimeEntry.rows.find((r: any) => r.employeeId === 'm1');
    await expect(as('m1', APPROVER, () => svc.decideOvertime(mine.id, { decision: 'APPROVE' }))).rejects.toMatchObject({ status: 403 });
    await expect(as('m1', APPROVER, () => svc.decideOvertime(e1.id, { decision: 'APPROVE', approvedMinutes: 90 }))).rejects.toMatchObject({ response: { code: 'TOO_MANY_MINUTES' } });
    const r = await as('m1', APPROVER, () => svc.decideOvertime(e1.id, { decision: 'APPROVE', approvedMinutes: 45 }));
    expect(r).toMatchObject({ status: 'APPROVED', approvedMinutes: 45 });
    expect(events.emit).toHaveBeenCalledWith('overtime.approved', expect.objectContaining({ entryId: e1.id, employeeId: 'e1', minutes: 45, kind: 'WORKDAY', date: '2026-12-06' }));
  });

  it('track-only policy: approved but nothing is sent to payroll', async () => {
    const { svc, prisma, events } = setup();
    await as('m1', APPROVER, () => svc.detectOvertime('2026-12-06'));
    const e1 = prisma.overtimeEntry.rows.find((r: any) => r.employeeId === 'e1');
    await as('m1', APPROVER, () => svc.decideOvertime(e1.id, { decision: 'APPROVE' }));
    expect(events.emit).not.toHaveBeenCalled();
  });
});

describe('WorkforceService · shift swaps', () => {
  it('colleague agrees → manager approves → one-day assignments for both, days recomputed', async () => {
    const { svc, prisma, attendance } = setup();
    const r = await as('e1', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'e2', date: '2026-12-10', reason: 'Doctor' }));
    expect(r).toMatchObject({ status: 'PENDING_PEER', requesterShift: 'Day 09:30–18:30', peerShift: 'Night 22:00–06:00', can: { respond: false, decide: false, cancel: true } });
    await expect(as('e1', ['attendance.self'], () => svc.respondSwap(r.id, true))).rejects.toMatchObject({ status: 404 }); // only the colleague
    const accepted = await as('e2', ['attendance.self'], () => svc.respondSwap(r.id, true));
    expect(accepted.status).toBe('PENDING_MANAGER');
    expect(prisma.shiftSwapRequest.rows[0].approverEmployeeId).toBe('m1');
    const done = await as('m1', APPROVER, () => svc.decideSwap(r.id, { decision: 'APPROVE' }));
    expect(done.status).toBe('APPROVED');
    const rows = (prisma.shiftAssignment.createMany.mock.calls[0][0] as any).data;
    expect(rows.map((x: any) => [x.employeeId, x.shiftId])).toEqual([['e1', 'sNight'], ['e2', 'sDay']]);
    expect(rows.every((x: any) => x.assignedByName.startsWith('Shift swap') && x.effectiveFrom.getTime() === x.effectiveTo.getTime())).toBe(true);
    expect(attendance.recomputeRange).toHaveBeenCalledWith(['e1', 'e2'], '2026-12-10', '2026-12-10');
  });

  it('rejects: yourself, past days, same shift, a second open request', async () => {
    const { svc, prisma } = setup();
    await expect(as('e1', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'e1', date: '2026-12-10' }))).rejects.toMatchObject({ response: { code: 'SWAP_SELF' } });
    await expect(as('e1', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'e2', date: TODAY }))).rejects.toMatchObject({ response: { code: 'SWAP_PAST' } });
    await expect(as('e1', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'm1', date: '2026-12-10' }))).rejects.toMatchObject({ response: { code: 'SAME_SHIFT' } });
    await as('e1', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'e2', date: '2026-12-10' }));
    await expect(as('e2', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'e1', date: '2026-12-10' }))).rejects.toMatchObject({ response: { code: 'SWAP_OPEN' } });
    expect(prisma.shiftSwapRequest.rows).toHaveLength(1);
  });

  it('nobody in the swap approves it', async () => {
    const { svc } = setup();
    const r = await as('e1', ['attendance.self'], () => svc.createSwap({ peerEmployeeId: 'e2', date: '2026-12-10' }));
    await as('e2', ['attendance.self'], () => svc.respondSwap(r.id, true));
    await expect(as('e2', ['attendance.self', 'attendance.manage'], () => svc.decideSwap(r.id, { decision: 'APPROVE' }))).rejects.toMatchObject({ status: 403 });
  });
});
