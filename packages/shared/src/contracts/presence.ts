import { z } from 'zod';

/**
 * Availability (Teams-style presence).
 *
 *   GET  /presence      → PresenceEntry[]   everyone in the company, as others see them
 *   GET  /presence/me   → PresenceSelf      my own status, including a chosen one and its end time
 *   PUT  /presence/me   presenceSetSchema   → PresenceSelf   choose a status (null = reset to automatic)
 *
 * Realtime (socket.io, the app's single connection):
 *   client → server  presence:state  { idle }       this tab's activity (sent on change and on connect)
 *   server → all     presence:update PresenceEntry  someone's status changed (whole company)
 *   server → me      presence:self   PresenceSelf   my status changed (every tab and device of mine)
 *
 * Automatic status (as in Teams):
 *   In a call      Busy while you are in a comms-hub call;
 *   In a meeting   Busy during a room booking you host or attend, or an interview you are on the
 *                  panel of (shown even when you are not signed in);
 *   Available      any session (browser tab or desktop tracker) is active;
 *   Away           all of them idle for PRESENCE_AWAY_AFTER_MS;
 *   Offline        no session.
 * A chosen status (Busy, Do not disturb, Be right back, Appear away, Appear offline, Available)
 * replaces it while you are signed in, until its end time or until you reset it.
 *
 * Attendance: an employee who punches in (attendance.self) shows as Offline while punched out,
 * whatever else is going on: punching in brings back the status above, punching out hides it.
 */
export const PRESENCE_STATUSES = ['AVAILABLE', 'BUSY', 'DO_NOT_DISTURB', 'BE_RIGHT_BACK', 'AWAY', 'OFFLINE'] as const;
export type PresenceStatus = (typeof PRESENCE_STATUSES)[number];

/** How a status reads next to a name. */
export const PRESENCE_LABELS: Record<PresenceStatus, string> = {
  AVAILABLE: 'Available',
  BUSY: 'Busy',
  DO_NOT_DISTURB: 'Do not disturb',
  BE_RIGHT_BACK: 'Be right back',
  AWAY: 'Away',
  OFFLINE: 'Offline',
};

/** How a status reads in the "set status" menu. */
export const PRESENCE_MENU_LABELS: Record<PresenceStatus, string> = {
  AVAILABLE: 'Available',
  BUSY: 'Busy',
  DO_NOT_DISTURB: 'Do not disturb',
  BE_RIGHT_BACK: 'Be right back',
  AWAY: 'Appear away',
  OFFLINE: 'Appear offline',
};

/** Why an automatic Busy: a call or a meeting. */
export const PRESENCE_ACTIVITIES = ['IN_A_CALL', 'IN_A_MEETING'] as const;
export type PresenceActivity = (typeof PRESENCE_ACTIVITIES)[number];
export const PRESENCE_ACTIVITY_LABELS: Record<PresenceActivity, string> = { IN_A_CALL: 'In a call', IN_A_MEETING: 'In a meeting' };

/** Colour family of the status dot. */
export const PRESENCE_TONES: Record<PresenceStatus, 'green' | 'red' | 'yellow' | 'grey'> = {
  AVAILABLE: 'green',
  BUSY: 'red',
  DO_NOT_DISTURB: 'red',
  BE_RIGHT_BACK: 'yellow',
  AWAY: 'yellow',
  OFFLINE: 'grey',
};

/** No input in any session for this long → Away. */
export const PRESENCE_AWAY_AFTER_MS = 5 * 60_000;
/** A chosen status can last at most this long. */
export const PRESENCE_MAX_DURATION_MS = 31 * 24 * 60 * 60_000;

export const PRESENCE_EVENTS = { state: 'presence:state', update: 'presence:update', self: 'presence:self' } as const;

export const presenceStateSchema = z.object({ idle: z.boolean() });
export type PresenceStateInput = z.infer<typeof presenceStateSchema>;

export const presenceSetSchema = z
  .object({
    /** null = reset to automatic. */
    status: z.enum(PRESENCE_STATUSES).nullable(),
    /** When the chosen status ends (ISO). null / missing = until I change it. */
    until: z.string().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.until) return;
    const t = Date.parse(v.until);
    if (Number.isNaN(t)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['until'], message: 'Choose a valid end time' });
    else if (t <= Date.now()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['until'], message: 'The end time must be in the future' });
    else if (t - Date.now() > PRESENCE_MAX_DURATION_MS) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['until'], message: 'A status can last at most 31 days' });
    if (v.status === null) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['until'], message: 'Reset has no duration' });
  });
export type PresenceSetInput = z.infer<typeof presenceSetSchema>;

/** Someone's status as everyone else sees it ("Appear offline" shows as Offline, with no last seen). */
export type PresenceEntry = {
  userId: string;
  employeeId: string | null;
  status: PresenceStatus;
  /** Set when the Busy is automatic: in a call or in a meeting. */
  activity: PresenceActivity | null;
  /** When that meeting ends (null for calls). */
  activityUntil: string | null;
  /** When they were last connected; null while online or when hidden. */
  lastSeenAt: string | null;
};

export type PresenceSelf = {
  /** What I appear as to others (Appear offline → OFFLINE). */
  status: PresenceStatus;
  /** The status I chose, or null when automatic. */
  manual: PresenceStatus | null;
  /** When my chosen status ends; null = until I change it. */
  until: string | null;
  /** What automatic status would show right now. */
  auto: 'AVAILABLE' | 'AWAY' | 'BUSY' | 'OFFLINE';
  /** Why automatic shows Busy (in a call / in a meeting), and until when. */
  activity: PresenceActivity | null;
  activityUntil: string | null;
  /** I punch in and am punched out right now: I show as Offline until I punch in. */
  punchedOut: boolean;
};
