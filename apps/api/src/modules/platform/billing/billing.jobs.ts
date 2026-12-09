import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Prisma, Subscription } from '@prisma/client';
import { istDateKey } from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { runAsTenant } from '../../../core/context/request-context';
import { platformTenantId } from '../platform.util';
import { BillingService } from './billing.service';
import { daysUntil, mrrPaise, reminderDue, seatsBilled, type SubForMetrics } from './billing.logic';

const DAY = 86_400_000;

/**
 * Billing schedules across all tenants: renewals (issue invoice / apply scheduled downgrade),
 * dunning (past due → read-only → suspended), renewal reminders and the daily MRR snapshot.
 */
@Injectable()
export class BillingJobs {
  private readonly log = new Logger('BillingJobs');

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  private async eachSubscription(name: string, where: Prisma.SubscriptionWhereInput, fn: (s: Subscription) => Promise<unknown>) {
    const subs = await this.prisma.raw.subscription.findMany({ where });
    for (const s of subs) {
      try {
        await runAsTenant(s.tenantId, () => fn(s));
      } catch (e) {
        this.log.error(`${name} failed for tenant ${s.tenantId}: ${(e as Error).message}`);
      }
    }
    return subs.length;
  }

  /** 01:00 IST: periods that ended → renewal invoice (gateway collection) or scheduled downgrade. */
  @Cron('0 1 * * *', { timeZone: 'Asia/Kolkata', name: 'platform.billing.renewals' })
  async renewals() {
    const n = await this.eachSubscription('billing.renewals', { planCode: 'GROWTH', status: 'ACTIVE', currentPeriodEnd: { lt: new Date() } }, (s) => this.billing.renewOrDowngrade(s));
    if (n) this.log.log(`Processed ${n} renewals`);
  }

  /**
   * 09:05 IST: Enterprise contracts are priced and renewed offline by Lexisora, so they never
   * expire on their own. Each day one has run past its end date, the Lexisora team is told.
   */
  @Cron('5 9 * * *', { timeZone: 'Asia/Kolkata', name: 'platform.billing.enterpriseTerms' })
  async enterpriseTerms() {
    const ended = await this.prisma.raw.subscription.findMany({ where: { planCode: 'ENTERPRISE', status: 'ACTIVE', currentPeriodEnd: { lt: new Date() } }, select: { tenantId: true, currentPeriodEnd: true } });
    if (!ended.length) return 0;
    const operator = await platformTenantId(this.prisma.raw).catch(() => null);
    if (!operator) return 0;
    const tenants = await this.prisma.raw.tenant.findMany({ where: { id: { in: ended.map((s) => s.tenantId) } }, select: { id: true, name: true } });
    const name = new Map(tenants.map((t) => [t.id, t.name]));
    const rows = ended.map((s) => ({ company: name.get(s.tenantId) ?? s.tenantId, endedOn: s.currentPeriodEnd }));
    await runAsTenant(operator, () => this.billing.notifyEnterpriseTermsEnded(rows));
    return rows.length;
  }

  /** Hourly: grace ended → read-only; 30 days unpaid → suspended. */
  @Cron('20 * * * *', { timeZone: 'Asia/Kolkata', name: 'platform.billing.dunning' })
  async dunning() {
    await this.eachSubscription('billing.dunning', { status: { in: ['PAST_DUE', 'READ_ONLY'] } }, (s) => this.billing.dunning(s));
  }

  /** 09:00 IST: renewal reminders at T-30 (yearly), T-7 and T-1. */
  @Cron('0 9 * * *', { timeZone: 'Asia/Kolkata', name: 'platform.billing.reminders' })
  async reminders() {
    const now = new Date();
    await this.eachSubscription('billing.reminders', { planCode: 'GROWTH', status: 'ACTIVE', cancelAtPeriodEnd: false, currentPeriodEnd: { gt: now, lt: new Date(now.getTime() + 31 * DAY) } }, async (s) => {
      if (s.currentPeriodEnd && reminderDue(s.cycle, daysUntil(s.currentPeriodEnd, now))) await this.billing.renewalReminder(s);
    });
  }

  /** 00:30 IST: platform MRR snapshot (Tenants screen "MRR +x%" compares with 30 days ago). */
  @Cron('30 0 * * *', { timeZone: 'Asia/Kolkata', name: 'platform.billing.mrrSnapshot' })
  async mrrSnapshot() {
    const operator = await platformTenantId(this.prisma.raw).catch(() => null);
    const subs = await this.prisma.raw.subscription.findMany({ where: operator ? { tenantId: { not: operator } } : {} });
    const metrics = subs as unknown as SubForMetrics[];
    const date = new Date(`${istDateKey()}T00:00:00Z`);
    const data = {
      mrrPaise: mrrPaise(metrics),
      seatsBilled: seatsBilled(metrics),
      paidTenants: subs.filter((s) => (s.planCode === 'GROWTH' || s.planCode === 'ENTERPRISE') && ['ACTIVE', 'PAST_DUE', 'READ_ONLY'].includes(s.status)).length,
      freeTenants: subs.filter((s) => s.planCode === 'FREE').length,
    };
    await this.prisma.raw.mrrSnapshot.upsert({ where: { date }, create: { date, ...data }, update: data });
  }
}
