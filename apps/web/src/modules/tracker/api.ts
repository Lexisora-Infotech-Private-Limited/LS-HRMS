import type {
  ActiveSessionRow,
  DaySummaryRow,
  DeviceApproveResult,
  DeviceRow,
  DevicesAdminResponse,
  DevicesQuery,
  EmployeeDevicesResponse,
  IdleClaimDecideInput,
  IdleClaimRow,
  IdleClaimsQuery,
  IntegrityEventRow,
  MyDevicesResponse,
  PairingLookup,
  ScreenshotIntervalDto,
  ScreenshotRow,
  ScreenshotsQuery,
} from '@lexisora/shared';
import { del, get, patch, post } from '@/lib/api';

/** GET /tracker/releases/:platform/latest — the published installer for that platform (deploy\publish-tracker.ps1 -Platform ...). */
export type TrackerRelease = {
  version: string;
  downloadUrl: string;
  fileName: string;
  /** The portal's download: a .zip holding the installer (absent on an older server). */
  zipUrl?: string;
  zipFileName?: string;
  sizeBytes: number;
  serverUrl: string | null;
  notes: string | null;
  mandatory: boolean;
  publishedAt: string | null;
};
export type TrackerPlatform = 'win' | 'linux' | 'mac';
/** Same-origin link (nginx proxies /api), so it works from whatever address the portal was opened on. */
export const trackerDownloadPath = (platform: TrackerPlatform) => `/api/v1/tracker/releases/${platform}/download`;
/** The .zip with the installer inside (what the portal's download button gives). */
export const trackerZipPath = (platform: TrackerPlatform) => `/api/v1/tracker/releases/${platform}/download-zip`;

/** Tracker domain API client (web side). Query keys all start with 'tracker'. */
export const trackerApi = {
  latestRelease: (platform: TrackerPlatform) => get<TrackerRelease>(`/tracker/releases/${platform}/latest`),
  myDevices: () => get<MyDevicesResponse>('/devices/me'),
  employeeDevices: (employeeId: string) => get<EmployeeDevicesResponse>(`/devices/employee/${employeeId}`),
  adminDevices: (q: Partial<DevicesQuery>) => get<DevicesAdminResponse>('/devices', q as Record<string, unknown>),
  lookup: (code: string) => post<PairingLookup>('/devices/lookup', { code }),
  approve: (code: string, decision: 'APPROVE' | 'REJECT') => post<DeviceApproveResult>('/devices/approve', { code, decision }),
  revoke: (id: string, reason?: string) => post<DeviceRow>(`/devices/${id}/revoke`, { reason: reason || undefined }),
  hrDecision: (id: string, decision: 'APPROVE' | 'REJECT', reason?: string) => post<DeviceRow>(`/devices/${id}/hr-decision`, { decision, reason: reason || undefined }),

  idleClaims: (q: Partial<IdleClaimsQuery>) => get<IdleClaimRow[]>('/tracker/idle-claims', q as Record<string, unknown>),
  decideClaim: (id: string, input: IdleClaimDecideInput) => post<IdleClaimRow>(`/tracker/idle-claims/${id}/decide`, input),
  screenshots: (q: Partial<ScreenshotsQuery>) =>
    get<{ items: ScreenshotRow[]; total: number; intervalMin: number | null }>('/tracker/screenshots', q as Record<string, unknown>),
  deleteScreenshot: (id: string) => del<{ ok: true }>(`/tracker/screenshots/${id}`),
  deleteScreenshots: (ids: string[]) => post<{ ok: true; count: number }>('/tracker/screenshots/delete', { ids }),
  daySummaries: (q: { employeeId?: string; from: string; to: string }) => get<DaySummaryRow[]>('/tracker/day-summaries', q),
  integrity: (employeeId: string, week?: string) => get<IntegrityEventRow[]>('/tracker/integrity', { employeeId, week }),
  acknowledge: (id: string, comment?: string) => post<{ ok: true }>(`/tracker/integrity/${id}/ack`, { comment }),

  screenshotInterval: (employeeId: string) => get<ScreenshotIntervalDto>(`/tracker/employees/${employeeId}/screenshot-interval`),
  setScreenshotInterval: (employeeId: string, minutes: number | null) =>
    patch<{ screenshotIntervalOverrideMin: number | null }>(`/tracker/employees/${employeeId}/screenshot-interval`, { minutes }),

  // Active browser / mobile sessions (refresh tokens) for the signed-in user.
  mySessions: () => get<ActiveSessionRow[]>('/auth/sessions'),
  revokeOtherSessions: () => post<{ revoked: number }>('/auth/sessions/revoke-others'),
  revokeSession: (id: string) => post<{ revoked: number }>(`/auth/sessions/${id}/revoke`),
};

export const trackerKeys = {
  myDevices: ['tracker', 'devices', 'me'] as const,
  release: (platform: TrackerPlatform) => ['tracker', 'release', platform] as const,
  employeeDevices: (id: string) => ['tracker', 'devices', 'employee', id] as const,
  admin: ['tracker', 'devices', 'admin'] as const,
  claims: ['tracker', 'idle-claims'] as const,
  screenshots: ['tracker', 'screenshots'] as const,
  summaries: ['tracker', 'day-summaries'] as const,
  integrity: ['tracker', 'integrity'] as const,
  screenshotInterval: ['tracker', 'screenshot-interval'] as const,
  mySessions: ['auth', 'sessions', 'me'] as const,
};

/** "just now", "4 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'Never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export const DEVICE_STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Active',
  REVOKED: 'Revoked',
  PENDING: 'Pending',
  AWAITING_HR: 'Awaiting HR',
};
