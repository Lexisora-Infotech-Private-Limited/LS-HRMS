import { z } from 'zod';
import { paginationQuery, type Paginated } from '../api';
import { istDateKey } from '../format';
import { NAV, canSee } from '../nav';
import { PERMISSIONS, type PermissionKey } from '../permissions';

/**
 * Platform domain contracts: Roles & access, Audit log, Subscription & billing, Branding,
 * Tenants, Data privacy and Lexisora support. Zod schemas validate API input; the
 * constants and pure helpers are shared by the API (authoritative) and the web (preview).
 */

// ── Plans & pricing ──────────────────────────────────────────────────────────

export const PLAN_CODES = ['FREE', 'GROWTH', 'ENTERPRISE', 'INTERNAL'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];
export const BILLING_CYCLES = ['MONTHLY', 'YEARLY'] as const;
export type BillingCycleKey = (typeof BILLING_CYCLES)[number];

/** First 10 users are free on every plan. */
export const FREE_SEATS = 10;
/** Growth price per chargeable seat per month, in paise. */
export const GROWTH_PRICE_PAISE: Record<BillingCycleKey, number> = { MONTHLY: 17900, YEARLY: 14900 };
/** "Yearly · save 17%". */
export const YEARLY_SAVINGS_PCT = Math.round((1 - GROWTH_PRICE_PAISE.YEARLY / GROWTH_PRICE_PAISE.MONTHLY) * 100);

export const PLAN_CARDS: { code: 'FREE' | 'GROWTH' | 'ENTERPRISE'; name: string; unit: string; feats: string[] }[] = [
  { code: 'FREE', name: 'Free', unit: 'up to 10 users', feats: ['Attendance & leave', 'Projects & tasks', 'Community support'] },
  { code: 'GROWTH', name: 'Growth', unit: 'per user / month', feats: ['Everything in Free', 'Payroll, ledger & GST', 'Desktop tracker', 'White-label theme'] },
  { code: 'ENTERPRISE', name: 'Enterprise', unit: '200+ users', feats: ['Dedicated database', 'CCTV & biometric integrations', '24/7 priority support'] },
];

export const PLAN_LABELS: Record<PlanCode, string> = { FREE: 'Free', GROWTH: 'Growth', ENTERPRISE: 'Enterprise', INTERNAL: 'Internal' };

/** Plan rank used for feature gating. INTERNAL (the operator's own tenant) has everything. */
export const PLAN_RANK: Record<PlanCode, number> = { FREE: 0, GROWTH: 1, ENTERPRISE: 2, INTERNAL: 3 };

/**
 * Permissions that need a paid plan (tenants on Free see these toggles disabled with a
 * "Growth" tag, and the API answers 402 FEATURE_NOT_IN_PLAN).
 */
export const PERMISSION_MIN_PLAN: Partial<Record<PermissionKey, 'GROWTH' | 'ENTERPRISE'>> = {
  'payroll.manage': 'GROWTH',
  'ledger.manage': 'GROWTH',
  'ledger.hrvoucher': 'GROWTH',
  'invoices.manage': 'GROWTH',
  'purchases.manage': 'GROWTH',
  'filing.manage': 'GROWTH',
  'branding.manage': 'GROWTH',
  'candidates.manage': 'GROWTH',
  'jobs.manage': 'GROWTH',
  'appraisal.manage': 'GROWTH',
  'assets.manage': 'GROWTH',
  'welcomekit.manage': 'GROWTH',
  'idcard.manage': 'GROWTH',
  'lms.manage': 'GROWTH',
  'kudos.eotm': 'GROWTH',
  'facility.manage': 'GROWTH',
};

/**
 * Permission dependencies: enabling a key also enables what it requires; disabling a key
 * that another enabled key requires is refused unless cascaded.
 */
export const PERMISSION_REQUIRES: Partial<Record<PermissionKey, PermissionKey[]>> = {
  'payroll.manage': ['employees.compensation'],
  'employees.compensation': ['employees.view'],
  'employees.manage': ['employees.view'],
  'onboarding.manage': ['employees.view'],
  'candidates.manage': ['candidates.view'],
  'appraisal.manage': ['appraisal.view'],
  'projects.manage': ['projects.view'],
  'tasks.viewAllBoards': ['tasks.board'],
  'kudos.eotm': ['kudos.give'],
  'kudos.give': ['kudos.view'],
  'helpdesk.agent': ['helpdesk.use'],
  'lms.manage': ['lms.view'],
  'policies.manage': ['policies.view'],
  'facility.manage': ['facility.use'],
  'notices.publish.global': ['notices.view'],
  'notices.publish.team': ['notices.view'],
};

/** Matrix rows / keys that ask for confirmation before changing. */
export const HIGH_RISK_KEYS: PermissionKey[] = ['mobile.access', 'payroll.manage', 'ledger.manage', 'cctv.view', 'roles.manage'];

/** Brand palette presets (wireframe PALS). */
export const BRAND_PRESETS = [
  { key: 'lexisora-pink-blue', name: 'Lexisora · pink & blue', primary: '#d6457a', secondary: '#2f5fb3' },
  { key: 'acme-red-black', name: 'Acme · red & black', primary: '#c62828', secondary: '#1c1c1c' },
  { key: 'default-gold-ink', name: 'Default · gold & ink', primary: '#b68235', secondary: '#2d2b2b' },
] as const;

// ── Pure helpers shared with the web preview ────────────────────────────────

/** Paise for one seat over a whole period (monthly 17900, yearly 178800). */
export function seatPeriodPaise(cycle: BillingCycleKey, unitPaise = GROWTH_PRICE_PAISE[cycle]): number {
  return cycle === 'YEARLY' ? unitPaise * 12 : unitPaise;
}

export function chargeableSeats(quantity: number, freeSeats = FREE_SEATS): number {
  return Math.max(0, quantity - freeSeats);
}

/** WCAG relative luminance contrast ratio between two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = hex.replace('#', '');
    const ch = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100;
}

export const HEX_RE = /^#[0-9a-fA-F]{6}$/;
/** Hostname such as acme.hrms.app or hr.acme.com. */
export const HOST_RE = /^(?=.{4,100}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

// ── Roles & access ──────────────────────────────────────────────────────────

export const createRoleSchema = z.object({
  name: z.string().trim().min(2, 'Role name needs at least 2 characters').max(40, 'Role name is too long'),
  copyFromRoleId: z
    .string()
    .nullish()
    .transform((v) => (v ? v : null)),
  description: z.string().trim().max(200).nullish(),
});
export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(40).optional(),
  description: z.string().trim().max(200).nullish(),
});
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const setPermissionSchema = z.object({
  enabled: z.boolean(),
  cascade: z.boolean().optional(),
});
export type SetPermissionInput = z.infer<typeof setPermissionSchema>;

