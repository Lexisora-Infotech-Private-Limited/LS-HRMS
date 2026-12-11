import { Injectable, Logger } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { randomInt } from 'node:crypto';
import {
  initialsOf,
  TRACKER_SOCKET_EVENTS,
  type DeviceApproveResult,
  type DeviceRow,
  type DevicesAdminResponse,
  type DevicesQuery,
  type PairingLookup,
  type PairStartInput,
  type PairStartResponse,
  type PairStatusResponse,
  type TrackerHeartbeatInput,
  type TrackerHeartbeatResult,
  type TrackerLoginInput,
  type TrackerLoginResponse,
  type TrackerHandoverCreated,
  type TrackerHandoverInput,
  type TrackerSwitchInput,
  type TrackerSwitchResponse,
} from '@lexisora/shared';
import type { Prisma, TrackerDevice } from '@prisma/client';
import { PrismaService } from '../../core/prisma/prisma.service';
import { AuthService } from '../../core/auth/auth.service';
import { randomToken, sha256, TokenService } from '../../core/auth/token.service';
import { AppError, badRequest, forbidden, notFound } from '../../core/http/errors';
import { AuditService } from '../../core/audit/audit.service';
import { NotificationsService } from '../../core/notifications/notifications.service';
import { RealtimeGateway } from '../../core/realtime/realtime.gateway';
import { OrgService } from '../../core/org/org.service';
import { requireContext, runAsTenant } from '../../core/context/request-context';
import { hasPerm } from '../../core/auth/decorators';
import { EventsService } from '../../core/registry/events.service';
import { TrackerContextService } from './tracker-context.service';
import { TrackerAlertsService } from './tracker-alerts.service';
import { TimePort } from './time-port';
import { rateLimiter } from '../workplace/common/http';
import {
  compareVersions,
  isRateLimited,
  PAIR_CODE_TTL_MIN,
  PAIR_SESSION_TTL_MIN,
  PAIR_WINDOW_MIN,
} from './tracker.rules';

const codeHash = (tenantId: string, userId: string, code: string) => sha256(`pair:${tenantId}:${userId}:${code}`);
/** HR's "pairing awaiting approval" alert link: unique per device, so the alert can be withdrawn when the request closes. */
const pairingAlertLink = (deviceId: string) => `/devices?tab=pending&device=${deviceId}`;
const STALE_DAYS = 7;
/** "Switch account" sign-in tries per device: 10 per 15 minutes. */
const switchLimit = rateLimiter(10, 15 * 60_000);
/** Life of a web → tracker hand-over code. */
const HANDOVER_TTL_MS = 2 * 60_000;
/** revokeReason prefix of a device entry ended by "Switch account" / web hand-over (reused on switching back). */
const SWITCHED_REASON = 'Switched to';

/**
 * Tracker sign-in, 6-digit pairing, device approval / revocation and heartbeat.
 * Pairing endpoints run before a device token exists, so they authenticate with the opaque
 * pairing session token and use the raw client with explicit tenant ids.
 */
@Injectable()
export class DevicesService {
  private readonly log = new Logger('TrackerDevices');
  /** Short cache for the auth-middleware hook (invalidated on revoke). */
  private readonly activeCache = new Map<string, { ok: boolean; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeGateway,
    private readonly org: OrgService,
    private readonly tctx: TrackerContextService,
    private readonly events: EventsService,
    private readonly alerts: TrackerAlertsService,
    private readonly time: TimePort,
  ) {}

  // ── auth-middleware hook ────────────────────────────────────────────────
  async isDeviceActive(deviceId: string, tenantId: string): Promise<boolean> {
    const c = this.activeCache.get(deviceId);
    if (c && Date.now() - c.at < 10_000) return c.ok;
    const d = await this.prisma.raw.trackerDevice.findUnique({ where: { id: deviceId }, select: { status: true, tenantId: true } });
    const ok = !!d && d.tenantId === tenantId && d.status === 'ACTIVE';
    this.activeCache.set(deviceId, { ok, at: Date.now() });
    return ok;
  }

