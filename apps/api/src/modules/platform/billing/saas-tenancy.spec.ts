import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatINR, formatRupees, setRegionResolver } from '@lexisora/shared';
import { runAsTenant, runWithContext } from '../../../core/context/request-context';
import { assertSeatFree, entitlementHooks, isWorkspaceSuspended, planPermissions } from '../../../core/auth/entitlement-hooks';
import { AuthService } from '../../../core/auth/auth.service';
import { EmployeesService } from '../../people/employees/employees.service';
import { BillingService } from './billing.service';
import { BillingJobs } from './billing.jobs';
import { EntitlementsGuard, invalidateEntitlements } from './entitlements.guard';
import { filterByPlan, isSuspended, suspendedBlocks } from './entitlements.logic';
import { EntitlementsService } from './entitlements.service';

/**
 * One SaaS, many companies: "Company A" (India, Free plan, 10 seats) and "Company B" (UK, Growth,
 * 25 seats) share the database. Plan features, seats and suspension are worked out per tenant
 * and never leak from one company to the other.
 */

type Sub = { planCode: string; quantity: number; status: string } | null;
type World = Record<string, { sub: Sub; tenantStatus: string; users: number }>;

function fakeRaw(world: World) {
  return {
    subscription: { findUnique: vi.fn(async ({ where }: { where: { tenantId: string } }) => world[where.tenantId]?.sub ?? null) },
    tenant: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (world[where.id] ? { status: world[where.id]!.tenantStatus } : null)) },
    user: { count: vi.fn(async ({ where }: { where: { tenantId: string } }) => world[where.tenantId]?.users ?? 0) },
    refreshToken: { updateMany: vi.fn(async () => ({ count: 3 })) },
  };
}

let world: World;
let raw: ReturnType<typeof fakeRaw>;

beforeEach(() => {
  invalidateEntitlements();
  world = {
    companyA: { sub: { planCode: 'FREE', quantity: 10, status: 'FREE' }, tenantStatus: 'FREE_TIER', users: 9 },
    companyB: { sub: { planCode: 'GROWTH', quantity: 25, status: 'ACTIVE' }, tenantStatus: 'ACTIVE', users: 25 },
    legacy: { sub: null, tenantStatus: 'ACTIVE', users: 400 },
  };
  raw = fakeRaw(world);
  new EntitlementsService({ raw } as never).onModuleInit();
});
afterEach(() => {
  delete entitlementHooks.planPermissions;
  delete entitlementHooks.assertSeatFree;
  delete entitlementHooks.isSuspended;
  setRegionResolver(() => 'IN');
});

describe('plan features (what each company may use)', () => {
  const hrKeys = ['attendance.self', 'leave.apply', 'payroll.manage', 'ledger.manage', 'branding.manage', 'employees.view'];

  it('Free drops paid modules; Growth keeps them; a workspace without a subscription keeps everything', () => {
    expect(filterByPlan({ planCode: 'FREE', status: 'FREE' }, hrKeys)).toEqual(['attendance.self', 'leave.apply', 'employees.view']);
    expect(filterByPlan({ planCode: 'GROWTH', status: 'ACTIVE' }, hrKeys)).toEqual(hrKeys);
    expect(filterByPlan(null, hrKeys)).toEqual(hrKeys);
  });

  it('a cancelled paid plan falls back to Free features; past due and read-only keep the plan', () => {
    expect(filterByPlan({ planCode: 'GROWTH', status: 'CANCELLED' }, hrKeys)).not.toContain('payroll.manage');
    expect(filterByPlan({ planCode: 'GROWTH', status: 'PAST_DUE' }, hrKeys)).toContain('payroll.manage');
    expect(filterByPlan({ planCode: 'GROWTH', status: 'READ_ONLY' }, hrKeys)).toContain('payroll.manage');
  });

  it('is worked out per tenant: Company A (Free) and Company B (Growth) never affect each other', async () => {
    expect(await planPermissions('companyA', hrKeys)).not.toContain('payroll.manage');
    expect(await planPermissions('companyB', hrKeys)).toContain('payroll.manage');
    expect(await planPermissions('legacy', hrKeys)).toEqual(hrKeys);
  });

  it('a downgrade takes effect once the cached subscription is dropped', async () => {
    expect(await planPermissions('companyB', ['payroll.manage'])).toEqual(['payroll.manage']);
    world.companyB!.sub = { planCode: 'FREE', quantity: 10, status: 'FREE' };
    invalidateEntitlements('companyB'); // billing / tenants services do this on every change
    expect(await planPermissions('companyB', ['payroll.manage'])).toEqual([]);
  });
});