export const setMatrixRowSchema = z.object({
  row: z.string().min(1),
  enabled: z.boolean(),
});
export type SetMatrixRowInput = z.infer<typeof setMatrixRowSchema>;

export const roleMembersSchema = z.object({ userIds: z.array(z.string().min(1)).min(1, 'Pick at least one person') });
export type RoleMembersInput = z.infer<typeof roleMembersSchema>;

/**
 * Replace a role's whole permission set (used by "Undo" and the per-role editor's group "Turn all
 * on / off"). Requires are auto-added. `group` names the permission group of a bulk edit (audit copy).
 */
export const setRolePermissionsSchema = z.object({
  permissions: z.array(z.string().min(1)).max(500),
  reason: z.enum(['undo', 'group']).optional(),
  group: z.string().trim().max(60).optional(),
});
export type SetRolePermissionsInput = z.infer<typeof setRolePermissionsSchema>;

/** Audit context for a whole-set replace: "undo" / "group “People”". */
export function setAllContext(input: Pick<SetRolePermissionsInput, 'reason' | 'group'>): string {
  if (input.reason === 'group' && input.group) return `group “${input.group}”`;
  return input.reason === 'group' ? 'group edit' : 'undo';
}

export type MatrixCellState = 'all' | 'some' | 'none';

/**
 * Matrix rows whose keys are alternatives rather than a bundle: "Approve timesheets" covers
 * Level 1 (Project Lead) and Level 2 (Reporting Manager); approvers only see steps routed to them,
 * so holding either level shows the row as on (wireframe: Team Lead ✓, Rep. Manager ✓).
 */
export const MATRIX_ANY_OF_ROWS: readonly string[] = ['Approve timesheets'];

/** Cell state for a role on a matrix row: every key → all, some keys → some (half fill), none → none. */
export function matrixCell(perms: Iterable<string>, row: { label: string; keys: readonly string[] }): MatrixCellState {
  const set = new Set(perms);
  const held = row.keys.filter((k) => set.has(k)).length;
  if (held === 0) return 'none';
  if (held === row.keys.length || MATRIX_ANY_OF_ROWS.includes(row.label)) return 'all';
  return 'some';
}

export type RoleDto = {
  id: string;
  key: string;
  name: string;
  shortName: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
  isMine: boolean;
};

export type RolesResponse = {
  roles: RoleDto[];
  matrix: { label: string; keys: string[]; cells: Record<string, MatrixCellState> }[];
  groups: { group: string; items: { key: string; label: string; minPlan: 'GROWTH' | 'ENTERPRISE' | null; locked: boolean; requires: string[]; highRisk: boolean }[] }[];
  plan: PlanCode;
};

export type RoleChangeResult = { role: RoleDto; added: string[]; removed: string[] };

/**
 * Per-role editor group toggle: whether every togglable key of the group is on (→ "Turn all off")
 * and which keys the click changes. Plan-locked keys the role doesn't hold can't be turned on, and
 * an admin's own Roles & access is never part of a "Turn all off".
 */
export function groupBulkKeys(
  role: Pick<RoleDto, 'permissions' | 'isMine'>,
  items: readonly { key: string; locked: boolean }[],
): { allOn: boolean; keys: string[] } {
  const held = new Set(role.permissions);
  const togglable = items.filter((i) => !i.locked || held.has(i.key));
  const allOn = togglable.length > 0 && togglable.every((i) => held.has(i.key));
  const keys = allOn
    ? togglable.filter((i) => !(i.key === 'roles.manage' && role.isMine)).map((i) => i.key)
    : items.filter((i) => !i.locked && !held.has(i.key)).map((i) => i.key);
  return { allOn, keys };
}

export type RoleMemberDto = {
  userId: string;
  name: string;
  email: string;
  empCode: string | null;
  department: string | null;
  status: string;
  /** When the person was moved into this role (last `rbac.member.added`), else when their login was created. */
  since: string;
  assignedBy: string | null;
};

