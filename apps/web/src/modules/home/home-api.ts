import type { AnalyticsDto, ApprovalInboxDto, ApprovalSlaSettings, CreateDelegationInput, DelegationDto } from '@lexisora/shared';
import { get, post, put } from '@/lib/api';

/** Approvals inbox, SLA settings and out-of-office delegation (core). */
export const homeKeys = {
  inbox: ['approvals', 'inbox'] as const,
  delegations: ['approvals', 'delegations'] as const,
  sla: ['approvals', 'sla'] as const,
  analytics: ['analytics', 'overview'] as const,
};

export const homeApi = {
  inbox: () => get<ApprovalInboxDto>('/approvals/inbox'),
  sla: () => get<ApprovalSlaSettings>('/approvals/sla'),
  saveSla: (b: ApprovalSlaSettings) => put<ApprovalSlaSettings>('/approvals/sla', b),
  delegations: () => get<DelegationDto[]>('/delegations'),
  delegate: (b: CreateDelegationInput) => post<DelegationDto>('/delegations', b),
  revoke: (id: string) => post<DelegationDto>(`/delegations/${id}/revoke`),
  analytics: (months: number) => get<AnalyticsDto>(`/analytics/overview?months=${months}`),
};
