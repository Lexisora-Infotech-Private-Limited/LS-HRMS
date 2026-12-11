import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  EMPLOYEE_CSV_HEADERS,
  EMPLOYEE_BANK_KEYS,
  EMPLOYEE_IDENTITY_KEYS,
  PEOPLE_EMPLOYMENT_TYPES,
  updateSelfSchema,
  type NextEmpCodes,
  type EmployeeBankInput,
  type EmployeeIdentityInput,
  type CreateEmployeeInput,
  type EmployeeCounts,
  type EmployeeListQuery,
  type EmployeeRow,
  type ExitCaseDto,
  type ImportPreview,
  type StartExitInput,
  type UpdateEmployeeInput,
  type UpdateSelfInput,
} from '@lexisora/shared';
import { env } from '../../../config/env';
import { AuditService } from '../../../core/audit/audit.service';
import { requireContext } from '../../../core/context/request-context';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../../core/http/errors';
import { pageArgs, paginated } from '../../../core/http/paginate';
import { MailService } from '../../../core/mail/mail.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { EventsService } from '../../../core/registry/events.service';
import { SequenceService } from '../../../core/registry/sequence.service';
import { isHr, PeopleAccess } from '../people.access';
import {
  canChangeOfficialEmail,
  computeLwd,
  csvEscape,
  defaultNoticeDays,
  empCodeSeries,
  employeeStatusLabel,
  EXIT_CHECKLIST,
  exitBlockers,
  formatEmpCode,
  aadhaarError,
  bankStatutoryErrors,
  joiningDateError,
  lookupIfsc,
  panError,
  maskAadhaar,
  maskAccount,
  maskPan,
  maxCodeNumber,
  orderByManager,
  validateCsvRows,
  type EmpType,
  type NormalisedImportRow,
  phoneKey,
} from '../people.rules';
import { dbDateKey, fmt, splitName, toDbDate, todayKey, token } from '../people.util';
import { OnboardingService } from '../onboarding/onboarding.service';
import { IdCardsService } from '../idcards/idcards.service';
import { KitsService } from '../kits/kits.service';
import { VcardService } from '../vcard/vcard.service';
import { VaultService } from '../documents/vault.service';
import { CryptoService } from '../../../core/crypto/crypto.service';
import { currentRegion } from '../../../core/region/region-cache';
import { EmployeeEraseService, eraseOnDate } from './erase.service';
import { RtwService } from '../rtw/rtw.service';
import { assertSeatFree } from '../../../core/auth/entitlement-hooks';

// eslint-disable-next-line @typescript-eslint/no-require-imports
import { buildEmployeeTemplate, readEmployeesXlsx } from './employee-xlsx';

const { parse: parseCsv } = require('csv-parse/sync') as { parse: (input: Buffer | string, opts: Record<string, unknown>) => Record<string, string>[] };

const ACTIVE_STATUSES = ['ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD'] as const;

/** PAN / Aadhaar card images on Add / Edit employee: form field → vault document type (one current file each). */
const ID_CARD_SIDES = [
  ['panFrontFileId', 'PAN', 'PAN card (front)'],
  ['panBackFileId', 'PAN_BACK', 'PAN card (back)'],
  ['aadhaarFrontFileId', 'AADHAAR', 'Aadhaar card (front)'],
  ['aadhaarBackFileId', 'AADHAAR_BACK', 'Aadhaar card (back)'],
] as const;

type CreateOpts = { sourceApplicationId?: string; resumeFileId?: string | null; silent?: boolean };

@Injectable()
export class EmployeesService {
  private readonly log = new Logger('People');

  constructor(
    private readonly prisma: PrismaService,
    private readonly seq: SequenceService,
    private readonly mail: MailService,
    private readonly notify: NotificationsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly access: PeopleAccess,
    private readonly onboarding: OnboardingService,
    private readonly idcards: IdCardsService,
    private readonly kits: KitsService,
    private readonly vcard: VcardService,
    private readonly vault: VaultService,
    private readonly crypto: CryptoService,
    private readonly erase: EmployeeEraseService,
    private readonly rtw: RtwService,
  ) {}

  // ── Directory ────────────────────────────────────────────────────────────

  private tabWhere(tab: EmployeeListQuery['tab']): Prisma.EmployeeWhereInput {
    switch (tab) {
      case 'full_time':
        return { employmentType: { not: 'INTERN' }, status: { not: 'EXITED' } };
      case 'interns':
        return { employmentType: 'INTERN', status: { not: 'EXITED' } };
      case 'notice':
        return { status: 'NOTICE_PERIOD' };
      case 'exited':
        return { status: 'EXITED' };
      case 'deleted':
        return { deletedAt: { not: null }, erasedAt: null };
      default:
        return { status: { in: [...ACTIVE_STATUSES] } };
    }
  }

  private async scopeWhere(q?: Partial<EmployeeListQuery>): Promise<Prisma.EmployeeWhereInput> {
    const scope = await this.access.listScope();
    const where: Prisma.EmployeeWhereInput = {};
    if (scope) where.id = { in: scope };
    if (q?.q) {
      where.OR = [
        { fullName: { contains: q.q, mode: 'insensitive' } },
        { empCode: { contains: q.q, mode: 'insensitive' } },
        { officialEmail: { contains: q.q, mode: 'insensitive' } },
      ];
    }
    if (q?.departmentId) where.departmentId = q.departmentId;
    if (q?.workMode) where.workMode = q.workMode;
    if (q?.managerId) where.managerId = q.managerId;
    return where;
  }

