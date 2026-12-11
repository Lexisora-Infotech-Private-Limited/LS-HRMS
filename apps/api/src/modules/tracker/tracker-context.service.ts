import { Injectable } from '@nestjs/common';
import {
  MONITOR_ONLY_MESSAGE,
  trackerWorkDate,
  type TrackerMode,
  type TrackerPolicyResponse,
} from '@lexisora/shared';
import { PrismaService } from '../../core/prisma/prisma.service';
import { notFound } from '../../core/http/errors';
import { AttendanceService } from '../time/services/attendance.service';
import { PolicyService, toLocationRules } from '../time/services/policy.service';
import { IdleReasonsService } from '../time/services/idle-reasons.service';
import { dbDate, hhmm, policyVersion, trackerPunchMode } from './tracker.rules';

/** Defaults used when the time domain has not stored an AttendancePolicy row yet. */
const POLICY_DEFAULTS = {
  OFFICE: { biometricMandatory: true, allowWebPunch: false, allowDesktopPunch: false },
  REMOTE: { biometricMandatory: false, allowWebPunch: true, allowDesktopPunch: true },
} as const;

export type TrackerEmployee = {
  id: string;
  tenantId: string;
  userId: string | null;
  fullName: string;
  empCode: string;
  workMode: 'OFFICE' | 'REMOTE' | 'HYBRID';
  managerId: string | null;
  shiftId: string | null;
  workLocationId: string | null;
  status: string;
  screenshotIntervalOverrideMin: number | null;
};

/**
 * Resolves who the device belongs to and which rules apply: AttendancePolicy by audience
 * (OFFICE employees → OFFICE; REMOTE / HYBRID → REMOTE), shift, and the tracker mode
 * (PUNCH vs MONITOR_ONLY, audit G6 / D7).
 */
