import { z } from 'zod';

/**
 * Smart approvals: out-of-office delegation, reminder / escalation timing (SLA) and the
 * unified Approvals inbox. Delegation never grants permissions: a delegate only receives the
 * kinds of requests their own role can already decide.
 */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');

/** Any of these makes someone an approver (inbox access, can receive a delegation). */
export const APPROVER_PERMS = [
  'leave.approve',
  'leave.manage',
  'attendance.regularize.approve',
  'attendance.manage',
  'timesheet.approve.l1',
  'timesheet.approve.l2',
  'expenses.approve',
  'expenses.manage',
] as const;

/** Longest single delegation; a longer absence should change the reporting line instead. */
export const MAX_DELEGATION_DAYS = 90;

// ── Delegation ──────────────────────────────────────────────────────────────

export const createDelegationSchema = z.object({
  /** HR only: delegate on someone else's behalf. Omit = yourself. */
  fromEmployeeId: z.string().min(1).optional().nullable(),
  toEmployeeId: z.string().min(1, 'Choose who approves while you are away'),
  startsOn: dateStr,
  endsOn: dateStr,
  reason: z.string().trim().max(300).optional().nullable(),
});
export type CreateDelegationInput = z.infer<typeof createDelegationSchema>;

export type DelegationStatus = 'SCHEDULED' | 'ACTIVE' | 'ENDED' | 'REVOKED';
export const DELEGATION_STATUS_LABELS: Record<DelegationStatus, string> = {
  SCHEDULED: 'Scheduled',
  ACTIVE: 'Active',
  ENDED: 'Ended',
  REVOKED: 'Cancelled',
};

export type DelegationDto = {
  id: string;
  fromEmployeeId: string;
  fromName: string;
  toEmployeeId: string;
  toName: string;
  startsOn: string;
  endsOn: string;
  reason: string | null;
  status: DelegationStatus;
  createdByName: string | null;
  createdAt: string;
  /** The caller may cancel it (their own, or HR). */
  canRevoke: boolean;
};

/** Pure: where a delegation stands on tenant-local `today`. */
export function delegationStatus(d: { startsOn: string; endsOn: string; revokedAt?: string | Date | null }, today: string): DelegationStatus {
  if (d.revokedAt) return 'REVOKED';
  if (d.endsOn < today) return 'ENDED';
  if (d.startsOn > today) return 'SCHEDULED';
  return 'ACTIVE';
}

/** Pure: an error message for a bad window, or null. Dates are YYYY-MM-DD. */
export function delegationWindowError(startsOn: string, endsOn: string, today: string): string | null {
  if (startsOn < today) return 'The start date cannot be in the past';
  if (endsOn < startsOn) return 'The end date must be on or after the start date';
  const days = Math.round((Date.UTC(+endsOn.slice(0, 4), +endsOn.slice(5, 7) - 1, +endsOn.slice(8, 10)) - Date.UTC(+startsOn.slice(0, 4), +startsOn.slice(5, 7) - 1, +startsOn.slice(8, 10))) / 86_400_000) + 1;
  if (days > MAX_DELEGATION_DAYS) return `A delegation can last at most ${MAX_DELEGATION_DAYS} days`;
  return null;
}

/** Pure: do two inclusive date windows overlap? */
export function windowsOverlap(a: { startsOn: string; endsOn: string }, b: { startsOn: string; endsOn: string }): boolean {
  return a.startsOn <= b.endsOn && b.startsOn <= a.endsOn;
}

// ── SLA (reminders, escalation, inbox ageing) ───────────────────────────────

/** Company policy for requests that have no SLA of their own (attendance corrections, expenses…). */
export const approvalSlaSettingsSchema = z.object({
  /** A request older than this is shown as late in the inbox. */
  slaHours: z.coerce.number().int().min(4).max(240),
  /** First reminder to the approver after this many hours (then daily). */
  reminderHours: z.coerce.number().int().min(4).max(168),
  /** Move to the approver's own manager after this many days (once). 0 = never escalate. */
  escalateAfterDays: z.coerce.number().int().min(0).max(30),
});
export type ApprovalSlaSettings = z.infer<typeof approvalSlaSettingsSchema>;
export const DEFAULT_APPROVAL_SLA: ApprovalSlaSettings = { slaHours: 48, reminderHours: 24, escalateAfterDays: 3 };

export type SlaState = 'ok' | 'due' | 'late';

/** Pure: on time, close to the limit (last quarter of it) or late. */
export function slaState(oldestAt: string | Date | null | undefined, now: Date, slaHours: number): SlaState {
  if (!oldestAt) return 'ok';
  const ageH = (now.getTime() - new Date(oldestAt).getTime()) / 3_600_000;
  if (ageH >= slaHours) return 'late';
  if (ageH >= slaHours * 0.75) return 'due';
  return 'ok';
}

/** Pure: "3 h", "2 d" — how long the oldest item has waited. */
export function ageLabel(oldestAt: string | Date, now: Date): string {
  const h = Math.max(0, (now.getTime() - new Date(oldestAt).getTime()) / 3_600_000);
  if (h < 1) return 'under 1 h';
  if (h < 48) return `${Math.floor(h)} h`;
  return `${Math.floor(h / 24)} d`;
}

/** One row of the Approvals inbox (same as the dashboard count, plus ageing). */
export type ApprovalInboxRow = {
  key: string;
  label: string;
  count: number;
  link: string;
  oldestAt: string | null;
  sla: SlaState;
};

export type ApprovalInboxDto = {
  rows: ApprovalInboxRow[];
  total: number;
  late: number;
  sla: ApprovalSlaSettings;
  /** Delegations that send work to me, or away from me, right now or soon. */
  delegations: DelegationDto[];
  canManageDelegations: boolean;
};
