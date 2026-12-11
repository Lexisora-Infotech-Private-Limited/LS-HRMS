import type { ComplianceSeverity, ProbationState } from '@lexisora/shared';

/** Pure lifecycle rules (dates are "YYYY-MM-DD" keys in the tenant's own time zone). */

const dayMs = 86_400_000;
const utc = (k: string) => Date.parse(`${k}T00:00:00.000Z`);

/** Whole days from `a` to `b` (negative when `b` is earlier). */
export const daysBetween = (a: string, b: string) => Math.round((utc(b) - utc(a)) / dayMs);

/** `months` calendar months after the joining date, clamped to the month's last day (31 Jan + 1 → 28/29 Feb). */
export function addMonthsKey(dateKey: string, months: number): string {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** When a new joiner's probation ends, or null when the company has no probation or it does not apply (interns). */
export function defaultProbationEnd(joiningDate: string | null, employmentType: string, months: number): string | null {
  if (!joiningDate || months <= 0 || employmentType === 'INTERN') return null;
  return addMonthsKey(joiningDate, months);
}

/** How far a review is: due in the last 14 days, overdue once the end date passes unconfirmed. */
export const PROBATION_DUE_DAYS = 14;

export function probationState(p: { probationEndDate: string | null; confirmationDate: string | null; status: string }, today: string): { state: ProbationState; daysLeft: number | null } {
  if (p.confirmationDate) return { state: 'CONFIRMED', daysLeft: null };
  if (!p.probationEndDate || p.status === 'EXITED') return { state: 'NONE', daysLeft: null };
  const daysLeft = daysBetween(today, p.probationEndDate);
  if (daysLeft < 0) return { state: 'OVERDUE', daysLeft };
  if (daysLeft <= PROBATION_DUE_DAYS) return { state: 'DUE', daysLeft };
  return { state: 'IN_PROBATION', daysLeft };
}

/** Reminders go out 14 and 7 days before, and on the day. */
export const probationReminderDue = (daysLeft: number) => daysLeft === 14 || daysLeft === 7 || daysLeft === 0;

/** Expiry of a contract or document: overdue once the date has passed, due within the warning window. */
export function expirySeverity(expiresOn: string | null, today: string, warningDays: number): ComplianceSeverity | null {
  if (!expiresOn) return null;
  const left = daysBetween(today, expiresOn);
  if (left < 0) return 'overdue';
  if (left <= warningDays) return 'due';
  return 'ok';
}

/** Expiry reminders: at the start of the warning window, 7 days before, on the day, and the day after it lapses. */
export const expiryReminderDue = (daysLeft: number, warningDays: number) => daysLeft === warningDays || daysLeft === 7 || daysLeft === 0 || daysLeft === -1;

/** A proposed last day must not be before the day the resignation is submitted. */
export function validateProposedLastDay(submittedOn: string, proposedLastDay: string | null | undefined): string | null {
  if (!proposedLastDay) return null;
  if (proposedLastDay < submittedOn) return 'The last working day cannot be before today';
  if (daysBetween(submittedOn, proposedLastDay) > 365) return 'The last working day must be within a year';
  return null;
}

type Changed = Record<string, [unknown, unknown]>;
export type DerivedMove = { type: 'DESIGNATION_CHANGE' | 'TRANSFER' | 'MANAGER_CHANGE'; field: 'designationId' | 'departmentId' | 'managerId'; from: string | null; to: string | null };

/** Career events implied by an ordinary profile edit (designation → designation change, department → transfer, manager). */
export function movesFromChange(changed: Changed): DerivedMove[] {
  const out: DerivedMove[] = [];
  const pick = (field: DerivedMove['field'], type: DerivedMove['type']) => {
    const c = changed[field];
    if (c && c[0] !== c[1]) out.push({ type, field, from: (c[0] as string | null) ?? null, to: (c[1] as string | null) ?? null });
  };
  pick('designationId', 'DESIGNATION_CHANGE');
  pick('departmentId', 'TRANSFER');
  pick('managerId', 'MANAGER_CHANGE');
  return out;
}