/** Toast copy for dependency auto-enables: "Also enabled: People › View compensation". */
export function alsoEnabledCopy(added: readonly string[], toggled: readonly string[]): string | null {
  const order = Object.keys(PERMISSIONS);
  const extra = added.filter((k) => !toggled.includes(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (!extra.length) return null;
  const defs = PERMISSIONS as Record<string, { label: string; group: string }>;
  return `Also enabled: ${extra.map((k) => (defs[k] ? `${defs[k]!.group} › ${defs[k]!.label}` : k)).join(', ')}`;
}

/** Mobile access is meant for top-level roles only (wireframe note). */
export const TOP_LEVEL_ROLE_KEYS = ['hr', 'admin'] as const;

// ── Alerts (core /notifications, rendered by the platform Alerts screen) ──────

export const ALERT_TABS = ['all', 'unread', 'approvals', 'reminders', 'other'] as const;
export type AlertTab = (typeof ALERT_TABS)[number];
export type AlertCategory = 'approval' | 'reminder' | 'info';

/** Buckets free-form notification types for the Alerts tabs. Every category has a tab (`info` → "Other"), so the tab counts always add up to "All". */
export function alertCategory(type: string, link?: string | null, title?: string | null): AlertCategory {
  const t = type.toLowerCase();
  const ttl = (title ?? '').toLowerCase();
  if ((link ?? '').startsWith('/approvals') || /approv|request|submitted|claim|pending|awaiting_decision/.test(t) || /awaiting your (approval|decision)|needs your approval/.test(ttl)) return 'approval';
  if (/remind|due|acknowledg|birthday|anniversar|expir|incomplete|missing|missed|renewal|timesheet/.test(t) || /^(reminder|acknowledge|birthday)|awaiting your submission|due (today|tomorrow)|missed punch/.test(ttl)) return 'reminder';
  return 'info';
}

/** "Today" / "Yesterday" / "26 Sep" / "26 Sep 2025" — business days in IST. */
export function alertWhenLabel(at: Date | string, now: Date = new Date()): string {
  const d = new Date(at);
  const key = istDateKey(d);
  if (key === istDateKey(now)) return 'Today';
  if (key === istDateKey(new Date(now.getTime() - 86_400_000))) return 'Yesterday';
  // Anything else — including a future date such as an upcoming birthday — shows the date.
  // Built from the IST date key so every runtime prints "Sep" (some ICU builds say "Sept").
  const [y, m, day] = key.split('-');
  const label = `${Number(day)} ${MONTH_SHORT[Number(m) - 1]}`;
  return y === istDateKey(now).slice(0, 4) ? label : `${label} ${y}`;
}
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "29 Sep 2026" (IST business day) — independent of the runtime's ICU month names ("Sept"). */
export function dayMonthYear(at: Date | string): string {
  const [y, m, d] = istDateKey(new Date(at)).split('-');
  return `${Number(d)} ${MONTH_SHORT[Number(m) - 1]} ${y}`;
}

export type AlertDto = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  fromLabel: string;
  readAt: string | null;
  createdAt: string;
  when?: string;
};
/** GET /notifications?tab=&before=<cursor>&limit= — newest first; pass `nextCursor` back as `before` for the next page. The server filters by tab, so every tab pages through all of the user's alerts, not just the loaded ones. */
export const alertsQuery = z.object({
  tab: z.enum(ALERT_TABS).default('all'),
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AlertPage = { items: AlertDto[]; nextCursor: string | null };
/** GET /notifications/tab-counts — totals over all of the user's alerts (same numbers as the header badge), one per tab. */
export type AlertCounts = Record<AlertTab, number>;
/** The category a tab shows; `all` / `unread` are not category filters. */
export const ALERT_TAB_CATEGORY: Partial<Record<AlertTab, AlertCategory>> = { approvals: 'approval', reminders: 'reminder', other: 'info' };

// ── Global search (core /search, rendered by the platform header component) ──

export type SearchGroupDto = { type: string; hits: { type: string; id: string; title: string; subtitle?: string; link: string }[] };

const SEARCH_TYPE_LABELS: Record<string, string> = {
  people: 'People',
  tasks: 'Tasks',
  projects: 'Projects',
  documents: 'Documents',
  notices: 'Notices & posts',
  tickets: 'Tickets',
  candidates: 'Candidates',
  payslips: 'Payslips',
  goto: 'Go to',
};
/**
 * Display order of result groups in the header dropdown (spec M8): People, Tasks, Documents, Projects,
 * Notices & posts, Tickets, Candidates; other domains' types follow alphabetically; "Go to" is last.
 */
export const SEARCH_TYPE_ORDER = ['people', 'tasks', 'documents', 'projects', 'notices', 'tickets', 'candidates', 'payslips'];

export function searchTypeLabel(type: string): string {
  const k = type.toLowerCase();
  return SEARCH_TYPE_LABELS[k] ?? type.charAt(0).toUpperCase() + type.slice(1).replace(/[-_]/g, ' ');
}

export function sortSearchGroups<T extends { type: string }>(groups: T[]): T[] {
  const rank = (t: string) => {
    const k = t.toLowerCase();
    if (k === 'goto') return SEARCH_TYPE_ORDER.length + 1;
    const i = SEARCH_TYPE_ORDER.indexOf(k);
    return i === -1 ? SEARCH_TYPE_ORDER.length : i;
  };
  return [...groups].sort((a, b) => rank(a.type) - rank(b.type) || a.type.localeCompare(b.type));
}

/** "Go to" results: sidebar screens the user can open whose label matches every word of the query. */
export function navMatches(q: string, granted: ReadonlySet<string>, limit = 5): { id: string; label: string; path: string; group: string }[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out: { id: string; label: string; path: string; group: string }[] = [];
  for (const g of NAV) {
    for (const it of g.items) {
      if (!canSee(it, granted)) continue;
      const hay = `${it.label} ${g.group}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) out.push({ id: it.id, label: it.label, path: it.path, group: g.group });
    }
  }
  // Label-prefix matches first ("rol" → Roles & access before Payroll).
  out.sort((a, b) => Number(!a.label.toLowerCase().startsWith(words[0]!)) - Number(!b.label.toLowerCase().startsWith(words[0]!)));
  return out.slice(0, limit);
}

// ── Audit log ───────────────────────────────────────────────────────────────

export const AUDIT_TABS = ['all', 'security', 'access', 'platform'] as const;
export const AUDIT_RESULTS = ['success', 'denied', 'failure'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];
export const auditQuerySchema = paginationQuery.extend({
  tab: z.enum(AUDIT_TABS).default('all'),
  actor: z.string().optional(),
  action: z.string().optional(),
  module: z.string().regex(/^[a-zA-Z0-9_-]+$/).optional(),
  result: z.enum(AUDIT_RESULTS).optional(),
  entity: z.string().optional(),
  entityId: z.string().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

/** Result column: denials (RBAC, blocked punches, rejected syncs) and failures (failed sign-ins, errors). */
export function auditResultOf(action: string): AuditResult {
  const a = action.toLowerCase();
  if (/(^|\.)(denied|blocked|forbidden)$/.test(a) || a === 'punch.rejected' || a === 'tracker.sync.rejected') return 'denied';
  if (/fail|error/.test(a)) return 'failure';
  return 'success';
}

export type AuditRowDto = {
  id: string;
  createdAt: string;
  actorUserId: string | null;
  actorName: string;
  action: string;
  module: string;
  entity: string;
  entityId: string | null;
  summary: string;
  ip: string | null;
  meta: unknown;
  platform: boolean;
  result: AuditResult;
};

export type AuditFacets = { actors: { value: string; label: string }[]; entities: string[]; modules: string[] };

export type AuditChangeRow = { field: string; before: string; after: string };

/**
 * Before/after pairs for the audit drawer, from whichever shape the producer used:
 * `{from, to}`, `{before: {…}, after: {…}}` or `{changes: {field: {from, to} | [before, after] | "[redacted]"}}`.
 * A bare value under `changes` (e.g. a redacted field) shows as changed with no before value.
 */
export function auditChangeRows(meta: unknown): AuditChangeRow[] {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const fmt = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const m = obj(meta);
  if (!m) return [];
  const rows: AuditChangeRow[] = [];
  if ('from' in m || 'to' in m) rows.push({ field: 'Change', before: fmt(m.from), after: fmt(m.to) });
  const b = obj(m.before);
  const a = obj(m.after);
  if (b || a) for (const k of new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])) rows.push({ field: k, before: fmt(b?.[k]), after: fmt(a?.[k]) });
  const ch = obj(m.changes);
  if (ch) {
    for (const [k, v] of Object.entries(ch)) {
      const pair = obj(v);
      if (Array.isArray(v) && v.length === 2) rows.push({ field: k, before: fmt(v[0]), after: fmt(v[1]) });
      else if (pair && ('from' in pair || 'to' in pair)) rows.push({ field: k, before: fmt(pair.from), after: fmt(pair.to) });
      else rows.push({ field: k, before: '—', after: fmt(v) });
    }
  }
  return rows;
}

// ── Subscription & billing ─────────────────────────────────────────────────

export const quoteSchema = z.object({
  planCode: z.literal('GROWTH'),
  cycle: z.enum(BILLING_CYCLES),
  quantity: z.coerce.number().int().min(FREE_SEATS + 1, 'Growth needs at least 11 seats').max(100000),
});
export type QuoteInput = z.infer<typeof quoteSchema>;
export const checkoutSchema = quoteSchema;
export type CheckoutInput = QuoteInput;

export const seatsSchema = z.object({ quantity: z.coerce.number().int().min(1).max(100000) });
export type SeatsInput = z.infer<typeof seatsSchema>;
export const promoSchema = z.object({ code: z.string().trim().min(2, 'Enter a promo code').max(40).transform((s) => s.toUpperCase()) });
export type PromoInput = z.infer<typeof promoSchema>;
export const contactSalesSchema = z.object({
  name: z.string().trim().min(2, 'Name is required'),
  email: z.string().trim().email('Enter a valid email'),
  phone: z.string().trim().max(20).nullish(),
  seats: z.coerce.number().int().min(1).nullish(),
  message: z.string().trim().max(2000).nullish(),
});
export type ContactSalesInput = z.infer<typeof contactSalesSchema>;
export const confirmPaymentSchema = z.object({ outcome: z.enum(['success', 'fail']) });
export type ConfirmPaymentInput = z.infer<typeof confirmPaymentSchema>;

/** GST state codes → names (place of supply on Lexisora's SaaS invoices). */
export const GST_STATE_NAMES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const blankToNull = (v: string | null | undefined) => (v ? v : null);

/** Billing details printed on SaaS invoices (legal name, GSTIN, place of supply). */
export const billingProfileSchema = z
  .object({
    legalName: z.string().trim().min(2, 'Legal name is required').max(160),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .nullish()
      .transform(blankToNull)
      .refine((v) => v === null || GSTIN_RE.test(v), 'Enter a valid 15-character GSTIN'),
    stateCode: z.string().refine((c) => c in GST_STATE_NAMES, 'Pick a state'),
    address: z.string().trim().max(300).nullish().transform(blankToNull),
  })
  .refine((v) => !v.gstin || v.gstin.slice(0, 2) === v.stateCode, { path: ['gstin'], message: 'The GSTIN’s state code doesn’t match the state' });
export type BillingProfileInput = z.infer<typeof billingProfileSchema>;

export type QuoteLine = { kind: 'SEATS' | 'PRORATION' | 'DISCOUNT'; description: string; quantity: number; unitPaise: number; amountPaise: number };
export type QuoteDto = {
  lines: QuoteLine[];
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  placeOfSupply: string;
  periodStart: string;
  periodEnd: string;
  promo: string | null;
};

export type BillingOverview = {
  tenantName: string;
  planCode: PlanCode;
  planName: string;
  cycle: BillingCycleKey | null;
  status: string;
  quantity: number;
  seatsUsed: number;
  freeSeats: number;
  prices: Record<BillingCycleKey, number>;
  savingsPct: number;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  pendingChange: { quantity?: number; cycle?: BillingCycleKey } | null;
  pastDueSince: string | null;
  graceEndsAt: string | null;
  promo: { code: string; description: string } | null;
  gateway: 'MOCK' | 'RAZORPAY';
  billingState: string | null;
  /** The issued / overdue invoice the "Pay now" banner settles. */
  dueInvoice: { id: string; number: string | null; totalPaise: number } | null;
  profile: { legalName: string | null; gstin: string | null; stateCode: string | null; stateName: string | null; address: string | null };
};

export type SeatQuoteDto = { quantity: number; addedSeats: number; amountPaise: number; totalPaise: number; remainingDays: number; totalDays: number };

export type SaasInvoiceDto = {
  id: string;
  number: string | null;
  issueDate: string | null;
  periodStart: string;
  periodEnd: string;
  description: string;
  amountPaise: number;
  gstPaise: number;
  totalPaise: number;
  status: string;
};

export type CheckoutDto = {
  orderId: string;
  gateway: 'MOCK' | 'RAZORPAY';
  amountPaise: number;
  checkoutPath: string;
  keyId?: string;
};

export type SeatChangeResult = { checkout?: CheckoutDto; scheduled?: { quantity: number; effective: string | null }; message: string };

export type CheckoutDetailDto = {
  orderId: string;
  status: string;
  gateway: string;
  amountPaise: number;
  tenantName: string;
  description: string;
  quote: QuoteDto;
};

export type PlanCardCode = 'FREE' | 'GROWTH' | 'ENTERPRISE';
export type PlanCta = { label: string; action: 'none' | 'checkout' | 'downgrade' | 'cancel-downgrade' | 'contact'; disabled: boolean; current: boolean };

/** Plan-card buttons by current plan (spec M10 table). */
export function planCtas(current: PlanCode, cancelAtPeriodEnd = false): Record<PlanCardCode, PlanCta> {
  const contact: PlanCta = { label: 'Contact sales', action: 'contact', disabled: false, current: false };
  if (current === 'ENTERPRISE' || current === 'INTERNAL') {
    return {
      FREE: { label: 'Downgrade', action: 'none', disabled: true, current: false },
      GROWTH: { label: 'Billed by contract', action: 'none', disabled: true, current: false },
      ENTERPRISE: { label: 'Current plan', action: 'none', disabled: true, current: true },
    };
  }
  if (current === 'GROWTH') {
    return {
      FREE: cancelAtPeriodEnd
        ? { label: 'Cancel downgrade', action: 'cancel-downgrade', disabled: false, current: false }
        : { label: 'Downgrade', action: 'downgrade', disabled: false, current: false },
      GROWTH: { label: 'Current plan · renew', action: 'checkout', disabled: false, current: true },
      ENTERPRISE: contact,
    };
  }
  return {
    FREE: { label: 'Current plan', action: 'none', disabled: true, current: true },
    GROWTH: { label: 'Upgrade', action: 'checkout', disabled: false, current: false },
    ENTERPRISE: contact,
  };
}

/** "13 of 50 seats used · first 10 users are free on every plan." */
export function seatUsageCopy(used: number, quantity: number): string {
  return `${used} of ${quantity} seats used · first ${FREE_SEATS} users are free on every plan.`;
}

// ── Branding ────────────────────────────────────────────────────────────────

/** Login domains live under this root ("acme" → "acme.hrms.app"). */
export const ROOT_DOMAIN = 'hrms.app';

/** "Acme" → "acme.hrms.app"; full host names pass through lower-cased (scheme/path stripped). */
export function normalizeLoginDomain(v: string): string {
  const s = v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  return s.includes('.') ? s : `${s}.${ROOT_DOMAIN}`;
}

/** The workspace slug of a login domain under the root ("acme.hrms.app" → "acme"), else null (custom domain). */
export function slugOfDomain(domain: string): string | null {
  const suffix = `.${ROOT_DOMAIN}`;
  if (!domain.endsWith(suffix)) return null;
  const label = domain.slice(0, -suffix.length);
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? label : null;
}

/** Workspace names nobody may claim. */
export const RESERVED_SLUGS = ['www', 'api', 'app', 'admin', 'console', 'mail', 'smtp', 'support', 'status', 'help', 'docs', 'billing', 'edge', 'static', 'cdn'];

/**
 * Font pairings for the whole app (heading + body). "Lexisora classic" is the built-in pair and
 * the default; a tenant on it stores no font (null).
 */
export const DEFAULT_FONT_KEY = 'classic';
export type FontCategory = 'serif' | 'sans' | 'display';
export const FONT_CATEGORIES: { key: FontCategory; name: string }[] = [
  { key: 'serif', name: 'Serif' },
  { key: 'sans', name: 'Sans' },
  { key: 'display', name: 'Display' },
];
const SERIF = 'Georgia, serif';
const SANS = "'Segoe UI', sans-serif";
/** Keys are stored on the tenant: never rename one, only add. */
export const FONT_PAIRS: { key: string; name: string; tagline: string; category: FontCategory; heading: string; body: string; headingStack: string; bodyStack: string }[] = [
  { key: 'classic', name: 'Lexisora classic', tagline: 'Elegant serif, editorial feel', category: 'serif', heading: 'Cormorant Garamond', body: 'Lora', headingStack: `'Cormorant Garamond', ${SERIF}`, bodyStack: `'Lora', ${SERIF}` },
  { key: 'executive', name: 'Executive', tagline: 'Timeless serif, boardroom polish', category: 'serif', heading: 'Libre Baskerville', body: 'Source Sans 3', headingStack: `'Libre Baskerville', ${SERIF}`, bodyStack: `'Source Sans 3', ${SANS}` },
  { key: 'enterprise', name: 'Enterprise', tagline: 'Engineered and trustworthy', category: 'serif', heading: 'IBM Plex Serif', body: 'IBM Plex Sans', headingStack: `'IBM Plex Serif', ${SERIF}`, bodyStack: `'IBM Plex Sans', ${SANS}` },
  { key: 'publisher', name: 'Publisher', tagline: 'The classic Source pairing', category: 'serif', heading: 'Source Serif 4', body: 'Source Sans 3', headingStack: `'Source Serif 4', ${SERIF}`, bodyStack: `'Source Sans 3', ${SANS}` },
  { key: 'heritage', name: 'Heritage', tagline: 'Old-style serif, established firm', category: 'serif', heading: 'EB Garamond', body: 'Source Sans 3', headingStack: `'EB Garamond', ${SERIF}`, bodyStack: `'Source Sans 3', ${SANS}` },
  { key: 'bookish', name: 'Bookish', tagline: 'Sturdy serif, long-form reading', category: 'serif', heading: 'Merriweather', body: 'Open Sans', headingStack: `'Merriweather', ${SERIF}`, bodyStack: `'Open Sans', ${SANS}` },
  { key: 'saas', name: 'SaaS', tagline: 'Crisp, modern product sans', category: 'sans', heading: 'Plus Jakarta Sans', body: 'Plus Jakarta Sans', headingStack: `'Plus Jakarta Sans', ${SANS}`, bodyStack: `'Plus Jakarta Sans', ${SANS}` },
  { key: 'fintech', name: 'Fintech', tagline: 'Precise, calm and numeric', category: 'sans', heading: 'Manrope', body: 'Inter', headingStack: `'Manrope', ${SANS}`, bodyStack: `'Inter', ${SANS}` },
  { key: 'plex', name: 'Corporate Plex', tagline: 'IBM’s neutral corporate sans', category: 'sans', heading: 'IBM Plex Sans', body: 'IBM Plex Sans', headingStack: `'IBM Plex Sans', ${SANS}`, bodyStack: `'IBM Plex Sans', ${SANS}` },
  { key: 'contemporary', name: 'Contemporary', tagline: 'Clean geometric, approachable', category: 'sans', heading: 'Outfit', body: 'DM Sans', headingStack: `'Outfit', ${SANS}`, bodyStack: `'DM Sans', ${SANS}` },
  { key: 'modern', name: 'Modern', tagline: 'Geometric and confident', category: 'sans', heading: 'Poppins', body: 'Inter', headingStack: `'Poppins', ${SANS}`, bodyStack: `'Inter', ${SANS}` },
  { key: 'clean', name: 'Clean', tagline: 'Neutral UI sans, very readable', category: 'sans', heading: 'Inter', body: 'Inter', headingStack: `'Inter', ${SANS}`, bodyStack: `'Inter', ${SANS}` },
  { key: 'corporate', name: 'Corporate', tagline: 'Strong headings, friendly text', category: 'sans', heading: 'Montserrat', body: 'Open Sans', headingStack: `'Montserrat', ${SANS}`, bodyStack: `'Open Sans', ${SANS}` },
  { key: 'humanist', name: 'Humanist', tagline: 'Elegant light headings', category: 'sans', heading: 'Raleway', body: 'Roboto', headingStack: `'Raleway', ${SANS}`, bodyStack: `'Roboto', ${SANS}` },
  { key: 'friendly', name: 'Friendly', tagline: 'Soft, rounded and warm', category: 'sans', heading: 'Nunito', body: 'Nunito', headingStack: `'Nunito', ${SANS}`, bodyStack: `'Nunito', ${SANS}` },
  { key: 'boutique', name: 'Boutique', tagline: 'Refined high-contrast display', category: 'display', heading: 'DM Serif Display', body: 'DM Sans', headingStack: `'DM Serif Display', ${SERIF}`, bodyStack: `'DM Sans', ${SANS}` },
  { key: 'editorial', name: 'Editorial', tagline: 'High-contrast display serif', category: 'display', heading: 'Playfair Display', body: 'Lato', headingStack: `'Playfair Display', ${SERIF}`, bodyStack: `'Lato', ${SANS}` },
  { key: 'tech', name: 'Tech', tagline: 'Engineered grotesk, product-led', category: 'display', heading: 'Space Grotesk', body: 'IBM Plex Sans', headingStack: `'Space Grotesk', ${SANS}`, bodyStack: `'IBM Plex Sans', ${SANS}` },
];
export const fontPairOf = (key: string | null | undefined) => FONT_PAIRS.find((f) => f.key === key) ?? FONT_PAIRS[0]!;

/**
 * Login page branding (Branding → Login page), separate from the app theme: layout, the two side
 * colours, accents, decoration, its own logo and the words on the brand panel. Served before sign-in
 * by GET /auth/login-branding. A workspace that never set one gets DEFAULT_LOGIN_BRANDING (the
 * Lexisora look).
 */
export const LOGIN_LAYOUTS = [
  { key: 'split', name: 'Split · brand left', tagline: 'Brand panel left, sign-in card right' },
  { key: 'split-reverse', name: 'Split · brand right', tagline: 'Sign-in card left, brand panel right' },
  { key: 'spotlight', name: 'Spotlight', tagline: 'Full-colour backdrop, card in the centre' },
  { key: 'minimal', name: 'Minimal', tagline: 'Light page, logo on a clean card' },
] as const;
export type LoginLayout = (typeof LOGIN_LAYOUTS)[number]['key'];
export const LOGIN_DECORS = [
  { key: 'ribbons', name: 'Ribbons' },
  { key: 'glow', name: 'Glow' },
  { key: 'plain', name: 'Plain' },
] as const;
export type LoginDecor = (typeof LOGIN_DECORS)[number]['key'];
const hexField = z.string().trim().regex(HEX_RE, 'Use a colour like #c62828').transform((s) => s.toLowerCase());
export const loginBrandingSchema = z.object({
  layout: z.enum(['split', 'split-reverse', 'spotlight', 'minimal']),
  /** Brand panel (left side in "Split · brand left"; the backdrop in Spotlight). */
  panelHex: hexField,
  /** The sign-in side's background. */
  backgroundHex: hexField,
  /** Ribbon / glow colours. */
  accentHex: hexField,
  accent2Hex: hexField,
  /** Sign-in button and links. */
  buttonHex: hexField,
  decor: z.enum(['ribbons', 'glow', 'plain']),
  /** Login page logo; null uses the app logo. */
  logoFileId: z.string().nullish(),
  /** Show the logo on a white tile (for logos drawn on a white ground). */
  logoTile: z.boolean(),
  tagline: z.string().trim().max(40, 'Keep the tagline under 40 characters').nullish(),
  headline: z.string().trim().max(90, 'Keep the headline under 90 characters').nullish(),
  lede: z.string().trim().max(240, 'Keep the text under 240 characters').nullish(),
});
export type LoginBranding = z.infer<typeof loginBrandingSchema>;
export const DEFAULT_LOGIN_BRANDING: LoginBranding = {
  layout: 'split',
  panelHex: '#061533',
  backgroundHex: '#eef2fa',
  accentHex: '#2ec4d6',
  accent2Hex: '#e9559b',
  buttonHex: '#0b47a8',
  decor: 'ribbons',
  logoFileId: null,
  logoTile: true,
  tagline: null,
  headline: null,
  lede: null,
};
/** Words on the brand panel when the workspace leaves them blank. */
export const LOGIN_DEFAULT_TEXT = {
  tagline: 'People & Operations Suite',
  headline: 'Attendance, projects, payroll and people in one ledger.',
  lede: 'Sign in to your company workspace. Your role decides which modules you see; the desktop tracker handles punch, breaks and idle time on your laptop.',
} as const;
/** Ready-made login colour sets (Branding → Login page → Colours). */
export const LOGIN_PALETTES: { id: string; name: string; tagline: string; panel: string; background: string; accent: string; accent2: string; button: string }[] = [
  { id: 'lexisora-ribbon', name: 'Lexisora ribbon', tagline: 'Teal & pink on navy', panel: '#061533', background: '#eef2fa', accent: '#2ec4d6', accent2: '#e9559b', button: '#0b47a8' },
  { id: 'gold-ink', name: 'Gold & ink', tagline: 'Brass on charcoal', panel: '#2a2724', background: '#f6f1ea', accent: '#c9a25b', accent2: '#e7c98b', button: '#9a6a24' },
  { id: 'emerald', name: 'Emerald', tagline: 'Mint on deep forest', panel: '#0b2e24', background: '#ecf6f1', accent: '#34d399', accent2: '#a3e635', button: '#047857' },
  { id: 'plum', name: 'Plum', tagline: 'Violet & rose on midnight', panel: '#1e1240', background: '#f2effb', accent: '#a78bfa', accent2: '#f472b6', button: '#6d28d9' },
  { id: 'ocean', name: 'Ocean', tagline: 'Aqua on deep sea', panel: '#082f3a', background: '#eaf5f8', accent: '#22d3ee', accent2: '#5eead4', button: '#0e7490' },
  { id: 'sunset', name: 'Sunset', tagline: 'Coral & amber on wine', panel: '#3b0a24', background: '#fbf0f3', accent: '#fb7185', accent2: '#fbbf24', button: '#be185d' },
  { id: 'graphite', name: 'Graphite', tagline: 'Quiet monochrome', panel: '#111827', background: '#f3f4f6', accent: '#9ca3af', accent2: '#e5e7eb', button: '#1f2937' },
];
/** A stored login design, or the default when it is missing or unreadable. */
export function loginBrandingOf(raw: unknown): LoginBranding {
  const r = loginBrandingSchema.safeParse(raw);
  return r.success ? r.data : DEFAULT_LOGIN_BRANDING;
}
/** Login branding as served before sign-in: what the login page needs, no file ids. */
export type LoginBrandingPublic = {
  productName: string;
  /** Login logo, else the app logo, else null (the page shows the product name). */
  logoUrl: string | null;
  fontKey: string;
  login: Omit<LoginBranding, 'logoFileId'>;
};

export const publishBrandingSchema = z.object({
  presetKey: z.string().nullish(),
  /** Left out keeps the current login design; null resets it to the default. */
  login: loginBrandingSchema.nullish(),
  fontKey: z
    .string()
    .nullish()
    .refine((k) => !k || FONT_PAIRS.some((f) => f.key === k), 'Unknown font'),
  primaryHex: z.string().regex(HEX_RE, 'Use a colour like #c62828'),
  secondaryHex: z.string().regex(HEX_RE, 'Use a colour like #1c1c1c'),
  logoFileId: z.string().nullish(),
  productName: z.string().trim().max(40, 'Keep the product name under 40 characters').nullish(),
  domain: z
    .string()
    .trim()
    .min(2, 'Enter a login domain')
    .transform(normalizeLoginDomain)
    .pipe(z.string().regex(HOST_RE, 'Enter a domain like acme.hrms.app')),
});
export type PublishBrandingInput = z.infer<typeof publishBrandingSchema>;

/** Sidebar text colour on the secondary brand colour: white when it reads at 4.5:1, else ink. */
export function sidebarForeground(secondaryHex: string): string {
  return contrastRatio('#ffffff', secondaryHex) >= 4.5 ? '#ffffff' : '#2d2b2b';
}

/** Inline contrast warnings for the Branding form (WCAG 2.1; publishing is still allowed). */
export function brandContrastWarnings(primaryHex: string, secondaryHex: string, background = '#fbfafa'): string[] {
  if (!HEX_RE.test(primaryHex) || !HEX_RE.test(secondaryHex)) return [];
  const out: string[] = [];
  const onBg = contrastRatio(primaryHex, background);
  if (onBg < 3) out.push(`Primary on background is ${onBg.toFixed(1)}:1; text links will use a darker shade automatically.`);
  const white = contrastRatio('#ffffff', primaryHex);
  if (white < 4.5) out.push(`White text on the primary colour is ${white.toFixed(1)}:1 — filled buttons may be hard to read.`);
  const side = contrastRatio(sidebarForeground(secondaryHex), secondaryHex);
  if (side < 4.5) out.push(`Sidebar text on the secondary colour is ${side.toFixed(1)}:1; pick a darker or lighter secondary.`);
  return out;
}

/** A tenant's saved colour palette (Branding → Brand palette). */
export type BrandPalette = { id: string; name: string; primary: string; secondary: string; isDefault: boolean; tagline?: string };
export const brandPaletteSchema = z.object({
  name: z.string().trim().min(1, 'Give the palette a name').max(40),
  primary: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #c62828'),
  secondary: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1c1c1c'),
});
export type BrandPaletteInput = z.infer<typeof brandPaletteSchema>;
export const brandPalettePatchSchema = brandPaletteSchema.partial();
export type BrandPalettePatch = z.infer<typeof brandPalettePatchSchema>;
/**
 * The built-in brand palettes (fixed: not editable or deletable). "Lexisora original" (cobalt
 * buttons, royal navy sidebar, white background) is always the default; any other look is picked
 * from this list or made with the Custom colours.
 */
export const ORIGINAL_PALETTE_ID = 'lexisora-original';
export const FIXED_PALETTES: { id: string; name: string; primary: string; secondary: string; tagline: string }[] = [
  { id: ORIGINAL_PALETTE_ID, name: 'Lexisora original', primary: '#0047ab', secondary: '#061533', tagline: 'Cobalt & royal navy' },
  { id: 'gold-ink', name: 'Gold & ink', primary: '#9a6a24', secondary: '#2a2724', tagline: 'Warm brass on charcoal' },
  { id: 'emerald-forest', name: 'Emerald & forest', primary: '#047857', secondary: '#0b2e24', tagline: 'Fresh green on deep forest' },
  { id: 'plum-midnight', name: 'Plum & midnight', primary: '#6d28d9', secondary: '#1e1240', tagline: 'Royal violet on midnight' },
  { id: 'ocean-deep', name: 'Ocean & deep sea', primary: '#0e7490', secondary: '#082f3a', tagline: 'Calm teal on deep sea' },
  { id: 'rose-wine', name: 'Rose & wine', primary: '#be185d', secondary: '#3b0a24', tagline: 'Bold rose on wine' },
];
/** The colours every tenant is created with; they show the built-in (original) theme. */
export const STOCK_BRAND = { primary: '#b68235', secondary: '#2d2b2b' } as const;
/** Older palettes, kept only to name published themes in the history. */
export const LEGACY_PALETTES: { id: string; name: string; primary: string; secondary: string }[] = [
  { id: 'lexisora-pink-blue', name: 'Pink & blue', primary: '#d6457a', secondary: '#2f5fb3' },
  { id: 'acme-red-black', name: 'Red & black', primary: '#c62828', secondary: '#1c1c1c' },
];
/** Stock colours count as the original theme. */
export function isOriginalBrand(primary: string, secondary: string): boolean {
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  const o = FIXED_PALETTES[0]!;
  return (p === o.primary && s === o.secondary) || (p === STOCK_BRAND.primary && s === STOCK_BRAND.secondary);
}

export type BrandingDto = {
  presetKey: string | null;
  primaryHex: string;
  secondaryHex: string;
  /** Font pairing key (FONT_PAIRS); always set, "classic" when none was chosen. */
  fontKey: string;
  logoFileId: string | null;
  logoUrl: string | null;
  productName: string | null;
  tenantName: string;
  domain: string;
  version: number | null;
  publishedAt: string | null;
  publishedByName: string | null;
  /** Login page design (defaults when the workspace never set one). */
  login: LoginBranding;
  /** True while the login page shows the default Lexisora design. */
  loginIsDefault: boolean;
  /** The login page's own logo, when one is set (else the app logo is used). */
  loginLogoUrl: string | null;
  locked: boolean;
  planCode: PlanCode;
  versions: {
    id: string;
    version: number;
    status: string;
    presetKey: string | null;
    primaryHex: string;
    secondaryHex: string;
    fontKey: string;
    productName: string | null;
    domain: string;
    publishedAt: string;
    publishedByName: string | null;
    paletteName?: string | null;
    /** Login design of that version (null: the default at the time). */
    login: LoginBranding | null;
    hasLogo: boolean;
  }[];
  /** The workspace's saved palettes, default first. */
  palettes: BrandPalette[];
};

export type DomainCheckDto = { domain: string; available: boolean; message: string };

// ── Tenants (platform operators only) ──────────────────────────────────────

export const createTenantSchema = z
  .object({
    company: z.string().trim().min(2, 'Company name is required').max(120),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .min(2, 'Login domain is required')
      .max(100)
      .transform((v) => v.replace(/^https?:\/\//, '').replace(new RegExp(`\\.${ROOT_DOMAIN.replace('.', '\\.')}$`), ''))
      .pipe(z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Use letters, numbers and hyphens, e.g. nova')),
    planCode: z.enum(['FREE', 'GROWTH', 'ENTERPRISE']),
    cycle: z.enum(BILLING_CYCLES).nullish(),
    seats: z.coerce.number().int().min(1).max(100000).nullish(),
    adminEmail: z.string().trim().toLowerCase().email('Enter the admin’s email'),
    adminName: z.string().trim().max(80).nullish(),
    /** Country the company runs in (India by default). */
    region: z.enum(['IN', 'GB']).default('IN'),
    stateCode: z
      .string()
      .nullish()
      .transform(blankToNull)
      .refine((c) => c === null || c in GST_STATE_NAMES, 'Pick a state'),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .nullish()
      .transform(blankToNull)
      .refine((v) => v === null || GSTIN_RE.test(v), 'Enter a valid 15-character GSTIN'),
  })
  .superRefine((v, ctx) => {
    if (v.planCode !== 'FREE' && (!v.seats || v.seats <= FREE_SEATS)) {
      ctx.addIssue({ code: 'custom', path: ['seats'], message: `Paid plans need at least ${FREE_SEATS + 1} seats` });
    }
  });
export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export const extendGraceSchema = z.object({ days: z.coerce.number().int().min(1).max(30).default(7) });
export type ExtendGraceInput = z.infer<typeof extendGraceSchema>;
export const tenantNoteSchema = z.object({ reason: z.string().trim().max(200).nullish() });
export type TenantNoteInput = z.infer<typeof tenantNoteSchema>;
/** Correct the workspace admin's email while their invite is still pending; a fresh invite goes to the new address. */
export const changeAdminEmailSchema = z.object({ email: z.string().trim().toLowerCase().email('Enter the admin’s email') });
export type ChangeAdminEmailInput = z.infer<typeof changeAdminEmailSchema>;

export const TENANT_TABS = ['all', 'paid', 'free', 'attention'] as const;
export type TenantTab = (typeof TENANT_TABS)[number];
export const tenantsQuerySchema = paginationQuery.extend({ tab: z.enum(TENANT_TABS).default('all') });
export type TenantsQuery = z.infer<typeof tenantsQuerySchema>;

export type TenantRowDto = {
  id: string;
  company: string;
  domain: string;
  planCode: PlanCode;
  planLabel: string;
  /** Wireframe figure: purchased seats on paid plans, users in use on Free / Internal. */
  seats: string;
  seatsUsed: number;
  quantity: number;
  renewal: string;
  status: string;
  statusTone: 'accent' | 'outline' | 'neutral' | 'danger';
  tenantStatus: string;
  isOperator: boolean;
  createdAt: string;
};

export type TenantsResponse = Paginated<TenantRowDto> & {
  kpis: { tenants: number; freeTier: number; seatsBilled: number; seatsDelta: number; mrrPaise: number; mrrDeltaPct: number | null };
  counts: Record<TenantTab, number>;
};

export type TenantDetailDto = TenantRowDto & {
  slug: string;
  stateName: string | null;
  customerSince: string | null;
  adminContacts: { name: string; email: string; status: string }[];
  activeUsers: number;
  subscription: { status: string; cycle: string | null; currentPeriodEnd: string | null; pastDueSince: string | null; graceEndsAt: string | null; collection: string } | null;
  invoices: SaasInvoiceDto[];
  tickets: { id: string; code: string; subject: string; status: string; severity: string }[];
  platformAudit: { id: string; action: string; actorName: string; createdAt: string; summary: string }[];
};

export type ProvisionResultDto = { tenant: TenantRowDto; adminEmail: string; inviteSent: boolean; loginUrl: string };

// ── Data privacy ────────────────────────────────────────────────────────────

export type PrivacyOverview = {
  rows: { data: string; tenantAdmin: string; platformAdmin: string; platformTone: 'accent' | 'neutral'; encryption: string }[];
  controls: { title: string; detail: string }[];
  blockedModels: string[];
  key: { algorithm: string; provider: string; version: string };
  platformAccess: { id: string; action: string; actorName: string; createdAt: string; summary: string }[];
  /** Enterprise-only controls shown disabled with a note. */
  upcoming: { title: string; detail: string }[];
};

// ── Lexisora support ────────────────────────────────────────────────────────

export const SUPPORT_SEVERITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type SupportSeverityKey = (typeof SUPPORT_SEVERITIES)[number];
export const SUPPORT_SEVERITY_LABELS: Record<SupportSeverityKey, string> = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };
export const SUPPORT_CATEGORIES = ['TECHNICAL', 'BILLING', 'ACCOUNT', 'FEATURE_REQUEST'] as const;
export type SupportCategoryKey = (typeof SUPPORT_CATEGORIES)[number];
export const SUPPORT_CATEGORY_LABELS: Record<SupportCategoryKey, string> = { TECHNICAL: 'Technical', BILLING: 'Billing', ACCOUNT: 'Account', FEATURE_REQUEST: 'Feature request' };
export const SUPPORT_STATUSES = ['OPEN', 'ENGINEER_ASSIGNED', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER', 'RESOLVED', 'CLOSED'] as const;
export type SupportStatusKey = (typeof SUPPORT_STATUSES)[number];
export const SUPPORT_STATUS_LABELS: Record<SupportStatusKey, string> = {
  OPEN: 'Open',
  ENGINEER_ASSIGNED: 'Engineer assigned',
  IN_PROGRESS: 'In progress',
  WAITING_ON_CUSTOMER: 'Waiting on you',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};
/** Status copy in the Lexisora queue (the customer sees "Waiting on you"). */
export const SUPPORT_STATUS_LABELS_PLATFORM: Record<SupportStatusKey, string> = { ...SUPPORT_STATUS_LABELS, WAITING_ON_CUSTOMER: 'Waiting on customer' };
/** Wireframe tones: !Engineer assigned / !In progress / !Waiting on you, ~Resolved, -Closed. */
export function supportStatusTone(s: string): 'accent' | 'outline' | 'neutral' {
  if (s === 'RESOLVED') return 'accent';
  if (s === 'CLOSED') return 'neutral';
  return 'outline';
}

export const createSupportTicketSchema = z.object({
  subject: z.string().trim().min(4, 'Add a short subject').max(160),
  severity: z.enum(SUPPORT_SEVERITIES).default('MEDIUM'),
  category: z.enum(SUPPORT_CATEGORIES).default('TECHNICAL'),
  description: z.string().trim().min(5, 'Describe the problem').max(8000),
});
export type CreateSupportTicketInput = z.infer<typeof createSupportTicketSchema>;

export const supportMessageSchema = z.object({
  body: z.string().trim().min(1, 'Write a reply').max(8000),
  /** Lexisora staff only: a note the customer never sees. */
  internal: z.boolean().optional(),
  /** A platform administrator replying from the Lexisora queue (as support staff). */
  asPlatform: z.boolean().optional(),
});
export type SupportMessageInput = z.infer<typeof supportMessageSchema>;
export const supportUpdateSchema = z.object({
  status: z.enum(SUPPORT_STATUSES).optional(),
  assignToMe: z.boolean().optional(),
});
export type SupportUpdateInput = z.infer<typeof supportUpdateSchema>;
export const supportCsatSchema = z.object({ score: z.coerce.number().int().min(1).max(5) });
export type SupportCsatInput = z.infer<typeof supportCsatSchema>;
export const SUPPORT_TABS = ['open', 'resolved', 'all'] as const;
export type SupportTab = (typeof SUPPORT_TABS)[number];
export const supportQuerySchema = paginationQuery.extend({
  tab: z.enum(SUPPORT_TABS).default('all'),
  scope: z.enum(['tenant', 'all']).default('tenant'),
});
export type SupportQuery = z.infer<typeof supportQuerySchema>;
export const supportViewSchema = z.object({ view: z.enum(['tenant', 'platform']).default('tenant') });

export type SupportTicketRowDto = {
  id: string;
  code: string;
  subject: string;
  severity: SupportSeverityKey;
  category: string;
  status: SupportStatusKey;
  statusLabel: string;
  opened: string;
  createdAt: string;
  tenantId: string;
  tenantName: string | null;
  planAtOpen: string;
  assigneeName: string | null;
  slaDueAt: string;
  slaBreached: boolean;
  /** When Lexisora first replied (the SLA clock stops); null while awaiting a first response. */
  firstRespondedAt: string | null;
};

export type SupportListResponse = Paginated<SupportTicketRowDto> & {
  counts: Record<SupportTab, number>;
  isPlatformAdmin: boolean;
  /** "High-severity requests get a first response within 4 business hours on Growth." */
  slaHint: string;
};

export type SupportTicketDetailDto = SupportTicketRowDto & {
  description: string;
  openedByName: string;
  openedByEmail: string;
  resolvedAt: string | null;
  csat: number | null;
  canReopen: boolean;
  canResolve: boolean;
  canRate: boolean;
  isPlatformView: boolean;
  messages: { id: string; authorType: string; authorName: string; body: string; internal: boolean; createdAt: string }[];
};
