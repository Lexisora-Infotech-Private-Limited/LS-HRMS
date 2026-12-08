import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithContext, type RequestContext } from '../context/request-context';
import { RolesService } from '../../modules/platform/rbac/roles.service';
import { cacheRegion, regionOfTenant } from './region-cache';
import { REGION_TAX_IDS_KEY, RegionService } from './region.service';

/** Country switch: who may switch, what blocks it, and what it must never touch. */

const ctx = (roleKey: string, extra: Partial<RequestContext> = {}): RequestContext => ({
  tenantId: 't1',
  userId: 'u1',
  roleKey,
  permissions: new Set(['region.manage']),
  ...extra,
});
// The region belongs to Lexisora: only a platform administrator may read or switch it.
const admin = ctx('admin', { isPlatformAdmin: true });
const hr = ctx('hr'); // holds region.manage (e.g. granted before it became Admin-only) but is not Admin
const statusOf = (e: unknown) => (e as { status?: number }).status;
const codeOf = (e: unknown) => ((e as { getResponse?: () => { code?: string } }).getResponse?.() ?? {}).code;

function makeRegion(opts: { region?: 'IN' | 'GB'; gstin?: string | null; counts?: Partial<Record<'runs' | 'invoices' | 'purchases' | 'vouchers', number>>; taxIds?: Record<string, string | null> } = {}) {
  const tenant = { id: 't1', region: opts.region ?? 'IN', gstin: opts.gstin === undefined ? '24AAACL1234F1Z5' : opts.gstin, timezone: 'Asia/Kolkata' };
  const c = { runs: 0, invoices: 0, purchases: 0, vouchers: 0, ...opts.counts };
  let stored: Record<string, unknown> = opts.taxIds ? { [REGION_TAX_IDS_KEY]: opts.taxIds } : {};
  const prisma = {
    raw: {
      tenant: {
        findUniqueOrThrow: vi.fn(async () => ({ ...tenant })),
        update: vi.fn(async (a: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(tenant, a.data)),
        findMany: vi.fn(async () => [{ id: 't1', region: tenant.region }]),
      },
    },
    payrollRun: { count: vi.fn(async () => c.runs) },
    invoice: { count: vi.fn(async () => c.invoices) },
    purchase: { count: vi.fn(async () => c.purchases) },
    voucher: { count: vi.fn(async () => c.vouchers) },
    workLocation: { updateMany: vi.fn(async () => ({ count: 1 })), count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
    holiday: { count: vi.fn(async () => 0) },
    leaveType: { count: vi.fn(async () => 0) },
    employee: { findMany: vi.fn(async () => []) },
    employeePayrollProfile: { findMany: vi.fn(async () => []) },
    rightToWorkCheck: { findMany: vi.fn(async () => []) },
  };
  const audit = { record: vi.fn(async () => undefined) };
  const realtime = { toTenant: vi.fn() };
  const settings = {
    get: vi.fn(async (key: string, fallback: unknown) => (key in stored ? stored[key] : fallback)),
    set: vi.fn(async (key: string, value: unknown) => {
      stored = { ...stored, [key]: value };
    }),
  };
  const svc = new RegionService(prisma as never, audit as never, realtime as never, settings as never);
  return { svc, prisma, audit, realtime, settings, tenant };
}

afterEach(() => {
  cacheRegion('t1', 'IN');
  cacheRegion('t2', 'IN');
});

describe('country switch: who may switch', () => {
  it('a Lexisora platform admin can switch India → United Kingdom', async () => {
    const { svc, tenant } = makeRegion();
    await runWithContext(admin, () => svc.setRegion({ region: 'GB' }));
    expect(tenant.region).toBe('GB');
    expect(regionOfTenant('t1')).toBe('GB');
  });

  // A customer's own Admin / CEO included: the country is set by Lexisora when it provisions the tenant.
  for (const role of ['admin', 'hr', 'manager', 'lead', 'employee']) {
    it(`a tenant ${role} is refused even when holding region.manage`, async () => {
      const { svc, prisma } = makeRegion();
      const err = await runWithContext(ctx(role), () => svc.setRegion({ region: 'GB' })).catch((e) => e);
      expect(statusOf(err)).toBe(403);
      expect(prisma.raw.tenant.update).not.toHaveBeenCalled();
    });
  }

  it('a tenant user, Admin / CEO included, cannot read the region page or set the VAT number either', async () => {
    const { svc } = makeRegion({ region: 'GB', gstin: null });
    for (const who of [hr, ctx('admin')]) {
      expect(statusOf(await runWithContext(who, () => svc.status()).catch((e) => e))).toBe(403);
      expect(statusOf(await runWithContext(who, () => svc.setCompanyTax({ vatNumber: 'GB980780684' })).catch((e) => e))).toBe(403);
    }
  });
});

describe('country switch: audit, scope and history', () => {
  it('records an audit event with from/to and tells the tenant (and only that tenant)', async () => {
    const { svc, audit, realtime } = makeRegion();
    await runWithContext(admin, () => svc.setRegion({ region: 'GB' }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'region.changed', entity: 'Tenant', entityId: 't1', meta: expect.objectContaining({ from: 'IN', to: 'GB', forced: false }) }));
    expect(realtime.toTenant).toHaveBeenCalledWith('t1', 'region.changed', { region: 'GB' });
  });

  it('updates only the caller tenant row and only region, timezone and tax number', async () => {
    const { svc, prisma } = makeRegion();
    await runWithContext(admin, () => svc.setRegion({ region: 'GB' }));
    expect(prisma.raw.tenant.update).toHaveBeenCalledOnce();
    const call = prisma.raw.tenant.update.mock.calls[0]![0];
    expect(call.where).toEqual({ id: 't1' });
    expect(Object.keys(call.data).sort()).toEqual(['gstin', 'region', 'timezone']);
    // Work locations: only their time zone moves (the call runs in the tenant-scoped client).
    expect(prisma.workLocation.updateMany).toHaveBeenCalledWith({ where: { timezone: 'Asia/Kolkata' }, data: { timezone: 'Europe/London' } });
  });

  it('never writes payroll, invoice, purchase or ledger rows (history is kept as calculated)', async () => {
    const { svc, prisma } = makeRegion();
    await runWithContext(admin, () => svc.setRegion({ region: 'GB' }));
    for (const model of [prisma.payrollRun, prisma.invoice, prisma.purchase, prisma.voucher]) expect(Object.keys(model)).toEqual(['count']);
  });

  it("does not change another tenant's region", async () => {
    cacheRegion('t2', 'GB');
    const { svc } = makeRegion({ region: 'GB', gstin: null });
    await runWithContext(admin, () => svc.setRegion({ region: 'IN' }));
    expect(regionOfTenant('t1')).toBe('IN');
    expect(regionOfTenant('t2')).toBe('GB');
  });
});

describe('country switch: blockers', () => {
  for (const [key, label] of [
    ['runs', 'finalised pay run'],
    ['invoices', 'issued invoice'],
    ['purchases', 'recorded purchase bill'],
    ['vouchers', 'posted ledger voucher'],
  ] as const) {
    it(`is blocked by a ${label}`, async () => {
      const { svc, prisma } = makeRegion({ counts: { [key]: 1 } });
      const err = await runWithContext(admin, () => svc.setRegion({ region: 'GB' })).catch((e) => e);
      expect(statusOf(err)).toBe(409);
      expect(codeOf(err)).toBe('REGION_LOCKED');
      expect(String((err as Error).message)).toContain(label);
      expect(prisma.raw.tenant.update).not.toHaveBeenCalled();
    });
  }

  it('blockers hold without force; a Lexisora platform admin can force past them', async () => {
    const blocked = makeRegion({ counts: { runs: 2 } });
    expect(statusOf(await runWithContext(admin, () => blocked.svc.setRegion({ region: 'GB' })).catch((e) => e))).toBe(409);
    const forced = makeRegion({ counts: { runs: 2 } });
    await runWithContext(ctx('admin', { isPlatformAdmin: true }), () => forced.svc.setRegion({ region: 'GB', force: true }));
    expect(forced.tenant.region).toBe('GB');
    expect(forced.audit.record).toHaveBeenCalledWith(expect.objectContaining({ meta: expect.objectContaining({ forced: true }) }));
  });
});

describe('country switch: company tax numbers survive a round trip', () => {
  it('India GSTIN is parked on IN → GB and restored on GB → IN', async () => {
    const r = makeRegion({ gstin: '24AAACL1234F1Z5' });
    await runWithContext(admin, () => r.svc.setRegion({ region: 'GB' }));
    expect(r.tenant.gstin).toBeNull();
    expect(r.settings.set).toHaveBeenCalledWith(REGION_TAX_IDS_KEY, { IN: '24AAACL1234F1Z5' });

    r.tenant.gstin = 'GB980780684'; // VAT number entered while in the UK
    await runWithContext(admin, () => r.svc.setRegion({ region: 'IN' }));
    expect(r.tenant.gstin).toBe('24AAACL1234F1Z5');

    await runWithContext(admin, () => r.svc.setRegion({ region: 'GB' }));
    expect(r.tenant.gstin).toBe('GB980780684');
  });
});

describe('region cache at startup', () => {
  it('retries a failed load', async () => {
    const { svc, prisma } = makeRegion({ region: 'GB' });
    prisma.raw.tenant.findMany.mockRejectedValueOnce(new Error('db down')).mockRejectedValueOnce(new Error('db down'));
    await svc.loadAtStartup(5, 0);
    expect(regionOfTenant('t1')).toBe('GB');
  });

  it('refuses to start rather than treat every UK tenant as India', async () => {
    const { svc, prisma } = makeRegion();
    prisma.raw.tenant.findMany.mockRejectedValue(new Error('db down'));
    await expect(svc.loadAtStartup(3, 0)).rejects.toThrow(/refusing to start/);
  });
});

describe('Roles & access: region.manage is Admin-only', () => {
  function makeRoles(role: { id: string; key: string; isSystem: boolean; permissions: string[] }) {
    const prisma = {
      role: {
        findUnique: vi.fn(async () => ({ ...role, name: role.key, description: null, createdAt: new Date(), _count: { users: 1 } })),
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => [{ key: 'admin' }, { key: 'hr' }]),
        update: vi.fn(async (a: { data: { permissions: string[] } }) => ({ ...role, ...a.data, name: role.key, description: null, createdAt: new Date(), _count: { users: 1 } })),
        create: vi.fn(async (a: { data: Record<string, unknown> }) => ({ id: 'r-new', ...a.data, createdAt: new Date(), _count: { users: 0 } })),
      },
      subscription: { findFirst: vi.fn(async () => ({ planCode: 'ENTERPRISE', status: 'ACTIVE' })) },
      user: { findUnique: vi.fn(async () => ({ roleId: 'r-admin' })), findMany: vi.fn(async () => []) },
    };
    const svc = new RolesService(prisma as never, { record: vi.fn() } as never, { notify: vi.fn() } as never, { toTenant: vi.fn(), toUsers: vi.fn() } as never);
    return { svc, prisma };
  }

  it('cannot be granted to HR', async () => {
    const { svc, prisma } = makeRoles({ id: 'r-hr', key: 'hr', isSystem: true, permissions: ['employees.view'] });
    const err = await runWithContext(admin, () => svc.setPermission('r-hr', 'region.manage', true)).catch((e) => e);
    expect(statusOf(err)).toBe(409);
    expect(codeOf(err)).toBe('ADMIN_ONLY_PERMISSION');
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  it('cannot be smuggled in through a bulk replace', async () => {
    const { svc } = makeRoles({ id: 'r-mgr', key: 'manager', isSystem: true, permissions: ['employees.view'] });
    expect(codeOf(await runWithContext(admin, () => svc.setAll('r-mgr', ['employees.view', 'region.manage'])).catch((e) => e))).toBe('ADMIN_ONLY_PERMISSION');
  });

  it('is not copied into a new custom role', async () => {
    const { svc, prisma } = makeRoles({ id: 'r-admin', key: 'admin', isSystem: true, permissions: ['employees.view', 'region.manage'] });
    await runWithContext(admin, () => svc.create({ name: 'Deputy admin', copyFromRoleId: 'r-admin' }));
    expect(prisma.role.create.mock.calls[0]![0].data.permissions).toEqual(['employees.view']);
  });

  it('the Admin role can still hold it', async () => {
    const { svc, prisma } = makeRoles({ id: 'r-admin', key: 'admin', isSystem: true, permissions: ['employees.view'] });
    await runWithContext(admin, () => svc.setPermission('r-admin', 'region.manage', true));
    expect(prisma.role.update).toHaveBeenCalledOnce();
  });
});
