/**
 * Pure leave rules (no I/O): day expansion with half days, holiday/weekly-off exclusion and
 * the sandwich rule; balance split into paid/LOP; joining pro-ration and accrual schedules;
 * year-end carry forward. Covered by leave-calc.spec.ts.
 */
import { addDays, eachDay, MONTHS_SHORT, monthBounds, yearOf, type DateKey } from '../common/dates';

export type DayKind = 'WORKING' | 'WEEKLY_OFF' | 'HOLIDAY';
export type Session = 'FULL' | 'FIRST_HALF' | 'SECOND_HALF';
export type HalfDay = 'NONE' | 'FIRST_HALF' | 'SECOND_HALF';

export type CalendarDay = { date: DateKey; kind: DayKind; holidayName?: string };
/** Returns the calendar kind of any date for the employee. */
export type CalendarFn = (date: DateKey) => CalendarDay;

export type ExpandedDay = {
  date: DateKey;
  kind: DayKind;
  session: Session;
  units: number;
  isSandwich: boolean;
  isPaid: boolean;
  holidayName?: string;
};

export type ExpandInput = {
  from: DateKey;
  to: DateKey;
  /** Single-day requests. */
  halfDay?: HalfDay;
  /** Multi-day: start from second half. */
  fromSession?: 'FULL' | 'SECOND_HALF';
  /** Multi-day: end at first half. */
  toSession?: 'FULL' | 'FIRST_HALF';
  calendar: CalendarFn;
  sandwichWeeklyOffs: boolean;
  sandwichHolidays: boolean;
  /** Leave already covering a date from other active (approved/pending) requests of sandwich-enabled types. */
  existingCoverage?: (date: DateKey) => Session | null;
};

export type ExpandResult = {
  days: ExpandedDay[];
  totalDays: number;
  sandwichDays: number;
  /** Holidays / weekly offs inside the range that were excluded (for the preview line). */
  excluded: { date: DateKey; kind: DayKind; holidayName?: string }[];
  error?: string;
};

const coversSecondHalf = (s: Session | null | undefined) => s === 'FULL' || s === 'SECOND_HALF';
const coversFirstHalf = (s: Session | null | undefined) => s === 'FULL' || s === 'FIRST_HALF';

export function sessionFor(input: Pick<ExpandInput, 'from' | 'to' | 'halfDay' | 'fromSession' | 'toSession'>, date: DateKey): Session {
  if (input.from === input.to) return input.halfDay && input.halfDay !== 'NONE' ? input.halfDay : 'FULL';
  if (date === input.from && input.fromSession === 'SECOND_HALF') return 'SECOND_HALF';
  if (date === input.to && input.toSession === 'FIRST_HALF') return 'FIRST_HALF';
  return 'FULL';
}

/**
 * Expand a request into per-day units.
 * - WORKING day: 1 (FULL) or 0.5 (half).
 * - WEEKLY_OFF / HOLIDAY: 0 unless sandwiched: a maximal block of non-working days whose
 *   previous working day is covered through its second half and next working day from its
 *   first half (by this request or an existing one). Sandwiched days count 1 each when the
 *   type sandwiches that kind, and are charged to THIS request only.
 * - Leading/trailing non-working days are never counted unless the other side is covered
 *   by an existing request.
 */
