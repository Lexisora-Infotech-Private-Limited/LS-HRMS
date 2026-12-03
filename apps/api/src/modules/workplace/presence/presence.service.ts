import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Socket } from 'socket.io';
import { PRESENCE_EVENTS, presenceStateSchema, type PresenceEntry, type PresenceSelf, type PresenceSetInput, type PresenceStatus } from '@lexisora/shared';
import { requireContext } from '../../../core/context/request-context';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { RealtimeGateway, type SocketUser } from '../../../core/realtime/realtime.gateway';
import { EventsService } from '../../../core/registry/events.service';
import { INTERVIEW_LOOKBACK_MS, pickBusy, resolvePresence, TRACKER_FRESH_MS, type BusyReason, type ResolvedPresence } from './presence.rules';

/** A closed tab waits this long before counting as gone, so a reload does not flash Offline. */
const DISCONNECT_GRACE_MS = 8_000;
/** Bursts (several tabs, quick idle ↔ active flips) are folded into one update per user. */
const COALESCE_MS = 250;
const SWEEP_MS = 60_000;
/** While connected, "last seen" is refreshed at most this often (it is exact when they leave). */
const LAST_SEEN_TOUCH_MS = 5 * 60_000;
const TRACKER_RANK: Record<string, number> = { WORKING: 3, IDLE: 2, BREAK: 2, OUT: 0 };

type Computed = { userId: string; employeeId: string | null; resolved: ResolvedPresence; lastSeenAt: Date | null };

/**
 * Teams-style availability (contract: shared/contracts/presence.ts).
 *
 * Sessions: every browser socket of a user carries `data.presence = { idle }`, set from the tab's
 * `presence:state`; a desktop tracker counts while its heartbeat is fresh (WORKING = active,
 * IDLE / BREAK = idle). The status is recomputed whenever one of those changes, when a chosen
 * status is set, reset or ends, and once a minute for everyone shown online (stale trackers).
 * Changes go to the whole company (`presence:update`) and, with the full detail, to every tab and
 * device of the user (`presence:self`), so all of them stay in step.
 */
