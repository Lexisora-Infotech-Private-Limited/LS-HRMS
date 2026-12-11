import { Module, OnModuleInit } from '@nestjs/common';
import { TimeModule } from '../time/time.module';
import { PrismaService } from '../../core/prisma/prisma.service';
import { LookupsService } from '../../core/lookups/lookups';
import { ApprovalCountsService, SearchService } from '../../core/registry/registries';
import { EventsService } from '../../core/registry/events.service';
import { getContext, requireContext } from '../../core/context/request-context';
import { fileAccessCheckers } from '../../core/storage/files.controller';
import { WorkCalendarService } from './common/calendar.service';
import { LeaveLedgerService } from './leave/leave-ledger.service';
import { LeaveRequestsService } from './leave/leave-requests.service';
import { LeaveAdminService } from './leave/leave-admin.service';
import { LeaveLateArrivalService, type DayComputed } from './leave/leave-late-arrival.service';
import { canViewLeaveAttachment } from './leave/leave.common';
import { LeaveController } from './leave/leave.controller';
import { LeaveJobs } from './leave/leave.jobs';
import { SalaryService } from './payroll/salary.service';
import { PayrollEngineService } from './payroll/payroll-engine.service';
import { PayrollService } from './payroll/payroll.service';
import { PayslipService } from './payroll/payslip.service';
import { PeriodLockPort } from './payroll/period-lock.port';
import { UkPayrollController, UkPayrollService } from './payroll/uk/uk-payroll.service';
import { GratuityController, PayrollController, PayslipsController, PayslipTemplateController, SalaryController, SalaryTemplatesController } from './payroll/payroll.controller';
import { GratuityService } from './payroll/gratuity.service';
import { periodLabel } from './common/dates';
import { ComplianceRegistry } from '../../core/registry/compliance.registry';
import { DelegationService } from '../../core/org/delegation.service';
import { ExpensesController } from './expenses/expenses.controller';
import { ExpensesService } from './expenses/expenses.service';
import { hasPerm } from '../../core/auth/decorators';
import { AssistantService } from '../../core/assistant/assistant.service';
import { registerLeavepayAssistantTools } from './leavepay.assistant';
import { overtimePayPaise, type OvertimeKind, type OvertimePolicy } from '@lexisora/shared';

/**
 * Leave + payroll domain (docs/specs/spec-leavepay.md). Imports TimeModule for
 * PeriodLockService (ARCHITECTURE §5), resolved lazily through PeriodLockPort.
 */