  // ── desktop: sign-in & pairing ─────────────────────────────────────────
  /**
   * The same email + password that open the web portal open the tracker. The workspace is optional:
   * when it is empty, unknown, or not the user's own, the account is found by email across workspaces
   * (only a password match counts, so this reveals nothing about other workspaces).
   */
  private async findLoginUser(input: TrackerLoginInput) {
    const bad = () => new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    const matches = async (u: { passwordHash: string | null } | null) => !!u?.passwordHash && (await bcrypt.compare(input.password, u.passwordHash));

    const ws = input.workspace?.trim();
    if (ws) {
      const tenant = await this.auth.resolveTenant(ws).catch((e) => {
        if (e instanceof AppError && (e.getResponse() as { code?: string })?.code === 'WORKSPACE_NOT_FOUND') return null;
        throw e;
      });
      if (tenant) {
        const user = await this.prisma.raw.user.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email: input.email } }, include: { employee: true } });
        if (user) {
          if (!(await matches(user))) throw bad();
          return { tenant, user };
        }
      }
    }
    // Workspace left empty / mistyped / someone else's: find the account by email.
    const candidates = await this.prisma.raw.user.findMany({ where: { email: input.email }, include: { employee: true }, take: 10 });
    const ok: typeof candidates = [];
    for (const u of candidates) if (await matches(u)) ok.push(u);
    if (!ok.length) throw bad();
    if (ok.length > 1) throw new AppError(409, 'WORKSPACE_REQUIRED', 'This email is used in more than one workspace. Enter your workspace (e.g. yourcompany.hrms.app).');
    const user = ok[0]!;
    const tenant = await this.prisma.raw.tenant.findUniqueOrThrow({ where: { id: user.tenantId } });
    if (tenant.status === 'SUSPENDED') throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');
    return { tenant, user };
  }

  /** The signed-in account may use the tracker: active, linked to an employee who has not exited. */
  private trackerEmployee(user: Awaited<ReturnType<DevicesService['findLoginUser']>>['user']) {
    if (user.status === 'DISABLED') throw new AppError(403, 'ACCOUNT_DISABLED', 'Your account is disabled');
    const e = user.employee;
    if (!e || e.deletedAt) {
      throw new AppError(
        403,
        'TRACKER_NOT_ELIGIBLE',
        'Your sign-in is correct, but your account is not linked to an employee record, so there is no work time to track. Ask HR to add you as an employee in HRMS (People → Employees).',
      );
    }
    if (e.status === 'EXITED') throw new AppError(403, 'ACCOUNT_EXITED', 'Your employment has ended');
    return e;
  }

  private loginUser(tenant: { name: string; brandName: string | null }, user: { email: string }, e: { fullName: string; empCode: string; workMode: TrackerLoginResponse['user']['workMode'] }): TrackerLoginResponse['user'] {
    return { name: e.fullName, initials: initialsOf(e.fullName), email: user.email, empCode: e.empCode, workMode: e.workMode, tenantName: tenant.brandName ?? tenant.name };
  }

  async login(input: TrackerLoginInput, ip?: string): Promise<TrackerLoginResponse> {
    const { tenant, user } = await this.findLoginUser(input);
    const e = this.trackerEmployee(user);

    return runAsTenant(tenant.id, async () => {
      const emp = await this.tctx.employee(e.id);
      const { mode, message } = await this.tctx.modeFor(emp);
      const token = randomToken(32);
      const expiresAt = new Date(Date.now() + PAIR_SESSION_TTL_MIN * 60_000);
      await this.prisma.raw.devicePairingRequest.create({
        data: { tenantId: tenant.id, userId: user.id, employeeId: e.id, sessionTokenHash: sha256(token), sessionExpiresAt: expiresAt, mode, ip, permissions: [] },
      });
      await this.audit.recordRaw(tenant.id, { actorUserId: user.id, actorName: e.fullName, action: 'tracker.login', entity: 'User', entityId: user.id, meta: { mode }, ip });
      return {
        pairingToken: token,
        expiresAt: expiresAt.toISOString(),
        workspace: tenant.domain ?? tenant.slug,
        mode,
        modeMessage: message,
        user: this.loginUser(tenant, user, e),
      };
    });
  }

  /**
   * "Switch account" on a paired tracker (a shared or borrowed PC): another employee of the same
   * workspace signs in with their own password and takes this device over with no pairing code —
   * the PC is already a paired company device (the caller's ACTIVE device token proves it).
   * The current user is signed out of this device exactly like "Sign out & unpair" (on break when
   * punched in, manager alerted); the new user gets their own device row and credential.
   */
  async switchAccount(deviceId: string, input: TrackerSwitchInput, ip?: string): Promise<TrackerSwitchResponse> {
    const current = await this.prisma.raw.trackerDevice.findUnique({ where: { id: deviceId } });
    if (!current || current.status !== 'ACTIVE') throw new AppError(401, 'DEVICE_TOKEN_REQUIRED', 'This device is not paired. Sign in to the tracker again.');
    // Wrong passwords are capped per device: this route checks passwords like the sign-in screen does.
    if (!switchLimit(deviceId)) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many sign-in attempts. Try again in 15 minutes.');

    const tenantRow = await this.prisma.raw.tenant.findUniqueOrThrow({ where: { id: current.tenantId } });
    // An empty workspace means this device's workspace (a switch never leaves it).
    const { tenant, user } = await this.findLoginUser({ ...input, workspace: input.workspace?.trim() || (tenantRow.domain ?? tenantRow.slug) });
    if (tenant.id !== current.tenantId) {
      throw new AppError(403, 'SWITCH_OTHER_WORKSPACE', 'This tracker belongs to another workspace. Sign out & unpair it first, then sign in.');
    }
    if (user.id === current.userId) throw new AppError(409, 'ALREADY_SIGNED_IN', 'You are already signed in on this tracker.');
    return this.moveDevice(current, tenant, user, { dryRun: input.dryRun, awayBreak: input.awayBreak, ip, method: 'ACCOUNT_SWITCH' });
  }

  // ── web → tracker hand-over ("the tracker follows the web sign-in on this PC") ──────────────
  /** One-time codes the web hands to the tracker on the same PC (lexisora-tracker://handover?t=…). Kept in memory: 2-minute life. */
  private readonly handovers = new Map<string, { userId: string; tenantId: string; exp: number }>();

  /** Web session: a 2-minute, one-time code that lets the tracker on this PC move to me (no password, no pairing code). */
  createHandover(): TrackerHandoverCreated {
    const ctx = requireContext();
    if (!ctx.userId || !ctx.employeeId) throw new AppError(403, 'TRACKER_NOT_ELIGIBLE', 'The tracker is for employees.');
    const now = Date.now();
    for (const [k, v] of this.handovers) if (v.exp < now) this.handovers.delete(k);
    const token = randomToken(32);
    const exp = now + HANDOVER_TTL_MS;
    this.handovers.set(sha256(token), { userId: ctx.userId, tenantId: ctx.tenantId, exp });
    return { token, expiresAt: new Date(exp).toISOString() };
  }

  /**
   * Tracker (device token): move this paired device to the person who signed in on the web on this PC.
   * The code proves that person's web session; the device token proves the PC is a paired company device.
   * dryRun only names the person (the code stays usable); the real switch uses the code up.
   */
  async handover(deviceId: string, input: TrackerHandoverInput, ip?: string): Promise<TrackerSwitchResponse> {
    const current = await this.prisma.raw.trackerDevice.findUnique({ where: { id: deviceId } });
    if (!current || current.status !== 'ACTIVE') throw new AppError(401, 'DEVICE_TOKEN_REQUIRED', 'This device is not paired. Sign in to the tracker again.');
    const key = sha256(input.token);
    const h = this.handovers.get(key);
    // 400, not 401: a stale code must not make the tracker think its own credential was revoked.
    if (!h || h.exp < Date.now()) throw new AppError(400, 'HANDOVER_EXPIRED', 'This sign-in link has expired. Sign in on the web portal again, or use Switch account in the tracker.');
    if (h.tenantId !== current.tenantId) throw new AppError(403, 'SWITCH_OTHER_WORKSPACE', 'This tracker belongs to another workspace. Sign out & unpair it first, then sign in.');
    if (h.userId === current.userId) throw new AppError(409, 'ALREADY_SIGNED_IN', 'You are already signed in on this tracker.');
    const user = await this.prisma.raw.user.findUnique({ where: { id: h.userId }, include: { employee: true } });
    const tenant = await this.prisma.raw.tenant.findUnique({ where: { id: h.tenantId } });
    if (!user || !tenant) throw new AppError(400, 'HANDOVER_EXPIRED', 'This sign-in link has expired. Sign in on the web portal again.');
    if (tenant.status === 'SUSPENDED') throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');
    const r = await this.moveDevice(current, tenant, user, { dryRun: input.dryRun, awayBreak: input.awayBreak, ip, method: 'WEB_HANDOVER' });
    if (!input.dryRun) this.handovers.delete(key);
    return r;
  }

  /**
   * Shared by "Switch account" and the web hand-over: `user` takes over the paired device `current`.
   * The person signed in there is signed out of it exactly like "Sign out & unpair" (on break when
   * punched in, manager alerted); `user` gets their own ACTIVE device row and device credential.
   */
  private async moveDevice(
    current: TrackerDevice,
    tenant: { id: string; domain: string | null; slug: string; name: string; brandName: string | null },
    user: Awaited<ReturnType<DevicesService['findLoginUser']>>['user'],
    opts: { dryRun?: boolean; awayBreak?: boolean; ip?: string; method: 'ACCOUNT_SWITCH' | 'WEB_HANDOVER' },
  ): Promise<TrackerSwitchResponse> {
    const e = this.trackerEmployee(user);

    return runAsTenant(tenant.id, async () => {
      const emp = await this.tctx.employee(e.id);
      const { mode, message } = await this.tctx.modeFor(emp);
      const base = { workspace: tenant.domain ?? tenant.slug, mode, modeMessage: message, user: this.loginUser(tenant, user, e) };
      // Switching back and forth on one PC reuses this person's earlier entry for it (ended by a switch,
      // never one HR or the owner revoked), so My profile → Devices doesn't grow on every switch — and
      // coming back to a PC they already used is not a new device, so the device limit doesn't apply.
      const earlier = await this.prisma.raw.trackerDevice.findFirst({
        where: { tenantId: tenant.id, userId: user.id, hostname: current.hostname, os: current.os, status: 'REVOKED', revokedByUserId: null, revokeReason: { startsWith: SWITCHED_REASON } },
        orderBy: { updatedAt: 'desc' },
      });
      if (opts.dryRun) return base;
      // Policy: one paired device per user. Auto-revoke any other active devices this user owns,
      // so the chosen physical device becomes the single active one without a pairing limit error.
      const keepIds = [current.id, ...(earlier ? [earlier.id] : [])];
      const stale = await this.prisma.raw.trackerDevice.findMany({
        where: { tenantId: tenant.id, userId: user.id, status: 'ACTIVE', id: { notIn: keepIds } },
        select: { id: true, hostname: true },
      });
      for (const old of stale) {
        await this.unpairCurrent(old.id, { reason: `Replaced by newer device (${current.hostname})` });
        await this.audit.recordRaw(tenant.id, {
          actorUserId: user.id,
          actorName: e.fullName,
          action: 'device.auto_revoked',
          entity: 'TrackerDevice',
          entityId: old.id,
          meta: { replacedBy: current.id, replacedByHost: current.hostname, method: opts.method },
        });
      }

      const now = new Date();
      const fields = {
        employeeId: e.id,
        hostname: current.hostname,
        os: current.os,
        appVersion: current.appVersion,
        displays: current.displays,
        status: 'ACTIVE',
        pairedAt: now,
        lastSeenAt: now,
        approvalMethod: opts.method,
        approvedByUserId: user.id,
      };
      const d = earlier
        ? await this.prisma.raw.trackerDevice.update({ where: { id: earlier.id }, data: { ...fields, revokedAt: null, revokeReason: null, liveStatus: null, liveTaskId: null, queueDepth: 0 } })
        : await this.prisma.raw.trackerDevice.create({ data: { tenantId: tenant.id, userId: user.id, ...fields } });
      this.activeCache.delete(d.id);
      // The person who was signed in here: signed out of this device (break if punched in, alerts).
      // No device.revoked to the old device's room: that room is this very tracker, now the new user's.
      await this.unpairCurrent(current.id, { awayBreak: opts.awayBreak, reason: `${SWITCHED_REASON} ${e.fullName} on this device` });
      await this.audit.recordRaw(tenant.id, {
        actorUserId: user.id,
        actorName: e.fullName,
        action: 'device.switched',
        entity: 'TrackerDevice',
        entityId: d.id,
        meta: { hostname: d.hostname, fromDeviceId: current.id, fromUserId: current.userId, method: opts.method },
        ip: opts.ip,
      });
      const how = opts.method === 'WEB_HANDOVER' ? 'after you signed in on the web portal on that PC' : 'with "Switch account"';
      await this.notifications.notify({
        userIds: [user.id],
        type: 'security',
        title: `Tracker on ${d.hostname} switched to your account`,
        body: `The tracker on ${d.hostname} (${d.os}) moved to your account ${how}. Not you? Revoke it under My profile → Devices and change your password.`,
        link: '/me?tab=devices',
        from: 'Lexisora Tracker',
        email: true,
      });
      this.realtime.toUser(user.id, 'device.paired', { deviceId: d.id, hostname: d.hostname });
      return {
        ...base,
        deviceToken: this.tokens.signDevice(user.id, tenant.id, d.id),
        deviceId: d.id,
        device: { hostname: d.hostname, os: d.os, appVersion: d.appVersion, pairedAt: now.toISOString() },
        // Signed in with a password in the tracker: the browser on this PC follows (a web hand-over
        // came from the browser, which is already signed in as this person).
        ...(opts.method === 'ACCOUNT_SWITCH' ? { webSignIn: this.auth.createOneTimeSignIn(user.id, tenant.id) } : {}),
      };
    });
  }

  private async session(pairingToken: string | undefined) {
    if (!pairingToken) throw new AppError(401, 'PAIRING_SESSION_REQUIRED', 'Sign in again to pair this device');
    const r = await this.prisma.raw.devicePairingRequest.findUnique({ where: { sessionTokenHash: sha256(pairingToken) } });
    if (!r || r.sessionExpiresAt < new Date()) throw new AppError(401, 'PAIRING_SESSION_EXPIRED', 'Your sign-in expired. Sign in again to pair this device');
    return r;
  }

  async pairStart(pairingToken: string | undefined, input: PairStartInput): Promise<PairStartResponse> {
    const r = await this.session(pairingToken);
    if (['APPROVED', 'CLAIMED'].includes(r.status)) throw badRequest('This device is already paired', 'ALREADY_PAIRED');
    const recent = await this.prisma.raw.devicePairingRequest.count({
      where: { tenantId: r.tenantId, userId: r.userId, codeHash: { not: null }, createdAt: { gte: new Date(Date.now() - 10 * 60_000) } },
    });
    if (recent >= 6) throw new AppError(429, 'TOO_MANY_PAIRING_REQUESTS', 'Too many pairing codes requested. Try again in 10 minutes.');

    return runAsTenant(r.tenantId, async () => {
      const policy = await this.tctx.policyFor(r.employeeId);
      const hostname = input.hostname.replace(/[^\w.\- ]+/g, '').slice(0, 64) || 'DEVICE';
      // cancel older open requests of this user from the same machine
      if (r.deviceId) await this.prisma.raw.trackerDevice.deleteMany({ where: { id: r.deviceId, status: 'PENDING' } });
      const device = await this.prisma.raw.trackerDevice.create({
        data: {
          tenantId: r.tenantId,
          userId: r.userId,
          employeeId: r.employeeId,
          hostname,
          os: input.os.slice(0, 120),
          appVersion: input.appVersion,
          deviceUuid: input.deviceUuid ?? null,
          status: 'PENDING',
        },
      });
      let code = '';
      for (let i = 0; i < 5; i++) {
        code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const clash = await this.prisma.raw.devicePairingRequest.findFirst({
          where: { tenantId: r.tenantId, userId: r.userId, status: 'PENDING', codeHash: codeHash(r.tenantId, r.userId, code) },
        });
        if (!clash) break;
      }
      const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_MIN * 60_000);
      const permissions = policy.screenshotsEnabled ? ['activity monitor', 'screen capture'] : ['activity monitor'];
      // one session may regenerate its code ("Get a new code"): the row moves to the new device
      await this.prisma.raw.devicePairingRequest.update({
        where: { id: r.id },
        data: {
          status: 'PENDING',
          codeHash: codeHash(r.tenantId, r.userId, code),
          hostname,
          os: device.os,
          appVersion: input.appVersion,
          permissions,
          expiresAt,
          deviceId: device.id,
          // keep the session alive for the whole code lifetime
          sessionExpiresAt: new Date(Math.max(r.sessionExpiresAt.getTime(), expiresAt.getTime() + 5 * 60_000)),
        },
      });
      await this.audit.recordRaw(r.tenantId, { actorUserId: r.userId, action: 'device.pairing.requested', entity: 'TrackerDevice', entityId: device.id, meta: { hostname, os: device.os, appVersion: input.appVersion } });
      // web banner: "A device (PRIYA-LAPTOP) is waiting — enter the code shown on it."
      this.realtime.toUser(r.userId, 'device.pairing.requested', { deviceId: device.id, hostname });
      return { deviceId: device.id, code, expiresAt: expiresAt.toISOString(), pollAfterSec: 3, permissions };
    });
  }

  async pairStatus(pairingToken: string | undefined): Promise<PairStatusResponse> {
    const r = await this.session(pairingToken);
    if (r.status === 'PENDING' && r.expiresAt && r.expiresAt < new Date()) {
      await this.expireRequest(r.id, r.deviceId);
      return { status: 'EXPIRED' };
    }
    if (r.status === 'APPROVED' || r.status === 'CLAIMED') {
      const d = await this.prisma.raw.trackerDevice.findUnique({ where: { id: r.deviceId! } });
      if (!d || d.status !== 'ACTIVE') return { status: 'REJECTED' };
      if (r.status === 'APPROVED') {
        await this.prisma.raw.devicePairingRequest.update({ where: { id: r.id }, data: { status: 'CLAIMED', claimedAt: new Date() } });
        await this.prisma.raw.trackerDevice.update({ where: { id: d.id }, data: { lastSeenAt: new Date() } });
      }
      return {
        status: 'APPROVED',
        deviceToken: this.tokens.signDevice(r.userId, r.tenantId, d.id),
        deviceId: d.id,
        device: { hostname: d.hostname, os: d.os, appVersion: d.appVersion, pairedAt: (d.pairedAt ?? new Date()).toISOString() },
      };
    }
    if (r.status === 'AWAITING_HR') return { status: 'AWAITING_HR' };
    if (r.status === 'REJECTED' || r.status === 'CANCELLED') return { status: 'REJECTED' };
    if (r.status === 'EXPIRED') return { status: 'EXPIRED' };
    return { status: 'PENDING' };
  }

  async pairCancel(pairingToken: string | undefined) {
    const r = await this.session(pairingToken);
    if (['PENDING', 'AWAITING_HR', 'SIGNED_IN'].includes(r.status)) {
      await this.prisma.raw.devicePairingRequest.update({ where: { id: r.id }, data: { status: 'CANCELLED', sessionExpiresAt: new Date() } });
      if (r.deviceId) {
        await this.prisma.raw.trackerDevice.deleteMany({ where: { id: r.deviceId, status: 'PENDING' } });
        // The HR "awaiting approval" alert for this request has nothing left to approve.
        await this.notifications.withdraw(pairingAlertLink(r.deviceId));
      }
    }
    return { ok: true as const };
  }

  private async expireRequest(id: string, deviceId: string | null) {
    await this.prisma.raw.devicePairingRequest.update({ where: { id }, data: { status: 'EXPIRED' } });
    if (deviceId) {
      await this.prisma.raw.trackerDevice.deleteMany({ where: { id: deviceId, status: 'PENDING' } });
      await this.notifications.withdraw(pairingAlertLink(deviceId));
    }
  }

  /** Cron: expire codes after 10 min (AWAITING_HR requests after 72 h). */
  async expireStale(tenantId: string) {
    const now = new Date();
    const stale = await this.prisma.raw.devicePairingRequest.findMany({
      where: {
        tenantId,
        OR: [
          { status: 'PENDING', expiresAt: { lt: now } },
          { status: 'AWAITING_HR', createdAt: { lt: new Date(now.getTime() - 72 * 3600_000) } },
        ],
      },
      select: { id: true, deviceId: true },
    });
    for (const s of stale) await this.expireRequest(s.id, s.deviceId);
    return stale.length;
  }

  // ── web: own devices + approve by code ─────────────────────────────────
  private async openRequestsFor(userId: string) {
    return this.prisma.devicePairingRequest.findMany({
      where: { userId, status: { in: ['PENDING', 'AWAITING_HR'] } },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async lookupByCode(code: string) {
    const ctx = requireContext();
    const since = new Date(Date.now() - PAIR_WINDOW_MIN * 60_000);
    const wrong = await this.prisma.devicePairingAttempt.count({ where: { userId: ctx.userId!, ok: false, createdAt: { gte: since } } });
    if (isRateLimited(wrong)) throw new AppError(429, 'PAIRING_LOCKED', 'Too many wrong codes. Try again in 15 minutes.');
    const req = await this.prisma.devicePairingRequest.findFirst({
      where: { userId: ctx.userId!, status: 'PENDING', expiresAt: { gt: new Date() }, codeHash: codeHash(ctx.tenantId, ctx.userId!, code) },
    });
    await this.prisma.devicePairingAttempt.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId!, ok: !!req } });
    if (!req || !req.deviceId) throw new AppError(404, 'CODE_NOT_FOUND', 'Code not found. Check the code shown on your tracker, or get a new code.');
    return req;
  }

  async lookup(code: string): Promise<PairingLookup> {
    const req = await this.lookupByCode(code);
    return {
      requestId: req.id,
      deviceId: req.deviceId!,
      hostname: req.hostname ?? 'Device',
      os: req.os ?? '',
      appVersion: req.appVersion ?? '',
      requestedAt: req.createdAt.toISOString(),
      expiresAt: req.expiresAt!.toISOString(),
      permissions: req.permissions,
    };
  }

  async approveByCode(code: string, decision: 'APPROVE' | 'REJECT'): Promise<DeviceApproveResult> {
    const ctx = requireContext();
    const req = await this.lookupByCode(code);
    const device = await this.prisma.trackerDevice.findUniqueOrThrow({ where: { id: req.deviceId! } });
    if (decision === 'REJECT') {
      await this.prisma.devicePairingRequest.update({ where: { id: req.id }, data: { status: 'REJECTED' } });
      await this.prisma.trackerDevice.delete({ where: { id: device.id } });
      await this.audit.record({ action: 'device.pairing.rejected', entity: 'TrackerDevice', entityId: device.id, meta: { hostname: device.hostname } });
      const hr = await this.notifications.usersWithPermission('devices.manage');
      await this.notifications.notify({
        userIds: hr,
        type: 'security',
        title: `Device pairing rejected by ${ctx.userName}`,
        body: `${ctx.userName} rejected a pairing request from ${device.hostname}. If they did not start it, the password may be compromised.`,
        link: '/devices',
        from: 'Security',
      });
      return { status: 'REJECTED', device: await this.row({ ...device, status: 'REVOKED' }) };
    }
    // Policy: one paired device per user. Any previously active devices for this user are
    // auto-revoked so the new device takes over immediately — the user keeps working seamlessly.
    const previous = await this.prisma.trackerDevice.findMany({
      where: { userId: ctx.userId!, status: 'ACTIVE', NOT: { id: device.id } },
      select: { id: true, hostname: true },
    });
    for (const old of previous) {
      await this.unpairCurrent(old.id, { reason: `Replaced by newer device (${device.hostname})` });
      await this.audit.record({
        action: 'device.auto_revoked',
        entity: 'TrackerDevice',
        entityId: old.id,
        meta: { replacedBy: device.id, replacedByHost: device.hostname },
      });
    }
    if (previous.length) {
      await this.notifications.notify({
        userIds: [ctx.userId!],
        type: 'security',
        title: `Previous tracker signed out on ${previous[0]!.hostname}`,
        body: `You just paired ${device.hostname}. The earlier device was signed out automatically. If that wasn't you, revoke the new device and change your password.`,
        link: '/me?tab=devices',
        from: 'Lexisora Tracker',
        email: true,
      });
    }
    const d = await this.activate(device, req.id, 'PORTAL_CODE', ctx.userId!);
    return { status: 'APPROVED', device: await this.row(d) };
  }

  private async activate(device: TrackerDevice, requestId: string, method: string, approvedByUserId: string) {
    const now = new Date();
    const d = await this.prisma.trackerDevice.update({
      where: { id: device.id },
      data: { status: 'ACTIVE', pairedAt: now, approvalMethod: method, approvedByUserId },
    });
    await this.prisma.devicePairingRequest.update({ where: { id: requestId }, data: { status: 'APPROVED', approvedAt: now, approvedByUserId, approvalMethod: method } });
    this.activeCache.delete(d.id);
    await this.audit.record({ action: 'device.paired', entity: 'TrackerDevice', entityId: d.id, meta: { hostname: d.hostname, method } });
    await this.notifications.notify({
      userIds: [d.userId],
      type: 'security',
      title: `${d.hostname} paired`,
      body: `New device paired to your account: ${d.hostname} · ${d.os} · v${d.appVersion}. Not you? Revoke it under Profile → Devices.`,
      link: '/me?tab=devices',
      from: 'Lexisora Tracker',
      email: true,
    });
    this.realtime.toUser(d.userId, 'device.paired', { deviceId: d.id, hostname: d.hostname });
    return d;
  }

  async myDevices(): Promise<{ items: DeviceRow[]; waiting: { deviceId: string; hostname: string; expiresAt: string }[] }> {
    const ctx = requireContext();
    const [devices, open] = await Promise.all([
      this.prisma.trackerDevice.findMany({ where: { userId: ctx.userId!, status: { in: ['ACTIVE', 'REVOKED', 'PENDING'] } }, orderBy: [{ status: 'asc' }, { pairedAt: 'desc' }] }),
      this.openRequestsFor(ctx.userId!),
    ]);
    const awaiting = new Set(open.filter((o) => o.status === 'AWAITING_HR').map((o) => o.deviceId));
    const items = await this.rows(devices.filter((d) => d.status !== 'PENDING' || awaiting.has(d.id)), awaiting);
    const waiting = open
      .filter((o) => o.status === 'PENDING' && o.deviceId && o.expiresAt && o.expiresAt > new Date())
      .map((o) => ({ deviceId: o.deviceId!, hostname: o.hostname ?? 'Device', expiresAt: o.expiresAt!.toISOString() }));
    return { items, waiting };
  }

  /** Devices of another employee (HR/Admin, or their reporting manager read-only). */
  async employeeDevices(employeeId: string): Promise<{ items: DeviceRow[]; canManage: boolean }> {
    const ctx = requireContext();
    const canManage = hasPerm(ctx, 'devices.manage');
    if (!canManage && ctx.employeeId !== employeeId) {
      const tree = ctx.employeeId ? await this.org.reportTree(ctx.employeeId) : [];
      if (!tree.includes(employeeId)) throw forbidden();
    }
    const [devices, open] = await Promise.all([
      this.prisma.trackerDevice.findMany({ where: { employeeId, status: { in: ['ACTIVE', 'REVOKED', 'PENDING'] } }, orderBy: [{ status: 'asc' }, { pairedAt: 'desc' }] }),
      this.prisma.devicePairingRequest.findMany({ where: { employeeId, status: 'AWAITING_HR' } }),
    ]);
    const awaiting = new Set(open.map((o) => o.deviceId));
    return { items: await this.rows(devices.filter((d) => d.status !== 'PENDING' || awaiting.has(d.id)), awaiting), canManage };
  }

  async adminList(q: DevicesQuery): Promise<DevicesAdminResponse> {
    const staleBefore = new Date(Date.now() - STALE_DAYS * 86400_000);
    const awaitingReqs = await this.prisma.devicePairingRequest.findMany({ where: { status: 'AWAITING_HR' }, select: { deviceId: true } });
    const awaitingIds = awaitingReqs.map((r) => r.deviceId).filter((x): x is string => !!x);
    const visible: Prisma.TrackerDeviceWhereInput = { OR: [{ status: { in: ['ACTIVE', 'REVOKED'] } }, { id: { in: awaitingIds } }] };
    const tabWhere: Record<string, Prisma.TrackerDeviceWhereInput> = {
      all: visible,
      active: { status: 'ACTIVE' },
      pending: { id: { in: awaitingIds } },
      revoked: { status: 'REVOKED' },
      stale: { status: 'ACTIVE', OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: staleBefore } }] },
    };
    let search: Prisma.TrackerDeviceWhereInput = {};
    if (q.q) {
      const emps = await this.prisma.employee.findMany({
        where: { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { empCode: { contains: q.q, mode: 'insensitive' } }] },
        select: { id: true },
      });
      search = { OR: [{ hostname: { contains: q.q, mode: 'insensitive' } }, { employeeId: { in: emps.map((e) => e.id) } }] };
    }
    const where: Prisma.TrackerDeviceWhereInput = { AND: [tabWhere[q.tab] ?? visible, search] };
    const [total, devices, all, active, pending, revoked, stale] = await Promise.all([
      this.prisma.trackerDevice.count({ where }),
      this.prisma.trackerDevice.findMany({ where, orderBy: [{ lastSeenAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.trackerDevice.count({ where: tabWhere.all }),
      this.prisma.trackerDevice.count({ where: tabWhere.active }),
      this.prisma.trackerDevice.count({ where: tabWhere.pending }),
      this.prisma.trackerDevice.count({ where: tabWhere.revoked }),
      this.prisma.trackerDevice.count({ where: tabWhere.stale }),
    ]);
    const latestVersion = await this.latestVersion();
    return {
      items: await this.rows(devices, new Set(awaitingIds), latestVersion),
      total,
      page: q.page,
      pageSize: q.pageSize,
      counts: { all, active, pending, revoked, stale },
      latestVersion,
    };
  }

  private async latestVersion(): Promise<string | null> {
    const vs = await this.prisma.trackerDevice.findMany({ where: { status: 'ACTIVE' }, select: { appVersion: true }, distinct: ['appVersion'] });
    return vs.map((v) => v.appVersion).sort(compareVersions).pop() ?? null;
  }

  async hrDecision(deviceId: string, decision: 'APPROVE' | 'REJECT', reason?: string) {
    const ctx = requireContext();
    const device = await this.prisma.trackerDevice.findUnique({ where: { id: deviceId } });
    if (!device) throw notFound('Device');
    const req = await this.prisma.devicePairingRequest.findFirst({ where: { deviceId, status: 'AWAITING_HR' } });
    if (!req) throw badRequest('This device is not waiting for HR approval', 'NOT_AWAITING_HR');
    // One HR member decided: the other HR members' copies of the alert are done too.
    await this.notifications.resolve(pairingAlertLink(deviceId));
    if (decision === 'REJECT') {
      await this.prisma.devicePairingRequest.update({ where: { id: req.id }, data: { status: 'REJECTED' } });
      await this.prisma.trackerDevice.update({ where: { id: deviceId }, data: { status: 'REVOKED', revokedAt: new Date(), revokedByUserId: ctx.userId, revokeReason: reason || 'Pairing rejected by HR' } });
      await this.audit.record({ action: 'device.pairing.rejected', entity: 'TrackerDevice', entityId: deviceId, meta: { by: 'HR', reason: reason ?? null } });
      await this.notifications.notify({ userIds: [device.userId], type: 'security', title: `${device.hostname} pairing rejected`, body: reason ?? `Rejected by ${ctx.userName}`, link: '/me?tab=devices', from: ctx.userName });
      return this.row({ ...device, status: 'REVOKED' });
    }
    const d = await this.activate(device, req.id, 'HR', ctx.userId!);
    return this.row(d);
  }

  async revoke(deviceId: string, reason?: string) {
    const ctx = requireContext();
    const d = await this.prisma.trackerDevice.findUnique({ where: { id: deviceId } });
    if (!d) throw notFound('Device');
    const own = d.userId === ctx.userId;
    if (!own && !hasPerm(ctx, 'devices.manage')) throw forbidden();
    if (!own && !reason?.trim()) throw badRequest('Give a reason for revoking this device', 'REASON_REQUIRED');
    if (d.status === 'REVOKED') return this.row(d);
    const updated = await this.prisma.trackerDevice.update({
      where: { id: deviceId },
      data: { status: 'REVOKED', revokedAt: new Date(), revokedByUserId: ctx.userId, revokeReason: reason?.trim() || (own ? 'Revoked by owner' : null) },
    });
    await this.prisma.devicePairingRequest.updateMany({ where: { deviceId, status: { in: ['PENDING', 'AWAITING_HR'] } }, data: { status: 'CANCELLED' } });
    await this.notifications.withdraw(pairingAlertLink(deviceId));
    this.activeCache.delete(deviceId);
    this.realtime.toRoom(`d:${deviceId}`, TRACKER_SOCKET_EVENTS.deviceRevoked, { by: ctx.userName, reason: updated.revokeReason, message: `This device was removed by ${ctx.userName}` });
    this.realtime.disconnectRoom(`d:${deviceId}`);
    // The owner's web punch card re-checks "tracker required" (no paired tracker → no web punch-in).
    this.realtime.toUser(d.userId, 'device.unpaired', { deviceId, hostname: d.hostname });
    await this.audit.record({ action: 'device.revoked', entity: 'TrackerDevice', entityId: deviceId, meta: { hostname: d.hostname, by: ctx.userName ?? null, reason: updated.revokeReason } });
    if (!own) {
      await this.notifications.notify({
        userIds: [d.userId],
        type: 'security',
        title: `Your device was revoked by ${ctx.userName}`,
        body: `${d.hostname} was signed out of the tracker. Reason: ${reason}`,
        link: '/me?tab=devices',
        from: ctx.userName,
        email: true,
      });
    }
    return this.row(updated);
  }

  /** Offboarding: revoke every device of an exited employee (event employee.statusChanged). */
  async revokeAllFor(employeeId: string, reason: string) {
    const devices = await this.prisma.trackerDevice.findMany({ where: { employeeId, status: { in: ['ACTIVE', 'PENDING'] } } });
    for (const d of devices) {
      await this.prisma.trackerDevice.update({ where: { id: d.id }, data: { status: 'REVOKED', revokedAt: new Date(), revokeReason: reason } });
      this.activeCache.delete(d.id);
      this.realtime.toRoom(`d:${d.id}`, TRACKER_SOCKET_EVENTS.deviceRevoked, { by: 'HR', reason, message: 'This device was removed by HR' });
      this.realtime.disconnectRoom(`d:${d.id}`);
    }
    if (devices.length) await this.audit.record({ action: 'device.revoked', entity: 'Employee', entityId: employeeId, meta: { count: devices.length, reason } });
    return devices.length;
  }

  // ── device-token endpoints ──────────────────────────────────────────────
  async unpairCurrent(deviceId: string, opts: { awayBreak?: boolean; reason?: string } = {}) {
    const d = await this.prisma.trackerDevice.update({
      where: { id: deviceId },
      data: { status: 'REVOKED', revokedAt: new Date(), revokeReason: opts.reason ?? 'Signed out & unpaired on the device' },
    });
    this.activeCache.delete(deviceId);
    this.realtime.toUser(d.userId, 'device.unpaired', { deviceId, hostname: d.hostname });
    await this.audit.record({ action: 'device.unpaired', entity: 'TrackerDevice', entityId: deviceId, meta: { hostname: d.hostname } });
    // Signed out while punched in: on break until back (sign in again, punch, or the tracker works again).
    const onBreak = opts.awayBreak ? !!(await this.time.startAwayBreak(d.employeeId).catch((e) => (this.log.warn(`away break: ${(e as Error).message}`), null)))?.onBreak : false;
    // Signed out while punched in: the reporting manager / team lead hear about it.
    await this.alerts.signedOut(d, new Date(), { onBreak }).catch((e) => this.log.warn(`sign-out alert: ${(e as Error).message}`));
    return { ok: true as const };
  }

  async heartbeat(deviceId: string, employeeId: string, input: TrackerHeartbeatInput): Promise<TrackerHeartbeatResult> {
    const prev = await this.prisma.trackerDevice.findUnique({ where: { id: deviceId }, select: { liveStatus: true, liveTaskId: true } });
    const d = await this.prisma.trackerDevice.update({
      where: { id: deviceId },
      data: {
        lastSeenAt: new Date(),
        liveStatus: input.status,
        liveTaskId: input.taskId ?? null,
        queueDepth: input.queueDepth,
        ...(input.appVersion ? { appVersion: input.appVersion } : {}),
        ...(input.displays ? { displays: input.displays } : {}),
      },
    });
    // The task board shows Running / Paused from this; tell it when it changed.
    if (prev && (prev.liveStatus !== d.liveStatus || prev.liveTaskId !== d.liveTaskId)) {
      this.events.emit('tracker.liveChanged', { employeeId, deviceId, status: d.liveStatus, taskId: d.liveTaskId, prevTaskId: prev.liveTaskId });
    }
    // Working in the tracker again (e.g. signed in again on the desktop): a sign-out break ends. The
    // grace lets a tracker that was just told to start its break report it first. A tracker break still
    // running on the server means its BREAK_END is on its way: that ends it at the exact second instead.
    if (input.status === 'WORKING') await this.time.endAwayBreak(employeeId, new Date(), { minAgeMs: 90_000, keepIfTrackerBreak: true });
    const policy = await this.tctx.policyFor(employeeId);
    return { serverTime: new Date().toISOString(), deviceStatus: d.status === 'ACTIVE' ? 'ACTIVE' : 'REVOKED', policyUpdatedAt: policy.updatedAt };
  }

  async touch(deviceId: string, data: Prisma.TrackerDeviceUpdateInput = {}) {
    await this.prisma.trackerDevice.update({ where: { id: deviceId }, data: { lastSeenAt: new Date(), ...data } }).catch(() => undefined);
  }

  async activeDeviceIdsForEmployees(employeeIds: string[]) {
    const rows = await this.prisma.trackerDevice.findMany({ where: { employeeId: { in: employeeIds }, status: 'ACTIVE' }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  // ── mapping ─────────────────────────────────────────────────────────────
  private async row(d: TrackerDevice, status?: DeviceRow['status']): Promise<DeviceRow> {
    return (await this.rows([d], status === 'AWAITING_HR' ? new Set([d.id]) : new Set()))[0]!;
  }

  private async rows(devices: TrackerDevice[], awaiting: Set<string | null>, latest?: string | null): Promise<DeviceRow[]> {
    const emps = await this.prisma.employee.findMany({
      where: { id: { in: [...new Set(devices.map((d) => d.employeeId))] } },
      select: { id: true, fullName: true, empCode: true, workMode: true },
    });
    const byId = new Map(emps.map((e) => [e.id, e]));
    const latestV = latest === undefined ? await this.latestVersion() : latest;
    return devices.map((d) => {
      const e = byId.get(d.employeeId);
      return {
        id: d.id,
        hostname: d.hostname,
        os: d.os,
        appVersion: d.appVersion,
        status: awaiting.has(d.id) && d.status === 'PENDING' ? 'AWAITING_HR' : (d.status as DeviceRow['status']),
        pairedAt: d.pairedAt?.toISOString() ?? null,
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        lastSyncAt: d.lastSyncAt?.toISOString() ?? null,
        queueDepth: d.queueDepth,
        revokedAt: d.revokedAt?.toISOString() ?? null,
        revokeReason: d.revokeReason,
        employee: e ? { id: e.id, name: e.fullName, empCode: e.empCode, workMode: e.workMode } : null,
        outdated: !!latestV && d.status === 'ACTIVE' && compareVersions(d.appVersion, latestV) < 0,
      };
    });
  }
}
