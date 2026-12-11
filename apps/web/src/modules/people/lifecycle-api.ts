import type {
  CareerMoveInput,
  CareerTabDto,
  ComplianceOverview,
  ConfirmProbationInput,
  DecideResignationInput,
  ExtendContractInput,
  ExtendProbationInput,
  LifecycleSettings,
  ResignationDto,
  SubmitResignationInput,
} from '@lexisora/shared';
import { get, post, put } from '@/lib/api';

/** Probation, career moves, contracts, resignations and the Compliance centre. */
export const lifecycleKeys = {
  career: (id: string) => ['people', 'profile', id, 'career'] as const,
  resignations: (status: string) => ['people', 'resignations', status] as const,
  compliance: ['compliance', 'overview'] as const,
  settings: ['people', 'lifecycle', 'settings'] as const,
};

export const lifecycleApi = {
  career: (id: string) => get<CareerTabDto>(`/employees/${id}/career`),
  confirmProbation: (id: string, b: ConfirmProbationInput) => post<CareerTabDto>(`/employees/${id}/probation/confirm`, b),
  extendProbation: (id: string, b: ExtendProbationInput) => post<CareerTabDto>(`/employees/${id}/probation/extend`, b),
  extendContract: (id: string, b: ExtendContractInput) => post<CareerTabDto>(`/employees/${id}/contract/extend`, b),
  move: (id: string, b: CareerMoveInput) => post<{ ok: true }>(`/employees/${id}/career-move`, b),
  resignations: (status: string) => get<ResignationDto[]>('/resignations', { status }),
  resign: (b: SubmitResignationInput) => post<ResignationDto>('/resignations', b),
  withdrawResignation: (id: string) => post<ResignationDto>(`/resignations/${id}/withdraw`),
  decideResignation: (id: string, b: DecideResignationInput) => post<ResignationDto>(`/resignations/${id}/decide`, b),
  compliance: () => get<ComplianceOverview>('/compliance/overview'),
  settings: () => get<LifecycleSettings>('/lifecycle/settings'),
  saveSettings: (b: LifecycleSettings) => put<LifecycleSettings>('/lifecycle/settings', b),
};
