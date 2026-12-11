import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAsTenant, runWithContext } from '../../../core/context/request-context';
import { cacheRegion } from '../../../core/region/region-cache';
import { EmployeesService } from '../employees/employees.service';
import { OnboardingService } from '../onboarding/onboarding.service';
import { isMondayKey, rtwWorkBlocker } from './rtw.rules';
import { RtwService } from './rtw.service';

/**
 * UK right to work gate: a joiner may not start (become ACTIVE) or complete onboarding without a
 * valid check. India tenants are never affected. "uk" is a GB tenant, "in" stays India.
 */

const TODAY = '2026-12-07'; // a Monday
const check = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 'c1',
  employeeId: 'e1',
  result: 'UNLIMITED',
  permissionExpiresOn: null,
  followUpOn: null,
  supersededAt: null,
  createdAt: new Date(),
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`));
  cacheRegion('uk', 'GB');
});
afterEach(() => {
  vi.useRealTimers();
  cacheRegion('uk', 'IN');
});

describe('rtw rules: work blocker', () => {
  it('a current or soon-to-be-rechecked check allows work', () => {
    expect(rtwWorkBlocker({ result: 'UNLIMITED', permissionExpiresOn: null, followUpOn: null }, TODAY)).toBeNull();
    expect(rtwWorkBlocker({ result: 'TIME_LIMITED', permissionExpiresOn: '2027-01-10', followUpOn: null }, TODAY)).toBeNull();
  });
  it('missing, expired and no-right checks block work, each with its own reason', () => {
    expect(rtwWorkBlocker(null, TODAY)).toMatch(/No right to work check/);
    expect(rtwWorkBlocker({ result: 'TIME_LIMITED', permissionExpiresOn: '2026-12-01', followUpOn: null }, TODAY)).toMatch(/permission to work has ended/);
    expect(rtwWorkBlocker({ result: 'NO_RIGHT', permissionExpiresOn: null, followUpOn: null }, TODAY)).toMatch(/no right to work/);
  });
  it('knows Mondays', () => {
    expect(isMondayKey('2026-12-07')).toBe(true);
    expect(isMondayKey('2026-12-08')).toBe(false);
  });
});

function makeRtw(current: ReturnType<typeof check> | null) {
  const prisma = {
    rightToWorkCheck: {
      findFirst: vi.fn(async () => current),
      findMany: vi.fn(async () => (current ? [current] : [])),
      updateMany: vi.fn(() => 'supersede-op'),
      create: vi.fn(() => 'create-op'),
    },
    employee: {
      findUnique: vi.fn(async () => ({ id: 'e1', fullName: 'Oliver Bennett', status: 'ONBOARDING', joiningDate: new Date(`${TODAY}T00:00:00Z`) })),
      findMany: vi.fn(async () => [] as unknown[]),
    },
    user: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async () => [{ count: 1 }, check({ id: 'c-new' })]),
  };
  const notify = { notify: vi.fn(), usersWithPermission: vi.fn(async () => ['u-hr']) };
  const events = { emit: vi.fn() };
  const svc = new RtwService(prisma as never, notify as never, { record: vi.fn() } as never, events as never);
  return { svc, prisma, notify, events };
}

describe('RtwService', () => {
  it('workBlocker is always null for India tenants (no lookup at all)', async () => {
    const { svc, prisma } = makeRtw(null);
    expect(await runAsTenant('in', () => svc.workBlocker('e1'))).toBeNull();
    expect(prisma.rightToWorkCheck.findFirst).not.toHaveBeenCalled();
  });

  it('workBlocker reports a UK joiner with no check', async () => {
    const { svc } = makeRtw(null);
    expect(await runAsTenant('uk', () => svc.workBlocker('e1'))).toMatch(/No right to work check/);
  });

  it('recording a check supersedes the old one and inserts the new one in one transaction, then announces it', async () => {
    const { svc, prisma, events } = makeRtw(null);
    vi.spyOn(svc, 'history').mockResolvedValue({} as never);
    await runWithContext({ tenantId: 'uk', userId: 'u-hr', permissions: new Set(['rtw.manage']) }, () =>
      svc.create({ employeeId: 'e1', method: 'MANUAL', documentType: 'UK passport', result: 'UNLIMITED', checkedOn: TODAY } as never),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(['supersede-op', 'create-op']);
    expect(events.emit).toHaveBeenCalledWith('rtw.checked', { employeeId: 'e1', allowsWork: true });
  });

  it('on Mondays sends one summary of people already working without a valid check', async () => {
    const { svc, prisma, notify } = makeRtw(null);
    prisma.employee.findMany.mockResolvedValue([
      { id: 'e1', fullName: 'Oliver Bennett', empCode: 'UK001', status: 'ACTIVE', joiningDate: new Date('2025-01-06T00:00:00Z') },
      { id: 'e2', fullName: 'Amelia Hart', empCode: 'UK002', status: 'NOTICE_PERIOD', joiningDate: new Date('2024-03-04T00:00:00Z') },
    ]);
    prisma.rightToWorkCheck.findMany.mockResolvedValue([]);
    const sent = await runAsTenant('uk', () => svc.remind(TODAY));
    expect(sent).toBe(1);
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '2 people are working without a valid right to work check', link: '/right-to-work' }));
    notify.notify.mockClear();
    expect(await runAsTenant('uk', () => svc.remind('2026-12-08'))).toBe(0);
  });
});

function makeEmployees(opts: { blocker: string | null; joiner?: Record<string, unknown> }) {
  const joiner = opts.joiner ?? { id: 'e1', fullName: 'Oliver Bennett', empCode: 'UK001', status: 'ONBOARDING', joiningDate: new Date(`${TODAY}T00:00:00Z`) };
  const prisma = {
    employee: {
      findMany: vi.fn(async () => [joiner]),
      findUnique: vi.fn(async () => joiner),
      update: vi.fn(async () => joiner),
    },
    onboarding: { findUnique: vi.fn(async () => ({ status: 'COMPLETED' })) },
    exitCase: { findMany: vi.fn(async () => []) },
  };
  const notify = { notify: vi.fn(), usersWithPermission: vi.fn(async () => ['u-hr']) };
  const rtw = { workBlocker: vi.fn(async () => opts.blocker), hrUsers: vi.fn(async () => ['u-hr', 'u-admin']) };
  const audit = { record: vi.fn() };
  const events = { emit: vi.fn() };
  // Constructor order: prisma, seq, mail, notify, audit, events, access, onboarding, idcards, kits, vcard, vault, crypto, erase, rtw.
  const deps = [prisma, {}, {}, notify, audit, events, {}, {}, {}, {}, {}, {}, {}, {}, rtw];
  const svc = new (EmployeesService as unknown as new (...a: unknown[]) => EmployeesService)(...deps);
  return { svc, prisma, notify, rtw };
}

describe('EmployeesService: start date', () => {
  it('a UK joiner without a valid check stays in onboarding and HR + RTW managers are alerted', async () => {
    const { svc, prisma, notify } = makeEmployees({ blocker: 'No right to work check is on file' });
    await runAsTenant('uk', () => svc.dailyLifecycle());
    expect(prisma.employee.update).not.toHaveBeenCalled();
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.rtwStartBlocked', userIds: ['u-hr', 'u-admin'] }));
  });

  it('a joiner with a valid check (or any India joiner) becomes ACTIVE as before', async () => {
    const { svc, prisma } = makeEmployees({ blocker: null });
    await runAsTenant('in', () => svc.dailyLifecycle());
    expect(prisma.employee.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { status: 'ACTIVE' } });
  });

  it('activateIfDue starts a held joiner once the check is recorded, but not before their joining date', async () => {
    const held = makeEmployees({ blocker: null });
    expect(await runAsTenant('uk', () => held.svc.activateIfDue('e1'))).toBe(true);
    const future = makeEmployees({ blocker: null, joiner: { id: 'e1', status: 'ONBOARDING', joiningDate: new Date('2026-12-14T00:00:00Z') } });
    expect(await runAsTenant('uk', () => future.svc.activateIfDue('e1'))).toBe(false);
    const stillBlocked = makeEmployees({ blocker: 'No right to work check is on file' });
    expect(await runAsTenant('uk', () => stillBlocked.svc.activateIfDue('e1'))).toBe(false);
  });
});

describe('OnboardingService: completion', () => {
  function makeOnboarding(blocker: string | null) {
    const rtw = { workBlocker: vi.fn(async () => blocker) };
    const deps = [{ onboarding: { update: vi.fn() } }, {}, {}, {}, {}, {}, {}, {}, { record: vi.fn() }, {}, rtw];
    const svc = new (OnboardingService as unknown as new (...a: unknown[]) => OnboardingService)(...deps);
    const internals = svc as unknown as { mustLoad: () => Promise<unknown>; apply: () => Promise<unknown>; detail: () => Promise<unknown> };
    internals.mustLoad = vi.fn(async () => ({ id: 'ob1', status: 'IN_PROGRESS', steps: [] }));
    internals.apply = vi.fn(async () => undefined);
    internals.detail = vi.fn(async () => ({}));
    return { svc, internals };
  }

  it('HR cannot override onboarding to complete for a UK joiner without a valid check', async () => {
    const { svc, internals } = makeOnboarding('No right to work check is on file');
    const err = await runAsTenant('uk', () => svc.override('e1', 'Documents seen in person')).catch((e) => e);
    expect((err as { status?: number }).status).toBe(409);
    expect(internals.apply).not.toHaveBeenCalled();
  });

  it('the override still works when the check is on file (and always for India)', async () => {
    const { svc, internals } = makeOnboarding(null);
    await runAsTenant('in', () => svc.override('e1', 'Documents seen in person'));
    expect(internals.apply).toHaveBeenCalledWith(expect.anything(), { type: 'OVERRIDE' });
  });
});
