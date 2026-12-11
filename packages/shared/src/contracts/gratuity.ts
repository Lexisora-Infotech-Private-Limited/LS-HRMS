import { z } from 'zod';

/**
 * Gratuity (India, Payment of Gratuity Act 1972).
 *
 *  Covered by the Act:     last drawn (Basic + DA) × 15 / 26 × years of service, where a part year of
 *                          more than six months counts as a full year (section 4(2)).
 *  Not covered by the Act: last drawn (Basic + DA) × 15 / 30 × completed years only.
 *  Payable after 5 years of continuous service, except on death or disablement (no minimum).
 *  The amount is capped (₹20 lakh since 29 March 2018), and is never paid to interns on stipend.
 */

export const GRATUITY_CAP_PAISE = 20_00_000 * 100;

export type GratuitySettings = {
  /** The company is covered by the Payment of Gratuity Act (10+ employees): 15/26 and the six-month round-up. */
  covered: boolean;
  /** Upper limit in rupees. */
  capRupees: number;
  /** Treat 4 years and 240 days as 5 years (courts read continuous service this way; off = strict 5 years). */
  count240Days: boolean;
};

export const DEFAULT_GRATUITY_SETTINGS: GratuitySettings = { covered: true, capRupees: GRATUITY_CAP_PAISE / 100, count240Days: false };

export const gratuitySettingsSchema = z.object({
  covered: z.boolean(),
  capRupees: z.number().int('Use whole rupees').min(0, 'The cap cannot be negative').max(10_00_00_000, 'That cap is too high'),
  count240Days: z.boolean(),
});

/** Why the service ends (or "ACCRUING" while still employed). Death and disablement waive the 5-year minimum. */
export type GratuityReason = 'ACCRUING' | 'RESIGNATION' | 'RETIREMENT' | 'TERMINATION' | 'DEATH' | 'DISABLEMENT';

export type GratuityInput = {
  joiningDate: string; // YYYY-MM-DD
  asOf: string; // YYYY-MM-DD: last working day, or today while accruing
  basicDaMonthlyPaise: number;
  reason?: GratuityReason;
  settings?: GratuitySettings;
};

export type GratuityResult = {
  service: { years: number; months: number; days: number };
  /** Years the formula multiplies by. */
  countedYears: number;
  /** 26 when covered by the Act, 30 when not. */
  divisor: 26 | 30;
  /** The amount for the service so far, capped — what the company owes (or provides for). */
  amountPaise: number;
  /** True when the cap cut the amount. */
  capped: boolean;
  eligible: boolean;
  /** First date the 5-year minimum is met (null when it is waived). */
  eligibleOn: string | null;
  /** What is due now: the amount when eligible, else 0. */
  payablePaise: number;
  /** One line explaining the figure. */
  note: string;
};

const parse = (k: string) => {
  const [y, m, d] = k.split('-').map(Number);
  return { y: y!, m: m!, d: d! };
};
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const key = (dt: Date) => dt.toISOString().slice(0, 10);
/** Calendar months later; the day is clamped to the month's length (31 Jan + 1 month = 28/29 Feb). */
const addMonths = (k: string, n: number) => {
  const { y, m, d } = parse(k);
  const t = y * 12 + (m - 1) + n;
  const ty = Math.floor(t / 12);
  const tm = (t % 12) + 1;
  return key(new Date(Date.UTC(ty, tm - 1, Math.min(d, daysIn(ty, tm)))));
};
const addYears = (k: string, n: number) => addMonths(k, n * 12);
const addDays = (k: string, n: number) => key(new Date(Date.parse(`${k}T00:00:00Z`) + n * 86_400_000));

