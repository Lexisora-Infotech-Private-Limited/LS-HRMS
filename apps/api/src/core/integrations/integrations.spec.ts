import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { runWithContext } from '../context/request-context';
import { fakeTable } from '../testing/fake-prisma';
import { assertPublicUrl, IntegrationLogService, IntegrationsService, SAFE_RETRY_JOBS, signBody, WebhookService, WEBHOOK_PAUSE_AFTER } from './integrations.service';

const ctx = { tenantId: 't1', userId: 'u1', userName: 'Admin', permissions: new Set(['integrations.manage']) };
const inCtx = <T>(fn: () => Promise<T>) => runWithContext(ctx as any, fn);
const publicDns = async () => [{ address: '93.184.216.34' }];

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const hooks = fakeTable([], { active: true, failCount: 0, lastStatus: null, lastAt: null, createdByName: null });
  // Prisma's array `has` filter, which the generic fake does not know.
  const findMany = hooks.findMany;
  (hooks as any).findMany = async (args: any = {}) => {
    const has = args.where?.events?.has;
    const where = { ...(args.where ?? {}) };
    delete where.events;
    const rows = await findMany({ ...args, where });
    return has ? rows.filter((r: any) => r.events.includes(has)) : rows;
  };
  const logs = fakeTable([], { resolvedAt: null, resolvedByName: null, retryable: false, attempts: 1 });
  const prisma: any = { outboundWebhook: hooks, integrationLog: logs, employee: fakeTable([{ id: 'e1', fullName: 'Asha Kumar' }]) };
  prisma.raw = prisma;
  const crypto = { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string | null) => (s ? s.replace(/^enc:/, '') : null) };
  const logSvc = new IntegrationLogService(prisma);
  const handlers = new Map<string, (p: any) => Promise<void>>();
  const events = { on: (e: string, h: any) => handlers.set(e, h) };
  const webhooks = new WebhookService(prisma, crypto as any, logSvc, events as any);
  webhooks.resolveHost = publicDns;
  webhooks.onModuleInit();
  const jobs = { enqueue: vi.fn(async () => undefined), onFinalFailure: vi.fn() };
  const mail = { onFailure: vi.fn() };
  const registry = { register: vi.fn(), all: async () => [] };
  const centre = new IntegrationsService(prisma, registry as any, logSvc, jobs as any, mail as any);
  return { prisma, hooks, logs, webhooks, centre, jobs, handlers, logSvc };
}

describe('assertPublicUrl', () => {
  it('passes a host that resolves to public addresses', async () => {
    await expect(assertPublicUrl('https://example.com/x', publicDns)).resolves.toBeUndefined();
  });
  it('refuses a public name that resolves to a private address (DNS trick)', async () => {
    await expect(assertPublicUrl('https://evil.example/x', async () => [{ address: '93.184.216.34' }, { address: '10.0.0.7' }])).rejects.toMatchObject({ response: { code: 'WEBHOOK_PRIVATE' } });
  });
  it('explains an address that does not resolve', async () => {
    await expect(
      assertPublicUrl('https://nope.example/x', async () => {
        throw new Error('ENOTFOUND');
      }),
    ).rejects.toMatchObject({ response: { code: 'WEBHOOK_DNS' } });
  });
});

describe('signBody', () => {
  it('is HMAC-SHA256 over "timestamp.body"', () => {
    const expected = createHmac('sha256', 's3cret-s3cret-s3cret').update('1700000000.{"a":1}').digest('hex');
    expect(signBody('s3cret-s3cret-s3cret', '1700000000', '{"a":1}')).toBe(`sha256=${expected}`);
  });
});

