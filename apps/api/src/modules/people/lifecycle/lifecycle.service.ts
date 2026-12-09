import { Injectable } from '@nestjs/common';
import type { CareerEventType, Prisma, ResignationRequest } from '@prisma/client';
import {
  CAREER_EVENT_LABELS,
  DEFAULT_LIFECYCLE_SETTINGS,
  PROBATION_STATE_LABELS,
  RESIGNATION_STATUS_LABELS,
  lifecycleSettingsSchema,
  zonedDateKey,
  type CareerMoveInput,
  type CareerTabDto,
  type ComplianceItem,
  type ConfirmProbationInput,
  type DecideResignationInput,
  type ExtendContractInput,
  type ExtendProbationInput,
  type LifecycleSettings,
  type ResignationDto,
  type SubmitResignationInput,
  type TimelineItem,
} from '@lexisora/shared';
import { hasPerm } from '../../../core/auth/decorators';
import { AuditService } from '../../../core/audit/audit.service';
import { requireContext, type RequestContext } from '../../../core/context/request-context';
import { badRequest, conflict, forbidden, notFound } from '../../../core/http/errors';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { currentRegion } from '../../../core/region/region-cache';
import { SettingsService } from '../../../core/settings/settings.service';
import { EmployeesService } from '../employees/employees.service';
import { isHr, PeopleAccess } from '../people.access';
import { dbDateKey, fmt, model, toDbDate } from '../people.util';
import { isMondayKey } from '../rtw/rtw.rules';
import { daysBetween, defaultProbationEnd, expiryReminderDue, expirySeverity, movesFromChange, probationReminderDue, probationState, validateProposedLastDay } from './lifecycle.rules';

export const LIFECYCLE_SETTINGS_KEY = 'people.lifecycle';
const ACTIVE_STATUSES = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD'] as const;

/**
 * Employee lifecycle between hire and exit (both regions):
 *  - probation: an end date for new joiners (company policy, default 6 months), reminders to the
 *    manager and HR, confirm or extend;
 *  - career history: promotions and transfers recorded by HR, plus designation / department /
 *    manager changes made through an ordinary profile edit;
 *  - resignation submitted by the employee, accepted (opens the exit checklist) or declined by HR;
 *  - contract and document expiry reminders;
 *  - the profile "Career" tab timeline and the People part of the Compliance centre.
 */