@Injectable()
export class TrackerContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: PolicyService,
    private readonly attendance: AttendanceService,
    private readonly idleReasons: IdleReasonsService,
  ) {}

  async employee(employeeId: string): Promise<TrackerEmployee> {
    const e = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, tenantId: true, userId: true, fullName: true, empCode: true, workMode: true, managerId: true, shiftId: true, workLocationId: true, status: true, screenshotIntervalOverrideMin: true },
    });
    if (!e) throw notFound('Employee');
    return e as TrackerEmployee;
  }

  async policyRow(audience: 'OFFICE' | 'REMOTE') {
    const row = await this.prisma.attendancePolicy.findFirst({ where: { audience } });
    const d = POLICY_DEFAULTS[audience];
    return {
      audience,
      biometricMandatory: row?.biometricMandatory ?? d.biometricMandatory,
      allowWebPunch: row?.allowWebPunch ?? d.allowWebPunch,
      allowDesktopPunch: row?.allowDesktopPunch ?? d.allowDesktopPunch,
      autoIdleEnabled: row?.autoIdleEnabled ?? true,
      autoIdleMinutes: row?.autoIdleMinutes ?? 5,
      screenshotsEnabled: row?.screenshotsEnabled ?? true,
      screenshotIntervalMinutes: row?.screenshotIntervalMinutes ?? 10,
      blurScreenshots: row?.blurScreenshots ?? false,
      deductIdleFromPayroll: row?.deductIdleFromPayroll ?? true,
      breakReminderMinutes: row?.breakReminderMinutes ?? 120,
      offlineRetentionDays: row?.offlineRetentionDays ?? 7,
      screenshotRetentionDays: row?.screenshotRetentionDays ?? 90,
      idleClaimApprover: row?.idleClaimApprover ?? 'MANAGER',
      updatedAt: row?.updatedAt ?? new Date('2026-09-01T00:00:00Z'),
    };
  }

  /** "Idle claims approved by" for this employee's policy column (OFFICE vs REMOTE / HYBRID). */
  async claimApproverFor(e: Pick<TrackerEmployee, 'workMode'>): Promise<string> {
    return (await this.policyRow(e.workMode === 'OFFICE' ? 'OFFICE' : 'REMOTE')).idleClaimApprover;
  }

  /**
   * The audience, policy and location the attendance service uses for this employee's punches on
   * the day of `now` (WFH override, HYBRID with a biometric IN, REMOTE → the remote location). The
   * tracker must decide exactly as the web punch does, or one allows what the other refuses.
   */
  private async resolved(e: TrackerEmployee, now: Date) {
    const lite = await this.policies.employee(e.id);
    if (!lite) throw notFound('Employee');
    const r = await this.attendance.resolve(lite, trackerWorkDate(now));
    return { audience: r.audience as 'OFFICE' | 'REMOTE', policy: r.policy, location: toLocationRules(r.location) };
  }

  async shiftFor(e: TrackerEmployee, dateKey: string) {
    const date = dbDate(dateKey);
    const asg = await this.prisma.shiftAssignment
      .findFirst({
        where: { employeeId: e.id, effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }] },
        orderBy: { effectiveFrom: 'desc' },
        include: { shift: true },
      })
      .catch(() => null);
    if (asg?.shift) return asg.shift;
    if (e.shiftId) {
      const s = await this.prisma.shift.findUnique({ where: { id: e.shiftId } });
      if (s) return s;
    }
    return this.prisma.shift.findFirst({ where: { isDefault: true } });
  }

  /**
   * PUNCH when a desktop punch would be accepted by the attendance service (same audience, policy and
   * location as the web punch: not biometric-mandatory, "Allow desktop app punch-in" on, location not
   * biometric-only); otherwise MONITOR_ONLY. A day that already has a biometric IN is MONITOR_ONLY too
   * (except for REMOTE staff). Office staff stay MONITOR_ONLY under the default office policy, but get
   * the Punch-in button once HR ticks "Allow desktop app punch-in" for office employees.
   */
  async modeFor(e: TrackerEmployee, now = new Date()): Promise<{ mode: TrackerMode; message: string | null }> {
    return (await this.modeAndAudience(e, now)).decision;
  }

  private async modeAndAudience(e: TrackerEmployee, now: Date) {
    const { audience, policy, location } = await this.resolved(e, now);
    const biometricToday =
      e.workMode !== 'REMOTE' &&
      !!(await this.prisma.attendancePunch
        .findFirst({ where: { employeeId: e.id, attendanceDate: dbDate(trackerWorkDate(now)), source: 'BIOMETRIC', status: 'ACCEPTED' }, select: { id: true } })
        .catch(() => null));
    return { audience, decision: trackerPunchMode({ audience, policy, location, biometricToday, officeMessage: MONITOR_ONLY_MESSAGE }) };
  }

  async policyFor(employeeId: string, now = new Date()): Promise<TrackerPolicyResponse> {
    const e = await this.employee(employeeId);
    const {
      audience,
      decision: { mode, message },
    } = await this.modeAndAudience(e, now);
    const p = await this.policyRow(audience);
    const shift = await this.shiftFor(e, trackerWorkDate(now));
    const intervalMin = e.screenshotIntervalOverrideMin ?? p.screenshotIntervalMinutes;
    const res: TrackerPolicyResponse = {
      idleThresholdMin: Math.min(60, Math.max(1, p.autoIdleMinutes)),
      screenshotIntervalMin: Math.min(60, Math.max(1, intervalMin)),
      screenshotsEnabled: p.screenshotsEnabled,
      blurScreenshots: p.blurScreenshots,
      offlineRetentionDays: Math.min(30, Math.max(1, p.offlineRetentionDays)),
      desktopPunchAllowed: mode === 'PUNCH',
      breakReminderMin: p.breakReminderMinutes,
      shiftStart: shift ? hhmm(shift.startMinute) : '09:30',
      shiftEnd: shift ? hhmm(shift.endMinute) : '18:30',
      mode,
      audience,
      autoIdleEnabled: p.autoIdleEnabled,
      deductIdleFromPayroll: p.deductIdleFromPayroll,
      screenshotRetentionDays: p.screenshotRetentionDays,
      idleClaimsAllowed: true,
      shiftName: shift?.name ?? null,
      breakAllowanceMin: shift?.breakMinutes ?? 60,
      modeMessage: message,
      punchExempt: await this.attendance.isPunchExempt(e.userId),
      // The idle popup's buttons for this employee's role (Admin › Idle reasons).
      idleReasons: await this.idleReasons.treeForUser(e.userId),
      updatedAt: p.updatedAt.toISOString(),
      serverTime: new Date().toISOString(),
    };
    // Trackers refetch the policy when this changes (heartbeat compares it). The policy row alone missed
    // shift edits, shift allocations and per-employee overrides, so it carries a fingerprint of everything sent.
    res.updatedAt = policyVersion(res, [p.updatedAt, shift?.updatedAt ?? null]);
    return res;
  }
}