/** Completed years, months and days from the joining date up to and including the last day. */
export function serviceBetween(joiningDate: string, asOf: string): { years: number; months: number; days: number } {
  if (asOf < joiningDate) return { years: 0, months: 0, days: 0 };
  const a = parse(joiningDate);
  const end = addDays(asOf, 1); // the last working day counts
  const b = parse(end);
  let total = (b.y - a.y) * 12 + (b.m - a.m);
  if (addMonths(joiningDate, total) > end) total -= 1;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${addMonths(joiningDate, total)}T00:00:00Z`)) / 86_400_000);
  return { years: Math.floor(total / 12), months: total % 12, days };
}

/** Days since the latest service anniversary (for the 4 years + 240 days rule). */
function daysSinceAnniversary(joiningDate: string, asOf: string, years: number): number {
  const anniv = addYears(joiningDate, years);
  return Math.round((Date.parse(`${addDays(asOf, 1)}T00:00:00Z`) - Date.parse(`${anniv}T00:00:00Z`)) / 86_400_000);
}

export function computeGratuity(input: GratuityInput): GratuityResult {
  const s = input.settings ?? DEFAULT_GRATUITY_SETTINGS;
  const reason = input.reason ?? 'ACCRUING';
  const service = serviceBetween(input.joiningDate, input.asOf);
  const partOver6 = service.months > 6 || (service.months === 6 && service.days > 0);
  const countedYears = service.years + (s.covered && partOver6 ? 1 : 0);
  const divisor: 26 | 30 = s.covered ? 26 : 30;
  const raw = Math.round((Math.max(0, input.basicDaMonthlyPaise) * 15 * countedYears) / divisor / 100) * 100;
  const cap = s.capRupees * 100;
  const capped = raw > cap;
  const amountPaise = Math.min(raw, cap);

  const waived = reason === 'DEATH' || reason === 'DISABLEMENT';
  const by240 = s.count240Days && service.years === 4 && daysSinceAnniversary(input.joiningDate, input.asOf, 4) >= 240;
  const eligible = waived || service.years >= 5 || by240;
  const eligibleOn = waived ? null : s.count240Days ? addDays(addYears(input.joiningDate, 4), 239) : addDays(addYears(input.joiningDate, 5), -1);
  const payablePaise = eligible ? amountPaise : 0;

  const svc = `${service.years}y ${service.months}m`;
  const note = !input.basicDaMonthlyPaise
    ? 'No Basic + DA on record: set up a salary to work out gratuity.'
    : waived
      ? `Payable on ${reason === 'DEATH' ? 'death' : 'disablement'}: the 5-year minimum does not apply.`
      : eligible
        ? `${svc} of service: ${countedYears} year${countedYears === 1 ? '' : 's'} counted${capped ? ', capped' : ''}.`
        : `${svc} of service: eligible from ${eligibleOn}. Until then this is a provision, not payable.`;

  return { service, countedYears, divisor, amountPaise, capped, eligible, eligibleOn, payablePaise, note };
}

/** One employee's gratuity as the API returns it. */
export type GratuityView = {
  employeeId: string;
  employeeName: string;
  applicable: boolean;
  /** Why it doesn't apply (intern, UK, no joining date). */
  notApplicableReason: string | null;
  joiningDate: string | null;
  asOf: string;
  /** True when asOf is the last working day of an exit. */
  atExit: boolean;
  reason: GratuityReason;
  basicDaMonthlyPaise: number;
  settings: GratuitySettings;
  result: GratuityResult | null;
};

export type GratuityReportRow = {
  employeeId: string;
  empCode: string;
  name: string;
  department: string | null;
  joiningDate: string;
  basicDaMonthlyPaise: number;
  service: { years: number; months: number; days: number };
  countedYears: number;
  amountPaise: number;
  capped: boolean;
  eligible: boolean;
  eligibleOn: string | null;
};

export type GratuityReport = {
  asOf: string;
  settings: GratuitySettings;
  rows: GratuityReportRow[];
  totals: { employees: number; eligible: number; liabilityPaise: number; eligibleLiabilityPaise: number };
  /** Employees left out, with the reason (no joining date, no salary). */
  skipped: { employeeId: string; name: string; reason: string }[];
};
