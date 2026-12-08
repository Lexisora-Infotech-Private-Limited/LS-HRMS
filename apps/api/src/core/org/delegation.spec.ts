import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ageLabel, delegationStatus, delegationWindowError, slaState, windowsOverlap } from '@lexisora/shared';
import { runWithContext } from '../context/request-context';
import { OrgService } from './org.service';
import { DelegationService, type DelegationHandler } from './delegation.service';
import { RegularizationService } from '../../modules/time/services/regularization.service';

const TODAY = '2026-12-07';
const d = (k: string) => new Date(`${k}T00:00:00.000Z`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T06:00:00Z`));
});
afterEach(() => vi.useRealTimers());

// ── A tiny in-memory Prisma: just the where-shapes these services use ─────────

type Row = Record<string, any>;
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (cond === undefined) return true;
    if (k === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (k === 'AND') return (cond as Row[]).every((c) => matches(row, c));
    const v = row[k];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
    if (typeof cond === 'object' && !Array.isArray(cond)) {
      if ('in' in cond || 'not' in cond || 'lte' in cond || 'gte' in cond || 'lt' in cond || 'gt' in cond) {
        if ('in' in cond && !cond.in.includes(v)) return false;
        if ('not' in cond && (cond.not === null ? v === null || v === undefined : v === cond.not)) return false;
        if ('lte' in cond && !(v <= cond.lte)) return false;
        if ('gte' in cond && !(v >= cond.gte)) return false;
        if ('lt' in cond && !(v < cond.lt)) return false;
        if ('gt' in cond && !(v > cond.gt)) return false;
        return true;
      }
      return v && typeof v === 'object' ? matches(v, cond) : false;
    }
    return v === cond;
  });
}

function table(rows: Row[] = []) {
  let seq = rows.length;
  return {
    rows,
    findFirst: vi.fn(async ({ where, orderBy }: any = {}) => {
      const list = rows.filter((r) => matches(r, where));
      if (orderBy?.createdAt === 'asc') list.sort((a, b) => a.createdAt - b.createdAt);
      if (orderBy?.createdAt === 'desc') list.sort((a, b) => b.createdAt - a.createdAt);
      return list[0] ?? null;
    }),
    findUnique: vi.fn(async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null),
    findMany: vi.fn(async ({ where }: any = {}) => rows.filter((r) => matches(r, where))),
    count: vi.fn(async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).length),
    create: vi.fn(async ({ data }: any) => {
      const r = { id: `row${++seq}`, createdAt: new Date(), activatedAt: null, endedAt: null, revokedAt: null, ...data };
      rows.push(r);
      return r;
    }),
    update: vi.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id)!, data)),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  };
}

const person = (id: string, fullName: string, managerId: string | null, permissions: string[]) => ({
  id,
  fullName,
  managerId,
  status: 'ACTIVE',
  user: { status: 'ACTIVE', role: { permissions } },
});

// Org: e1 (employee) → m1 (manager, away) → d1 (director). l1 is a lead who can approve corrections only; hr1 is HR.
const people = () => [
  person('e1', 'Asha Kumar', 'm1', ['leave.self']),
  person('e2', 'Ravi Shah', 'm1', ['leave.self']),
  person('m1', 'Meena Rao', 'd1', ['leave.approve', 'attendance.regularize.approve', 'timesheet.approve.l2']),
  person('d1', 'Dev Iyer', null, ['leave.approve', 'attendance.regularize.approve', 'timesheet.approve.l2']),
  person('l1', 'Lata Nair', 'd1', ['attendance.regularize.approve']),
  person('hr1', 'Priya HR', null, ['*']),
  person('x1', 'Ex Manager', null, ['leave.approve']),
];

function setup(delegations: Row[] = []) {
  const prisma: any = { employee: table(people()), approvalDelegation: table(delegations), attendanceRegularization: table([]), setting: table([]) };
  prisma.employee.rows.find((p: Row) => p.id === 'x1').status = 'EXITED';
  const org = new OrgService(prisma);
  const audit = { record: vi.fn(async () => undefined) };
  const notifications = { notify: vi.fn(async () => undefined), usersForEmployees: vi.fn(async (ids: (string | null)[]) => ids.filter(Boolean).map((i) => `u-${i}`)), usersWithPermission: vi.fn(async () => ['u-hr1']) };
  const realtime = { toUser: vi.fn() };
  const settings = { get: vi.fn(async (_k: string, f: unknown) => f), set: vi.fn(async () => undefined) };
  const counts = { counts: vi.fn(async () => []) };
  const svc = new DelegationService(prisma, org, audit as any, notifications as any, realtime as any, settings as any, counts as any);
  const handler: DelegationHandler = { reassign: vi.fn(async () => 2), release: vi.fn(async () => 1) };
  svc.register('test', handler);
  return { prisma, org, svc, handler, notifications, audit, counts };
}

const ctx = (employeeId: string, perms: string[] = []) => ({ tenantId: 't1', userId: `u-${employeeId}`, employeeId, userName: employeeId, permissions: new Set(perms) });
const as = <T,>(employeeId: string, fn: () => Promise<T>, perms: string[] = []) => runWithContext(ctx(employeeId, perms), fn);
const LEAVE = ['leave.approve', 'leave.manage'];

describe('delegation rules (pure)', () => {
  it('status on a given day', () => {
    expect(delegationStatus({ startsOn: '2026-12-08', endsOn: '2026-12-10' }, TODAY)).toBe('SCHEDULED');
    expect(delegationStatus({ startsOn: '2026-12-07', endsOn: '2026-12-07' }, TODAY)).toBe('ACTIVE');
    expect(delegationStatus({ startsOn: '2026-12-01', endsOn: '2026-12-06' }, TODAY)).toBe('ENDED');
    expect(delegationStatus({ startsOn: '2026-12-01', endsOn: '2026-12-31', revokedAt: new Date() }, TODAY)).toBe('REVOKED');
  });

  it('window: not in the past, end after start, at most 90 days', () => {
    expect(delegationWindowError('2026-12-07', '2026-12-07', TODAY)).toBeNull();
    expect(delegationWindowError('2026-12-06', '2026-12-10', TODAY)).toMatch(/past/);
    expect(delegationWindowError('2026-12-10', '2026-12-09', TODAY)).toMatch(/end date/);
    expect(delegationWindowError('2026-12-07', '2027-03-06', TODAY)).toBeNull(); // 90 days inclusive
    expect(delegationWindowError('2026-12-07', '2027-03-07', TODAY)).toMatch(/90 days/);
  });

  it('inclusive overlap', () => {
    expect(windowsOverlap({ startsOn: '2026-12-01', endsOn: '2026-12-05' }, { startsOn: '2026-12-05', endsOn: '2026-12-09' })).toBe(true);
    expect(windowsOverlap({ startsOn: '2026-12-01', endsOn: '2026-12-04' }, { startsOn: '2026-12-05', endsOn: '2026-12-09' })).toBe(false);
  });

  it('SLA state and age label', () => {
    const now = new Date();
    const hAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    expect(slaState(null, now, 48)).toBe('ok');
    expect(slaState(hAgo(10), now, 48)).toBe('ok');
    expect(slaState(hAgo(36), now, 48)).toBe('due');
    expect(slaState(hAgo(48), now, 48)).toBe('late');
    expect(ageLabel(hAgo(0.5), now)).toBe('under 1 h');
    expect(ageLabel(hAgo(5), now)).toBe('5 h');
    expect(ageLabel(hAgo(72), now)).toBe('3 d');
  });
});

describe('approver routing with a delegation', () => {
  const active = { id: 'dg1', fromEmployeeId: 'm1', toEmployeeId: 'd1', startsOn: d('2026-12-07'), endsOn: d('2026-12-10'), revokedAt: null, createdAt: new Date() };

  it('a request goes to the delegate while the approver is away', async () => {
    const { org } = setup([active]);
    const r = await as('e1', () => org.approverUpChain('e1', 'm1', LEAVE));
    expect(r).toEqual({ id: 'd1', name: 'Dev Iyer', direct: true, delegatedFrom: { id: 'm1', name: 'Meena Rao' } });
  });

  it('no delegation outside the dates, or once cancelled', async () => {
    const later = setup([{ ...active, startsOn: d('2026-12-08') }]);
    expect((await as('e1', () => later.org.approverUpChain('e1', 'm1', LEAVE)))?.id).toBe('m1');
    const cancelled = setup([{ ...active, revokedAt: new Date() }]);
    expect((await as('e1', () => cancelled.org.approverUpChain('e1', 'm1', LEAVE)))?.id).toBe('m1');
  });

  it('the delegate never approves their own request', async () => {
    const { org } = setup([{ ...active, toEmployeeId: 'e2' }]);
    // e2 has no leave.approve → not a usable delegate anyway; make e2 able, then e2 requests.
    const p = (org as any).prisma.employee.rows.find((r: Row) => r.id === 'e2');
    p.user.role.permissions = ['leave.approve'];
    expect((await as('e2', () => org.approverUpChain('e2', 'm1', LEAVE)))?.id).toBe('m1');
    expect((await as('e1', () => org.approverUpChain('e1', 'm1', LEAVE)))?.id).toBe('e2');
  });

  it('a delegate who cannot decide this kind of request is skipped (no permission is granted by delegating)', async () => {
    const { org } = setup([{ ...active, toEmployeeId: 'l1' }]);
    expect((await as('e1', () => org.approverUpChain('e1', 'm1', LEAVE)))?.id).toBe('m1'); // l1 has no leave approval
    expect((await as('e1', () => org.approverUpChain('e1', 'm1', ['attendance.regularize.approve'])))?.id).toBe('l1');
  });
});

describe('DelegationService', () => {
  it('creates for yourself; a start of today hands over waiting requests at once', async () => {
    const { svc, handler, notifications } = setup();
    const dto = await as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: TODAY, endsOn: '2026-12-11', reason: 'Annual leave' }));
    expect(dto).toMatchObject({ fromEmployeeId: 'm1', toEmployeeId: 'd1', status: 'ACTIVE', fromName: 'Meena Rao', toName: 'Dev Iyer', canRevoke: true });
    expect(handler.reassign).toHaveBeenCalledWith('m1', 'd1');
    expect((notifications.notify.mock.calls as any[])[0][0]).toMatchObject({ userIds: ['u-d1'], type: 'approvals.delegated' });
  });

  it('a future start waits for the daily sweep', async () => {
    const { svc, handler } = setup();
    const dto = await as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: '2026-12-09', endsOn: '2026-12-11' }));
    expect(dto.status).toBe('SCHEDULED');
    expect(handler.reassign).not.toHaveBeenCalled();
    vi.setSystemTime(new Date('2026-12-09T00:10:00Z'));
    expect(await as('hr1', () => svc.sweep('2026-12-09'))).toEqual({ started: 1, ended: 0 });
    expect(handler.reassign).toHaveBeenCalledTimes(1);
    expect(await as('hr1', () => svc.sweep('2026-12-09'))).toEqual({ started: 0, ended: 0 }); // idempotent
    expect(await as('hr1', () => svc.sweep('2026-12-12'))).toEqual({ started: 0, ended: 1 });
    expect(handler.release).toHaveBeenCalledWith('m1', 'd1');
  });

  it('rejects: yourself, someone who cannot approve, an exited delegate, past dates', async () => {
    const { svc } = setup();
    await expect(as('m1', () => svc.create({ toEmployeeId: 'm1', startsOn: TODAY, endsOn: TODAY }))).rejects.toMatchObject({ response: { code: 'DELEGATE_SELF' } });
    await expect(as('m1', () => svc.create({ toEmployeeId: 'e2', startsOn: TODAY, endsOn: TODAY }))).rejects.toMatchObject({ response: { code: 'DELEGATE_CANNOT_APPROVE' } });
    await expect(as('m1', () => svc.create({ toEmployeeId: 'x1', startsOn: TODAY, endsOn: TODAY }))).rejects.toMatchObject({ response: { code: 'DELEGATE_CANNOT_APPROVE' } });
    await expect(as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: '2026-12-01', endsOn: TODAY }))).rejects.toMatchObject({ response: { code: 'DELEGATION_WINDOW' } });
  });

  it('only HR may delegate for someone else', async () => {
    const { svc } = setup();
    await expect(as('e1', () => svc.create({ fromEmployeeId: 'm1', toEmployeeId: 'd1', startsOn: TODAY, endsOn: TODAY }))).rejects.toMatchObject({ status: 403 });
    const dto = await as('hr1', () => svc.create({ fromEmployeeId: 'm1', toEmployeeId: 'd1', startsOn: TODAY, endsOn: TODAY }), ['approvals.delegate.manage']);
    expect(dto.createdByName).toBe('hr1');
  });

  it('no overlaps, no delegating to someone away, no chains', async () => {
    const { svc } = setup([{ id: 'dg0', fromEmployeeId: 'd1', toEmployeeId: 'hr1', startsOn: d('2026-12-10'), endsOn: d('2026-12-12'), revokedAt: null, endedAt: null, createdAt: new Date() }]);
    await expect(as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: '2026-12-11', endsOn: '2026-12-15' }))).rejects.toMatchObject({ response: { code: 'DELEGATE_AWAY' } });
    await as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: TODAY, endsOn: '2026-12-09' })); // before d1 leaves: fine
    await expect(as('m1', () => svc.create({ toEmployeeId: 'hr1', startsOn: '2026-12-09', endsOn: '2026-12-09' }))).rejects.toMatchObject({ response: { code: 'DELEGATION_OVERLAP' } });
    // hr1 covers d1 on 10–12 → hr1 can't hand their own approvals away on those days
    await expect(as('hr1', () => svc.create({ toEmployeeId: 'm1', startsOn: '2026-12-11', endsOn: '2026-12-11' }))).rejects.toMatchObject({ response: { code: 'DELEGATION_CHAIN' } });
  });

  it('cancelling sends undecided requests back; only the owner or HR may cancel', async () => {
    const { svc, handler } = setup();
    const dto = await as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: TODAY, endsOn: '2026-12-11' }));
    await expect(as('d1', () => svc.revoke(dto.id))).rejects.toMatchObject({ status: 403 });
    const r = await as('m1', () => svc.revoke(dto.id));
    expect(r.status).toBe('REVOKED');
    expect(handler.release).toHaveBeenCalledWith('m1', 'd1');
    await expect(as('m1', () => svc.revoke(dto.id))).rejects.toMatchObject({ response: { code: 'DELEGATION_ENDED' } });
  });

  it('a failing domain handler does not block the others', async () => {
    const { svc, handler } = setup();
    const bad: DelegationHandler = { reassign: vi.fn(async () => { throw new Error('boom'); }), release: vi.fn(async () => 0) };
    svc.register('bad', bad);
    (svc as any).handlers.reverse(); // bad runs first
    await as('m1', () => svc.create({ toEmployeeId: 'd1', startsOn: TODAY, endsOn: TODAY }));
    expect(handler.reassign).toHaveBeenCalled();
  });

  it('inbox: queues oldest first with SLA state; empty queues hidden', async () => {
    const { svc, counts } = setup();
    const now = Date.now();
    counts.counts.mockResolvedValue([
      { key: 'leave', label: 'Time-off requests', count: 2, link: '/leave', oldestAt: new Date(now - 10 * 3_600_000) },
      { key: 'regularizations', label: 'Attendance corrections', count: 1, link: '/approvals', oldestAt: new Date(now - 60 * 3_600_000) },
      { key: 'docs', label: 'Documents', count: 0, link: '/x' },
      { key: 'scorecards', label: 'Scorecards', count: 3, link: '/y' },
    ] as any);
    const box = await as('m1', () => svc.inbox());
    expect(box.rows.map((r) => [r.key, r.sla])).toEqual([
      ['regularizations', 'late'],
      ['leave', 'ok'],
      ['scorecards', 'ok'],
    ]);
    expect(box.total).toBe(6);
    expect(box.late).toBe(1);
  });
});

describe('attendance correction reminders and escalation', () => {
  function regs() {
    const s = setup();
    const svc = new RegularizationService(s.prisma, null as any, null as any, null as any, null as any, s.audit as any, s.notifications as any, { toUser: vi.fn() } as any, s.org);
    return { ...s, regs: svc };
  }
  const reg = (id: string, employeeId: string, approverEmployeeId: string | null, hoursAgo: number, extra: Row = {}) => ({
    id,
    employeeId,
    approverEmployeeId,
    status: 'PENDING',
    date: d('2026-12-01'),
    escalatedAt: null,
    createdAt: new Date(Date.now() - hoursAgo * 3_600_000),
    ...extra,
  });

  it('reminds once per approver after reminderHours; escalates past escalateAfterDays to the next approver up (once)', async () => {
    const { prisma, regs: svc, notifications } = regs();
    prisma.attendanceRegularization.rows.push(reg('r1', 'e1', 'm1', 30), reg('r2', 'e2', 'm1', 26), reg('r3', 'e1', 'm1', 80), reg('r4', 'e1', 'm1', 2), reg('r5', 'e1', null, 30));
    const out = await as('hr1', () => svc.remindAndEscalate({ reminderHours: 24, escalateAfterDays: 3 }));
    expect(out).toEqual({ reminded: 3, escalated: 1 });
    expect(prisma.attendanceRegularization.rows.find((r: Row) => r.id === 'r3')).toMatchObject({ approverEmployeeId: 'd1' });
    expect(prisma.attendanceRegularization.rows.find((r: Row) => r.id === 'r3').escalatedAt).toBeInstanceOf(Date);
    const titles = notifications.notify.mock.calls.map((c: any) => c[0].title);
    expect(titles).toContain('Reminder: 2 attendance corrections are waiting for your decision'); // m1: r1 + r2
    expect(titles).toContain('Reminder: 1 attendance correction is waiting for your decision'); // HR queue: r5
    expect(titles.some((t: string) => t.startsWith('Attendance correction escalated'))).toBe(true);
    // Next day: r3 is already escalated → only a reminder for d1, no second move.
    notifications.notify.mockClear();
    const again = await as('hr1', () => svc.remindAndEscalate({ reminderHours: 24, escalateAfterDays: 3 }));
    expect(again.escalated).toBe(0);
  });

  it('escalateAfterDays 0 = never escalate', async () => {
    const { prisma, regs: svc } = regs();
    prisma.attendanceRegularization.rows.push(reg('r1', 'e1', 'm1', 200));
    expect(await as('hr1', () => svc.remindAndEscalate({ reminderHours: 24, escalateAfterDays: 0 }))).toEqual({ reminded: 1, escalated: 0 });
  });

  it('delegation: corrections move to a delegate who can decide them, and come back after', async () => {
    const { prisma, regs: svc } = regs();
    prisma.attendanceRegularization.rows.push(reg('r1', 'e1', 'm1', 1), reg('r2', 'l1', 'm1', 1));
    expect(await as('hr1', () => svc.delegateAway('m1', 'l1'))).toBe(1); // l1's own request stays with m1
    expect(prisma.attendanceRegularization.rows.map((r: Row) => r.approverEmployeeId)).toEqual(['l1', 'm1']);
    expect(await as('hr1', () => svc.delegationEnded('m1', 'l1'))).toBe(1);
    expect(prisma.attendanceRegularization.rows[0].approverEmployeeId).toBe('m1');
  });
});
