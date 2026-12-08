import { z } from 'zod';

/**
 * Integration centre: which outside systems are connected, what failed, and outgoing Slack /
 * Microsoft Teams / webhook notifications. Statuses are read from real configuration and real
 * deliveries; nothing is shown as connected unless it is (no simulated HMRC or bank links).
 */

/** WHATWG URL (Node and browsers); typed here because this package builds without DOM types. */
type ParsedUrl = { protocol: string; username: string; password: string; hostname: string; pathname: string; search: string };
const parseUrl = (raw: string): ParsedUrl => new ((globalThis as unknown as { URL: new (s: string) => ParsedUrl }).URL)(raw);

export type IntegrationState = 'connected' | 'attention' | 'not_connected' | 'not_available';
export const INTEGRATION_STATE_LABELS: Record<IntegrationState, string> = {
  connected: 'Connected',
  attention: 'Needs attention',
  not_connected: 'Not set up',
  not_available: 'Not available yet',
};

export type IntegrationStatus = {
  key: string;
  label: string;
  category: 'Communication' | 'Time & devices' | 'Work' | 'Finance & payroll' | 'Government' | 'AI';
  state: IntegrationState;
  detail: string;
  /** Where it is set up in the app, if anywhere. */
  link?: string;
  lastActivityAt?: string | null;
};

export type IntegrationLogRow = {
  id: string;
  integration: string;
  action: string;
  status: 'SUCCESS' | 'FAILED';
  message: string;
  retryable: boolean;
  attempts: number;
  resolvedAt: string | null;
  resolvedByName: string | null;
  createdAt: string;
};

export type IntegrationsDto = {
  integrations: IntegrationStatus[];
  /** Unresolved failures in the last 30 days. */
  openFailures: number;
};

// ── Outgoing webhooks ─────────────────────────────────────────────────────────

export const WEBHOOK_KINDS = ['SLACK', 'TEAMS', 'GENERIC'] as const;
export type WebhookKind = (typeof WEBHOOK_KINDS)[number];
export const WEBHOOK_KIND_LABELS: Record<WebhookKind, string> = { SLACK: 'Slack', TEAMS: 'Microsoft Teams', GENERIC: 'Other (HTTPS webhook)' };

/**
 * Events that can be sent out. Messages are deliberately short and impersonal: approvals say
 * "waiting" without names or reasons, payroll never carries amounts, and only celebrations
 * (welcome, kudos, employee of the month) name a person.
 */
export const WEBHOOK_EVENTS = {
  'employee.welcome': { label: 'New joiner finished onboarding (welcome message)', namesPerson: true },
  'kudos.given': { label: 'Kudos given', namesPerson: true },
  'eotm.announced': { label: 'Employee of the Month announced', namesPerson: true },
  'policy.published': { label: 'Policy published or updated', namesPerson: false },
  'notice.published': { label: 'Notice published', namesPerson: false },
  'leave.requested': { label: 'Time-off request waiting (no names or reasons)', namesPerson: false },
  'payroll.finalized': { label: 'Payroll finalised (no amounts)', namesPerson: false },
  'ticket.escalated': { label: 'Helpdesk ticket escalated', namesPerson: false },
} as const;
export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_KEYS = Object.keys(WEBHOOK_EVENTS) as WebhookEvent[];

export const createWebhookSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(WEBHOOK_KINDS),
  url: z.string().trim().url().max(1000),
  events: z.array(z.enum(WEBHOOK_EVENT_KEYS as [WebhookEvent, ...WebhookEvent[]])).min(1),
  /** GENERIC only: signing secret; generated when left empty. */
  secret: z.string().trim().min(16).max(200).optional(),
});
export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export const updateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  events: z.array(z.enum(WEBHOOK_EVENT_KEYS as [WebhookEvent, ...WebhookEvent[]])).min(1).optional(),
  active: z.boolean().optional(),
});
export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>;

export type WebhookDto = {
  id: string;
  name: string;
  kind: WebhookKind;
  urlHint: string;
  events: WebhookEvent[];
  active: boolean;
  lastStatus: string | null;
  lastAt: string | null;
  failCount: number;
  createdByName: string | null;
  createdAt: string;
};

/** Shown once, when a GENERIC webhook is created, so the receiver can verify signatures. */
export type WebhookCreatedDto = WebhookDto & { secret: string | null };

/**
 * Pure: why this URL can't be used for this kind (null = fine). HTTPS only; Slack and Teams URLs
 * must be on their own webhook hosts; private and local addresses are refused (the server also
 * re-checks the resolved address before every send).
 */
export function webhookUrlError(kind: WebhookKind, raw: string): string | null {
  let u: ParsedUrl;
  try {
    u = parseUrl(raw);
  } catch {
    return 'Enter a full web address starting with https://';
  }
  if (u.protocol !== 'https:') return 'The address must start with https://';
  if (u.username || u.password) return 'The address must not contain a user name or password';
  const host = u.hostname.toLowerCase();
  if (isPrivateHost(host)) return 'Local and private network addresses are not allowed';
  if (kind === 'SLACK' && host !== 'hooks.slack.com') return 'A Slack incoming-webhook address starts with https://hooks.slack.com/';
  if (kind === 'TEAMS' && !/(\.webhook\.office\.com|\.logic\.azure\.com|\.powerplatform\.com|\.powerautomate\.com)$/.test(host)) {
    return 'Use the address from a Teams "Workflows" webhook (…logic.azure.com, …powerplatform.com or …webhook.office.com)';
  }
  return null;
}

/** Pure: a hostname or IP literal that points at this machine or a private network. */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  return isPrivateIp(h);
}

/** Pure: IPv4 / IPv6 literal in a loopback, private, link-local, CGNAT or unspecified range. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (!ip.includes(':')) return false;
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1') return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]!);
  return /^(fc|fd|fe8|fe9|fea|feb)/.test(v6);
}

/** Pure: "…/T0/B0/xyz9" style hint so the full secret URL is never shown again. */
export function webhookUrlHint(raw: string): string {
  try {
    const u = parseUrl(raw);
    const tail = `${u.pathname}${u.search}`;
    return `${u.hostname}/…${tail.slice(-6)}`;
  } catch {
    return '…';
  }
}

export type WebhookMessage = { event: WebhookEvent | 'test'; text: string; link?: string; data: Record<string, string | number | null> };

/** Pure: the request body for each kind. */
export function webhookBody(kind: WebhookKind, m: WebhookMessage, occurredAt: string): unknown {
  const text = m.link ? `${m.text}\n${m.link}` : m.text;
  if (kind === 'SLACK') return { text };
  if (kind === 'TEAMS') {
    return {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [{ type: 'TextBlock', text: m.text, wrap: true }],
            ...(m.link ? { actions: [{ type: 'Action.OpenUrl', title: 'Open in Lexisora', url: m.link }] } : {}),
          },
        },
      ],
    };
  }
  return { event: m.event, occurredAt, text: m.text, link: m.link ?? null, data: m.data };
}
