import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../core/prisma/prisma.service';
import { requireContext } from '../../core/context/request-context';
import { hasPerm } from '../../core/auth/decorators';
import { AppError, notFound } from '../../core/http/errors';
import { boardAccess, isQaReviewer } from './work.rules';

export type Viewer = {
  employeeId: string | null;
  userId: string | null;
  name: string;
  viewAll: boolean;
  canManageProjects: boolean;
  /** Department ids I lead (Department.leadEmployeeId). */
  leadsDepartments: string[];
  /** My own department (the Internal project's board I work on). */
  departmentId: string | null;
};

export type BoardRights = {
  canView: boolean;
  canManage: boolean;
  canAllocate: boolean;
  /** May pass (QA → Done) or fail (QA → Dev completed) cards in QA on this project (work.rules isQaReviewer). */
  qaReviewer: boolean;
};

/** The department whose board holds a project's testers (matched by name, like the "ready for QA" notice). */
const QA_DEPARTMENT_NAME = 'QA';

/**
 * Relationship scoping for the work domain:
 *  - projects: viewAll (tasks.viewAllBoards) → every project; otherwise led / member / board-allocated /
 *    department-lead-of-a-board projects.
 *  - team boards: visible to viewAll, the department lead, and members allocated by that lead.
 */
@Injectable()
export class WorkAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async viewer(): Promise<Viewer> {
    const ctx = requireContext();
    const employeeId = ctx.employeeId ?? null;
    const [leads, me] = employeeId
      ? await Promise.all([
          this.prisma.department.findMany({ where: { leadEmployeeId: employeeId }, select: { id: true } }),
          this.prisma.employee.findFirst({ where: { id: employeeId }, select: { departmentId: true } }),
        ])
      : [[], null];
    return {
      departmentId: me?.departmentId ?? null,
      employeeId,
      userId: ctx.userId ?? null,
      name: ctx.userName ?? 'System',
      viewAll: hasPerm(ctx, 'tasks.viewAllBoards'),
      canManageProjects: hasPerm(ctx, 'projects.manage'),
      leadsDepartments: leads.map((d) => d.id),
    };
  }

  /** Prisma where-clause for projects this viewer may see. */
  async projectScope(v: Viewer): Promise<Prisma.ProjectWhereInput> {
    if (v.viewAll) return {};
    if (!v.employeeId) return { id: '__none__' };
    const or: Prisma.ProjectWhereInput[] = [
      { leadEmployeeId: v.employeeId },
      { members: { some: { employeeId: v.employeeId } } },
      { boardMembers: { some: { employeeId: v.employeeId } } },
    ];
    if (v.leadsDepartments.length) or.push({ boardDepartmentIds: { hasSome: v.leadsDepartments } });
    return { OR: or };
  }

  async canSeeProject(v: Viewer, projectId: string): Promise<boolean> {
    if (v.viewAll) return true;
    const scope = await this.projectScope(v);
    return (await this.prisma.project.count({ where: { AND: [{ id: projectId }, scope] } })) > 0;
  }

  /** Load a project the viewer can see, else 404 (never reveal existence). */
  async requireProject(v: Viewer, projectId: string) {
    const p = await this.prisma.project.findFirst({ where: { id: projectId } });
    if (!p || (!p.isSystem && !(await this.canSeeProject(v, projectId)))) throw notFound('Project');
    return p;
  }

  canManageProject(v: Viewer, p: { leadEmployeeId: string | null }): boolean {
    if (!v.canManageProjects) return false;
    return v.viewAll || (!!v.employeeId && p.leadEmployeeId === v.employeeId);
  }

  /**
   * A project's QA team: the QA department's lead, the people allocated to the project's QA board and
   * the project's members with the QA role (they are auto-allocated to that board; older rows may not be).
   * Empty when the project has no QA board (then the board leads review QA). They get the "ready for
   * QA" notice and may open every board of the project to test what lands in QA.
   */
  async qaTeam(projectId: string): Promise<Set<string>> {
    const team = new Set<string>();
    const qa = await this.prisma.department.findFirst({ where: { name: { equals: QA_DEPARTMENT_NAME, mode: 'insensitive' } }, select: { id: true, leadEmployeeId: true } });
    if (!qa) return team;
    const p = await this.prisma.project.findFirst({ where: { id: projectId }, select: { boardDepartmentIds: true } });
    if (!p?.boardDepartmentIds.includes(qa.id)) return team;
    if (qa.leadEmployeeId) team.add(qa.leadEmployeeId);
    const [rows, qaMembers] = await Promise.all([
      this.prisma.boardMember.findMany({ where: { projectId, departmentId: qa.id }, select: { employeeId: true } }),
      this.prisma.projectMember.findMany({ where: { projectId, role: 'QA' }, select: { employeeId: true } }),
    ]);
    for (const r of [...rows, ...qaMembers]) team.add(r.employeeId);
    return team;
  }

  /** QA team members see the project's boards (to test); QA review rights per work.rules isQaReviewer. */
  private async withQa(v: Viewer, projectId: string, base: Omit<BoardRights, 'qaReviewer'>): Promise<BoardRights> {
    const team = await this.qaTeam(projectId);
    const inTeam = !!v.employeeId && team.has(v.employeeId);
    return { ...base, canView: base.canView || inTeam, qaReviewer: isQaReviewer({ viewAll: v.viewAll, canManage: base.canManage, me: v.employeeId, qaTeam: team }) };
  }

  /** Rights on one department board of a project. */
  async boardRights(v: Viewer, project: { id: string; leadEmployeeId: string | null; isSystem?: boolean }, departmentId: string): Promise<BoardRights> {
    if (project.isSystem) return this.internalRights(v, departmentId);
    const isAllocated = v.employeeId
      ? (await this.prisma.boardMember.count({ where: { projectId: project.id, departmentId, employeeId: v.employeeId } })) > 0
      : false;
    const base = boardAccess({
      viewAll: v.viewAll,
      isDeptLead: v.leadsDepartments.includes(departmentId),
      isAllocated,
      isProjectLead: !!v.employeeId && project.leadEmployeeId === v.employeeId,
    });
    return this.withQa(v, project.id, base);
  }

  /**
   * The Internal project (tasks outside any client project) has one board per department: everyone
   * adds tasks on their own department's board; that department's lead and viewAll manage it.
   */
  internalRights(v: Viewer, departmentId: string | null): BoardRights {
    const lead = !!departmentId && v.leadsDepartments.includes(departmentId);
    const canManage = v.viewAll || lead;
    const own = !departmentId || departmentId === v.departmentId;
    return { canView: canManage || own, canManage, canAllocate: false, qaReviewer: canManage };
  }

  /** Internal-project boards this viewer sees: their own department + departments they lead (all for viewAll). */
  async internalBoardIds(v: Viewer): Promise<string[]> {
    if (v.viewAll) return (await this.prisma.department.findMany({ orderBy: { name: 'asc' }, select: { id: true } })).map((d) => d.id);
    return [...new Set([...(v.departmentId ? [v.departmentId] : []), ...v.leadsDepartments])];
  }

  /** Map of `${projectId}|${departmentId}` → rights for many boards at once (search, my tasks). */
  async visibleBoards(v: Viewer): Promise<{ all: boolean; keys: Set<string> }> {
    if (v.viewAll) return { all: true, keys: new Set() };
    const keys = new Set<string>();
    if (v.employeeId) {
      const rows = await this.prisma.boardMember.findMany({ where: { employeeId: v.employeeId }, select: { projectId: true, departmentId: true } });
      for (const r of rows) keys.add(`${r.projectId}|${r.departmentId}`);
      const led = await this.prisma.project.findMany({ where: { leadEmployeeId: v.employeeId }, select: { id: true, boardDepartmentIds: true } });
      for (const p of led) for (const d of p.boardDepartmentIds) keys.add(`${p.id}|${d}`);
    }
    if (v.leadsDepartments.length) {
      const ps = await this.prisma.project.findMany({ where: { boardDepartmentIds: { hasSome: v.leadsDepartments } }, select: { id: true, boardDepartmentIds: true } });
      for (const p of ps) for (const d of p.boardDepartmentIds) if (v.leadsDepartments.includes(d)) keys.add(`${p.id}|${d}`);
    }
    return { all: false, keys };
  }

  /** employeeId → full name for a set of ids. */
  async names(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const rows = await this.prisma.employee.findMany({ where: { id: { in: list } }, select: { id: true, fullName: true } });
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }

  /** Load a task with its project, enforcing board visibility (403 BOARD_PRIVATE / 404). */
  async requireTask(v: Viewer, taskId: string) {
    const t = await this.prisma.task.findFirst({ where: { id: taskId }, include: { project: true } });
    if (!t) throw notFound('Task');
    if (!t.project.isSystem && !(await this.canSeeProject(v, t.projectId)) && !(v.employeeId && t.assigneeEmployeeId === v.employeeId)) throw notFound('Task');
    let rights: BoardRights;
    if (t.project.isSystem) rights = this.internalRights(v, t.departmentId);
    else if (!t.departmentId) {
      const lead = !!v.employeeId && t.project.leadEmployeeId === v.employeeId;
      rights = await this.withQa(v, t.projectId, { canView: true, canManage: v.viewAll || lead, canAllocate: false });
    } else rights = await this.boardRights(v, t.project, t.departmentId);
    // The assignee always keeps access to their own card (e.g. after a board revoke).
    if (!rights.canView && v.employeeId && t.assigneeEmployeeId === v.employeeId) rights = { ...rights, canView: true };
    if (!rights.canView) {
      const d = await this.prisma.department.findFirst({ where: { id: t.departmentId! }, select: { name: true } });
      throw this.boardLockedError(d?.name ?? 'team', t.departmentId!);
    }
    return { task: t, project: t.project, rights };
  }

  boardLockedError(departmentName: string, departmentId: string) {
    return new AppError(403, 'BOARD_PRIVATE', `This board is private to the ${departmentName} team`, { department: departmentName, departmentId });
  }
}
