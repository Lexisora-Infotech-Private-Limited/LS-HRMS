import { describe, expect, it } from 'vitest';
import { leaveApplySchema, leaveListQuery } from '@lexisora/shared';
import { catchUpPeriodKeys, creditDaysFor, cyclePeriodKeys, nextCycleAvailable, remainingAccrual, unitsByYear } from './leave-calc';

const monthlyEl = { frequency: 'MONTHLY', daysPerPeriod: 1.5, prorateOnJoin: true };

describe('accrual catch-up periods', () => {
  it('every period of the cycle up to today (oldest first)', () => {
    expect(catchUpPeriodKeys('MONTHLY', '2026-04-10')).toEqual(['2026-01', '2026-02', '2026-03', '2026-04']);
    expect(catchUpPeriodKeys('QUARTERLY', '2026-08-01')).toEqual(['2026-01', '2026-04', '2026-07']);
    expect(catchUpPeriodKeys('YEARLY', '2026-08-01')).toEqual(['2026']);
  });
  it('never before the rule took effect, never after it ended', () => {
    expect(catchUpPeriodKeys('MONTHLY', '2026-04-10', { from: '2026-03-15' })).toEqual(['2026-03', '2026-04']);
    expect(catchUpPeriodKeys('MONTHLY', '2026-04-10', { to: '2026-02-01' })).toEqual(['2026-01', '2026-02']);
    expect(catchUpPeriodKeys('YEARLY', '2026-04-10', { from: '2027-01-01' })).toEqual([]);
  });
  it('unscheduled frequencies have no periods', () => {
    expect(cyclePeriodKeys('ON_APPROVAL', 2026)).toEqual([]);
    expect(cyclePeriodKeys('NONE', 2026)).toEqual([]);
  });
  it('a mid-cycle joiner is credited only from the join month (≤ 15th) by the existing proration', () => {
    const credited = catchUpPeriodKeys('MONTHLY', '2026-06-20').map((k) => creditDaysFor(monthlyEl, k, '2026-04-10'));
    expect(credited).toEqual([0, 0, 0, 1.5, 1.5, 1.5]);
    const late = catchUpPeriodKeys('MONTHLY', '2026-06-20').map((k) => creditDaysFor(monthlyEl, k, '2026-04-20'));
    expect(late).toEqual([0, 0, 0, 0, 1.5, 1.5]);
  });
});

describe('"more accruing by Dec"', () => {
  it('counts the periods after the current one', () => {
    expect(remainingAccrual(monthlyEl, '2026-11-15', null)).toBe(1.5);
    expect(remainingAccrual(monthlyEl, '2026-06-02', null)).toBe(9);
    expect(remainingAccrual({ ...monthlyEl, frequency: 'QUARTERLY', daysPerPeriod: 4.5 }, '2026-08-01', null)).toBe(4.5);
  });
  it('nothing left in December (no text)', () => {
    expect(remainingAccrual(monthlyEl, '2026-12-07', null)).toBe(0);
    expect(remainingAccrual({ ...monthlyEl, frequency: 'QUARTERLY' }, '2026-11-01', null)).toBe(0);
    expect(remainingAccrual({ ...monthlyEl, frequency: 'YEARLY' }, '2026-03-01', null)).toBe(0);
  });
});

describe('leave in the next cycle', () => {
  it('a request spanning 30 Dec – 4 Jan is split by year', () => {
    const days = [
      { date: '2026-12-30', units: 1 },
      { date: '2026-12-31', units: 1 },
      { date: '2027-01-01', units: 1 },
      { date: '2027-01-02', units: 0 },
      { date: '2027-01-03', units: 0 },
      { date: '2027-01-04', units: 1 },
    ];
    expect(unitsByYear(days)).toEqual([
      [2026, 2],
      [2027, 2],
    ]);
  });
  it('next cycle = its ledger + credits not posted yet + carry forward from this year', () => {
    // No 2027 ledger yet; Jan EL (1.5) not credited; 10 left this year, 2 taken by this request, cap 30.
    expect(nextCycleAvailable({ ledgerAvailable: 0, unpostedCredits: 1.5, yearEndDone: false, closing: 8, carryForwardMax: 30 })).toBe(9.5);
    // Carry forward capped; no carry forward rule → only the credits.
    expect(nextCycleAvailable({ ledgerAvailable: 0, unpostedCredits: 12, yearEndDone: false, closing: 40, carryForwardMax: 30 })).toBe(42);
    expect(nextCycleAvailable({ ledgerAvailable: 0, unpostedCredits: 12, yearEndDone: false, closing: 40, carryForwardMax: null })).toBe(12);
    // Already-booked days in that year are in its ledger balance; after year-end the carry is posted.
    expect(nextCycleAvailable({ ledgerAvailable: -2, unpostedCredits: 1.5, yearEndDone: false, closing: 5, carryForwardMax: 30 })).toBe(4.5);
    expect(nextCycleAvailable({ ledgerAvailable: 9.5, unpostedCredits: 0, yearEndDone: true, closing: 99, carryForwardMax: 30 })).toBe(9.5);
  });
});

describe('apply / list validation', () => {
  const base = { leaveTypeId: 't1', reason: 'x' };
  it('half day on a multi-day request is a 400', () => {
    const r = leaveApplySchema.safeParse({ ...base, fromDate: '2026-12-14', toDate: '2026-12-16', halfDay: 'FIRST_HALF' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/^Half day applies to single-day leave/);
  });
  it('single-day half day and multi-day first/last-day halves are fine', () => {
    expect(leaveApplySchema.safeParse({ ...base, fromDate: '2026-12-14', toDate: '2026-12-14', halfDay: 'FIRST_HALF' }).success).toBe(true);
    expect(leaveApplySchema.safeParse({ ...base, fromDate: '2026-12-14', toDate: '2026-12-16', fromSession: 'SECOND_HALF', toSession: 'FIRST_HALF' }).success).toBe(true);
  });
  it('dates must be real', () => {
    expect(leaveApplySchema.safeParse({ ...base, fromDate: '2026-02-30', toDate: '2026-03-02' }).success).toBe(false);
  });
  it('status filter must be known statuses or ALL', () => {
    expect(leaveListQuery.safeParse({ status: 'FOO' }).success).toBe(false);
    expect(leaveListQuery.parse({ status: 'pending,approved' }).status).toBe('PENDING,APPROVED');
    expect(leaveListQuery.parse({ status: 'ALL' }).status).toBe('ALL');
    expect(leaveListQuery.parse({}).status).toBeUndefined();
  });
});
