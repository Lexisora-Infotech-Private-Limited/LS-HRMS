import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { trackerWorkDate } from '@lexisora/shared';
import { PrismaService } from '../../core/prisma/prisma.service';
import { NotificationsService } from '../../core/notifications/notifications.service';
import { currentTenantId } from '../../core/context/request-context';
import { TrackerContextService } from './tracker-context.service';
import { TRACKER_ALERT_MINUTES, breakOverSeconds, dbDate, idleTooLong, offlineSince, shortMinutes } from './tracker.rules';

const fmtHm = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

type AlertInput = {
  employeeId: string;
  deviceId?: string | null;
  /** Integrity event type (also what HR sees in the tracker integrity log). */
  type: string;
  severity: 'INFO' | 'WARN' | 'HIGH';
  occurredAt: Date;
  /** Sent once per key. */
  dedupeKey: string;
  title: (firstName: string) => string;
  body: string;
};

/**
 * Alerts about an employee's tracker activity to the people they report to: the reporting manager
 * and the department's team lead. In-app only (Alerts bell), never email, never the employee.
 * Each alert is recorded as a tracker integrity event; its dedupe key makes it fire once.
 *
 *  - signed out of the tracker while punched in      (unpair, see DevicesService.unpairCurrent)
 *  - closed the tracker while punched in             (APP_QUIT, see IngestService.sync)
 *  - tracker offline / not running while punched in  (scan, every 5 min)
 *  - idle for 30 min+                                 (scan)
 *  - break over the shift's allowance                 (scan)
 */
@Injectable()
export class TrackerAlertsService {
  private readonly log = new Logger('TrackerAlerts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly tctx: TrackerContextService,
  ) {}

