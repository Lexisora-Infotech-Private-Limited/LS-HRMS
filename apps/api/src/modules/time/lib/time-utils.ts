import { activeTimezone, zoneOffsetMinutes, zonedInstant } from '@lexisora/shared';

/**
 * Date helpers for the time domain. Business dates are calendar days in the tenant's time
 * zone stored in `@db.Date` columns as UTC midnight of that date. India (IST, fixed +05:30,
 * no DST) uses the original fixed-offset maths; UK tenants use Europe/London with DST.
 * The `ist*` names are kept so callers did not change.
 */
export const IST_OFFSET_MIN = 330;
const ACTIVE_IS_IST = () => activeTimezone() === 'Asia/Kolkata';
const DAY_MS = 86_400_000;
export const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-09-29" → Date(UTC midnight) for @db.Date columns. */
export function dateOf(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

/** "2026-09-29" is a real calendar date (not "2026-13-45" / "2026-02-30"). */
export function isDateKey(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = dateOf(v);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** "2026-09" is a real month (01–12). */
export function isMonthKey(v: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}

/** @db.Date value → "2026-09-29". */
export function keyOf(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Instant → IST business-day key. */
export function istKeyOf(instant: Date): string {
  const off = ACTIVE_IS_IST() ? IST_OFFSET_MIN : zoneOffsetMinutes(instant);
  return keyOf(new Date(instant.getTime() + off * 60_000));
}

/** Minutes since IST midnight for an instant. */
export function istMinuteOf(instant: Date): number {
  const off = ACTIVE_IS_IST() ? IST_OFFSET_MIN : zoneOffsetMinutes(instant);
  const ms = (((instant.getTime() + off * 60_000) % DAY_MS) + DAY_MS) % DAY_MS;
  return Math.floor(ms / 60_000);
}

/** IST date key + minute-of-day → instant. */
export function istInstant(key: string, minute: number): Date {
  if (!ACTIVE_IS_IST()) return zonedInstant(key, minute);
  return new Date(dateOf(key).getTime() + (minute - IST_OFFSET_MIN) * 60_000);
}

/** "09:30" → 570 */
export function parseHm(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** 570 → "09:30" */
export function fmtMinute(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Instant → "09:41" IST. */
export function istHm(instant: Date | null | undefined): string | null {
  if (!instant) return null;
  return fmtMinute(istMinuteOf(instant));
}

export function addDays(key: string, n: number): string {
  return keyOf(new Date(dateOf(key).getTime() + n * DAY_MS));
}

/** 0 = Sunday … 6 = Saturday for a date key. */
export function dowOf(key: string): number {
  return dateOf(key).getUTCDay();
}

/** Monday of the week containing the date. */
export function mondayOf(key: string): string {
  const dow = dowOf(key);
  return addDays(key, dow === 0 ? -6 : 1 - dow);
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let k = from; k <= to; k = addDays(k, 1)) out.push(k);
  return out;
}

export function monthOf(key: string): string {
  return key.slice(0, 7);
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export function prevMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** "Mon 28 Sep" */
export function dayLabel(key: string): string {
  const d = dateOf(key);
  return `${DOW_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MON_SHORT[d.getUTCMonth()]}`;
}

/** "28 Sep" */
export function dm(key: string): string {
  const d = dateOf(key);
  return `${d.getUTCDate()} ${MON_SHORT[d.getUTCMonth()]}`;
}

/** Week label: "21 – 27 Sep 2026" / short "21–27 Sep" (handles month change: "28 Sep – 4 Oct"). */
export function weekLabel(from: string, to: string, short = false): string {
  const a = dateOf(from);
  const b = dateOf(to);
  const sameMonth = a.getUTCMonth() === b.getUTCMonth();
  const left = sameMonth ? `${a.getUTCDate()}` : `${a.getUTCDate()} ${MON_SHORT[a.getUTCMonth()]}`;
  const right = `${b.getUTCDate()} ${MON_SHORT[b.getUTCMonth()]}`;
  return short ? `${left}–${right}` : `${left} – ${right} ${b.getUTCFullYear()}`;
}

/** 2480 min → "41h 20m" */
export function hm(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** 55 → "55m", 130 → "2h 10m", 0 → "0m" */
export function shortDur(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}

/** Weekly-off label: [0,6] → "Sat, Sun" (Mon-first ordering). */
export function weeklyOffLabel(days: number[]): string {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const s = order.filter((d) => days.includes(d)).map((d) => DOW_SHORT[d]);
  return s.length ? s.join(', ') : 'None';
}

/** Days past the start date after which a still-pending request is also flagged to HR. */
export const OVERDUE_HR_AFTER_DAYS = 3;

/**
 * Daily reminder for a request still PENDING (leave / attendance correction): due once its start
 * date has passed (start < today); HR is told too from `hrAfterDays` days past the start.
 */
export function overdueReminder(start: string, today: string, hrAfterDays = OVERDUE_HR_AFTER_DAYS): { due: boolean; daysPast: number; notifyHr: boolean } {
  const daysPast = Math.round((dateOf(today).getTime() - dateOf(start).getTime()) / DAY_MS);
  return { due: daysPast >= 1, daysPast: Math.max(0, daysPast), notifyHr: daysPast >= hrAfterDays };
}

export function minutesBetween(a: Date, b: Date): number {
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));
}