describe('seats (how many employees can sign in)', () => {
  it('Free: the 10th user fits, the 11th is refused with 402 SEAT_LIMIT', async () => {
    await expect(assertSeatFree('companyA')).resolves.toBeUndefined();
    world.companyA!.users = 10;
    invalidateEntitlements();
    await expect(assertSeatFree('companyA')).rejects.toMatchObject({ status: 402, response: { code: 'SEAT_LIMIT' } });
  });

  it('Growth: limited to the purchased seats', async () => {
    await expect(assertSeatFree('companyB')).rejects.toMatchObject({ status: 402, response: { message: expect.stringContaining('All 25 seats are in use') } });
    world.companyB!.users = 24;
    await expect(assertSeatFree('companyB')).resolves.toBeUndefined();
  });

  it('no subscription (operator / legacy workspace): no limit', async () => {
    await expect(assertSeatFree('legacy')).resolves.toBeUndefined();
  });

  function makeEmployees() {
    const prisma = {
      employee: { findFirst: vi.fn(async () => null), findUnique: vi.fn(), update: vi.fn() },
      user: { findFirst: vi.fn(async () => null) },
      raw: { user: { update: vi.fn() } },
      $transaction: vi.fn(),
    };
    const deps = [prisma, {}, {}, {}, { record: vi.fn() }, { emit: vi.fn() }, {}, {}, {}, {}, {}, {}, {}, {}];
    const svc = new (EmployeesService as unknown as new (...a: unknown[]) => EmployeesService)(...deps);
    (svc as unknown as { findDuplicate: () => Promise<null> }).findDuplicate = vi.fn(async () => null);
    return { svc, prisma };
  }

  it('Add employee / import / hire all go through create(): a full workspace creates no login at all', async () => {
    world.companyA!.users = 10;
    const { svc, prisma } = makeEmployees();
    const err = await runWithContext({ tenantId: 'companyA', userId: 'u-hr', permissions: new Set() }, () =>
      svc.create({ fullName: 'Asha Kumar', officialEmail: 'asha@a.example', phone: '9876543210', departmentId: 'd', designationId: 'g', joiningDate: '2026-12-10' } as never),
    ).catch((e) => e);
    expect(err).toMatchObject({ status: 402, response: { code: 'SEAT_LIMIT' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('restoring a deleted employee gives the login back, so it needs a free seat too', async () => {
    world.companyA!.users = 10;
    const { svc, prisma } = makeEmployees();
    prisma.employee.findUnique.mockResolvedValue({ id: 'e1', status: 'ACTIVE', deletedAt: new Date(), user: { id: 'u1', passwordHash: 'x' } });
    const err = await runWithContext({ tenantId: 'companyA', userId: 'u-hr', permissions: new Set() }, () => svc.restore('e1')).catch((e) => e);
    expect(err).toMatchObject({ status: 402 });
    expect(prisma.employee.update).not.toHaveBeenCalled();
    expect(prisma.raw.user.update).not.toHaveBeenCalled();
  });
});

describe('suspension (period ended, invoice unpaid 30 days, or suspended by Lexisora)', () => {
  it('a suspended workspace is blocked on every request except signing out', () => {
    expect(suspendedBlocks('/employees', 'SUSPENDED', 'SUSPENDED')).toBe(true);
    expect(suspendedBlocks('/me', 'ACTIVE', 'SUSPENDED')).toBe(true);
    expect(suspendedBlocks('/auth/logout', 'SUSPENDED', 'SUSPENDED')).toBe(false);
    expect(suspendedBlocks('/employees', 'ACTIVE', 'READ_ONLY')).toBe(false);
    expect(isSuspended('SUSPENDED', null)).toBe(true);
  });

  function guardFor(method: string, url: string) {
    const ctx = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => ({ method, originalUrl: url }) }) };
    return new EntitlementsGuard({ raw } as never).canActivate(ctx as never);
  }

  it('the guard answers 403 WORKSPACE_SUSPENDED for reads too, and only for that tenant', async () => {
    world.companyB!.tenantStatus = 'SUSPENDED';
    world.companyB!.sub!.status = 'SUSPENDED';
    const asB = (fn: () => Promise<boolean>) => runWithContext({ tenantId: 'companyB', userId: 'u1', permissions: new Set() }, fn);
    const asA = (fn: () => Promise<boolean>) => runWithContext({ tenantId: 'companyA', userId: 'u2', permissions: new Set() }, fn);
    await expect(asB(() => guardFor('GET', '/api/v1/employees'))).rejects.toMatchObject({ status: 403, response: { code: 'WORKSPACE_SUSPENDED' } });
    await expect(asB(() => guardFor('POST', '/api/v1/auth/logout'))).resolves.toBe(true);
    await expect(asA(() => guardFor('GET', '/api/v1/employees'))).resolves.toBe(true);
    expect(await isWorkspaceSuspended('companyB')).toBe(true);
    expect(await isWorkspaceSuspended('companyA')).toBe(false);
  });

  it('a signed-in user of a suspended workspace cannot refresh the session; all its sessions end', async () => {
    world.companyB!.tenantStatus = 'SUSPENDED';
    const future = new Date(Date.now() + 86_400_000);
    const prisma = {
      raw: {
        refreshToken: { findUnique: vi.fn(async () => ({ id: 'rt1', userId: 'u1', tenantId: 'companyB', client: 'web', expiresAt: future, revokedAt: null, replacedBy: null })), updateMany: raw.refreshToken.updateMany, create: vi.fn(), update: vi.fn() },
        user: { findUnique: vi.fn(async () => ({ id: 'u1', status: 'ACTIVE' })) },
      },
    };
    const auth = new AuthService(prisma as never, { signAccess: vi.fn() } as never, {} as never, {} as never, { toUser: vi.fn(), toRoom: vi.fn() } as never);
    const err = await auth.refresh('token', {}).catch((e) => e);
    expect(err).toMatchObject({ status: 403, response: { code: 'WORKSPACE_SUSPENDED' } });
    expect(raw.refreshToken.updateMany).toHaveBeenCalledWith({ where: { tenantId: 'companyB', revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(prisma.raw.refreshToken.create).not.toHaveBeenCalled();
  });

  function makeBilling() {
    const prisma = {
      subscription: { update: vi.fn() },
      saasInvoice: { updateMany: vi.fn() },
      raw: { tenant: { update: vi.fn() }, refreshToken: { updateMany: vi.fn() }, user: { findMany: vi.fn(async () => [{ id: 'ops1' }]) } },
    };
    const notifications = { notify: vi.fn(), usersWithPermission: vi.fn(async () => ['u-admin']) };
    const audit = { record: vi.fn() };
    const realtime = { toTenant: vi.fn() };
    const svc = new BillingService(prisma as never, audit as never, notifications as never, realtime as never, {} as never, {} as never, {} as never);
    return { svc, prisma, notifications, audit, realtime };
  }

  it('dunning: 30 days unpaid suspends the workspace, mails the admins, then ends every session', async () => {
    const { svc, prisma, notifications, realtime } = makeBilling();
    const sub = { id: 's1', tenantId: 'companyB', status: 'READ_ONLY', pastDueSince: new Date(Date.now() - 31 * 86_400_000), graceEndsAt: null };
    await runAsTenant('companyB', () => svc.dunning(sub as never));
    expect(prisma.subscription.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { status: 'SUSPENDED' } });
    expect(prisma.raw.tenant.update).toHaveBeenCalledWith({ where: { id: 'companyB' }, data: { status: 'SUSPENDED' } });
    expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'billing.suspended', email: true }));
    expect(prisma.raw.refreshToken.updateMany).toHaveBeenCalledWith({ where: { tenantId: 'companyB', revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(realtime.toTenant).toHaveBeenCalledWith('companyB', 'billing.updated', { status: 'SUSPENDED' });
  });

  it('dunning: within 30 days nothing is suspended', async () => {
    const { svc, prisma } = makeBilling();
    await runAsTenant('companyB', () => svc.dunning({ id: 's1', tenantId: 'companyB', status: 'READ_ONLY', pastDueSince: new Date(Date.now() - 10 * 86_400_000) } as never));
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    expect(prisma.raw.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('Enterprise terms past their end date are reported to the Lexisora team daily (never auto-suspended)', async () => {
    const { svc, notifications } = makeBilling();
    const jobsPrisma = {
      raw: {
        subscription: { findMany: vi.fn(async () => [{ tenantId: 'companyB', currentPeriodEnd: new Date('2026-11-30T00:00:00Z') }]) },
        tenant: { findMany: vi.fn(async () => [{ id: 'companyB', name: 'Company B Ltd' }]) },
        user: { findFirst: vi.fn(async () => ({ tenantId: 'operator' })) },
      },
    };
    const jobs = new BillingJobs(jobsPrisma as never, svc);
    expect(await jobs.enterpriseTerms()).toBe(1);
    expect(notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'platform.enterprise_term_ended', title: 'Enterprise term ended: Company B Ltd', link: '/tenants' }));
  });
});

describe('Lexisora subscription prices are rupees for every company', () => {
  it('a UK workspace sees ₹ on billing amounts while its own payroll money stays in £', () => {
    setRegionResolver(() => 'GB');
    expect(formatRupees(17_900)).toBe('₹ 179');
    expect(formatINR(17_900)).toMatch(/^£179/);
    setRegionResolver(() => 'IN');
    expect(formatRupees(17_900)).toBe('₹ 179');
    expect(formatINR(17_900)).toBe('₹ 179');
  });
});