@Injectable()
export class LifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settingsSvc: SettingsService,
    private readonly notify: NotificationsService,
    private readonly audit: AuditService,
    private readonly access: PeopleAccess,
    private readonly employees: EmployeesService,
  ) {}

  private today() {
    return zonedDateKey(new Date());
  }

  private assertHr() {
    if (!isHr(requireContext())) throw forbidden('Only HR can do this');
  }

  // ── Settings ─────────────────────────────────────────────────────────────

  async settings(): Promise<LifecycleSettings> {
    const raw = await this.settingsSvc.get<Partial<LifecycleSettings>>(LIFECYCLE_SETTINGS_KEY, {});
    return { ...DEFAULT_LIFECYCLE_SETTINGS, ...raw };
  }

  async saveSettings(input: LifecycleSettings): Promise<LifecycleSettings> {
    this.assertHr();
    const value = lifecycleSettingsSchema.parse(input);
    const before = await this.settings();
    await this.settingsSvc.set(LIFECYCLE_SETTINGS_KEY, value);
    await this.audit.record({ action: 'people.lifecycle.settings', entity: 'Setting', entityId: LIFECYCLE_SETTINGS_KEY, meta: { from: before, to: value } });
    return value;
  }

  // ── Events from EmployeesService ─────────────────────────────────────────

  /** New joiner: probation end date from company policy (existing employees are never back-filled). */
  async onEmployeeCreated(employeeId: string): Promise<void> {
    const e = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { joiningDate: true, employmentType: true, probationEndDate: true, confirmationDate: true } });
    if (!e || e.probationEndDate || e.confirmationDate) return;
    const { probationMonths } = await this.settings();
    const end = defaultProbationEnd(dbDateKey(e.joiningDate), e.employmentType, probationMonths);
    if (end) await this.prisma.employee.update({ where: { id: employeeId }, data: { probationEndDate: toDbDate(end) } });
  }

  /** A profile edit that changed designation, department or manager is kept as career history. */
  async onEmployeeUpdated(p: { employeeId: string; changed: Record<string, [unknown, unknown]>; career?: { type: 'PROMOTION' | 'TRANSFER'; effectiveDate: string; note?: string | null } }): Promise<void> {
    const moves = movesFromChange(p.changed ?? {});
    if (!moves.length) return;
    const ctx = requireContext();
    const names = await this.labelsFor(moves.flatMap((m) => [m.from, m.to]).filter((x): x is string => !!x));
    const effectiveDate = p.career?.effectiveDate ?? this.today();
    // A recorded promotion / transfer becomes one event; its type wins over the derived ones.
    const rows = p.career
      ? [{ type: p.career.type as CareerEventType, fromLabel: moves.map((m) => names.get(m.from ?? '') ?? '—').join(' · '), toLabel: moves.map((m) => names.get(m.to ?? '') ?? '—').join(' · '), note: p.career.note ?? null }]
      : moves.map((m) => ({ type: m.type as CareerEventType, fromLabel: m.from ? (names.get(m.from) ?? null) : null, toLabel: m.to ? (names.get(m.to) ?? null) : null, note: null }));
    await this.prisma.careerEvent.createMany({ data: rows.map((r) => ({ ...r, employeeId: p.employeeId, effectiveDate: toDbDate(effectiveDate), byName: ctx.userName ?? 'HR' })) as Prisma.CareerEventCreateManyInput[] });
  }

  /** Display names for designation / department / employee ids, in one round trip each. */
  private async labelsFor(ids: string[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids)];
    const out = new Map<string, string>();
    if (!uniq.length) return out;
    const [desigs, depts, emps] = await Promise.all([
      this.prisma.designation.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } }),
      this.prisma.department.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } }),
      this.prisma.employee.findMany({ where: { id: { in: uniq } }, select: { id: true, fullName: true } }),
    ]);
    for (const d of desigs) out.set(d.id, d.name);
    for (const d of depts) out.set(d.id, d.name);
    for (const e of emps) out.set(e.id, e.fullName);
    return out;
  }

  // ── Probation & contracts (HR) ───────────────────────────────────────────

  private async mustLoad(id: string) {
    const e = await this.prisma.employee.findUnique({ where: { id } });
    if (!e || e.deletedAt) throw notFound('Employee');
    return e;
  }

  async confirmProbation(id: string, i: ConfirmProbationInput) {
    this.assertHr();
    const e = await this.mustLoad(id);
    if (e.confirmationDate) throw conflict(`${e.fullName} was already confirmed on ${fmt(e.confirmationDate)}`, 'ALREADY_CONFIRMED');
    if (e.status === 'EXITED') throw conflict(`${e.fullName} has left`, 'INVALID_STATUS');
    if (e.joiningDate && i.effectiveDate < dbDateKey(e.joiningDate)!) throw badRequest('Confirmation cannot be before the joining date');
    await this.prisma.employee.update({ where: { id }, data: { confirmationDate: toDbDate(i.effectiveDate) } });
    await this.record(id, 'PROBATION_CONFIRMED', i.effectiveDate, e.probationEndDate ? `Probation to ${fmt(e.probationEndDate)}` : null, 'Confirmed', i.note);
    await this.audit.record({ action: 'employee.probation_confirmed', entity: 'Employee', entityId: id, meta: { effectiveDate: i.effectiveDate } });
    await this.tellEmployee(id, 'people.probationConfirmed', `Your probation is confirmed from ${fmt(i.effectiveDate)}`, i.note ?? 'Congratulations.');
    return this.career(id);
  }

  async extendProbation(id: string, i: ExtendProbationInput) {
    this.assertHr();
    const e = await this.mustLoad(id);
    if (e.confirmationDate) throw conflict(`${e.fullName} is already confirmed`, 'ALREADY_CONFIRMED');
    const current = dbDateKey(e.probationEndDate);
    if (current && i.newEndDate <= current) throw badRequest(`The new end date must be after ${fmt(current)}`);
    if (i.newEndDate <= this.today()) throw badRequest('The new end date must be in the future');
    await this.prisma.employee.update({ where: { id }, data: { probationEndDate: toDbDate(i.newEndDate) } });
    await this.record(id, 'PROBATION_EXTENDED', this.today(), current ? fmt(current) : null, fmt(i.newEndDate), i.reason);
    await this.audit.record({ action: 'employee.probation_extended', entity: 'Employee', entityId: id, meta: { from: current, to: i.newEndDate, reason: i.reason } });
    await this.tellEmployee(id, 'people.probationExtended', `Your probation has been extended to ${fmt(i.newEndDate)}`, i.reason);
    return this.career(id);
  }

  async extendContract(id: string, i: ExtendContractInput) {
    this.assertHr();
    const e = await this.mustLoad(id);
    const current = dbDateKey(e.contractEndDate);
    if (current && i.newEndDate <= current) throw badRequest(`The new end date must be after ${fmt(current)}`);
    await this.prisma.employee.update({ where: { id }, data: { contractEndDate: toDbDate(i.newEndDate) } });
    await this.record(id, 'CONTRACT_EXTENDED', this.today(), current ? fmt(current) : 'Open-ended', fmt(i.newEndDate), i.note);
    await this.audit.record({ action: 'employee.contract_extended', entity: 'Employee', entityId: id, meta: { from: current, to: i.newEndDate } });
    return this.career(id);
  }

  /** Promotion or transfer: the profile changes through EmployeesService (ID card, audit, events) and one career event is kept. */
  async move(id: string, i: CareerMoveInput) {
    this.assertHr();
    const e = await this.mustLoad(id);
    if (e.status === 'EXITED') throw conflict(`${e.fullName} has left`, 'INVALID_STATUS');
    const patch: Record<string, string | null> = {};
    if (i.designationId && i.designationId !== e.designationId) patch.designationId = i.designationId;
    if (i.departmentId && i.departmentId !== e.departmentId) patch.departmentId = i.departmentId;
    if (i.managerId && i.managerId !== e.managerId) patch.managerId = i.managerId;
    if (!Object.keys(patch).length) throw badRequest('Nothing changes: pick a different designation, department or manager');
    if (patch.designationId && !(await this.prisma.designation.findUnique({ where: { id: patch.designationId } }))) throw badRequest('Pick a designation', 'DESIGNATION_INVALID');
    if (patch.departmentId && !(await this.prisma.department.findUnique({ where: { id: patch.departmentId } }))) throw badRequest('Pick a department', 'DEPARTMENT_INVALID');
    await this.employees.update(id, patch, { career: { type: i.type, effectiveDate: i.effectiveDate, note: i.note ?? null } });
    if (i.type === 'PROMOTION') await this.tellEmployee(id, 'people.promoted', 'Congratulations on your promotion', i.note ?? `Effective ${fmt(i.effectiveDate)}.`);
    return { ok: true };
  }

  private async record(employeeId: string, type: CareerEventType, effectiveDate: string, fromLabel: string | null, toLabel: string | null, note?: string | null) {
    await this.prisma.careerEvent.create({ data: { employeeId, type, effectiveDate: toDbDate(effectiveDate), fromLabel, toLabel, note: note ?? null, byName: requireContext().userName ?? 'HR' } as Prisma.CareerEventUncheckedCreateInput });
  }

  private async tellEmployee(employeeId: string, type: string, title: string, body: string | null) {
    const userIds = await this.notify.usersForEmployees([employeeId]);
    await this.notify.notify({ userIds, type, title, body: body ?? undefined, link: '/me?tab=career', from: 'HR' });
  }

  // ── Resignation ──────────────────────────────────────────────────────────

  private async resignationDto(r: ResignationRequest, ctx: RequestContext, emp?: { fullName: string; empCode: string; department: { name: string } | null } | null): Promise<ResignationDto> {
    const e = emp ?? (await this.prisma.employee.findUnique({ where: { id: r.employeeId }, select: { fullName: true, empCode: true, department: { select: { name: true } } } }));
    return {
      id: r.id,
      employeeId: r.employeeId,
      employeeName: e?.fullName ?? '—',
      empCode: e?.empCode ?? '',
      department: e?.department?.name ?? null,
      submittedOn: dbDateKey(r.submittedOn)!,
      proposedLastDay: dbDateKey(r.proposedLastDay),
      reason: r.reason,
      status: r.status,
      statusLabel: RESIGNATION_STATUS_LABELS[r.status],
      decidedByName: r.decidedByName,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      canDecide: r.status === 'SUBMITTED' && isHr(ctx) && ctx.employeeId !== r.employeeId,
      canWithdraw: r.status === 'SUBMITTED' && ctx.employeeId === r.employeeId,
    };
  }

  async submitResignation(i: SubmitResignationInput): Promise<ResignationDto> {
    const ctx = requireContext();
    if (!ctx.employeeId) throw forbidden('Only employees can resign');
    const e = await this.mustLoad(ctx.employeeId);
    if (e.status !== 'ACTIVE') throw conflict(e.status === 'NOTICE_PERIOD' ? 'You are already serving notice' : 'Only active employees can resign', 'INVALID_STATUS');
    if (await this.prisma.resignationRequest.findFirst({ where: { employeeId: e.id, status: 'SUBMITTED' } })) throw conflict('You already have a resignation waiting for HR', 'ALREADY_SUBMITTED');
    const today = this.today();
    const err = validateProposedLastDay(today, i.proposedLastDay);
    if (err) throw badRequest(err, 'LWD_INVALID');
    const r = await this.prisma.resignationRequest.create({ data: { employeeId: e.id, submittedOn: toDbDate(today), proposedLastDay: i.proposedLastDay ? toDbDate(i.proposedLastDay) : null, reason: i.reason } as Prisma.ResignationRequestUncheckedCreateInput });
    await this.audit.record({ action: 'employee.resignation_submitted', entity: 'ResignationRequest', entityId: r.id, meta: { employeeId: e.id, proposedLastDay: i.proposedLastDay ?? null } });
    const hr = await this.notify.usersWithPermission('employees.manage');
    const mgr = await this.notify.usersForEmployees([e.managerId]);
    await this.notify.notify({
      userIds: [...new Set([...hr, ...mgr])].filter((u) => u !== ctx.userId),
      type: 'people.resignationSubmitted',
      title: `${e.fullName} has resigned`,
      body: i.proposedLastDay ? `Proposed last working day ${fmt(i.proposedLastDay)}.` : 'Last working day to follow the notice period.',
      link: '/resignations',
      from: e.fullName,
      email: true,
    });
    return this.resignationDto(r, ctx);
  }

  async withdrawResignation(id: string): Promise<ResignationDto> {
    const ctx = requireContext();
    const r = await this.prisma.resignationRequest.findUnique({ where: { id } });
    if (!r || r.employeeId !== ctx.employeeId) throw notFound('Resignation');
    if (r.status !== 'SUBMITTED') throw conflict('Only a resignation still waiting for HR can be withdrawn; ask HR to withdraw the exit', 'INVALID_STATUS');
    const done = await this.prisma.resignationRequest.update({ where: { id }, data: { status: 'WITHDRAWN', decidedAt: new Date(), decidedByName: ctx.userName ?? null } });
    await this.audit.record({ action: 'employee.resignation_withdrawn', entity: 'ResignationRequest', entityId: id });
    await this.notify.notify({ userIds: await this.notify.usersWithPermission('employees.manage'), type: 'people.resignationWithdrawn', title: `${ctx.userName ?? 'An employee'} withdrew their resignation`, link: '/resignations', from: ctx.userName ?? 'Employee' });
    return this.resignationDto(done, ctx);
  }

  async decideResignation(id: string, i: DecideResignationInput): Promise<ResignationDto> {
    this.assertHr();
    const ctx = requireContext();
    const r = await this.prisma.resignationRequest.findUnique({ where: { id } });
    if (!r) throw notFound('Resignation');
    if (r.employeeId === ctx.employeeId) throw forbidden('Another HR person must decide on your own resignation');
    if (r.status !== 'SUBMITTED') throw conflict(`This resignation is already ${RESIGNATION_STATUS_LABELS[r.status].toLowerCase()}`, 'INVALID_STATUS');
    if (i.decision === 'ACCEPT') {
      // Opens the exit case (checklist, notice period, manager alert) exactly as "Start exit" does.
      await this.employees.startExit(r.employeeId, { exitType: 'RESIGNATION', resignationDate: dbDateKey(r.submittedOn)!, lastWorkingDay: i.lastWorkingDay ?? dbDateKey(r.proposedLastDay) ?? undefined, reason: r.reason } as never);
    } else if (!i.note?.trim()) {
      throw badRequest('Add a note for the employee when declining', 'NOTE_REQUIRED');
    }
    const done = await this.prisma.resignationRequest.update({ where: { id }, data: { status: i.decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED', decidedAt: new Date(), decidedByName: ctx.userName ?? 'HR', decisionNote: i.note ?? null } });
    await this.audit.record({ action: `employee.resignation_${i.decision === 'ACCEPT' ? 'accepted' : 'declined'}`, entity: 'ResignationRequest', entityId: id, meta: { employeeId: r.employeeId } });
    await this.tellEmployee(r.employeeId, 'people.resignationDecided', i.decision === 'ACCEPT' ? 'HR accepted your resignation' : 'HR has responded to your resignation', i.note ?? (i.decision === 'ACCEPT' ? 'Your exit checklist has started. See your profile for the last working day.' : null));
    return this.resignationDto(done, ctx);
  }

  async resignations(status?: string): Promise<ResignationDto[]> {
    const ctx = requireContext();
    const scope = await this.access.listScope();
    const where: Prisma.ResignationRequestWhereInput = {};
    if (status && status !== 'ALL') where.status = status as ResignationRequest['status'];
    if (scope) where.employeeId = { in: scope };
    const rows = await this.prisma.resignationRequest.findMany({ where, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 200 });
    const emps = await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } }, select: { id: true, fullName: true, empCode: true, department: { select: { name: true } } } });
    const byId = new Map(emps.map((e) => [e.id, e]));
    return Promise.all(rows.map((r) => this.resignationDto(r, ctx, byId.get(r.employeeId) ?? null)));
  }

  async pendingResignations(): Promise<number> {
    return this.prisma.resignationRequest.count({ where: { status: 'SUBMITTED' } });
  }

  // ── Profile "Career" tab ─────────────────────────────────────────────────

  async career(idOrMe: string): Promise<CareerTabDto> {
    const id = this.access.resolveId(idOrMe);
    const rel = await this.access.assertCanView(id);
    if (!rel.self && !rel.hr && !rel.manager) throw forbidden('Career history is visible to the employee, their manager and HR');
    const ctx = requireContext();
    const e = await this.mustLoad(id);
    const today = this.today();
    const ps = probationState({ probationEndDate: dbDateKey(e.probationEndDate), confirmationDate: dbDateKey(e.confirmationDate), status: e.status }, today);
    const open = await this.prisma.resignationRequest.findFirst({ where: { employeeId: id }, orderBy: { createdAt: 'desc' } });
    const resignation = open && (open.status === 'SUBMITTED' || rel.self || rel.hr) ? await this.resignationDto(open, ctx) : null;
    return {
      probation: { state: ps.state, stateLabel: PROBATION_STATE_LABELS[ps.state], endDate: dbDateKey(e.probationEndDate), confirmedOn: dbDateKey(e.confirmationDate), daysLeft: ps.daysLeft },
      contractEndDate: dbDateKey(e.contractEndDate),
      resignation,
      canManage: rel.hr && !rel.self,
      canResign: rel.self && e.status === 'ACTIVE' && open?.status !== 'SUBMITTED',
      timeline: await this.timeline(e, { self: rel.self, hr: rel.hr, pay: rel.self || hasPerm(ctx, 'employees.compensation') }),
    };
  }

  private async timeline(e: { id: string; joiningDate: Date | null; confirmationDate: Date | null; contractEndDate: Date | null }, can: { self: boolean; hr: boolean; pay: boolean }): Promise<TimelineItem[]> {
    const items: TimelineItem[] = [];
    if (e.joiningDate) items.push({ date: dbDateKey(e.joiningDate)!, kind: 'JOINED', title: 'Joined', detail: null });
    const events = await this.prisma.careerEvent.findMany({ where: { employeeId: e.id }, orderBy: { effectiveDate: 'desc' } });
    for (const c of events) {
      const kind = c.type.startsWith('PROBATION') ? 'PROBATION' : c.type === 'CONTRACT_EXTENDED' ? 'CONTRACT' : 'CAREER';
      const change = c.fromLabel || c.toLabel ? `${c.fromLabel ?? '—'} → ${c.toLabel ?? '—'}` : null;
      items.push({ date: dbDateKey(c.effectiveDate)!, kind, title: CAREER_EVENT_LABELS[c.type], detail: [change, c.note].filter(Boolean).join(' · ') || null });
    }
    const salary = model(this.prisma, 'employeeSalary');
    if (can.pay && salary) {
      const revs: { effectiveFrom: Date; reason: string; note: string | null }[] = await salary.findMany({ where: { employeeId: e.id }, orderBy: { effectiveFrom: 'desc' }, select: { effectiveFrom: true, reason: true, note: true } });
      for (const s of revs) items.push({ date: dbDateKey(s.effectiveFrom)!, kind: 'SALARY', title: s.reason === 'JOINING' ? 'Salary set' : 'Salary revised', detail: [s.reason.charAt(0) + s.reason.slice(1).toLowerCase(), s.note].filter(Boolean).join(' · ') });
    }
    const parts = await this.prisma.appraisalParticipant.findMany({ where: { employeeId: e.id, cycle: { status: 'CLOSED' } }, include: { cycle: { select: { name: true, closedAt: true } } } });
    for (const p of parts) if (p.cycle.closedAt) items.push({ date: dbDateKey(p.cycle.closedAt)!, kind: 'APPRAISAL', title: `Appraisal · ${p.cycle.name}`, detail: [p.band ? `Band ${p.band}` : null, p.finalScore != null ? `score ${p.finalScore}` : null].filter(Boolean).join(' · ') || null });
    if ((can.self || can.hr) && currentRegion() === 'GB') {
      const checks = await this.prisma.rightToWorkCheck.findMany({ where: { employeeId: e.id }, orderBy: { checkedOn: 'desc' }, select: { checkedOn: true, result: true, permissionExpiresOn: true } });
      for (const c of checks) items.push({ date: dbDateKey(c.checkedOn)!, kind: 'RTW', title: 'Right to work check', detail: [c.result.replace(/_/g, ' ').toLowerCase(), c.permissionExpiresOn ? `permission to ${fmt(c.permissionExpiresOn)}` : null].filter(Boolean).join(' · ') });
    }
    if (can.self || can.hr) {
      const res = await this.prisma.resignationRequest.findMany({ where: { employeeId: e.id } });
      for (const r of res) items.push({ date: dbDateKey(r.submittedOn)!, kind: 'RESIGNATION', title: `Resignation ${RESIGNATION_STATUS_LABELS[r.status].toLowerCase()}`, detail: r.decisionNote });
    }
    const exits = await this.prisma.exitCase.findMany({ where: { employeeId: e.id, status: { not: 'WITHDRAWN' } } });
    for (const x of exits) items.push({ date: dbDateKey(x.lastWorkingDay)!, kind: 'EXIT', title: x.status === 'COMPLETED' ? 'Left the company' : 'Last working day', detail: null });
    return items.sort((a, b) => b.date.localeCompare(a.date));
  }

  // ── Reminders (daily, per tenant) ────────────────────────────────────────

  /** Probation reviews (14 / 7 / 0 days), contract and document expiry, and a Monday digest of what is overdue. */
  async remind(today = this.today()): Promise<number> {
    const s = await this.settings();
    const hr = await this.notify.usersWithPermission('employees.manage');
    let sent = 0;

    const onProbation = await this.prisma.employee.findMany({ where: { status: { in: [...ACTIVE_STATUSES] }, deletedAt: null, confirmationDate: null, probationEndDate: { not: null } }, select: { id: true, fullName: true, managerId: true, probationEndDate: true } });
    for (const e of onProbation) {
      const left = daysBetween(today, dbDateKey(e.probationEndDate)!);
      if (!probationReminderDue(left)) continue;
      const mgr = await this.notify.usersForEmployees([e.managerId]);
      await this.notify.notify({ userIds: [...new Set([...hr, ...mgr])], type: 'people.probationDue', title: left === 0 ? `${e.fullName}'s probation ends today` : `${e.fullName}'s probation ends in ${left} days`, body: `Review by ${fmt(e.probationEndDate)}, then confirm or extend it on the profile.`, link: `/employees/${e.id}?tab=career`, from: 'HR' });
      sent++;
    }

    const contracts = await this.prisma.employee.findMany({ where: { status: { in: [...ACTIVE_STATUSES] }, deletedAt: null, contractEndDate: { not: null } }, select: { id: true, fullName: true, managerId: true, contractEndDate: true } });
    for (const e of contracts) {
      const left = daysBetween(today, dbDateKey(e.contractEndDate)!);
      if (!expiryReminderDue(left, s.expiryWarningDays)) continue;
      const mgr = await this.notify.usersForEmployees([e.managerId]);
      await this.notify.notify({ userIds: [...new Set([...hr, ...mgr])], type: 'people.contractEnding', title: left < 0 ? `${e.fullName}'s contract ended on ${fmt(e.contractEndDate)}` : `${e.fullName}'s contract ends ${left === 0 ? 'today' : `in ${left} days`}`, body: 'Extend the contract or start the exit on the profile.', link: `/employees/${e.id}?tab=career`, from: 'HR', email: left <= 7 });
      sent++;
    }

    const docs = await this.prisma.employeeDocument.findMany({ where: { deletedAt: null, isCurrent: true, expiresOn: { not: null } }, select: { id: true, title: true, employeeId: true, expiresOn: true } });
    const docEmps = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(docs.map((d) => d.employeeId))] }, status: { in: [...ACTIVE_STATUSES] }, deletedAt: null }, select: { id: true, fullName: true } });
    const empName = new Map(docEmps.map((e) => [e.id, e.fullName]));
    for (const d of docs) {
      const name = empName.get(d.employeeId);
      if (!name) continue;
      const left = daysBetween(today, dbDateKey(d.expiresOn)!);
      if (!expiryReminderDue(left, s.expiryWarningDays)) continue;
      const own = await this.notify.usersForEmployees([d.employeeId]);
      const when = left < 0 ? `expired on ${fmt(d.expiresOn)}` : left === 0 ? 'expires today' : `expires in ${left} days`;
      await this.notify.notify({ userIds: own, type: 'people.documentExpiring', title: `Your ${d.title} ${when}`, body: 'Upload the renewed document to your vault.', link: '/vault', from: 'HR' });
      await this.notify.notify({ userIds: hr, type: 'people.documentExpiring', title: `${name}'s ${d.title} ${when}`, link: `/employees/${d.employeeId}?tab=documents`, from: 'HR' });
      sent++;
    }

    if (isMondayKey(today)) {
      const overdueProbation = onProbation.filter((e) => daysBetween(today, dbDateKey(e.probationEndDate)!) < 0).length;
      const endedContracts = contracts.filter((e) => daysBetween(today, dbDateKey(e.contractEndDate)!) < 0).length;
      const expiredDocs = docs.filter((d) => empName.has(d.employeeId) && daysBetween(today, dbDateKey(d.expiresOn)!) < 0).length;
      const parts = [overdueProbation && `${overdueProbation} probation review${overdueProbation === 1 ? '' : 's'} overdue`, endedContracts && `${endedContracts} contract${endedContracts === 1 ? '' : 's'} ended but still active`, expiredDocs && `${expiredDocs} expired document${expiredDocs === 1 ? '' : 's'}`].filter(Boolean);
      if (parts.length) {
        await this.notify.notify({ userIds: hr, type: 'people.complianceDigest', title: `Weekly compliance: ${parts.join(', ')}`, link: '/compliance', from: 'HR', email: true });
        sent++;
      }
    }
    return sent;
  }

  // ── Compliance centre (People) ───────────────────────────────────────────

  async complianceItems(ctx: RequestContext): Promise<ComplianceItem[]> {
    if (!hasPerm(ctx, 'compliance.view')) return [];
    const today = this.today();
    const s = await this.settings();
    const items: ComplianceItem[] = [];
    const active = { status: { in: [...ACTIVE_STATUSES] }, deletedAt: null };

    const probation = await this.prisma.employee.findMany({ where: { ...active, confirmationDate: null, probationEndDate: { not: null } }, select: { probationEndDate: true, confirmationDate: true, status: true } });
    const states = probation.map((e) => ({ end: dbDateKey(e.probationEndDate)!, ...probationState({ probationEndDate: dbDateKey(e.probationEndDate), confirmationDate: null, status: e.status }, today) }));
    pushBucket(items, 'probation', 'Probation', states.filter((x) => x.state === 'OVERDUE').map((x) => x.end), 'overdue', (n) => `${n} probation review${n === 1 ? '' : 's'} overdue`, 'Confirm or extend on each profile', '/employees');
    pushBucket(items, 'probation', 'Probation', states.filter((x) => x.state === 'DUE').map((x) => x.end), 'due', (n) => `${n} probation review${n === 1 ? '' : 's'} due in the next ${14} days`, null, '/employees');

    const contracts = await this.prisma.employee.findMany({ where: { ...active, contractEndDate: { not: null } }, select: { contractEndDate: true } });
    const cEnds = contracts.map((c) => dbDateKey(c.contractEndDate)!);
    pushBucket(items, 'contracts', 'Contracts', cEnds.filter((d) => expirySeverity(d, today, s.expiryWarningDays) === 'overdue'), 'overdue', (n) => `${n} contract${n === 1 ? '' : 's'} ended, employee still active`, 'Extend the contract or start the exit', '/employees');
    pushBucket(items, 'contracts', 'Contracts', cEnds.filter((d) => expirySeverity(d, today, s.expiryWarningDays) === 'due'), 'due', (n) => `${n} contract${n === 1 ? '' : 's'} ending within ${s.expiryWarningDays} days`, null, '/employees');

    const activeIds = (await this.prisma.employee.findMany({ where: active, select: { id: true } })).map((e) => e.id);
    const docs = await this.prisma.employeeDocument.findMany({ where: { deletedAt: null, isCurrent: true, expiresOn: { not: null }, employeeId: { in: activeIds } }, select: { expiresOn: true } });
    const dEnds = docs.map((d) => dbDateKey(d.expiresOn)!);
    pushBucket(items, 'documents', 'Documents', dEnds.filter((d) => expirySeverity(d, today, s.expiryWarningDays) === 'overdue'), 'overdue', (n) => `${n} employee document${n === 1 ? '' : 's'} expired`, 'Passports, visas, licences, certificates', '/onboarding?tab=verification');
    pushBucket(items, 'documents', 'Documents', dEnds.filter((d) => expirySeverity(d, today, s.expiryWarningDays) === 'due'), 'due', (n) => `${n} employee document${n === 1 ? '' : 's'} expiring within ${s.expiryWarningDays} days`, null, '/onboarding?tab=verification');

    const pendingDocs = await this.prisma.employeeDocument.count({ where: { verificationStatus: 'PENDING', deletedAt: null, isCurrent: true } });
    if (pendingDocs) items.push({ key: 'documents.verify', area: 'Documents', title: `${pendingDocs} document${pendingDocs === 1 ? '' : 's'} waiting for verification`, severity: 'due', count: pendingDocs, detail: null, dueDate: null, link: '/onboarding?tab=verification' });

    const resignations = await this.pendingResignations();
    if (resignations) items.push({ key: 'resignations', area: 'Exits', title: `${resignations} resignation${resignations === 1 ? '' : 's'} waiting for HR`, severity: 'due', count: resignations, detail: null, dueDate: null, link: '/resignations' });

    const overdueExits = await this.prisma.employee.count({ where: { status: 'NOTICE_PERIOD', deletedAt: null, exitDate: { lt: toDbDate(today) } } });
    if (overdueExits) items.push({ key: 'exits.overdue', area: 'Exits', title: `${overdueExits} exit${overdueExits === 1 ? '' : 's'} past the last working day`, severity: 'overdue', count: overdueExits, detail: 'Complete the exit checklist', dueDate: null, link: '/employees?tab=notice' });

    if (currentRegion() === 'GB') items.push(...(await this.rtwItems(today)));
    return items;
  }

  /** UK right to work: staff with no check, an expired permission, or a follow-up check due within 60 days. */
  private async rtwItems(today: string): Promise<ComplianceItem[]> {
    const staff = await this.prisma.employee.findMany({ where: { status: { in: [...ACTIVE_STATUSES] }, deletedAt: null }, select: { id: true } });
    const checks = await this.prisma.rightToWorkCheck.findMany({ where: { supersededAt: null, employeeId: { in: staff.map((s) => s.id) } }, select: { employeeId: true, result: true, permissionExpiresOn: true, followUpOn: true } });
    const byEmp = new Map(checks.map((c) => [c.employeeId, c]));
    const missing = staff.filter((s) => !byEmp.has(s.id)).length;
    const lapsed: string[] = [];
    const due: string[] = [];
    for (const c of checks) {
      if (c.result === 'NO_RIGHT') {
        lapsed.push(today);
        continue;
      }
      const until = dbDateKey(c.followUpOn ?? c.permissionExpiresOn);
      const sev = expirySeverity(until, today, 60);
      if (sev === 'overdue') lapsed.push(until!);
      else if (sev === 'due') due.push(until!);
    }
    const out: ComplianceItem[] = [];
    if (missing) out.push({ key: 'rtw.missing', area: 'Right to work', title: `${missing} employee${missing === 1 ? ' has' : 's have'} no right to work check`, severity: 'overdue', count: missing, detail: 'Required before they start work', dueDate: null, link: '/right-to-work' });
    pushBucket(out, 'rtw', 'Right to work', lapsed, 'overdue', (n) => `${n} right to work check${n === 1 ? '' : 's'} lapsed or no right to work`, 'Recheck now', '/right-to-work');
    pushBucket(out, 'rtw', 'Right to work', due, 'due', (n) => `${n} follow-up check${n === 1 ? '' : 's'} due within 60 days`, null, '/right-to-work');
    return out;
  }
}

function pushBucket(items: ComplianceItem[], key: string, area: string, dates: string[], severity: 'overdue' | 'due', title: (n: number) => string, detail: string | null, link: string) {
  if (!dates.length) return;
  const sorted = [...dates].sort();
  items.push({ key: `${key}.${severity}`, area, title: title(dates.length), severity, count: dates.length, detail, dueDate: sorted[0]!, link });
}

