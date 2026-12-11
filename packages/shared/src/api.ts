import { z } from 'zod';
import type { RegionCode } from './region';

/** All API routes live under this prefix. */
export const API_PREFIX = '/api/v1';

/** Uniform error body returned by the API for every non-2xx response. */
export type ApiError = {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
};

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().trim().optional(),
  tab: z.string().optional(),
});
export type PaginationQuery = z.infer<typeof paginationQuery>;

export type Paginated<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};

// ── Auth ────────────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  workspace: z.string().trim().min(1, 'Workspace is required'),
  email: z.string().trim().toLowerCase().email('Enter your official email'),
  password: z.string().min(1, 'Password is required'),
  client: z.enum(['web', 'mobile', 'tracker']).default('web'),
  /** On a web/mobile login, the user is already signed in elsewhere. True = sign the other sessions out and start a new one. */
  force: z.boolean().optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** Returned alongside 409 ACTIVE_SESSION_EXISTS so the UI can show where the other session is signed in. */
export type ActiveSessionDetails = {
  client: string;
  loginAt: string;
  lastUsedAt: string;
  ip?: string | null;
  userAgent?: string | null;
};

/** One active refresh-token session returned by GET /auth/sessions. */
export type ActiveSessionRow = {
  id: string;
  client: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
};

export const forgotPasswordSchema = z.object({
  workspace: z.string().trim().min(1),
  email: z.string().trim().toLowerCase().email(),
});

/** Strong-password check applied at every entry point: reset, change, accept-invite. */
export const strongPassword = z
  .string()
  .min(8, 'At least 8 characters')
  .regex(/[A-Z]/, 'Add one uppercase letter (A–Z)')
  .regex(/[a-z]/, 'Add one lowercase letter (a–z)')
  .regex(/\d/, 'Add one number (0–9)')
  .regex(/[^A-Za-z0-9]/, 'Add one symbol (!@#$…)');

export const resetPasswordSchema = z.object({
  token: z.string().min(10),
  password: strongPassword,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: strongPassword,
});

export type SessionUser = {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantDomain: string;
  employeeId: string | null;
  email: string;
  name: string;
  firstName: string;
  initials: string;
  title: string | null;
  roleKey: string;
  roleName: string;
  permissions: string[];
  isPlatformAdmin: boolean;
  workMode: 'OFFICE' | 'REMOTE' | 'HYBRID' | null;
  /** HR switched "Punch-in not required" on for this person (no punch button / reminders). */
  punchExempt: boolean;
  branding: { accent: string; accent2: string; logoUrl: string | null; font?: string | null } | null;
  /** Country the tenant runs in: drives currency, time zone, payroll rules and wording. */
  region: RegionCode;
};

export type LoginResponse = {
  accessToken: string;
  expiresIn: number;
  user: SessionUser;
};
