import { z } from 'zod';

/**
 * Workforce management: overtime (found from finished attendance days, approved by the
 * manager, optionally paid through payroll), one-day shift swaps between colleagues, and
 * working-time monitoring (weekly hours average, daily / weekly rest, written opt-outs).
 *
 * Every number here is a company setting with a sensible default. Working-time defaults follow
 * the UK Working Time Regulations 1998 for UK companies; check the current law (and any
 * collective agreement) before relying on them. Nothing here makes a disciplinary decision.
 */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');

// ── Overtime policy ─────────────────────────────────────────────────────────

export const overtimePolicySchema = z.object({
  enabled: z.boolean(),
  /** Less than this beyond the shift is not overtime. */
  minMinutes: z.coerce.number().int().min(5).max(240),
  /** Round found overtime down to a multiple of this (1 = exact). */
  roundDownTo: z.coerce.number().int().refine((n) => [1, 5, 10, 15, 30].includes(n), 'Use 1, 5, 10, 15 or 30'),
  /** NONE = track and approve only; MULTIPLIER = hourly rate × multiplier; FLAT = fixed amount per hour. */
  payMode: z.enum(['NONE', 'MULTIPLIER', 'FLAT']),
  multiplier: z.coerce.number().min(1).max(4),
  /** Multiplier for work on a weekly off or a holiday. */
  offDayMultiplier: z.coerce.number().min(1).max(4),
  flatHourlyPaise: z.coerce.number().int().min(0),
  /** Hourly rate = monthly gross ÷ this. */
  standardMonthlyHours: z.coerce.number().int().min(80).max(300),
});
export type OvertimePolicy = z.infer<typeof overtimePolicySchema>;
/** Off by default: turning it on is the company's choice (and India keeps working exactly as before). */
export const DEFAULT_OVERTIME_POLICY: OvertimePolicy = { enabled: false, minMinutes: 30, roundDownTo: 15, payMode: 'NONE', multiplier: 1.5, offDayMultiplier: 2, flatHourlyPaise: 0, standardMonthlyHours: 208 };

export type OvertimeKind = 'WORKDAY' | 'WEEKLY_OFF' | 'HOLIDAY';
export const OVERTIME_KIND_LABELS: Record<OvertimeKind, string> = { WORKDAY: 'After shift', WEEKLY_OFF: 'Weekly off', HOLIDAY: 'Holiday' };

/** Pure: overtime on a finished day, or null. expectedMinutes = shift length minus break. */
export function overtimeFor(day: { status: string; workedMinutes: number; expectedMinutes: number }, p: Pick<OvertimePolicy, 'minMinutes' | 'roundDownTo'>): { kind: OvertimeKind; minutes: number } | null {
  let kind: OvertimeKind;
  let raw: number;
  if (day.status === 'WEEKLY_OFF_WORKED') [kind, raw] = ['WEEKLY_OFF', day.workedMinutes];
  else if (day.status === 'HOLIDAY_WORKED') [kind, raw] = ['HOLIDAY', day.workedMinutes];
  else if (day.status === 'PRESENT' || day.status === 'HALF_DAY') [kind, raw] = ['WORKDAY', day.workedMinutes - day.expectedMinutes];
  else return null;
  const capped = Math.min(raw, 16 * 60);
  if (capped < p.minMinutes) return null;
  const minutes = Math.floor(capped / p.roundDownTo) * p.roundDownTo;
  return minutes > 0 ? { kind, minutes } : null;
}

/** Pure: what approved overtime pays (minor units), or 0 when the policy doesn't pay it. */
export function overtimePayPaise(o: { minutes: number; kind: OvertimeKind; grossMonthlyPaise: number | null }, p: Pick<OvertimePolicy, 'payMode' | 'multiplier' | 'offDayMultiplier' | 'flatHourlyPaise' | 'standardMonthlyHours'>): number {
  const hours = o.minutes / 60;
  if (p.payMode === 'FLAT') return Math.round(p.flatHourlyPaise * hours);
  if (p.payMode === 'MULTIPLIER' && o.grossMonthlyPaise) {
    const mult = o.kind === 'WORKDAY' ? p.multiplier : p.offDayMultiplier;
    return Math.round((o.grossMonthlyPaise / p.standardMonthlyHours) * hours * mult);
  }
  return 0;
}