describe('webhooks', () => {
  it('rejects a Slack hook that is not on hooks.slack.com', async () => {
    const { webhooks } = setup();
    await expect(inCtx(() => webhooks.create({ name: 'x', kind: 'SLACK', url: 'https://example.com/hook', events: ['leave.requested'] }))).rejects.toMatchObject({ response: { code: 'WEBHOOK_URL' } });
  });

  it('stores the address encrypted, shows only a hint, and gives a generic hook a signing secret once', async () => {
    const { webhooks, hooks } = setup();
    const created = await inCtx(() => webhooks.create({ name: 'ERP', kind: 'GENERIC', url: 'https://erp.example.com/hooks/hrms-abc123', events: ['payroll.finalized'] }));
    expect(created.secret).toBeTruthy();
    expect(hooks.rows[0]!.urlEnc).toBe('enc:https://erp.example.com/hooks/hrms-abc123');
    expect(created.urlHint).toBe('erp.example.com/…abc123');
    const listed = await inCtx(() => webhooks.list());
    expect(JSON.stringify(listed)).not.toContain(created.secret!);
    expect(JSON.stringify(listed)).not.toContain('enc:');
  });

  it('a test reports what the receiver really answered', async () => {
    const { webhooks } = setup();
    const created = await inCtx(() => webhooks.create({ name: 'Ops', kind: 'SLACK', url: 'https://hooks.slack.com/services/T/B/x', events: ['leave.requested'] }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid_token', { status: 403 })));
    const bad = await inCtx(() => webhooks.test(created.id));
    expect(bad).toEqual({ ok: false, message: 'Receiver answered HTTP 403: invalid_token' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    expect(await inCtx(() => webhooks.test(created.id))).toEqual({ ok: true, message: 'Delivered (HTTP 200)' });
  });

  it('never follows redirects and signs generic deliveries', async () => {
    const { webhooks } = setup();
    const created = await inCtx(() => webhooks.create({ name: 'ERP', kind: 'GENERIC', url: 'https://erp.example.com/h', events: ['payroll.finalized'], secret: 'a-very-long-shared-secret' }));
    const fetchMock = vi.fn(async (_u: string, _init: RequestInit) => new Response('', { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await inCtx(() => webhooks.dispatch('payroll.finalized', { event: 'payroll.finalized', text: 'Payroll for 2026-11 has been finalised.', data: { period: '2026-11' } }));
    const init = fetchMock.mock.calls[0]![1] as any;
    expect(init.redirect).toBe('manual');
    expect(init.headers['x-lexisora-signature']).toBe(signBody('a-very-long-shared-secret', init.headers['x-lexisora-timestamp'], init.body));
    expect(created.secret).toBe('a-very-long-shared-secret');
  });

  it('only sends to hooks subscribed to the event, and payroll messages carry no amounts', async () => {
    const { webhooks, handlers } = setup();
    await inCtx(() => webhooks.create({ name: 'Leave', kind: 'SLACK', url: 'https://hooks.slack.com/services/T/B/1', events: ['leave.requested'] }));
    await inCtx(() => webhooks.create({ name: 'Pay', kind: 'SLACK', url: 'https://hooks.slack.com/services/T/B/2', events: ['payroll.finalized'] }));
    const fetchMock = vi.fn(async (_u: string, _init: RequestInit) => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await inCtx(() => handlers.get('payroll.finalized')!({ runId: 'r1', period: '2026-11', totals: { grossPaise: 123456789, netPaise: 99999 } }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://hooks.slack.com/services/T/B/2');
    const body = String((fetchMock.mock.calls[0]![1] as any).body);
    expect(body).toContain('2026-11');
    expect(body).not.toMatch(/123456789|99999|1,234,567/);
  });

  it('time-off messages name nobody', async () => {
    const { webhooks, handlers } = setup();
    await inCtx(() => webhooks.create({ name: 'Leave', kind: 'SLACK', url: 'https://hooks.slack.com/services/T/B/1', events: ['leave.requested'] }));
    const fetchMock = vi.fn(async (_u: string, _init: RequestInit) => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await inCtx(() => handlers.get('leave.requested')!({ requestId: 'lr1', employeeId: 'e1' }));
    expect(String((fetchMock.mock.calls[0]![1] as any).body)).not.toContain('Asha');
  });

  it('logs a failed delivery for retry, and pauses the hook after repeated failures', async () => {
    const { webhooks, hooks, logs } = setup();
    await inCtx(() => webhooks.create({ name: 'Leave', kind: 'SLACK', url: 'https://hooks.slack.com/services/T/B/1', events: ['leave.requested'] }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 500 })));
    await inCtx(() => webhooks.dispatch('leave.requested', { event: 'leave.requested', text: 'waiting', data: {} }));
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0]).toMatchObject({ integration: 'webhook', status: 'FAILED', retryable: true });
    expect(hooks.rows[0]!.failCount).toBe(1);

    hooks.rows[0]!.failCount = WEBHOOK_PAUSE_AFTER - 1;
    await inCtx(() => webhooks.dispatch('leave.requested', { event: 'leave.requested', text: 'waiting', data: {} }));
    expect(hooks.rows[0]!.active).toBe(false);
    expect(logs.rows[1]!.message).toMatch(/Paused after/);
  });

  it('re-sends a failed delivery exactly and marks it resolved on success', async () => {
    const { webhooks, logs } = setup();
    await inCtx(() => webhooks.create({ name: 'Leave', kind: 'SLACK', url: 'https://hooks.slack.com/services/T/B/1', events: ['leave.requested'] }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    await inCtx(() => webhooks.dispatch('leave.requested', { event: 'leave.requested', text: 'waiting', data: {} }));
    const fetchOk = vi.fn(async (_u: string, _init: RequestInit) => new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchOk);
    const res = await inCtx(() => webhooks.redeliver(logs.rows[0]!.id));
    expect(res.ok).toBe(true);
    expect(JSON.parse(String((fetchOk.mock.calls[0]![1] as any).body))).toEqual({ text: 'waiting' });
    expect(logs.rows[0]!.resolvedAt).toBeInstanceOf(Date);
  });
});

describe('failed background jobs', () => {
  it('records final failures with what a retry needs', async () => {
    const { centre, jobs, logs } = setup();
    centre.onModuleInit();
    const hook = (jobs.onFinalFailure.mock.calls[0] as any)[0];
    hook('time.recomputeRange', { tenantId: 't1', employeeIds: ['e1'], from: '2026-12-01', to: '2026-12-06' }, new Error('deadlock'), 3);
    await new Promise((r) => setTimeout(r, 0));
    expect(logs.rows[0]).toMatchObject({ tenantId: 't1', integration: 'job', action: 'time.recomputeRange', retryable: true, attempts: 3, message: 'deadlock' });
  });

  it('re-queues a safe job under the current tenant only', async () => {
    const { centre, jobs, logs } = setup();
    logs.rows.push({ id: 'l1', tenantId: 't1', integration: 'job', action: 'time.recomputeRange', status: 'FAILED', message: 'x', retryable: true, resolvedAt: null, retryData: { name: 'time.recomputeRange', data: { tenantId: 'OTHER', from: '2026-12-01' } } });
    const res = await inCtx(() => centre.retryJob('l1'));
    expect(res.ok).toBe(true);
    expect(jobs.enqueue).toHaveBeenCalledWith('time.recomputeRange', { tenantId: 't1', from: '2026-12-01' });
    expect(logs.rows[0]!.resolvedAt).toBeInstanceOf(Date);
    await expect(inCtx(() => centre.retryJob('l1'))).rejects.toMatchObject({ response: { code: 'ALREADY_RESOLVED' } });
  });

  it('refuses to re-run payroll jobs from here', async () => {
    const { centre, jobs, logs } = setup();
    expect(SAFE_RETRY_JOBS.has('payroll.generatePayslips')).toBe(false);
    logs.rows.push({ id: 'l2', tenantId: 't1', integration: 'job', action: 'payroll.generatePayslips', status: 'FAILED', message: 'x', retryable: false, resolvedAt: null, retryData: { name: 'payroll.generatePayslips', data: { tenantId: 't1', runId: 'r1' } } });
    await expect(inCtx(() => centre.retryJob('l2'))).rejects.toMatchObject({ response: { code: 'NOT_RETRYABLE' } });
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });
});
