import { Injectable } from '@nestjs/common';
import { activeRegion, computeGratuity, type GratuityReason, type GratuityReport, type GratuityReportRow, type GratuitySettings, type GratuityView } from '@lexisora/shared';
import type { EmployeeSalary } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { requireContext } from '../../../core/context/request-context';
import { hasPerm } from '../../../core/auth/decorators';
import { AuditService } from '../../../core/audit/audit.service';
import { badRequest, forbidden, notFound } from '../../../core/http/errors';
import { dk, todayKey } from '../common/dates';
import { SalaryService } from './salary.service';

const EXIT_REASON: Record<string, GratuityReason> = {
  RESIGNATION: 'RESIGNATION',
  RETIREMENT: 'RETIREMENT',
  TERMINATION: 'TERMINATION',
  ABSCONDING: 'TERMINATION',
  END_OF_INTERNSHIP: 'RESIGNATION',
};

/** India gratuity: per-employee figure (profile, exit) and the company's liability (Finance → Gratuity). */
@Injectable()
export class GratuityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly salary: SalaryService,
    private readonly audit: AuditService,
  ) {}

  private assertIndia() {
    if (activeRegion() !== 'IN') throw badRequest('Gratuity applies to companies in India only');
  }

  async settings(): Promise<GratuitySettings> {
    const t = await this.prisma.raw.tenant.findUniqueOrThrow({ where: { id: requireContext().tenantId }, select: { gratuityCovered: true, gratuityCapPaise: true, gratuityCount240: true } });
    return { covered: t.gratuityCovered, capRupees: Math.round(t.gratuityCapPaise / 100), count240Days: t.gratuityCount240 };
  }

  async saveSettings(input: GratuitySettings): Promise<GratuitySettings> {
    this.assertIndia();
    const before = await this.settings();
    await this.prisma.raw.tenant.update({
      where: { id: requireContext().tenantId },
      data: { gratuityCovered: input.covered, gratuityCapPaise: input.capRupees * 100, gratuityCount240: input.count240Days },
    });
    await this.audit.record({ action: 'gratuity.settings.updated', entity: 'Tenant', entityId: requireContext().tenantId, meta: { before, after: input } });
    return this.settings();
  }

  /** Basic + DA a month from a salary revision. */
  private basicDa(row: EmployeeSalary | undefined): number {
    if (!row || row.payType === 'STIPEND') return 0;
    return this.salary.structureOf(row).filter((l) => l.code === 'BASIC' || l.code === 'DA').reduce((s, l) => s + (l.monthlyPaise ?? 0), 0);
  }

  async forEmployee(employeeId: string): Promise<GratuityView> {
    const ctx = requireContext();
    const id = employeeId === 'me' ? ctx.employeeId : employeeId;
    if (!id) throw notFound('Employee');
    if (ctx.employeeId !== id && !hasPerm(ctx, 'employees.compensation') && !hasPerm(ctx, 'payroll.manage')) throw forbidden("You don't have access to this employee's compensation");
    const emp = await this.prisma.employee.findUnique({ where: { id }, select: { id: true, fullName: true, joiningDate: true, exitDate: true, employmentType: true } });
    if (!emp) throw notFound('Employee');
    const settings = await this.settings();
    // Leaving or left: work it out on the last working day (the F&F figure). Otherwise: accrued to today.
    const exit = await this.prisma.exitCase.findFirst({ where: { employeeId: id, status: { not: 'WITHDRAWN' } }, orderBy: { createdAt: 'desc' } });
    const lwd = emp.exitDate ? dk(emp.exitDate) : exit ? dk(exit.lastWorkingDay) : null;
    const asOf = lwd ?? todayKey();
    const atExit = !!lwd;
    const reason: GratuityReason = atExit ? EXIT_REASON[exit?.exitType ?? ''] ?? 'RESIGNATION' : 'ACCRUING';
    const base = { employeeId: id, employeeName: emp.fullName, joiningDate: emp.joiningDate ? dk(emp.joiningDate) : null, asOf, atExit, reason, settings };

    const na = (why: string): GratuityView => ({ ...base, applicable: false, notApplicableReason: why, basicDaMonthlyPaise: 0, result: null });
    if (activeRegion() !== 'IN') return na('Gratuity is an Indian statutory benefit.');
    if (emp.employmentType === 'INTERN') return na('Interns on stipend are not paid gratuity.');
    if (!emp.joiningDate) return na('No joining date on record.');

    const sal = (await this.salary.effectiveOn([id], asOf)).get(id);
    if (sal?.payType === 'STIPEND') return na('Stipend pay does not carry gratuity.');
    const basicDaMonthlyPaise = this.basicDa(sal);
    const result = computeGratuity({ joiningDate: base.joiningDate!, asOf, basicDaMonthlyPaise, reason, settings });
    return { ...base, applicable: true, notApplicableReason: null, basicDaMonthlyPaise, result };
  }

  /** Every current employee's accrued gratuity today: the provision Finance carries. */
  async report(): Promise<GratuityReport> {
    this.assertIndia();
    const settings = await this.settings();
    const asOf = todayKey();
    const emps = await this.prisma.employee.findMany({
      where: { status: { not: 'EXITED' }, employmentType: { not: 'INTERN' } },
      select: { id: true, empCode: true, fullName: true, joiningDate: true, department: { select: { name: true } } },
      orderBy: { fullName: 'asc' },
    });
    const sal = await this.salary.effectiveOn(emps.map((e) => e.id), asOf);
    const rows: GratuityReportRow[] = [];
    const skipped: GratuityReport['skipped'] = [];
    for (const e of emps) {
      if (!e.joiningDate) {
        skipped.push({ employeeId: e.id, name: e.fullName, reason: 'No joining date' });
        continue;
      }
      const s = sal.get(e.id);
      if (s?.payType === 'STIPEND') continue;
      const basicDaMonthlyPaise = this.basicDa(s);
      if (!basicDaMonthlyPaise) {
        skipped.push({ employeeId: e.id, name: e.fullName, reason: 'No salary set up' });
        continue;
      }
      const joiningDate = dk(e.joiningDate);
      const r = computeGratuity({ joiningDate, asOf, basicDaMonthlyPaise, settings });
      rows.push({ employeeId: e.id, empCode: e.empCode, name: e.fullName, department: e.department?.name ?? null, joiningDate, basicDaMonthlyPaise, service: r.service, countedYears: r.countedYears, amountPaise: r.amountPaise, capped: r.capped, eligible: r.eligible, eligibleOn: r.eligibleOn });
    }
    const sum = (xs: GratuityReportRow[]) => xs.reduce((s, r) => s + r.amountPaise, 0);
    const eligible = rows.filter((r) => r.eligible);
    return { asOf, settings, rows, skipped, totals: { employees: rows.length, eligible: eligible.length, liabilityPaise: sum(rows), eligibleLiabilityPaise: sum(eligible) } };
  }
}
