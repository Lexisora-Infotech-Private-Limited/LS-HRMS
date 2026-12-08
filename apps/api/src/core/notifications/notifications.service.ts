import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { requireContext } from '../context/request-context';
import { MailService } from '../mail/mail.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { env } from '../../config/env';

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
    await this.prisma.notification.createMany({
      data: ids.map((userId) => ({
        tenantId,
        userId,
        type: n.type,
        title: n.title,
        body: n.body,
        link: n.link,
        fromLabel: n.from ?? 'System',
      })),
    });
    this.realtime.toUsers(ids, 'notification', { type: n.type, title: n.title, body: n.body, link: n.link });
    if (n.email) {
      const link = n.link ? `${env.WEB_ORIGIN.replace(/\/$/, '')}${n.link}` : null;
      const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { email: true, name: true } });
      await Promise.all(
        users.map((u) =>
          this.mail.send({ to: u.email, subject: n.title, text: `Hi ${u.name},\n\n${n.body ?? n.title}${link ? `\n\nOpen: ${link}` : ''}\n\n— Lexisora HRMS` }),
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
   * One page of a user's alerts, newest first. `before` is the id of the last alert of the
   * previous page (the `nextCursor` we returned); ties on createdAt are broken by id.
   * Items carry no tenantId / userId.
   */
  async list(userId: string, opts: { before?: string; limit?: number } = {}) {
    const take = Math.min(100, Math.max(1, opts.limit ?? 50));
    const cursor = opts.before ? await this.prisma.notification.findFirst({ where: { id: opts.before, userId }, select: { id: true, createdAt: true } }) : null;
    const rows = await this.prisma.notification.findMany({
      where: { userId, ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      select: { id: true, type: true, title: true, body: true, link: true, fromLabel: true, readAt: true, createdAt: true },
    });
    const items = rows.slice(0, take);
    return { items, nextCursor: rows.length > take ? items[items.length - 1]!.id : null };
  }

  unreadCount(userId: string) {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  async markRead(userId: string, id?: string) {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(id ? { id } : {}) },
      data: { readAt: new Date() },
    });
  }
}
