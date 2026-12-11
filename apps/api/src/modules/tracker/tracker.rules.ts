/**
 * Pure business rules for tracker ingest (no Nest / Prisma). Unit-tested in tracker.rules.spec.ts.
 * Shared device/server formulas (summaries, validation, idle mapping) live in
 * packages/shared/src/tracker.ts and are re-exported here for the services.
 */
import {
  SKEW_CORRECT_THRESHOLD_SEC,
  estimateSkewSeconds,
  resolveSegmentKind,
  summarizeSegments,
  validateSegments,
  type IdleResolution,
  type SegmentKind,
  type TrackerEvent,
  type TrackerTimelineBlock,
} from '@lexisora/shared';
import { createHash } from 'node:crypto';
import { desktopPunchAllowed, type Audience, type LocationRules, type PolicyRules } from '../time/lib/policy';

export { estimateSkewSeconds, resolveSegmentKind, summarizeSegments, validateSegments, SKEW_CORRECT_THRESHOLD_SEC };

/**
 * Policy version the tracker compares (TrackerPolicyResponse.updatedAt): the latest edit time of its
 * sources plus a fingerprint of every value sent, so a shift edit, a new shift allocation, a screenshot
 * override or a mode change all make paired trackers refetch. serverTime / updatedAt are left out.
 */
export function policyVersion(policy: object, editedAt: (Date | null)[]): string {
  const { serverTime: _t, updatedAt: _u, ...values } = policy as Record<string, unknown>;
  const latest = Math.max(0, ...editedAt.map((d) => d?.getTime() ?? 0));
  const sorted = Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
  const hash = createHash('sha1').update(JSON.stringify(sorted)).digest('hex').slice(0, 10);
  return `${new Date(latest).toISOString()}#${hash}`;
}

// ── alerts to the employee's head (reporting manager / team lead) ───────────
/** Minutes before a punched-in employee's silent tracker / open idle span is reported. */
export const TRACKER_ALERT_MINUTES = { offline: 15, idle: 30 } as const;

/**
 * Punched in but the tracker has sent nothing for `minutes` (closed, PC asleep, no network, never
 * started): returns since when (the later of punch-in and the last signal), else null.
 */
export function offlineSince(p: { sessionStart: Date; lastSeenAt: Date | null; now: Date; minutes?: number }): Date | null {
  const since = p.lastSeenAt && p.lastSeenAt > p.sessionStart ? p.lastSeenAt : p.sessionStart;
  return p.now.getTime() - since.getTime() >= (p.minutes ?? TRACKER_ALERT_MINUTES.offline) * 60_000 ? since : null;
}

/** An idle span still open (last idle event is IDLE_START) for `minutes` or more. */
export function idleTooLong(last: { type: string; at: Date } | null, now: Date, minutes: number = TRACKER_ALERT_MINUTES.idle): boolean {
  return !!last && last.type === 'IDLE_START' && now.getTime() - last.at.getTime() >= minutes * 60_000;
}

/**
 * Today's break so far (finished breaks the server has + the one running now) against the shift's
 * allowance: the seconds over it, or 0.
 */
export function breakOverSeconds(p: { syncedBreakSec: number; runningSince: Date | null; now: Date; allowanceMin: number }): number {
  const running = p.runningSince ? Math.max(0, (p.now.getTime() - p.runningSince.getTime()) / 1000) : 0;
  return Math.max(0, Math.round(p.syncedBreakSec + running - p.allowanceMin * 60));
}

