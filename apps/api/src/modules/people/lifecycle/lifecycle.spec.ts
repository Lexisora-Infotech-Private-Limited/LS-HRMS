import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FinComplianceItem } from '@lexisora/shared';
import { runWithContext } from '../../../core/context/request-context';
import { cacheRegion } from '../../../core/region/region-cache';
import { ComplianceRegistry, sortCompliance } from '../../../core/registry/compliance.registry';
import { filingAlerts, filingAlertTitle, filingComplianceItems } from '../../finance/filing-deadlines';
import { addMonthsKey, daysBetween, defaultProbationEnd, expiryReminderDue, expirySeverity, movesFromChange, probationReminderDue, probationState, validateProposedLastDay } from './lifecycle.rules';
import { LifecycleService } from './lifecycle.service';

const TODAY = '2026-12-07'; // a Monday
const d = (k: string) => new Date(`${k}T00:00:00.000Z`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T06:00:00Z`));
});
afterEach(() => {
  vi.useRealTimers();
  cacheRegion('uk', 'IN');
});

describe('lifecycle rules', () => {
  it('adds calendar months, clamping to the end of a short month', () => {
    expect(addMonthsKey('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsKey('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsKey('2026-06-15', 6)).toBe('2026-12-15');
    expect(addMonthsKey('2026-09-30', 6)).toBe('2027-03-30');
  });

  it('probation applies to new joiners per company policy, never to interns or with 0 months', () => {
    expect(defaultProbationEnd('2026-12-01', 'FULL_TIME', 6)).toBe('2027-06-01');
    expect(defaultProbationEnd('2026-12-01', 'CONTRACT', 3)).toBe('2027-03-01');
    expect(defaultProbationEnd('2026-12-01', 'INTERN', 6)).toBeNull();
    expect(defaultProbationEnd('2026-12-01', 'FULL_TIME', 0)).toBeNull();
    expect(defaultProbationEnd(null, 'FULL_TIME', 6)).toBeNull();
  });

  it('probation state: on probation → review due (14 days) → overdue; confirmed wins', () => {
    const p = (end: string | null, confirmed: string | null = null) => probationState({ probationEndDate: end, confirmationDate: confirmed, status: 'ACTIVE' }, TODAY);
    expect(p('2027-03-01')).toEqual({ state: 'IN_PROBATION', daysLeft: 84 });
    expect(p('2026-12-21')).toEqual({ state: 'DUE', daysLeft: 14 });
    expect(p('2026-12-07')).toEqual({ state: 'DUE', daysLeft: 0 });
    expect(p('2026-12-06')).toEqual({ state: 'OVERDUE', daysLeft: -1 });
    expect(p('2026-12-06', '2026-12-01').state).toBe('CONFIRMED');
    expect(p(null).state).toBe('NONE');
    expect(probationState({ probationEndDate: '2026-12-01', confirmationDate: null, status: 'EXITED' }, TODAY).state).toBe('NONE');
  });

  it('reminder days', () => {
    expect([14, 7, 0].every(probationReminderDue)).toBe(true);
    expect([13, 8, 1, -1].some(probationReminderDue)).toBe(false);
    expect([30, 7, 0, -1].every((n) => expiryReminderDue(n, 30))).toBe(true);
    expect(expiryReminderDue(29, 30)).toBe(false);
    expect(expiryReminderDue(45, 45)).toBe(true);
  });

  it('expiry severity', () => {
    expect(expirySeverity('2026-12-06', TODAY, 30)).toBe('overdue');
    expect(expirySeverity('2026-12-07', TODAY, 30)).toBe('due');
    expect(expirySeverity('2027-01-06', TODAY, 30)).toBe('due');
    expect(expirySeverity('2027-01-07', TODAY, 30)).toBe('ok');
    expect(expirySeverity(null, TODAY, 30)).toBeNull();
    expect(daysBetween('2026-12-07', '2027-01-06')).toBe(30);
  });

  it('a proposed last day cannot be in the past or more than a year away', () => {
    expect(validateProposedLastDay(TODAY, null)).toBeNull();
    expect(validateProposedLastDay(TODAY, '2027-01-06')).toBeNull();
    expect(validateProposedLastDay(TODAY, '2026-12-06')).toMatch(/before today/);
    expect(validateProposedLastDay(TODAY, '2028-01-01')).toMatch(/within a year/);
  });

  it('profile edits imply career moves only for designation, department and manager', () => {
    expect(movesFromChange({ phone: ['1', '2'], designationId: ['d1', 'd2'], departmentId: ['x', 'y'], managerId: [null, 'm1'] })).toEqual([
      { type: 'DESIGNATION_CHANGE', field: 'designationId', from: 'd1', to: 'd2' },
      { type: 'TRANSFER', field: 'departmentId', from: 'x', to: 'y' },
      { type: 'MANAGER_CHANGE', field: 'managerId', from: null, to: 'm1' },
    ]);
    expect(movesFromChange({ phone: ['1', '2'] })).toEqual([]);
  });
});

// ── Service ────────────────────────────────────────────────────────────────

type Emp = Record<string, unknown>;
function makeSvc(opts: { emp?: Emp; settings?: Record<string, unknown> } = {}) {
  const emp: Emp = { id: 'e1', fullName: 'Asha Kumar', empCode: 'LX-0100', status: 'ACTIVE', employmentType: 'FULL_TIME', joiningDate: d('2026-06-08'), probationEndDate: d('2026-12-08'), confirmationDate: null, contractEndDate: null, managerId: 'm1', designationId: 'des1', departmentId: 'dep1', deletedAt: null, ...opts.emp };
  const prisma = {
    employee: {
      findUnique: vi.fn(async () => emp),
      findMany: vi.fn(async () => [] as unknown[]),
      update: vi.fn(async () => emp),
      count: vi.fn(async () => 0),
    },
    careerEvent: { create: vi.fn(), createMany: vi.fn(), findMany: vi.fn(async () => []) },
    resignationRequest: {
      findFirst: vi.fn(async () => null as unknown),
      findUnique: vi.fn(async () => null as unknown),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'r1', status: 'SUBMITTED', decidedByName: null, decidedAt: null, decisionNote: null, ...data })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'r1', employeeId: 'e1', submittedOn: d(TODAY), proposedLastDay: null, reason: 'Moving city', ...data })),
      count: vi.fn(async () => 0),
    },
    designation: { findMany: vi.fn(async () => [{ id: 'des1', name: 'Engineer' }, { id: 'des2', name: 'Senior Engineer' }]), findUnique: vi.fn(async () => ({ id: 'des2' })) },
    department: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => ({ id: 'dep2' })) },
    employeeDocument: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    rightToWorkCheck: { findMany: vi.fn(async () => []) },
    appraisalParticipant: { findMany: vi.fn(async () => []) },
    exitCase: { findMany: vi.fn(async () => []) },
  };
  const settings = { get: vi.fn(async () => opts.settings ?? {}), set: vi.fn() };
  const notify = { notify: vi.fn(), usersWithPermission: vi.fn(async () => ['u-hr']), usersForEmployees: vi.fn(async (ids: (string | null)[]) => ids.filter(Boolean).map((i) => `u-${i}`)) };
  const audit = { record: vi.fn() };
  const access = { resolveId: (id: string) => (id === 'me' ? 'e1' : id), assertCanView: vi.fn(async () => ({ self: false, hr: true, manager: false })), listScope: vi.fn(async () => null) };
  const employees = { update: vi.fn(async () => ({ ok: true })), startExit: vi.fn(async () => ({})) };
  const svc = new LifecycleService(prisma as never, settings as never, notify as never, audit as never, access as never, employees as never);
  return { svc, prisma, settings, notify, audit, access, employees, emp };
}

const HR = { tenantId: 't1', userId: 'u-hr', employeeId: 'e-hr', userName: 'Priya HR', permissions: new Set(['employees.manage', 'compliance.view', 'dashboard.view']) };
const SELF = { tenantId: 't1', userId: 'u-e1', employeeId: 'e1', userName: 'Asha Kumar', permissions: new Set(['dashboard.view']) };
const asHr = <T,>(fn: () => Promise<T>) => runWithContext(HR, fn);
const asSelf = <T,>(fn: () => Promise<T>) => runWithContext(SELF, fn);

describe('LifecycleService: probation', () => {
  it('new joiners get a probation end date from the company setting; existing dates are never overwritten', async () => {
    const { svc, prisma } = makeSvc({ emp: { joiningDate: d('2026-12-14'), probationEndDate: null }, settings: { probationMonths: 3 } });
    await asHr(() => svc.onEmployeeCreated('e1'));
    expect(prisma.employee.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { probationEndDate: d('2027-03-14') } });
    const kept = makeSvc();
    await asHr(() => kept.svc.onEmployeeCreated('e1'));
    expect(kept.prisma.employee.update).not.toHaveBeenCalled();
  });

  it('HR confirms: confirmation date, career event, audit and a note to the employee', async () => {
    const { svc, prisma, audit, notify } = makeSvc();
    await asHr(() => svc.confirmProbation('e1', { effectiveDate: '2026-12-08', note: 'Well done' }));
    expect(prisma.employee.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { confirmationDate: d('2026-12-08') } });
    expect(prisma.careerEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'PROBATION_CONFIRMED', toLabel: 'Confirmed', note: 'Well done', byName: 'Priya HR' }) });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'employee.probation_confirmed' }));
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.probationConfirmed', userIds: ['u-e1'] }));
  });

  it('cannot confirm twice, or before the joining date; only HR may confirm', async () => {
    const twice = makeSvc({ emp: { confirmationDate: d('2026-12-01') } });
    await expect(asHr(() => twice.svc.confirmProbation('e1', { effectiveDate: TODAY }))).rejects.toMatchObject({ status: 409 });
    const early = makeSvc();
    await expect(asHr(() => early.svc.confirmProbation('e1', { effectiveDate: '2026-01-01' }))).rejects.toMatchObject({ status: 400 });
    await expect(asSelf(() => early.svc.confirmProbation('e1', { effectiveDate: TODAY }))).rejects.toMatchObject({ status: 403 });
  });

  it('extending needs a later, future date and records the old and new end', async () => {
    const { svc, prisma } = makeSvc();
    await expect(asHr(() => svc.extendProbation('e1', { newEndDate: '2026-12-08', reason: 'More time' }))).rejects.toMatchObject({ status: 400 });
    await asHr(() => svc.extendProbation('e1', { newEndDate: '2027-03-08', reason: 'Targets not yet met' }));
    expect(prisma.employee.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { probationEndDate: d('2027-03-08') } });
    expect(prisma.careerEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ type: 'PROBATION_EXTENDED', note: 'Targets not yet met' }) });
  });
});

describe('LifecycleService: career history', () => {
  it('a promotion goes through the normal employee update (ID card, audit) carrying the career note', async () => {
    const { svc, employees, notify } = makeSvc();
    await asHr(() => svc.move('e1', { type: 'PROMOTION', effectiveDate: '2026-12-01', designationId: 'des2', note: 'Annual review' }));
    expect(employees.update).toHaveBeenCalledWith('e1', { designationId: 'des2' }, { career: { type: 'PROMOTION', effectiveDate: '2026-12-01', note: 'Annual review' } });
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.promoted' }));
  });

  it('refuses a move that changes nothing', async () => {
    const { svc } = makeSvc();
    await expect(asHr(() => svc.move('e1', { type: 'PROMOTION', effectiveDate: TODAY, designationId: 'des1' }))).rejects.toMatchObject({ status: 400 });
  });

  it('records a promotion as one event with names; a plain edit as one event per field', async () => {
    const promo = makeSvc();
    await asHr(() => promo.svc.onEmployeeUpdated({ employeeId: 'e1', changed: { designationId: ['des1', 'des2'] }, career: { type: 'PROMOTION', effectiveDate: '2026-12-01', note: 'Review' } }));
    expect(promo.prisma.careerEvent.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ type: 'PROMOTION', fromLabel: 'Engineer', toLabel: 'Senior Engineer', effectiveDate: d('2026-12-01'), note: 'Review' })] });
    const edit = makeSvc();
    await asHr(() => edit.svc.onEmployeeUpdated({ employeeId: 'e1', changed: { designationId: ['des1', 'des2'], phone: ['1', '2'] } }));
    expect(edit.prisma.careerEvent.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ type: 'DESIGNATION_CHANGE', fromLabel: 'Engineer', toLabel: 'Senior Engineer', effectiveDate: d(TODAY) })] });
    const none = makeSvc();
    await asHr(() => none.svc.onEmployeeUpdated({ employeeId: 'e1', changed: { phone: ['1', '2'] } }));
    expect(none.prisma.careerEvent.createMany).not.toHaveBeenCalled();
  });
});

describe('LifecycleService: resignation', () => {
  it('an active employee resigns; HR and the manager are told by email', async () => {
    const { svc, prisma, notify } = makeSvc();
    const r = await asSelf(() => svc.submitResignation({ reason: 'Moving city', proposedLastDay: '2027-01-06' }));
    expect(prisma.resignationRequest.create).toHaveBeenCalledWith({ data: { employeeId: 'e1', submittedOn: d(TODAY), proposedLastDay: d('2027-01-06'), reason: 'Moving city' } });
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.resignationSubmitted', userIds: ['u-hr', 'u-m1'], email: true }));
    expect(r).toMatchObject({ status: 'SUBMITTED', canWithdraw: true, canDecide: false });
  });

  it('only once, only while active, and not with a last day in the past', async () => {
    const dup = makeSvc();
    dup.prisma.resignationRequest.findFirst.mockResolvedValue({ id: 'r0', status: 'SUBMITTED' });
    await expect(asSelf(() => dup.svc.submitResignation({ reason: 'Moving city' }))).rejects.toMatchObject({ status: 409 });
    const notice = makeSvc({ emp: { status: 'NOTICE_PERIOD' } });
    await expect(asSelf(() => notice.svc.submitResignation({ reason: 'Moving city' }))).rejects.toMatchObject({ status: 409 });
    const past = makeSvc();
    await expect(asSelf(() => past.svc.submitResignation({ reason: 'Moving city', proposedLastDay: '2026-11-30' }))).rejects.toMatchObject({ status: 400 });
  });

  it('accepting opens the exit exactly like "Start exit", with the proposed last day', async () => {
    const { svc, prisma, employees } = makeSvc();
    prisma.resignationRequest.findUnique.mockResolvedValue({ id: 'r1', employeeId: 'e1', status: 'SUBMITTED', submittedOn: d(TODAY), proposedLastDay: d('2027-01-06'), reason: 'Moving city' });
    const r = await asHr(() => svc.decideResignation('r1', { decision: 'ACCEPT' }));
    expect(employees.startExit).toHaveBeenCalledWith('e1', { exitType: 'RESIGNATION', resignationDate: TODAY, lastWorkingDay: '2027-01-06', reason: 'Moving city' });
    expect(r.status).toBe('ACCEPTED');
  });

  it('declining needs a note and never starts an exit; HR cannot decide their own resignation', async () => {
    const { svc, prisma, employees } = makeSvc();
    prisma.resignationRequest.findUnique.mockResolvedValue({ id: 'r1', employeeId: 'e1', status: 'SUBMITTED', submittedOn: d(TODAY), proposedLastDay: null, reason: 'x' });
    await expect(asHr(() => svc.decideResignation('r1', { decision: 'DECLINE' }))).rejects.toMatchObject({ status: 400 });
    await asHr(() => svc.decideResignation('r1', { decision: 'DECLINE', note: 'Agreed to stay after our talk' }));
    expect(employees.startExit).not.toHaveBeenCalled();
    prisma.resignationRequest.findUnique.mockResolvedValue({ id: 'r2', employeeId: 'e-hr', status: 'SUBMITTED', submittedOn: d(TODAY), proposedLastDay: null, reason: 'x' });
    await expect(asHr(() => svc.decideResignation('r2', { decision: 'ACCEPT' }))).rejects.toMatchObject({ status: 403 });
  });

  it('the employee can withdraw only while it waits for HR', async () => {
    const { svc, prisma } = makeSvc();
    prisma.resignationRequest.findUnique.mockResolvedValue({ id: 'r1', employeeId: 'e1', status: 'ACCEPTED' });
    await expect(asSelf(() => svc.withdrawResignation('r1'))).rejects.toMatchObject({ status: 409 });
    prisma.resignationRequest.findUnique.mockResolvedValue({ id: 'r1', employeeId: 'someone-else', status: 'SUBMITTED' });
    await expect(asSelf(() => svc.withdrawResignation('r1'))).rejects.toMatchObject({ status: 404 });
  });
});

describe('LifecycleService: reminders and compliance', () => {
  it('reminds manager + HR 14 / 7 / 0 days before probation ends, and sends the Monday digest', async () => {
    const { svc, prisma, notify } = makeSvc();
    prisma.employee.findMany.mockImplementation((async (a: { where: Record<string, unknown> }) => {
      if ('probationEndDate' in a.where) return [{ id: 'e1', fullName: 'Asha Kumar', managerId: 'm1', probationEndDate: d('2026-12-14') }, { id: 'e2', fullName: 'Ravi Shah', managerId: null, probationEndDate: d('2026-11-30') }];
      return [];
    }) as never);
    const sent = await asHr(() => svc.remind(TODAY));
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.probationDue', title: "Asha Kumar's probation ends in 7 days", userIds: ['u-hr', 'u-m1'] }));
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.complianceDigest', title: 'Weekly compliance: 1 probation review overdue' }));
    expect(sent).toBe(2);
  });

  it('document expiry reminds the employee and HR', async () => {
    const { svc, prisma, notify } = makeSvc({ settings: { expiryWarningDays: 30 } });
    prisma.employeeDocument.findMany.mockResolvedValue([{ id: 'doc1', title: 'Passport', employeeId: 'e1', expiresOn: d('2027-01-06') }] as never);
    prisma.employee.findMany.mockImplementation((async (a: { where: Record<string, unknown> }) => ('id' in a.where ? [{ id: 'e1', fullName: 'Asha Kumar' }] : [])) as never);
    await asHr(() => svc.remind('2026-12-08')); // 29 days left: not a reminder day
    expect(notify.notify).not.toHaveBeenCalled();
    await asHr(() => svc.remind(TODAY)); // 30 days left: the start of the warning window
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.documentExpiring', title: 'Your Passport expires in 30 days', userIds: ['u-e1'] }));
    expect(notify.notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'people.documentExpiring', title: "Asha Kumar's Passport expires in 30 days", userIds: ['u-hr'] }));
  });

  it('compliance items need compliance.view and group by severity', async () => {
    const { svc, prisma } = makeSvc();
    expect(await asSelf(() => svc.complianceItems({ ...SELF } as never))).toEqual([]);
    prisma.employee.findMany.mockImplementation((async (a: { where: Record<string, unknown> }) => {
      if ('probationEndDate' in a.where) return [{ probationEndDate: d('2026-11-30'), confirmationDate: null, status: 'ACTIVE' }, { probationEndDate: d('2026-12-10'), confirmationDate: null, status: 'ACTIVE' }];
      if ('contractEndDate' in a.where) return [{ contractEndDate: d('2026-12-20') }];
      return [];
    }) as never);
    prisma.resignationRequest.count.mockResolvedValue(2);
    const items = await asHr(() => svc.complianceItems(HR as never));
    expect(items.map((i) => [i.key, i.severity, i.count])).toEqual([
      ['probation.overdue', 'overdue', 1],
      ['probation.due', 'due', 1],
      ['contracts.due', 'due', 1],
      ['resignations', 'due', 2],
    ]);
  });

  it('UK tenants also see right to work gaps; India tenants never do', async () => {
    cacheRegion('uk', 'GB');
    const { svc, prisma } = makeSvc();
    prisma.employee.findMany.mockImplementation((async (a: { where: Record<string, unknown>; select?: Record<string, unknown> }) => (a.select && 'id' in a.select && Object.keys(a.select).length === 1 ? [{ id: 'e1' }, { id: 'e2' }] : [])) as never);
    prisma.rightToWorkCheck.findMany.mockResolvedValue([{ employeeId: 'e1', result: 'TIME_LIMITED', permissionExpiresOn: d('2026-12-01'), followUpOn: null }] as never);
    const uk = await runWithContext({ ...HR, tenantId: 'uk' }, () => svc.complianceItems({ ...HR, tenantId: 'uk' } as never));
    expect(uk.find((i) => i.key === 'rtw.missing')).toMatchObject({ count: 1, severity: 'overdue' });
    expect(uk.find((i) => i.key === 'rtw.overdue')).toMatchObject({ count: 1 });
    const india = await asHr(() => svc.complianceItems(HR as never));
    expect(india.some((i) => i.area === 'Right to work')).toBe(false);
  });
});

describe('Compliance registry', () => {
  it('merges providers, sorts overdue first, and survives a failing provider', async () => {
    const reg = new ComplianceRegistry();
    reg.register('a', async () => [{ key: 'x', area: 'Documents', title: 'x', severity: 'due', count: 2, detail: null, dueDate: '2026-12-20', link: '/' }]);
    reg.register('broken', async () => {
      throw new Error('boom');
    });
    reg.register('b', async () => [{ key: 'y', area: 'Tax filings', title: 'y', severity: 'overdue', count: 1, detail: null, dueDate: '2026-11-20', link: '/' }]);
    const o = await runWithContext(HR, () => reg.overview());
    expect(o.items.map((i) => i.key)).toEqual(['y', 'x']);
    expect([o.overdue, o.due]).toEqual([1, 2]);
  });

  it('sorts due items by earliest date', () => {
    const it = (key: string, dueDate: string | null) => ({ key, area: 'A', title: key, severity: 'due' as const, count: 1, detail: null, dueDate, link: '/' });
    expect(sortCompliance([it('late', '2027-01-01'), it('none', null), it('soon', '2026-12-10')]).map((i) => i.key)).toEqual(['soon', 'late', 'none']);
  });
});

describe('Filing deadlines (India GST/TDS, UK VAT/PAYE)', () => {
  const row = (over: Partial<FinComplianceItem>): FinComplianceItem => ({ key: 'gstr3b-2026-11', form: 'GSTR3B' as never, label: 'GSTR-3B', period: '2026-11', periodLabel: 'Nov 2026', dueDate: '2026-12-20', status: 'UPCOMING', daysLeft: 13, filedOn: null, ref: null, ...over });

  it('alerts 7 days and 1 day before, on the day and the day after; never for filed returns', () => {
    const cal = [row({ key: 'a', daysLeft: 7, status: 'DUE_SOON' }), row({ key: 'b', daysLeft: 1, status: 'DUE_SOON' }), row({ key: 'c', daysLeft: 0, status: 'DUE_SOON' }), row({ key: 'd', daysLeft: -1, status: 'OVERDUE' }), row({ key: 'e', daysLeft: 5, status: 'DUE_SOON' }), row({ key: 'f', daysLeft: 1, status: 'FILED' })];
    expect(filingAlerts(cal).map((c) => c.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(filingAlertTitle(row({ daysLeft: 1 }))).toBe('GSTR-3B for Nov 2026 is due in 1 day');
    expect(filingAlertTitle(row({ daysLeft: -1 }))).toBe('GSTR-3B for Nov 2026 is overdue');
  });

  it('becomes Compliance centre rows for overdue and due-soon returns only', () => {
    const items = filingComplianceItems([row({ key: 'a', status: 'OVERDUE', daysLeft: -3, dueDate: '2026-12-04' }), row({ key: 'b', status: 'DUE_SOON', daysLeft: 4 }), row({ key: 'c', status: 'UPCOMING' }), row({ key: 'd', status: 'FILED' })]);
    expect(items.map((i) => [i.key, i.severity, i.area])).toEqual([
      ['filing.a', 'overdue', 'Tax filings'],
      ['filing.b', 'due', 'Tax filings'],
    ]);
  });
});
