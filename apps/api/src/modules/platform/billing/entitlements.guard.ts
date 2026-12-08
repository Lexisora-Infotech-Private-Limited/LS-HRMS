import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { getContext } from '../../../core/context/request-context';
import { AppError } from '../../../core/http/errors';
import { SEAT_STATUSES } from '../platform.util';
import { READ_ONLY_MESSAGE, SUSPENDED_MESSAGE, WRITE_METHODS, consumesSeat, readOnlyBlocks, routePath, seatBlocks, seatLimitMessage, suspendedBlocks } from './entitlements.logic';

type CachedSub = { planCode: string; quantity: number; status: string } | null;
export type TenantEntitlements = { sub: CachedSub; tenantStatus: string | null };

/** Subscription lookups are cached briefly: every request passes through this guard. */
const TTL_MS = 10_000;
const cache = new Map<string, { at: number; value: TenantEntitlements }>();

/** Drop the cached subscription (after a payment, status or seat change). */
export function invalidateEntitlements(tenantId?: string): void {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
}

type RawDb = Pick<PrismaService['raw'], 'subscription' | 'tenant'>;

/** The tenant's subscription (plan, seats, status) and workspace status, cached for 10 seconds. */
export async function loadEntitlements(raw: RawDb, tenantId: string): Promise<TenantEntitlements> {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const [sub, tenant] = await Promise.all([
    raw.subscription.findUnique({ where: { tenantId }, select: { planCode: true, quantity: true, status: true } }),
    raw.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }),
  ]);
  const value: TenantEntitlements = { sub, tenantStatus: tenant?.status ?? null };
  cache.set(tenantId, { at: Date.now(), value });
  return value;
}

/**
 * Global guard (registered by PlatformModule as APP_GUARD):
 *  - SUSPENDED workspaces (by Lexisora or 30 days unpaid) get 403 `WORKSPACE_SUSPENDED` on every
 *    request except sign-out;
 *  - READ_ONLY workspaces can't write (423 `TENANT_READ_ONLY`);
 *  - adding a user needs a free seat (402 `SEAT_LIMIT`).
 * Requests without an authenticated context are left to the core AuthGuard.
 */
@Injectable()
export class EntitlementsGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();
    if (!req) return true;
    const ctx = getContext();
    if (!ctx?.tenantId || !ctx.userId) return true;
    const path = routePath(req.originalUrl ?? req.url);
    const { sub, tenantStatus } = await loadEntitlements(this.prisma.raw, ctx.tenantId);
    if (suspendedBlocks(path, tenantStatus, sub?.status)) throw new AppError(403, 'WORKSPACE_SUSPENDED', SUSPENDED_MESSAGE);
    if (!WRITE_METHODS.has(req.method) || !sub) return true;
    if (readOnlyBlocks(req.method, path, sub.status)) throw new AppError(423, 'TENANT_READ_ONLY', READ_ONLY_MESSAGE);
    if (consumesSeat(req.method, path)) {
      const used = await this.prisma.raw.user.count({ where: { tenantId: ctx.tenantId, status: { in: [...SEAT_STATUSES] } } });
      if (seatBlocks(req.method, path, sub, used)) throw new AppError(402, 'SEAT_LIMIT', seatLimitMessage(sub));
    }
    return true;
  }
}