@Injectable()
export class PresenceService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Presence');
  private attached = false;
  /** Last status sent per user (this instance), for change detection and the minute sweep. */
  private readonly last = new Map<string, { tenantId: string; status: PresenceStatus; key: string; self: string; connected: boolean }>();
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly realtime: RealtimeGateway,
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  onModuleInit() {
    this.attach();
    // A desktop tracker started / stopped working: that user's status may change.
    this.events.on('tracker.liveChanged', async (p: { deviceId?: string }) => {
      if (!p?.deviceId) return;
      const d = await this.prisma.raw.trackerDevice.findUnique({ where: { id: p.deviceId }, select: { userId: true, tenantId: true } });
      if (d) this.schedule(d.tenantId, d.userId);
    });
    // Punched in / out (web, desktop, biometric, a correction): Offline while punched out.
    this.events.on('attendance.punched', async (p: { employeeId?: string }) => {
      if (!p?.employeeId) return;
      const e = await this.prisma.raw.employee.findUnique({ where: { id: p.employeeId }, select: { userId: true, tenantId: true } });
      if (e?.userId) this.schedule(e.tenantId, e.userId, 0);
    });
    this.sweepTimer = setInterval(() => void this.sweep().catch((e) => this.log.warn(`sweep: ${(e as Error).message}`)), SWEEP_MS);
    this.sweepTimer.unref?.();
  }

  onApplicationBootstrap() {
    this.attach();
  }

  onModuleDestroy() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  /** Everyone in the company (signed-in users), as others see them. */
  async list(): Promise<PresenceEntry[]> {
    const ctx = requireContext();
    const rows = await this.compute(ctx.tenantId, null);
    return rows.map((c) => this.entry(c));
  }

  async me(): Promise<PresenceSelf> {
    const ctx = requireContext();
    const [c] = await this.compute(ctx.tenantId, [ctx.userId!]);
    return c!.resolved.self;
  }

  /** Choose a status (optionally until a time) or reset to automatic. */
  async set(input: PresenceSetInput): Promise<PresenceSelf> {
    const ctx = requireContext();
    const data = { manual: input.status, manualUntil: input.status && input.until ? new Date(input.until) : null };
    await this.prisma.raw.userPresence.upsert({
      where: { userId: ctx.userId! },
      create: { userId: ctx.userId!, tenantId: ctx.tenantId, ...data },
      update: data,
    });
    const [c] = await this.refresh(ctx.tenantId, [ctx.userId!]);
    return c!.resolved.self;
  }

  // ── sockets ───────────────────────────────────────────────────────────────

  private attach() {
    const server = this.realtime.server;
    if (this.attached || !server) return;
    this.attached = true;
    server.on('connection', (socket: Socket) => this.onConnection(socket));
  }

  private onConnection(socket: Socket) {
    socket.data.presence = { idle: false };
    socket.on(PRESENCE_EVENTS.state, (p: unknown) => {
      const r = presenceStateSchema.safeParse(p);
      if (!r.success) return;
      const was = (socket.data.presence as { idle: boolean } | undefined)?.idle;
      // Kept even before sign-in finishes (the tab sends it on connect); counted once the socket is known.
      socket.data.presence = { idle: r.data.idle };
      const su = socket.data.user as SocketUser | undefined;
      if (su && !su.deviceId && was !== r.data.idle) this.schedule(su.tenantId, su.userId);
    });
    socket.on('disconnect', () => {
      const su = socket.data.user as SocketUser | undefined;
      if (su && !su.deviceId) this.schedule(su.tenantId, su.userId, DISCONNECT_GRACE_MS);
    });
    void this.userOf(socket).then((su) => su && this.schedule(su.tenantId, su.userId, 0));
  }

  /** The core gateway authenticates asynchronously; wait for `socket.data.user` (browser sessions only). */
  private async userOf(socket: Socket, timeoutMs = 5000): Promise<SocketUser | null> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (socket.disconnected) return null;
      const u = socket.data?.user as SocketUser | undefined;
      if (u) return u.deviceId ? null : u;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  private schedule(tenantId: string, userId: string, delay = COALESCE_MS) {
    const prev = this.pending.get(userId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.pending.delete(userId);
      void this.refresh(tenantId, [userId]).catch((e) => this.log.warn(`refresh ${userId}: ${(e as Error).message}`));
    }, delay);
    t.unref?.();
    this.pending.set(userId, t);
  }

  // ── status ────────────────────────────────────────────────────────────────

  /** Recompute these users and send what changed. */
  private async refresh(tenantId: string, userIds: string[]): Promise<Computed[]> {
    const rows = await this.compute(tenantId, userIds);
    const now = new Date();
    for (const c of rows) {
      const prev = this.last.get(c.userId);
      // Last seen: exact when the last session goes, refreshed now and then while connected.
      if ((prev?.connected && !c.resolved.connected) || (c.resolved.connected && (!c.lastSeenAt || now.getTime() - c.lastSeenAt.getTime() > LAST_SEEN_TOUCH_MS))) {
        c.lastSeenAt = now;
        await this.prisma.raw.userPresence
          .upsert({ where: { userId: c.userId }, create: { userId: c.userId, tenantId, lastSeenAt: now }, update: { lastSeenAt: now } })
          .catch(() => undefined);
      }
      const entry = this.entry(c);
      const key = `${entry.status}|${entry.activity ?? ''}|${entry.activityUntil ?? ''}`;
      const self = JSON.stringify(c.resolved.self);
      if (!prev || prev.key !== key) this.realtime.toTenant(tenantId, PRESENCE_EVENTS.update, entry);
      if (!prev || prev.self !== self) this.realtime.toUser(c.userId, PRESENCE_EVENTS.self, c.resolved.self);
      // Kept while shown as anything but Offline, so the minute sweep notices a meeting or a tracker ending.
      if (c.resolved.status !== 'OFFLINE' || c.resolved.connected) this.last.set(c.userId, { tenantId, status: c.resolved.status, key, self, connected: c.resolved.connected });
      else this.last.delete(c.userId);
    }
    return rows;
  }

  /**
   * Each minute: end chosen statuses whose time is up, catch meetings that have just started, and
   * re-check everyone shown as anything but Offline (a meeting may have ended, a tracker gone quiet).
   */
  private async sweep() {
    const now = new Date();
    const ended = await this.prisma.raw.userPresence.findMany({ where: { manual: { not: null }, manualUntil: { lte: now } }, select: { userId: true, tenantId: true } });
    if (ended.length) {
      await this.prisma.raw.userPresence.updateMany({ where: { userId: { in: ended.map((e) => e.userId) }, manualUntil: { lte: now } }, data: { manual: null, manualUntil: null } });
    }
    const byTenant = new Map<string, Set<string>>();
    const add = (t: string, u: string) => byTenant.set(t, (byTenant.get(t) ?? new Set()).add(u));
    for (const e of ended) add(e.tenantId, e.userId);
    for (const [userId, v] of this.last) add(v.tenantId, userId);
    for (const m of await this.inMeetingsNow(now)) add(m.tenantId, m.userId);
    for (const [tenantId, ids] of byTenant) {
      const list = [...ids];
      for (let i = 0; i < list.length; i += 200) await this.refresh(tenantId, list.slice(i, i + 200));
    }
  }

  /** Status of these users (null = every active user of the company). */
  private async compute(tenantId: string, userIds: string[] | null): Promise<Computed[]> {
    const now = new Date();
    const users = await this.prisma.raw.user.findMany({
      where: { tenantId, ...(userIds ? { id: { in: userIds } } : { status: { not: 'DISABLED' } }) },
      select: { id: true, status: true, employee: { select: { id: true } }, role: { select: { permissions: true } } },
    });
    if (!users.length) return [];
    const ids = users.map((u) => u.id);
    const server = this.realtime.server;
    const target = userIds && userIds.length <= 50 ? userIds.map((u) => `u:${u}`) : `t:${tenantId}`;
    const [sockets, rows, devices] = await Promise.all([
      server ? server.in(target).fetchSockets().catch(() => []) : Promise.resolve([]),
      this.prisma.raw.userPresence.findMany({ where: { tenantId, userId: { in: ids } } }),
      this.prisma.raw.trackerDevice.findMany({
        where: { tenantId, userId: { in: ids }, status: 'ACTIVE', lastSeenAt: { gte: new Date(now.getTime() - TRACKER_FRESH_MS) } },
        select: { userId: true, liveStatus: true },
      }),
    ]);
    const web = new Map<string, { idle: boolean }[]>();
    for (const s of sockets) {
      const su = (s.data as { user?: SocketUser })?.user;
      if (!su || su.deviceId || su.tenantId !== tenantId) continue;
      const list = web.get(su.userId) ?? [];
      list.push({ idle: !!(s.data as { presence?: { idle: boolean } }).presence?.idle });
      web.set(su.userId, list);
    }
    const tracker = new Map<string, string>();
    for (const d of devices) {
      const cur = tracker.get(d.userId);
      if (d.liveStatus && (!cur || (TRACKER_RANK[d.liveStatus] ?? 0) > (TRACKER_RANK[cur] ?? 0))) tracker.set(d.userId, d.liveStatus);
    }
    const [busy, punchedIn] = await Promise.all([this.busyNow(tenantId, users, now), this.punchState(users)]);
    const rowOf = new Map(rows.map((r) => [r.userId, r]));
    return users.map((u) => {
      const r = rowOf.get(u.id);
      const disabled = u.status === 'DISABLED';
      const resolved = resolvePresence({
        web: disabled ? [] : (web.get(u.id) ?? []),
        tracker: disabled ? null : (tracker.get(u.id) ?? null),
        busy: disabled ? null : (busy.get(u.id) ?? null),
        manual: r?.manual ?? null,
        manualUntil: r?.manualUntil ?? null,
        punchedIn: punchedIn.get(u.id) ?? null,
        now,
      });
      return { userId: u.id, employeeId: u.employee?.id ?? null, resolved, lastSeenAt: r?.lastSeenAt ?? null };
    });
  }

  /**
   * Who is in a comms-hub call or a meeting right now (automatic Busy, as in Teams). Meetings are
   * room bookings they host or attend and interviews they sit on the panel of.
   */
  private async busyNow(tenantId: string, users: { id: string; employee: { id: string } | null }[], now: Date): Promise<Map<string, BusyReason>> {
    const out = new Map<string, BusyReason>();
    const ids = users.map((u) => u.id);
    const userOfEmp = new Map(users.filter((u) => u.employee).map((u) => [u.employee!.id, u.id]));
    const empIds = [...userOfEmp.keys()];
    const [calls, bookings, interviews] = await Promise.all([
      this.prisma.raw.chatCall.findMany({ where: { tenantId, endedAt: null, participantIds: { hasSome: ids } }, select: { participantIds: true } }),
      empIds.length
        ? this.prisma.raw.roomBooking.findMany({
            where: { tenantId, status: 'BOOKED', startAt: { lte: now }, endAt: { gt: now }, OR: [{ hostEmployeeId: { in: empIds } }, { attendeeEmployeeIds: { hasSome: empIds } }] },
            select: { hostEmployeeId: true, attendeeEmployeeIds: true, endAt: true },
          })
        : Promise.resolve([]),
      empIds.length
        ? this.prisma.raw.interview.findMany({
            where: { tenantId, status: 'SCHEDULED', startsAt: { lte: now, gt: new Date(now.getTime() - INTERVIEW_LOOKBACK_MS) }, panelists: { some: { employeeId: { in: empIds } } } },
            select: { startsAt: true, durationMin: true, panelists: { select: { employeeId: true } } },
          })
        : Promise.resolve([]),
    ]);
    const mark = (userId: string | undefined, b: BusyReason) => {
      if (userId) out.set(userId, pickBusy(out.get(userId) ?? null, b)!);
    };
    for (const c of calls) for (const u of c.participantIds) if (ids.includes(u)) mark(u, { activity: 'IN_A_CALL', until: null });
    for (const b of bookings) for (const e of [b.hostEmployeeId, ...b.attendeeEmployeeIds]) mark(userOfEmp.get(e), { activity: 'IN_A_MEETING', until: b.endAt });
    for (const iv of interviews) {
      const end = new Date(iv.startsAt.getTime() + iv.durationMin * 60_000);
      if (end <= now) continue;
      for (const p of iv.panelists) mark(userOfEmp.get(p.employeeId), { activity: 'IN_A_MEETING', until: end });
    }
    return out;
  }

  /** Users (all companies) in a meeting right now, so the sweep shows Busy as a meeting starts. */
  private async inMeetingsNow(now: Date): Promise<{ tenantId: string; userId: string }[]> {
    const [bookings, interviews] = await Promise.all([
      this.prisma.raw.roomBooking.findMany({ where: { status: 'BOOKED', startAt: { lte: now }, endAt: { gt: now } }, select: { tenantId: true, hostEmployeeId: true, attendeeEmployeeIds: true } }),
      this.prisma.raw.interview.findMany({
        where: { status: 'SCHEDULED', startsAt: { lte: now, gt: new Date(now.getTime() - INTERVIEW_LOOKBACK_MS) } },
        select: { tenantId: true, startsAt: true, durationMin: true, panelists: { select: { employeeId: true } } },
      }),
    ]);
    const emps = new Map<string, string>(); // employeeId → tenantId
    for (const b of bookings) for (const e of [b.hostEmployeeId, ...b.attendeeEmployeeIds]) emps.set(e, b.tenantId);
    for (const iv of interviews) {
      if (iv.startsAt.getTime() + iv.durationMin * 60_000 <= now.getTime()) continue;
      for (const p of iv.panelists) emps.set(p.employeeId, iv.tenantId);
    }
    if (!emps.size) return [];
    const rows = await this.prisma.raw.employee.findMany({ where: { id: { in: [...emps.keys()] }, userId: { not: null } }, select: { tenantId: true, userId: true } });
    return rows.map((r) => ({ tenantId: r.tenantId, userId: r.userId! }));
  }

  /**
   * Punched in or not, for users who punch (an employee record and attendance.self, as the Punch
   * button): userId → true / false. Anyone else is left out (their status ignores attendance).
   */
  private async punchState(users: { id: string; employee: { id: string } | null; role: { permissions: string[] } | null }[]): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    const punching = users.filter((u) => u.employee && u.role?.permissions.includes('attendance.self'));
    if (!punching.length) return out;
    const open = await this.prisma.raw.workSession.findMany({ where: { employeeId: { in: punching.map((u) => u.employee!.id) }, endedAt: null }, select: { employeeId: true } });
    const inNow = new Set(open.map((o) => o.employeeId));
    for (const u of punching) out.set(u.id, inNow.has(u.employee!.id));
    return out;
  }

  /** Something outside presence changed for these users (they joined / left a call): recompute them. */
  touch(tenantId: string, userIds: string[]) {
    for (const u of new Set(userIds)) this.schedule(tenantId, u);
  }

  private entry(c: Computed): PresenceEntry {
    // "Appear offline" hides when they were last around, too.
    const hidden = c.resolved.self.manual === 'OFFLINE';
    return {
      userId: c.userId,
      employeeId: c.employeeId,
      status: c.resolved.status,
      activity: c.resolved.activity,
      activityUntil: c.resolved.activityUntil,
      lastSeenAt: c.resolved.connected || hidden || !c.lastSeenAt ? null : c.lastSeenAt.toISOString(),
    };
  }

  /** Users who chose "Appear offline" or are punched out (for screens that show who is online). */
  async hiddenUserIds(tenantId: string, userIds: string[]): Promise<Set<string>> {
    if (!userIds.length) return new Set();
    const [rows, users] = await Promise.all([
      this.prisma.raw.userPresence.findMany({
        where: { tenantId, userId: { in: userIds }, manual: 'OFFLINE', OR: [{ manualUntil: null }, { manualUntil: { gt: new Date() } }] },
        select: { userId: true },
      }),
      this.prisma.raw.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, employee: { select: { id: true } }, role: { select: { permissions: true } } } }),
    ]);
    const out = new Set(rows.map((r) => r.userId));
    for (const [userId, isIn] of await this.punchState(users)) if (!isIn) out.add(userId);
    return out;
  }
}
