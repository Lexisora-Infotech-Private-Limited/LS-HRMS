import { describe, expect, it } from 'vitest';
import { DEFAULT_GRATUITY_SETTINGS, computeGratuity, serviceBetween } from './gratuity';

const BASIC_50K = 50_000 * 100;

describe('serviceBetween', () => {
  it('counts the last working day', () => {
    expect(serviceBetween('2020-01-01', '2024-12-31')).toEqual({ years: 5, months: 0, days: 0 });
    expect(serviceBetween('2020-01-01', '2024-12-30')).toEqual({ years: 4, months: 11, days: 30 });
  });
  it('handles month ends and leap years', () => {
    // A 29 Feb or 31st start: the anniversary falls on the month's last day.
    expect(serviceBetween('2020-02-29', '2021-02-27')).toEqual({ years: 1, months: 0, days: 0 });
    expect(serviceBetween('2020-02-29', '2021-02-26')).toEqual({ years: 0, months: 11, days: 29 });
    expect(serviceBetween('2021-01-31', '2021-02-27')).toEqual({ years: 0, months: 1, days: 0 });
    expect(serviceBetween('2021-01-15', '2021-03-14')).toEqual({ years: 0, months: 2, days: 0 });
  });
  it('is zero before joining', () => {
    expect(serviceBetween('2025-05-01', '2025-04-01')).toEqual({ years: 0, months: 0, days: 0 });
  });
});

describe('computeGratuity', () => {
  it('covered: 15/26 × Basic+DA × years', () => {
    const r = computeGratuity({ joiningDate: '2015-04-01', asOf: '2025-03-31', basicDaMonthlyPaise: BASIC_50K });
    expect(r.countedYears).toBe(10);
    expect(r.divisor).toBe(26);
    expect(r.amountPaise).toBe(288_462 * 100); // 50,000 × 15 × 10 / 26 = 2,88,461.54
    expect(r.eligible).toBe(true);
    expect(r.payablePaise).toBe(r.amountPaise);
  });

  it('covered: a part year over six months counts as a full year, six months or less does not', () => {
    expect(computeGratuity({ joiningDate: '2015-01-01', asOf: '2022-07-15', basicDaMonthlyPaise: BASIC_50K }).countedYears).toBe(8); // 7y 6m 15d
    expect(computeGratuity({ joiningDate: '2015-01-01', asOf: '2022-06-30', basicDaMonthlyPaise: BASIC_50K }).countedYears).toBe(7); // 7y 6m 0d
  });

  it('not covered: 15/30 and completed years only', () => {
    const r = computeGratuity({ joiningDate: '2015-01-01', asOf: '2022-10-31', basicDaMonthlyPaise: BASIC_50K, settings: { ...DEFAULT_GRATUITY_SETTINGS, covered: false } });
    expect(r.countedYears).toBe(7);
    expect(r.divisor).toBe(30);
    expect(r.amountPaise).toBe(175_000 * 100);
  });

  it('under 5 years: a provision, not payable, with the date it becomes payable', () => {
    const r = computeGratuity({ joiningDate: '2022-03-15', asOf: '2025-12-31', basicDaMonthlyPaise: BASIC_50K });
    expect(r.eligible).toBe(false);
    expect(r.payablePaise).toBe(0);
    expect(r.amountPaise).toBeGreaterThan(0);
    expect(r.eligibleOn).toBe('2027-03-14');
  });

  it('4 years 240 days counts only when the setting is on', () => {
    const base = { joiningDate: '2020-01-01', asOf: '2024-08-27', basicDaMonthlyPaise: BASIC_50K }; // 4 years + 240 days
    expect(computeGratuity(base).eligible).toBe(false);
    const on = computeGratuity({ ...base, settings: { ...DEFAULT_GRATUITY_SETTINGS, count240Days: true } });
    expect(on.eligible).toBe(true);
    expect(on.eligibleOn).toBe('2024-08-27');
    expect(computeGratuity({ ...base, asOf: '2024-08-26', settings: { ...DEFAULT_GRATUITY_SETTINGS, count240Days: true } }).eligible).toBe(false);
  });

  it('death or disablement waives the 5-year minimum', () => {
    const r = computeGratuity({ joiningDate: '2023-01-01', asOf: '2025-02-10', basicDaMonthlyPaise: BASIC_50K, reason: 'DEATH' });
    expect(r.eligible).toBe(true);
    expect(r.eligibleOn).toBeNull();
    expect(r.payablePaise).toBe(r.amountPaise);
  });

  it('caps the amount', () => {
    const r = computeGratuity({ joiningDate: '1990-01-01', asOf: '2025-12-31', basicDaMonthlyPaise: 3_00_000 * 100 });
    expect(r.capped).toBe(true);
    expect(r.amountPaise).toBe(20_00_000 * 100);
  });

  it('no salary on record → zero with a note', () => {
    const r = computeGratuity({ joiningDate: '2015-01-01', asOf: '2025-12-31', basicDaMonthlyPaise: 0 });
    expect(r.amountPaise).toBe(0);
    expect(r.note).toMatch(/No Basic/);
  });
});