@Module({
  imports: [TimeModule],
  controllers: [LeaveController, PayrollController, PayslipsController, SalaryController, SalaryTemplatesController, PayslipTemplateController, UkPayrollController, ExpensesController, GratuityController],
  providers: [WorkCalendarService, LeaveLedgerService, LeaveRequestsService, LeaveAdminService, LeaveLateArrivalService, LeaveJobs, SalaryService, GratuityService, PayrollEngineService, PayrollService, PayslipService, PeriodLockPort, UkPayrollService, ExpensesService],
  exports: [LeaveRequestsService, SalaryService],
})
export class LeavepayModule implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookups: LookupsService,
    private readonly approvals: ApprovalCountsService,
    private readonly search: SearchService,
    private readonly events: EventsService,
    private readonly requests: LeaveRequestsService,
    private readonly admin: LeaveAdminService,
    private readonly payroll: PayrollService,
    private readonly lateArrival: LeaveLateArrivalService,
    private readonly ukPayroll: UkPayrollService,
    private readonly compliance: ComplianceRegistry,
    private readonly delegation: DelegationService,
    private readonly expenses: ExpensesService,
    private readonly assistant: AssistantService,
  ) {}

  onModuleInit() {
    // AI HR assistant: the asker's own leave, payslips and expense claims.
    registerLeavepayAssistantTools(this.assistant, this.prisma);
    // Out-of-office delegation: pending time-off requests follow the delegate and come back after.
    this.delegation.register('leave', { reassign: (from, to) => this.requests.delegateAway(from, to), release: (from, to) => this.requests.delegationEnded(from, to) });
    this.delegation.register('expenses', { reassign: (from, to) => this.expenses.delegateAway(from, to), release: (from, to) => this.expenses.delegationEnded(from, to) });

    // Expense claims waiting on me (Approvals inbox, dashboard card).
    this.approvals.register(async (ctx) => {
      if (!hasPerm(ctx, 'expenses.approve') && !hasPerm(ctx, 'expenses.manage')) return null;
      const p = await this.expenses.pendingFor(ctx);
      return { key: 'expenses', label: 'Expense claims', count: p.count, link: '/expenses?tab=team', oldestAt: p.oldestAt };
    });
    // Reimbursements paid in a finalised run → the claims are paid.
    this.events.on('payroll.finalized', async (p: { runId: string }) => {
      const adj = await this.prisma.payrollAdjustment.findMany({ where: { appliedRunId: p.runId, sourceType: 'EXPENSE', status: 'APPLIED' }, select: { id: true } });
      await this.expenses.markPaidByPayroll(adj.map((a) => a.id));
    });
    fileAccessCheckers.push((fileId) => this.expenses.canOpenReceipt(fileId).catch(() => false));
    // Approved overtime (time domain) → an Overtime earning in the next pay run, per the company policy.
    this.events.on('overtime.approved', async (p: { entryId: string; employeeId: string; date: string; minutes: number; kind: OvertimeKind; policy: OvertimePolicy }) => {
      const sal = await this.prisma.employeeSalary.findFirst({ where: { employeeId: p.employeeId, status: 'ACTIVE' }, orderBy: { effectiveFrom: 'desc' }, select: { grossMonthlyPaise: true } });
      const amountPaise = overtimePayPaise({ minutes: p.minutes, kind: p.kind, grossMonthlyPaise: sal?.grossMonthlyPaise ?? null }, p.policy);
      if (amountPaise <= 0) return;
      const exists = await this.prisma.payrollAdjustment.findFirst({ where: { sourceType: 'OVERTIME', sourceId: p.entryId } });
      if (exists) return;
      await this.prisma.payrollAdjustment.create({
        data: { employeeId: p.employeeId, type: 'OVERTIME', amountPaise, forPeriod: p.date.slice(0, 7), taxable: true, pfApplicable: false, esiApplicable: true, sourceType: 'OVERTIME', sourceId: p.entryId, reason: `${p.date} · ${Math.floor(p.minutes / 60)}h ${p.minutes % 60}m`, createdByName: 'Overtime approval' } as any,
      });
    });

    // Compliance centre (UK): pay runs whose FPS nobody has marked as uploaded to HMRC.
    this.compliance.register('payroll.uk', (ctx) => this.ukPayroll.fpsComplianceItems(ctx.permissions.has('payroll.manage') && ctx.permissions.has('compliance.view')));

    this.lookups.register('leaveTypes', async () => {
      const ctx = getContext();
      const hr = !!ctx && (ctx.permissions.has('*') || ctx.permissions.has('leave.manage'));
      const rows = await this.prisma.leaveType.findMany({ where: { active: true, ...(hr ? {} : { hidden: false }) }, orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }] });
      return rows.map((t) => ({ value: t.id, label: t.name }));
    });

    // Dashboard "Awaiting your approval" → "Time-off requests N".
    this.approvals.register(async (ctx) => {
      if (!ctx.employeeId) return null;
      const can = ctx.permissions.has('leave.approve') || ctx.permissions.has('leave.manage');
      // HR also counts requests at the HR step of two-level approval.
      const hr = ctx.permissions.has('*') || ctx.permissions.has('leave.manage');
      const count = await this.requests.pendingCountFor(ctx.employeeId, hr);
      if (!can && !count) return null;
      return { key: 'leave', label: 'Time-off requests', count, link: '/leave?tab=team', oldestAt: count ? await this.requests.pendingOldestFor(ctx.employeeId, hr) : null };
    });

    this.search.register('Payslips', async (q, ctx) => {
      if (!ctx.employeeId || !/payslip|salary|pay/i.test(q)) return [];
      const rows = await this.prisma.payslip.findMany({ where: { employeeId: ctx.employeeId, status: 'PUBLISHED' }, orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }], take: 3 });
      return rows.map((p) => ({ type: 'Payslips', id: p.id, title: `Payslip · ${periodLabel(p.period)}`, subtitle: 'My payslips', link: '/payslips' }));
    });

    // Private files this domain references: payslip PDFs (owner or payroll), bank files (payroll), leave attachments (approver/HR).
    fileAccessCheckers.push(async (fileId) => {
      const ctx = requireContext();
      const payroll = ctx.permissions.has('payroll.manage');
      const slip = await this.prisma.payslip.findFirst({ where: { fileId }, select: { employeeId: true, status: true } });
      if (slip) return payroll || (slip.employeeId === ctx.employeeId && slip.status === 'PUBLISHED');
      if (payroll && (await this.prisma.bankTransferFile.count({ where: { fileId } }))) return true;
      const req = await this.prisma.leaveRequest.findFirst({ where: { attachmentFileId: fileId }, select: { employeeId: true, approverEmployeeId: true } });
      if (req) return canViewLeaveAttachment({ employeeId: ctx.employeeId ?? null, canManage: ctx.permissions.has('leave.manage') }, req);
      return false;
    });

    this.events.on('employee.created', async (p: { employeeId: string }) => this.admin.onEmployeeCreated(p.employeeId));
    this.events.on('timesheet.approved', async (p: { timesheetId: string; employeeId: string; weekStart: string | Date }) => {
      const wk = typeof p.weekStart === 'string' ? p.weekStart.slice(0, 10) : p.weekStart.toISOString().slice(0, 10);
      await this.payroll.onTimesheetApproved(p.employeeId, wk);
    });
    // Late by the shift's half-day threshold → half-day leave (booked / removed with the day).
    this.events.on('attendance.dayComputed', async (p: DayComputed) => {
      await this.lateArrival.sync(p);
    });
    // Hours on a weekly off / holiday in an approved timesheet → comp-off.
    this.events.on('timesheet.approved', async (p: { timesheetId: string }) => {
      await this.admin.creditCompOffFromTimesheet(p.timesheetId);
    });
  }
}