export const decideOvertimeSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  /** Approve fewer minutes than found (e.g. part was personal time). */
  approvedMinutes: z.coerce.number().int().min(1).max(16 * 60).optional().nullable(),
  comment: z.string().trim().max(500).optional().nullable(),
});
export type DecideOvertimeInput = z.infer<typeof decideOvertimeSchema>;
export const overtimeNoteSchema = z.object({ note: z.string().trim().min(3, 'Say what the extra time was for').max(500) });

export type OvertimeRow = {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string;
  kind: OvertimeKind;
  kindLabel: string;
  workedMinutes: number;
  expectedMinutes: number;
  overtimeMinutes: number;
  approvedMinutes: number | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  employeeNote: string | null;
  approverName: string | null;
  decidedByName: string | null;
  decisionComment: string | null;
  canDecide: boolean;
};

export type OvertimeListDto = { rows: OvertimeRow[]; pendingMinutes: number; approvedMinutes: number; policy: OvertimePolicy };

// ── Shift swaps ─────────────────────────────────────────────────────────────

export const createShiftSwapSchema = z.object({
  peerEmployeeId: z.string().min(1, 'Choose a colleague'),
  date: dateStr,
  reason: z.string().trim().max(300).optional().nullable(),
});
export type CreateShiftSwapInput = z.infer<typeof createShiftSwapSchema>;
export const respondShiftSwapSchema = z.object({ accept: z.boolean() });
export const decideShiftSwapSchema = z.object({ decision: z.enum(['APPROVE', 'DECLINE']), comment: z.string().trim().max(300).optional().nullable() });
export type DecideShiftSwapInput = z.infer<typeof decideShiftSwapSchema>;

export type ShiftSwapStatus = 'PENDING_PEER' | 'PENDING_MANAGER' | 'APPROVED' | 'DECLINED' | 'CANCELLED';
export const SHIFT_SWAP_STATUS_LABELS: Record<ShiftSwapStatus, string> = {
  PENDING_PEER: 'Waiting for colleague',
  PENDING_MANAGER: 'Waiting for manager',
  APPROVED: 'Approved',
  DECLINED: 'Declined',
  CANCELLED: 'Cancelled',
};

export type ShiftSwapRow = {
  id: string;
  date: string;
  requesterId: string;
  requesterName: string;
  requesterShift: string;
  peerId: string;
  peerName: string;
  peerShift: string;
  reason: string | null;
  status: ShiftSwapStatus;
  statusLabel: string;
  approverName: string | null;
  decisionComment: string | null;
  /** What the viewer can do now. */
  can: { respond: boolean; decide: boolean; cancel: boolean };
};

// ── Working time ────────────────────────────────────────────────────────────

export const workingTimeSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Average weekly limit (hours) over the reference period, unless the worker opted out. */
  weeklyLimitHours: z.coerce.number().min(20).max(80),
  referenceWeeks: z.coerce.number().int().min(1).max(52),
  /** Minimum rest between two working days (hours). */
  dailyRestHours: z.coerce.number().min(0).max(24),
  /** Most consecutive days worked before an uninterrupted day of rest is due. */
  maxConsecutiveDays: z.coerce.number().int().min(1).max(14),
});
export type WorkingTimeSettings = z.infer<typeof workingTimeSettingsSchema>;

/** UK defaults (48 h average over 17 weeks, 11 h daily rest, a day off in every 7); off elsewhere until a company turns it on. */
export function defaultWorkingTime(region: 'IN' | 'GB'): WorkingTimeSettings {
  return { enabled: region === 'GB', weeklyLimitHours: 48, referenceWeeks: 17, dailyRestHours: 11, maxConsecutiveDays: 6 };
}

