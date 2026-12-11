import { describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { runWithContext } from '../context/request-context';
import { AssistantService } from './assistant.service';

type Reply = { stop_reason: string; content: any[] };
const text = (t: string): Reply => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });
const call = (name: string, input: Record<string, unknown> = {}, id = `tu_${name}`): Reply => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });

function setup(opts: { enabled?: boolean; perms?: string[]; replies?: (Reply | Error)[] } = {}) {
  const replies = [...(opts.replies ?? [text('Hello')])];
  const create = vi.fn(async (_req: any) => {
    const r = replies.shift();
    if (!r) throw new Error('no more scripted replies');
    if (r instanceof Error) throw r;
    return { ...r, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 80 } };
  });
  const client = { beta: { messages: { create } } } as unknown as Anthropic;
  const settings = { get: vi.fn(async () => ({ enabled: opts.enabled ?? true })), set: vi.fn(async () => undefined) };
  const audit = { record: vi.fn(async (_a: any) => undefined) };
  const approvals = { counts: vi.fn(async () => [{ key: 'leave', label: 'Time off', count: 2, link: '/inbox' }]) };
  const prisma: any = { employee: { findFirst: vi.fn(async () => null) }, workLocation: { findFirst: vi.fn(async () => null) } };
  const svc = new AssistantService(prisma, settings as any, audit as any, approvals as any);
  svc.useClient(client);
  svc.onModuleInit();
  const balanceRun = vi.fn(async (_i: any, ctx: any) => ({ content: `balances for ${ctx.employeeId}`, source: 'Your leave balances' }));
  svc.register({ name: 'my_leave_balances', label: 'Your leave balances', description: 'x', input_schema: { type: 'object', properties: {} }, permissions: ['leave.self'], run: balanceRun });
  const payRun = vi.fn(async () => ({ content: 'net pay 50,000' }));
  svc.register({ name: 'my_payslips', label: 'Your payslips', description: 'x', input_schema: { type: 'object', properties: {} }, permissions: ['payslips.self'], run: payRun });
  const ctx = { tenantId: 't1', userId: 'u1', employeeId: 'e1', userName: 'Asha', permissions: new Set(opts.perms ?? ['assistant.use', 'dashboard.view', 'leave.self']) };
  const inCtx = <T>(fn: () => Promise<T>) => runWithContext(ctx as any, fn);
  return { svc, create, audit, settings, balanceRun, payRun, inCtx };
}

const ask = (q: string) => ({ turns: [{ role: 'user' as const, text: q }] });

describe('AssistantService', () => {
  it('refuses when the company has not turned it on, without calling the AI', async () => {
    const { svc, create, inCtx } = setup({ enabled: false });
    await expect(inCtx(() => svc.ask(ask('hi')))).rejects.toMatchObject({ response: { code: 'AI_DISABLED' } });
    expect(create).not.toHaveBeenCalled();
  });

  it('offers only the tools this person may use, in a stable order, with a cached system prompt and fallbacks', async () => {
    const { svc, create, inCtx } = setup();
    await inCtx(() => svc.ask(ask('hi')));
    const req = create.mock.calls[0]![0];
    expect(req.tools.map((t: any) => t.name)).toEqual(['my_leave_balances', 'my_profile']);
    expect(req.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(req.system[0].text).not.toMatch(/\d{4}-\d{2}-\d{2}/); // no date in the cached prefix
    expect(req.fallbacks).toBe('default');
    expect(req.betas).toContain('server-side-fallback-2026-07-01');
    expect(req.output_config).toEqual({ effort: 'medium' });
    expect(req.model).toBe('claude-opus-5-5');
  });

  it('puts today and the region in the conversation, not the system prompt', async () => {
    const { svc, create, inCtx } = setup();
    await inCtx(() => svc.ask(ask('When is payday?')));
    const first = create.mock.calls[0]![0].messages[0];
    expect(first.role).toBe('user');
    expect(first.content).toMatch(/^\[Context: today is \d{4}-\d{2}-\d{2}; company region (India|United Kingdom)\.\]\n\nWhen is payday\?$/);
  });

  it('runs a tool for the asker only and returns the answer with its source', async () => {
    const { svc, inCtx, balanceRun } = setup({ replies: [call('my_leave_balances'), text('You have 12 days of annual leave left.')] });
    const res = await inCtx(() => svc.ask(ask('How much leave do I have?')));
    expect(res).toEqual({ text: 'You have 12 days of annual leave left.', sources: ['Your leave balances'], notice: null });
    expect(balanceRun.mock.calls[0]![1].employeeId).toBe('e1');
  });

  it('blocks a tool the person lacks permission for, even if the model asks for it', async () => {
    const { svc, create, inCtx, payRun } = setup({ replies: [call('my_payslips'), text('I cannot see your payslips.')] });
    await inCtx(() => svc.ask(ask('What was my net pay?')));
    expect(payRun).not.toHaveBeenCalled();
    const toolResult = create.mock.calls[1]![0].messages.at(-1).content[0];
    expect(toolResult).toMatchObject({ type: 'tool_result', tool_use_id: 'tu_my_payslips', is_error: true });
  });

  it('returns every tool result of a turn together, in one user message', async () => {
    const both: Reply = { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'my_leave_balances', input: {} }, { type: 'tool_use', id: 'b', name: 'my_profile', input: {} }] };
    const { svc, create, inCtx } = setup({ replies: [both, text('done')] });
    await inCtx(() => svc.ask(ask('x')));
    const last = create.mock.calls[1]![0].messages.at(-1);
    expect(last.role).toBe('user');
    expect(last.content.map((c: any) => c.tool_use_id)).toEqual(['a', 'b']);
  });

  it('turns a refusal into a notice', async () => {
    const { svc, inCtx } = setup({ replies: [{ stop_reason: 'refusal', content: [] }] });
    const res = await inCtx(() => svc.ask(ask('x')));
    expect(res.text).toBe('');
    expect(res.notice).toMatch(/ask HR/);
  });

  it('stops after a fixed number of look-ups', async () => {
    const loop = Array.from({ length: 8 }, (_, i) => call('my_leave_balances', {}, `t${i}`));
    const { svc, create, inCtx } = setup({ replies: loop });
    const res = await inCtx(() => svc.ask(ask('x')));
    expect(create).toHaveBeenCalledTimes(8);
    expect(res.notice).toMatch(/too many look-ups/);
  });

  it('audits which tools ran and token counts, never the question or answer', async () => {
    const { svc, audit, inCtx } = setup({ replies: [call('my_leave_balances'), text('12 days')] });
    await inCtx(() => svc.ask(ask('my secret question about leave')));
    const entry = audit.record.mock.calls[0]![0];
    expect(entry.action).toBe('assistant.asked');
    expect(entry.meta.tools).toEqual(['my_leave_balances']);
    expect(JSON.stringify(entry)).not.toContain('secret question');
    expect(JSON.stringify(entry)).not.toContain('12 days');
  });

  it('maps a rate limit to a friendly busy error', async () => {
    const err = new Anthropic.RateLimitError(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers());
    const { svc, inCtx } = setup({ replies: [err] });
    await expect(inCtx(() => svc.ask(ask('x')))).rejects.toMatchObject({ response: { code: 'AI_BUSY' } });
  });

  it('status lists what this person can see and fitting starter questions', async () => {
    const { svc, inCtx } = setup();
    const s = await inCtx(() => svc.status());
    expect(s.canSee).toEqual(['Your leave balances', 'Your job details']);
    expect(s.suggestions).toEqual(['How many days of annual leave do I have left?']);
    expect(s.canManage).toBe(false);
  });
});
