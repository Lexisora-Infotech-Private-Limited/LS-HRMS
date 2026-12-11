import { Injectable, Logger } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { LoginBrandingPublic, LoginInput, LoginResponse, SessionUser } from '@lexisora/shared';
import { fontPairOf, initialsOf, loginBrandingOf, withoutPlatformOnly } from '@lexisora/shared';
import { env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { AppError, badRequest } from '../http/errors';
import { MailService } from '../mail/mail.service';
import { resetPasswordEmail } from '../mail/templates/reset-password-email';
import { AuditService } from '../audit/audit.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { randomToken, sha256, TokenService } from './token.service';
import { applyVcardAccess } from './vcard-access';
import { isWorkspaceSuspended, planPermissions } from './entitlement-hooks';

export type ClientMeta = { ip?: string; userAgent?: string };

@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /** Accepts "lexisora.hrms.app", "lexisora" or a custom domain. */
  async resolveTenant(workspace: string) {
    const w = workspace.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const t = await this.prisma.raw.tenant.findFirst({
      where: { OR: [{ domain: w }, { slug: w }, { slug: w.split('.')[0] }] },
    });
    if (!t) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'No workspace found at that address');
    if (t.status === 'SUSPENDED') throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');
    return t;
  }

  /**
   * The login page's look for a workspace, before anyone signs in. Only what the page shows (name,
   * public logo, font, colours, layout, panel text) and only once the workspace published a theme or a
   * login design; otherwise null and the page keeps the default Lexisora look. An unknown workspace
   * also gets null, the same as one that never branded its login page.
   */
  async loginBranding(workspace: string): Promise<LoginBrandingPublic | null> {
    if (!workspace.trim()) return null;
    const t = await this.resolveTenant(workspace).catch(() => null);
    if (!t) return null;
    const published = (await this.prisma.raw.brandingVersion.count({ where: { tenantId: t.id, status: 'PUBLISHED', OR: [{ publishedById: { not: null } }, { version: { gt: 1 } }] } })) > 0;
    if (!published && t.brandLogin === null) return null;
    const { logoFileId, ...login } = loginBrandingOf(t.brandLogin);
    const logo = logoFileId ?? t.logoFileId;
    return {
      productName: t.brandName ?? t.name,
      logoUrl: logo ? `/api/v1/files/${logo}/public` : null,
      fontKey: fontPairOf(t.brandFont).key,
      login,
    };
  }

  async login(input: LoginInput, meta: ClientMeta): Promise<LoginResponse & { refreshToken: string }> {
    const tenant = await this.resolveTenant(input.workspace);
    const user = await this.prisma.raw.user.findUnique({
      where: { tenantId_email: { tenantId: tenant.id, email: input.email } },
      include: { role: true, employee: true },
    });
    const ok = user?.passwordHash && (await bcrypt.compare(input.password, user.passwordHash));
    if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    // A deleted employee's official email signs in nowhere, as if it did not exist.
    if (user.employee?.deletedAt) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    if (user.status === 'DISABLED') throw new AppError(403, 'ACCOUNT_DISABLED', 'Your account is disabled');
    if (user.employee?.status === 'EXITED') throw new AppError(403, 'ACCOUNT_EXITED', 'Your employment has ended');

    // Wireframe rule: mobile access is enabled only for top-level roles (CEO/Admin/HR by default).
    if (input.client === 'mobile' && !user.role.permissions.includes('mobile.access')) {
      throw new AppError(403, 'MOBILE_NOT_ALLOWED', 'Mobile access is enabled only for CEO, Admin and HR roles');
    }

    // Single active session policy: tracker keeps its own token lifecycle so field agents don't get
    // bumped off by a web login; web and mobile share the one-session rule. The check-revoke-create
    // path runs in one DB transaction so simultaneous logins can't both see "no existing session".
    const rawRefreshToken = randomToken(48);
    // Typed through a cast: it is set inside the transaction callback, which TypeScript's flow analysis
    // can't see, so a plain `= null` would leave it typed as never after the transaction.
    let forcedExisting = null as { client: string; ip: string | null; userAgent: string | null; createdAt: Date } | null;
    let revokedTrackerIds: string[] = [];
    await this.prisma.raw.$transaction(async (tx) => {
      if (input.client !== 'tracker') {
        const existing = await tx.refreshToken.findFirst({
          where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() }, client: { in: ['web', 'mobile'] } },
          orderBy: { createdAt: 'desc' },
        });
        if (existing) {
          if (!input.force) {
            throw new AppError(
              409,
              'ACTIVE_SESSION_EXISTS',
              'Your account is already signed in on another device. Continue here to sign the other session out.',
              {
                client: existing.client,
                loginAt: existing.createdAt.toISOString(),
                lastUsedAt: existing.createdAt.toISOString(),
                ip: existing.ip,
                userAgent: existing.userAgent,
              },
            );
          }
          forcedExisting = existing;
          // Revoke every other interactive refresh token for this user.
          await tx.refreshToken.updateMany({
            where: { userId: user.id, revokedAt: null, client: { in: ['web', 'mobile'] } },
            data: { revokedAt: new Date() },
          });
          // Spec § 6: the previous system's tracker must stop recording after a force-login elsewhere.
          const activeTrackers = await tx.trackerDevice.findMany({
            where: { userId: user.id, status: 'ACTIVE' },
            select: { id: true },
          });
          revokedTrackerIds = activeTrackers.map((t) => t.id);
          if (revokedTrackerIds.length) {
            await tx.trackerDevice.updateMany({
              where: { id: { in: revokedTrackerIds } },
              data: { status: 'REVOKED', revokedAt: new Date(), revokeReason: 'Signed in on another device via Force login' },
            });
          }
        }
      }
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), status: 'ACTIVE' } });
      await tx.refreshToken.create({
        data: {
          tenantId: tenant.id,
          userId: user.id,
          tokenHash: sha256(rawRefreshToken),
          client: input.client,
          ip: meta.ip,
          userAgent: meta.userAgent?.slice(0, 250),
          expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86400_000),
        },
      });
    });

    if (forcedExisting) {
      await this.audit.recordRaw(tenant.id, {
        actorUserId: user.id,
        actorName: user.name,
        action: 'auth.force_logout',
        entity: 'User',
        entityId: user.id,
        meta: {
          client: input.client,
          endedClient: forcedExisting.client,
          endedIp: forcedExisting.ip,
          endedUserAgent: forcedExisting.userAgent,
          revokedTrackers: revokedTrackerIds.length,
        },
        ip: meta.ip,
      });
      // Immediate kill signal: the old browser and the user's tracker both listen on this user room.
      this.realtime.toUser(user.id, 'session.force_logout', {
        reason: 'Your account signed in on another device.',
        newClient: input.client,
        at: new Date().toISOString(),
      });
      for (const deviceId of revokedTrackerIds) {
        this.realtime.toRoom(`device:${deviceId}`, 'device.revoked', { reason: 'Signed in on another device' });
      }
    }
    await this.audit.recordRaw(tenant.id, { actorUserId: user.id, actorName: user.name, action: 'auth.login', entity: 'User', entityId: user.id, meta: { client: input.client, forced: !!input.force }, ip: meta.ip });
    return {
      accessToken: this.tokens.signAccess(user.id, tenant.id),
      expiresIn: env.ACCESS_TOKEN_TTL_SEC,
      refreshToken: rawRefreshToken,
      user: await this.sessionUser(user.id),
    };
  }

  private async issueRefresh(userId: string, tenantId: string, client: string, meta: ClientMeta) {
    const token = randomToken(48);
    await this.prisma.raw.refreshToken.create({
      data: {
        tenantId,
        userId,
        tokenHash: sha256(token),
        client,
        ip: meta.ip,
        userAgent: meta.userAgent?.slice(0, 250),
        expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86400_000),
      },
    });
    return token;
  }

  /**
   * Rotating refresh: old token is revoked; reuse of a revoked token revokes the whole family.
   * A short grace window tolerates a benign race (e.g. several tabs, or the web app and the
   * desktop tracker, all waking from sleep together and refreshing within the same instant) by
   * following the rotation chain to the still-valid token instead of flagging it as reuse.
   */
  async refresh(token: string, meta: ClientMeta) {
    const REUSE_GRACE_MS = 15_000;
    const first = await this.prisma.raw.refreshToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!first) throw new AppError(401, 'SESSION_EXPIRED', 'Please sign in again');
    let row = first;
    while (row.revokedAt && row.replacedBy && Date.now() - row.revokedAt.getTime() < REUSE_GRACE_MS) {
      const next = await this.prisma.raw.refreshToken.findUnique({ where: { tokenHash: row.replacedBy } });
      if (!next) break;
      row = next;
    }
    if (row.expiresAt < new Date()) throw new AppError(401, 'SESSION_EXPIRED', 'Please sign in again');
    if (row.revokedAt) {
      await this.prisma.raw.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      this.log.warn(`Refresh token reuse detected for user ${row.userId}`);
      throw new AppError(401, 'SESSION_EXPIRED', 'Please sign in again');
    }
    const user = await this.prisma.raw.user.findUnique({ where: { id: row.userId }, include: { employee: { select: { deletedAt: true } } } });
    if (!user || user.status === 'DISABLED' || user.employee?.deletedAt) throw new AppError(401, 'SESSION_EXPIRED', 'Please sign in again');
    // A workspace suspended while someone was signed in: no new access tokens.
    if (await isWorkspaceSuspended(row.tenantId)) {
      await this.prisma.raw.refreshToken.updateMany({ where: { tenantId: row.tenantId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');
    }
    const next = await this.issueRefresh(row.userId, row.tenantId, row.client, meta);
    await this.prisma.raw.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date(), replacedBy: sha256(next) } });
    return {
      accessToken: this.tokens.signAccess(row.userId, row.tenantId),
      expiresIn: env.ACCESS_TOKEN_TTL_SEC,
      refreshToken: next,
      user: await this.sessionUser(row.userId),
    };
  }

  // ── tracker → web ("Switch account" in the tracker signs the browser on that PC in too) ─────────
  /** One-time web sign-in codes. In memory, 2-minute life, used once. */
  private readonly oneTimeSignIns = new Map<string, { userId: string; tenantId: string; exp: number }>();

  /** Minted only right after a password-checked "Switch account" in the tracker (see DevicesService). */
  createOneTimeSignIn(userId: string, tenantId: string): { token: string; expiresAt: string } {
    const now = Date.now();
    for (const [k, v] of this.oneTimeSignIns) if (v.exp < now) this.oneTimeSignIns.delete(k);
    const token = randomToken(32);
    const exp = now + 2 * 60_000;
    this.oneTimeSignIns.set(sha256(token), { userId, tenantId, exp });
    return { token, expiresAt: new Date(exp).toISOString() };
  }

  /** The browser redeems the code: a normal web session for that person (same checks as login). */
  async redeemOneTimeSignIn(token: string, meta: ClientMeta): Promise<LoginResponse & { refreshToken: string }> {
    const key = sha256(token);
    const h = this.oneTimeSignIns.get(key);
    this.oneTimeSignIns.delete(key);
    const expired = () => new AppError(401, 'SIGNIN_LINK_EXPIRED', 'This sign-in link has expired. Sign in with your email and password.');
    if (!h || h.exp < Date.now()) throw expired();
    const user = await this.prisma.raw.user.findUnique({ where: { id: h.userId }, include: { employee: true } });
    if (!user || user.tenantId !== h.tenantId || user.employee?.deletedAt) throw expired();
    if (user.status === 'DISABLED') throw new AppError(403, 'ACCOUNT_DISABLED', 'Your account is disabled');
    if (user.employee?.status === 'EXITED') throw new AppError(403, 'ACCOUNT_EXITED', 'Your employment has ended');
    if (await isWorkspaceSuspended(h.tenantId)) throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended');

    await this.prisma.raw.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), status: 'ACTIVE' } });
    const refreshToken = await this.issueRefresh(user.id, h.tenantId, 'web', meta);
    await this.audit.recordRaw(h.tenantId, { actorUserId: user.id, actorName: user.name, action: 'auth.login', entity: 'User', entityId: user.id, meta: { client: 'web', via: 'tracker-switch' }, ip: meta.ip });
    return {
      accessToken: this.tokens.signAccess(user.id, h.tenantId),
      expiresIn: env.ACCESS_TOKEN_TTL_SEC,
      refreshToken,
      user: await this.sessionUser(user.id),
    };
  }

  async logout(token: string | undefined) {
    if (!token) return;
    await this.prisma.raw.refreshToken.updateMany({ where: { tokenHash: sha256(token), revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async sessionUser(userId: string): Promise<SessionUser> {
    const u = await this.prisma.raw.user.findUniqueOrThrow({
      where: { id: userId },
      include: { role: true, employee: { include: { designation: true, department: true } } },
    });
    const t = await this.prisma.raw.tenant.findUniqueOrThrow({ where: { id: u.tenantId } });
    // A theme someone published (Branding → Publish theme / Set default) is applied exactly as
    // published. A workspace that only has the automatic v1 from sign-up (no publisher) keeps the
    // app's built-in theme (session branding null).
    const published = (await this.prisma.raw.brandingVersion.count({ where: { tenantId: t.id, status: 'PUBLISHED', OR: [{ publishedById: { not: null } }, { version: { gt: 1 } }] } })) > 0;
    const e = u.employee;
    const name = e?.fullName ?? u.name;
    const title = e ? [e.designation?.name, e.department?.name].filter(Boolean).join(' · ') || null : null;
    return {
      id: u.id,
      tenantId: t.id,
      tenantName: t.brandName ?? t.name,
      tenantDomain: t.domain,
      employeeId: e?.id ?? null,
      email: u.email,
      name,
      firstName: e?.firstName ?? name.split(' ')[0]!,
      initials: initialsOf(name),
      title,
      roleKey: u.role.key,
      roleName: u.role.name,
      permissions: withoutPlatformOnly(await planPermissions(u.tenantId, await applyVcardAccess(this.prisma, u.tenantId, { roleKey: u.role.key, employeeId: e?.id ?? null }, u.role.permissions)), u.isPlatformAdmin),
      isPlatformAdmin: u.isPlatformAdmin,
      workMode: e?.workMode ?? null,
      punchExempt: !!e?.punchExempt,
      branding:
        published || t.logoFileId
          ? {
              accent: t.brandAccent,
              accent2: t.brandAccent2,
              font: t.brandFont,
              logoUrl: t.logoFileId ? `/api/v1/files/${t.logoFileId}/public` : null,
            }
          : null,
      region: t.region === 'GB' ? 'GB' : 'IN',
    };
  }

  /**
   * Product decision (2026-12-08): tell the person when the email is not registered, instead of the
   * silent "if an account exists" reply. The controller rate-limits this endpoint per IP so it cannot
   * be used to probe many addresses quickly.
   */
  async forgotPassword(workspace: string, email: string) {
    const tenant = await this.resolveTenant(workspace); // 404 "No workspace found at that address", like sign-in
    const user = await this.prisma.raw.user.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email } }, include: { employee: { select: { deletedAt: true, status: true } } } });
    // A deleted employee's email counts as not registered (same as sign-in).
    if (!user || user.employee?.deletedAt) {
      throw new AppError(404, 'EMAIL_NOT_FOUND', 'This email is not registered in this workspace. Check the address or contact your HR team.');
    }
    // No reset mail for a disabled or exited account: it could not sign in anyway.
    if (user.status === 'DISABLED') throw new AppError(403, 'ACCOUNT_DISABLED', 'Your account is disabled. Contact your HR team.');
    if (user.employee?.status === 'EXITED') throw new AppError(403, 'ACCOUNT_EXITED', 'Your employment has ended, so this account cannot be reset.');
    const token = randomToken(32);
    await this.prisma.raw.passwordResetToken.create({
      data: { tenantId: tenant.id, userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) },
    });
    const link = `${env.WEB_ORIGIN.replace(/\/+$/, '')}/reset-password?token=${token}`;
    // HTML email with a "Reset Password" button; the plain-text part keeps the link for text-only mail apps.
    const mail = resetPasswordEmail({ name: user.name, resetUrl: link, expiryMinutes: 60 });
    await this.mail.send({ to: user.email, subject: mail.subject, html: mail.html, text: mail.text });
  }

  async resetPassword(token: string, password: string) {
    const row = await this.prisma.raw.passwordResetToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw badRequest('This reset link is invalid or has expired', 'RESET_INVALID');
    // A reset must never re-open a deleted, disabled or exited account (it used to set ACTIVE).
    const owner = await this.prisma.raw.user.findUnique({ where: { id: row.userId }, include: { employee: { select: { deletedAt: true, status: true } } } });
    if (!owner || owner.status === 'DISABLED' || owner.employee?.deletedAt || owner.employee?.status === 'EXITED') throw badRequest('This reset link is invalid or has expired', 'RESET_INVALID');
    await this.prisma.raw.$transaction([
      this.prisma.raw.user.update({ where: { id: row.userId }, data: { passwordHash: await bcrypt.hash(password, 10), status: 'ACTIVE' } }),
      this.prisma.raw.passwordResetToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
      this.prisma.raw.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
  }

  async listSessions(userId: string, currentRefreshToken?: string) {
    const rows = await this.prisma.raw.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, tokenHash: true, client: true, ip: true, userAgent: true, createdAt: true, expiresAt: true },
    });
    const currentHash = currentRefreshToken ? sha256(currentRefreshToken) : null;
    return rows.map((r) => ({
      id: r.id,
      client: r.client,
      ip: r.ip,
      userAgent: r.userAgent,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      current: currentHash !== null && r.tokenHash === currentHash,
    }));
  }

  async revokeOtherSessions(userId: string, currentRefreshToken: string | undefined) {
    const currentHash = currentRefreshToken ? sha256(currentRefreshToken) : null;
    const where = currentHash
      ? { userId, revokedAt: null, tokenHash: { not: currentHash } }
      : { userId, revokedAt: null };
    const r = await this.prisma.raw.refreshToken.updateMany({ where, data: { revokedAt: new Date() } });
    if (r.count > 0) {
      this.realtime.toUser(userId, 'session.force_logout', { reason: 'Signed out from another session.', at: new Date().toISOString() });
    }
    return { revoked: r.count };
  }

  async revokeSessionById(userId: string, sessionId: string, currentRefreshToken: string | undefined) {
    const row = await this.prisma.raw.refreshToken.findFirst({ where: { id: sessionId, userId, revokedAt: null } });
    if (!row) throw badRequest('Session not found', 'NOT_FOUND');
    const currentHash = currentRefreshToken ? sha256(currentRefreshToken) : null;
    if (currentHash && row.tokenHash === currentHash) throw badRequest('Use sign out to end the current session', 'CANNOT_REVOKE_CURRENT');
    await this.prisma.raw.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    this.realtime.toUser(userId, 'session.force_logout', { reason: 'This session was ended from another device.', at: new Date().toISOString() });
    return { revoked: 1 };
  }

  async changePassword(userId: string, current: string, next: string) {
    const u = await this.prisma.raw.user.findUniqueOrThrow({ where: { id: userId } });
    if (!u.passwordHash || !(await bcrypt.compare(current, u.passwordHash))) {
      throw badRequest('Current password is incorrect', 'INVALID_PASSWORD');
    }
    if (await bcrypt.compare(next, u.passwordHash)) {
      throw badRequest('New password must be different from the current one', 'SAME_PASSWORD');
    }
    // Revoke every other active session so a compromised device cannot stay signed in after a change.
    await this.prisma.raw.$transaction([
      this.prisma.raw.user.update({ where: { id: userId }, data: { passwordHash: await bcrypt.hash(next, 10) } }),
      this.prisma.raw.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
  }

  /** Invited users (Add employee → onboarding invite) set their password here. */
  async acceptInvite(token: string, password: string, meta: ClientMeta) {
    const u = await this.prisma.raw.user.findUnique({ where: { inviteToken: token }, include: { role: true, employee: { select: { deletedAt: true, status: true } } } });
    // An invite sent before the employee was deleted (or the account disabled) no longer opens anything.
    if (!u || u.status === 'DISABLED' || u.employee?.deletedAt || u.employee?.status === 'EXITED' || (u.inviteExpiresAt && u.inviteExpiresAt < new Date())) throw badRequest('This invite link is invalid or has expired', 'INVITE_INVALID');
    await this.prisma.raw.user.update({
      where: { id: u.id },
      data: { passwordHash: await bcrypt.hash(password, 10), inviteToken: null, inviteExpiresAt: null, status: 'ACTIVE', lastLoginAt: new Date() },
    });
    const refreshToken = await this.issueRefresh(u.id, u.tenantId, 'web', meta);
    return {
      accessToken: this.tokens.signAccess(u.id, u.tenantId),
      expiresIn: env.ACCESS_TOKEN_TTL_SEC,
      refreshToken,
      user: await this.sessionUser(u.id),
    };
  }

  static hashPassword(p: string) {
    return bcrypt.hash(p, 10);
  }
}
