import { formatDate, formatINR, zonedDateKey } from '@lexisora/shared';
import type { AssistantService } from '../../core/assistant/assistant.service';
import type { PrismaService } from '../../core/prisma/prisma.service';

const none = { type: 'object' as const, properties: {}, additionalProperties: false };
const dayOf = (k: string) => new Date(`${k}T00:00:00.000Z`);

/**
 * AI HR assistant tools for leave, payslips and expenses. Every query is pinned to the asker's
 * own employee id (never an id from the model), so nobody can ask about someone else.
 */
export function registerLeavepayAssistantTools(assistant: AssistantService, prisma: PrismaService) {
  assistant.register({
    name: 'my_leave_balances',
    label: 'Your leave balances',
    description: "This employee's leave balances for the current year, per leave type: entitlement, taken, pending approval and available.",
    input_schema: none,
    permissions: ['leave.self'],
    run: async (_i, ctx) => {
      if (!ctx.employeeId) return { content: 'This account is not linked to an employee record.' };
      const year = Number(zonedDateKey(new Date()).slice(0, 4));
      const rows = await prisma.leaveBalance.findMany({ where: { employeeId: ctx.employeeId, year }, include: { leaveType: { select: { name: true, code: true } } } });
      if (!rows.length) return { content: `No leave balances are set up for ${year}.` };
      return {
        source: 'Your leave balances',
        content: JSON.stringify({ year, balances: rows.map((r) => ({ type: r.leaveType.name, code: r.leaveType.code, entitlement: r.entitlement, taken: r.availed, pendingApproval: r.pending, available: r.available, lapsed: r.lapsed, encashed: r.encashed })) }),
      };
    },
  });

  assistant.register({
    name: 'my_leave_requests',
    label: 'Your time-off requests',
    description: "This employee's time-off requests from the last 90 days and any upcoming ones: dates, type, days and status.",
    input_schema: none,
    permissions: ['leave.self'],
    run: async (_i, ctx) => {
      if (!ctx.employeeId) return { content: 'This account is not linked to an employee record.' };
      const since = new Date(dayOf(zonedDateKey(new Date())).getTime() - 90 * 86_400_000);
      const rows = await prisma.leaveRequest.findMany({ where: { employeeId: ctx.employeeId, toDate: { gte: since } }, include: { leaveType: { select: { name: true } } }, orderBy: { fromDate: 'asc' }, take: 50 });
      return {
        source: 'Your time-off requests',
        content: rows.length ? JSON.stringify(rows.map((r) => ({ type: r.leaveType.name, from: formatDate(r.fromDate), to: formatDate(r.toDate), days: r.days, status: r.status }))) : 'No time-off requests in the last 90 days or coming up.',
      };
    },
  });

  assistant.register({
    name: 'my_payslips',
    label: 'Your published payslips',
    description: "This employee's last six published payslips: period, working and paid days, unpaid (loss of pay) days, gross pay, deductions and net pay.",
    input_schema: none,
    permissions: ['payslips.self'],
    run: async (_i, ctx) => {
      if (!ctx.employeeId) return { content: 'This account is not linked to an employee record.' };
      const rows = await prisma.payslip.findMany({ where: { employeeId: ctx.employeeId, status: 'PUBLISHED' }, orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }], take: 6 });
      return {
        source: 'Your payslips',
        content: rows.length
          ? JSON.stringify(rows.map((r) => ({ period: r.period, runType: r.runType, workingDays: r.workingDays, paidDays: r.paidDays, unpaidDays: r.lopDays, gross: formatINR(r.grossPaise), deductions: formatINR(r.deductionsPaise), net: formatINR(r.netPaise) })))
          : 'No payslips have been published for you yet.',
      };
    },
  });

  assistant.register({
    name: 'my_expense_claims',
    label: 'Your expense claims',
    description: "This employee's 20 most recent expense claims: number, title, category, date, amount, status and how it was paid back.",
    input_schema: none,
    permissions: ['expenses.self'],
    run: async (_i, ctx) => {
      if (!ctx.employeeId) return { content: 'This account is not linked to an employee record.' };
      const rows = await prisma.expenseClaim.findMany({ where: { employeeId: ctx.employeeId }, orderBy: { createdAt: 'desc' }, take: 20 });
      return {
        source: 'Your expense claims',
        content: rows.length
          ? JSON.stringify(rows.map((r) => ({ claimNo: r.claimNo, title: r.title, category: r.category, date: formatDate(r.expenseDate), amount: formatINR(r.amountPaise), status: r.status, decidedOn: r.decidedAt ? formatDate(r.decidedAt) : null, comment: r.decisionComment, reimbursedVia: r.reimbursedVia, reimbursedOn: r.reimbursedAt ? formatDate(r.reimbursedAt) : null })))
          : 'You have no expense claims.',
      };
    },
  });
}
