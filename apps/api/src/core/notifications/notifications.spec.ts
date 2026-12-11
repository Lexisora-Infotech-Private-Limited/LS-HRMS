import { describe, expect, it, vi } from 'vitest';
import { runAsTenant } from '../context/request-context';
import { alertFrom, NotificationsService } from './notifications.service';

type Row = { id: string; userId: string; type: string; title: string; body: string | null; link: string | null; fromLabel: string; readAt: Date | null; createdAt: Date };

/** In-memory stand-in for the few Prisma calls NotificationsService makes. */
function fakePrisma(rows: Row[]) {
  const older = (r: Row, w: any) =>
    !w.OR || w.OR.some((o: any) => (o.createdAt.lt ? r.createdAt < o.createdAt.lt : +r.createdAt === +o.createdAt && r.id < o.id.lt));
  const match = (r: Row, w: any) =>
    (w.userId === undefined || r.userId === w.userId) &&
    (w.readAt !== null || r.readAt === null) &&
    (w.link === undefined || r.link === w.link) &&
    (w.id === undefined || (typeof w.id === 'string' ? r.id === w.id : w.id.in.includes(r.id))) &&
    older(r, w);
  const notification = {
    findMany: vi.fn(async ({ where, take }: any) =>
      rows
        .filter((r) => match(r, where))
        .sort((a, b) => +b.createdAt - +a.createdAt || (b.id < a.id ? -1 : 1))
        .slice(0, take ?? Infinity),
    ),
    findFirst: vi.fn(async ({ where }: any) => rows.find((r) => match(r, where)) ?? null),
    count: vi.fn(async ({ where }: any) => rows.filter((r) => match(r, where)).length),
    deleteMany: vi.fn(async ({ where }: any) => {
      const keep = rows.filter((r) => !match(r, where));
      rows.splice(0, rows.length, ...keep);
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      for (const r of rows) if (match(r, where)) Object.assign(r, data);
    }),
    createManyAndReturn: vi.fn(async ({ data }: any) => {
      const made = (data as any[]).map((d, i) => ({ id: `new${rows.length + i}`, readAt: null, createdAt: new Date(), body: null, link: null, ...d }) as Row);
      rows.push(...made);
      return made;
    }),
  };
  return { notification, raw: { notification } };
}

const realtime = { toUsers: vi.fn(), toUser: vi.fn() };
const svc = (rows: Row[]) => new NotificationsService(fakePrisma(rows) as any, realtime as any, {} as any);

let n = 0;
const row = (over: Partial<Row>): Row => {
  n++;
  return { id: `n${String(n).padStart(4, '0')}`, userId: 'u1', type: 'info', title: `Alert ${n}`, body: null, link: null, fromLabel: 'System', readAt: null, createdAt: new Date(Date.UTC(2026, 11, 1, 0, n)), ...over };
};

describe('NotificationsService tabs', () => {
  // 120 alerts, newest last in the array: every 3rd is an approval, 40 are read.
  const make = () =>
    Array.from({ length: 120 }, (_, i) =>
      row({ type: i % 3 === 0 ? 'leave.request' : 'helpdesk.resolved', readAt: i < 40 ? new Date() : null }),
    );

  it('counts every alert, not just the first page', async () => {
    const s = svc(make());
    expect(await s.tabCounts('u1')).toEqual({ all: 120, unread: 80, approvals: 40, reminders: 0, other: 80 });
    expect(await s.unreadCount('u1')).toBe(80);
  });

  it('a category tab pages through all matching alerts, past the first batch', async () => {
    const s = svc(make());
    const p1 = await s.list('u1', { tab: 'approvals', limit: 25 });
    expect(p1.items).toHaveLength(25);
    expect(p1.items.every((a) => a.type === 'leave.request')).toBe(true);
    const p2 = await s.list('u1', { tab: 'approvals', limit: 25, before: p1.nextCursor! });
    expect(p2.items).toHaveLength(15);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((a) => a.id)).size).toBe(40);
  });

  it('the unread tab only returns unread alerts', async () => {
    const s = svc(make());
    const p = await s.list('u1', { tab: 'unread', limit: 100 });
    expect(p.items).toHaveLength(80);
    expect(p.items.every((a) => a.readAt === null)).toBe(true);
  });

  it('withdraw removes a stale request alert for every recipient; resolve marks it read', async () => {
    const rows = [
      row({ userId: 'hr1', link: '/devices?tab=pending&device=d1' }),
      row({ userId: 'hr2', link: '/devices?tab=pending&device=d1' }),
      row({ userId: 'hr1', link: '/devices?tab=pending&device=d2' }),
    ];
    const s = svc(rows);
    await s.withdraw('/devices?tab=pending&device=d1');
    expect(rows.map((r) => r.link)).toEqual(['/devices?tab=pending&device=d2']);
    expect(realtime.toUsers).toHaveBeenCalledWith(expect.arrayContaining(['hr1', 'hr2']), 'notification.withdrawn', { link: '/devices?tab=pending&device=d1' });
    await s.resolve('/devices?tab=pending&device=d2');
    expect(rows[0]!.readAt).toBeInstanceOf(Date);
  });

  it('a new alert is pushed to each recipient with its own id (the web pops it up once)', async () => {
    const rows: Row[] = [];
    realtime.toUser.mockClear();
    await runAsTenant('t1', () => svc(rows).notify({ userIds: ['u1', 'u2', 'u1'], type: 'tracker.switched', title: 'Tracker switched', body: 'On PC-1', link: '/me', from: 'Lexisora Tracker' }));
    expect(rows).toHaveLength(2);
    expect(realtime.toUser).toHaveBeenCalledTimes(2);
    for (const r of rows) {
      expect(realtime.toUser).toHaveBeenCalledWith(r.userId, 'notification', expect.objectContaining({ id: r.id, title: 'Tracker switched', fromLabel: 'Lexisora Tracker', readAt: null }));
    }
  });

  it('"From" shows the person who did it (CEO announcing Employee of the Month), not a generic "HR"', () => {
    expect(alertFrom('HR', 'Arun Kumar')).toBe('Arun Kumar');
    expect(alertFrom('HR', undefined)).toBe('HR'); // a scheduled reminder: nobody behind it
    expect(alertFrom('HR', '  ')).toBe('HR');
    expect(alertFrom('Helpdesk', 'Arun Kumar')).toBe('Helpdesk'); // explicit senders kept
    expect(alertFrom(undefined, 'Arun Kumar')).toBe('System');
  });
});