export function expandLeaveDays(input: ExpandInput): ExpandResult {
  const { from, to, calendar } = input;
  if (from > to) return { days: [], totalDays: 0, sandwichDays: 0, excluded: [], error: 'From date must be on or before To date' };
  const range = eachDay(from, to);
  if (range.length > 366) return { days: [], totalDays: 0, sandwichDays: 0, excluded: [], error: 'A request can cover at most 366 days' };

  const days = new Map<DateKey, ExpandedDay>();
  for (const date of range) {
    const c = calendar(date);
    const session = sessionFor(input, date);
    days.set(date, {
      date,
      kind: c.kind,
      session,
      units: c.kind === 'WORKING' ? (session === 'FULL' ? 1 : 0.5) : 0,
      isSandwich: false,
      isPaid: true,
      holidayName: c.holidayName,
    });
  }

  if (from === to && input.halfDay && input.halfDay !== 'NONE' && calendar(from).kind !== 'WORKING') {
    return { days: [], totalDays: 0, sandwichDays: 0, excluded: [], error: 'A half day must be on a working day' };
  }

  const coverage = (date: DateKey): Session | null => {
    const own = days.get(date);
    if (own && own.kind === 'WORKING') return own.session;
    return input.existingCoverage?.(date) ?? null;
  };
  const sandwichable = (k: DayKind) => (k === 'WEEKLY_OFF' ? input.sandwichWeeklyOffs : k === 'HOLIDAY' ? input.sandwichHolidays : false);

  if (input.sandwichWeeklyOffs || input.sandwichHolidays) {
    // Candidate blocks: inside the range, plus the blocks touching either edge from outside.
    const seen = new Set<DateKey>();
    const candidates: DateKey[] = [...range, addDays(from, -1), addDays(to, 1)];
    for (const start of candidates) {
      if (seen.has(start) || calendar(start).kind === 'WORKING') continue;
      // Grow the maximal non-working block around `start`.
      let a = start;
      let b = start;
      for (let i = 0; i < 15 && calendar(addDays(a, -1)).kind !== 'WORKING'; i++) a = addDays(a, -1);
      for (let i = 0; i < 15 && calendar(addDays(b, 1)).kind !== 'WORKING'; i++) b = addDays(b, 1);
      const block = eachDay(a, b);
      block.forEach((d) => seen.add(d));
      const before = addDays(a, -1);
      const after = addDays(b, 1);
      const touchesRequest = (before >= from && before <= to) || (after >= from && after <= to) || block.some((d) => d >= from && d <= to);
      if (!touchesRequest) continue;
      // At least one side must belong to this request (otherwise the block is someone else's).
      const beforeOwn = before >= from && before <= to;
      const afterOwn = after >= from && after <= to;
      if (!beforeOwn && !afterOwn) continue;
      if (!coversSecondHalf(coverage(before)) || !coversFirstHalf(coverage(after))) continue;
      for (const d of block) {
        const c = calendar(d);
        if (!sandwichable(c.kind)) continue;
        if (input.existingCoverage?.(d)) continue; // already charged to an earlier request
        days.set(d, { date: d, kind: c.kind, session: 'FULL', units: 1, isSandwich: true, isPaid: true, holidayName: c.holidayName });
      }
    }
  }

  const list = [...days.values()].sort((x, y) => (x.date < y.date ? -1 : 1));
  const totalDays = list.reduce((s, d) => s + d.units, 0);
  const sandwichDays = list.filter((d) => d.isSandwich).reduce((s, d) => s + d.units, 0);
  const excluded = list.filter((d) => d.kind !== 'WORKING' && !d.isSandwich).map((d) => ({ date: d.date, kind: d.kind, holidayName: d.holidayName }));
  if (totalDays === 0) return { days: list, totalDays: 0, sandwichDays: 0, excluded, error: 'No working days in range' };
  return { days: list, totalDays, sandwichDays, excluded };
}

/**
 * What a date is already booked for once another row lands on it: the same half stays that half,
 * a first half plus a second half (two requests, or one day split into a paid and an unpaid half)
 * is the whole day — so a third half day on that date conflicts.
 */
export function mergeSessions(a: Session | undefined | null, b: Session): Session {
  return !a || a === b ? b : 'FULL';
}

/** Two sessions on the same date conflict unless they are complementary halves. */
export function sessionsConflict(a: Session, b: Session): boolean {
  if (a === 'FULL' || b === 'FULL') return true;
  return a === b;
}

export type ExcessAction = 'REJECT' | 'CONVERT_TO_LOP';

/**
 * Split requested units into paid and LOP against the available balance.
 * Returns blocked=true when the request cannot be accepted.
 */