  /** Reporting manager + department team lead (user ids), without the employee themself. */
  async headsOf(employeeId: string): Promise<{ name: string; userIds: string[] }> {
    const e = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { fullName: true, userId: true, managerId: true, department: { select: { leadEmployeeId: true } } },
    });
    if (!e) return { name: 'Employee', userIds: [] };
    const heads = [e.managerId, e.department?.leadEmployeeId].filter((x): x is string => !!x && x !== employeeId);
    const userIds = (await this.notifications.usersForEmployees([...new Set(heads)])).filter((u) => u !== e.userId);
    return { name: e.fullName, userIds };
  }

  private async alert(a: AlertInput): Promise<boolean> {
    const tenantId = currentTenantId();
    try {
      await this.prisma.trackerIntegrityEvent.create({
        data: {
          tenantId,
          employeeId: a.employeeId,
          deviceId: a.deviceId ?? null,
          workDate: dbDate(trackerWorkDate(a.occurredAt)),
          type: a.type,
          severity: a.severity,
          occurredAt: a.occurredAt,
          details: { message: a.body, alerted: true },
          dedupeKey: `${tenantId}:${a.dedupeKey}`,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false; // already sent
      throw e;
    }
    const { name, userIds } = await this.headsOf(a.employeeId);
    if (!userIds.length) return true;
    await this.notifications.notify({
      userIds,
      type: 'tracker',
      title: a.title(name.split(' ')[0] ?? name),
      body: a.body,
      link: `/employees/${a.employeeId}?tab=attendance`,
      from: name,
    });
    return true;
  }

  // ── from requests ──────────────────────────────────────────────────────────
  /**
   * The device was signed out & unpaired. Alerts when the employee was punched in: the session is
   * still open (an older tracker) or this sign-out just punched it out.
   */
  async signedOut(device: { id: string; employeeId: string; hostname: string }, now = new Date(), opts: { onBreak?: boolean } = {}) {
    const recent = await this.prisma.workSession.findFirst({
      where: { employeeId: device.employeeId, OR: [{ endedAt: null }, { endedAt: { gte: new Date(now.getTime() - 5 * 60_000) } }] },
      orderBy: { startedAt: 'desc' },
      select: { id: true, endedAt: true, outPunchId: true },
    });
    if (!recent) return;
    if (recent.endedAt) {
      const out = recent.outPunchId ? await this.prisma.attendancePunch.findUnique({ where: { id: recent.outPunchId }, select: { source: true, trackerDeviceId: true } }) : null;
      if (out?.source !== 'DESKTOP' || (out.trackerDeviceId && out.trackerDeviceId !== device.id)) return;
    }
    await this.alert({
      employeeId: device.employeeId,
      deviceId: device.id,
      type: 'SIGNED_OUT_WHILE_PUNCHED_IN',
      severity: 'WARN',
      occurredAt: now,
      dedupeKey: `signout:${device.id}`,
      title: (n) => `${n} signed out of the tracker while punched in`,
      body: recent.endedAt
        ? `Punched out at ${fmtHm(recent.endedAt)} on ${device.hostname}.`
        : opts.onBreak
          ? `At ${fmtHm(now)} on ${device.hostname}. Still punched in and on break until they are back.`
          : `At ${fmtHm(now)} on ${device.hostname}. Still punched in, but the time is no longer tracked.`,
    });
  }

  /** APP_QUIT synced while a session was open at that moment. */
  async trackerClosed(p: { employeeId: string; deviceId: string; at: Date; clientId: string }) {
    if (Date.now() - p.at.getTime() > 2 * 3600_000) return; // synced much later: old news, the offline alert covered it
    const device = await this.prisma.trackerDevice.findUnique({ where: { id: p.deviceId }, select: { hostname: true } });
    await this.alert({
      employeeId: p.employeeId,
      deviceId: p.deviceId,
      type: 'APP_QUIT_WHILE_PUNCHED_IN',
      severity: 'INFO',
      occurredAt: p.at,
      dedupeKey: `quit:${p.clientId}`,
      title: (n) => `${n} closed the tracker while punched in`,
      body: `At ${fmtHm(p.at)}${device ? ` on ${device.hostname}` : ''}. Time isn't tracked until the tracker is opened again.`,
    });
  }

  // ── scan (cron) ────────────────────────────────────────────────────────────
  /** Everyone punched in who has a paired tracker: offline, long idle, break over the allowance. */
  async scan(now = new Date()): Promise<number> {
    const open = await this.prisma.workSession.findMany({ where: { endedAt: null, startedAt: { lte: now } }, select: { id: true, employeeId: true, startedAt: true, source: true } });
    if (!open.length) return 0;
    const devices = await this.prisma.trackerDevice.findMany({
      where: { employeeId: { in: [...new Set(open.map((s) => s.employeeId))] }, status: 'ACTIVE' },
      select: { id: true, employeeId: true, hostname: true, lastSeenAt: true },
    });
    let sent = 0;
    for (const s of open) {
      const mine = devices.filter((d) => d.employeeId === s.employeeId);
      if (!mine.length) continue; // no tracker paired: nothing to expect from one
      try {
        sent += await this.scanSession(s, mine, now);
      } catch (e) {
        this.log.warn(`scan ${s.employeeId}: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  private async scanSession(
    s: { id: string; employeeId: string; startedAt: Date; source: string },
    devices: { id: string; hostname: string; lastSeenAt: Date | null }[],
    now: Date,
  ): Promise<number> {
    const latest = devices.reduce<{ id: string; hostname: string; lastSeenAt: Date | null } | null>(
      (best, d) => (!best || (d.lastSeenAt?.getTime() ?? 0) > (best.lastSeenAt?.getTime() ?? 0) ? d : best),
      null,
    )!;
    const since = offlineSince({ sessionStart: s.startedAt, lastSeenAt: latest.lastSeenAt, now });
    if (since) {
      const neverStarted = !latest.lastSeenAt || latest.lastSeenAt < s.startedAt;
      const sentNow = await this.alert({
        employeeId: s.employeeId,
        deviceId: latest.id,
        type: neverStarted ? 'TRACKER_NOT_RUNNING' : 'TRACKER_OFFLINE',
        severity: 'WARN',
        occurredAt: since,
        dedupeKey: `offline:${s.id}:${latest.lastSeenAt?.toISOString() ?? 'never'}`,
        title: (n) => (neverStarted ? `${n} is punched in but the tracker isn't running` : `${n}'s tracker is offline while punched in`),
        body: neverStarted
          ? `Punched in at ${fmtHm(s.startedAt)}${s.source === 'WEB' ? ' on the web' : ''}. No tracker signal for ${shortMinutes((now.getTime() - since.getTime()) / 1000)}.`
          : `No signal from ${latest.hostname} since ${fmtHm(since)} (${shortMinutes((now.getTime() - since.getTime()) / 1000)}).`,
      });
      return sentNow ? 1 : 0;
    }

    let sent = 0;
    const [lastIdle, lastBreak] = await Promise.all([
      this.prisma.trackerEvent.findFirst({
        where: { employeeId: s.employeeId, at: { gte: s.startedAt, lte: now }, type: { in: ['IDLE_START', 'IDLE_RESOLVED', 'IDLE_END'] } },
        orderBy: { at: 'desc' },
        select: { id: true, type: true, at: true },
      }),
      this.prisma.trackerEvent.findFirst({
        where: { employeeId: s.employeeId, at: { gte: s.startedAt, lte: now }, type: { in: ['BREAK_START', 'BREAK_END'] } },
        orderBy: { at: 'desc' },
        select: { type: true, at: true },
      }),
    ]);

    if (lastIdle && idleTooLong(lastIdle, now)) {
      const ok = await this.alert({
        employeeId: s.employeeId,
        deviceId: latest.id,
        type: 'LONG_IDLE',
        severity: 'INFO',
        occurredAt: lastIdle.at,
        dedupeKey: `idle:${lastIdle.id}`,
        title: (n) => `${n} has been idle for ${TRACKER_ALERT_MINUTES.idle} min+`,
        body: `No keyboard or mouse activity since ${fmtHm(lastIdle.at)} while punched in.`,
      });
      if (ok) sent++;
    }

    const day = trackerWorkDate(now);
    const [summary, emp] = await Promise.all([
      this.prisma.trackerDaySummary.findUnique({ where: { employeeId_workDate: { employeeId: s.employeeId, workDate: dbDate(day) } }, select: { breakSec: true } }),
      this.tctx.employee(s.employeeId),
    ]);
    const shift = await this.tctx.shiftFor(emp, day);
    const allowanceMin = shift?.breakMinutes ?? 60;
    const runningSince = lastBreak?.type === 'BREAK_START' ? lastBreak.at : null;
    const over = breakOverSeconds({ syncedBreakSec: summary?.breakSec ?? 0, runningSince, now, allowanceMin });
    if (over > 0) {
      const ok = await this.alert({
        employeeId: s.employeeId,
        deviceId: latest.id,
        type: 'BREAK_OVER_LIMIT',
        severity: 'INFO',
        occurredAt: now,
        dedupeKey: `break-over:${s.employeeId}:${day}`,
        title: (n) => `${n}'s break is over the limit today`,
        body: `Break today ${shortMinutes(allowanceMin * 60 + over)} · allowed ${shortMinutes(allowanceMin * 60)}${shift?.name ? ` (${shift.name} shift)` : ''}${runningSince ? `. On break since ${fmtHm(runningSince)}.` : '.'}`,
      });
      if (ok) sent++;
    }
    return sent;
  }
}
