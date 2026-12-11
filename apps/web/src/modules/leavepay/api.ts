import { zoneOffsetMinutes } from '@lexisora/shared';
import { useQuery } from '@tanstack/react-query';
import type {
  AdjustmentRow,
  CompOffRow,
  CompOffRules,
  CreditBatchRow,
  CreditRuleRow,
  GratuityReport,
  GratuitySettings,
  GratuityView,
  HolidayInput,
  HolidayRow,
  LeaveApplyInput,
  LeaveBalanceView,
  LeavePreview,
  LeaveRequestDetail,
  LeaveRequestRow,
  LeaveSettings,
  LeaveTypeInput,
  LeaveTypeRow,
  ManualCreditInput,
  ManualCreditRow,
  Paginated,
  PayrollItemDetail,
  PayrollProfileInput,
  PayrollPeriodView,
  PayrollRunInput,
  PayrollRunView,
  PayslipDetail,
  PayslipRow,
  PayslipAssignInput,
  PayslipCanvas,
  PayslipTemplateInput,
  PayslipTemplatesView,
  SalaryListRow,
  SalaryPreview,
  SalaryPreviewInput,
  SalaryRevisionInput,
  SalaryTemplateInput,
  SalaryTemplatePreviewInput,
  SalaryTemplateRow,
  SalaryView,
  TeamRequestRow,
  UpcomingItem,
  HolidayImportResult,
  UkAnnualLeaveCheck,
  UkHolidayCalendar,
  UkLeavePackInput,
  UkLeavePackResult,
} from '@lexisora/shared';
import { del, download, get, patch, post, postBlob, put } from '@/lib/api';

/** Leave + payroll API (docs/specs/spec-leavepay.md). */


export const lpKeys = {
  balances: ['leavepay', 'balances'] as const,
  myApprover: ['leavepay', 'my-approver'] as const,
  settings: ['leavepay', 'settings'] as const,
  myRequests: ['leavepay', 'my-requests'] as const,
  upcoming: ['leavepay', 'upcoming'] as const,
  team: ['leavepay', 'team'] as const,
  request: (id: string) => ['leavepay', 'request', id] as const,
  types: ['leavepay', 'types'] as const,
  rules: ['leavepay', 'rules'] as const,
  batches: ['leavepay', 'batches'] as const,
  credits: ['leavepay', 'credits'] as const,
  admin: ['leavepay', 'admin-requests'] as const,
  holidays: (year: number) => ['leavepay', 'holidays', year] as const,
  compOffs: ['leavepay', 'comp-offs'] as const,
  compOffRules: ['leavepay', 'comp-off-rules'] as const,
  period: (p: string) => ['leavepay', 'payroll', p] as const,
  payroll: ['leavepay', 'payroll'] as const,
  item: (id: string) => ['leavepay', 'payroll-item', id] as const,
  salaries: ['leavepay', 'salaries'] as const,
  salary: (id: string) => ['leavepay', 'salary', id] as const,
  templates: ['leavepay', 'salary-templates'] as const,
  gratuity: ['leavepay', 'gratuity'] as const,
  gratuityOf: (id: string) => ['leavepay', 'gratuity', 'employee', id] as const,
  payslipTemplate: ['leavepay', 'payslip-templates'] as const,
  payslips: ['leavepay', 'payslips'] as const,
  payslip: (id: string) => ['leavepay', 'payslip', id] as const,
  adjustments: ['leavepay', 'adjustments'] as const,
  ukCheck: (year: number) => ['leavepay', 'uk-annual-leave-check', year] as const,
};

/** Every leave query (invalidate after a leave mutation). */
export const LEAVE_ALL = ['leavepay'] as const;

/** Built-in holiday lists the API can import (time/lib/holiday-lists.ts). */
export const HOLIDAY_CALENDARS = ['National', 'Gujarat', 'Maharashtra'] as const;
/** India lists, or (UK tenants) the UK bank holiday lists. */
export type HolidayCalendar = (typeof HOLIDAY_CALENDARS)[number] | UkHolidayCalendar;
/** Holiday edits change attendance, timesheets, leave counts and the Policies holiday list. */
export const HOLIDAY_DEPENDENTS = [LEAVE_ALL, ['time'], ['workplace']];

export type AdminRequests = Paginated<LeaveRequestRow> & { counts: Record<string, number> };