export function splitPaid(
  units: number,
  available: number,
  opts: { isPaidType: boolean; allowNegative?: boolean; negativeLimit?: number; excessAction?: ExcessAction; checkBalance?: boolean },
): { paid: number; lop: number; blocked: boolean } {
  if (!opts.isPaidType) return { paid: 0, lop: units, blocked: false };
  if (opts.checkBalance === false) return { paid: units, lop: 0, blocked: false };
  if (units <= available + 1e-9) return { paid: units, lop: 0, blocked: false };
  if (opts.allowNegative && available - units >= -(opts.negativeLimit ?? 0) - 1e-9) return { paid: units, lop: 0, blocked: false };
  if (opts.excessAction === 'CONVERT_TO_LOP') {
    const paid = Math.max(0, roundHalfDown(available));
    return { paid, lop: units - paid, blocked: false };
  }
  return { paid: 0, lop: 0, blocked: true };
}

/**
 * Mark the last `lop` units of the breakdown unpaid (latest dates first). When only half of a full
 * day is unpaid (e.g. 2.5 days available for a 4-day request → 1.5 LOP), that day is split into a
 * paid first half and an unpaid second half, so the paid rows add up to exactly the paid units (the
 * balance never goes below zero) and payroll sees the same LOP as the request.
 */
export function markLop(days: ExpandedDay[], lop: number): ExpandedDay[] {
  let left = lop;
  const out = days.map((d) => ({ ...d }));
  for (let i = out.length - 1; i >= 0 && left > 1e-9; i--) {
    const d = out[i]!;
    if (d.units <= 0) continue;
    if (d.units <= left + 1e-9) {
      d.isPaid = false;
      left = round2(left - d.units);
    } else if (d.session === 'FULL' && d.units === 1 && left >= 0.5 - 1e-9) {
      out.splice(i, 1, { ...d, session: 'FIRST_HALF', units: 0.5, isPaid: true }, { ...d, session: 'SECOND_HALF', units: 0.5, isPaid: false });
      left = round2(left - 0.5);
    } else {
      // Less than half a day left over (never with half-day balances): keep the row paid.
      left = 0;
    }
  }
  return out;
}

/** Round to the nearest 0.5 (half-up). */
export function roundHalf(x: number): number {
  return Math.round(x * 2 + 1e-9) / 2;
}

function roundHalfDown(x: number): number {
  return Math.floor(x * 2 + 1e-9) / 2;
}

/**
 * YEARLY credit pro-ration on joining: round_half(quota × remaining months / 12), where
 * the join month counts only if the join date is on or before the 15th.
 */
export function prorateYearly(quota: number, joinDate: DateKey | null, year: number): number {
  if (!joinDate) return quota;
  const jy = Number(joinDate.slice(0, 4));
  if (jy < year) return quota;
  if (jy > year) return 0;
  const m = Number(joinDate.slice(5, 7));
  const day = Number(joinDate.slice(8, 10));
  const remaining = 12 - m + (day <= 15 ? 1 : 0);
  return roundHalf((quota * remaining) / 12);
}

/**
 * MONTHLY accrual: the months (1–12) of `year` in which a credit is due for an employee.
 * First credit is the join month if joined on/before the 15th, else the next month.
 */
export function monthlyCreditMonths(joinDate: DateKey | null, year: number): number[] {
  let first = 1;
  if (joinDate) {
    const jy = Number(joinDate.slice(0, 4));
    if (jy > year) return [];
    if (jy === year) {
      const m = Number(joinDate.slice(5, 7));
      first = Number(joinDate.slice(8, 10)) <= 15 ? m : m + 1;
    }
  }
  const out: number[] = [];
  for (let m = first; m <= 12; m++) out.push(m);
  return out;
}

