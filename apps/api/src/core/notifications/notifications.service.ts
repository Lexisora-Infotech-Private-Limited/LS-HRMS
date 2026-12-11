import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ALERT_TAB_CATEGORY, alertCategory, type AlertCounts, type AlertDto, type AlertTab } from '@lexisora/shared';
import { PrismaService } from '../prisma/prisma.service';
import { getContext, requireContext } from '../context/request-context';
import { MailService } from '../mail/mail.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { env } from '../../config/env';

/** Rows read per query while filling a category tab's page. */
const SCAN_BATCH = 200;
type AlertRow = { id: string; type: string; title: string; body: string | null; link: string | null; fromLabel: string; readAt: Date | null; createdAt: Date };

export type NotifyInput = {
  /** Recipient user ids (use `usersForEmployees` to map employee ids). */
  userIds: string[];
  type: string;
  title: string;
  body?: string;
  link?: string;
  from?: string;
  /** Also send an email to each recipient. */
  email?: boolean;
};

/**
 * The alert's "From": a person did it (HR announcing Employee of the Month, publishing a policy,
 * changing a designation…) → that person's name, as the alert's own page shows it. Only the generic
 * "HR" label is replaced; a scheduled job (reminders, digests) has no person behind it and keeps "HR".
 * Explicit senders (a name, "Helpdesk", "Payroll", "Lexisora Tracker") are kept as given.
 */
export function alertFrom(from: string | undefined, actorName: string | undefined): string {
  if (from === 'HR' && actorName?.trim()) return actorName.trim();
  return from ?? 'System';
}

