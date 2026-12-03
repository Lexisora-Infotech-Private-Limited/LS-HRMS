import type { PresenceActivity, PresenceSelf, PresenceStatus } from '@lexisora/shared';

/** A desktop tracker counts as a session while its heartbeat (every minute) is this fresh. */
export const TRACKER_FRESH_MS = 3 * 60_000;
/** Interviews still marked Scheduled are only looked at this far back (they can be closed late). */
export const INTERVIEW_LOOKBACK_MS = 12 * 60 * 60_000;

/** Something that makes the automatic status Busy. */
export type BusyReason = { activity: PresenceActivity; until: Date | null };

export type PresenceInputs = {
  /** One entry per connected browser tab / app session of the user. */
  web: { idle: boolean }[];
  /** Live status of the user's freshest tracker heartbeat, or null when none is fresh. */
  tracker: string | null;
  /** In a comms-hub call or in a meeting right now (a call wins over a meeting). */
  busy: BusyReason | null;
  manual: PresenceStatus | null;
  manualUntil: Date | null;
  /** Punched in right now; null for someone who does not punch (no employee record / no attendance). */
  punchedIn?: boolean | null;
  now: Date;
};

export type ResolvedPresence = {
  /** What everyone else sees. */
  status: PresenceStatus;
  activity: PresenceActivity | null;
  activityUntil: string | null;
  self: PresenceSelf;
  connected: boolean;
};

/** The chosen status, unless its end time has passed. */
export function liveManual(manual: PresenceStatus | null, until: Date | null, now: Date): PresenceStatus | null {
  if (!manual) return null;
  return until && until.getTime() <= now.getTime() ? null : manual;
}

/** A call beats a meeting; of two meetings, the one that ends later. */
export function pickBusy(a: BusyReason | null, b: BusyReason | null): BusyReason | null {
  if (!a || !b) return a ?? b;
  if (a.activity !== b.activity) return a.activity === 'IN_A_CALL' ? a : b;
  return (a.until?.getTime() ?? Infinity) >= (b.until?.getTime() ?? Infinity) ? a : b;
}

/**
 * Teams-style availability:
 *  - "Appear offline" always shows Offline;
 *  - while signed in, a chosen status wins;
 *  - otherwise a call or a meeting shows Busy ("In a call" / "In a meeting"), a meeting even when not
 *    signed in (it is on the calendar);
 *  - otherwise Offline with no session, Available while any session is active, Away when all are idle.
 * A tracker that is WORKING counts as active; IDLE or BREAK counts as an idle session; OUT is no session.
 * Before all of that: someone who punches in shows as Offline while punched out (off duty).
 */
export function resolvePresence(i: PresenceInputs): ResolvedPresence {
  const tracker = i.tracker && i.tracker !== 'OUT' ? i.tracker : null;
  const connected = i.web.length > 0 || !!tracker;
  const active = i.web.some((s) => !s.idle) || tracker === 'WORKING';
  const auto: PresenceSelf['auto'] = i.busy ? 'BUSY' : !connected ? 'OFFLINE' : active ? 'AVAILABLE' : 'AWAY';
  const manual = liveManual(i.manual, i.manualUntil, i.now);
  if (i.punchedIn === false) {
    return {
      status: 'OFFLINE',
      activity: null,
      activityUntil: null,
      connected,
      self: { status: 'OFFLINE', manual, until: manual && i.manualUntil ? i.manualUntil.toISOString() : null, auto: 'OFFLINE', activity: null, activityUntil: null, punchedOut: true },
    };
  }
  const chosen = manual === 'OFFLINE' || (manual && connected) ? manual : null;
  const status: PresenceStatus = chosen ?? auto;
  const fromBusy = !chosen && !!i.busy;
  const activity = fromBusy ? i.busy!.activity : null;
  const activityUntil = fromBusy && i.busy!.until ? i.busy!.until.toISOString() : null;
  return {
    status,
    activity,
    activityUntil,
    connected,
    self: {
      status,
      manual,
      until: manual && i.manualUntil ? i.manualUntil.toISOString() : null,
      auto,
      activity: i.busy?.activity ?? null,
      activityUntil: i.busy?.until ? i.busy.until.toISOString() : null,
      punchedOut: false,
    },
  };
}