/** Credit-rule amount per period for an annual quota (YEARLY = quota, QUARTERLY = ¼, MONTHLY = 1/12); null for other frequencies. */
export function creditPerPeriod(frequency: string, annualQuota: number): number | null {
  if (frequency === 'YEARLY') return annualQuota;
  if (frequency === 'QUARTERLY') return round2(annualQuota / 4);
  if (frequency === 'MONTHLY') return round2(annualQuota / 12);
  return null;
}

/** Full-year scheduled accrual (used for the card "total"). */
export function scheduledAnnual(frequency: string, daysPerPeriod: number, quota: number, joinDate: DateKey | null, year: number): number {
  if (frequency === 'MONTHLY') return monthlyCreditMonths(joinDate, year).length * daysPerPeriod;
  if (frequency === 'QUARTERLY') {
    const months = monthlyCreditMonths(joinDate, year);
    return [1, 4, 7, 10].filter((q) => months.includes(q) || months.some((m) => m > q && m < q + 3)).length * daysPerPeriod;
  }
  if (frequency === 'YEARLY') return prorateYearly(quota, joinDate, year);
  return 0;
}

export type BalanceParts = {
  opening: number;
  accrued: number;
  credited: number;
  availed: number;
  pending: number;
  lapsed: number;
  encashed: number;
};

/** available = opening + accrued + credited − availed − lapsed − encashed − pending. */
export function availableOf(b: BalanceParts): number {
  return round2(b.opening + b.accrued + b.credited - b.availed - b.lapsed - b.encashed - b.pending);
}

/** Year-end: how much of the closing balance carries forward, and how much lapses. */
export function yearEndSplit(closing: number, carryForwardMax: number | null, encashable = false, encashExcess = false, maxEncash: number | null = null) {
  const positive = Math.max(0, closing);
  const carry = carryForwardMax === null ? 0 : Math.min(positive, carryForwardMax);
  const excess = positive - carry;
  const encash = encashable && encashExcess ? Math.min(excess, maxEncash ?? excess) : 0;
  const lapse = excess - encash;
  // A negative closing carries forward as a negative opening.
  return { carry: closing < 0 ? closing : carry, encash, lapse };
}

/** Comp-off FIFO consumption by expiry; a grant can only be used on/before its expiry. */
export function consumeCompOff(
  grants: { id: string; remaining: number; expiresOn: DateKey }[],
  units: number,
  leaveDate: DateKey,
): { consumed: { grantId: string; units: number }[]; shortfall: number } {
  let left = units;
  const consumed: { grantId: string; units: number }[] = [];
  for (const g of [...grants].sort((a, b) => (a.expiresOn < b.expiresOn ? -1 : 1))) {
    if (left <= 0) break;
    if (g.expiresOn < leaveDate || g.remaining <= 0) continue;
    const take = Math.min(g.remaining, left);
    consumed.push({ grantId: g.id, units: take });
    left -= take;
  }
  return { consumed, shortfall: round2(left) };
}

export type CompOffRule = { fullDayMinutes: number; halfDayMinutes: number };

/** Comp-off a day of work on a weekly off / holiday earns: 1 from the full-day threshold, ½ from the half-day threshold. */
export function compOffUnitsFor(minutes: number, rule: CompOffRule): number {
  if (minutes >= rule.fullDayMinutes) return 1;
  if (minutes >= rule.halfDayMinutes) return 0.5;
  return 0;
}

/** Weekly offs / holidays in an approved timesheet that earn comp-off (`minutesByDate` = the day's total across rows). */
export function compOffEarned(minutesByDate: Map<DateKey, number>, calendar: CalendarFn, rule: CompOffRule): { date: DateKey; minutes: number; units: number; kind: DayKind; holidayName?: string }[] {
  const out: { date: DateKey; minutes: number; units: number; kind: DayKind; holidayName?: string }[] = [];
  for (const [date, minutes] of [...minutesByDate].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const day = calendar(date);
    if (day.kind === 'WORKING') continue;
    const units = compOffUnitsFor(minutes, rule);
    if (units > 0) out.push({ date, minutes, units, kind: day.kind, ...(day.holidayName ? { holidayName: day.holidayName } : {}) });
  }
  return out;
}