export const createOptOutSchema = z.object({
  employeeId: z.string().min(1, 'Choose the employee'),
  signedOn: dateStr,
  fileId: z.string().optional().nullable(),
  note: z.string().trim().max(300).optional().nullable(),
});
export type CreateOptOutInput = z.infer<typeof createOptOutSchema>;
export const withdrawOptOutSchema = z.object({ withdrawnOn: dateStr });

export type WorkingTimeRow = {
  employeeId: string;
  employeeName: string;
  averageWeeklyHours: number;
  optedOut: boolean;
  /** Times the rest between two working days was shorter than the setting (last 30 days). */
  shortRests: number;
  /** Longest run of consecutive days worked (last 30 days). */
  longestRun: number;
  severity: 'ok' | 'due' | 'overdue';
  notes: string[];
};

export type WorkingTimeDto = {
  settings: WorkingTimeSettings;
  rows: WorkingTimeRow[];
  optOuts: { id: string; employeeId: string; employeeName: string; signedOn: string; withdrawnOn: string | null; note: string | null; fileId: string | null }[];
  periodFrom: string;
  periodTo: string;
};

/** Pure: average weekly hours over the `weeks` ending on `to` (days without attendance count as 0 h). */
export function averageWeeklyHours(days: { date: string; minutes: number }[], to: string, weeks: number): number {
  const fromMs = Date.parse(`${to}T00:00:00Z`) - (weeks * 7 - 1) * 86_400_000;
  const toMs = Date.parse(`${to}T00:00:00Z`);
  const total = days.filter((d) => {
    const t = Date.parse(`${d.date}T00:00:00Z`);
    return t >= fromMs && t <= toMs;
  }).reduce((s, d) => s + d.minutes, 0);
  return Math.round((total / 60 / weeks) * 10) / 10;
}

/** Pure: how many times rest between consecutive working days was shorter than `hours`. Spans sorted by start. */
export function shortRestCount(spans: { inAt: Date | string; outAt: Date | string }[], hours: number): number {
  let n = 0;
  for (let i = 1; i < spans.length; i++) {
    const gap = (new Date(spans[i]!.inAt).getTime() - new Date(spans[i - 1]!.outAt).getTime()) / 3_600_000;
    if (gap >= 0 && gap < hours) n++;
  }
  return n;
}

/** Pure: the longest run of consecutive calendar days in `dates` (YYYY-MM-DD, any order). */
export function longestConsecutiveRun(dates: string[]): number {
  const ts = [...new Set(dates)].map((d) => Date.parse(`${d}T00:00:00Z`)).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  for (let i = 0; i < ts.length; i++) {
    run = i > 0 && ts[i]! - ts[i - 1]! === 86_400_000 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

/** Pure: severity of one worker's working-time picture. */
export function workingTimeSeverity(r: { averageWeeklyHours: number; optedOut: boolean; shortRests: number; longestRun: number }, s: WorkingTimeSettings): { severity: 'ok' | 'due' | 'overdue'; notes: string[] } {
  const notes: string[] = [];
  let severity: 'ok' | 'due' | 'overdue' = 'ok';
  const bump = (to: 'due' | 'overdue') => {
    if (to === 'overdue' || severity === 'ok') severity = to;
  };
  if (!r.optedOut && r.averageWeeklyHours > s.weeklyLimitHours) {
    notes.push(`Averaging ${r.averageWeeklyHours} h a week, above the ${s.weeklyLimitHours} h limit (no opt-out on file)`);
    bump('overdue');
  } else if (!r.optedOut && r.averageWeeklyHours > s.weeklyLimitHours * 0.9) {
    notes.push(`Averaging ${r.averageWeeklyHours} h a week, close to the ${s.weeklyLimitHours} h limit`);
    bump('due');
  }
  if (r.shortRests > 0) {
    notes.push(`${r.shortRests} time${r.shortRests === 1 ? '' : 's'} less than ${s.dailyRestHours} h rest between working days`);
    bump('due');
  }
  if (r.longestRun > s.maxConsecutiveDays) {
    notes.push(`Worked ${r.longestRun} days in a row without a day off`);
    bump('due');
  }
  return { severity, notes };
}
