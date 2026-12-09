import type { LeaveSettings, LeaveRequestStatusKey, LeaveRequestRow } from '@lexisora/shared';
import { LEAVE_STATUS_LABEL } from '@lexisora/shared';
import { dayMonth, dk, rangeLabel } from '../common/dates';

export const LEAVE_SETTINGS_KEY = 'leave.settings';
export const DEFAULT_LEAVE_SETTINGS: LeaveSettings = {
  excessBalanceAction: 'REJECT',
  escalateAfterDays: 3,
  pendingReminderHours: 24,
  compOffHalfDayMinMinutes: 240,
  compOffFullDayMinMinutes: 420,
  compOffRequestWindowDays: 30,
  teamOverlapWarnPct: 30,
  latePenaltyLeaveCode: 'CL',
  hrApprovalRequired: false,
  autoApproveDesignationIds: [],
};

/** approverSource of a request approved on submit because of the applicant's designation. */
export const AUTO_APPROVE_SOURCE = 'AUTO';

/** Leave settings → auto-approve:this designation's (CEO, MD…) own time off is approved on submit. */
export function isAutoApproveDesignation(settings: Pick<LeaveSettings, 'autoApproveDesignationIds'>, designationId: string | null | undefined): boolean {
  return !!designationId && (settings.autoApproveDesignationIds ?? []).includes(designationId);
}

/** autoReason of the half-day leave attendance books for a late arrival. */
export const LATE_ARRIVAL = 'LATE_ARRIVAL';

/** Active statuses whose days block the calendar (overlap) and feed sandwich coverage. */
export const ACTIVE_STATUSES = ['PENDING', 'APPROVED', 'CANCELLATION_PENDING'] as const;

