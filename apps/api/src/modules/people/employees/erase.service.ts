import { Injectable, Logger } from '@nestjs/common';
import { DEFAULT_DELETED_ERASE_DAYS, type DeletedRetention, type EraseEmployeeResult } from '@lexisora/shared';
import { AuditService } from '../../../core/audit/audit.service';
import { getContext } from '../../../core/context/request-context';
import { conflict, notFound } from '../../../core/http/errors';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { SettingsService } from '../../../core/settings/settings.service';

export const DELETED_RETENTION_KEY = 'people.deletedEmployees';
const DAY_MS = 86_400_000;

/** Columns that hold an employee id (plain or array), e.g. employeeId, reviewerEmployeeId, managerId. */
const EMPLOYEE_REF = '(employeeids?|managerid|assigneeid|participantids)$';
/** Columns that hold a user id. These tables are cleaned up with the user, so they don't count as history. */
const USER_REF = '(userid|byid)$';
const USER_OWNED_TABLES = new Set(['User', 'RefreshToken', 'PasswordResetToken', 'Notification', 'AuditLog', 'Employee']);
/**
 * Rows made for every new employee (ID card, leave balances, welcome kit, notices / policies to read,
 * onboarding, uploads, mandatory course enrolments, the feed welcome post…). They are not history:
 * they go with the employee.
 */
const SETUP_REFS = new Set([
  'IdCard.employeeId',
  'IdCardCheck.employeeId',
  'VCardProfile.employeeId',
  'VCardShare.employeeId',
  'LeaveBalance.employeeId',
  'LeaveLedgerEntry.employeeId',
  'WelcomeKitIssue.employeeId',
  'NoticeRecipient.employeeId',
  'PolicyAck.employeeId',
  'Onboarding.employeeId',
  'EmployeeDocument.employeeId',
  'ShiftAssignment.employeeId',
  'Enrollment.employeeId',
  'Post.welcomeEmployeeId',
]);
/** Same for the login: membership of the company chat channels every new user joins (messages they sent are history). */
const USER_SETUP_REFS = new Set(['ChatMember.userId']);
const refKey = (c: RefColumn) => `${c.table}.${c.column}`;
const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

type RefColumn = { table: string; column: string; isArray: boolean };

/** When a deleted employee is erased for good. null = auto-erase is off. */
export function eraseOnDate(deletedAt: Date | null, days: number | null): Date | null {
  return deletedAt && days ? new Date(deletedAt.getTime() + days * DAY_MS) : null;
}

/**
 * Employees → Deleted → Erase, and the daily auto-erase N days after delete (N set per tenant).
 * No history anywhere → the employee (and their login) is removed. History (payslips, attendance,
 * tasks…) → the record is anonymised instead: personal data wiped, Emp ID and email freed, the row
 * kept as "Erased employee" so old payslips and reports still open.
 */
@Injectable()
export class EmployeeEraseService {
  private readonly log = new Logger('EmployeeErase');
  private refs: Promise<{ employee: RefColumn[]; user: RefColumn[]; setup: RefColumn[]; userSetup: RefColumn[] }> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  retention(): Promise<DeletedRetention> {
    return this.settings.get<DeletedRetention>(DELETED_RETENTION_KEY, { autoEraseDays: DEFAULT_DELETED_ERASE_DAYS });
  }

  async setRetention(v: DeletedRetention): Promise<DeletedRetention> {
    await this.settings.set(DELETED_RETENTION_KEY, v);
    await this.audit.record({ action: 'employee.eraseRetention', entity: 'Setting', entityId: DELETED_RETENTION_KEY, meta: v });
    return v;
  }

  /** Read once from the database itself, so new tables that point at employees are covered automatically. */
  private referenceColumns() {
    this.refs ??= (async () => {
      const rows = await this.prisma.raw.$queryRaw<{ table_name: string; column_name: string; data_type: string }[]>`
        SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = current_schema() AND (column_name ~* ${EMPLOYEE_REF} OR column_name ~* ${USER_REF})`;
      const all = rows.map((r) => ({ table: r.table_name, column: r.column_name, isArray: r.data_type === 'ARRAY' }));
      // Some "...ById" columns hold employee ids, others user ids: check both ids against both (ids are unique cuids).
      return {
        employee: all.filter((c) => !SETUP_REFS.has(refKey(c))),
        user: all.filter((c) => !USER_OWNED_TABLES.has(c.table) && !USER_SETUP_REFS.has(refKey(c))),
        setup: all.filter((c) => SETUP_REFS.has(refKey(c)) && !c.isArray),
        userSetup: all.filter((c) => USER_SETUP_REFS.has(refKey(c)) && !c.isArray),
      };
    })().catch((e) => {
      this.refs = null;
      throw e;
    });
    return this.refs;
  }

  private async referenced(cols: RefColumn[], id: string): Promise<string | null> {
    for (const c of cols) {
      const sql = c.isArray ? `SELECT 1 FROM ${qi(c.table)} WHERE $1 = ANY(${qi(c.column)}) LIMIT 1` : `SELECT 1 FROM ${qi(c.table)} WHERE ${qi(c.column)} = $1 LIMIT 1`;
      const hit = await this.prisma.raw.$queryRawUnsafe<unknown[]>(sql, id);
      if (hit.length) return `${c.table}.${c.column}`;
    }
    return null;
  }

  /** Where the employee (or their login) is still referenced; null = nothing, safe to remove the row. */
  async historyOf(employeeId: string, userId: string | null): Promise<string | null> {
    const refs = await this.referenceColumns();
    return (await this.referenced(refs.employee, employeeId)) ?? (userId ? await this.referenced(refs.user, userId) : null);
  }

