import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { buildInsights, lastMonths, linearForecast, turnoverPct, zonedDateKey, type AnalyticsDto, type MonthPoint } from '@lexisora/shared';
import { PrismaService } from '../prisma/prisma.service';
import { requireContext } from '../context/request-context';
import { hasPerm, RequirePerm } from '../auth/decorators';

const dayOf = (k: string) => new Date(`${k}T00:00:00.000Z`);
const monthOf = (d: Date) => d.toISOString().slice(0, 7);
function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
const EXPECTED = ['PRESENT', 'HALF_DAY', 'ABSENT', 'LEAVE', 'HALF_DAY_LEAVE', 'MISSED_PUNCH'];
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * HR analytics (read-only, aggregate). Reads spine models across domains, which ARCHITECTURE §5
 * allows for reads; writes nothing. Payroll cost only for people who run payroll.
 */
@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(monthsBack = 6): Promise<AnalyticsDto> {
    const ctx = requireContext();
    const canPay = hasPerm(ctx, 'payroll.manage');
    const thisMonth = zonedDateKey(new Date()).slice(0, 7);
    // Complete months only (the current month is still running).
    const months = lastMonths(lastMonths(thisMonth, 2)[0]!, Math.min(Math.max(monthsBack, 3), 12));
    const from = `${months[0]}-01`;
    const to = monthEnd(months[months.length - 1]!);
    const lastMonth = months[months.length - 1]!;
    const yearAgo = lastMonths(lastMonth, 12)[0]!;

    const emps = await this.prisma.employee.findMany({
      where: { deletedAt: null, status: { not: 'ONBOARDING' } },
      select: { id: true, joiningDate: true, exitDate: true, departmentId: true, status: true },
    });
    const activeAt = (day: string) => emps.filter((e) => e.joiningDate && e.joiningDate <= dayOf(day) && (!e.exitDate || e.exitDate > dayOf(day)));
    const headcount: MonthPoint[] = months.map((m) => ({ month: m, value: activeAt(monthEnd(m)).length }));
    const joiners: MonthPoint[] = months.map((m) => ({ month: m, value: emps.filter((e) => e.joiningDate && monthOf(e.joiningDate) === m).length }));
    const leavers: MonthPoint[] = months.map((m) => ({ month: m, value: emps.filter((e) => e.exitDate && monthOf(e.exitDate) === m).length }));
    const leftLast12 = emps.filter((e) => e.exitDate && monthOf(e.exitDate) >= yearAgo && monthOf(e.exitDate) <= lastMonth);
    const startHc = activeAt(monthEnd(lastMonths(yearAgo, 2)[0]!)).length;
    const endHc = headcount[headcount.length - 1]!.value;

    const days = await this.prisma.attendanceDay.findMany({ where: { date: { gte: dayOf(from), lte: dayOf(to) } }, select: { employeeId: true, date: true, status: true, isLate: true } });
    const absenceRatePct: MonthPoint[] = months.map((m) => {
      const inM = days.filter((d) => monthOf(d.date) === m && EXPECTED.includes(d.status));
      return { month: m, value: inM.length ? round1((inM.filter((d) => d.status === 'ABSENT').length / inM.length) * 100) : 0 };
    });
    const lateArrivals: MonthPoint[] = months.map((m) => ({ month: m, value: days.filter((d) => monthOf(d.date) === m && d.isLate).length }));

    const leave = await this.prisma.leaveRequestDay.findMany({ where: { active: true, dayKind: 'WORKING', date: { gte: dayOf(from), lte: dayOf(to) }, request: { status: 'APPROVED' } }, select: { date: true, units: true } });
    const leaveDays: MonthPoint[] = months.map((m) => ({ month: m, value: round1(leave.filter((l) => monthOf(l.date) === m).reduce((s, l) => s + l.units, 0)) }));

    const ot = await this.prisma.overtimeEntry.findMany({ where: { status: 'APPROVED', date: { gte: dayOf(from), lte: dayOf(to) } }, select: { date: true, approvedMinutes: true, overtimeMinutes: true } });
    const overtimeHours: MonthPoint[] = months.map((m) => ({ month: m, value: round1(ot.filter((o) => monthOf(o.date) === m).reduce((s, o) => s + (o.approvedMinutes ?? o.overtimeMinutes), 0) / 60) }));

    let payrollCost: MonthPoint[] | null = null;
    if (canPay) {
      const runs = await this.prisma.payrollRun.findMany({ where: { period: { in: months }, status: { in: ['FINALIZED', 'PAID'] } }, select: { period: true, grossPaise: true, employerContribPaise: true } });
      payrollCost = months.map((m) => ({ month: m, value: runs.filter((r) => r.period === m).reduce((s, r) => s + r.grossPaise + r.employerContribPaise, 0) }));
    }

    // Departments: now, and last complete month.
    const depts = await this.prisma.department.findMany({ select: { id: true, name: true } });
    const deptOf = new Map(emps.map((e) => [e.id, e.departmentId]));
    const nowActive = activeAt(zonedDateKey(new Date()));
    const lastDays = days.filter((d) => monthOf(d.date) === lastMonth);
    const today = Date.now();
    const departments = [...depts.map((d) => ({ id: d.id as string | null, name: d.name })), { id: null, name: 'No department' }]
      .map((d) => {
        const people = nowActive.filter((e) => e.departmentId === d.id);
        const mine = lastDays.filter((x) => deptOf.get(x.employeeId) === d.id);
        const expected = mine.filter((x) => EXPECTED.includes(x.status));
        return {
          id: d.id,
          name: d.name,
          headcount: people.length,
          absenceRatePct: expected.length ? round1((expected.filter((x) => x.status === 'ABSENT').length / expected.length) * 100) : 0,
          lateArrivals: mine.filter((x) => x.isLate).length,
          avgTenureMonths: people.length ? Math.round(people.reduce((s, e) => s + (today - e.joiningDate!.getTime()) / (30.44 * 86_400_000), 0) / people.length) : 0,
          leaversLast12: leftLast12.filter((e) => e.departmentId === d.id).length,
        };
      })
      .filter((d) => d.headcount > 0 || d.leaversLast12 > 0)
      .sort((a, b) => b.headcount - a.headcount);

    const base = { absenceRatePct, lateArrivals, overtimeHours, departments, turnoverPct: turnoverPct(leftLast12.length, (startHc + endHc) / 2), headcount, payrollCost };
    return {
      months,
      joiners,
      leavers,
      leaveDays,
      ...base,
      forecast: { headcount: linearForecast(headcount, 3), payrollCost: payrollCost ? linearForecast(payrollCost, 3) : null },
      insights: buildInsights(base),
      generatedAt: new Date().toISOString(),
    };
  }
}

@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly svc: AnalyticsService) {}

  @Get('overview')
  @RequirePerm('analytics.view')
  overview(@Query('months') months?: string) {
    return this.svc.overview(Number(months) || 6);
  }
}
