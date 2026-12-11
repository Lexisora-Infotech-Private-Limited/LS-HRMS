import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TRACKER_SOCKET_EVENTS, trackerWorkDate, type TrackerBreakCommand, type TrackerSwitchCommand } from '@lexisora/shared';
import { PrismaService } from '../../core/prisma/prisma.service';
import { EventsService } from '../../core/registry/events.service';
import { ApprovalCountsService } from '../../core/registry/registries';
import { RealtimeGateway } from '../../core/realtime/realtime.gateway';
import { NotificationsService } from '../../core/notifications/notifications.service';
import { deviceTokenHooks } from '../../core/auth/auth.middleware';
import { fileAccessCheckers } from '../../core/storage/files.controller';
import { getContext, requireContext, runAsTenant } from '../../core/context/request-context';
import { DevicesService } from './devices.service';
import { IngestService } from './ingest.service';
import { ReviewService } from './review.service';
import { TrackerAlertsService } from './tracker-alerts.service';
import { addDays } from './tracker.rules';
import { tenantsForCron } from '../../core/region/region-cache';
import { IntegrationRegistry } from '../../core/integrations/integrations.service';

/**
 * Registrations (auth hook, file access, approval counts), cross-domain event consumers,
 * realtime pushes to devices, and scheduled jobs of the tracker domain.
 */