  /** Erase one deleted employee. `by` is the person (or "Auto-erase") shown in the audit log. */
  async erase(id: string, by?: string): Promise<EraseEmployeeResult> {
    const e = await this.prisma.employee.findUnique({ where: { id } });
    if (!e || e.erasedAt) throw notFound('Employee');
    if (!e.deletedAt) throw conflict('Delete this employee first. Only records in the Deleted tab can be erased', 'NOT_DELETED');
    const history = await this.historyOf(e.id, e.userId);
    let mode: EraseEmployeeResult['mode'] = history ? 'ANONYMISED' : 'REMOVED';

    if (mode === 'REMOVED') {
      try {
        // Setup rows and the employee in one transaction: any link the scan missed rolls it all back.
        const { setup, userSetup } = await this.referenceColumns();
        await this.prisma.raw.$transaction(async (tx) => {
          for (const c of setup) await tx.$executeRawUnsafe(`DELETE FROM ${qi(c.table)} WHERE ${qi(c.column)} = $1`, e.id);
          if (e.userId) for (const c of userSetup) await tx.$executeRawUnsafe(`DELETE FROM ${qi(c.table)} WHERE ${qi(c.column)} = $1`, e.userId);
          await tx.$executeRawUnsafe(`DELETE FROM "Employee" WHERE id = $1 AND "tenantId" = $2`, e.id, e.tenantId);
        });
      } catch (err) {
        // A database link the scan didn't see: keep the row, anonymised.
        this.log.warn(`erase ${e.empCode}: row kept (${(err as Error).message.split('\n')[0]})`);
        mode = 'ANONYMISED';
      }
    }
    if (mode === 'ANONYMISED') await this.anonymise(e.id);
    if (e.userId) await this.eraseLogin(e.userId, mode === 'REMOVED');

    const meta = { empCode: e.empCode, mode, ...(history ? { keptFor: history } : {}) };
    const ctx = getContext();
    if (ctx?.userId) await this.audit.record({ action: 'employee.erased', entity: 'Employee', entityId: e.id, meta });
    else await this.audit.recordRaw(e.tenantId, { action: 'employee.erased', entity: 'Employee', entityId: e.id, actorName: by ?? 'Auto-erase', meta });
    return { ok: true, mode };
  }

  private async anonymise(id: string) {
    const now = new Date();
    await this.prisma.employee.update({
      where: { id },
      data: {
        empCode: `ERASED-${id}`,
        firstName: 'Erased',
        lastName: 'employee',
        fullName: 'Erased employee',
        officialEmail: `erased-${id}@erased.invalid`,
        personalEmail: null,
        phone: null,
        photoFileId: null,
        dateOfBirth: null,
        gender: null,
        bloodGroup: null,
        maritalStatus: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        panEnc: null,
        aadhaarEnc: null,
        aadhaarLast4: null,
        uan: null,
        esicNumber: null,
        bankAccountEnc: null,
        bankAccountLast4: null,
        bankIfsc: null,
        bankName: null,
        niNumberEnc: null,
        niNumberLast4: null,
        bankSortCode: null,
        tshirtSize: null,
        deleteReason: 'Erased',
        erasedAt: now,
      },
    });
    // ID proofs, certificates and other uploads go with the personal data.
    await this.prisma.employeeDocument.updateMany({ where: { employeeId: id, deletedAt: null }, data: { deletedAt: now } });
    // ID card and visiting card carry the name and photo.
    for (const t of ['IdCardCheck', 'IdCard', 'VCardShare', 'VCardProfile']) {
      await this.prisma.raw.$executeRawUnsafe(`DELETE FROM ${qi(t)} WHERE "employeeId" = $1`, id).catch((err: Error) => this.log.warn(`erase ${t}: ${err.message.split('\n')[0]}`));
    }
  }

  /** The login goes too: removed with the row, otherwise disabled with its email freed. */
  private async eraseLogin(userId: string, remove: boolean) {
    await this.prisma.raw.passwordResetToken.deleteMany({ where: { userId } });
    await this.prisma.raw.notification.deleteMany({ where: { userId } });
    if (remove) {
      try {
        await this.prisma.raw.user.delete({ where: { id: userId } });
        return;
      } catch (err) {
        this.log.warn(`erase login ${userId}: kept disabled (${(err as Error).message.split('\n')[0]})`);
      }
    }
    await this.prisma.raw.refreshToken.deleteMany({ where: { userId } });
    await this.prisma.raw.user.update({
      where: { id: userId },
      data: { email: `erased-${userId}@erased.invalid`, name: 'Erased user', passwordHash: null, status: 'DISABLED', inviteToken: null, inviteExpiresAt: null },
    });
  }

  /** Daily: erase records deleted more than `autoEraseDays` ago (current tenant). */
  async sweep(now = new Date()): Promise<number> {
    const { autoEraseDays } = await this.retention();
    if (!autoEraseDays) return 0;
    const due = await this.prisma.employee.findMany({
      where: { deletedAt: { lte: new Date(now.getTime() - autoEraseDays * DAY_MS) }, erasedAt: null },
      select: { id: true, empCode: true },
      take: 200,
    });
    let n = 0;
    for (const d of due) {
      try {
        await this.erase(d.id, `Auto-erase (${autoEraseDays} days after delete)`);
        n++;
      } catch (err) {
        this.log.error(`auto-erase ${d.empCode}: ${(err as Error).message}`);
      }
    }
    return n;
  }
}
