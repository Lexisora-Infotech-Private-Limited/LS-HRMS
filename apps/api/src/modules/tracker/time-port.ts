import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { AwayBreakResult, TrackerAttendanceClock } from '@lexisora/shared';
import { AppError } from '../../core/http/errors';
import { AttendanceService } from '../time/services/attendance.service';

export type PunchCall = {
  employeeId: string;
  direction: 'IN' | 'OUT';
  source: 'DESKTOP';
  at?: Date;
  deviceId?: string;
  clientEventId?: string | null;
};

type AttendanceLike = {
  punch(input: PunchCall & Record<string, unknown>): Promise<unknown>;
  attendanceClock(employeeId: string): Promise<TrackerAttendanceClock>;
  workEndToday(employeeId: string): Promise<string | null>;
  workDayToday?(employeeId: string): Promise<{ punchOutBy: string | null; requiredSeconds: number | null }>;
  startAwayBreak(employeeId: string, from: 'WEB' | 'DESKTOP'): Promise<AwayBreakResult>;
  endAwayBreak(employeeId: string, at?: Date, opts?: { minAgeMs?: number; keepIfTrackerBreak?: boolean }): Promise<AwayBreakResult>;
};

/**
 * Port onto the time domain's exported AttendanceService.punch (ARCHITECTURE §5: TrackerModule
 * imports TimeModule). Resolved lazily (non-strict) so the tracker boots even while the time
 * module is still wiring its providers; a missing service surfaces as a 503 on punch only.
 */
@Injectable()
export class TimePort {
  private readonly log = new Logger('TrackerTimePort');
  private svc?: AttendanceLike | null;

  constructor(private readonly moduleRef: ModuleRef) {}

  private resolve(): AttendanceLike | null {
    if (this.svc) return this.svc;
    try {
      const s = this.moduleRef.get(AttendanceService, { strict: false }) as unknown as AttendanceLike | undefined;
      if (s && typeof s.punch === 'function') return (this.svc = s);
    } catch {
      /* not registered (yet) */
    }
    try {
      // fallback: look the provider up by name (e.g. if the class was re-exported elsewhere)
      const container = (this.moduleRef as any).container;
      for (const mod of container?.getModules?.().values?.() ?? []) {
        for (const [token, wrapper] of mod.providers ?? []) {
          const name = typeof token === 'function' ? token.name : String(token);
          if (name === 'AttendanceService' && wrapper?.instance && typeof wrapper.instance.punch === 'function') {
            return (this.svc = wrapper.instance as AttendanceLike);
          }
        }
      }
    } catch (e) {
      this.log.warn(`AttendanceService lookup failed: ${(e as Error).message}`);
    }
    return null;
  }

  async punch(input: PunchCall): Promise<unknown> {
    const svc = this.resolve();
    if (!svc) throw new AppError(503, 'ATTENDANCE_UNAVAILABLE', 'Attendance service is not available. Try again shortly.');
    return svc.punch(input);
  }

  /** The web's worked clock (null when attendance isn't available: the tracker falls back to its own). */
  async clock(employeeId: string): Promise<TrackerAttendanceClock | null> {
    const svc = this.resolve();
    if (!svc?.attendanceClock) return null;
    return svc.attendanceClock(employeeId).catch((e) => {
      this.log.warn(`clock: ${(e as Error).message}`);
      return null;
    });
  }

  /** Today's work end for the early punch-out prompt (undefined when attendance isn't available). */
  async workEndToday(employeeId: string): Promise<string | null | undefined> {
    const svc = this.resolve();
    if (!svc?.workEndToday) return undefined;
    return svc.workEndToday(employeeId).catch(() => undefined);
  }

  /** Today's work end + the worked seconds that complete the shift ({} when attendance isn't available). */
  async workDayToday(employeeId: string): Promise<{ punchOutBy?: string | null; requiredSeconds?: number | null }> {
    const svc = this.resolve();
    if (svc?.workDayToday) return svc.workDayToday(employeeId).catch(() => ({}));
    const punchOutBy = await this.workEndToday(employeeId);
    return punchOutBy === undefined ? {} : { punchOutBy };
  }

  /** Signed out of the tracker while punched in: on break until back. */
  async startAwayBreak(employeeId: string): Promise<AwayBreakResult | null> {
    const svc = this.resolve();
    return svc?.startAwayBreak ? svc.startAwayBreak(employeeId, 'DESKTOP') : null;
  }

  /** The tracker is working again / ended its break: a sign-out break ends. */
  async endAwayBreak(employeeId: string, at?: Date, opts?: { minAgeMs?: number; keepIfTrackerBreak?: boolean }): Promise<void> {
    const svc = this.resolve();
    if (svc?.endAwayBreak) await svc.endAwayBreak(employeeId, at, opts).catch((e) => this.log.warn(`away end: ${(e as Error).message}`));
  }
}
