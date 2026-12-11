import { Injectable } from '@nestjs/common';
import type { ExpenseClaim, Prisma } from '@prisma/client';
import {
  DEFAULT_EXPENSE_POLICY,
  EXPENSE_STATUSES,
  EXPENSE_STATUS_LABELS,
  expensePolicyErrors,
  expensePolicySchema,
  formatINR,
  zonedDateKey,
  type CreateExpenseInput,
  type DecideExpenseInput,
  type ExpenseListDto,
  type ExpenseListQuery,
  type ExpenseMineDto,
  type ExpensePolicy,
  type ExpenseRow,
  type ExpenseStatus,
  type MarkExpensePaidInput,
} from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { requireContext, type RequestContext } from '../../../core/context/request-context';
import { hasPerm } from '../../../core/auth/decorators';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../../core/http/errors';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { SequenceService } from '../../../core/registry/sequence.service';
import { SettingsService } from '../../../core/settings/settings.service';
import { OrgService } from '../../../core/org/org.service';

/** Who can decide a claim routed to them. */
export const EXPENSE_DECIDER_PERMS = ['expenses.approve', 'expenses.manage'] as const;
const POLICY_KEY = 'expenses.policy';
const RECEIPT_MIME = /^(image\/(png|jpe?g|webp|heic)|application\/pdf)$/;
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
const dayOf = (k: string) => new Date(`${k}T00:00:00.000Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Expense claims. Routing follows the reporting line like time off (first manager who can
 * approve expenses; delegation honoured; nobody → HR queue). Approved claims become a
 * non-taxable REIMBURSEMENT payroll adjustment for the next pay run (India and UK engines both
 * keep it out of tax / PF / ESI / NI) and turn "Paid" when that run is finalised.
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly seq: SequenceService,
    private readonly settings: SettingsService,
    private readonly org: OrgService,
  ) {}

  private today() {
    return zonedDateKey(new Date());
  }

  // ── Policy ───────────────────────────────────────────────────────────────

  policy(): Promise<ExpensePolicy> {
    return this.settings.get(POLICY_KEY, DEFAULT_EXPENSE_POLICY);
  }

  async savePolicy(input: ExpensePolicy): Promise<ExpensePolicy> {
    const p = expensePolicySchema.parse(input);
    const keys = p.categories.map((c) => c.key);
    if (new Set(keys).size !== keys.length) throw badRequest('Each category needs its own key', 'DUPLICATE_CATEGORY');
    await this.settings.set(POLICY_KEY, p);
    await this.audit.record({ action: 'expenses.policy.updated', entity: 'Setting', entityId: POLICY_KEY, meta: { categories: keys, receiptRequiredAbovePaise: p.receiptRequiredAbovePaise, maxAgeDays: p.maxAgeDays } });
    return p;
  }

  // ── Employee ─────────────────────────────────────────────────────────────

  async create(input: CreateExpenseInput): Promise<ExpenseRow> {
    const ctx = requireContext();
    const employeeId = this.org.myEmployeeId();
    const policy = await this.policy();
    const errs = expensePolicyErrors(input, policy, this.today());
    if (input.receiptFileId) {
      const f = await this.prisma.fileObject.findFirst({ where: { id: input.receiptFileId }, select: { ownerUserId: true, mime: true, size: true } });
      if (!f || f.ownerUserId !== ctx.userId) errs.receiptFileId = 'Upload the receipt again';
      else if (!RECEIPT_MIME.test(f.mime)) errs.receiptFileId = 'The receipt must be a photo or a PDF';
      else if (f.size > RECEIPT_MAX_BYTES) errs.receiptFileId = 'The receipt can be at most 10 MB';
    }
    if (Object.keys(errs).length) throw new AppError(422, 'EXPENSE_INVALID', Object.values(errs)[0]!, { fieldErrors: Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, [v]])) });
    if (input.receiptFileId && (await this.prisma.expenseClaim.findFirst({ where: { receiptFileId: input.receiptFileId, status: { notIn: ['CANCELLED', 'REJECTED'] } }, select: { id: true } }))) {
      throw new AppError(409, 'RECEIPT_USED', 'This receipt is already on another claim');
    }

    const me = await this.prisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { id: true, fullName: true, managerId: true } });
    const up = await this.org.approverUpChain(me.id, me.managerId, EXPENSE_DECIDER_PERMS);
    const year = this.today().slice(0, 4);
    const claimNo = await this.seq.next('expense.claim', { prefix: `EXP-${year}-`, pad: 5, period: year });
    const row = await this.prisma.expenseClaim.create({
      data: {
        claimNo,
        employeeId,
        category: input.category,
        title: input.title,
        description: input.description ?? null,
        expenseDate: dayOf(input.expenseDate),
        amountPaise: input.amountPaise,
        receiptFileId: input.receiptFileId ?? null,
        approverEmployeeId: up?.id ?? null,
        approverSource: up ? (up.delegatedFrom ? 'DELEGATED' : up.direct ? 'RM' : 'UPLINE') : 'HR',
      } as any,
    });
    await this.audit.record({ action: 'expense.submitted', entity: 'ExpenseClaim', entityId: row.id, meta: { claimNo, amountPaise: input.amountPaise, category: input.category } });
    const users = up ? await this.notifications.usersForEmployees([up.id]) : await this.notifications.usersWithPermission('expenses.manage');
    await this.notifications.notify({
      userIds: users,
      type: 'expense.submitted',
      title: `${me.fullName} claimed ${formatINR(input.amountPaise, { decimals: true })} · ${input.title}`,
      body: `${claimNo}${up?.delegatedFrom ? ` · you are covering for ${up.delegatedFrom.name}` : ''}`,
      link: '/expenses?tab=team',
      from: me.fullName,
    });
    for (const u of users) this.realtime.toUser(u, 'approvals.counts', {});
    return (await this.rows([row]))[0]!;
  }

  async mine(): Promise<ExpenseMineDto> {
    const employeeId = this.org.myEmployeeId();
    const rows = await this.prisma.expenseClaim.findMany({ where: { employeeId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const year = this.today().slice(0, 4);
    const sum = (f: (r: ExpenseClaim) => boolean) => rows.filter(f).reduce((s, r) => s + r.amountPaise, 0);
    return {
      rows: await this.rows(rows),
      totals: {
        pendingPaise: sum((r) => r.status === 'SUBMITTED'),
        approvedPaise: sum((r) => r.status === 'APPROVED'),
        paidThisYearPaise: sum((r) => r.status === 'REIMBURSED' && !!r.reimbursedAt && r.reimbursedAt.toISOString().startsWith(year)),
      },
      policy: await this.policy(),
    };
  }

  async cancel(id: string): Promise<ExpenseRow> {
    const employeeId = this.org.myEmployeeId();
    const r = await this.prisma.expenseClaim.findFirst({ where: { id, employeeId } });
    if (!r) throw notFound('Expense claim');
    const upd = await this.prisma.expenseClaim.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'CANCELLED', decidedAt: new Date() } });
    if (!upd.count) throw conflict('Only claims still waiting for approval can be cancelled', 'NOT_PENDING');
    await this.audit.record({ action: 'expense.cancelled', entity: 'ExpenseClaim', entityId: id });
    if (r.approverEmployeeId) for (const u of await this.notifications.usersForEmployees([r.approverEmployeeId])) this.realtime.toUser(u, 'approvals.counts', {});
    return (await this.rows([(await this.prisma.expenseClaim.findUnique({ where: { id } }))!]))[0]!;
  }

  // ── Approvers / HR ───────────────────────────────────────────────────────

  /** team = routed to me (HR: also the unrouted HR queue); all = everything (expenses.manage). */
  private scope(ctx: RequestContext, scope: 'team' | 'all'): Prisma.ExpenseClaimWhereInput {
    const manage = hasPerm(ctx, 'expenses.manage');
    if (scope === 'all') {
      if (!manage) throw forbidden('Only HR / finance can see every claim');
      return {};
    }
    const me = ctx.employeeId ?? '__none__';
    return { employeeId: { not: me }, OR: [{ approverEmployeeId: me }, ...(manage ? [{ approverEmployeeId: null }] : [])] };
  }

  async list(q: ExpenseListQuery): Promise<ExpenseListDto> {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'expenses.approve') && !hasPerm(ctx, 'expenses.manage')) throw forbidden();
    const base = this.scope(ctx, q.scope);
    const month = q.month ? { expenseDate: { gte: dayOf(`${q.month}-01`), lt: dayOf(nextMonthStart(q.month)) } } : {};
    const where: Prisma.ExpenseClaimWhereInput = { AND: [base, month, q.status === 'ALL' ? {} : { status: q.status }] };
    const [rows, grouped] = await Promise.all([
      this.prisma.expenseClaim.findMany({ where, orderBy: [{ createdAt: q.status === 'SUBMITTED' ? 'asc' : 'desc' }], take: 300 }),
      this.prisma.expenseClaim.groupBy({ by: ['status'], where: { AND: [base, month] }, _count: { _all: true } }),
    ]);
    const counts = Object.fromEntries(EXPENSE_STATUSES.map((s) => [s, 0])) as Record<ExpenseStatus, number>;
    for (const g of grouped) counts[g.status as ExpenseStatus] = g._count._all;
    return { rows: await this.rows(rows), counts, totalPaise: rows.reduce((s, r) => s + r.amountPaise, 0) };
  }

  async decide(id: string, input: DecideExpenseInput): Promise<ExpenseRow> {
    const ctx = requireContext();
    const r = await this.prisma.expenseClaim.findFirst({ where: { id } });
    if (!r) throw notFound('Expense claim');
    if (r.employeeId === ctx.employeeId) throw forbidden("You can't decide your own claim");
    const manage = hasPerm(ctx, 'expenses.manage');
    if (!manage && r.approverEmployeeId !== ctx.employeeId) throw forbidden('This claim is not routed to you');
    if (input.decision === 'REJECT' && !input.comment?.trim()) throw badRequest('Say why the claim is rejected', 'COMMENT_REQUIRED', { fieldErrors: { comment: ['Required when rejecting'] } });
    const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const upd = await this.prisma.expenseClaim.updateMany({
      where: { id, status: 'SUBMITTED' },
      data: { status, decidedAt: new Date(), decidedByName: ctx.userName ?? null, decisionComment: input.comment ?? null },
    });
    if (!upd.count) throw conflict('This claim was already decided or cancelled · refresh the list', 'NOT_PENDING');
    if (status === 'APPROVED') {
      // Paid with the next pay run: non-taxable, outside PF / ESI (India) and PAYE / NI (UK).
      const adj = await this.prisma.payrollAdjustment.create({
        data: {
          employeeId: r.employeeId,
          type: 'REIMBURSEMENT',
          amountPaise: r.amountPaise,
          forPeriod: this.today().slice(0, 7),
          taxable: false,
          pfApplicable: false,
          esiApplicable: false,
          sourceType: 'EXPENSE',
          sourceId: r.id,
          reason: `Expense ${r.claimNo}: ${r.title}`.slice(0, 120),
          createdByName: ctx.userName ?? 'Approver',
        } as any,
      });
      await this.prisma.expenseClaim.update({ where: { id }, data: { payrollAdjustmentId: adj.id } });
    }
    await this.audit.record({ action: `expense.${status.toLowerCase()}`, entity: 'ExpenseClaim', entityId: id, meta: { amountPaise: r.amountPaise, override: r.approverEmployeeId !== ctx.employeeId } });
    const users = await this.notifications.usersForEmployees([r.employeeId]);
    await this.notifications.notify({
      userIds: users,
      type: `expense.${status.toLowerCase()}`,
      title: status === 'APPROVED' ? `Expense approved: ${r.title} · paid with your next salary` : `Expense rejected: ${r.title}`,
      body: `${r.claimNo} · ${formatINR(r.amountPaise, { decimals: true })}${input.comment ? ` · ${input.comment}` : ''}`,
      link: '/expenses',
      from: ctx.userName ?? undefined,
      email: true,
    });
    for (const u of await this.notifications.usersForEmployees([r.approverEmployeeId, ctx.employeeId])) this.realtime.toUser(u, 'approvals.counts', {});
    return (await this.rows([(await this.prisma.expenseClaim.findUnique({ where: { id } }))!]))[0]!;
  }

  /** HR: paid some other way (cash, bank transfer). Takes it out of the next pay run. */
  async markPaid(id: string, input: MarkExpensePaidInput): Promise<ExpenseRow> {
    const ctx = requireContext();
    const r = await this.prisma.expenseClaim.findFirst({ where: { id } });
    if (!r) throw notFound('Expense claim');
    if (r.status !== 'APPROVED') throw conflict('Only approved, unpaid claims can be marked as paid', 'NOT_APPROVED');
    if (r.payrollAdjustmentId) {
      const a = await this.prisma.payrollAdjustment.findUnique({ where: { id: r.payrollAdjustmentId } });
      if (a?.status === 'APPLIED') throw conflict('This claim is already in a finalised pay run', 'IN_PAYROLL');
      const cancelled = await this.prisma.payrollAdjustment.updateMany({ where: { id: r.payrollAdjustmentId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      if (a && !cancelled.count && a.status !== 'CANCELLED') throw conflict('This claim is being paid in a pay run right now', 'IN_PAYROLL');
    }
    await this.prisma.expenseClaim.update({ where: { id }, data: { status: 'REIMBURSED', reimbursedVia: 'OUTSIDE', reimbursedAt: new Date(), reimbursementNote: input.note } });
    await this.audit.record({ action: 'expense.paid_outside_payroll', entity: 'ExpenseClaim', entityId: id, meta: { note: input.note } });
    await this.notifications.notify({ userIds: await this.notifications.usersForEmployees([r.employeeId]), type: 'expense.paid', title: `Expense paid: ${r.title}`, body: `${formatINR(r.amountPaise, { decimals: true })} · ${input.note}`, link: '/expenses', from: ctx.userName ?? undefined });
    return (await this.rows([(await this.prisma.expenseClaim.findUnique({ where: { id } }))!]))[0]!;
  }

  /** Called by payroll after a run is finalised: claims whose reimbursement was in it are paid. */
  async markPaidByPayroll(adjustmentIds: string[]): Promise<number> {
    if (!adjustmentIds.length) return 0;
    const upd = await this.prisma.expenseClaim.updateMany({ where: { status: 'APPROVED', payrollAdjustmentId: { in: adjustmentIds } }, data: { status: 'REIMBURSED', reimbursedVia: 'PAYROLL', reimbursedAt: new Date() } });
    return upd.count;
  }

  // ── Inbox / delegation / reminders ───────────────────────────────────────

  async pendingFor(ctx: RequestContext): Promise<{ count: number; oldestAt: Date | null }> {
    if (!ctx.employeeId && !hasPerm(ctx, 'expenses.manage')) return { count: 0, oldestAt: null };
    const where: Prisma.ExpenseClaimWhereInput = { AND: [this.scope(ctx, 'team'), { status: 'SUBMITTED' }] };
    const [count, oldest] = await Promise.all([
      this.prisma.expenseClaim.count({ where }),
      this.prisma.expenseClaim.findFirst({ where, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    return { count, oldestAt: oldest?.createdAt ?? null };
  }

  async delegateAway(fromId: string, toId: string): Promise<number> {
    if (!(await this.org.canAct(toId, EXPENSE_DECIDER_PERMS))) return 0;
    const upd = await this.prisma.expenseClaim.updateMany({ where: { approverEmployeeId: fromId, status: 'SUBMITTED', employeeId: { not: toId } }, data: { approverEmployeeId: toId, approverSource: 'DELEGATED' } });
    return upd.count;
  }

  async delegationEnded(_fromId: string, toId: string): Promise<number> {
    const open = await this.prisma.expenseClaim.findMany({ where: { approverEmployeeId: toId, approverSource: 'DELEGATED', status: 'SUBMITTED' }, select: { id: true, employeeId: true } });
    let moved = 0;
    for (const r of open) {
      const emp = await this.prisma.employee.findUnique({ where: { id: r.employeeId }, select: { managerId: true } });
      const up = await this.org.approverUpChain(r.employeeId, emp?.managerId ?? null, EXPENSE_DECIDER_PERMS);
      if (up?.id === toId) continue;
      await this.prisma.expenseClaim.update({ where: { id: r.id }, data: { approverEmployeeId: up?.id ?? null, approverSource: up ? (up.direct ? 'RM' : 'UPLINE') : 'HR' } });
      moved++;
    }
    return moved;
  }

  /** Daily: one reminder per approver for claims older than reminderHours; escalate past escalateAfterDays (once). */
  async remindAndEscalate(sla: { reminderHours: number; escalateAfterDays: number }, now = new Date()): Promise<{ reminded: number; escalated: number }> {
    const pending = await this.prisma.expenseClaim.findMany({ where: { status: 'SUBMITTED', createdAt: { lte: new Date(now.getTime() - sla.reminderHours * 3_600_000) } }, orderBy: { createdAt: 'asc' } });
    let escalated = 0;
    const waiting = new Map<string, number>();
    for (const r of pending) {
      const ageH = (now.getTime() - r.createdAt.getTime()) / 3_600_000;
      if (sla.escalateAfterDays > 0 && ageH >= sla.escalateAfterDays * 24 && !r.escalatedAt && r.approverEmployeeId) {
        const cur = await this.prisma.employee.findUnique({ where: { id: r.approverEmployeeId }, select: { managerId: true } });
        const next = cur ? await this.org.approverUpChain(r.approverEmployeeId, cur.managerId, EXPENSE_DECIDER_PERMS) : null;
        if (next && next.id !== r.employeeId && next.id !== r.approverEmployeeId) {
          await this.prisma.expenseClaim.update({ where: { id: r.id }, data: { approverEmployeeId: next.id, approverSource: 'ESCALATED', escalatedAt: now } });
          await this.audit.record({ action: 'expense.escalated', entity: 'ExpenseClaim', entityId: r.id, meta: { from: r.approverEmployeeId, to: next.id } });
          await this.notifications.notify({ userIds: await this.notifications.usersForEmployees([next.id, r.approverEmployeeId]), type: 'expense.escalated', title: `Expense claim escalated: ${r.title}`, body: `${r.claimNo} · waiting ${Math.floor(ageH / 24)} days · now with ${next.name}`, link: '/expenses?tab=team', email: true });
          escalated++;
          continue;
        }
      }
      const key = r.approverEmployeeId ?? '';
      waiting.set(key, (waiting.get(key) ?? 0) + 1);
    }
    for (const [approverId, n] of waiting) {
      const users = approverId ? await this.notifications.usersForEmployees([approverId]) : await this.notifications.usersWithPermission('expenses.manage');
      await this.notifications.notify({ userIds: users, type: 'expense.reminder', title: `Reminder: ${n} expense claim${n === 1 ? ' is' : 's are'} waiting for your decision`, link: '/expenses?tab=team' });
    }
    return { reminded: [...waiting.values()].reduce((s, n) => s + n, 0), escalated };
  }

  /** Receipt files: the claimant, the approver, and HR / finance. */
  async canOpenReceipt(fileId: string): Promise<boolean> {
    const ctx = requireContext();
    const r = await this.prisma.expenseClaim.findFirst({ where: { receiptFileId: fileId }, select: { employeeId: true, approverEmployeeId: true } });
    if (!r) return false;
    return r.employeeId === ctx.employeeId || r.approverEmployeeId === ctx.employeeId || hasPerm(ctx, 'expenses.manage');
  }

  // ── Rows ─────────────────────────────────────────────────────────────────

  async rows(list: ExpenseClaim[]): Promise<ExpenseRow[]> {
    if (!list.length) return [];
    const ctx = requireContext();
    const manage = hasPerm(ctx, 'expenses.manage');
    const policy = await this.policy();
    const labels = new Map(policy.categories.map((c) => [c.key, c.label]));
    const empIds = [...new Set(list.flatMap((r) => [r.employeeId, r.approverEmployeeId].filter((x): x is string => !!x)))];
    const names = new Map((await this.prisma.employee.findMany({ where: { id: { in: empIds } }, select: { id: true, fullName: true } })).map((e) => [e.id, e.fullName]));
    const adjIds = list.map((r) => r.payrollAdjustmentId).filter((x): x is string => !!x);
    const adjs = adjIds.length ? await this.prisma.payrollAdjustment.findMany({ where: { id: { in: adjIds } }, select: { id: true, forPeriod: true, appliedRunId: true, status: true } }) : [];
    const runIds = adjs.map((a) => a.appliedRunId).filter((x): x is string => !!x);
    const runs = new Map(runIds.length ? (await this.prisma.payrollRun.findMany({ where: { id: { in: runIds } }, select: { id: true, period: true } })).map((r) => [r.id, r.period]) : []);
    const adjMap = new Map(adjs.map((a) => [a.id, a]));
    return list.map((r) => {
      const a = r.payrollAdjustmentId ? adjMap.get(r.payrollAdjustmentId) : undefined;
      return {
        id: r.id,
        claimNo: r.claimNo,
        employeeId: r.employeeId,
        employeeName: names.get(r.employeeId) ?? 'Former employee',
        category: r.category,
        categoryLabel: labels.get(r.category) ?? r.category,
        title: r.title,
        description: r.description,
        expenseDate: keyOf(r.expenseDate),
        amountPaise: r.amountPaise,
        receiptFileId: r.receiptFileId,
        status: r.status as ExpenseStatus,
        statusLabel: EXPENSE_STATUS_LABELS[r.status as ExpenseStatus],
        approverName: r.approverEmployeeId ? (names.get(r.approverEmployeeId) ?? null) : 'HR',
        decidedByName: r.decidedByName,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        decisionComment: r.decisionComment,
        payPeriod: a && a.status !== 'CANCELLED' ? ((a.appliedRunId ? runs.get(a.appliedRunId) : null) ?? a.forPeriod) : null,
        reimbursedVia: (r.reimbursedVia as 'PAYROLL' | 'OUTSIDE' | null) ?? null,
        reimbursedAt: r.reimbursedAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        canDecide: r.status === 'SUBMITTED' && r.employeeId !== ctx.employeeId && (manage || r.approverEmployeeId === ctx.employeeId),
      };
    });
  }
}

function nextMonthStart(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