export type AutoCompOffPlan = { action: 'CREATE' } | { action: 'APPROVE_PENDING'; grantId: string } | { action: 'TOP_UP'; grantId: string; delta: number } | { action: 'SKIP'; reason: string };

/**
 * What an approved timesheet does to the worked date's comp-off. Idempotent: re-approving the
 * same week only tops up, a pending request for the date is approved with the earned units,
 * and a timesheet grant HR cancelled stays cancelled.
 */
export function planAutoCompOff(grants: { id: string; status: string; units: number; source: string }[], units: number, expiresOn: DateKey, today: DateKey): AutoCompOffPlan {
  if (units <= 0) return { action: 'SKIP', reason: 'not enough hours' };
  if (expiresOn < today) return { action: 'SKIP', reason: 'would already be expired' };
  const live = grants.find((g) => g.status !== 'REJECTED' && g.status !== 'CANCELLED');
  if (!live) return grants.some((g) => g.status === 'CANCELLED' && g.source === 'TIMESHEET') ? { action: 'SKIP', reason: 'cancelled by HR' } : { action: 'CREATE' };
  if (live.status === 'PENDING') return { action: 'APPROVE_PENDING', grantId: live.id };
  if (live.status === 'EXPIRED') return { action: 'SKIP', reason: 'expired' };
  if (live.units >= units) return { action: 'SKIP', reason: 'already credited' };
  return { action: 'TOP_UP', grantId: live.id, delta: round2(units - live.units) };
}

// ── Credit-rule periods (a leave cycle is the calendar year) ──────────────

/** Period key → the year it belongs to, its first month, a label and its first/last day. */
export function periodInfo(freq: string, periodKey: string) {
  const year = Number(periodKey.slice(0, 4));
  if (freq === 'YEARLY') return { year, month: 1, label: String(year), start: `${year}-01-01`, end: `${year}-12-31` };
  const month = Number(periodKey.slice(5, 7));
  const b = monthBounds(periodKey.slice(0, 7));
  return { year, month, label: `${MONTHS_SHORT[month - 1]} ${year}`, start: b.start, end: freq === 'QUARTERLY' ? monthBounds(`${year}-${String(Math.min(12, month + 2)).padStart(2, '0')}`).end : b.end };
}

export function currentPeriodKey(freq: string, today: DateKey): string {
  if (freq === 'YEARLY') return today.slice(0, 4);
  if (freq === 'QUARTERLY') {
    const m = Number(today.slice(5, 7));
    const q = Math.floor((m - 1) / 3) * 3 + 1;
    return `${today.slice(0, 4)}-${String(q).padStart(2, '0')}`;
  }
  return today.slice(0, 7);
}

/** Days a rule credits an employee for a period (pure). */
export function creditDaysFor(rule: { frequency: string; daysPerPeriod: number; prorateOnJoin: boolean }, periodKey: string, joinDate: DateKey | null): number {
  const { year, month } = periodInfo(rule.frequency, periodKey);
  if (rule.frequency === 'YEARLY') return rule.prorateOnJoin ? prorateYearly(rule.daysPerPeriod, joinDate, year) : joinDate && yearOf(joinDate) > year ? 0 : rule.daysPerPeriod;
  const months = monthlyCreditMonths(rule.prorateOnJoin ? joinDate : joinDate && yearOf(joinDate) === year ? `${year}-${joinDate.slice(5, 7)}-01` : joinDate, year);
  if (rule.frequency === 'MONTHLY') return months.includes(month) ? rule.daysPerPeriod : 0;
  // QUARTERLY: credited if any month of the quarter is a credit month.
  return [month, month + 1, month + 2].some((m) => months.includes(m)) ? rule.daysPerPeriod : 0;
}

/** Frequencies a credit rule can be scheduled with (ON_APPROVAL / NONE never run on a schedule). */
export const SCHEDULED_FREQUENCIES = ['YEARLY', 'MONTHLY', 'QUARTERLY'] as const;