export const lpApi = {
  // leave â€” self
  balances: () => get<LeaveBalanceView[]>('/leave/me/balances'),
  myApprover: () => get<{ approver: { id: string; name: string; source: string } | null; autoApprove: boolean }>('/leave/me/approver'),
  // Leave settings (HR): two-level approval, escalation, comp-off thresholdsâ€¦
  settings: () => get<LeaveSettings>('/leave/settings'),
  saveSettings: (body: LeaveSettings) => put<LeaveSettings>('/leave/settings', body),
  myRequests: (q: { page?: number; pageSize?: number; year?: number; status?: string } = {}) => get<Paginated<LeaveRequestRow>>('/leave/me/requests', { pageSize: 50, ...q }),
  upcoming: () => get<UpcomingItem[]>('/leave/me/upcoming'),
  preview: (body: LeaveApplyInput) => post<LeavePreview>('/leave/requests/preview', body),
  apply: (body: LeaveApplyInput) => post<LeaveRequestRow>('/leave/requests', body),
  detail: (id: string) => get<LeaveRequestDetail>(`/leave/requests/${id}`),
  withdraw: (id: string) => post<LeaveRequestRow>(`/leave/requests/${id}/withdraw`),
  cancel: (id: string, reason?: string) => post<LeaveRequestRow>(`/leave/requests/${id}/cancel`, { reason }),
  // leave â€” approvals
  team: (tab: 'PENDING' | 'HISTORY') => get<TeamRequestRow[]>('/leave/team/requests', { tab }),
  approve: (id: string, comment?: string) => post<LeaveRequestRow>(`/leave/requests/${id}/approve`, { comment }),
  reject: (id: string, comment: string) => post<LeaveRequestRow>(`/leave/requests/${id}/reject`, { comment }),
  decideCancellation: (id: string, approve: boolean, comment?: string) => post<LeaveRequestRow>(`/leave/requests/${id}/cancellation/${approve ? 'approve' : 'reject'}`, approve ? undefined : { comment }),
  approveCompOff: (id: string) => post(`/leave/comp-off/requests/${id}/approve`, {}),
  rejectCompOff: (id: string, comment: string) => post(`/leave/comp-off/requests/${id}/reject`, { comment }),
  // comp-off â€” self
  myCompOffs: () => get<CompOffRow[]>('/leave/me/comp-offs'),
  compOffRules: () => get<CompOffRules>('/leave/comp-off/rules'),
  // leave â€” setup
  types: () => get<LeaveTypeRow[]>('/leave/types'),
  createType: (body: Partial<LeaveTypeInput>) => post<LeaveTypeRow>('/leave/types', body),
  updateType: (id: string, body: Partial<LeaveTypeInput> & { active?: boolean }) => patch<LeaveTypeRow>(`/leave/types/${id}`, body),
  deleteType: (id: string) => del(`/leave/types/${id}`),
  rules: () => get<CreditRuleRow[]>('/leave/rules'),
  runRule: (id: string) => post<{ employees?: number; totalDays?: number }>(`/leave/rules/${id}/run`, {}),
  batches: () => get<CreditBatchRow[]>('/leave/batches'),
  credits: () => get<ManualCreditRow[]>('/leave/credits'),
  credit: (body: ManualCreditInput) => post<{ employees?: number }>('/leave/credits', body),
  adminRequests: (q: Record<string, unknown>) => get<AdminRequests>('/leave/admin/requests', q),
  // holidays â€” the time-domain calendar (reads open to all; writes need holidays.manage)
  holidays: (year: number) => get<HolidayRow[]>('/holidays', { year }),
  createHoliday: (body: HolidayInput) => post<{ ok: boolean; count: number }>('/holidays', body),
  updateHoliday: (id: string, body: Partial<HolidayInput>) => patch<{ ok: boolean }>(`/holidays/${id}`, body),
  deleteHoliday: (id: string) => del<{ ok: boolean }>(`/holidays/${id}`),
  /** `skipped`: dates that already had a holiday (one holiday per date and location). */
  importHolidays: (body: { year: number; calendar: HolidayCalendar }) => post<HolidayImportResult>('/holidays/import', body),
  // UK (region GB) holiday & absence
  addUkPack: (body: UkLeavePackInput) => post<UkLeavePackResult>('/leave/types/uk-pack', body),
  ukAnnualLeaveCheck: (year: number) => get<UkAnnualLeaveCheck>('/leave/uk/annual-leave-check', { year }),
  copyHolidays: (body: { fromYear: number; toYear: number }) => post<{ ok: boolean; count: number; skipped: number }>('/holidays/copy', body),
  // payroll
  period: (period: string, refresh = false) => get<PayrollPeriodView>(`/payroll/period/${period}`, refresh ? { refresh: true } : undefined),
  createRun: (body: PayrollRunInput) => post<PayrollRunView>('/payroll/runs', body),
  updateRun: (id: string, body: Partial<PayrollRunInput>) => patch<PayrollRunView>(`/payroll/runs/${id}`, body),
  recalculate: (id: string) => post<PayrollRunView>(`/payroll/runs/${id}/recalculate`, {}),
  finalize: (id: string) => post<{ run: PayrollRunView; payslips: number }>(`/payroll/runs/${id}/finalize`),
  cancelRun: (id: string, reason: string) => post(`/payroll/runs/${id}/cancel`, { reason }),
  markPaid: (id: string) => post<PayrollRunView>(`/payroll/runs/${id}/mark-paid`),
  item: (id: string) => get<PayrollItemDetail>(`/payroll/items/${id}`),
  hold: (runId: string, itemId: string, reason: string) => post<PayrollItemDetail>(`/payroll/runs/${runId}/items/${itemId}/hold`, { reason }),
  release: (runId: string, itemId: string) => post<PayrollItemDetail>(`/payroll/runs/${runId}/items/${itemId}/release`),
  remindRms: (period: string) => post<{ managers: number; employees: number }>('/payroll/remind-rms', { period }),
  adjustments: (period?: string) => get<AdjustmentRow[]>('/payroll/adjustments', period ? { period } : undefined),
  // salary
  salaries: () => get<SalaryListRow[]>('/salary/employees'),
  salary: (employeeId: string) => get<SalaryView>(`/salary/employee/${employeeId}`),
  salaryPreview: (body: SalaryPreviewInput) => post<SalaryPreview>('/salary/preview', body),
  payslipTemplates: () => get<PayslipTemplatesView>('/payslip-templates'),
  createPayslipTemplate: (body: PayslipTemplateInput) => post<PayslipTemplatesView>('/payslip-templates', body),
  savePayslipTemplate: (id: string, body: PayslipTemplateInput) => put<PayslipTemplatesView>(`/payslip-templates/${id}`, body),
  setDefaultPayslipTemplate: (id: string) => post<PayslipTemplatesView>(`/payslip-templates/${id}/default`),
  deletePayslipTemplate: (id: string) => del<PayslipTemplatesView>(`/payslip-templates/${id}`),
  assignPayslipTemplate: (body: PayslipAssignInput) => put<PayslipTemplatesView>('/payslip-templates/assign', body),
  previewPayslipPdf: (body: PayslipCanvas) => postBlob('/payslip-templates/preview', body),
  templates: () => get<SalaryTemplateRow[]>('/salary-templates'),
  // India gratuity
  gratuityReport: () => get<GratuityReport>('/gratuity/report'),
  gratuityOf: (id: string) => get<GratuityView>(`/gratuity/employee/${id}`),
  saveGratuitySettings: (body: GratuitySettings) => put<GratuitySettings>('/gratuity/settings', body),
  createTemplate: (body: SalaryTemplateInput) => post<SalaryTemplateRow>('/salary-templates', body),
  updateTemplate: (id: string, body: SalaryTemplateInput) => patch<SalaryTemplateRow>(`/salary-templates/${id}`, body),
  deleteTemplate: (id: string) => del<{ ok: true; deactivated: boolean }>(`/salary-templates/${id}`),
  previewTemplate: (body: SalaryTemplatePreviewInput) => post<Pick<SalaryPreview, 'grossMonthlyPaise' | 'ctcAnnualPaise' | 'ctcMonthlyPaise' | 'rows' | 'warnings'> & { lowestCtcPaise: number }>('/salary-templates/preview', body),
  revise: (employeeId: string, body: SalaryRevisionInput) => post<SalaryView>(`/salary/employee/${employeeId}/revisions`, body),
  updateProfile: (employeeId: string, body: PayrollProfileInput) => patch<SalaryView>(`/salary/employee/${employeeId}/profile`, body),
  // payslips
  myPayslips: () => get<PayslipRow[]>('/payslips/me'),
  payslip: (id: string) => get<PayslipDetail>(`/payslips/${id}`),
  downloadPayslip: (id: string, filename?: string) => download(`/payslips/${id}/pdf`, filename),
};

/** "2026-09" for today's IST month. */
export function currentPeriod(): string {
  const d = new Date(Date.now() + zoneOffsetMinutes(new Date()) * 60_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Comp-off thresholds for the signed-in employee (timesheet hints). Quietly empty without leave access. */
export const useCompOffRules = () => useQuery({ queryKey: lpKeys.compOffRules, queryFn: lpApi.compOffRules, staleTime: 300_000, retry: false });

/** Same rule as the API (leave-calc compOffUnitsFor): 1 from the full-day threshold, Â½ from the half-day one. */
export function compOffUnits(minutes: number, rules: Pick<CompOffRules, 'fullDayMinutes' | 'halfDayMinutes'>): number {
  if (minutes >= rules.fullDayMinutes) return 1;
  if (minutes >= rules.halfDayMinutes) return 0.5;
  return 0;
}

export const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));

export function fmtHm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h${m ? ` ${m}m` : ''}`;
}