@Injectable()
export class TrackerJobs implements OnModuleInit {
  private readonly log = new Logger('TrackerJobs');

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly approvals: ApprovalCountsService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
    private readonly devices: DevicesService,
    private readonly ingest: IngestService,
    private readonly review: ReviewService,
    private readonly alerts: TrackerAlertsService,
    private readonly integrations: IntegrationRegistry,
  ) {}

  onModuleInit() {
    // Integrations page: paired desktop trackers and whether they are syncing.
    this.integrations.register(async () => {
      const devs = await this.prisma.trackerDevice.findMany({ where: { status: 'ACTIVE' }, select: { lastSyncAt: true, queueDepth: true } });
      if (!devs.length) return null;
      const backlog = devs.filter((d) => d.queueDepth > 500).length;
      const last = devs.map((d) => d.lastSyncAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
      return { key: 'tracker', label: 'Desktop time tracker', category: 'Time & devices', state: backlog ? 'attention' : 'connected', detail: backlog ? `${backlog} computer${backlog === 1 ? ' has' : 's have'} a large backlog of activity waiting to upload.` : `${devs.length} computer${devs.length === 1 ? '' : 's'} paired.`, link: '/devices', lastActivityAt: last?.toISOString() ?? null };
    });

    // Revoked / unpaired device tokens stop authenticating immediately.
    deviceTokenHooks.isDeviceActive = (deviceId, tenantId) => this.devices.isDeviceActive(deviceId, tenantId);

    // Screenshot files: owner, RM chain, project lead of the shot's project, admin (not HR).
    fileAccessCheckers.push(async (fileId) => {
      const ctx = getContext();
      if (!ctx?.userId) return false;
      return this.review.canOpenFile(ctx, fileId);
    });

    // Dashboard "Awaiting your approval": idle claims routed to me.
    this.approvals.register(async (ctx) => {
      if (!ctx.employeeId) return null;
      const count = await this.review.pendingClaimCount(ctx);
      return count ? { key: 'idle-claims', label: 'Idle claims', count, link: '/approvals?tab=idle' } : null;
    });

    // ── event consumers ──
    this.events.on('employee.statusChanged', async (p: { employeeId: string; to: string }) => {
      if (p.to === 'EXITED' || p.to === 'SUSPENDED') await this.devices.revokeAllFor(p.employeeId, p.to === 'EXITED' ? 'Employment ended' : 'Employee suspended');
    });
    this.events.on('attendance.punched', async (p: { employeeId: string; direction: string; source: string; date?: string }) => {
      const ids = await this.devices.activeDeviceIdsForEmployees([p.employeeId]);
      for (const id of ids) this.realtime.toRoom(`d:${id}`, TRACKER_SOCKET_EVENTS.attendancePunched, { direction: p.direction, source: p.source, at: new Date().toISOString() });
    });
    const pushPolicy = async (p: Record<string, unknown>) => {
      const ids = await this.prisma.trackerDevice.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
      for (const d of ids) this.realtime.toRoom(`d:${d.id}`, TRACKER_SOCKET_EVENTS.policyUpdated, { updatedAt: (p.updatedAt as string) ?? new Date().toISOString() });
    };
    this.events.on('policy.updated', pushPolicy);
    this.events.on('attendance.policyUpdated', pushPolicy);
    this.events.on('task.statusChanged', async (p: { taskId: string }) => {
      const t = await this.prisma.task.findUnique({ where: { id: p.taskId }, select: { assigneeEmployeeId: true } });
      if (!t?.assigneeEmployeeId) return;
      const ids = await this.devices.activeDeviceIdsForEmployees([t.assigneeEmployeeId]);
      for (const id of ids) this.realtime.toRoom(`d:${id}`, TRACKER_SOCKET_EVENTS.tasksUpdated, {});
    });
    this.events.on('task.assigned', async (p: { taskId?: string; assigneeEmployeeId?: string }) => {
      if (!p.assigneeEmployeeId) return;
      const ids = await this.devices.activeDeviceIdsForEmployees([p.assigneeEmployeeId]);
      for (const id of ids) this.realtime.toRoom(`d:${id}`, TRACKER_SOCKET_EVENTS.tasksUpdated, {});
    });
    // A tracker break started / ended: the web clock (header, Today card) pauses / resumes now.
    this.events.on('tracker.breakChanged', async (p: { employeeId: string }) => {
      const e = await this.prisma.employee.findUnique({ where: { id: p.employeeId }, select: { userId: true } });
      if (e?.userId) this.realtime.toUser(e.userId, 'attendance.state', { state: 'IN', source: 'DESKTOP' });
    });
    // Signed out of the web while punched in / signed in again: the desktop tracker starts / ends its break.
    this.events.on('attendance.awayBreak', async (p: { employeeId: string; action: 'START' | 'END'; at?: string }) => {
      const ids = await this.devices.activeDeviceIdsForEmployees([p.employeeId]);
      const cmd: TrackerBreakCommand = { action: p.action, reason: 'SIGN_OUT', ...(p.at ? { at: p.at } : {}) };
      for (const id of ids) this.realtime.toRoom(`d:${id}`, TRACKER_SOCKET_EVENTS.breakCommand, cmd);
    });
    // Task board moves drive the desktop timer: start on In progress, stop when the card leaves it.
    this.events.on('task.timerCommand', async (p: TrackerSwitchCommand & { employeeId: string }) => {
      const { employeeId, ...cmd } = p;
      const ids = await this.devices.activeDeviceIdsForEmployees([employeeId]);
      for (const id of ids) this.realtime.toRoom(`d:${id}`, TRACKER_SOCKET_EVENTS.switchTask, cmd);
    });
    // Idle claims decided in the timesheet approval UI (review.service applies its own decisions).
    this.events.on('idle.claimDecided', async (p: { claimId: string; status: string; note?: string | null; source?: string }) => {
      if (p.source === 'approval') await this.review.applyApprovalDecision(p);
    });
    // An approved timesheet settles any idle claims nobody decided explicitly.
    this.events.on('timesheet.approved', async (p: { employeeId: string; weekStart: string | Date }) => {
      const ws = typeof p.weekStart === 'string' ? p.weekStart.slice(0, 10) : new Date(p.weekStart).toISOString().slice(0, 10);
      await this.review.approvePendingForWeek(p.employeeId, ws);
    });
  }

  private async forEachTenant(name: string, fn: (tenantId: string) => Promise<unknown>) {
    const tenants = tenantsForCron(await this.prisma.raw.tenant.findMany({ select: { id: true } }).catch(() => [] as { id: string }[]));
    for (const t of tenants) {
      try {
        await runAsTenant(t.id, () => fn(t.id));
      } catch (e) {
        this.log.error(`${name} failed for tenant ${t.id}: ${(e as Error).message}`);
      }
    }
  }

  /** Every 5 min: tracker offline / not running, long idle, break over the limit → the employee's head (in-app). */
  @Cron('*/5 * * * *')
  async headAlerts() {
    await this.forEachTenant('head-alerts', () => this.alerts.scan());
  }

  /** Pairing codes expire after 10 min; AWAITING_HR requests after 72 h. */
  @Cron('*/1 * * * *')
  async expirePairings() {
    await this.forEachTenant('pairing-expiry', (tid) => this.devices.expireStale(tid));
  }

  /** Screenshot retention (policy.screenshotRetentionDays → purgeAfter). */
  @Cron('30 2 * * *', { timeZone: 'Asia/Kolkata' })
  async purgeScreenshots() {
    await this.forEachTenant('screenshot-retention', async () => {
      let n = 0;
      do n = await this.ingest.purgeScreenshots();
      while (n === 500);
    });
  }

  /** Nightly: flag days with ≥ 3 missing screenshots. */
  @Cron('50 23 * * *', { timeZone: 'Asia/Kolkata' })
  async screenshotMissing() {
    const today = trackerWorkDate(new Date());
    await this.forEachTenant('screenshot-missing', () => this.ingest.screenshotMissingCheck(today));
  }

  /** 10:00 IST digest to reviewers: "4 idle claims awaiting review". */
  @Cron('0 10 * * 1-6', { timeZone: 'Asia/Kolkata' })
  async claimDigest() {
    await this.forEachTenant('idleclaim-digest', async () => {
      const groups = await this.prisma.idleClaim.groupBy({ by: ['reviewerEmployeeId'], where: { status: 'PENDING', reviewerEmployeeId: { not: null } }, _count: { _all: true } });
      for (const g of groups) {
        const users = await this.notifications.usersForEmployees([g.reviewerEmployeeId]);
        const n = g._count._all;
        await this.notifications.notify({ userIds: users, type: 'approval', title: `${n} idle claim${n === 1 ? '' : 's'} awaiting review`, body: 'Review them with the timesheet in Approvals.', link: '/approvals', from: 'Lexisora Tracker' });
      }
    });
  }

  /** Daily 09:00 IST: devices not seen for 30 days → alert HR. */
  @Cron('0 9 * * *', { timeZone: 'Asia/Kolkata' })
  async staleDevices() {
    await this.forEachTenant('device-stale', async () => {
      const before = new Date(Date.now() - 30 * 86400_000);
      const stale = await this.prisma.trackerDevice.findMany({ where: { status: 'ACTIVE', lastSeenAt: { lt: before, gte: new Date(before.getTime() - 86400_000) } } });
      if (!stale.length) return;
      const hr = await this.notifications.usersWithPermission('devices.manage');
      await this.notifications.notify({
        userIds: hr,
        type: 'tracker',
        title: `${stale.length} tracker device${stale.length === 1 ? '' : 's'} not seen for 30 days`,
        body: stale.map((d) => d.hostname).join(', '),
        link: '/devices?tab=stale',
        from: 'Lexisora Tracker',
      });
    });
  }

  /** Utility for tests / seeds: re-project a week for an employee inside the current tenant. */
  async reprojectWeek(employeeId: string, weekStart: string) {
    requireContext();
    for (let i = 0; i < 7; i++) await this.ingest.projectDay(employeeId, addDays(weekStart, i));
  }
}