/**
 * Every period key of a leave cycle (calendar `year`) for a rule frequency, oldest first, limited to
 * the rule's effective range (a period counts when it overlaps [effectiveFrom, effectiveTo]).
 */
export function cyclePeriodKeys(freq: string, year: number, effective: { from?: DateKey | null; to?: DateKey | null } = {}): string[] {
  if (!(SCHEDULED_FREQUENCIES as readonly string[]).includes(freq)) return [];
  const keys = freq === 'YEARLY' ? [String(year)] : Array.from({ length: freq === 'QUARTERLY' ? 4 : 12 }, (_, i) => `${year}-${String(i * (freq === 'QUARTERLY' ? 3 : 1) + 1).padStart(2, '0')}`);
  return keys.filter((k) => {
    const p = periodInfo(freq, k);
    return (!effective.from || p.end >= effective.from) && (!effective.to || p.start <= effective.to);
  });
}

/**
 * Catch-up: the periods of the current cycle that are due by `today` (up to and including the current
 * one). The scheduler credits each of these that has no completed batch yet, so a missed 1st (server
 * down, failed run) is made good later instead of never.
 */
export function catchUpPeriodKeys(freq: string, today: DateKey, effective: { from?: DateKey | null; to?: DateKey | null } = {}): string[] {
  const cur = currentPeriodKey(freq, today);
  return cyclePeriodKeys(freq, yearOf(today), effective).filter((k) => k <= cur);
}

/**
 * Accrual still to come in the cycle after the current period ("N more accruing by Dec"): the credit
 * periods after `today`'s that this employee gets. 0 in the last period of the year (December).
 */
export function remainingAccrual(rule: { frequency: string; daysPerPeriod: number; prorateOnJoin: boolean }, today: DateKey, joinDate: DateKey | null): number {
  if (rule.frequency !== 'MONTHLY' && rule.frequency !== 'QUARTERLY') return 0;
  const cur = currentPeriodKey(rule.frequency, today);
  return round2(cyclePeriodKeys(rule.frequency, yearOf(today)).filter((k) => k > cur).reduce((s, k) => s + creditDaysFor(rule, k, joinDate), 0));
}

/**
 * What can be booked in the next leave cycle before it opens (e.g. January leave applied in
 * December). The next year's ledger has no credits and no carry forward yet, so its own balance
 * alone says 0. Available = that ledger balance (it already holds any pending / approved bookings
 * in that year) + the rule credits of the next cycle not posted yet (`unpostedCredits`, due by the
 * leave dates) + the carry forward the year-end will bring from this year's closing balance
 * (`closing` = this year's available after this request), unless the year-end already ran.
 */
export function nextCycleAvailable(p: { ledgerAvailable: number; unpostedCredits: number; yearEndDone: boolean; closing: number; carryForwardMax: number | null }): number {
  const carry = p.yearEndDone ? 0 : yearEndSplit(p.closing, p.carryForwardMax).carry;
  return round2(p.ledgerAvailable + p.unpostedCredits + carry);
}

/** Split a request's per-day units by leave year (the cycle each day is charged to), oldest first. */
export function unitsByYear(days: { date: DateKey; units: number }[]): [number, number][] {
  const m = new Map<number, number>();
  for (const d of days) if (d.units > 0) m.set(yearOf(d.date), round2((m.get(yearOf(d.date)) ?? 0) + d.units));
  return [...m].sort(([a], [b]) => a - b);
}

export function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/** "1 EL", "2 CL", "0.5 CL · 1 LWP" for the payroll table. */
export function leaveSummaryLabel(summary: { code: string; days: number }[]): string {
  const parts = summary.filter((s) => s.days > 0).map((s) => `${fmtDays(s.days)} ${s.code}`);
  return parts.length ? parts.join(' · ') : '0';
}

export function fmtDays(n: number): string {
  return Number.isInteger(n) ? String(n) : String(round2(n));
}
