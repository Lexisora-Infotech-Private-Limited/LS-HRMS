import { z } from 'zod';

/**
 * Employee lifecycle beyond hire and exit: probation, career history (promotions, transfers),
 * employee-submitted resignations, the profile timeline, and the Compliance centre.
 */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');
const note = z.string().trim().max(500).optional().nullable();

// ── Settings ────────────────────────────────────────────────────────────────

/** Company policy, not law: how long a new joiner's probation lasts (0 = no probation). */
export const lifecycleSettingsSchema = z.object({
  probationMonths: z.coerce.number().int().min(0, 'Use 0 for no probation').max(24),
  /** Days before a contract or document expires that HR is first told. */
  expiryWarningDays: z.coerce.number().int().min(7).max(120),
});
export type LifecycleSettings = z.infer<typeof lifecycleSettingsSchema>;
export const DEFAULT_LIFECYCLE_SETTINGS: LifecycleSettings = { probationMonths: 6, expiryWarningDays: 30 };

// ── Probation ───────────────────────────────────────────────────────────────

export const confirmProbationSchema = z.object({ effectiveDate: dateStr, note });
export type ConfirmProbationInput = z.infer<typeof confirmProbationSchema>;
export const extendProbationSchema = z.object({ newEndDate: dateStr, reason: z.string().trim().min(3, 'Give a reason').max(500) });
export type ExtendProbationInput = z.infer<typeof extendProbationSchema>;

export type ProbationState = 'NONE' | 'IN_PROBATION' | 'DUE' | 'OVERDUE' | 'CONFIRMED';
export const PROBATION_STATE_LABELS: Record<ProbationState, string> = {
  NONE: 'No probation',
  IN_PROBATION: 'On probation',
  DUE: 'Review due',
  OVERDUE: 'Review overdue',
  CONFIRMED: 'Confirmed',
};

// ── Career moves ────────────────────────────────────────────────────────────

export const CAREER_EVENT_TYPES = ['PROMOTION', 'TRANSFER', 'DESIGNATION_CHANGE', 'MANAGER_CHANGE', 'PROBATION_CONFIRMED', 'PROBATION_EXTENDED', 'CONTRACT_EXTENDED'] as const;
export type CareerEventType = (typeof CAREER_EVENT_TYPES)[number];
export const CAREER_EVENT_LABELS: Record<CareerEventType, string> = {
  PROMOTION: 'Promotion',
  TRANSFER: 'Transfer',
  DESIGNATION_CHANGE: 'Designation change',
  MANAGER_CHANGE: 'New reporting manager',
  PROBATION_CONFIRMED: 'Probation confirmed',
  PROBATION_EXTENDED: 'Probation extended',
  CONTRACT_EXTENDED: 'Contract extended',
};

/** HR records a promotion or a transfer: at least one of designation, department or manager changes. */
export const careerMoveSchema = z
  .object({
    type: z.enum(['PROMOTION', 'TRANSFER']),
    effectiveDate: dateStr,
    designationId: z.string().optional().nullable(),
    departmentId: z.string().optional().nullable(),
    managerId: z.string().optional().nullable(),
    note,
  })
  .refine((v) => !!(v.designationId || v.departmentId || v.managerId), { message: 'Pick the new designation, department or manager', path: ['designationId'] });
export type CareerMoveInput = z.infer<typeof careerMoveSchema>;

export const extendContractSchema = z.object({ newEndDate: dateStr, note });
export type ExtendContractInput = z.infer<typeof extendContractSchema>;

// ── Resignation ─────────────────────────────────────────────────────────────

export const RESIGNATION_STATUSES = ['SUBMITTED', 'ACCEPTED', 'DECLINED', 'WITHDRAWN'] as const;
export type ResignationStatusKey = (typeof RESIGNATION_STATUSES)[number];
export const RESIGNATION_STATUS_LABELS: Record<ResignationStatusKey, string> = { SUBMITTED: 'Awaiting HR', ACCEPTED: 'Accepted', DECLINED: 'Declined', WITHDRAWN: 'Withdrawn' };

export const submitResignationSchema = z.object({
  proposedLastDay: dateStr.optional().nullable(),
  reason: z.string().trim().min(5, 'Tell HR briefly why you are leaving').max(1000),
});
export type SubmitResignationInput = z.infer<typeof submitResignationSchema>;

export const decideResignationSchema = z.object({
  decision: z.enum(['ACCEPT', 'DECLINE']),
  /** Accept: the agreed last working day (blank = notice period from policy). */
  lastWorkingDay: dateStr.optional().nullable(),
  note,
});
export type DecideResignationInput = z.infer<typeof decideResignationSchema>;

export type ResignationDto = {
  id: string;
  employeeId: string;
  employeeName: string;
  empCode: string;
  department: string | null;
  submittedOn: string;
  proposedLastDay: string | null;
  reason: string;
  status: ResignationStatusKey;
  statusLabel: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  canDecide: boolean;
  canWithdraw: boolean;
};

// ── Profile "Career" tab ────────────────────────────────────────────────────

export type TimelineKind = 'JOINED' | 'CAREER' | 'PROBATION' | 'SALARY' | 'RTW' | 'APPRAISAL' | 'RESIGNATION' | 'EXIT' | 'CONTRACT';
export type TimelineItem = { date: string; kind: TimelineKind; title: string; detail: string | null };

export type CareerTabDto = {
  probation: { state: ProbationState; stateLabel: string; endDate: string | null; confirmedOn: string | null; daysLeft: number | null };
  contractEndDate: string | null;
  resignation: ResignationDto | null;
  canManage: boolean;
  canResign: boolean;
  timeline: TimelineItem[];
};

// ── Compliance centre ───────────────────────────────────────────────────────

export type ComplianceSeverity = 'overdue' | 'due' | 'ok';
export type ComplianceItem = {
  key: string;
  area: string;
  title: string;
  severity: ComplianceSeverity;
  count: number;
  detail: string | null;
  /** Earliest date involved (deadline or expiry), when there is one. */
  dueDate: string | null;
  link: string;
};
export type ComplianceOverview = { items: ComplianceItem[]; overdue: number; due: number; generatedAt: string };
