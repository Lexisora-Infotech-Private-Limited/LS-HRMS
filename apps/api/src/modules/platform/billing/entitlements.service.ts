import { Injectable, type OnModuleInit } from '@nestjs/common';
import { entitlementHooks } from '../../../core/auth/entitlement-hooks';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AppError } from '../../../core/http/errors';
import { SEAT_STATUSES } from '../platform.util';
import { filterByPlan, hasFreeSeat, isSuspended, seatLimitMessage } from './entitlements.logic';
import { loadEntitlements } from './entitlements.guard';

/**
 * Plugs the plan rules into core and People (see core/auth/entitlement-hooks):
 *  - sign-in and every request only carry the permissions the plan includes;
 *  - creating or restoring an employee login needs a free seat, whichever screen does it
 *    (Add employee, import, hire a candidate, restore a deleted record);
 *  - a suspended workspace can't refresh its session.
 */
@Injectable()
export class EntitlementsService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    entitlementHooks.planPermissions = async (tenantId, permissions) => filterByPlan((await loadEntitlements(this.prisma.raw, tenantId)).sub, permissions);
    entitlementHooks.isSuspended = async (tenantId) => {
      const e = await loadEntitlements(this.prisma.raw, tenantId);
      return isSuspended(e.tenantStatus, e.sub?.status);
    };
    entitlementHooks.assertSeatFree = async (tenantId) => {
      const { sub } = await loadEntitlements(this.prisma.raw, tenantId);
      if (!sub) return;
      const used = await this.prisma.raw.user.count({ where: { tenantId, status: { in: [...SEAT_STATUSES] } } });
      if (!hasFreeSeat(sub, used)) throw new AppError(402, 'SEAT_LIMIT', seatLimitMessage(sub));
    };
  }
}