/**
 * In-app alerts (Alerts screen + header count), realtime push and optional email.
 * Every domain calls this instead of writing Notification rows directly.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
    private readonly mail: MailService,
  ) {}

  async notify(n: NotifyInput): Promise<void> {
    const ids = [...new Set(n.userIds.filter(Boolean))];
    if (!ids.length) return;
    const tenantId = requireContext().tenantId;
    const fromLabel = alertFrom(n.from, getContext()?.userName);
    const rows = await this.prisma.notification.createManyAndReturn({
      data: ids.map((userId) => ({
        tenantId,
        userId,
        type: n.type,
        title: n.title,
        body: n.body,
        link: n.link,
        fromLabel,
      })),
      select: { id: true, userId: true, type: true, title: true, body: true, link: true, fromLabel: true, createdAt: true },
    });
    // Each person gets their own alert (AlertDto: its id lets the web pop it up once and mark it read).
    for (const r of rows) {
      const alert: AlertDto = { id: r.id, type: r.type, title: r.title, body: r.body, link: r.link, fromLabel: r.fromLabel, readAt: null, createdAt: r.createdAt.toISOString() };
      this.realtime.toUser(r.userId, 'notification', alert);
    }
    if (n.email) {
      const link = n.link ? `${env.WEB_ORIGIN.replace(/\/$/, '')}${n.link}` : null;
      const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { email: true, name: true } });
      await Promise.all(
        users.map((u) =>
          this.mail.send({ to: u.email, subject: n.title, text: `Hi ${u.name},\n\n${n.body ?? n.title}${link ? `\n\nOpen in Lexisora HRMS: ${link}` : ''}\n\n— Lexisora HRMS` }),
        ),
      );
    }
  }

  /** Map employee ids → their user ids (skips employees without a login). */
  async usersForEmployees(employeeIds: (string | null | undefined)[]): Promise<string[]> {
    const ids = employeeIds.filter((x): x is string => !!x);
    if (!ids.length) return [];
    const rows = await this.prisma.employee.findMany({ where: { id: { in: ids } }, select: { userId: true } });
    return rows.map((r) => r.userId).filter((x): x is string => !!x);
  }

  /** User ids of everyone holding a permission (e.g. all HR for a new onboarding). */
  async usersWithPermission(perm: string): Promise<string[]> {
    const roles = await this.prisma.role.findMany({ where: { permissions: { has: perm } }, select: { id: true } });
    const users = await this.prisma.user.findMany({
      where: { roleId: { in: roles.map((r) => r.id) }, status: 'ACTIVE' },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  /**
   * One page of a user's alerts for a tab, newest first. `before` is the id of the last alert of the
   * previous page (the `nextCursor` we returned); ties on createdAt are broken by id.
   * Categories are worked out from type/link/title (`alertCategory`), not stored, so a category tab
   * scans older alerts in batches until the page is full. Items carry no tenantId / userId.
   */
  async list(userId: string, opts: { tab?: AlertTab; before?: string; limit?: number } = {}) {
    const take = Math.min(100, Math.max(1, opts.limit ?? 50));
    const category = ALERT_TAB_CATEGORY[opts.tab ?? 'all'];
    const where: Prisma.NotificationWhereInput = { userId, ...(opts.tab === 'unread' ? { readAt: null } : {}) };
    let cursor = opts.before ? await this.prisma.notification.findFirst({ where: { id: opts.before, userId }, select: { id: true, createdAt: true } }) : null;
    const out: AlertRow[] = [];
    for (;;) {
      const want = category ? SCAN_BATCH : take + 1 - out.length;
      const rows = await this.page(where, cursor, want);
      for (const r of rows) if (!category || alertCategory(r.type, r.link, r.title) === category) out.push(r);
      if (out.length > take || rows.length < want) break;
      cursor = rows[rows.length - 1]!;
    }
    const items = out.slice(0, take);
    return { items, nextCursor: out.length > take ? items[items.length - 1]!.id : null };
  }

  private page(where: Prisma.NotificationWhereInput, cursor: { id: string; createdAt: Date } | null, take: number): Promise<AlertRow[]> {
    return this.prisma.notification.findMany({
      where: { ...where, ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      select: { id: true, type: true, title: true, body: true, link: true, fromLabel: true, readAt: true, createdAt: true },
    });
  }

  unreadCount(userId: string) {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  /** Per-tab totals over ALL of the user's alerts, so the tabs agree with the header badge. */
  async tabCounts(userId: string): Promise<AlertCounts> {
    const rows = await this.prisma.notification.findMany({ where: { userId }, select: { type: true, link: true, title: true, readAt: true } });
    const c: AlertCounts = { all: rows.length, unread: 0, approvals: 0, reminders: 0, other: 0 };
    for (const r of rows) {
      if (!r.readAt) c.unread++;
      const cat = alertCategory(r.type, r.link, r.title);
      c[cat === 'approval' ? 'approvals' : cat === 'reminder' ? 'reminders' : 'other']++;
    }
    return c;
  }

  /**
   * Take back alerts that asked for an action which no longer exists (the request was cancelled or
   * expired), for every recipient. `link` must be unique to that request, e.g. it carries the record id.
   * Works without a request context (crons, tracker endpoints).
   */
  async withdraw(link: string): Promise<void> {
    const rows = await this.prisma.raw.notification.findMany({ where: { link }, select: { id: true, userId: true } });
    if (!rows.length) return;
    await this.prisma.raw.notification.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    this.realtime.toUsers([...new Set(rows.map((r) => r.userId))], 'notification.withdrawn', { link });
  }

  /** Mark alerts with this link read for every recipient: someone has already acted on them (e.g. HR decided). */
  async resolve(link: string): Promise<void> {
    const rows = await this.prisma.raw.notification.findMany({ where: { link, readAt: null }, select: { id: true, userId: true } });
    if (!rows.length) return;
    await this.prisma.raw.notification.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { readAt: new Date() } });
    this.realtime.toUsers([...new Set(rows.map((r) => r.userId))], 'notification.withdrawn', { link });
  }

  async markRead(userId: string, id?: string) {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(id ? { id } : {}) },
      data: { readAt: new Date() },
    });
  }
}
