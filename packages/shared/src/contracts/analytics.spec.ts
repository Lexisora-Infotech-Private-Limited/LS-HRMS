import { describe, expect, it } from 'vitest';
import { buildInsights, lastMonths, linearForecast, pctChange, turnoverPct, type AnalyticsDto, type MonthPoint } from './analytics';

const series = (months: string[], values: number[]): MonthPoint[] => months.map((month, i) => ({ month, value: values[i]! }));

describe('lastMonths', () => {
  it('counts back across a year boundary, oldest first', () => {
    expect(lastMonths('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });
  it('one month is the month itself', () => {
    expect(lastMonths('2026-12', 1)).toEqual(['2026-12']);
  });
});

describe('linearForecast', () => {
  const m = lastMonths('2026-06', 6);
  it('continues a straight line', () => {
    const f = linearForecast(series(m, [10, 12, 14, 16, 18, 20]), 3);
    expect(f).toEqual([
      { month: '2026-07', value: 22 },
      { month: '2026-08', value: 24 },
      { month: '2026-09', value: 26 },
    ]);
  });
  it('never goes below zero', () => {
    const f = linearForecast(series(m, [10, 8, 6, 4, 2, 0]), 3);
    expect(f.every((p) => p.value >= 0)).toBe(true);
    expect(f[2]!.value).toBe(0);
  });
  it('repeats the last value when there are too few points for a trend', () => {
    expect(linearForecast(series(['2026-05', '2026-06'], [3, 7]), 2)).toEqual([
      { month: '2026-07', value: 7 },
      { month: '2026-08', value: 7 },
    ]);
  });
  it('empty in, empty out', () => {
    expect(linearForecast([], 3)).toEqual([]);
  });
  it('flat data stays flat', () => {
    expect(linearForecast(series(m, [5, 5, 5, 5, 5, 5]), 2).map((p) => p.value)).toEqual([5, 5]);
  });
});

describe('turnoverPct and pctChange', () => {
  it('turnover is leavers over average headcount, one decimal', () => {
    expect(turnoverPct(3, 40)).toBe(7.5);
    expect(turnoverPct(1, 3)).toBe(33.3);
    expect(turnoverPct(2, 0)).toBe(0);
  });
  it('change has no base when the previous value is zero', () => {
    expect(pctChange(0, 5)).toBeNull();
    expect(pctChange(4, 5)).toBe(25);
    expect(pctChange(10, 5)).toBe(-50);
  });
});

describe('buildInsights', () => {
  const months = lastMonths('2026-06', 3);
  const base = (over: Partial<Parameters<typeof buildInsights>[0]> = {}): Parameters<typeof buildInsights>[0] => ({
    absenceRatePct: series(months, [2, 2, 2]),
    lateArrivals: series(months, [10, 10, 10]),
    overtimeHours: series(months, [0, 0, 0]),
    departments: [],
    turnoverPct: 8,
    headcount: series(months, [20, 20, 20]),
    payrollCost: null,
    ...over,
  });
  const keys = (i: ReturnType<typeof buildInsights>) => i.map((x) => x.key);

  it('says nothing unusual when every measure is steady', () => {
    expect(keys(buildInsights(base()))).toEqual(['steady']);
  });
  it('flags a jump in absence, and a fall as good news', () => {
    expect(keys(buildInsights(base({ absenceRatePct: series(months, [2, 2, 3]) })))).toContain('absence-up');
    const down = buildInsights(base({ absenceRatePct: series(months, [4, 4, 2]) }));
    expect(down.find((x) => x.key === 'absence-down')?.tone).toBe('good');
  });
  it('ignores a big percentage jump on tiny absence', () => {
    expect(keys(buildInsights(base({ absenceRatePct: series(months, [0.5, 0.5, 1]) })))).toEqual(['steady']);
  });
  it('flags late arrivals and overtime rising', () => {
    const k = keys(buildInsights(base({ lateArrivals: series(months, [10, 10, 14]), overtimeHours: series(months, [10, 10, 20]) })));
    expect(k).toContain('late-up');
    expect(k).toContain('ot-up');
  });
  it('flags high annual turnover', () => {
    expect(keys(buildInsights(base({ turnoverPct: 25 })))).toContain('turnover');
  });

  const dept = (over: Partial<AnalyticsDto['departments'][number]>): AnalyticsDto['departments'][number] => ({ id: 'd1', name: 'Sales', headcount: 5, absenceRatePct: 2, lateArrivals: 0, avgTenureMonths: 12, leaversLast12: 0, ...over });

  it('flags a department with twice the company absence', () => {
    const i = buildInsights(base({ departments: [dept({ absenceRatePct: 6 })] }));
    expect(keys(i)).toContain('dept-abs-d1');
  });
  it('never reports on a department of fewer than three people', () => {
    const i = buildInsights(base({ departments: [dept({ headcount: 2, absenceRatePct: 30, leaversLast12: 5 })] }));
    expect(keys(i).some((k) => k.startsWith('dept-'))).toBe(false);
  });
  it('flags department turnover', () => {
    expect(keys(buildInsights(base({ departments: [dept({ headcount: 4, leaversLast12: 2 })] })))).toContain('dept-turn-d1');
  });
  it('flags payroll cost per person rising only when pay is visible', () => {
    const pay = series(months, [100_000, 100_000, 120_000]);
    expect(keys(buildInsights(base({ payrollCost: pay })))).toContain('cost-per-head');
    expect(keys(buildInsights(base()))).not.toContain('cost-per-head');
  });
  it('department insights are about the team, framed as something to look into', () => {
    const i = buildInsights(base({ turnoverPct: 30, departments: [dept({ absenceRatePct: 8, leaversLast12: 3 })] })).filter((x) => x.key.startsWith('dept-'));
    expect(i).toHaveLength(2);
    for (const x of i) {
      expect(x.title.startsWith('Sales:')).toBe(true);
      expect(x.detail).toMatch(/may help|worth reviewing/);
    }
  });
});
