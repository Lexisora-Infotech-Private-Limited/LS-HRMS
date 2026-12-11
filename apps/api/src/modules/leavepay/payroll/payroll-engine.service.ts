import { Injectable } from '@nestjs/common';
import { taxMonthOfPeriod, taxYearStartOfPeriod, UK_STATUTORY_PAY_BY_LEAVE, ukPayrollProfileSchema, type EsiSettings, type PfSettings, type UkStatutory } from '@lexisora/shared';
import { Prisma, type PayrollItemStatus } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { SettingsService } from '../../../core/settings/settings.service';
import { currentTenantId } from '../../../core/context/request-context';
import { DEFAULT_LEAVE_SETTINGS, LEAVE_SETTINGS_KEY } from '../leave/leave.common';
import { addDays, dd, dk, fyPriorPeriods, monthBounds, todayKey, type DateKey } from '../common/dates';
import { WorkCalendarService } from '../common/calendar.service';
import { leaveSummaryLabel } from '../leave/leave-calc';
import { countsAsLateMark } from '../../time/lib/day-calc';
import { NOT_EMPTY_DRAFT } from '../../time/lib/timesheet-calc';
import { calculateItem, type CalcAdjustment, type CalcResult } from './payroll-calc';
import { classifyDays, GATE_OK, latePenaltyLabel, latePenaltySplit, NO_LATE_PENALTY, timesheetGate, type AttendanceOnDay, type DayClassResult, type LatePenalty, type LeaveOnDay } from './payroll-days';
import { SalaryService, resolveProfile } from './salary.service';
import { currentRegion } from '../../../core/region/region-cache';
import { calculateItemUk, type UkCalcResult } from './uk/uk-calc';
import { ukRatesFor } from './uk/uk-rates';
import type { StatutoryDay } from './uk/uk-statutory';

/** Setting key: tenant overrides of the UK rates table, `{ "2026": { ...partial UkRates } }`. */
export const UK_RATES_SETTING = 'payroll.uk.rates';

export type EngineOptions = { period: string; lockDate: DateKey; includeIdle: boolean; employeeIds?: string[]; today?: DateKey };

export type EngineRow = {
  employeeId: string;
  name: string;
  code: string;
  department: string | null;
  departmentId: string | null;
  employmentType: string;
  managerId: string | null;
  status: PayrollItemStatus;
  timesheetGate: string;
  payType: 'SALARY' | 'STIPEND';
  taxRegime: 'OLD' | 'NEW';
  ptStateCode: string;
  grossFixedPaise: number;
  days: DayClassResult;
  late: LatePenalty;
  leaveLabel: string;
  idleRaw: number;
  idleAllowance: number;
  shiftNetMinutes: number;
  result: CalcResult | null;
  /** UK tenants: statutory breakdown stored on the item. */
  ukStatutory?: UkStatutory | null;
  errors: string[];
  holdReason: string | null;
  adjustmentIds: string[];
};

const ADJ_SIGN: Record<string, 1 | -1> = { OVERTIME: 1, LOP_REVERSAL: 1, IDLE_REVERSAL: 1, BONUS: 1, REIMBURSEMENT: 1, MANUAL_EARNING: 1, LOP_RECOVERY: -1, IDLE_RECOVERY: -1, RECOVERY: -1, MANUAL_DEDUCTION: -1 };
export const ADJ_LABEL: Record<string, string> = { OVERTIME: 'Overtime', LOP_REVERSAL: 'LOP reversal', IDLE_REVERSAL: 'Idle deduction reversal', BONUS: 'Bonus', REIMBURSEMENT: 'Reimbursement', MANUAL_EARNING: 'Other earning', LOP_RECOVERY: 'LOP recovery', IDLE_RECOVERY: 'Idle recovery', RECOVERY: 'Recovery', MANUAL_DEDUCTION: 'Other deduction' };
export const adjSigned = (type: string, amountPaise: number) => (ADJ_SIGN[type] ?? 1) * Math.abs(amountPaise);

