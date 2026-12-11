/**
 * HR analytics and workforce insights. Everything here is aggregate (company, department,
 * month); insights are decision support written as "worth a look", never verdicts about a
 * person, and nothing is acted on automatically. Forecasts are simple trend lines, labelled as
 * estimates.
 */

export type MonthPoint = { month: string; value: number };

export type AnalyticsDto = {
  months: string[];
  headcount: MonthPoint[];
  joiners: MonthPoint[];
  leavers: MonthPoint[];
  /** Leavers in the last 12 months ÷ average headcount, as a percentage. */
  turnoverPct: number;
  /** Absent days ÷ expected working days, %, per month. */
  absenceRatePct: MonthPoint[];
  leaveDays: MonthPoint[];
  lateArrivals: MonthPoint[];
  overtimeHours: MonthPoint[];
  /** null when the viewer can't see pay. */
  payrollCost: MonthPoint[] | null;
  departments: { id: string | null; name: string; headcount: number; absenceRatePct: number; lateArrivals: number; avgTenureMonths: number; leaversLast12: number }[];
  forecast: { headcount: MonthPoint[]; payrollCost: MonthPoint[] | null };
  insights: Insight[];
  generatedAt: string;
};

export type Insight = {
  key: string;
  tone: 'attention' | 'info' | 'good';
  title: string;
  detail: string;
  link?: string;
};

/** Pure: the `n` months ending with `end` (YYYY-MM), oldest first. */
export function lastMonths(end: string, n: number): string[] {
  const [y, m] = end.split('-').map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => {
    const t = y * 12 + (m - 1) - (n - 1 - i);
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  });
}

/** Pure: least-squares trend over the points, projected `ahead` months (never below 0). */
export function linearForecast(points: MonthPoint[], ahead: number): MonthPoint[] {
  const ys = points.map((p) => p.value);
  const n = ys.length;
  if (!n) return [];
  const last = points[n - 1]!.month;
  const next = lastMonths(addMonths(last, ahead), ahead);
  if (n < 3) return next.map((month) => ({ month, value: ys[n - 1]! }));
  const xm = (n - 1) / 2;
  const ym = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  ys.forEach((v, i) => {
    num += (i - xm) * (v - ym);
    den += (i - xm) ** 2;
  });
  const slope = den ? num / den : 0;
  return next.map((month, k) => ({ month, value: Math.max(0, Math.round((ym + slope * (n - 1 + k + 1 - xm)) * 10) / 10) }));
}

function addMonths(month: string, k: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** Pure: annual turnover % = leavers ÷ average headcount × 100 (1 decimal). */
export function turnoverPct(leavers: number, avgHeadcount: number): number {
  return avgHeadcount > 0 ? Math.round((leavers / avgHeadcount) * 1000) / 10 : 0;
}

/** Pure: % change from `prev` to `cur` (null when there is no base). */
export function pctChange(prev: number, cur: number): number | null {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

/**
 * Pure: rule-based insights from the aggregates. Department-level only (never singles out a
 * person); small groups (< 3 people) are skipped so nobody is identifiable.
 */
export function buildInsights(a: Pick<AnalyticsDto, 'absenceRatePct' | 'lateArrivals' | 'overtimeHours' | 'departments' | 'turnoverPct' | 'headcount' | 'payrollCost'>): Insight[] {
  const out: Insight[] = [];
  const lastTwo = <T extends MonthPoint>(s: T[]) => (s.length >= 2 ? [s[s.length - 2]!.value, s[s.length - 1]!.value] : null);

  const abs = lastTwo(a.absenceRatePct);
  if (abs) {
    const ch = pctChange(abs[0], abs[1]);
    if (ch !== null && ch >= 25 && abs[1] >= 2) out.push({ key: 'absence-up', tone: 'attention', title: `Absence rose ${ch}% last month`, detail: `${abs[1]}% of working days were missed, up from ${abs[0]}%. Check whether it's seasonal illness, workload or one team.` });
    else if (ch !== null && ch <= -25) out.push({ key: 'absence-down', tone: 'good', title: `Absence fell ${-ch}% last month`, detail: `${abs[1]}% of working days were missed, down from ${abs[0]}%.` });
  }
  const late = lastTwo(a.lateArrivals);
  if (late) {
    const ch = pctChange(late[0], late[1]);
    if (ch !== null && ch >= 30 && late[1] >= 5) out.push({ key: 'late-up', tone: 'attention', title: `Late arrivals up ${ch}%`, detail: `${late[1]} late arrivals last month against ${late[0]} the month before. Shift timings or commute changes are common causes.` });
  }
  const ot = lastTwo(a.overtimeHours);
  if (ot && ot[1] > 0) {
    const ch = pctChange(ot[0], ot[1]);
    if (ch !== null && ch >= 30) out.push({ key: 'ot-up', tone: 'attention', title: `Overtime up ${ch}%`, detail: `${ot[1]} approved overtime hours last month. Sustained overtime can point to under-staffing and burnout risk.`, link: '/workforce?tab=team' });
  }

  const big = a.departments.filter((d) => d.headcount >= 3);
  const companyAbs = a.absenceRatePct.length ? a.absenceRatePct[a.absenceRatePct.length - 1]!.value : 0;
  for (const d of big) {
    if (companyAbs > 0 && d.absenceRatePct >= companyAbs * 2 && d.absenceRatePct >= 4) {
      out.push({ key: `dept-abs-${d.id ?? 'none'}`, tone: 'attention', title: `${d.name}: absence twice the company rate`, detail: `${d.absenceRatePct}% against ${companyAbs}% overall last month. A conversation with the team lead may help find the cause.` });
    }
    if (d.leaversLast12 >= 2 && d.headcount > 0 && d.leaversLast12 / (d.headcount + d.leaversLast12) >= 0.25) {
      out.push({ key: `dept-turn-${d.id ?? 'none'}`, tone: 'attention', title: `${d.name}: high turnover`, detail: `${d.leaversLast12} people left in the last 12 months (team of ${d.headcount} now). Exit reasons and workload are worth reviewing.` });
    }
  }

  if (a.turnoverPct >= 20) out.push({ key: 'turnover', tone: 'attention', title: `Annual turnover ${a.turnoverPct}%`, detail: 'Above the 20% many companies use as a warning level. Look at where and when people leave.' });

  const hc = lastTwo(a.headcount);
  const pay = a.payrollCost ? lastTwo(a.payrollCost) : null;
  if (hc && pay && hc[0] > 0 && pay[0] > 0) {
    const perHead = pctChange(pay[0] / hc[0], pay[1] / hc[1]);
    if (perHead !== null && perHead >= 10) out.push({ key: 'cost-per-head', tone: 'info', title: `Payroll cost per person up ${perHead}%`, detail: 'Raises, overtime, bonuses or arrears can explain it; check the latest pay run.', link: '/payroll' });
  }
  if (!out.length) out.push({ key: 'steady', tone: 'good', title: 'Nothing unusual', detail: 'Absence, lateness, overtime and turnover are within their usual range.' });
  return out;
}