  async list(q: EmployeeListQuery) {
    const base = await this.scopeWhere(q);
    const where = { AND: [base, this.tabWhere(q.tab)] };
    const [rows, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        include: { department: true, designation: true, manager: { select: { fullName: true } } },
        orderBy: [{ fullName: 'asc' }],
        ...pageArgs(q),
      }),
      this.prisma.employee.count({ where }),
    ]);
    const eraseDays = q.tab === 'deleted' ? (await this.erase.retention()).autoEraseDays : null;
    const items: EmployeeRow[] = rows.map((e) => ({
      id: e.id,
      fullName: e.fullName,
      empCode: e.empCode,
      photoFileId: e.photoFileId,
      department: e.department?.name ?? null,
      designation: e.designation?.name ?? null,
      workMode: e.workMode,
      manager: e.manager?.fullName ?? null,
      employmentType: e.employmentType,
      status: e.status,
      statusLabel: e.deletedAt ? 'Deleted' : employeeStatusLabel(e.status, e.employmentType),
      officialEmail: e.officialEmail,
      deletedAt: e.deletedAt?.toISOString() ?? null,
      deletedByName: e.deletedByName,
      deleteReason: e.deleteReason,
      eraseOn: eraseOnDate(e.deletedAt, eraseDays)?.toISOString() ?? null,
    }));
    return { ...paginated(items, total, q), counts: await this.counts(q) };
  }

  async counts(q?: Partial<EmployeeListQuery>): Promise<EmployeeCounts> {
    const base = await this.scopeWhere({ ...q, q: q?.q });
    const tabs = ['all', 'full_time', 'interns', 'notice', 'exited', 'deleted'] as const;
    const vals = await Promise.all(tabs.map((t) => this.prisma.employee.count({ where: { AND: [base, this.tabWhere(t)] } })));
    return Object.fromEntries(tabs.map((t, i) => [t, vals[i]!])) as EmployeeCounts;
  }

  exportCsv = async (q: EmployeeListQuery): Promise<string> => {
    const base = await this.scopeWhere(q);
    const rows = await this.prisma.employee.findMany({
      where: { AND: [base, this.tabWhere(q.tab)] },
      include: { department: true, designation: true, manager: { select: { fullName: true } } },
      orderBy: { fullName: 'asc' },
    });
    const head = ['Name', 'Emp ID', 'Official email', 'Department', 'Designation', 'Work mode', 'Manager', 'Status', 'Joining date'];
    const lines = rows.map((e) =>
      [e.fullName, e.empCode, e.officialEmail, e.department?.name, e.designation?.name, e.workMode, e.manager?.fullName, employeeStatusLabel(e.status, e.employmentType), dbDateKey(e.joiningDate)].map(csvEscape).join(','),
    );
    return [head.join(','), ...lines].join('\n');
  };

  // ── Create (Add employee / import / hire) ─────────────────────────────────

  /**
   * Every Emp ID in use, deleted records included (`deletedAt: undefined` lifts the soft-delete filter):
   * a deleted person keeps their ID so they can be restored, and the database holds it as unique.
   */
  private async takenEmpCodes(prefix?: string): Promise<Set<string>> {
    const rows = await this.prisma.employee.findMany({ where: { deletedAt: undefined, ...(prefix ? { empCode: { startsWith: prefix, mode: 'insensitive' } } : {}) }, select: { empCode: true } });
    return new Set(rows.map((r) => r.empCode.toUpperCase()));
  }

  /** Throws (as a field error on the forms' "Emp ID" field) when the code already belongs to someone other than `exceptId`. */
  private async assertEmpCodeFree(code: string, exceptId?: string) {
    const other = await this.prisma.employee.findFirst({
      where: { deletedAt: undefined, empCode: { equals: code, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { fullName: true, empCode: true, deletedAt: true },
    });
    if (!other) return;
    const msg = `Emp ID ${code} is already used by ${other.fullName}${other.deletedAt ? ' (deleted record)' : ''}`;
    throw new AppError(409, 'EMP_CODE_TAKEN', msg, { fieldErrors: { empCode: [msg] } });
  }

  private async nextEmpCode(type: EmpType): Promise<string> {
    const s = empCodeSeries(type);
    const taken = await this.takenEmpCodes(s.prefix);
    const start = maxCodeNumber([...taken], type) + 1;
    // HR can type any ID, so the sequence may land on one already in use: skip those.
    for (let i = 0; i < 200; i++) {
      const code = formatEmpCode(type, await this.seq.nextValue(s.key, { start }));
      if (!taken.has(code)) return code;
    }
    throw new AppError(409, 'EMP_CODE_EXHAUSTED', 'Could not allocate an employee code; try again');
  }

  /** The ID the next Add employee would get, per employment type. Reads only: nothing is reserved. */
  async previewEmpCodes(): Promise<NextEmpCodes> {
    const out = {} as NextEmpCodes;
    for (const type of PEOPLE_EMPLOYMENT_TYPES) {
      const s = empCodeSeries(type);
      const taken = await this.takenEmpCodes(s.prefix);
      const seq = await this.prisma.raw.numberSequence.findUnique({ where: { tenantId_key_period: { tenantId: requireContext().tenantId, key: s.key, period: '' } }, select: { nextValue: true } });
      let n = seq?.nextValue ?? maxCodeNumber([...taken], type) + 1;
      while (taken.has(formatEmpCode(type, n))) n++;
      out[type] = formatEmpCode(type, n);
    }
    return out;
  }

  /**
   * Master-data links (department, designation, branch, shift, work location) must point at this
   * workspace's own rows. The lookups go through the tenant-scoped client, so another company's id
   * reads as missing and is refused instead of being stored (and its name shown back through includes).
   */
  private async assertMasters(i: { departmentId?: string | null; designationId?: string | null; branchId?: string | null; shiftId?: string | null; workLocationId?: string | null }) {
    const checks: Array<[string | null | undefined, () => Promise<unknown>, string, string]> = [
      [i.departmentId, () => this.prisma.department.findFirst({ where: { id: i.departmentId! }, select: { id: true } }), 'Pick a department', 'DEPARTMENT_INVALID'],
      [i.designationId, () => this.prisma.designation.findFirst({ where: { id: i.designationId! }, select: { id: true } }), 'Pick a designation', 'DESIGNATION_INVALID'],
      [i.branchId, () => this.prisma.branch.findFirst({ where: { id: i.branchId! }, select: { id: true } }), 'Pick a branch', 'BRANCH_INVALID'],
      [i.shiftId, () => this.prisma.shift.findFirst({ where: { id: i.shiftId! }, select: { id: true } }), 'Pick a shift', 'SHIFT_INVALID'],
      [i.workLocationId, () => this.prisma.workLocation.findFirst({ where: { id: i.workLocationId! }, select: { id: true } }), 'Pick a work location', 'WORK_LOCATION_INVALID'],
    ];
    for (const [id, find, message, code] of checks) if (id && !(await find())) throw badRequest(message, code);
  }

  private async assertManager(managerId: string | null | undefined, selfId?: string) {
    if (!managerId) return;
    if (managerId === selfId) throw badRequest('An employee cannot report to themselves', 'MANAGER_INVALID');
    const m = await this.prisma.employee.findUnique({ where: { id: managerId }, select: { id: true, status: true, managerId: true } });
    if (!m || m.status === 'EXITED') throw badRequest('Pick an active reporting manager', 'MANAGER_INVALID');
    if (selfId) {
      // No cycles: the new manager must not be in the employee's own subtree.
      let cur: string | null = m.managerId;
      for (let i = 0; cur && i < 20; i++) {
        if (cur === selfId) throw badRequest('That reporting line would create a cycle', 'MANAGER_CYCLE');
        cur = (await this.prisma.employee.findUnique({ where: { id: cur }, select: { managerId: true } }))?.managerId ?? null;
      }
    }
  }

  /**
   * Finds an existing employee who already has this phone number (last 10 digits) or any of these
   * emails (as official or personal email). Used to stop the same person being added twice.
   */
  async findDuplicate(input: { phone?: string | null; emails?: (string | null | undefined)[] }): Promise<{ message: string } | null> {
    const emails = (input.emails ?? []).map((e) => e?.trim().toLowerCase()).filter((e): e is string => !!e);
    const phone = (input.phone ?? '').replace(/\D/g, '').slice(-10);
    if (!emails.length && phone.length < 10) return null;
    // `deletedAt: undefined` includes soft-deleted rows: their emails are still taken in the database.
    const rows = await this.prisma.employee.findMany({ where: { deletedAt: undefined }, select: { fullName: true, empCode: true, status: true, phone: true, officialEmail: true, personalEmail: true, deletedAt: true } });
    for (const r of rows) {
      const who = `${r.fullName} (${r.empCode}${r.deletedAt ? ', deleted record: restore it from the Deleted tab' : r.status === 'EXITED' ? ', former employee' : ''})`;
      const hit = emails.find((e) => e === r.officialEmail?.toLowerCase() || e === r.personalEmail?.toLowerCase());
      if (hit) return { message: `${hit} already belongs to employee ${who}` };
      if (phone.length === 10 && (r.phone ?? '').replace(/\D/g, '').slice(-10) === phone) return { message: `This phone number already belongs to employee ${who}` };
    }
    return null;
  }

  async create(input: CreateEmployeeInput, opts: CreateOpts = {}) {
    const ctx = requireContext();
    const email = input.officialEmail.toLowerCase();
    const dup = await this.findDuplicate({ phone: input.phone, emails: [input.officialEmail, input.personalEmail] });
    if (dup) throw conflict(dup.message, 'DUPLICATE_EMPLOYEE');
    if (await this.prisma.employee.findFirst({ where: { officialEmail: email }, select: { id: true } })) {
      throw conflict(`${email} already belongs to an employee`, 'EMAIL_TAKEN');
    }
    if (await this.prisma.user.findFirst({ where: { email }, select: { id: true } })) throw conflict(`${email} already has a login`, 'EMAIL_TAKEN');
    // Every new login takes a seat, whichever screen adds it (Add employee, import, hire a candidate).
    await assertSeatFree(ctx.tenantId);
    this.checkIdentity(input, { pan: false, aadhaar: false });
    const [dept, desig] = await Promise.all([
      this.prisma.department.findUnique({ where: { id: input.departmentId } }),
      this.prisma.designation.findUnique({ where: { id: input.designationId } }),
    ]);
    if (!dept) throw badRequest('Pick a department', 'DEPARTMENT_INVALID');
    if (!desig) throw badRequest('Pick a designation', 'DESIGNATION_INVALID');
    await this.assertMasters({ branchId: input.branchId, shiftId: input.shiftId, workLocationId: input.workLocationId });
    await this.assertManager(input.managerId);
    const joiningProblem = joiningDateError(input.joiningDate, todayKey());
    if (joiningProblem) throw badRequest(joiningProblem, 'JOINING_DATE_INVALID');

    let empCode: string;
    if (input.empCodeOverride) {
      await this.assertEmpCodeFree(input.empCodeOverride);
      empCode = input.empCodeOverride;
    } else empCode = await this.nextEmpCode(input.employmentType);

    const role = await this.prisma.role.findFirst({ where: { key: 'employee' } });
    if (!role) throw new AppError(500, 'ROLE_MISSING', 'The Employee role is missing for this workspace');
    const { firstName, lastName } = splitName(input.fullName);
    const inviteToken = token(32);
    const branchId = input.branchId ?? (await this.prisma.branch.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id ?? null;

    const { user, employee } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          name: input.fullName,
          roleId: role.id,
          status: 'INVITED',
          inviteToken,
          inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
        } as Prisma.UserUncheckedCreateInput,
      });
      const employee = await tx.employee.create({
        data: {
          userId: user.id,
          empCode,
          firstName,
          lastName,
          fullName: input.fullName.trim(),
          officialEmail: email,
          personalEmail: input.personalEmail ?? null,
          phone: input.phone,
          departmentId: dept.id,
          designationId: desig.id,
          branchId,
          managerId: input.managerId ?? null,
          employmentType: input.employmentType,
          workMode: input.workMode,
          shiftId: input.shiftId ?? null,
          workLocationId: input.workLocationId ?? null,
          photoFileId: input.photoFileId ?? null,
          gender: input.gender ?? null,
          status: input.skipOnboarding ? 'ACTIVE' : 'ONBOARDING',
          joiningDate: toDbDate(input.joiningDate),
        } as Prisma.EmployeeUncheckedCreateInput,
      });
      return { user, employee };
    });

    if (!input.skipOnboarding) await this.onboarding.createFor(employee.id);
    await this.kits.ensureIssue(employee.id);
    const card = await this.idcards.ensureCard(employee.id);
    await this.vcard.ensureProfile(employee.id, employee.fullName);
    await this.applyIdentity(employee.id, input);
    if (opts.resumeFileId) {
      await this.prisma.employeeDocument.create({
        data: { employeeId: employee.id, category: 'CAREER', docType: 'RESUME', title: 'Resume', fileId: opts.resumeFileId, source: 'RECRUITMENT', verificationStatus: 'NOT_REQUIRED' } as Prisma.EmployeeDocumentUncheckedCreateInput,
      });
    }

    let inviteSent = false;
    if (input.sendInvite !== false) inviteSent = await this.sendInvite(employee.id, inviteToken, input.personalEmail ?? email, input.fullName, !!input.skipOnboarding);

    if (input.managerId) {
      await this.notify.notify({
        userIds: await this.notify.usersForEmployees([input.managerId]),
        type: 'people.newReport',
        title: `${input.fullName} joins your team on ${fmt(input.joiningDate)}`,
        body: `${desig.name} · ${dept.name} · ${empCode}`,
        link: `/employees/${employee.id}`,
        from: 'HR',
      });
    }
    await this.audit.record({ action: 'employee.created', entity: 'Employee', entityId: employee.id, meta: { empCode, sourceApplicationId: opts.sourceApplicationId ?? null, by: ctx.userName ?? null } });
    this.events.emit('employee.created', { employeeId: employee.id });
    this.log.log(`Employee ${empCode} created (${user.email})`);
    return { employee: { id: employee.id, empCode, fullName: employee.fullName }, inviteSent, idCardStatus: card.status };
  }

  private async sendInvite(employeeId: string, inviteToken: string, to: string, name: string, existing: boolean) {
    const link = `${env.WEB_ORIGIN}/accept-invite?token=${encodeURIComponent(inviteToken)}`;
    const t = await this.prisma.raw.tenant.findUnique({ where: { id: requireContext().tenantId } });
    const company = t?.brandName ?? t?.name ?? 'Lexisora';
    const ok = await this.mail.send({
      to,
      subject: existing ? `Your ${company} HRMS account` : `Welcome to ${company} · start your paperless onboarding`,
      text: existing
        ? `Hi ${name},\n\nYour account on ${company} HRMS is ready. Set your password here (valid for 7 days):\n${link}\n\n— ${company} HR`
        : `Hi ${name},\n\nWelcome to ${company}! Before day one, please sign your offer letter and NDA, upload your documents, add bank details and pick your welcome-kit size.\n\nSet your password to begin (link valid for 7 days):\n${link}\n\n— ${company} HR`,
      html: `<p>Hi ${escapeHtml(name)},</p><p>${existing ? `Your account on ${escapeHtml(company)} HRMS is ready.` : `Welcome to ${escapeHtml(company)}! Complete your paperless onboarding before day one: sign your offer letter and NDA, upload documents, add bank details and pick your welcome-kit size.`}</p><p><a href="${link}">Set your password &amp; ${existing ? 'sign in' : 'start onboarding'}</a> (valid for 7 days)</p><p>— ${escapeHtml(company)} HR</p>`,
    });
    if (ok) await this.prisma.onboarding.updateMany({ where: { employeeId }, data: { invitedAt: new Date() } });
    return ok;
  }

  async resendInvite(id: string) {
    const e = await this.prisma.employee.findUnique({ where: { id }, include: { user: true } });
    if (!e?.user) throw notFound('Employee');
    if (e.user.status !== 'INVITED') throw badRequest(`${e.fullName} has already accepted the invite`, 'INVITE_ACCEPTED');
    const inviteToken = token(32);
    await this.prisma.user.update({ where: { id: e.user.id }, data: { inviteToken, inviteExpiresAt: new Date(Date.now() + 7 * 86400_000) } });
    const ok = await this.sendInvite(e.id, inviteToken, e.personalEmail ?? e.officialEmail, e.fullName, e.status !== 'ONBOARDING');
    await this.audit.record({ action: 'employee.invite_resent', entity: 'Employee', entityId: e.id });
    return { inviteSent: ok };
  }

  /**
   * HR / Admin change of the official email. It is also the login email, so Employee.officialEmail and
   * User.email change together; sign-in and every email after this use the new address.
   */
  async changeOfficialEmail(id: string, newEmailRaw: string) {
    if (!canChangeOfficialEmail(requireContext())) throw forbidden('Only HR and Admin / CEO can change an official email');
    const email = newEmailRaw.trim().toLowerCase();
    const e = await this.prisma.employee.findUnique({ where: { id }, include: { user: true } });
    if (!e) throw notFound('Employee');
    if (e.deletedAt) throw badRequest('Restore this employee before changing their email', 'EMPLOYEE_DELETED');
    const oldEmail = e.officialEmail.toLowerCase();
    if (email === oldEmail) throw badRequest('This is already the official email', 'EMAIL_UNCHANGED');

    // `deletedAt: undefined` includes soft-deleted rows: their emails are still taken.
    const other = await this.prisma.employee.findFirst({
      where: { id: { not: e.id }, deletedAt: undefined, OR: [{ officialEmail: { equals: email, mode: 'insensitive' } }, { personalEmail: { equals: email, mode: 'insensitive' } }] },
      select: { fullName: true, empCode: true },
    });
    if (other) throw conflict(`${email} already belongs to ${other.fullName} (${other.empCode})`, 'EMAIL_TAKEN');
    const login = await this.prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, ...(e.userId ? { id: { not: e.userId } } : {}) }, select: { id: true } });
    if (login) throw conflict(`${email} is already used to sign in by another account`, 'EMAIL_TAKEN');

    // A pending invite went to the old address: replace it, so only the new address can accept.
    const reinvite = e.user?.status === 'INVITED';
    const inviteToken = reinvite ? token(32) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({ where: { id: e.id }, data: { officialEmail: email } });
      if (e.userId) {
        await tx.user.update({
          where: { id: e.userId },
          data: { email, ...(inviteToken ? { inviteToken, inviteExpiresAt: new Date(Date.now() + 7 * 86400_000) } : {}) },
        });
      }
    });

    await this.audit.record({ action: 'employee.email_changed', entity: 'Employee', entityId: e.id, meta: { from: oldEmail, to: email } });
    this.events.emit('employee.updated', { employeeId: e.id, changed: { officialEmail: [oldEmail, email] } });
    await this.idcards.refresh(e.id);

    let inviteSent = false;
    if (inviteToken) inviteSent = await this.sendInvite(e.id, inviteToken, e.personalEmail ?? email, e.fullName, e.status !== 'ONBOARDING');
    else if (e.userId) await this.mailEmailChanged(e.fullName, oldEmail, email);
    return { ok: true, officialEmail: email, loginChanged: !!e.userId, inviteSent };
  }

  /** Tell both addresses: the new one so the person knows to sign in with it, the old one in case the change was not expected. */
  private async mailEmailChanged(name: string, oldEmail: string, newEmail: string) {
    const t = await this.prisma.raw.tenant.findUnique({ where: { id: requireContext().tenantId } });
    const company = t?.brandName ?? t?.name ?? 'Lexisora';
    const by = requireContext().userName ?? 'HR';
    const subject = `Your ${company} HRMS sign-in email was changed`;
    const body = (forOld: boolean) =>
      `Hi ${name},\n\n${by} changed your official email from ${oldEmail} to ${newEmail}.\n` +
      `From now on, sign in with ${newEmail} (your password is unchanged) and all HRMS emails go there.\n` +
      (forOld ? `\nIf you did not expect this change, contact HR.\n` : '') +
      `\n— ${company} HR`;
    await Promise.all([
      this.mail.send({ to: newEmail, subject, text: body(false) }).catch(() => false),
      this.mail.send({ to: oldEmail, subject, text: body(true) }).catch(() => false),
    ]);
  }

  // ── Update ───────────────────────────────────────────────────────────────

  /** `opts.career`: this edit is a promotion or transfer recorded by HR (kept as one career event). */
  async update(id: string, input: UpdateEmployeeInput, opts: { career?: { type: 'PROMOTION' | 'TRANSFER'; effectiveDate: string; note?: string | null } } = {}) {
    const before = await this.prisma.employee.findUnique({ where: { id } });
    if (!before) throw notFound('Employee');
    // PAN / Aadhaar go through applyIdentity (encrypted, vault), never into the generic field diff or its audit log.
    const identity: EmployeeIdentityInput = {};
    const dto: Record<string, unknown> & UpdateEmployeeInput = { ...input };
    for (const k of EMPLOYEE_IDENTITY_KEYS) {
      identity[k] = dto[k];
      delete dto[k];
    }
    // The edit form sends back the card images already on file: those are not changes.
    if (ID_CARD_SIDES.some(([key]) => identity[key])) {
      const current = await this.prisma.employeeDocument.findMany({ where: { employeeId: id, docType: { in: ID_CARD_SIDES.map(([, t]) => t) }, isCurrent: true, deletedAt: null }, select: { docType: true, fileId: true } });
      for (const [key, docType] of ID_CARD_SIDES) if (identity[key] && current.some((d) => d.docType === docType && d.fileId === identity[key])) identity[key] = null;
    }
    this.checkIdentity(identity, { pan: !!before.panEnc, aadhaar: !!before.aadhaarEnc });
    // Bank / UAN / ESIC: same treatment (account number encrypted, masked audit), never in the generic diff.
    const bank: EmployeeBankInput = {};
    for (const k of EMPLOYEE_BANK_KEYS) {
      bank[k] = dto[k] || null;
      delete dto[k];
    }
    this.checkBank(bank, before.bankIfsc);
    await this.assertMasters(dto);
    if (dto.managerId !== undefined) await this.assertManager(dto.managerId, id);
    // Emp ID: every screen reads it from this row, so one change shows everywhere. No two people share one.
    if (dto.empCode !== undefined && dto.empCode === before.empCode) delete dto.empCode;
    if (dto.empCode) {
      if (before.deletedAt) throw badRequest('Restore this employee before changing their Emp ID', 'EMPLOYEE_DELETED');
      await this.assertEmpCodeFree(dto.empCode, id);
    }
    if (dto.joiningDate && dto.joiningDate !== dbDateKey(before.joiningDate)) {
      const err = joiningDateError(dto.joiningDate, todayKey());
      if (err) throw badRequest(err, 'JOINING_DATE_INVALID');
    }
    const data: Prisma.EmployeeUncheckedUpdateInput = {};
    const changed: Record<string, [unknown, unknown]> = {};
    const set = (k: keyof Prisma.EmployeeUncheckedUpdateInput, v: unknown) => {
      const old = (before as Record<string, unknown>)[k as string];
      const oldCmp = old instanceof Date ? dbDateKey(old) : old;
      const newCmp = v instanceof Date ? dbDateKey(v) : v;
      if (oldCmp !== newCmp) {
        (data as Record<string, unknown>)[k as string] = v;
        changed[k as string] = [oldCmp ?? null, newCmp ?? null];
      }
    };
    for (const [k, v] of Object.entries(dto)) {
      if (v === undefined) continue;
      if (k === 'joiningDate' || k === 'dateOfBirth' || k === 'probationEndDate' || k === 'contractEndDate') set(k as any, v ? toDbDate(v as string) : null);
      else set(k as any, v);
    }
    if (dto.fullName) {
      const n = splitName(dto.fullName);
      data.firstName = n.firstName;
      data.lastName = n.lastName;
    }
    const identityChanged = [...(await this.applyIdentity(id, identity)), ...(await this.applyBank(before, bank))];
    if (!Object.keys(changed).length) return { ok: true, changed: {}, identityChanged };
    await this.prisma.employee.update({ where: { id }, data });
    if (dto.fullName) await this.prisma.user.updateMany({ where: { id: before.userId ?? '' }, data: { name: dto.fullName } });
    await this.audit.record({ action: 'employee.updated', entity: 'Employee', entityId: id, meta: { changed: changed as Prisma.InputJsonValue } });
    this.events.emit('employee.updated', { employeeId: id, changed, ...(opts.career ? { career: opts.career } : {}) });
    await this.idcards.refresh(id);
    return { ok: true, changed, identityChanged };
  }

  // ── PAN / Aadhaar (HR, India) ─────────────────────────────────────────────

  /** Validate before anything is saved. Card images need a number, unless one is already on file. */
  private checkIdentity(i: EmployeeIdentityInput, onFile: { pan: boolean; aadhaar: boolean }) {
    if (!EMPLOYEE_IDENTITY_KEYS.some((k) => i[k])) return;
    if (currentRegion() === 'GB') throw badRequest('PAN and Aadhaar apply to India workspaces only', 'REGION_MISMATCH');
    const fieldError = (code: string, field: string, message: string) => new AppError(422, code, message, { fieldErrors: { [field]: [message] } });
    const panProblem = i.panNumber ? panError(i.panNumber) : null;
    if (panProblem) throw fieldError('PAN_INVALID', 'panNumber', panProblem);
    const aadhaarProblem = i.aadhaarNumber ? aadhaarError(i.aadhaarNumber) : null;
    if (aadhaarProblem) throw fieldError('AADHAAR_INVALID', 'aadhaarNumber', aadhaarProblem);
    if ((i.panFrontFileId || i.panBackFileId) && !i.panNumber && !onFile.pan) throw fieldError('PAN_REQUIRED', 'panNumber', 'Enter the PAN number for these card images');
    if ((i.aadhaarFrontFileId || i.aadhaarBackFileId) && !i.aadhaarNumber && !onFile.aadhaar) throw fieldError('AADHAAR_REQUIRED', 'aadhaarNumber', 'Enter the Aadhaar number for these card images');
  }

  /**
   * Save HR-entered PAN / Aadhaar: numbers encrypted on the employee, card images as HR uploads in the vault
   * (verified, versioned per side). An image that is already the current one is skipped. Returns what changed.
   */
  private async applyIdentity(employeeId: string, i: EmployeeIdentityInput): Promise<string[]> {
    const done: string[] = [];
    const data: Prisma.EmployeeUncheckedUpdateInput = {};
    if (i.panNumber) data.panEnc = this.crypto.encrypt(i.panNumber);
    if (i.aadhaarNumber) {
      data.aadhaarEnc = this.crypto.encrypt(i.aadhaarNumber);
      data.aadhaarLast4 = i.aadhaarNumber.slice(-4);
    }
    if (Object.keys(data).length) {
      await this.prisma.employee.update({ where: { id: employeeId }, data });
      await this.audit.record({ action: 'statutory.updated', entity: 'Employee', entityId: employeeId, meta: { ...(i.panNumber ? { pan: maskPan(i.panNumber) } : {}), ...(i.aadhaarNumber ? { aadhaar: maskAadhaar(i.aadhaarNumber.slice(-4)) } : {}) } });
      if (i.panNumber) done.push('panNumber');
      if (i.aadhaarNumber) done.push('aadhaarNumber');
    }
    for (const [key, docType, title] of ID_CARD_SIDES) {
      const fileId = i[key];
      if (!fileId) continue;
      const current = await this.prisma.employeeDocument.findFirst({ where: { employeeId, docType, isCurrent: true, deletedAt: null }, select: { fileId: true } });
      if (current?.fileId === fileId) continue;
      await this.vault.add(employeeId, { docType, fileId, title, source: 'HR_UPLOAD' });
      done.push(key);
    }
    return done;
  }

  // ── Bank / UAN / ESIC (HR, India) ─────────────────────────────────────────

  private checkBank(i: EmployeeBankInput, ifscOnFile: string | null) {
    if (!EMPLOYEE_BANK_KEYS.some((k) => i[k])) return;
    if (currentRegion() === 'GB') throw badRequest('Bank IFSC, UAN and ESIC details apply to India workspaces only', 'REGION_MISMATCH');
    const errs = bankStatutoryErrors(i, { ifsc: ifscOnFile });
    const first = Object.values(errs)[0];
    if (first) throw new AppError(422, 'BANK_INVALID', first, { fieldErrors: Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, [v]])) });
  }

  /**
   * Save HR-entered bank & statutory details. The account number is encrypted (last 4 kept in clear), like onboarding;
   * an HR-entered account counts as verified for payroll. The audit log holds field names and masked values only.
   */
  private async applyBank(before: { id: string; bankAccountEnc: string | null; bankIfsc: string | null; bankName: string | null; uan: string | null; esicNumber: string | null }, i: EmployeeBankInput): Promise<string[]> {
    const data: Prisma.EmployeeUncheckedUpdateInput = {};
    const done: string[] = [];
    if (i.bankAccountNumber) {
      let current: string | null = null;
      try {
        current = this.crypto.decrypt(before.bankAccountEnc);
      } catch {
        current = null;
      }
      if (current !== i.bankAccountNumber) {
        data.bankAccountEnc = this.crypto.encrypt(i.bankAccountNumber);
        data.bankAccountLast4 = i.bankAccountNumber.slice(-4);
        done.push('bankAccountNumber');
      }
    }
    if (i.bankIfsc && i.bankIfsc !== before.bankIfsc) {
      data.bankIfsc = i.bankIfsc;
      done.push('bankIfsc');
    }
    const bankName = i.bankName || (data.bankIfsc ? (lookupIfsc(i.bankIfsc!)?.bank ?? null) : null);
    if (bankName && bankName !== before.bankName) {
      data.bankName = bankName;
      done.push('bankName');
    }
    if (i.uan && i.uan !== before.uan) {
      data.uan = i.uan;
      done.push('uan');
    }
    if (i.esicNumber && i.esicNumber !== before.esicNumber) {
      data.esicNumber = i.esicNumber;
      done.push('esicNumber');
    }
    if (!done.length) return done;
    await this.prisma.employee.update({ where: { id: before.id }, data });
    if (data.bankAccountEnc) {
      // Entered by HR: the payroll bank file may use it straight away (onboarding's "verify bank" step is satisfied too).
      const ctx = requireContext();
      await this.prisma.employeePayrollProfile.updateMany({ where: { employeeId: before.id }, data: { bankVerified: true } });
      await this.prisma.onboarding.updateMany({ where: { employeeId: before.id }, data: { bankVerifiedAt: new Date(), bankVerifiedBy: ctx.userName ?? 'HR' } });
    }
    await this.audit.record({
      action: 'bank_statutory.updated',
      entity: 'Employee',
      entityId: before.id,
      meta: { fields: done, ...(i.bankAccountNumber && data.bankAccountEnc ? { account: maskAccount(i.bankAccountNumber), verified: true } : {}), ...(data.bankIfsc ? { ifsc: i.bankIfsc } : {}) },
    });
    return done;
  }

  async updateSelf(dto: UpdateSelfInput & Record<string, unknown>) {
    const me = this.access.meId();
    if (!me) throw notFound('Employee');
    // Anything outside the self-service fields is HR's to change: say so instead of silently dropping it.
    const selfKeys = Object.keys(updateSelfSchema.shape);
    const blocked = Object.keys(dto).filter((k) => !selfKeys.includes(k));
    if (blocked.length) throw new AppError(400, 'FIELDS_NOT_SELF_EDITABLE', `You can't change ${blocked.join(', ')} yourself. Ask HR to update ${blocked.length === 1 ? 'it' : 'them'}.`, { fields: blocked });
    const allowed: UpdateSelfInput = {};
    for (const k of ['phone', 'personalEmail', 'bloodGroup', 'maritalStatus', 'address', 'emergencyContactName', 'emergencyContactPhone', 'photoFileId'] as const) {
      if (dto[k] !== undefined) (allowed as Record<string, unknown>)[k] = dto[k];
    }
    return this.update(me, allowed as UpdateEmployeeInput);
  }

  // ── Lifecycle: notice, exit, conversion ──────────────────────────────────

  private async setStatus(id: string, from: string, to: 'ACTIVE' | 'NOTICE_PERIOD' | 'EXITED' | 'ONBOARDING', extra: Prisma.EmployeeUncheckedUpdateInput = {}) {
    await this.prisma.employee.update({ where: { id }, data: { status: to, ...extra } });
    await this.audit.record({ action: 'employee.status_changed', entity: 'Employee', entityId: id, meta: { from, to } });
    this.events.emit('employee.statusChanged', { employeeId: id, from, to });
  }

  async startExit(id: string, dto: StartExitInput) {
    const e = await this.prisma.employee.findUnique({ where: { id } });
    if (!e) throw notFound('Employee');
    if (e.status !== 'ACTIVE' && e.status !== 'ONBOARDING') throw conflict(`${e.fullName} is ${employeeStatusLabel(e.status, e.employmentType).toLowerCase()}`, 'INVALID_STATUS');
    const notice = defaultNoticeDays(e.employmentType as EmpType, dbDateKey(e.joiningDate), todayKey());
    let lwd: { lastWorkingDay: string; shortfallDays: number };
    try {
      lwd = computeLwd(dto.resignationDate, notice, dto.lastWorkingDay);
    } catch (err) {
      throw badRequest((err as Error).message, 'LWD_INVALID');
    }
    const assigned = await this.prisma.asset.count({ where: { currentAssigneeId: id, status: 'ASSIGNED', deletedAt: null } });
    const exitCase = await this.prisma.exitCase.create({
      data: {
        employeeId: id,
        exitType: dto.exitType,
        resignationDate: toDbDate(dto.resignationDate),
        lastWorkingDay: toDbDate(lwd.lastWorkingDay),
        noticeShortfallDays: lwd.shortfallDays,
        reason: dto.reason ?? null,
        items: {
          create: EXIT_CHECKLIST.map((c, i) => ({
            tenantId: requireContext().tenantId,
            key: c.key,
            label: c.label,
            ownerRole: c.ownerRole,
            blocking: c.blocking,
            auto: c.auto,
            order: i,
            status: c.key === 'ASSET_RETURN' && assigned === 0 ? 'DONE' : 'PENDING',
          })),
        },
      } as Prisma.ExitCaseUncheckedCreateInput,
    });
    await this.setStatus(id, e.status, 'NOTICE_PERIOD', {
      noticeStartDate: toDbDate(dto.resignationDate),
      exitDate: toDbDate(lwd.lastWorkingDay),
      exitReason: dto.reason ?? null,
    });
    await this.audit.record({ action: 'employee.exit_started', entity: 'Employee', entityId: id, meta: { exitCaseId: exitCase.id, lwd: lwd.lastWorkingDay } });
    const mgrUsers = await this.notify.usersForEmployees([e.managerId]);
    await this.notify.notify({
      userIds: mgrUsers,
      type: 'people.exitStarted',
      title: `${e.fullName} is serving notice · last day ${fmt(lwd.lastWorkingDay)}`,
      body: 'Plan the knowledge transfer and reassign work before the last working day.',
      link: `/employees/${id}`,
      from: 'HR',
    });
    return this.exitCaseDto(id);
  }

  async exitCaseDto(employeeId: string): Promise<ExitCaseDto | null> {
    const c = await this.prisma.exitCase.findFirst({
      where: { employeeId, status: { in: ['OPEN', 'COMPLETED'] } },
      orderBy: { createdAt: 'desc' },
      include: { items: { orderBy: { order: 'asc' } } },
    });
    if (!c) return null;
    const assigned = await this.prisma.asset.count({ where: { currentAssigneeId: employeeId, status: 'ASSIGNED', deletedAt: null } });
    // Keep the derived asset item in sync.
    const assetItem = c.items.find((i) => i.key === 'ASSET_RETURN');
    if (assetItem && c.status === 'OPEN') {
      const want = assigned === 0 ? 'DONE' : 'PENDING';
      if (assetItem.status !== want) {
        await this.prisma.exitChecklistItem.update({ where: { id: assetItem.id }, data: { status: want, doneAt: want === 'DONE' ? new Date() : null, doneByName: want === 'DONE' ? 'System' : null } });
        assetItem.status = want;
      }
    }
    const blockers = exitBlockers(c.items, assigned);
    return {
      id: c.id,
      exitType: c.exitType,
      resignationDate: dbDateKey(c.resignationDate)!,
      lastWorkingDay: dbDateKey(c.lastWorkingDay)!,
      noticeShortfallDays: c.noticeShortfallDays,
      reason: c.reason,
      status: c.status,
      items: c.items.map((i) => ({
        key: i.key,
        label: i.key === 'ASSET_RETURN' && assigned ? `${i.label} · ${assigned} pending` : i.label,
        ownerRole: i.ownerRole,
        blocking: i.blocking,
        auto: i.auto,
        status: i.status as 'PENDING' | 'DONE' | 'NA',
        doneByName: i.doneByName,
        doneAt: i.doneAt?.toISOString() ?? null,
        note: i.note,
      })),
      canComplete: c.status === 'OPEN' && blockers.length === 0,
      blockers,
      overdue: c.status === 'OPEN' && dbDateKey(c.lastWorkingDay)! < todayKey(),
    };
  }

  async updateChecklist(employeeId: string, key: string, status: 'PENDING' | 'DONE' | 'NA', note?: string | null) {
    const ctx = requireContext();
    const c = await this.prisma.exitCase.findFirst({ where: { employeeId, status: 'OPEN' }, include: { items: true } });
    if (!c) throw notFound('Exit case');
    const item = c.items.find((i) => i.key === key);
    if (!item) throw notFound('Checklist item');
    if (item.key === 'ASSET_RETURN') throw badRequest('Asset return ticks itself when every assigned asset is returned', 'AUTO_ITEM');
    // The manager may tick the KT item; everything else is HR.
    if (!isHr(ctx)) {
      const e = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { managerId: true } });
      if (!(key === 'KT_HANDOVER' && e?.managerId && e.managerId === ctx.employeeId)) throw new AppError(403, 'FORBIDDEN', 'Only HR can update this item');
    }
    if (status === 'NA' && item.blocking && !['ABSCONDING', 'TERMINATION'].includes(c.exitType)) throw badRequest('Blocking items cannot be skipped for this exit type', 'BLOCKING_ITEM');
    await this.prisma.exitChecklistItem.update({
      where: { id: item.id },
      data: { status, note: note ?? item.note, doneAt: status === 'PENDING' ? null : new Date(), doneByName: status === 'PENDING' ? null : (ctx.userName ?? null) },
    });
    if (key === 'IDCARD_SURRENDER' && status === 'DONE') await this.idcards.surrender(employeeId);
    await this.audit.record({ action: 'employee.exit_checklist', entity: 'Employee', entityId: employeeId, meta: { key, status } });
    return this.exitCaseDto(employeeId);
  }

  // ── Soft delete / restore ─────────────────────────────────────────────────

  /**
   * Soft delete (e.g. a duplicate or wrongly added record). The row stays in the database, is
   * hidden from every list (see the Prisma soft-delete filter) and the person cannot sign in.
   * History (payslips, attendance, tasks) keeps pointing at it. Restorable.
   */
  async softDelete(id: string, reason: string) {
    const ctx = requireContext();
    const e = await this.prisma.employee.findUnique({ where: { id }, include: { user: { include: { role: true } } } });
    if (!e) throw notFound('Employee');
    if (e.deletedAt) throw conflict('This employee is already deleted', 'ALREADY_DELETED');
    if (ctx.employeeId === id) throw conflict('You cannot delete your own employee record', 'SELF_DELETE');
    if (e.user?.isPlatformAdmin) throw conflict('A Lexisora platform administrator cannot be deleted here', 'PLATFORM_ADMIN');
    if (e.user?.role.key === 'admin') {
      const admins = await this.prisma.employee.count({ where: { id: { not: id }, user: { status: { not: 'DISABLED' }, role: { key: 'admin' } } } });
      if (!admins) throw conflict('This is the only admin. Make someone else an admin before deleting this record', 'LAST_ADMIN');
    }
    const reports = await this.prisma.employee.count({ where: { managerId: id, status: { not: 'EXITED' } } });
    if (reports) throw conflict(`${e.fullName} is the reporting manager of ${reports} ${reports === 1 ? 'person' : 'people'}. Move them to another manager first`, 'HAS_REPORTS');
    await this.prisma.employee.update({ where: { id }, data: { deletedAt: new Date(), deletedByName: ctx.userName ?? 'HR', deleteReason: reason } });
    if (e.userId) {
      // Sign-in stops at once: disable the account, end every open session and void the invite
      // and reset links already mailed out (an unused invite used to set a password and sign in).
      const now = new Date();
      await this.prisma.raw.user.update({ where: { id: e.userId }, data: { status: 'DISABLED', inviteToken: null, inviteExpiresAt: null } });
      await this.prisma.raw.refreshToken.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: now } });
      await this.prisma.raw.passwordResetToken.updateMany({ where: { userId: e.userId, usedAt: null }, data: { usedAt: now } });
    }
    await this.audit.record({ action: 'employee.deleted', entity: 'Employee', entityId: id, meta: { name: e.fullName, empCode: e.empCode, reason } });
    return { ok: true };
  }

  async restore(id: string) {
    const e = await this.prisma.employee.findUnique({ where: { id }, include: { user: true } });
    if (!e || e.erasedAt) throw notFound('Employee');
    if (!e.deletedAt) throw conflict('This employee is not deleted', 'NOT_DELETED');
    // Restoring gives the login back, so it needs a free seat like a new employee.
    if (e.user && e.status !== 'EXITED') await assertSeatFree(requireContext().tenantId);
    await this.prisma.employee.update({ where: { id }, data: { deletedAt: null, deletedByName: null, deleteReason: null } });
    // Exited people stay signed out; others get their account back (still invited if they never set a password).
    if (e.user && e.status !== 'EXITED') await this.prisma.raw.user.update({ where: { id: e.user.id }, data: { status: e.user.passwordHash ? 'ACTIVE' : 'INVITED' } });
    await this.audit.record({ action: 'employee.restored', entity: 'Employee', entityId: id, meta: { name: e.fullName, empCode: e.empCode } });
    return { ok: true };
  }

  async withdrawExit(id: string) {
    const e = await this.prisma.employee.findUnique({ where: { id } });
    if (!e || e.status !== 'NOTICE_PERIOD') throw conflict('Only employees serving notice can withdraw', 'INVALID_STATUS');
    await this.prisma.exitCase.updateMany({ where: { employeeId: id, status: 'OPEN' }, data: { status: 'WITHDRAWN' } });
    await this.setStatus(id, e.status, 'ACTIVE', { noticeStartDate: null, exitDate: null, exitReason: null });
    await this.audit.record({ action: 'employee.exit_withdrawn', entity: 'Employee', entityId: id });
    return { ok: true };
  }

  async completeExit(id: string, overrideReason?: string | null) {
    const e = await this.prisma.employee.findUnique({ where: { id } });
    if (!e || e.status !== 'NOTICE_PERIOD') throw conflict('Start the exit before completing it', 'INVALID_STATUS');
    const dto = await this.exitCaseDto(id);
    if (!dto) throw notFound('Exit case');
    const assetsHeld = await this.prisma.asset.count({ where: { currentAssigneeId: id, status: 'ASSIGNED', deletedAt: null } });
    if (dto.blockers.length) {
      const overridable = ['ABSCONDING', 'TERMINATION'].includes(dto.exitType) && !!overrideReason && assetsHeld === 0;
      if (!overridable) throw new AppError(409, 'EXIT_BLOCKED', `Complete these first: ${dto.blockers.join(', ')}`, dto.blockers);
    }
    const reports = await this.prisma.employee.count({ where: { managerId: id, status: { not: 'EXITED' } } });
    if (reports) throw new AppError(409, 'REPORTS_ASSIGNED', `Reassign ${reports} direct report${reports === 1 ? '' : 's'} before completing the exit`);
    await this.prisma.exitCase.update({ where: { id: dto.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
    await this.prisma.exitChecklistItem.updateMany({ where: { exitCaseId: dto.id, key: 'ACCESS_REVOKE' }, data: { status: 'DONE', doneAt: new Date(), doneByName: 'System' } });
    await this.setStatus(id, e.status, 'EXITED', { exitDate: toDbDate(dto.lastWorkingDay) });
    if (e.userId) {
      await this.prisma.user.update({ where: { id: e.userId }, data: { status: 'DISABLED' } });
      await this.prisma.refreshToken.updateMany({ where: { userId: e.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await this.idcards.revokeForExit(id);
    await this.vcard.disablePublic(id);
    await this.audit.record({ action: 'employee.exited', entity: 'Employee', entityId: id, meta: { overrideReason: overrideReason ?? null } });
    return { ok: true };
  }

  async convertIntern(id: string, effectiveDate: string, designationId: string) {
    const e = await this.prisma.employee.findUnique({ where: { id } });
    if (!e) throw notFound('Employee');
    if (e.employmentType !== 'INTERN' || e.status === 'EXITED') throw conflict('Only active interns can be converted', 'INVALID_STATUS');
    if (!(await this.prisma.designation.findUnique({ where: { id: designationId } }))) throw badRequest('Pick a designation');
    const newCode = await this.nextEmpCode('FULL_TIME');
    await this.prisma.employee.update({ where: { id }, data: { employmentType: 'FULL_TIME', empCode: newCode, designationId, confirmationDate: null } });
    await this.audit.record({ action: 'employee.converted', entity: 'Employee', entityId: id, meta: { oldCode: e.empCode, newCode, effectiveDate } });
    await this.idcards.reissue(id, 'DATA_CHANGE');
    this.events.emit('employee.updated', { employeeId: id, changed: { employmentType: ['INTERN', 'FULL_TIME'], empCode: [e.empCode, newCode] }, effectiveFrom: effectiveDate });
    return { empCode: newCode, previousCode: e.empCode };
  }

  /**
   * A UK joiner held in onboarding for want of a valid right to work check starts as soon as one
   * is recorded (if their joining date has come). Returns whether they were activated.
   */
  async activateIfDue(employeeId: string): Promise<boolean> {
    const e = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, status: true, joiningDate: true } });
    if (!e || e.status !== 'ONBOARDING' || !e.joiningDate || e.joiningDate > toDbDate(todayKey())) return false;
    if (await this.rtw.workBlocker(e.id)) return false;
    await this.setStatus(e.id, 'ONBOARDING', 'ACTIVE');
    return true;
  }

  /**
   * Catch-up for the 00:05 run (also at start-up and every 15 minutes): a joiner whose joining date has
   * come but who is still ONBOARDING — added during the day with today's date, or the server was down at
   * 00:05 — becomes ACTIVE now, so they can punch in on their first day. Same rules as the daily run
   * (a UK joiner without a valid right to work check stays held; HR hears about open onboarding once).
   */
  async activateDueJoiners(): Promise<number> {
    const due = await this.prisma.employee.findMany({ where: { status: 'ONBOARDING', deletedAt: null, joiningDate: { lte: toDbDate(todayKey()) } }, select: { id: true } });
    if (!due.length) return 0;
    const hr = await this.notify.usersWithPermission('onboarding.manage');
    let started = 0;
    for (const { id } of due) {
      if (!(await this.activateIfDue(id))) continue;
      started++;
      await this.onboardingIncompleteNotice(id, hr);
    }
    return started;
  }

  private async onboardingIncompleteNotice(employeeId: string, hr: string[]) {
    const ob = await this.prisma.onboarding.findUnique({ where: { employeeId } });
    if (!ob || ob.status === 'COMPLETED' || ob.status === 'SUBMITTED') return;
    const e = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { fullName: true, empCode: true } });
    if (!e) return;
    await this.notify.notify({ userIds: hr, type: 'people.onboardingIncomplete', title: `Onboarding incomplete for ${e.fullName}`, body: `${e.empCode} joined today with onboarding still open.`, link: `/onboarding?employee=${employeeId}`, from: 'System', email: true });
  }

  /**
   * Daily 00:05 local time: joiners become ACTIVE on their joining date; HR is told if onboarding is incomplete.
   * UK joiners without a valid right to work check stay ONBOARDING (it must be done before they
   * start work) and HR is alerted every day until it is recorded.
   * Also nudges HR once a day about exits whose last working day has passed but are still open —
   * the status stays NOTICE_PERIOD until HR completes the checklist, so this is the only signal HR gets.
   */
  async dailyLifecycle() {
    const today = toDbDate(todayKey());
    const due = await this.prisma.employee.findMany({ where: { status: 'ONBOARDING', joiningDate: { lte: today } } });
    const hr = await this.notify.usersWithPermission('onboarding.manage');
    for (const e of due) {
      const blocker = await this.rtw.workBlocker(e.id);
      if (blocker) {
        const rtwHr = [...new Set([...hr, ...(await this.rtw.hrUsers())])];
        await this.notify.notify({
          userIds: rtwHr,
          type: 'people.rtwStartBlocked',
          title: `${e.fullName} cannot start yet: right to work check needed`,
          body: `${blocker}. ${e.empCode} stays in onboarding until a valid check is recorded on the Right to work page.`,
          link: `/right-to-work?employee=${e.id}`,
          from: 'System',
          email: true,
        });
        continue;
      }
      await this.setStatus(e.id, 'ONBOARDING', 'ACTIVE');
      await this.onboardingIncompleteNotice(e.id, hr);
    }
    const overdueExits = await this.prisma.exitCase.findMany({ where: { status: 'OPEN', lastWorkingDay: { lt: today } } });
    if (overdueExits.length) {
      const emps = await this.prisma.employee.findMany({ where: { id: { in: overdueExits.map((c) => c.employeeId) } }, select: { id: true, fullName: true, empCode: true } });
      const byId = new Map(emps.map((e) => [e.id, e]));
      for (const c of overdueExits) {
        const e = byId.get(c.employeeId);
        if (!e) continue;
        await this.notify.notify({
          userIds: hr,
          type: 'people.exitOverdue',
          title: `${e.fullName}'s exit is overdue`,
          body: `${e.empCode}'s last working day (${fmt(dbDateKey(c.lastWorkingDay)!)}) has passed — complete the exit checklist.`,
          link: `/employees/${e.id}`,
          from: 'System',
        });
      }
    }
    return due.length;
  }

  // ── CSV import ───────────────────────────────────────────────────────────

  /** The Excel template: required columns have a red heading, optional ones black; department, designation and branch come from this company's lists. */
  async templateXlsx(): Promise<Buffer> {
    const [depts, desigs, branches] = await Promise.all([
      this.prisma.department.findMany({ orderBy: { name: 'asc' }, select: { name: true } }),
      this.prisma.designation.findMany({ orderBy: { name: 'asc' }, select: { name: true } }),
      this.prisma.branch.findMany({ orderBy: { name: 'asc' }, select: { name: true } }),
    ]);
    return buildEmployeeTemplate({ departments: depts.map((d) => d.name), designations: desigs.map((d) => d.name), branches: branches.map((d) => d.name) });
  }

  templateCsv(): string {
    return [
      EMPLOYEE_CSV_HEADERS.join(','),
      // Sample rows only: neutral names and example.com addresses, never another company's people.
      'Aditya Kulkarni,aditya.kulkarni@example.com,+91 98250 11111,Development,React Developer,manager@example.com,Full-time,Remote,2026-10-12,aditya.k@gmail.com,Ahmedabad',
      'Tanvi Shah,tanvi.shah@example.com,+91 98250 22222,Design,Intern,manager@example.com,Intern,Office,12-10-2026,,Pune',
    ].join('\n');
  }

  async validateImport(file: { buffer: Buffer; originalname: string } | undefined, createMissingMasters: boolean): Promise<ImportPreview> {
    if (!file) throw badRequest('Attach an Excel (.xlsx) or CSV file');
    if (file.buffer.length > 5 * 1024 * 1024) throw badRequest('Files are limited to 5 MB', 'FILE_TOO_LARGE');
    if (/\.xls$/i.test(file.originalname)) throw badRequest('Save the file as an Excel Workbook (.xlsx) and upload that', 'XLS_UNSUPPORTED');
    const isXlsx = /\.xlsx$/i.test(file.originalname) || (file.buffer[0] === 0x50 && file.buffer[1] === 0x4b);
    let raw: Record<string, string>[];
    try {
      raw = isXlsx ? await readEmployeesXlsx(file.buffer) : parseCsv(file.buffer, {
        columns: (h: string[]) => h.map((x) => x.trim().toLowerCase().replace(/[\s-]+/g, '_')),
        skip_empty_lines: true,
        trim: true,
        bom: true,
        relax_column_count: true,
      });
    } catch (e) {
      throw badRequest(isXlsx ? `Could not read the Excel file: ${(e as Error).message}` : `Could not read the CSV: ${(e as Error).message}`, 'CSV_INVALID');
    }
    if (!raw.length) throw badRequest(isXlsx ? 'The Excel file has no employee rows' : 'The CSV has no data rows', 'CSV_EMPTY');
    if (raw.length > 5000) throw badRequest('Import at most 5,000 rows at a time', 'CSV_TOO_LARGE');
    const { valid, errors } = await this.validateRaw(raw, createMissingMasters);
    return this.saveImport(file.originalname, raw, createMissingMasters, valid, errors);
  }

  private async validateRaw(raw: Record<string, string>[], createMissingMasters: boolean) {
    const [depts, desigs, branches, emps] = await Promise.all([
      this.prisma.department.findMany(),
      this.prisma.designation.findMany(),
      this.prisma.branch.findMany(),
      this.prisma.employee.findMany({ select: { id: true, officialEmail: true, personalEmail: true, phone: true, fullName: true, empCode: true, status: true } }),
    ]);
    const owners = new Map<string, string>();
    const phones = new Map<string, string>();
    for (const e of emps) {
      const who = `${e.fullName} (${e.empCode}${e.status === 'EXITED' ? ', former employee' : ''})`;
      owners.set(e.officialEmail.toLowerCase(), who);
      if (e.personalEmail) owners.set(e.personalEmail.toLowerCase(), who);
      const k = phoneKey(e.phone);
      if (k.length === 10) phones.set(k, who);
    }
    return validateCsvRows(raw, {
      existingEmailOwners: owners,
      existingPhones: phones,
      departments: new Map(depts.map((d) => [d.name.toLowerCase(), d.id])),
      designations: new Map(desigs.map((d) => [d.name.toLowerCase(), d.id])),
      branches: new Map(branches.map((d) => [d.name.toLowerCase(), d.id])),
      managersByEmail: new Map(emps.filter((e) => e.status !== 'EXITED').map((e) => [e.officialEmail.toLowerCase(), e.id])),
      existingEmails: new Set(emps.map((e) => e.officialEmail.toLowerCase())),
      createMissingMasters,
      today: todayKey(),
    });
  }

  private async saveImport(filename: string, raw: Record<string, string>[], createMissingMasters: boolean, valid: NormalisedImportRow[], errors: ImportPreview['errors']): Promise<ImportPreview> {
    const imp = await this.prisma.employeeImport.create({
      data: {
        filename,
        options: { createMissingMasters, raw: raw.slice(0, 200).map((r, i) => ({ row: i + 1, sNo: (r.s_no ?? '').trim() || String(i + 1), fullName: r.full_name ?? '', officialEmail: r.official_email ?? '', department: r.department ?? '', employmentType: r.employment_type ?? '' })) },
        totalRows: raw.length,
        validRows: valid.length,
        rows: valid as unknown as Prisma.InputJsonValue,
        rowErrors: errors as unknown as Prisma.InputJsonValue,
        createdByUserId: requireContext().userId ?? null,
      } as unknown as Prisma.EmployeeImportUncheckedCreateInput,
    });
    await this.audit.record({ action: 'employee.import_validated', entity: 'EmployeeImport', entityId: imp.id, meta: { total: raw.length, valid: valid.length } });
    return this.importDto(imp.id);
  }

  async importDto(id: string): Promise<ImportPreview> {
    const imp = await this.prisma.employeeImport.findUnique({ where: { id } });
    if (!imp) throw notFound('Import');
    const valid = imp.rows as unknown as NormalisedImportRow[];
    const errors = imp.rowErrors as unknown as ImportPreview['errors'];
    const errRows = new Set(errors.map((e) => e.row));
    const preview = [
      ...valid.map((v) => ({ row: v.row, sNo: v.sNo, fullName: v.fullName, officialEmail: v.officialEmail, department: v.department, employmentType: v.employmentType, ok: true })),
      ...[...errRows].map((row) => {
        const r = ((imp.options as { raw?: { row: number; sNo?: string; fullName: string; officialEmail: string; department: string; employmentType: string }[] } | null)?.raw ?? []).find((x) => x.row === row);
        return { row, sNo: r?.sNo ?? String(row), fullName: r?.fullName ?? '', officialEmail: r?.officialEmail ?? '', department: r?.department ?? '', employmentType: r?.employmentType ?? '', ok: false };
      }),
    ].sort((a, b) => a.row - b.row);
    return { id: imp.id, filename: imp.filename, totalRows: imp.totalRows, validRows: imp.validRows, errors, preview: preview.slice(0, 200), status: imp.status, importedRows: imp.importedRows };
  }

  async commitImport(id: string, opts: { sendInvites: boolean; createMissingMasters: boolean }) {
    const imp = await this.prisma.employeeImport.findUnique({ where: { id } });
    if (!imp) throw notFound('Import');
    if (imp.status === 'DONE') return this.importDto(id); // idempotent re-commit
    const rows = orderByManager(imp.rows as unknown as NormalisedImportRow[]);
    const createdByEmail = new Map<string, string>();
    const extraErrors: ImportPreview['errors'] = [];
    let imported = 0;
    for (const r of rows) {
      try {
        if (await this.prisma.employee.findFirst({ where: { officialEmail: r.officialEmail }, select: { id: true } })) {
          imported++; // already imported by an earlier partial run
          continue;
        }
        const departmentId = r.departmentId ?? (opts.createMissingMasters ? await this.ensureMaster('department', r.department) : null);
        const designationId = r.designationId ?? (opts.createMissingMasters ? await this.ensureMaster('designation', r.designation) : null);
        const branchId = r.branchId ?? (r.branch && opts.createMissingMasters ? await this.ensureMaster('branch', r.branch) : null);
        if (!departmentId || !designationId) throw new Error('Department or designation missing');
        const managerId = r.managerId ?? (r.managerEmail ? (createdByEmail.get(r.managerEmail) ?? null) : null);
        const res = await this.create({
          fullName: r.fullName,
          officialEmail: r.officialEmail,
          personalEmail: r.personalEmail,
          phone: r.phone,
          departmentId,
          designationId,
          branchId,
          managerId,
          employmentType: r.employmentType,
          workMode: r.workMode,
          joiningDate: r.joiningDate,
          skipOnboarding: r.joiningDate < todayKey(),
          sendInvite: opts.sendInvites,
        });
        createdByEmail.set(r.officialEmail, res.employee.id);
        imported++;
      } catch (e) {
        extraErrors.push({ row: r.row, message: (e as Error).message });
      }
    }
    const allErrors = [...(imp.rowErrors as unknown as ImportPreview['errors']), ...extraErrors].sort((a, b) => a.row - b.row);
    await this.prisma.employeeImport.update({
      where: { id },
      data: { status: 'DONE', importedRows: imported, committedAt: new Date(), rowErrors: allErrors as unknown as Prisma.InputJsonValue },
    });
    await this.audit.record({ action: 'employee.imported', entity: 'EmployeeImport', entityId: id, meta: { imported } });
    return this.importDto(id);
  }

  async importErrorsCsv(id: string): Promise<string> {
    const imp = await this.prisma.employeeImport.findUnique({ where: { id } });
    if (!imp) throw notFound('Import');
    const errors = imp.rowErrors as unknown as ImportPreview['errors'];
    return ['s_no,field,message', ...errors.map((e) => [e.sNo ?? e.row, e.field ?? '', e.message].map(csvEscape).join(','))].join('\n');
  }

  private async ensureMaster(kind: 'department' | 'designation' | 'branch', name: string): Promise<string> {
    const m = this.prisma[kind] as unknown as {
      findFirst: (a: unknown) => Promise<{ id: string } | null>;
      create: (a: unknown) => Promise<{ id: string }>;
    };
    const found = await m.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (found) return found.id;
    const created = await m.create({ data: { name } });
    await this.audit.record({ action: 'master.created', entity: kind, entityId: created.id, meta: { name, via: 'import' } });
    return created.id;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