export type BreakdownDay = { date: string; kind: 'WORKING' | 'WEEKLY_OFF' | 'HOLIDAY'; session: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF'; units: number; isSandwich: boolean; isPaid: boolean; holidayName?: string };

export const HALF_LABEL: Record<string, string> = { FIRST_HALF: 'first half', SECOND_HALF: 'second half' };

/** "14 – 16 Oct", "2 Jul · first half". */
export function requestDatesLabel(from: Date | string, to: Date | string, halfDay: string): string {
  const f = dk(from);
  const t = dk(to);
  if (f === t && halfDay !== 'NONE') return `${dayMonth(f)} · ${HALF_LABEL[halfDay] ?? ''}`;
  return rangeLabel(f, t);
}

export type RequestWithRefs = {
  id: string;
  requestNo: string;
  employeeId: string;
  leaveTypeId: string;
  fromDate: Date;
  toDate: Date;
  halfDay: string;
  days: number;
  lopDays: number;
  reason: string | null;
  status: string;
  approverEmployeeId: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  decisionNote: string | null;
  autoReason?: string | null;
  attachmentFileId?: string | null;
  approvalStage?: string | null;
  managerApprovedByName?: string | null;
  employee: { fullName: string; empCode: string; department: { name: string } | null };
  leaveType: { code: string; name: string };
};

/**
 * isAdmin: Admin / CEO (approves at any step, final). twoLevel: Leave settings → hrApprovalRequired
 * (Reporting Manager approves first, then HR).
 */
export type Viewer = { employeeId: string | null; isHr: boolean; isAdmin?: boolean; twoLevel?: boolean; today: string };

/**
 * Who may approve a PENDING request right now.
 *  - Single-level (default): its approver, or HR / Admin.
 *  - Two-level: at the MANAGER step its approver (or Admin); at the HR step HR (or Admin).
 * Nobody approves their own request.
 */
export function canApproveNow(viewer: Pick<Viewer, 'employeeId' | 'isHr' | 'isAdmin' | 'twoLevel'>, r: { employeeId: string; approverEmployeeId: string | null; approvalStage?: string | null }): boolean {
  if (viewer.employeeId && viewer.employeeId === r.employeeId) return false;
  if (viewer.isAdmin) return true;
  const isApprover = !!viewer.employeeId && viewer.employeeId === r.approverEmployeeId;
  if (!viewer.twoLevel) return isApprover || viewer.isHr;
  return r.approvalStage === 'HR' ? viewer.isHr : isApprover;
}

/** "Pending RM" / "Pending HR" (two-level), else the status label. */
export function requestStatusLabel(status: LeaveRequestStatusKey, stage: string | null | undefined): string {
  if (status === 'PENDING' && stage === 'HR') return 'Pending HR';
  return LEAVE_STATUS_LABEL[status] ?? status;
}

/**
 * Who may open a leave request's supporting document (often a medical certificate): the employee,
 * the request's approver, and HR (leave.manage). Notified colleagues and skip-level managers can
 * see the request but not the document. Used by the request detail and the file download check.
 */
export function canViewLeaveAttachment(viewer: { employeeId: string | null; canManage: boolean }, r: { employeeId: string; approverEmployeeId: string | null }): boolean {
  if (viewer.canManage) return true;
  return !!viewer.employeeId && (viewer.employeeId === r.employeeId || viewer.employeeId === r.approverEmployeeId);
}

/** "September 2026 payroll is paid" / "... is finalized". */
export function payrollClosedLabel(run: { periodStart: Date; status: string }): string {
  const month = run.periodStart.toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `${month} payroll is ${run.status === 'PAID' ? 'paid' : 'finalized'}`;
}

/**
 * Who may cancel an approved leave, and how:
 *  - nobody, once a finalized/paid payroll covers its dates (`payrollClosed`): salary already
 *    counted it as leave, so refunding the balance would pay the days twice;
 *  - HR cancels someone else's leave directly;
 *  - the employee (HR included, for their own leave) cancels a future leave directly and asks
 *    their approver to cancel one that has started.
 */
export function toRequestRow(r: RequestWithRefs, approverName: string | null, viewer: Viewer, payrollClosed: string | null = null): LeaveRequestRow {
  const status = r.status as LeaveRequestStatusKey;
  const own = viewer.employeeId === r.employeeId;
  const isApprover = !!viewer.employeeId && viewer.employeeId === r.approverEmployeeId && !own;
  const canDecide = (isApprover || (viewer.isHr && !own));
  const canApprove = status === 'PENDING' && canApproveNow(viewer, r);
  const from = dk(r.fromDate);
  // A late-arrival half day is undone by excusing the late mark (or by HR), not by the employee.
  const ownCanChange = own && !r.autoReason;
  const cancellable = status === 'APPROVED' && !payrollClosed;
  return {
    id: r.id,
    requestNo: r.requestNo,
    employeeId: r.employeeId,
    employeeName: r.employee.fullName,
    employeeCode: r.employee.empCode,
    department: r.employee.department?.name ?? null,
    leaveTypeId: r.leaveTypeId,
    typeCode: r.leaveType.code,
    typeName: r.leaveType.name,
    fromDate: from,
    toDate: dk(r.toDate),
    dates: requestDatesLabel(r.fromDate, r.toDate, r.halfDay),
    days: r.days,
    lopDays: r.lopDays,
    reason: r.reason,
    status,
    statusLabel: requestStatusLabel(status, r.approvalStage),
    approverId: r.approverEmployeeId,
    approverName,
    appliedOn: r.createdAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: r.decisionNote,
    autoReason: r.autoReason ?? null,
    hasAttachment: !!r.attachmentFileId,
    attachmentFileId: r.attachmentFileId && canViewLeaveAttachment({ employeeId: viewer.employeeId, canManage: viewer.isHr }, r) ? r.attachmentFileId : null,
    payrollClosed,
    approvalStage: r.approvalStage === 'HR' ? 'HR' : 'MANAGER',
    managerApprovedByName: r.managerApprovedByName ?? null,
    can: {
      withdraw: ownCanChange && status === 'PENDING',
      cancel: cancellable && ((ownCanChange && from > viewer.today) || (viewer.isHr && !own)),
      requestCancel: cancellable && ownCanChange && from <= viewer.today,
      approve: canApprove,
      // HR can still turn a request down at either step; the approver only at their own step.
      reject: status === 'PENDING' && !own && (canApprove || viewer.isHr),
      decideCancellation: canDecide && status === 'CANCELLATION_PENDING',
    },
  };
}

export const requestInclude = { employee: { select: { fullName: true, empCode: true, department: { select: { name: true } } } }, leaveType: { select: { code: true, name: true } } } as const;