/**
 * Gathers every payroll input for a period (salary, calendar, approved leave, attendance, idle,
 * timesheet gate, FY-to-date tax figures, pending adjustments) and runs the pure calculator.
 */
@Injectable()
export class PayrollEngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calendar: WorkCalendarService,
    private readonly salary: SalaryService,
    private readonly settings: SettingsService,
  ) {}

  /** Leave type late-mark penalties come out of before LOP (leave settings latePenaltyLeaveCode, CL by default). */
  async latePenaltyType(): Promise<{ id: string } | null> {
    const code = (await this.settings.get(LEAVE_SETTINGS_KEY, DEFAULT_LEAVE_SETTINGS)).latePenaltyLeaveCode || 'CL';
    return this.prisma.leaveType.findFirst({ where: { code, active: true }, select: { id: true } });
  }

  /**
   * Free late marks a month, from each employee's shift on `date` — resolved like PolicyService.shiftFor
   * (assignment covering the date → Employee.shiftId → tenant default).
   */
  private async lateMarksAllowed(emps: { id: string; shiftId: string | null }[], date: DateKey): Promise<Map<string, number>> {
    const [assigns, shifts] = await Promise.all([
      this.prisma.shiftAssignment.findMany({ where: { employeeId: { in: emps.map((e) => e.id) }, effectiveFrom: { lte: dd(date) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: dd(date) } }] }, orderBy: { effectiveFrom: 'desc' }, select: { employeeId: true, shiftId: true } }),
      this.prisma.shift.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, isDefault: true, archivedAt: true, lateMarksAllowed: true } }),
    ]);
    const byId = new Map(shifts.map((s) => [s.id, s.lateMarksAllowed]));
    const live = shifts.filter((s) => !s.archivedAt);
    const fallback = (live.find((s) => s.isDefault) ?? live[0])?.lateMarksAllowed ?? 0;
    const assigned = new Map<string, string>();
    for (const a of assigns) if (!assigned.has(a.employeeId)) assigned.set(a.employeeId, a.shiftId);
    return new Map(emps.map((e) => [e.id, byId.get(assigned.get(e.id) ?? e.shiftId ?? '') ?? fallback]));
  }

  async compute(opts: EngineOptions): Promise<EngineRow[]> {
    const b = monthBounds(opts.period);
    const lock = opts.lockDate;
    const today = opts.today ?? todayKey();
    const emps = await this.prisma.employee.findMany({
      where: {
        ...(opts.employeeIds ? { id: { in: opts.employeeIds } } : {}),
        // Serving notice: only while the last working day is in or after this period (an exit HR hasn't completed
        // must not produce ₹0 payslips; the pre-check flags it). ONBOARDING joiners are flagged there too, not paid.
        OR: [
          { status: 'ACTIVE' },
          { status: 'NOTICE_PERIOD', OR: [{ exitDate: null }, { exitDate: { gte: dd(b.start) } }] },
          { status: 'EXITED', exitDate: { gte: dd(b.start) } },
        ],
        AND: [{ OR: [{ joiningDate: null }, { joiningDate: { lte: dd(lock) } }] }],
      },
      include: { department: true, branch: true, leavepayPayrollProfile: true },
      orderBy: { fullName: 'asc' },
    });
    if (!emps.length) return [];
    const ids = emps.map((e) => e.id);

    const [salaries, calendars, leaveRows, attRows, trackerRows, policies, sheets, adjustments] = await Promise.all([
      this.salary.effectiveOn(ids, b.end),
      this.calendar.forEmployees(ids, b.start, b.end),
      this.prisma.leaveRequestDay.findMany({ where: { employeeId: { in: ids }, active: true, date: { gte: dd(b.start), lte: dd(b.end) }, dayKind: 'WORKING' }, include: { request: { select: { fromDate: true, leaveType: { select: { code: true } } } } } }),
      this.prisma.attendanceDay.findMany({ where: { employeeId: { in: ids }, date: { gte: dd(b.start), lte: dd(lock) } }, select: { employeeId: true, date: true, status: true, presentFraction: true, idleDeductibleMinutes: true, isLate: true, lateExcused: true, lateHalfDay: true } }),
      this.prisma.trackerDaySummary.findMany({ where: { employeeId: { in: ids }, workDate: { gte: dd(b.start), lte: dd(lock) } }, select: { employeeId: true, idleDeductedSec: true } }),
      this.prisma.attendancePolicy.findMany(),
      // Empty drafts (an old week only opened, never filled) don't count as "not submitted".
      this.prisma.timesheet.findMany({ where: { weekEnd: { gte: dd(b.start) }, weekStart: { lte: dd(lock) }, ...NOT_EMPTY_DRAFT }, select: { employeeId: true, status: true } }),
      this.prisma.payrollAdjustment.findMany({ where: { employeeId: { in: ids }, status: 'PENDING', forPeriod: { lte: opts.period }, OR: [{ targetPeriod: null }, { targetPeriod: { lte: opts.period } }] } }),
    ]);

    // FY-to-date tax figures from finalized regular runs.
    const prior = fyPriorPeriods(opts.period);
    const priorRuns = prior.length ? await this.prisma.payrollRun.findMany({ where: { period: { in: prior }, status: { in: ['FINALIZED', 'PAID'] }, runType: 'REGULAR' }, select: { id: true, period: true } }) : [];
    const priorItems = priorRuns.length
      ? await this.prisma.payrollItem.findMany({ where: { runId: { in: priorRuns.map((r) => r.id) }, employeeId: { in: ids }, status: { in: ['FINALIZED', 'PAID'] } }, select: { employeeId: true, runId: true, taxableMonthlyPaise: true, tdsPaise: true, pfEePaise: true, ptPaise: true, ukStatutory: true } })
      : [];
    // UK tenants: PAYE / NI / pension / statutory pay instead of PF / ESI / PT / TDS.
    const uk = currentRegion() === 'GB';
    const taxYear = taxYearStartOfPeriod(opts.period);
    const ukRates = uk ? ukRatesFor(taxYear, await this.settings.get<unknown>(UK_RATES_SETTING, {})) : null;
    const runPeriod = new Map(priorRuns.map((r) => [r.id, r.period]));

    // Late-mark penalties come out of CL first, then LOP (spec-time B5).
    const cl = await this.latePenaltyType();
    const clRows = cl ? await this.prisma.leaveBalance.findMany({ where: { employeeId: { in: ids }, leaveTypeId: cl.id, year: Number(b.end.slice(0, 4)) }, select: { employeeId: true, available: true } }) : [];
    const clAvailable = new Map(clRows.map((x) => [x.employeeId, x.available]));
    const lateAllowed = await this.lateMarksAllowed(emps, lock);

    const out: EngineRow[] = [];
    for (const e of emps) {
      const prof = resolveProfile(e.leavepayPayrollProfile, e);
      const cal = calendars.get(e.id)!;
      const leave = new Map<DateKey, LeaveOnDay[]>();
      for (const l of leaveRows.filter((x) => x.employeeId === e.id)) {
        const k = dk(l.date);
        leave.set(k, [...(leave.get(k) ?? []), { units: l.units, isPaid: l.isPaid, code: l.request.leaveType.code }]);
      }
      const attendance = new Map<DateKey, AttendanceOnDay>();
      // Today's (and later) attendance is still in progress — never LOP it; those days count as projected present.
      for (const a of attRows.filter((x) => x.employeeId === e.id && dk(x.date) < today)) attendance.set(dk(a.date), { status: a.status, presentFraction: a.presentFraction, idleDeductibleMinutes: a.idleDeductibleMinutes });
      const trackerIdle = Math.round(trackerRows.filter((x) => x.employeeId === e.id).reduce((s, x) => s + x.idleDeductedSec, 0) / 60);
      const days = classifyDays({ period: opts.period, lockDate: lock, joinDate: e.joiningDate ? dk(e.joiningDate) : null, exitDate: e.exitDate ? dk(e.exitDate) : null, calendar: cal.calendar, leave, attendance, fallbackIdleMinutes: trackerIdle });

      const policy = policies.find((p) => p.audience === (e.workMode === 'OFFICE' ? 'OFFICE' : 'REMOTE'));
      const deductIdle = opts.includeIdle && (policy?.deductIdleFromPayroll ?? true) && !prof.idleDeductionExempt;
      const allowance = policy?.monthlyIdleAllowanceMinutes ?? 60;
      const lateMarks = attRows.filter((x) => x.employeeId === e.id && countsAsLateMark(x)).length;
      const late = policy
        ? latePenaltySplit({ lateMarks, allowed: lateAllowed.get(e.id) ?? 0, perPenalty: policy.lateMarksPerPenalty, penaltyDays: policy.latePenaltyDays, source: policy.latePenaltySource, leaveAvailable: clAvailable.get(e.id) ?? 0 })
        : NO_LATE_PENALTY;

      // Interns keep intern task sheets instead of weekly timesheets (NOT_REQUIRED).
      const gate = timesheetGate({ required: e.employmentType !== 'INTERN', statuses: sheets.filter((s) => s.employeeId === e.id).map((s) => s.status) });

      const sal = salaries.get(e.id);
      const errors: string[] = [];
      const structure = sal ? this.salary.earningLines(sal) : [];
      const customDeductions = sal ? this.salary.deductionLines(sal) : [];
      if (!sal) errors.push('No salary structure');
      else if (!structure.length) errors.push('Salary structure could not be read');

      const mine = priorItems.filter((i) => i.employeeId === e.id);
      const finalizedPeriods = new Set(mine.map((i) => runPeriod.get(i.runId)));
      const joinKey = e.joiningDate ? dk(e.joiningDate) : null;
      const missingPriorMonths = prior.filter((p) => !finalizedPeriods.has(p) && (!joinKey || joinKey <= monthBounds(p).end)).length;

      const adj: CalcAdjustment[] = adjustments.filter((a) => a.employeeId === e.id).map((a) => ({ id: a.id, type: a.type, label: `${ADJ_LABEL[a.type] ?? a.type}${a.reason ? ` · ${a.reason}` : ''}`.slice(0, 80), amountPaise: adjSigned(a.type, a.amountPaise), taxable: a.taxable, pfApplicable: a.pfApplicable, esiApplicable: a.esiApplicable }));

      let result: CalcResult | null = null;
      let ukStatutory: UkStatutory | null = null;
      const ukProfile = uk ? ukPayrollProfileSchema.safeParse(e.leavepayPayrollProfile?.ukProfile ?? null) : null;
      if (uk && !ukProfile?.success) errors.push('UK payroll details missing: set the tax code and NI category');
      if (uk && !errors.length) {
        const statutoryDays: StatutoryDay[] = leaveRows
          .filter((l) => l.employeeId === e.id && UK_STATUTORY_PAY_BY_LEAVE[l.request.leaveType.code])
          .map((l) => ({ date: dk(l.date), code: UK_STATUTORY_PAY_BY_LEAVE[l.request.leaveType.code]!, units: l.units, absenceStart: dk(l.request.fromDate) }));
        const ytdUk = mine.map((i) => (i.ukStatutory ?? null) as UkStatutory | null).filter((x): x is UkStatutory => !!x);
        const r: UkCalcResult = calculateItemUk({
          period: opts.period,
          periodEnd: b.end,
          taxYear,
          taxMonth: taxMonthOfPeriod(opts.period),
          structure,
          customDeductions,
          grossFixedPaise: sal!.grossMonthlyPaise,
          days: { workingDays: days.workingDays, eligibleDays: days.eligibleDays, paidLeaveDays: days.paidLeaveDays, unpaidLeaveDays: days.unpaidLeaveDays, absentDays: days.absentDays, projectedDays: days.projectedDays, latePenaltyLopDays: late.lopDays },
          profile: ukProfile!.data!,
          dateOfBirth: e.dateOfBirth ? dk(e.dateOfBirth) : null,
          // Only earlier UK runs count (a tenant switched from India keeps its rupee runs out of PAYE).
          ytd: {
            taxablePayPence: ytdUk.reduce((s, x) => s + x.taxablePayPence, 0),
            taxPence: ytdUk.reduce((s, x) => s + x.taxPence, 0),
            niablePayPence: ytdUk.reduce((s, x) => s + x.niablePayPence, 0),
            niEmployeePence: ytdUk.reduce((s, x) => s + x.niEmployeePence, 0),
            niEmployerPence: ytdUk.reduce((s, x) => s + x.niEmployerPence, 0),
          },
          statutoryDays,
          shiftNetMinutes: cal.shiftNetMinutes,
          adjustments: adj,
          rates: ukRates!,
        });
        result = r;
        ukStatutory = r.ukStatutory;
        errors.push(...r.errors);
      } else if (!uk && !errors.length) {
        result = calculateItem({
          period: opts.period,
          payType: sal!.payType,
          structure,
          customDeductions,
          pfConfig: sal ? ((sal as { pfConfig?: unknown }).pfConfig as PfSettings | null) ?? null : null,
          esiConfig: sal ? ((sal as { esiConfig?: unknown }).esiConfig as EsiSettings | null) ?? null : null,
          grossFixedPaise: sal!.grossMonthlyPaise,
          days: { workingDays: days.workingDays, eligibleDays: days.eligibleDays, paidLeaveDays: days.paidLeaveDays, unpaidLeaveDays: days.unpaidLeaveDays, absentDays: days.absentDays, projectedDays: days.projectedDays, latePenaltyLopDays: late.lopDays },
          idle: { apply: deductIdle, rawMinutes: days.idleMinutes, allowanceMinutes: allowance, shiftNetMinutes: cal.shiftNetMinutes },
          profile: { pfEnabled: prof.pfEnabled, pfCeilingOpted: prof.pfCeilingOpted, esiMode: prof.esiMode, ptStateCode: prof.ptStateCode, taxRegime: prof.taxRegime, gender: e.gender, declarations: prof.declarations },
          tax: {
            ytdMonths: mine.length,
            missingPriorMonths,
            ytdTaxablePaise: mine.reduce((s, i) => s + i.taxableMonthlyPaise, 0),
            ytdTdsPaise: mine.reduce((s, i) => s + i.tdsPaise, 0),
            ytdPfEePaise: mine.reduce((s, i) => s + i.pfEePaise, 0),
            ytdPtPaise: mine.reduce((s, i) => s + i.ptPaise, 0),
          },
          adjustments: adj,
        });
        errors.push(...result.errors);
      }
      let status: PayrollItemStatus = 'READY';
      if (errors.length) status = 'ERROR';
      else if (prof.payrollHold) status = 'ON_HOLD';
      else if (!GATE_OK.includes(gate)) status = 'TIMESHEET_PENDING';

      out.push({
        employeeId: e.id,
        name: e.fullName,
        code: e.empCode,
        department: e.department?.name ?? null,
        departmentId: e.departmentId,
        employmentType: e.employmentType,
        managerId: e.managerId,
        status,
        timesheetGate: gate,
        payType: sal?.payType ?? prof.payType,
        taxRegime: prof.taxRegime,
        ptStateCode: prof.ptStateCode,
        grossFixedPaise: sal?.grossMonthlyPaise ?? 0,
        days,
        late,
        leaveLabel: [leaveSummaryLabel(days.leaveSummary), latePenaltyLabel(late)].filter((x) => x && x !== '0').join(' · ') || '0',
        idleRaw: days.idleMinutes,
        idleAllowance: allowance,
        shiftNetMinutes: cal.shiftNetMinutes,
        result,
        ukStatutory: uk ? ukStatutory : undefined,
        errors,
        holdReason: prof.payrollHold ? (prof.holdReason ?? 'On hold') : null,
        adjustmentIds: adj.map((a) => a.id),
      });
    }
    return out;
  }

  /** Replace a run's items with freshly calculated ones (only rows for the given employees when partial). */
  async persist(runId: string, calcVersion: number, rows: EngineRow[]) {
    const tenantId = currentTenantId();
    for (const r of rows) {
      const c = r.result;
      const data = {
        calcVersion,
        status: r.status,
        timesheetGate: r.timesheetGate,
        payType: r.payType,
        taxRegime: r.taxRegime,
        ptStateCode: r.ptStateCode,
        workingDays: r.days.workingDays,
        eligibleDays: r.days.eligibleDays,
        paidLeaveDays: r.days.paidLeaveDays,
        unpaidLeaveDays: r.days.unpaidLeaveDays,
        absentDays: r.days.absentDays,
        lateMarks: r.late.lateMarks,
        latePenaltyLeaveDays: r.late.leaveDays,
        latePenaltyLopDays: r.late.lopDays,
        lopDays: c?.lopDays ?? 0,
        paidDays: c?.paidDays ?? 0,
        projectedDays: r.days.projectedDays,
        holidays: r.days.holidays,
        weeklyOffs: r.days.weeklyOffs,
        leaveSummary: r.days.leaveSummary as unknown as Prisma.InputJsonValue,
        leaveLabel: r.leaveLabel,
        idleMinutesRaw: r.idleRaw,
        idleAllowanceMinutes: r.idleAllowance,
        idleMinutesDeductible: c?.idleMinutesDeductible ?? 0,
        hourlyRatePaise: c?.hourlyRatePaise ?? 0,
        perDayRatePaise: c?.perDayRatePaise ?? 0,
        grossFixedPaise: r.grossFixedPaise,
        grossEarnedPaise: c?.grossEarnedPaise ?? 0,
        lopAmountPaise: c?.lopAmountPaise ?? 0,
        idleDeductionPaise: c?.idleDeductionPaise ?? 0,
        adjustmentsPaise: c?.adjustmentsPaise ?? 0,
        totalEarningsPaise: c?.totalEarningsPaise ?? 0,
        totalDeductionsPaise: c?.totalDeductionsPaise ?? 0,
        employerContribPaise: c?.employerContribPaise ?? 0,
        employerPfPaise: c?.pfErPaise ?? 0,
        pfEePaise: c?.pfEePaise ?? 0,
        esiEePaise: c?.esiEePaise ?? 0,
        ptPaise: c?.ptPaise ?? 0,
        tdsPaise: c?.tdsPaise ?? 0,
        roundingPaise: c?.roundingPaise ?? 0,
        netPaise: c?.netPaise ?? 0,
        taxableMonthlyPaise: c?.taxableMonthlyPaise ?? 0,
        trace: (c?.trace ?? []) as unknown as Prisma.InputJsonValue,
        errors: r.errors as unknown as Prisma.InputJsonValue,
        holdReason: r.holdReason,
        lastCalculatedAt: new Date(),
        // UK tenants only; India items never touch the column.
        ...(r.ukStatutory !== undefined ? { ukStatutory: r.ukStatutory ? (r.ukStatutory as unknown as Prisma.InputJsonValue) : Prisma.DbNull } : {}),
      };
      const item = await this.prisma.payrollItem.upsert({
        where: { runId_employeeId: { runId, employeeId: r.employeeId } },
        create: { runId, employeeId: r.employeeId, ...data } as any,
        update: data,
      });
      await this.prisma.payrollItemLine.deleteMany({ where: { itemId: item.id } });
      if (c?.lines.length) {
        await this.prisma.payrollItemLine.createMany({ data: c.lines.map((l) => ({ tenantId, itemId: item.id, componentCode: l.componentCode, label: l.label, kind: l.kind, fullAmountPaise: l.fullAmountPaise ?? null, amountPaise: l.amountPaise, adjustmentId: l.adjustmentId ?? null, order: l.order })) });
      }
    }
  }

  /** Default payment date: the last working day (Mon–Fri) of the period. */
  static lastWorkingDay(period: string): DateKey {
    let d = monthBounds(period).end;
    while ([0, 6].includes(dd(d).getUTCDay())) d = addDays(d, -1);
    return d;
  }
}
