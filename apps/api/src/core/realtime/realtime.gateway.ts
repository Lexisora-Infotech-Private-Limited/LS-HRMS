import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { TokenService } from '../auth/token.service';
import { deviceTokenHooks } from '../auth/auth.middleware';
import { isWorkspaceSuspended } from '../auth/entitlement-hooks';

export type SocketUser = { userId: string; tenantId: string; employeeId: string | null; deviceId?: string };

/**
 * Single Socket.IO namespace. Rooms:
 *   t:<tenantId>          — tenant-wide broadcasts (policy changes, notices)
 *   u:<userId>            — per-user (notifications, approvals, chat DMs)
 *   d:<deviceId>          — a paired tracker device
 *   ch:<channelId>        — chat channel members (joined by the chat module)
 * Handlers in domain gateways read `socket.data.user`.
 */
@WebSocketGateway({ path: '/socket.io', cors: { origin: env.WEB_ORIGIN, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection {
  private readonly log = new Logger('Realtime');
  @WebSocketServer() server!: Server;

  constructor(
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(socket: Socket) {
    const token = (socket.handshake.auth?.token as string) || (socket.handshake.query?.token as string);
    const p = token ? this.tokens.verify(token) : null;
    if (!p) {
      socket.disconnect(true);
      return;
    }
    // Same checks as the HTTP AuthMiddleware: a revoked tracker device, an exited or deleted employee,
    // or a suspended workspace must not keep receiving the company's events and chat messages.
    if (p.typ === 'device' && deviceTokenHooks.isDeviceActive && !(await deviceTokenHooks.isDeviceActive(p.did, p.tid))) {
      socket.disconnect(true);
      return;
    }
    const user = await this.prisma.raw.user.findUnique({ where: { id: p.sub }, include: { employee: { select: { id: true, status: true, deletedAt: true } } } });
    if (!user || user.tenantId !== p.tid || user.status === 'DISABLED' || user.employee?.status === 'EXITED' || user.employee?.deletedAt || (await isWorkspaceSuspended(user.tenantId))) {
      socket.disconnect(true);
      return;
    }
    const su: SocketUser = { userId: user.id, tenantId: user.tenantId, employeeId: user.employee?.id ?? null };
    if (p.typ === 'device') su.deviceId = p.did;
    socket.data.user = su;
    socket.join([`t:${su.tenantId}`, `u:${su.userId}`]);
    if (su.deviceId) socket.join(`d:${su.deviceId}`);
  }

  toUser(userId: string, event: string, payload: unknown) {
    this.server?.to(`u:${userId}`).emit(event, payload);
  }

  toUsers(userIds: string[], event: string, payload: unknown) {
    if (userIds.length) this.server?.to(userIds.map((u) => `u:${u}`)).emit(event, payload);
  }

  toTenant(tenantId: string, event: string, payload: unknown) {
    this.server?.to(`t:${tenantId}`).emit(event, payload);
  }

  toRoom(room: string, event: string, payload: unknown) {
    this.server?.to(room).emit(event, payload);
  }

  /**
   * Close every socket in a room (a revoked device: `d:<deviceId>`). Waits briefly so an event
   * emitted just before (e.g. "device revoked") still reaches the client first.
   */
  disconnectRoom(room: string, delayMs = 1500) {
    const close = () => this.server?.in(room).disconnectSockets(true);
    if (delayMs > 0) setTimeout(close, delayMs).unref?.();
    else close();
  }
}
