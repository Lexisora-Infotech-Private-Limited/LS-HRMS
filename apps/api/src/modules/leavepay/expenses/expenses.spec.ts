import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EXPENSE_POLICY, expensePolicyErrors, type ExpensePolicy } from '@lexisora/shared';
import { runWithContext } from '../../../core/context/request-context';
import { OrgService } from '../../../core/org/org.service';
import { fakeTable } from '../../../core/testing/fake-prisma';
import { ExpensesService } from './expenses.service';

const TODAY = '2026-12-07';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T06:00:00Z`));
});
afterEach(() => vi.useRealTimers());

const person = (id: string, fullName: string, managerId: string | null, permissions: string[]) => ({ id, fullName, managerId, status: 'ACTIVE', user: { status: 'ACTIVE', role: { permissions } } });

function setup(opts: { delegations?: any[]; policy?: ExpensePolicy } = {}) {
  const prisma: any = {
    employee: fakeTable([
      person('e1', 'Asha Kumar', 'm1', ['expenses.self']),
      person('m1', 'Meena Rao', 'd1', ['expenses.self', 'expenses.approve']),
      person('d1', 'Dev Iyer', null, ['expenses.self', 'expenses.approve']),
      person('solo', 'Solo Founder', null, ['expenses.self']),
      person('hr1', 'Priya HR', null, ['*']),
    ]),
    approvalDelegation: fakeTable(opts.delegations ?? []),
    expenseClaim: fakeTable([], { status: 'SUBMITTED', escalatedAt: null, payrollAdjustmentId: null, reimbursedVia: null, reimbursedAt: null, decidedAt: null, decidedByName: null, decisionComment: null }),
    payrollAdjustment: fakeTable([], { status: 'PENDING', appliedRunId: null }),
    payrollRun: fakeTable([]),
    fileObject: fakeTable([
      { id: 'f1', ownerUserId: 'u-e1', mime: 'image/jpeg', size: 200_000 },
      { id: 'f2', ownerUserId: 'u-someone', mime: 'image/jpeg', size: 200_000 },
      { id: 'f3', ownerUserId: 'u-e1', mime: 'application/zip', size: 200_000 },
    ]),
  };
  const org = new OrgService(prisma);
  const audit = { record: vi.fn(async () => undefined) };
  const notifications = { notify: vi.fn(async () => undefined), usersForEmployees: vi.fn(async (ids: (string | null)[]) => ids.filter(Boolean).map((i) => `u-${i}`)), usersWithPermission: vi.fn(async () => ['u-hr1']) };
  let n = 0;
  const seq = { next: vi.fn(async () => `EXP-2026-${String(++n).padStart(5, '0')}`) };
  const settings = { get: vi.fn(async (_k: string, f: unknown) => opts.policy ?? f), set: vi.fn(async () => undefined) };
  const svc = new ExpensesService(prisma, audit as any, notifications as any, { toUser: vi.fn() } as any, seq as any, settings as any, org);
  return { prisma, svc, notifications };
}

const ctx = (employeeId: string, perms: string[]) => ({ tenantId: 't1', userId: `u-${employeeId}`, employeeId, userName: employeeId, permissions: new Set(perms) });
const as = <T,>(id: string, perms: string[], fn: () => Promise<T>) => runWithContext(ctx(id, perms), fn);
const EMP = ['expenses.self'];
const APPROVER = ['expenses.self', 'expenses.approve'];
const HR = ['expenses.self', 'expenses.approve', 'expenses.manage'];
const claim = (extra: Record<string, unknown> = {}) => ({ category: 'travel', title: 'Taxi to client', expenseDate: '2026-12-05', amountPaise: 45_000, receiptFileId: 'f1', ...extra });

describe('expense policy (pure)', () => {
  const p = DEFAULT_EXPENSE_POLICY;
  it('accepts a normal claim', () => {
    expect(expensePolicyErrors(claim(), p, TODAY)).toEqual({});
  });
  it('category must exist and be in use', () => {
    expect(expensePolicyErrors(claim({ category: 'yacht' }), p, TODAY).category).toBeTruthy();
    const off = { ...p, categories: p.categories.map((c) => (c.key === 'travel' ? { ...c, active: false } : c)) };
    expect(expensePolicyErrors(claim(), off, TODAY).category).toBeTruthy();
  });
  it('no future expenses, none older than maxAgeDays', () => {
    expect(expensePolicyErrors(claim({ expenseDate: '2026-12-08' }), p, TODAY).expenseDate).toMatch(/future/);
    expect(expensePolicyErrors(claim({ expenseDate: '2026-09-08' }), p, TODAY).expenseDate).toBeUndefined(); // 90 days
    expect(expensePolicyErrors(claim({ expenseDate: '2026-09-07' }), p, TODAY).expenseDate).toMatch(/90 days/);
  });
  it('per-claim limit and receipt rule are company policy', () => {
    const capped = { ...p, receiptRequiredAbovePaise: 50_000, categories: p.categories.map((c) => (c.key === 'meals' ? { ...c, maxPerClaimPaise: 100_000 } : c)) };
    expect(expensePolicyErrors(claim({ category: 'meals', amountPaise: 100_001 }), capped, TODAY).amountPaise).toMatch(/limited/);
    expect(expensePolicyErrors(claim({ receiptFileId: null, amountPaise: 50_000 }), capped, TODAY)).toEqual({});
    expect(expensePolicyErrors(claim({ receiptFileId: null, amountPaise: 50_001 }), capped, TODAY).receiptFileId).toMatch(/receipt/);
    expect(expensePolicyErrors(claim({ receiptFileId: null }), p, TODAY).receiptFileId).toMatch(/receipt/); // default: always
  });
});

describe('ExpensesService', () => {
  it('routes a claim to the reporting manager and tells them', async () => {
    const { svc, notifications } = setup();
    const r = await as('e1', EMP, () => svc.create(claim()));
    expect(r).toMatchObject({ claimNo: 'EXP-2026-00001', status: 'SUBMITTED', approverName: 'Meena Rao', categoryLabel: 'Travel', amountPaise: 45_000 });
    expect((notifications.notify.mock.calls as any[])[0][0]).toMatchObject({ userIds: ['u-m1'], type: 'expense.submitted' });
  });

  it('nobody on the line who can approve → HR queue', async () => {
    const { svc, prisma } = setup();
    await as('solo', EMP, () => svc.create(claim({ receiptFileId: null }))).catch(() => undefined); // default policy needs a receipt
    prisma.fileObject.rows.push({ id: 'f9', ownerUserId: 'u-solo', mime: 'application/pdf', size: 1000 });
    const r = await as('solo', EMP, () => svc.create(claim({ receiptFileId: 'f9' })));
    expect(r.approverName).toBe('HR');
    expect(prisma.expenseClaim.rows.at(-1)).toMatchObject({ approverEmployeeId: null, approverSource: 'HR' });
  });

  it('honours an active delegation', async () => {
    const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
    const { svc, prisma } = setup({ delegations: [{ id: 'dg', fromEmployeeId: 'm1', toEmployeeId: 'd1', startsOn: d(TODAY), endsOn: d('2026-12-10'), revokedAt: null, createdAt: new Date() }] });
    await as('e1', EMP, () => svc.create(claim()));
    expect(prisma.expenseClaim.rows[0]).toMatchObject({ approverEmployeeId: 'd1', approverSource: 'DELEGATED' });
  });

  it('receipts: must be your own upload, a photo or PDF, and used on one claim only', async () => {
    const { svc } = setup();
    await expect(as('e1', EMP, () => svc.create(claim({ receiptFileId: 'f2' })))).rejects.toMatchObject({ response: { code: 'EXPENSE_INVALID' } });
    await expect(as('e1', EMP, () => svc.create(claim({ receiptFileId: 'f3' })))).rejects.toMatchObject({ response: { message: 'The receipt must be a photo or a PDF' } });
    await as('e1', EMP, () => svc.create(claim()));
    await expect(as('e1', EMP, () => svc.create(claim()))).rejects.toMatchObject({ response: { code: 'RECEIPT_USED' } });
  });

  it('approval queues a non-taxable reimbursement for the next pay run', async () => {
    const { svc, prisma } = setup();
    const r = await as('e1', EMP, () => svc.create(claim()));
    const done = await as('m1', APPROVER, () => svc.decide(r.id, { decision: 'APPROVE' }));
    expect(done.status).toBe('APPROVED');
    expect(done.payPeriod).toBe('2026-12');
    expect(prisma.payrollAdjustment.rows[0]).toMatchObject({ employeeId: 'e1', type: 'REIMBURSEMENT', amountPaise: 45_000, forPeriod: '2026-12', taxable: false, pfApplicable: false, esiApplicable: false, sourceType: 'EXPENSE', sourceId: r.id });
    await expect(as('m1', APPROVER, () => svc.decide(r.id, { decision: 'REJECT', comment: 'late' }))).rejects.toMatchObject({ response: { code: 'NOT_PENDING' } });
  });

  it('who may decide: not yourself; only the routed approver, or HR', async () => {
    const { svc } = setup();
    const r = await as('e1', EMP, () => svc.create(claim()));
    await expect(as('e1', APPROVER, () => svc.decide(r.id, { decision: 'APPROVE' }))).rejects.toMatchObject({ status: 403 });
    await expect(as('d1', APPROVER, () => svc.decide(r.id, { decision: 'APPROVE' }))).rejects.toMatchObject({ status: 403 });
    await expect(as('hr1', HR, () => svc.decide(r.id, { decision: 'REJECT' }))).rejects.toMatchObject({ response: { code: 'COMMENT_REQUIRED' } });
    const x = await as('hr1', HR, () => svc.decide(r.id, { decision: 'REJECT', comment: 'Personal travel' }));
    expect(x).toMatchObject({ status: 'REJECTED', decisionComment: 'Personal travel' });
  });

  it('paid by payroll when the run is finalised; or marked paid outside payroll (which takes it out of the run)', async () => {
    const { svc, prisma } = setup();
    prisma.fileObject.rows.push({ id: 'f4', ownerUserId: 'u-e1', mime: 'image/png', size: 10 });
    const a = await as('e1', EMP, () => svc.create(claim()));
    const b = await as('e1', EMP, () => svc.create(claim({ receiptFileId: 'f4', amountPaise: 12_000 })));
    await as('m1', APPROVER, () => svc.decide(a.id, { decision: 'APPROVE' }));
    await as('m1', APPROVER, () => svc.decide(b.id, { decision: 'APPROVE' }));
    const [adjA, adjB] = prisma.payrollAdjustment.rows;
    // a: in the finalised run
    adjA.status = 'APPLIED';
    expect(await as('hr1', HR, () => svc.markPaidByPayroll([adjA.id]))).toBe(1);
    expect(prisma.expenseClaim.rows[0]).toMatchObject({ status: 'REIMBURSED', reimbursedVia: 'PAYROLL' });
    await expect(as('hr1', HR, () => svc.markPaid(a.id, { note: 'cash' }))).rejects.toMatchObject({ response: { code: 'NOT_APPROVED' } });
    // b: paid by bank transfer instead
    const paid = await as('hr1', HR, () => svc.markPaid(b.id, { note: 'NEFT ref 123' }));
    expect(paid).toMatchObject({ status: 'REIMBURSED', reimbursedVia: 'OUTSIDE', payPeriod: null });
    expect(adjB.status).toBe('CANCELLED');
    const mine = await as('e1', EMP, () => svc.mine());
    expect(mine.totals).toEqual({ pendingPaise: 0, approvedPaise: 0, paidThisYearPaise: 57_000 });
  });

  it('employees cancel only while waiting', async () => {
    const { svc } = setup();
    const r = await as('e1', EMP, () => svc.create(claim()));
    expect((await as('e1', EMP, () => svc.cancel(r.id))).status).toBe('CANCELLED');
    await expect(as('e1', EMP, () => svc.cancel(r.id))).rejects.toMatchObject({ response: { code: 'NOT_PENDING' } });
  });

  it('team list shows claims routed to me; HR also sees the unrouted queue; all = HR only', async () => {
    const { svc, prisma } = setup();
    prisma.fileObject.rows.push({ id: 'f9', ownerUserId: 'u-solo', mime: 'application/pdf', size: 1000 });
    await as('e1', EMP, () => svc.create(claim()));
    await as('solo', EMP, () => svc.create(claim({ receiptFileId: 'f9' })));
    expect((await as('m1', APPROVER, () => svc.list({ scope: 'team', status: 'SUBMITTED' }))).rows.map((r) => r.employeeName)).toEqual(['Asha Kumar']);
    expect((await as('hr1', HR, () => svc.list({ scope: 'team', status: 'SUBMITTED' }))).rows.map((r) => r.employeeName)).toEqual(['Solo Founder']);
    expect((await as('hr1', HR, () => svc.list({ scope: 'all', status: 'ALL' }))).counts.SUBMITTED).toBe(2);
    await expect(as('m1', APPROVER, () => svc.list({ scope: 'all', status: 'ALL' }))).rejects.toMatchObject({ status: 403 });
  });

  it('reminders and one-time escalation follow the company SLA', async () => {
    const { svc, prisma } = setup();
    await as('e1', EMP, () => svc.create(claim()));
    prisma.expenseClaim.rows[0].createdAt = new Date(Date.now() - 4 * 86_400_000);
    expect(await as('hr1', HR, () => svc.remindAndEscalate({ reminderHours: 24, escalateAfterDays: 3 }))).toEqual({ reminded: 0, escalated: 1 });
    expect(prisma.expenseClaim.rows[0]).toMatchObject({ approverEmployeeId: 'd1', approverSource: 'ESCALATED' });
    expect(await as('hr1', HR, () => svc.remindAndEscalate({ reminderHours: 24, escalateAfterDays: 3 }))).toEqual({ reminded: 1, escalated: 0 });
  });

  it('delegation hands waiting claims over and back', async () => {
    const { svc, prisma } = setup();
    await as('e1', EMP, () => svc.create(claim()));
    expect(await as('hr1', HR, () => svc.delegateAway('m1', 'd1'))).toBe(1);
    expect(prisma.expenseClaim.rows[0].approverEmployeeId).toBe('d1');
    expect(await as('hr1', HR, () => svc.delegationEnded('m1', 'd1'))).toBe(1);
    expect(prisma.expenseClaim.rows[0]).toMatchObject({ approverEmployeeId: 'm1', approverSource: 'RM' });
  });
});
