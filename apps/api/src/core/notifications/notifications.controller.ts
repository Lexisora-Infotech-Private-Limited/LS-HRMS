import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { alertsQuery, formatDayMonth, istDateKey, type AlertCounts, type AlertPage } from '@lexisora/shared';
import { ZodPipe } from '../http/zod.pipe';
import { requireContext } from '../context/request-context';
import { RequirePerm } from '../auth/decorators';
import { NotificationsService } from './notifications.service';

/** "Today" / "Yesterday" / "26 Sep", judged on the IST business day (not server time). */
function whenLabel(d: Date): string {
  const key = istDateKey(d);
  if (key === istDateKey()) return 'Today';
  if (key === istDateKey(new Date(Date.now() - 86400_000))) return 'Yesterday';
  return formatDayMonth(d);
}

@Controller('notifications')
@RequirePerm('alerts.view')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /** Cursor paged: `?before=<nextCursor>&limit=50` → { items, nextCursor }. */
  @Get()
  async list(@Query(new ZodPipe(alertsQuery)) q: z.infer<typeof alertsQuery>): Promise<AlertPage> {
    const page = await this.notifications.list(requireContext().userId!, q);
    return {
      items: page.items.map((n) => ({ ...n, readAt: n.readAt?.toISOString() ?? null, createdAt: n.createdAt.toISOString(), when: whenLabel(n.createdAt) })),
      nextCursor: page.nextCursor,
    };
  }

  @Get('count')
  async count() {
    return { unread: await this.notifications.unreadCount(requireContext().userId!) };
  }

  /** Alerts page tab chips: totals over all alerts, not just the loaded page. */
  @Get('tab-counts')
  tabCounts(): Promise<AlertCounts> {
    return this.notifications.tabCounts(requireContext().userId!);
  }

  @Post('read-all')
  @HttpCode(204)
  async readAll() {
    await this.notifications.markRead(requireContext().userId!);
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@Param('id') id: string) {
    await this.notifications.markRead(requireContext().userId!, id);
  }
}
