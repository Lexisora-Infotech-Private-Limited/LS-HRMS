import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { runAsTenant } from '../../../core/context/request-context';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { AuditService } from '../../../core/audit/audit.service';
import { todayKey, yearOf } from '../common/dates';
import { LeaveAdminService } from './leave-admin.service';
import { LeaveRequestsService } from './leave-requests.service';
import { tenantsForCron } from '../../../core/region/region-cache';
import { DelegationService } from '../../../core/org/delegation.service';
import { ExpensesService } from '../expenses/expenses.service';

/** Leave schedules: monthly/annual credits (with catch-up), year-end, comp-off expiry, approver reminders + escalation. */
@Injectable()
export class LeaveJobs implements OnApplicationBootstrap {
  private readonly log = new Logger('LeaveJobs');
  /** The start-up catch-up runs once per process. */
  private bootCatchUpDone = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly admin: LeaveAdminService,
    private readonly requests: LeaveRequestsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly expenses: ExpensesService,
    private readonly delegation: DelegationService,
  ) {}

  private async eachTenant(name: string, fn: () => Promise<unknown>) {
    const tenants = tenantsForCron(await this.prisma.raw.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } }));
    for (const t of tenants) {
      try {
        await runAsTenant(t.id, fn);
      } catch (e) {
        this.log.error(`${name} failed for tenant ${t.id}: ${(e as Error).message}`);
      }
    }
  }

  /**
   * Start-up catch-up (once per process, per tenant, errors isolated per tenant): a server that was
   * down at 00:30 on the 1st credits the missed periods when it comes back.
   */
  onApplicationBootstrap() {
    if (this.bootCatchUpDone || process.env.NODE_ENV === 'test') return;
    this.bootCatchUpDone = true;
    setTimeout(() => void this.monthlyCredits().catch((e) => this.log.error(`Start-up leave catch-up: ${(e as Error).message}`)), 20_000).unref?.();
  }

  /**
   * 00:30 IST daily: due credit rules (monthly EL 1.5, quarterly, and yearly on 1 Jan) + year-end in
   * January. Every missing period of the current cycle up to today's is credited (idempotent per
   * rule + period via LeaveCreditBatch), so a missed 1st is caught up the next day.
   */
  @Cron('30 0 * * *', { timeZone: 'Asia/Kolkata' })
  async monthlyCredits() {
    const today = todayKey();
    await this.eachTenant('leave.credits', async () => {
      const r = await this.admin.catchUp(today);
      if (r.yearEnd || r.runs) this.log.log(`Leave credits: ${r.yearEnd ? `year-end ${yearOf(today) - 1} · ` : ''}${r.runs} credit run(s)`);
    });
  }

  /**
   * 09:00 IST daily: pending requests whose first day has passed remind the approver; from 3 days
   * past the start HR (leave.manage) is told too. Never approves or rejects anything.
   */
  @Cron('0 9 * * *', { timeZone: 'Asia/Kolkata' })
  async overdueReminders() {
    await this.eachTenant('leave.overdue', () => this.requests.remindOverdue());
  }

  /** 01:15 IST daily: expire comp-off grants. */
  @Cron('15 1 * * *', { timeZone: 'Asia/Kolkata' })
  async compOffExpiry() {
    await this.eachTenant('leave.compOffExpiry', () => this.admin.expireCompOffs());
  }

  /** Hourly: requests waiting on someone who can no longer approve (left, disabled, role changed) move to who can. */
  @Cron('5 * * * *', { timeZone: 'Asia/Kolkata' })
  async rerouteStuck() {
    await this.eachTenant('leave.reroute', async () => {
      const n = await this.requests.rerouteStuck();
      if (n) this.log.log(`Rerouted ${n} time-off request(s) to an approver who can decide them`);
    });
  }

  /** 10:20 IST daily: expense claim reminders and escalation (company approval SLA). */
  @Cron('20 10 * * *', { timeZone: 'Asia/Kolkata' })
  async expenseReminders() {
    await this.eachTenant('expenses.reminders', async () => {
      const r = await this.expenses.remindAndEscalate(await this.delegation.sla());
      if (r.escalated) this.log.log(`Escalated ${r.escalated} expense claim(s)`);
    });
  }

  /** 10:00 IST daily: remind approvers of stale requests; escalate past `escalateAfterDays`. */
  @Cron('0 10 * * *', { timeZone: 'Asia/Kolkata' })
  async reminders() {
    await this.eachTenant('leave.reminders', async () => {
      const s = await this.requests.leaveSettings();
      const now = Date.now();
      const pending = await this.prisma.leaveRequest.findMany({ where: { status: 'PENDING' }, include: { employee: { select: { fullName: true } }, leaveType: { select: { name: true } } } });
      for (const r of pending) {
        const ageH = (now - r.createdAt.getTime()) / 3_600_000;
        if (ageH >= s.escalateAfterDays * 24 && r.approverSource !== 'ESCALATED' && r.approverEmployeeId) {
          const approver = await this.prisma.employee.findUnique({ where: { id: r.approverEmployeeId }, select: { id: true, managerId: true } });
          const next = approver ? await this.requests.resolveApprover({ id: approver.id, managerId: approver.managerId }) : null;
          if (next && next.id !== r.employeeId && next.id !== r.approverEmployeeId) {
            await this.prisma.leaveRequest.update({ where: { id: r.id }, data: { approverEmployeeId: next.id, approverSource: 'ESCALATED' } });
            await this.audit.record({ action: 'leave.request.escalated', entity: 'LeaveRequest', entityId: r.id, meta: { from: r.approverEmployeeId, to: next.id } });
            const users = await this.notifications.usersForEmployees([next.id, r.approverEmployeeId, r.employeeId]);
            await this.notifications.notify({ userIds: users, type: 'leave.escalated', title: `Time-off request escalated: ${r.employee.fullName}`, body: `${r.leaveType.name} request ${r.requestNo} is now with ${next.name}`, link: '/leave?tab=team', email: true });
            continue;
          }
        }
        if (ageH >= s.pendingReminderHours) {
          const users = await this.notifications.usersForEmployees([r.approverEmployeeId]);
          await this.notifications.notify({ userIds: users, type: 'leave.reminder', title: `Reminder: ${r.employee.fullName}'s time-off request is waiting`, body: `${r.leaveType.name} · ${r.requestNo}`, link: '/leave?tab=team' });
        }
      }
    });
  }
}
