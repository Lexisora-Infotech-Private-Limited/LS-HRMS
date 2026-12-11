import { Controller, Get, Injectable } from '@nestjs/common';
import type { OrgChartNode } from '@lexisora/shared';
import { RequirePerm, hasPerm } from '../../../core/auth/decorators';
import { requireContext } from '../../../core/context/request-context';
import { OrgService } from '../../../core/org/org.service';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { isHr } from '../people.access';

/**
 * Org chart: every current employee with their manager link. Directory-level fields only (name,
 * designation, department, photo), so everyone may see it; opening a profile stays scoped as usual.
 */
@Injectable()
export class OrgChartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly org: OrgService,
  ) {}

  async chart(): Promise<OrgChartNode[]> {
    const ctx = requireContext();
    const me = ctx.employeeId ?? null;
    const rows = await this.prisma.employee.findMany({
      where: { status: { not: 'EXITED' } },
      select: { id: true, fullName: true, photoFileId: true, managerId: true, designation: { select: { name: true } }, department: { select: { name: true } } },
      orderBy: { fullName: 'asc' },
    });
    const hr = isHr(ctx) || ctx.permissions.has('*');
    const tree = !hr && me && hasPerm(ctx, 'employees.view') ? new Set(await this.org.reportTree(me)) : new Set<string>();
    const ids = new Set(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      name: r.fullName,
      designation: r.designation?.name ?? null,
      department: r.department?.name ?? null,
      photoFileId: r.photoFileId ?? null,
      // A manager who has left (or is missing) makes this person a top of the chart.
      managerId: r.managerId && ids.has(r.managerId) && r.managerId !== r.id ? r.managerId : null,
      isMe: r.id === me,
      canOpen: hr || r.id === me || tree.has(r.id),
    }));
  }
}

@Controller('org-chart')
export class OrgChartController {
  constructor(private readonly orgChart: OrgChartService) {}

  @Get()
  @RequirePerm('dashboard.view')
  chart() {
    return this.orgChart.chart();
  }
}
