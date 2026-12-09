import { Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../core/prisma/prisma.service';
import { LookupsService } from '../../core/lookups/lookups';
import { ApprovalCountsService } from '../../core/registry/registries';
import { EventsService } from '../../core/registry/events.service';
import { JobsService } from '../../core/jobs/jobs.service';
import { hasPerm } from '../../core/auth/decorators';
import { requireContext, runAsTenant } from '../../core/context/request-context';
import { fileAccessCheckers } from '../../core/storage/files.controller';
import { CrossReader } from './cross';
import { addDays, istKeyOf, keyOf } from './lib/time-utils';
import { ApprovalService } from './services/approval.service';
import { AttendanceService } from './services/attendance.service';
import { BiometricService } from './services/biometric.service';
import { IdCheckService } from './services/idcheck.service';
import { MastersService } from './services/masters.service';
import { PolicyService } from './services/policy.service';
import { RegularizationService } from './services/regularization.service';
import { TimesheetService } from './services/timesheet.service';
import { tenantsForCron } from '../../core/region/region-cache';
import { DelegationService } from '../../core/org/delegation.service';
import { ComplianceRegistry } from '../../core/registry/compliance.registry';
import { IntegrationRegistry } from '../../core/integrations/integrations.service';
import { AssistantService } from '../../core/assistant/assistant.service';
import { registerTimeAssistantTools } from './time.assistant';
import { WorkforceService } from './services/workforce.service';

/**
 * Registries, event consumers, jobs and schedules of the time domain.
 *  - lookups: shifts, locations
 *  - approval counts: timesheets (L1/L2 steps routed to me), attendance corrections
 *  - events: tracker.segmentsIngested / idle.claimDecided → recompute days + rebuild timesheets;
 *            leave.decided → recompute days; employee.created → shift/location defaults;
 *            payroll.finalized → lock approved sheets
 *  - crons: auto-close open sessions (6 h after shift end), Friday timesheet reminders, overdue approvals
 */
@Injectable()
export class TimeRegistry implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger('TimeRegistry');
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookups: LookupsService,
    private readonly approvalCounts: ApprovalCountsService,
    private readonly events: EventsService,
    private readonly jobs: JobsService,
    private readonly cross: CrossReader,
    private readonly attendance: AttendanceService,
    private readonly masters: MastersService,
    private readonly policies: PolicyService,
    private readonly sheets: TimesheetService,
    private readonly approvals: ApprovalService,
    private readonly regs: RegularizationService,
    private readonly idchecks: IdCheckService,
    private readonly bio: BiometricService,
    private readonly delegation: DelegationService,
    private readonly workforce: WorkforceService,
    private readonly compliance: ComplianceRegistry,
    private readonly integrations: IntegrationRegistry,
    private readonly assistant: AssistantService,
  ) {}

  onModuleInit() {
    // AI HR assistant: the asker's own attendance and the holidays that apply to them.
    registerTimeAssistantTools(this.assistant, this.prisma);

    // Integrations page: biometric devices (ZKTeco ADMS push), with how recently each called in.
    this.integrations.register(async () => {
      const devs = await this.prisma.biometricDevice.findMany({ where: { status: 'ACTIVE' }, select: { name: true, lastSeenAt: true } });
      if (!devs.length) return { key: 'biometric', label: 'Biometric attendance devices', category: 'Time & devices', state: 'not_connected', detail: 'Add a ZKTeco (ADMS push) device to take punches from a fingerprint or face reader.', link: '/attendance?view=devices' };
      const stale = devs.filter((d) => !d.lastSeenAt || Date.now() - d.lastSeenAt.getTime() > 86_400_000);
      const last = devs.map((d) => d.lastSeenAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
      return {
        key: 'biometric',
        label: 'Biometric attendance devices',
        category: 'Time & devices',
        state: stale.length ? 'attention' : 'connected',
        detail: stale.length ? `${stale.length} of ${devs.length} device${devs.length === 1 ? '' : 's'} not heard from in 24 hours: ${stale.slice(0, 3).map((d) => d.name).join(', ')}. Check power and network.` : `${devs.length} device${devs.length === 1 ? '' : 's'} sending punches.`,
        link: '/attendance?view=devices',
        lastActivityAt: last?.toISOString() ?? null,
      };
    });

    // Out-of-office delegation: timesheet steps and attendance corrections follow the delegate.
    this.delegation.register('timesheets', { reassign: (from, to) => this.approvals.delegateAway(from, to), release: (from, to) => this.approvals.delegationEnded(from, to) });
    this.delegation.register('workforce', { reassign: (from, to) => this.workforce.delegateAway(from, to), release: (from, to) => this.workforce.delegationEnded(from, to) });
    this.delegation.register('regularizations', { reassign: (from, to) => this.regs.delegateAway(from, to), release: (from, to) => this.regs.delegationEnded(from, to) });

    // Overtime and shift swaps waiting on me; working-time picture in the Compliance centre.
    this.approvalCounts.register(async (ctx) => {
      const p = await this.workforce.overtimePending(ctx);
      return p.count ? { key: 'overtime', label: 'Overtime', count: p.count, link: '/workforce?tab=team', oldestAt: p.oldestAt } : null;
    });
    this.approvalCounts.register(async (ctx) => {
      const p = await this.workforce.swapsPending(ctx);
      return p.count ? { key: 'shiftSwaps', label: 'Shift swaps', count: p.count, link: '/workforce?tab=swaps', oldestAt: p.oldestAt } : null;
    });
    this.compliance.register('time.workingTime', (ctx) => this.workforce.complianceItems(ctx));

    this.lookups.register('shifts', () => this.masters.shiftOptions());
    this.lookups.register('locations', () => this.masters.locationOptions());

    this.approvalCounts.register(async (ctx) => {
      if (!hasPerm(ctx, 'timesheet.approve.l1') && !hasPerm(ctx, 'timesheet.approve.l2')) return null;
      const c = await this.approvals.pendingCounts(ctx);
      return { key: 'timesheets', label: 'Timesheets', count: c.l1 + c.l2, link: '/approvals', oldestAt: c.l1 + c.l2 ? await this.approvals.pendingOldest(ctx) : null };
    });
    this.approvalCounts.register(async (ctx) => {
      if (!hasPerm(ctx, 'attendance.regularize.approve') && !hasPerm(ctx, 'attendance.manage')) return null;
      const count = await this.regs.pendingCount(ctx);
      return { key: 'regularizations', label: 'Attendance corrections', count, link: '/approvals?tab=corrections', oldestAt: count ? await this.regs.pendingOldest(ctx) : null };
    });

    fileAccessCheckers.push((fileId) => this.idchecks.canOpenPhoto(fileId).catch(() => false));
    fileAccessCheckers.push(async (fileId) => {
      const ctx = requireContext();
      const r = await this.prisma.attendanceRegularization.findFirst({ where: { attachmentFileId: fileId }, select: { employeeId: true, approverEmployeeId: true } });
      if (!r) return false;
      return r.employeeId === ctx.employeeId || r.approverEmployeeId === ctx.employeeId || hasPerm(ctx, 'attendance.manage');
    });

    this.jobs.register('time.recomputeRange', async (d: { employeeIds: string[] | null; from: string; to: string }) => {
      await this.attendance.recomputeRange(d.employeeIds, d.from, d.to);
    });
    this.jobs.register('time.rebuildTimesheets', async (d: { employeeId: string; dates: string[] }) => {
      await this.sheets.rebuildForDates(d.employeeId, d.dates);
    });

    const onSegments = async (p: { employeeId: string; workDates?: string[]; workDate?: string }) => {
      const dates = [...new Set([...(p.workDates ?? []), ...(p.workDate ? [p.workDate] : [])].map((d) => String(d).slice(0, 10)))];
      if (!p.employeeId || !dates.length) return;
      const today = istKeyOf(new Date());
      for (const d of dates) if (d <= today) await this.attendance.recomputeDay(p.employeeId, d);
      await this.sheets.rebuildForDates(p.employeeId, dates);
    };
    this.events.on('tracker.segmentsIngested', onSegments);
    this.events.on('idle.claimDecided', onSegments);

    this.events.on('leave.decided', async (p: { requestId: string; employeeId: string }) => {
      const req = await this.cross.leaveRequest(p.requestId);
      if (!req) return;
      const today = istKeyOf(new Date());
      const from = keyOf(req.fromDate);
      const to = keyOf(req.toDate);
      if (from > today) return;
      await this.attendance.recomputeRange([req.employeeId], from, to < today ? to : today);
    });

    this.events.on('employee.created', async (p: { employeeId: string }) => {
      const e = await this.prisma.employee.findFirst({ where: { id: p.employeeId }, select: { id: true, shiftId: true, workLocationId: true, workMode: true } });
      if (!e) return;
      const data: { shiftId?: string; workLocationId?: string } = {};
      if (!e.shiftId) {
        const s = await this.policies.defaultShift();
        if (s) data.shiftId = s.id;
      }
      if (!e.workLocationId) {
        const loc = e.workMode === 'REMOTE' ? await this.policies.remoteLocation() : await this.prisma.workLocation.findFirst({ where: { isRemote: false, archivedAt: null }, orderBy: { createdAt: 'asc' } });
        if (loc) data.workLocationId = loc.id;
      }
      if (Object.keys(data).length) await this.prisma.employee.update({ where: { id: e.id }, data });
    });

    this.events.on('payroll.finalized', async (p: { period: string }) => {
      if (p?.period) await this.sheets.lockForPeriod(p.period);
    });
  }

  private async forEachTenant(fn: () => Promise<unknown>) {
    const tenants = tenantsForCron(await this.prisma.raw.tenant.findMany({ select: { id: true } }));
    for (const t of tenants) {
      try {
        await runAsTenant(t.id, fn);
      } catch (e) {
        this.log.error(`tenant ${t.id}: ${(e as Error).message}`);
      }
    }
  }

  /** Startup catch-up: finish days left "in progress" and materialise days of this month the night job missed. */
  onApplicationBootstrap() {
    setTimeout(
      () =>
        void this.forEachTenant(async () => {
          await this.attendance.finalizeStale();
          await this.attendance.backfillMissingDays();
        }),
      15_000,
    ).unref?.();
  }

  /** Close sessions left open past shift end + policy.missedPunchAutoCloseHours (default 6 h), then finish stale days. */
  @Cron('*/30 * * * *')
  async autoClose() {
    await this.forEachTenant(async () => {
      await this.attendance.autoCloseDue();
      await this.attendance.finalizeStale();
    });
  }

  /** Every 10 min: "You haven't punched in yet" once shift start + grace has passed (policy.punchInReminder). */
  @Cron('*/10 * * * *')
  async punchInReminders() {
    await this.forEachTenant(() => this.attendance.punchInReminders());
  }

  /** Friday 16:00 IST: remind employees to submit this week's timesheet. */
  @Cron('0 16 * * 5', { timeZone: 'Asia/Kolkata' })
  async fridayReminders() {
    await this.forEachTenant(() => this.sheets.remindUnsubmitted());
  }

  /** Hourly: overdue approval steps. */
  @Cron('15 * * * *')
  async overdueApprovals() {
    await this.forEachTenant(() => this.approvals.remindOverdue());
  }

  /** 10:15 IST daily: remind approvers of waiting attendance corrections; escalate overdue ones (company SLA). */
  @Cron('15 10 * * *', { timeZone: 'Asia/Kolkata' })
  async correctionReminders() {
    await this.forEachTenant(async () => {
      const r = await this.regs.remindAndEscalate(await this.delegation.sla());
      if (r.escalated) this.log.log(`Escalated ${r.escalated} attendance correction(s)`);
    });
  }

  /** Every 15 min: biometric devices silent for 30+ min during working hours → alert HR once. */
  @Cron('*/15 * * * *')
  async biometricHealth() {
    await this.forEachTenant(() => this.bio.offlineCheck());
  }

  /**
   * 00:30 IST: materialise yesterday's attendance days (absences, weekly offs) for everyone, any day
   * of this month still missing (a night this job didn't run), and any older day still in progress.
   */
  @Cron('30 0 * * *', { timeZone: 'Asia/Kolkata' })
  async closeYesterday() {
    const y = addDays(istKeyOf(new Date()), -1);
    await this.forEachTenant(async () => {
      await this.attendance.recomputeRange(null, y, y);
      await this.attendance.backfillMissingDays();
      await this.attendance.finalizeStale();
      // Overtime from the finished day (only when the company turned overtime on).
      const ot = await this.workforce.detectOvertime(y);
      if (ot) this.log.log(`${ot} overtime entr${ot === 1 ? 'y' : 'ies'} found for ${y}`);
    });
  }

  /**
   * 09:00 IST: attendance corrections still pending after their date remind the approver; from 3 days
   * past the date HR (attendance.manage) is told too. Never approves or rejects anything.
   */
  @Cron('0 9 * * *', { timeZone: 'Asia/Kolkata' })
  async overdueCorrections() {
    await this.forEachTenant(() => this.regs.remindOverdue());
  }
}