/** "1h 05m" / "25m" */
export function shortMinutes(sec: number): string {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

type Span = { startAt: Date; endAt: Date };

/**
 * Seconds of closed punched-in sessions not covered by any tracker segment (work, break or idle).
 * Sessions attendance doesn't count (auto-closed, not desktop) are skipped, as in computeDay.
 */
export function untrackedSessionSeconds(sessions: { startedAt: Date; endedAt: Date | null; autoClosed?: boolean; source: string }[], segments: Span[]): number {
  const segs = segments.map((s) => [s.startAt.getTime(), s.endAt.getTime()] as const).sort((a, b) => a[0] - b[0]);
  let total = 0;
  for (const s of sessions) {
    if (!s.endedAt || (s.autoClosed && s.source !== 'DESKTOP')) continue;
    const from = s.startedAt.getTime();
    const to = s.endedAt.getTime();
    if (to <= from) continue;
    let covered = 0;
    let cursor = from;
    for (const [a, b] of segs) {
      const lo = Math.max(a, cursor);
      const hi = Math.min(b, to);
      if (hi > lo) {
        covered += hi - lo;
        cursor = hi;
      }
    }
    total += to - from - covered;
  }
  return Math.max(0, Math.round(total / 1000));
}

/**
 * Tracker mode from the same audience / policy / location the attendance service resolves for a
 * punch, so the Punch-in button shows exactly when a desktop punch would be accepted.
 */
export function trackerPunchMode(p: {
  audience: Audience;
  policy: PolicyRules;
  location: LocationRules | null;
  /** A biometric IN today (office / hybrid staff): the tracker follows the biometric session. */
  biometricToday: boolean;
  officeMessage: string;
}): { mode: 'PUNCH' | 'MONITOR_ONLY'; message: string | null } {
  if (p.biometricToday) return { mode: 'MONITOR_ONLY', message: 'You punched in with biometric at the office today. The tracker records activity only.' };
  if (desktopPunchAllowed(p.policy, p.location)) return { mode: 'PUNCH', message: null };
  if (p.audience === 'OFFICE' || p.location?.punchMode === 'BIOMETRIC_ONLY') return { mode: 'MONITOR_ONLY', message: p.officeMessage };
  return {
    mode: 'MONITOR_ONLY',
    message: p.policy.allowWebPunch
      ? 'Desktop punch-in is turned off in your attendance policy. Punch in on the web portal; the tracker records activity after that.'
      : 'Desktop punch-in is turned off in your attendance policy. The tracker records activity after you punch in.',
  };
}

/** Split items into ones not seen before and duplicates (already stored, or repeated in the batch). */
export function partitionByClientId<T extends { clientId: string }>(items: T[], existing: Iterable<string>) {
  const seen = new Set(existing);
  const fresh: T[] = [];
  let duplicates = 0;
  for (const it of items) {
    if (seen.has(it.clientId)) duplicates++;
    else {
      seen.add(it.clientId);
      fresh.push(it);
    }
  }
  return { fresh, duplicates };
}

/**
 * Device times are corrected only when the skew exceeds the threshold (5 min); small NTP-level
 * drift is ignored so a punch stays where the user saw it.
 */
export function correctedInstant(iso: string, skewSec: number, threshold = SKEW_CORRECT_THRESHOLD_SEC): Date {
  const t = Date.parse(iso);
  return new Date(Math.abs(skewSec) > threshold ? t - skewSec * 1000 : t);
}

export function isSkewFlagged(skewSec: number, threshold = SKEW_CORRECT_THRESHOLD_SEC) {
  return Math.abs(skewSec) > threshold;
}

/**
 * Finds the user's answer to the idle dialog for an IDLE segment: an IDLE_RESOLVED event whose
 * idleFrom matches the segment start (± 2 s). Explicit segment.resolution wins.
 */
export function matchIdleResolution(
  seg: { startedAt: string; resolution?: IdleResolution },
  events: Pick<TrackerEvent, 'type' | 'idleFrom' | 'resolution'>[],
): IdleResolution | undefined {
  if (seg.resolution) return seg.resolution;
  const s = Date.parse(seg.startedAt);
  const ev = events.find((e) => e.type === 'IDLE_RESOLVED' && e.idleFrom && e.resolution && Math.abs(Date.parse(e.idleFrom) - s) <= 2000);
  return ev?.resolution;
}

/**
 * Idle-claim reviewer, by the attendance policy's "Idle claims approved by" (`mode`):
 * - MANAGER: the reporting manager / team lead.
 * - PROJECT_LEAD: the project lead of the task's project; for internal/standing tasks, tasks without a
 *   project, or when the lead is the claimant themself, the reporting manager.
 * - HR: nobody in particular (null) → the HR team decides.
 * Never the claimant. null (no manager, e.g. the CEO) → the HR team decides.
 */
export function pickClaimReviewer(input: {
  employeeId: string;
  projectLeadId?: string | null;
  projectIsInternal?: boolean;
  managerId?: string | null;
  mode?: 'MANAGER' | 'PROJECT_LEAD' | 'HR' | string | null;
}): string | null {
  const { employeeId, projectLeadId, projectIsInternal, managerId } = input;
  const mode = input.mode ?? 'PROJECT_LEAD';
  if (mode === 'HR') return null;
  if (mode === 'PROJECT_LEAD' && projectLeadId && !projectIsInternal && projectLeadId !== employeeId) return projectLeadId;
  if (managerId && managerId !== employeeId) return managerId;
  return null;
}

type SegLike = {
  kind: SegmentKind | string;
  idleResolution?: string | null;
  claimStatus?: string | null;
  startAt: Date;
  endAt: Date;
  taskId: string | null;
};

/** Timeline block kind for a stored segment (approved claims show as work). */
export function displayKind(s: Pick<SegLike, 'kind' | 'idleResolution' | 'claimStatus'>): 'WORK' | 'BREAK' | 'IDLE' {
  if (s.kind === 'WORK') return 'WORK';
  if (s.kind === 'BREAK') return 'BREAK';
  if (s.idleResolution === 'AS_BREAK') return 'BREAK';
  if (s.kind === 'IDLE_WORK' && s.claimStatus === 'APPROVED') return 'WORK';
  return 'IDLE';
}

/** Compacts segments into contiguous timeline blocks (merging same kind + task with ≤ 60 s gaps). */
export function buildTimeline(segments: SegLike[], keyOf: (taskId: string | null) => string | null): TrackerTimelineBlock[] {
  const sorted = [...segments].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const out: (TrackerTimelineBlock & { _s: number; _e: number })[] = [];
  for (const s of sorted) {
    const kind = displayKind(s);
    const taskKey = kind === 'WORK' ? keyOf(s.taskId) : null;
    const last = out[out.length - 1];
    if (last && last.kind === kind && last.taskKey === taskKey && s.startAt.getTime() - last._e <= 60_000) {
      last._e = Math.max(last._e, s.endAt.getTime());
      last.endAt = new Date(last._e).toISOString();
    } else {
      out.push({ kind, taskKey, startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString(), _s: s.startAt.getTime(), _e: s.endAt.getTime() });
    }
  }
  return out.map(({ _s, _e, ...b }) => b);
}

/**
 * Gaps in tracking while the employee was punched in: spans inside a work session not covered
 * by any segment, longer than `minGapSec` (default 15 min). Sessions without an end use `now`.
 */
export function findTrackingGaps(
  segments: { startAt: Date; endAt: Date }[],
  sessions: { startedAt: Date; endedAt: Date | null }[],
  opts: { now: Date; minGapSec?: number },
): { from: Date; to: Date; seconds: number }[] {
  const min = (opts.minGapSec ?? 900) * 1000;
  const segs = [...segments].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  if (!segs.length) return [];
  const gaps: { from: Date; to: Date; seconds: number }[] = [];
  for (const ses of sessions) {
    const sStart = ses.startedAt.getTime();
    // an open session only counts up to the last tracked instant (the device may not have synced yet)
    const lastSeg = segs[segs.length - 1]!.endAt.getTime();
    const sEnd = ses.endedAt ? ses.endedAt.getTime() : Math.min(opts.now.getTime(), lastSeg);
    const inside = segs.filter((g) => g.endAt.getTime() > sStart && g.startAt.getTime() < sEnd);
    if (!inside.length) continue; // device not used in this session (e.g. biometric day without tracker)
    let cursor = Math.max(sStart, inside[0]!.startAt.getTime());
    for (const g of inside) {
      const gs = Math.max(g.startAt.getTime(), sStart);
      if (gs - cursor >= min) gaps.push({ from: new Date(cursor), to: new Date(gs), seconds: Math.round((gs - cursor) / 1000) });
      cursor = Math.max(cursor, Math.min(g.endAt.getTime(), sEnd));
    }
    if (ses.endedAt && sEnd - cursor >= min) gaps.push({ from: new Date(cursor), to: new Date(sEnd), seconds: Math.round((sEnd - cursor) / 1000) });
  }
  return gaps;
}

/** Expected vs actual screenshots — flag when ≥ 3 are missing (T4/T8). */
export function missingScreenshots(workedSec: number, intervalMin: number, actual: number): number {
  if (intervalMin <= 0) return 0;
  const expected = Math.floor(workedSec / (intervalMin * 60));
  return Math.max(0, expected - actual);
}

/** Monday (YYYY-MM-DD) of the ISO week containing the date key. */
export function weekStartOf(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

export function addDays(dateKey: string, n: number): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** @db.Date value for an IST date key (UTC midnight of that date). */
export type LiveState = { status: 'OUT' | 'WORKING' | 'BREAK' | 'IDLE' | null; taskId: string | null };

/**
 * A device's live state (what the task board shows as Running / Paused) after a batch of its events,
 * in the order the device produced them. A task switch changes the task only (it can happen on a
 * break); a resume is left to the next heartbeat, since the PC may have woken to the lock screen.
 */
export function foldLiveState(start: LiveState, events: readonly { type: string; taskId?: string | null }[]): LiveState {
  let { status, taskId } = start;
  for (const e of events) {
    switch (e.type) {
      case 'TASK_SWITCH':
        taskId = e.taskId ?? null;
        if (status !== 'BREAK') status = 'WORKING';
        break;
      case 'PUNCH_IN':
      case 'BREAK_END':
      case 'IDLE_RESOLVED':
      case 'UNLOCK':
        status = 'WORKING';
        if (e.taskId !== undefined) taskId = e.taskId ?? null;
        break;
      case 'BREAK_START':
        status = 'BREAK';
        break;
      case 'IDLE_START':
      case 'LOCK':
      case 'SUSPEND':
        status = 'IDLE';
        break;
      case 'PUNCH_OUT':
      case 'APP_QUIT':
        status = 'OUT';
        break;
      default:
        break;
    }
  }
  return { status, taskId };
}

export const dbDate = (key: string) => new Date(`${key}T00:00:00.000Z`);
export const dateKeyOf = (d: Date) => d.toISOString().slice(0, 10);

/** "09:30" from minutes after midnight. */
export const hhmm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Compare dotted versions ("1.4.2" < "1.4.10"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Wrong pairing codes allowed per user per window before lookups are blocked. */
export const PAIR_MAX_WRONG = 5;
export const PAIR_WINDOW_MIN = 15;
export const PAIR_CODE_TTL_MIN = 10;
export const PAIR_SESSION_TTL_MIN = 15;
export const MAX_ACTIVE_DEVICES = 2;

export function isRateLimited(wrongAttemptsInWindow: number, max = PAIR_MAX_WRONG) {
  return wrongAttemptsInWindow >= max;
}
