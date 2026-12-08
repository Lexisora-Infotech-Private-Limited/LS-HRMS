import { Body, Controller, Delete, Get, Injectable, Logger, OnModuleInit, Param, Patch, Post, Query } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { createHmac, randomBytes } from 'node:crypto';
import {
  createWebhookSchema,
  isPrivateIp,
  updateWebhookSchema,
  webhookBody,
  webhookUrlError,
  webhookUrlHint,
  WEBHOOK_EVENT_KEYS,
  type CreateWebhookInput,
  type IntegrationLogRow,
  type IntegrationsDto,
  type IntegrationStatus,
  type UpdateWebhookInput,
  type WebhookCreatedDto,
  type WebhookDto,
  type WebhookEvent,
  type WebhookKind,
  type WebhookMessage,
} from '@lexisora/shared';
import { env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { getContext, requireContext } from '../context/request-context';
import { RequirePerm } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { AppError, notFound } from '../http/errors';
import { CryptoService } from '../crypto/crypto.service';
import { JobsService } from '../jobs/jobs.service';
import { MailService } from '../mail/mail.service';
import { EventsService } from '../registry/events.service';
import { currentRegion } from '../region/region-cache';
import { SettingsService } from '../settings/settings.service';

/**
 * Background jobs that are safe to run again by hand: they rebuild derived data from the source
 * records and change nothing that was final. Payroll jobs are NOT here: a payroll run is re-run
 * from the Payroll screen, where its locks and history rules apply.
 */
export const SAFE_RETRY_JOBS = new Set(['time.recomputeRange', 'time.rebuildTimesheets', 'people.idcards.generate', 'workplace.certificate.render']);
const JOB_LABELS: Record<string, string> = {
  'time.recomputeRange': 'Recalculate attendance',
  'time.rebuildTimesheets': 'Rebuild timesheets',
  'people.idcards.generate': 'Generate ID cards',
  'workplace.certificate.render': 'Render certificate',
  'payroll.generatePayslips': 'Generate payslips',
};
/** Pause a webhook after this many failed sends in a row (the admin is told on the page). */
export const WEBHOOK_PAUSE_AFTER = 20;

// ── Status registry ──────────────────────────────────────────────────────────

export type IntegrationStatusProvider = () => Promise<IntegrationStatus | IntegrationStatus[] | null>;

/** Domains register how their own connections are doing (GitLab, biometric devices, payments…). */
@Injectable()
export class IntegrationRegistry {
  private readonly log = new Logger('Integrations');
  private readonly providers: IntegrationStatusProvider[] = [];
  register(p: IntegrationStatusProvider) {
    this.providers.push(p);
  }
  async all(): Promise<IntegrationStatus[]> {
    const out = await Promise.all(
      this.providers.map((p) =>
        p().catch((e) => {
          this.log.warn(`status provider failed: ${(e as Error).message}`);
          return null;
        }),
      ),
    );
    return out.flatMap((x) => (x ? (Array.isArray(x) ? x : [x]) : []));
  }
}

// ── Log ─────────────────────────────────────────────────────────────────────

type LogEntry = {
  tenantId?: string;
  integration: string;
  action: string;
  status: 'SUCCESS' | 'FAILED';
  message: string;
  retryData?: Record<string, unknown> | null;
  retryable?: boolean;
  attempts?: number;
  webhookId?: string | null;
};

@Injectable()
export class IntegrationLogService {
  private readonly log = new Logger('IntegrationLog');
  constructor(private readonly prisma: PrismaService) {}

  /** Never throws: logging a failure must not cause another one. */
  async record(e: LogEntry): Promise<void> {
    const tenantId = e.tenantId ?? getContext()?.tenantId;
    if (!tenantId) return;
    try {
      await this.prisma.raw.integrationLog.create({
        data: {
          tenantId,
          integration: e.integration,
          action: e.action,
          status: e.status,
          message: e.message.slice(0, 500),
          retryData: (e.retryData ?? undefined) as any,
          retryable: e.retryable ?? false,
          attempts: e.attempts ?? 1,
          webhookId: e.webhookId ?? null,
        },
      });
    } catch (err) {
      this.log.warn(`could not record ${e.integration}/${e.action}: ${(err as Error).message}`);
    }
  }

  async list(q: { status?: string; integration?: string }): Promise<IntegrationLogRow[]> {
    const where: Record<string, unknown> = {};
    if (q.status === 'open') Object.assign(where, { status: 'FAILED', resolvedAt: null });
    else if (q.status === 'FAILED' || q.status === 'SUCCESS') where.status = q.status;
    if (q.integration) where.integration = q.integration;
    const rows = await this.prisma.integrationLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map((r) => ({
      id: r.id,
      integration: r.integration,
      action: r.integration === 'job' ? (JOB_LABELS[r.action] ?? r.action) : r.action,
      status: r.status as IntegrationLogRow['status'],
      message: r.message,
      retryable: r.retryable && !r.resolvedAt,
      attempts: r.attempts,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedByName: r.resolvedByName,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async openFailures(): Promise<number> {
    return this.prisma.integrationLog.count({ where: { status: 'FAILED', resolvedAt: null, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } });
  }

  async find(id: string) {
    const r = await this.prisma.integrationLog.findFirst({ where: { id } });
    if (!r) throw notFound('Log entry');
    return r;
  }

  async markResolved(id: string, note?: string) {
    const ctx = requireContext();
    await this.prisma.integrationLog.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedByName: note ?? ctx.userName ?? null } });
  }
}

// ── Webhooks ────────────────────────────────────────────────────────────────

type HookRow = { id: string; tenantId: string; name: string; kind: string; urlEnc: string; urlHint: string; secretEnc: string | null; events: string[]; active: boolean; lastStatus: string | null; lastAt: Date | null; failCount: number; createdByName: string | null; createdAt: Date };

/** Resolve the host and refuse private / local addresses (checked again on every send). */
export async function assertPublicUrl(raw: string, resolve: (h: string) => Promise<{ address: string }[]> = (h) => lookup(h, { all: true })): Promise<void> {
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
  const addrs = await resolve(host).catch(() => {
    throw new AppError(400, 'WEBHOOK_DNS', `Could not find ${host}. Check the address.`);
  });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new AppError(400, 'WEBHOOK_PRIVATE', 'That address points to a private or local network, which is not allowed.');
}

export function signBody(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

@Injectable()
export class WebhookService implements OnModuleInit {
  private readonly log = new Logger('Webhooks');
  /** DNS lookup used by the private-address check (replaced in tests). */
  resolveHost: (h: string) => Promise<{ address: string }[]> = (h) => lookup(h, { all: true });
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly logs: IntegrationLogService,
    private readonly events: EventsService,
  ) {}

  onModuleInit() {
    const link = (p: string) => `${env.WEB_ORIGIN.replace(/\/+$/, '')}${p}`;
    const name = async (employeeId: unknown) => {
      if (typeof employeeId !== 'string') return null;
      const e = await this.prisma.employee.findFirst({ where: { id: employeeId }, select: { fullName: true } });
      return e?.fullName ?? null;
    };
    this.events.on('onboarding.completed', async (p) => {
      const n = await name(p.employeeId);
      if (n) await this.dispatch('employee.welcome', { event: 'employee.welcome', text: `Please welcome ${n}, who has joined the team.`, link: link('/feed'), data: { employeeId: String(p.employeeId) } });
    });
    this.events.on('kudos.given', async (p) => {
      const n = await name(p.employeeId);
      if (n) await this.dispatch('kudos.given', { event: 'kudos.given', text: `${n} received kudos${p.badge ? `: ${String(p.badge)}` : ''}.`, link: link('/kudos'), data: { kudosId: String(p.kudosId ?? '') } });
    });
    this.events.on('eotm.announced', async (p) => {
      const n = await name(p.employeeId);
      if (n) await this.dispatch('eotm.announced', { event: 'eotm.announced', text: `${n} is Employee of the Month${p.month ? ` for ${String(p.month)}` : ''}.`, link: link('/kudos'), data: { awardId: String(p.awardId ?? '') } });
    });
    this.events.on('policy.published', (p) =>
      this.dispatch('policy.published', { event: 'policy.published', text: Number(p.version) > 1 ? 'A company policy was updated. Please read the new version.' : 'A new company policy was published. Please read it.', link: link('/policies'), data: { policyId: String(p.policyId ?? '') } }),
    );
    this.events.on('notice.published', (p) => this.dispatch('notice.published', { event: 'notice.published', text: 'A new notice was posted on the notice board.', link: link('/notices'), data: { noticeId: String(p.noticeId ?? '') } }));
    this.events.on('leave.requested', (p) => this.dispatch('leave.requested', { event: 'leave.requested', text: 'A time-off request is waiting for approval.', link: link('/inbox'), data: { requestId: String(p.requestId ?? '') } }));
    this.events.on('payroll.finalized', (p) =>
      this.dispatch('payroll.finalized', { event: 'payroll.finalized', text: `Payroll for ${String(p.period ?? 'the month')} has been finalised. Payslips are being published.`, link: link('/payslips'), data: { period: String(p.period ?? '') } }),
    );
    this.events.on('ticket.escalated', (p) => this.dispatch('ticket.escalated', { event: 'ticket.escalated', text: `A helpdesk ticket was escalated${p.level ? ` to level ${String(p.level)}` : ''}.`, link: link('/helpdesk'), data: { ticketId: String(p.ticketId ?? '') } }));
  }

  private dto(r: HookRow): WebhookDto {
    return {
      id: r.id,
      name: r.name,
      kind: r.kind as WebhookKind,
      urlHint: r.urlHint,
      events: r.events.filter((e): e is WebhookEvent => (WEBHOOK_EVENT_KEYS as string[]).includes(e)),
      active: r.active,
      lastStatus: r.lastStatus,
      lastAt: r.lastAt?.toISOString() ?? null,
      failCount: r.failCount,
      createdByName: r.createdByName,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async list(): Promise<WebhookDto[]> {
    const rows = (await this.prisma.outboundWebhook.findMany({ orderBy: { createdAt: 'asc' } })) as HookRow[];
    return rows.map((r) => this.dto(r));
  }

  async create(i: CreateWebhookInput): Promise<WebhookCreatedDto> {
    const err = webhookUrlError(i.kind, i.url);
    if (err) throw new AppError(400, 'WEBHOOK_URL', err);
    await assertPublicUrl(i.url, this.resolveHost);
    const secret = i.kind === 'GENERIC' ? (i.secret ?? randomBytes(24).toString('base64url')) : null;
    const row = (await this.prisma.outboundWebhook.create({
      data: { name: i.name, kind: i.kind, urlEnc: this.crypto.encrypt(i.url)!, urlHint: webhookUrlHint(i.url), secretEnc: secret ? this.crypto.encrypt(secret) : null, events: i.events, createdByName: requireContext().userName ?? null } as any,
    })) as HookRow;
    return { ...this.dto(row), secret };
  }

  async update(id: string, i: UpdateWebhookInput): Promise<WebhookDto> {
    await this.get(id);
    const data: Record<string, unknown> = {};
    if (i.name !== undefined) data.name = i.name;
    if (i.events !== undefined) data.events = i.events;
    if (i.active !== undefined) Object.assign(data, { active: i.active }, i.active ? { failCount: 0 } : {});
    await this.prisma.outboundWebhook.updateMany({ where: { id }, data });
    return this.dto(await this.get(id));
  }

  async remove(id: string): Promise<void> {
    await this.get(id);
    await this.prisma.outboundWebhook.deleteMany({ where: { id } });
  }

  private async get(id: string): Promise<HookRow> {
    const r = (await this.prisma.outboundWebhook.findFirst({ where: { id } })) as HookRow | null;
    if (!r) throw notFound('Webhook');
    return r;
  }

  /** Send a real test message and report exactly what the receiver answered. */
  async test(id: string): Promise<{ ok: boolean; message: string }> {
    const hook = await this.get(id);
    const res = await this.send(hook, { event: 'test', text: 'Test message from Lexisora HRMS. If you can read this, the connection works.', data: {} });
    return res;
  }

  /** Deliver one event to every active webhook that asked for it (current tenant). */
  async dispatch(event: WebhookEvent, m: WebhookMessage): Promise<void> {
    if (!getContext()) return;
    const hooks = (await this.prisma.outboundWebhook.findMany({ where: { active: true, events: { has: event } } })) as HookRow[];
    for (const h of hooks) await this.send(h, m);
  }

  /** Re-send a failed delivery from the log, exactly as it was. */
  async redeliver(logId: string): Promise<{ ok: boolean; message: string }> {
    const row = await this.logs.find(logId);
    const data = row.retryData as { body?: unknown; event?: string } | null;
    if (!row.webhookId || !data?.body) throw new AppError(400, 'NOT_RETRYABLE', 'This entry cannot be sent again.');
    const hook = await this.get(row.webhookId);
    const res = await this.post(hook, data.event ?? 'retry', data.body);
    await this.after(hook, res, data.event ?? 'retry', data.body);
    if (res.ok) await this.logs.markResolved(logId, `Re-sent by ${requireContext().userName ?? 'admin'}`);
    return { ok: res.ok, message: res.message };
  }

  private async send(hook: HookRow, m: WebhookMessage): Promise<{ ok: boolean; message: string }> {
    const body = webhookBody(hook.kind as WebhookKind, m, new Date().toISOString());
    const res = await this.post(hook, m.event, body);
    await this.after(hook, res, m.event, body);
    return { ok: res.ok, message: res.message };
  }

  private async post(hook: HookRow, event: string, body: unknown): Promise<{ ok: boolean; message: string; status?: number }> {
    try {
      const url = this.crypto.decrypt(hook.urlEnc);
      if (!url) return { ok: false, message: 'The saved address could not be read. Add the webhook again.' };
      await assertPublicUrl(url, this.resolveHost);
      const json = JSON.stringify(body);
      const ts = String(Math.floor(Date.now() / 1000));
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Lexisora-HRMS-Webhooks/1.0' };
      if (hook.kind === 'GENERIC') {
        const secret = this.crypto.decrypt(hook.secretEnc);
        headers['x-lexisora-event'] = event;
        headers['x-lexisora-timestamp'] = ts;
        if (secret) headers['x-lexisora-signature'] = signBody(secret, ts, json);
      }
      // No redirects: a redirect could point at an internal address after the check above.
      const res = await fetch(url, { method: 'POST', headers, body: json, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      const ok = res.status >= 200 && res.status < 300;
      const text = ok ? '' : (await res.text().catch(() => '')).slice(0, 160);
      return { ok, status: res.status, message: ok ? `Delivered (HTTP ${res.status})` : `Receiver answered HTTP ${res.status}${text ? `: ${text}` : ''}` };
    } catch (e) {
      const msg = e instanceof AppError ? String((e.getResponse() as { message?: string }).message ?? e.message) : (e as Error).name === 'TimeoutError' ? 'No answer within 10 seconds' : (e as Error).message;
      return { ok: false, message: msg };
    }
  }

  private async after(hook: HookRow, res: { ok: boolean; message: string }, event: string, body: unknown) {
    const failCount = res.ok ? 0 : hook.failCount + 1;
    const pause = !res.ok && failCount >= WEBHOOK_PAUSE_AFTER;
    await this.prisma.raw.outboundWebhook.updateMany({ where: { id: hook.id, tenantId: hook.tenantId }, data: { lastStatus: res.message.slice(0, 200), lastAt: new Date(), failCount, ...(pause ? { active: false } : {}) } });
    hook.failCount = failCount;
    if (!res.ok) {
      await this.logs.record({
        tenantId: hook.tenantId,
        integration: 'webhook',
        action: `${hook.name} · ${event}`,
        status: 'FAILED',
        message: pause ? `${res.message}. Paused after ${WEBHOOK_PAUSE_AFTER} failed sends in a row; turn it back on when fixed.` : res.message,
        retryData: event === 'test' ? null : { event, body },
        retryable: event !== 'test',
        webhookId: hook.id,
      });
    }
  }
}

// ── Centre ──────────────────────────────────────────────────────────────────

@Injectable()
export class IntegrationsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: IntegrationRegistry,
    private readonly logs: IntegrationLogService,
    private readonly jobs: JobsService,
    private readonly mail: MailService,
    private readonly settings?: SettingsService,
  ) {}

  onModuleInit() {
    this.jobs.onFinalFailure((name, data, error, attempts) => {
      if (typeof data.tenantId !== 'string') return;
      void this.logs.record({ tenantId: data.tenantId, integration: 'job', action: name, status: 'FAILED', message: error.message, retryData: { name, data }, retryable: SAFE_RETRY_JOBS.has(name), attempts });
    });
    this.mail.onFailure((subject, to, error) => void this.logs.record({ integration: 'mail', action: 'send', status: 'FAILED', message: `"${subject}" to ${to}: ${error.message}` }));

    this.registry.register(async () => {
      const since = new Date(Date.now() - 86_400_000);
      const failed = await this.prisma.integrationLog.count({ where: { integration: 'mail', status: 'FAILED', resolvedAt: null, createdAt: { gte: since } } });
      return { key: 'email', label: 'Email (SMTP)', category: 'Communication', state: failed ? 'attention' : 'connected', detail: failed ? `${failed} email${failed === 1 ? '' : 's'} failed to send in the last 24 hours. Check the mail server settings.` : `Sending through ${env.SMTP_HOST}:${env.SMTP_PORT}.` };
    });
    this.registry.register(async () => {
      const hooks = await this.prisma.outboundWebhook.findMany({ select: { kind: true, active: true, failCount: true, lastAt: true } });
      const active = hooks.filter((h) => h.active);
      const failing = hooks.filter((h) => h.failCount > 0 || (!h.active && h.failCount >= WEBHOOK_PAUSE_AFTER));
      const last = hooks.map((h) => h.lastAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
      return {
        key: 'webhooks',
        label: 'Slack, Teams & webhooks',
        category: 'Communication',
        state: failing.length ? 'attention' : active.length ? 'connected' : 'not_connected',
        detail: failing.length ? `${failing.length} webhook${failing.length === 1 ? ' is' : 's are'} failing. See the log below.` : active.length ? `${active.length} active: ${[...new Set(active.map((h) => h.kind))].map((k) => (k === 'SLACK' ? 'Slack' : k === 'TEAMS' ? 'Teams' : 'webhook')).join(', ')}.` : 'Post approvals, welcomes, policies and payroll updates to a Slack or Teams channel.',
        lastActivityAt: last?.toISOString() ?? null,
      };
    });
    this.registry.register(async () => {
      const open = await this.prisma.integrationLog.count({ where: { integration: 'job', status: 'FAILED', resolvedAt: null } });
      return { key: 'jobs', label: 'Background jobs', category: 'Work', state: open ? 'attention' : 'connected', detail: open ? `${open} background job${open === 1 ? '' : 's'} failed after retrying. Retry or dismiss them below.` : 'Attendance recalculation, payslips, ID cards and certificates are running normally.' };
    });
    this.registry.register(async () => ({
      key: 'video',
      label: 'Video & voice calls',
      category: 'Communication',
      state: env.LIVEKIT_URL && env.LIVEKIT_API_KEY ? 'connected' : 'not_connected',
      detail: env.LIVEKIT_URL && env.LIVEKIT_API_KEY ? 'Calls in the Comms hub use your LiveKit server.' : 'Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET on the server to enable calls.',
      link: '/chat',
    }));
    this.registry.register(async () => {
      const on = (await this.settings?.get<{ enabled: boolean }>('ai.assistant', { enabled: false }))?.enabled === true;
      const key = !!env.ANTHROPIC_API_KEY;
      return {
        key: 'ai',
        label: 'AI HR assistant (Claude)',
        category: 'AI',
        state: key && on ? 'connected' : 'not_connected',
        detail: !key
          ? 'Set ANTHROPIC_API_KEY on the server to make the assistant available. Nothing is sent to an AI service until then.'
          : on
            ? `On. Answers from published policies and each asker's own permitted data. Model: ${env.AI_MODEL}.`
            : 'Available but turned off for your company. Turn it on from the HR assistant page.',
        link: '/assistant',
      };
    });
    this.registry.register(async () =>
      currentRegion() === 'GB'
        ? { key: 'hmrc', label: 'HMRC RTI (FPS / EPS)', category: 'Government', state: 'not_available', detail: 'Not connected. Lexisora does not submit to HMRC yet: send FPS and EPS with HMRC Basic PAYE Tools or your payroll bureau, using the figures from the Payroll screen.', link: '/payroll' }
        : { key: 'statutory-in', label: 'EPFO, ESIC & TDS portals', category: 'Government', state: 'not_available', detail: 'Not connected. File ECR, ESIC and TDS returns on the government portals using the exports from the Payroll screen.', link: '/payroll' },
    );
  }

  async overview(): Promise<IntegrationsDto> {
    const order: IntegrationStatus['category'][] = ['Communication', 'Time & devices', 'Work', 'Finance & payroll', 'Government', 'AI'];
    const list = (await this.registry.all()).sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.label.localeCompare(b.label));
    return { integrations: list, openFailures: await this.logs.openFailures() };
  }

  /** Run a failed job again (only jobs that are safe to repeat), with the current tenant forced. */
  async retryJob(logId: string): Promise<{ ok: boolean; message: string }> {
    const row = await this.logs.find(logId);
    if (row.resolvedAt) throw new AppError(409, 'ALREADY_RESOLVED', 'This entry was already dealt with.');
    const data = row.retryData as { name?: string; data?: Record<string, unknown> } | null;
    if (row.integration !== 'job' || !data?.name || !SAFE_RETRY_JOBS.has(data.name)) throw new AppError(400, 'NOT_RETRYABLE', 'This job cannot be re-run from here. Payroll jobs are re-run from the Payroll screen.');
    const ctx = requireContext();
    await this.jobs.enqueue(data.name, { ...(data.data ?? {}), tenantId: ctx.tenantId });
    await this.logs.markResolved(logId, `Retried by ${ctx.userName ?? 'admin'}`);
    return { ok: true, message: 'Queued again. If it fails again, a new entry appears here.' };
  }
}

@Controller()
@RequirePerm('integrations.manage')
export class IntegrationsController {
  constructor(
    private readonly svc: IntegrationsService,
    private readonly logs: IntegrationLogService,
    private readonly hooks: WebhookService,
  ) {}

  @Get('integrations')
  overview() {
    return this.svc.overview();
  }

  @Get('integrations/log')
  log(@Query('status') status?: string, @Query('integration') integration?: string) {
    return this.logs.list({ status, integration });
  }

  @Post('integrations/log/:id/retry')
  async retry(@Param('id') id: string) {
    const row = await this.logs.find(id);
    return row.integration === 'webhook' ? this.hooks.redeliver(id) : this.svc.retryJob(id);
  }

  @Post('integrations/log/:id/dismiss')
  async dismiss(@Param('id') id: string) {
    await this.logs.find(id);
    await this.logs.markResolved(id);
    return { ok: true };
  }

  @Get('webhooks')
  list() {
    return this.hooks.list();
  }

  @Post('webhooks')
  create(@Body(new ZodPipe(createWebhookSchema)) b: CreateWebhookInput) {
    return this.hooks.create(b);
  }

  @Patch('webhooks/:id')
  update(@Param('id') id: string, @Body(new ZodPipe(updateWebhookSchema)) b: UpdateWebhookInput) {
    return this.hooks.update(id, b);
  }

  @Delete('webhooks/:id')
  async remove(@Param('id') id: string) {
    await this.hooks.remove(id);
    return { ok: true };
  }

  @Post('webhooks/:id/test')
  test(@Param('id') id: string) {
    return this.hooks.test(id);
  }
}
