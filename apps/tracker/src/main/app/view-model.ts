import { DEFAULT_IDLE_REASONS, idleReasonResolution, type IdleReasonNode, type TrackerPolicyResponse, type TrackerTask, type TrackerToday } from '@lexisora/shared';
import { clock, hm, istMinuteOfDay, parseHHMM, relativeInput, shortDate } from '@tracker-shared/format';
import type { EngineStatus, IdleCauseView, IdleDialogView, IdleReasonView, Prefs, SettingsRow, ShiftDoneView, ShutdownAskView, StartPromptView, TaskRow, Tone, TrackingMode } from '@tracker-shared/ipc';

/**
 * Pure copy + view-model helpers (wireframe docs/wireframes/desktop-tracker.html and
 * spec-tracker T1–T7, with the COVERAGE-AUDIT copy fixes). Unit-tested; no electron here.
 */

export {
  FOOTER_NOTE,
  PAIR_HELP,
  SCREENSHOT_AUDIENCE,
  HR_POLICY_FOOTNOTE,
  WEEK_SUBMITTED_HINT,
  MONITOR_ONLY_NOTE as MONITOR_ONLY_MESSAGE,
} from '@tracker-shared/copy';
export const DEFAULT_PERMISSIONS = ['activity monitor', 'screen capture'];

export type DotState = 'WORKING' | 'IDLE' | 'BREAK' | 'OUT';

export function statusView(status: EngineStatus, idle: boolean): { label: string; tone: Tone; dot: DotState } {
  if (status === 'WORKING') return idle ? { label: 'Idle', tone: 'tag-accent', dot: 'IDLE' } : { label: 'Working', tone: 'tag-accent', dot: 'WORKING' };
  if (status === 'BREAK') return { label: 'On break', tone: 'tag-outline', dot: 'BREAK' };
  return { label: 'Not punched in', tone: 'tag-neutral', dot: 'OUT' };
}

export function shiftLabel(policy: Pick<TrackerPolicyResponse, 'shiftStart' | 'shiftEnd'> | null): string {
  if (!policy || parseHHMM(policy.shiftStart) === null || parseHHMM(policy.shiftEnd) === null) return 'No shift assigned';
  return `Shift ${policy.shiftStart} – ${policy.shiftEnd}`;
}

/** "Not now" on the start pop-up keeps it away this long after a wake / unlock. */
export const START_PROMPT_SNOOZE_MS = 30 * 60_000;

/**
 * Whether to show the "Start your day?" pop-up. At PC start-up: whenever not punched in. On wake /
 * unlock: only for punch-mode staff who haven't worked yet today, and not within 30 min of "Not now".
 */
export function shouldOfferStart(p: {
  reason: 'BOOT' | 'WAKE';
  status: EngineStatus;
  mode: TrackingMode;
  prompting: boolean;
  punchQueued: boolean;
  workedTodaySec: number;
  dismissedAt: number | null;
  now: number;
}): boolean {
  if (p.status !== 'OUT' || p.prompting || p.punchQueued) return false;
  if (p.reason === 'BOOT') return true;
  if (p.mode !== 'PUNCH' || p.workedTodaySec >= 60) return false;
  return p.dismissedAt === null || p.now - p.dismissedAt >= START_PROMPT_SNOOZE_MS;
}

export function startPromptView(p: { mode: TrackingMode; shiftLabel: string; blocked: string | null; workedTodaySec: number }): StartPromptView {
  if (p.mode !== 'PUNCH') {
    return {
      title: 'Lexisora Tracker is running',
      body: `${p.shiftLabel}. Punch in on the biometric device when you reach the office; tracking starts on its own.`,
      canPunch: false,
      blocked: null,
    };
  }
  const again = p.workedTodaySec >= 60;
  return {
    title: again ? 'Back at work?' : 'Start your day?',
    body: `${p.shiftLabel}. ${again ? `You've worked ${hm(p.workedTodaySec)} today. Punch in again to continue tracking.` : 'Punch in to start tracking your work time.'}`,
    canPunch: true,
    blocked: p.blocked,
  };
}

/**
 * "Your shift time is complete" — once a day, when today's worked time reaches the shift's required
 * time (server: shift − break, half on a half-day leave; null/absent = nothing due, no pop-up).
 */
export function shouldAskShiftDone(p: {
  status: EngineStatus;
  prompting: boolean;
  workedSec: number;
  requiredSec: number | null | undefined;
  askedDay: string | null | undefined;
  today: string;
}): boolean {
  if (p.status !== 'WORKING' || p.prompting || !p.requiredSec || p.requiredSec <= 0) return false;
  return p.askedDay !== p.today && p.workedSec >= p.requiredSec;
}

export function shiftDoneView(p: { workedSec: number; shiftLabel: string; canPunch: boolean }): ShiftDoneView {
  const shift = p.shiftLabel === 'No shift assigned' ? 'your shift' : `your shift (${p.shiftLabel.replace(/^Shift /, '')})`;
  return {
    title: 'Your shift time is complete',
    body: p.canPunch
      ? `You've worked ${hm(p.workedSec)} today and completed ${shift}. Do you want to continue working, or punch out now? If you continue, your time keeps being tracked.`
      : `You've worked ${hm(p.workedSec)} today and completed ${shift}. Punch out on the biometric device when you leave; until then your time keeps being tracked.`,
    canPunch: p.canPunch,
  };
}

/** What Windows' "This app is preventing shutdown" screen shows (the main window title) while a shutdown is held. */
export const SHUTDOWN_HOLD_TITLE = "You haven't punched out · punch out or take a break in Lexisora Tracker first";

/**
 * Hold a Windows shutdown / restart / sign-out while still punched in and working (people forget to
 * punch out). Not on a break (that was a choice), not for biometric sessions (they punch out at the
 * sensor) and never for a critical shutdown (Windows doesn't wait for those).
 */
export function shouldHoldShutdown(p: { status: EngineStatus; mode: TrackingMode; attached: boolean; reasons: string[] }): boolean {
  if (p.status !== 'WORKING' || p.reasons.includes('critical')) return false;
  return !(p.mode === 'MONITOR_ONLY' && p.attached);
}

export function shutdownAskView(p: { logoff: boolean; workedSec: number }): ShutdownAskView {
  const what = p.logoff ? 'sign you out of Windows' : 'shut down or restart';
  return {
    title: "You haven't punched out",
    body: `Your PC is trying to ${what}, but you are still punched in (${hm(p.workedSec)} worked today). If you're done for the day, punch out. If you'll be back, take a break. Then ${p.logoff ? 'sign out' : 'shut down'} again.`,
    again: p.logoff ? 'sign out' : 'shut down',
  };
}

export function punchHelper(policy: Pick<TrackerPolicyResponse, 'screenshotsEnabled' | 'screenshotIntervalMin'> | null): string {
  if (policy && !policy.screenshotsEnabled) return 'Punch in starts activity tracking.';
  return `Punch in starts activity tracking and ${policy?.screenshotIntervalMin ?? 10}-minute screenshots.`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Idle dialog copy (spec T3 §1): threshold title for no-input, "from … to …" variants for lock / sleep / app gaps. */
export function idleDialog(
  cause: IdleCauseView,
  since: number,
  until: number | null,
  thresholdMin: number,
  claimsAllowed: boolean,
  reasons: IdleReasonNode[] | null | undefined = DEFAULT_IDLE_REASONS,
): IdleDialogView {
  const from = clock(since);
  const to = until !== null ? clock(until) : null;
  const paused = 'Idle time is paused from your worked hours until you choose.';
  let title: string;
  let body: string;
  if (cause === 'LOCK') {
    title = `Your PC was locked from ${from} to ${to ?? 'now'}`;
    body = `The screen was locked. ${paused}`;
  } else if (cause === 'SUSPEND') {
    title = `Your PC was asleep from ${from} to ${to ?? 'now'}`;
    body = `The PC was asleep. ${paused}`;
  } else if (cause === 'APP_NOT_RUNNING') {
    title = `Tracker wasn't running from ${from} to ${to ?? 'now'}`;
    body = `The tracker was closed while you were punched in. ${paused}`;
  } else {
    title = `You've been idle for ${plural(Math.max(1, thresholdMin), 'minute')}`;
    body = `No keyboard or mouse input since ${from}. ${paused}`;
  }
  return { cause, title, body, since: from, until: to, claimsAllowed, reasons: idleReasonViews(reasons?.length ? reasons : DEFAULT_IDLE_REASONS, claimsAllowed) };
}

/**
 * The popup's buttons from the policy (Admin › Idle reasons). With idle claims turned off, options that
 * count as active time are left out and "Mark as idle & resume" (deducted) is offered instead.
 */
export function idleReasonViews(nodes: IdleReasonNode[], claimsAllowed: boolean): IdleReasonView[] {
  const leaf = (n: IdleReasonNode): IdleReasonView | null =>
    !claimsAllowed && n.kind === 'WORK' ? null : { id: n.id, label: n.label, resolution: idleReasonResolution(n.kind), note: n.note, pickCoworker: n.pickCoworker };
  const out: IdleReasonView[] = [];
  for (const n of nodes) {
    if (n.kind === 'GROUP') {
      const children = (n.children ?? []).map(leaf).filter((x): x is IdleReasonView => !!x);
      if (children.length) out.push({ id: n.id, label: n.label, note: 'NONE', pickCoworker: false, children });
    } else {
      const v = leaf(n);
      if (v) out.push(v);
    }
  }
  if (!claimsAllowed) out.push({ id: 'mark-idle', label: 'Mark as idle & resume', resolution: 'IDLE', note: 'NONE', pickCoworker: false });
  return out;
}

/**
 * The web's worked clock (AttendanceToday / TrackerToday.clock) at local time `now`:
 * workedSecondsClosed − deductedSeconds + whole seconds since the open punch-in (until breakSince).
 * `offsetMs` = server − local clock. Both apps use this formula, so they show the same second.
 */
export function attendanceClockSeconds(
  c: { workedSecondsClosed: number; deductedSeconds: number; openSessionStart: string | null; breakSince: string | null },
  now: number,
  offsetMs: number,
): number | null {
  const open = c.openSessionStart ? Date.parse(c.openSessionStart) : NaN;
  if (!Number.isFinite(open)) return null;
  const serverNow = now + offsetMs;
  const brk = c.breakSince ? Date.parse(c.breakSince) : NaN;
  const end = Number.isFinite(brk) ? Math.min(serverNow, brk) : serverNow;
  return Math.max(0, c.workedSecondsClosed - c.deductedSeconds + Math.max(0, Math.floor((end - open) / 1000)));
}

/** This device's view of the session for `deviceClockSeconds` (local ms). */
export type DeviceClockState = {
  status: 'OUT' | 'WORKING' | 'BREAK';
  /** Break + idle seconds in segments the server's numbers don't have yet (queued, or synced after the last refresh). */
  unsyncedDeductedSec: number;
  /** Latest end of such a local break segment (it ended here; the server may still say "on break"). */
  localBreakEndAt: number | null;
  /** Start of the break running here now. */
  openBreakAt: number | null;
  /** The unsynced break / idle segments themselves (local ms); without them all of it is taken to lie inside the break that ended here. */
  unsyncedSpans?: readonly { from: number; to: number }[];
  /** When this device last punched out (local ms) — it may not have reached the server yet (offline). */
  localOutAt?: number | null;
  /** Punches made here that the server doesn't have yet (queued while offline), local ms. */
  queuedPunches?: readonly { direction: 'IN' | 'OUT'; at: number }[];
};

/**
 * The web's clock (attendanceClockSeconds) as this device shows it, always while the server has an open
 * session, so web and tracker show the same number: the server's numbers plus what only this device
 * knows yet — a break it started or ended (paused / resumed at once), break and idle not synced yet.
 * Once those sync, the web shows exactly the same.
 */
export function deviceClockSeconds(
  c: { workedSecondsClosed: number; deductedSeconds: number; openSessionStart: string | null; breakSince: string | null },
  now: number,
  offsetMs: number,
  d: DeviceClockState,
): number | null {
  const iso = (localMs: number) => new Date(localMs + offsetMs).toISOString();
  // Punched out here after the session the server last reported began (offline: the punch is still
  // queued, or synced but not refreshed yet): that session is over. Stop it at that punch-out instead of
  // counting on from old data, and add only the time punched in here since then — never the gaps.
  const open = c.openSessionStart ? Date.parse(c.openSessionStart) : NaN;
  const punches = [...(d.queuedPunches ?? [])].filter((p) => p.at + offsetMs > open).sort((a, b) => a.at - b.at);
  const firstOut = punches.find((p) => p.direction === 'OUT')?.at ?? (d.status === 'OUT' ? (d.localOutAt ?? null) : null);
  if (firstOut != null && Number.isFinite(open) && firstOut + offsetMs > open) {
    const brk = c.breakSince ? Date.parse(c.breakSince) : NaN;
    const stop = Number.isFinite(brk) && brk < firstOut + offsetMs ? c.breakSince : iso(firstOut);
    const base = attendanceClockSeconds({ ...c, deductedSeconds: c.deductedSeconds + Math.round(Math.max(0, d.unsyncedDeductedSec)), breakSince: stop }, now, offsetMs) ?? 0;
    let extraMs = 0;
    let inAt: number | null = null;
    for (const p of punches) {
      if (p.at <= firstOut) continue;
      if (p.direction === 'IN') inAt ??= p.at;
      else if (inAt !== null) {
        extraMs += p.at - inAt;
        inAt = null;
      }
    }
    // Punched in again here and still in: counts until now (on a break: until the break started).
    if (inAt !== null && d.status !== 'OUT') extraMs += Math.max(0, (d.status === 'BREAK' ? (d.openBreakAt ?? now) : now) - inAt);
    return base + Math.floor(extraMs / 1000);
  }
  // Not tracking here (another PC / the web records the session): the server's number.
  if (d.status === 'OUT') return attendanceClockSeconds(c, now, offsetMs);
  const serverBreak = c.breakSince ? Date.parse(c.breakSince) : NaN;
  const unsynced = Math.max(0, d.unsyncedDeductedSec);
  if (d.status === 'BREAK') {
    const breakSince = c.breakSince ?? iso(d.openBreakAt ?? now);
    return attendanceClockSeconds({ ...c, deductedSeconds: c.deductedSeconds + Math.round(unsynced), breakSince }, now, offsetMs);
  }
  if (Number.isFinite(serverBreak) && d.localBreakEndAt !== null && d.localBreakEndAt + offsetMs > serverBreak) {
    // Break ended here; the server still has it running (its numbers stop at its start and leave out
    // everything after — this break, and a sign-out / account switch in the middle of it). The whole
    // span from its start to this end is break: resume from the frozen second, not from the server's
    // older deduction (which would jump ahead by that span until the next refresh).
    const fromLocal = serverBreak - offsetMs;
    const toLocal = d.localBreakEndAt;
    const inside = d.unsyncedSpans
      ? d.unsyncedSpans.reduce((t, s) => t + Math.max(0, Math.min(s.to, toLocal) - Math.max(s.from, fromLocal)), 0) / 1000
      : Math.min(unsynced, (toLocal - fromLocal) / 1000);
    const deducted = c.deductedSeconds + unsynced - inside + (toLocal - fromLocal) / 1000;
    return attendanceClockSeconds({ ...c, deductedSeconds: Math.round(deducted), breakSince: null }, now, offsetMs);
  }
  return attendanceClockSeconds({ ...c, deductedSeconds: c.deductedSeconds + Math.round(unsynced), breakSince: Number.isFinite(serverBreak) ? c.breakSince : null }, now, offsetMs);
}

/** Server − local clock from a reply's server time and when it was requested / received (half the round trip). */
export function serverOffsetMs(serverNowIso: string, requestedAt: number, receivedAt: number): number {
  const s = Date.parse(serverNowIso);
  return Number.isFinite(s) ? Math.round(s - (requestedAt + receivedAt) / 2) : 0;
}

/**
 * Where tracking starts when this device continues an open session (`since`: from the punch-in or the
 * last tracked segment, local ms). A break the server has (signed out while punched in, a web break)
 * is not filled in as work: on break now → from now; a break that ended → not before its end.
 * `offsetMs` = server − local clock.
 */
export function attachFrom(since: number, now: number, clock: { breakSince: string | null; lastBreakEnd?: string | null } | null | undefined, offsetMs = 0): number {
  if (!clock) return since;
  if (clock.breakSince) return now;
  const end = clock.lastBreakEnd ? Date.parse(clock.lastBreakEnd) - offsetMs : NaN;
  return Number.isFinite(end) ? Math.min(now, Math.max(since, end)) : since;
}

/** Delay until just after the next whole second since `anchor` (local ms), so the timer turns with the web's. */
export function msToNextSecond(now: number, anchor: number): number {
  const into = (((now - anchor) % 1000) + 1000) % 1000;
  return 1000 - into + 5;
}

/**
 * "Punch out before shift end (18:30)?" when now < shiftEnd − 30 min (day shifts only).
 * `workEnd` (server, today): mid-shift on a second-half leave, null = no prompt (leave / holiday /
 * weekly off), undefined = the policy's shift end.
 */
export function earlyPunchOutPrompt(now: number, policy: Pick<TrackerPolicyResponse, 'shiftStart' | 'shiftEnd'> | null, workEnd?: string | null): string | null {
  if (!policy || workEnd === null) return null;
  const endLabel = workEnd ?? policy.shiftEnd;
  const end = parseHHMM(endLabel);
  const start = parseHHMM(policy.shiftStart);
  if (end === null) return null;
  const shiftEnd = parseHHMM(policy.shiftEnd);
  if (start !== null && shiftEnd !== null && shiftEnd <= start) return null; // overnight shift — can't tell reliably
  if (start !== null && end <= start) return null;
  const what = workEnd && workEnd !== policy.shiftEnd ? 'your half day ends' : 'shift end';
  return istMinuteOfDay(now) < end - 30 ? `Punch out before ${what} (${endLabel})?` : null;
}

export function nextShotLabel(opts: { enabled: boolean; status: EngineStatus; paused: boolean; seconds: number | null }): string | null {
  if (!opts.enabled || opts.status === 'OUT' || opts.seconds === null) return null;
  if (opts.paused) return 'Screenshots paused';
  return `Next screenshot in ${Math.max(1, Math.ceil(opts.seconds / 60))} min`;
}

export const lastInputLabel = (idleSec: number) => `Last input ${relativeInput(idleSec)}`;

export function breakReminderNote(min: number): string {
  if (min <= 0) return 'Turned off in your attendance policy';
  if (min % 60 === 0) return `Nudge after ${plural(min / 60, 'hour')} of work`;
  return `Nudge after ${min} minutes of work`;
}

export function onOff(v: boolean): { value: string; tone: Tone } {
  return v ? { value: 'On', tone: 'tag-accent' } : { value: 'Off', tone: 'tag-neutral' };
}

export interface SettingsInput {
  policy: TrackerPolicyResponse | null;
  prefs: Prefs;
  mode: TrackingMode;
  device: { hostname: string; pairedAt: string | null } | null;
  appVersion: string;
  update: {
    version: string;
    mandatory: boolean;
    notes: string | null;
    stage?: 'available' | 'downloading' | 'ready' | 'installing' | 'failed';
    progress?: number | null;
    error?: string | null;
  } | null;
}

/** The Settings row for an update, by automatic-update stage (Windows downloads + installs by itself). */
export function updateRow(u: NonNullable<SettingsInput['update']>): SettingsRow {
  const v = `v${u.version}`;
  switch (u.stage) {
    case 'downloading':
      return { key: 'update', label: `Downloading update ${v}…`, note: 'It installs by itself when you are not punched in', value: u.progress != null ? `${u.progress}%` : '…', tone: 'tag-outline' };
    case 'ready':
      return {
        key: 'update',
        label: `Update ${v} ready`,
        note: 'Installs by itself after you punch out · the tracker reopens in a moment',
        value: 'Install now',
        tone: 'tag-outline',
        action: 'update.install',
        hint: 'Works when you are not punched in',
      };
    case 'installing':
      return { key: 'update', label: `Installing update ${v}…`, note: 'The tracker closes and opens again by itself', value: 'Restarting', tone: 'tag-outline' };
    case 'failed':
      return { key: 'update', label: `Update ${v} didn't download`, note: u.error ?? 'Try again later', value: 'Retry', tone: 'tag-outline', action: 'update.install' };
    default:
      return {
        key: 'update',
        label: `Update ${v} available`,
        note: u.mandatory ? 'Required by your admin' : (u.notes ?? 'Install it when you have punched out'),
        value: 'Download',
        tone: 'tag-outline',
        action: 'update.open',
      };
  }
}

/** Settings tab rows (spec T2 §1 + T7 §1). HR-locked rows are read-only `tag-neutral` with "· HR policy". */
export function settingsRows(i: SettingsInput): SettingsRow[] {
  const p = i.policy;
  const rows: SettingsRow[] = [];
  rows.push({
    key: 'idle',
    label: 'Auto-idle after',
    note: 'No keyboard / mouse input',
    value: !p ? '— · HR policy' : p.autoIdleEnabled ? `${p.idleThresholdMin} min · HR policy` : 'Off · HR policy',
    tone: 'tag-neutral',
  });
  rows.push({
    key: 'shots',
    label: 'Screenshots',
    note: 'Mapped to the active task',
    value: !p ? '— · HR policy' : p.screenshotsEnabled ? `Every ${p.screenshotIntervalMin} min · HR policy${p.blurScreenshots ? ' · blurred' : ''}` : 'Off · HR policy',
    tone: 'tag-neutral',
  });
  rows.push({ key: 'launch', label: 'Launch at Windows start-up', note: 'Recommended', ...onOff(i.prefs.launchAtStartup), toggle: 'launchAtStartup' });
  rows.push({ key: 'widget', label: 'Show tray widget', note: 'Mini timer near the clock', ...onOff(i.prefs.showTrayWidget), toggle: 'showTrayWidget' });
  const reminderMin = p?.breakReminderMin ?? 120;
  rows.push(
    reminderMin > 0
      ? { key: 'breaks', label: 'Break reminders', note: breakReminderNote(reminderMin), ...onOff(i.prefs.breakReminders), toggle: 'breakReminders' }
      : { key: 'breaks', label: 'Break reminders', note: breakReminderNote(0), value: 'Off · HR policy', tone: 'tag-neutral', disabled: true },
  );
  rows.push({ key: 'offline', label: 'Offline storage', note: 'Encrypted, syncs on reconnect', value: `Up to ${p?.offlineRetentionDays ?? 7} days`, tone: 'tag-neutral' });
  if (i.mode === 'MONITOR_ONLY') {
    rows.push({ key: 'mode', label: 'Punch-in', note: 'Office staff punch with biometric', value: 'Monitor only · HR policy', tone: 'tag-neutral' });
  }
  if (i.update) rows.push(updateRow(i.update));
  if (i.device) {
    rows.push({
      key: 'device',
      label: 'Device',
      note: `${i.device.hostname}${i.device.pairedAt ? ` · paired ${shortDate(i.device.pairedAt)}` : ''}`,
      value: `v${i.appVersion}`,
      tone: 'tag-neutral',
      action: 'copyDiagnostics',
      hint: 'Click to copy diagnostics',
    });
  }
  return rows;
}

export type TaskMeta = { key: string; title: string; projectName?: string };

/** "Working on" rows: assigned tasks + standing internal activities, with today's time. */
export function taskRows(tasks: readonly TrackerTask[], perTask: ReadonlyMap<string | null, number>, activeId: string | null): TaskRow[] {
  return tasks.map((t) => {
    const seconds = perTask.get(t.id) ?? 0;
    return { id: t.id, key: t.key, title: t.title, projectName: t.projectName, seconds, time: hm(seconds), active: t.id === activeId };
  });
}

/**
 * Daily summary "By task": every assigned task (even with no time yet today, so the whole
 * project's task list is visible), plus any other task actually tracked today (e.g. a since-
 * removed assignment, from the known-tasks cache) and the "No task selected" bucket. Task-list
 * order first, then the rest by time.
 */
export function byTaskRows(
  tasks: readonly TrackerTask[],
  perTask: ReadonlyMap<string | null, number>,
  known: ReadonlyMap<string, TaskMeta>,
): { key: string; title: string; time: string; projectName?: string }[] {
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const byId = new Map<string, { id: string; seconds: number; key: string; title: string; projectName?: string }>();
  for (const t of tasks) byId.set(t.id, { id: t.id, seconds: 0, key: t.key, title: t.title, projectName: t.projectName });
  let noTaskSeconds = 0;
  for (const [id, s] of perTask) {
    if (id == null) {
      noTaskSeconds += s;
      continue;
    }
    const existing = byId.get(id);
    if (existing) {
      existing.seconds = s;
      continue;
    }
    if (s < 1) continue;
    const meta = known.get(id);
    byId.set(id, { id, seconds: s, key: meta?.key ?? '—', title: meta?.title ?? 'Task', projectName: meta?.projectName });
  }
  const rows = [...byId.values()];
  if (noTaskSeconds >= 1) rows.push({ id: '', seconds: noTaskSeconds, key: '', title: 'No task selected', projectName: undefined });
  rows.sort((a, b) => {
    const oa = a.id ? (order.get(a.id) ?? 1e6) : 2e6;
    const ob = b.id ? (order.get(b.id) ?? 1e6) : 2e6;
    return oa - ob || b.seconds - a.seconds;
  });
  return rows.map((r) => ({ key: r.key, title: r.title, time: hm(r.seconds), projectName: r.projectName }));
}

export function summaryTitle(status: EngineStatus, workedSec: number): string {
  return status === 'OUT' && workedSec >= 60 ? 'Day complete' : 'Today so far';
}

/** Windows tray tooltips can't show the wireframe's text chip, so it becomes the tooltip (≤ 127 chars). */
export function trayTooltip(statusLabel: string, status: EngineStatus, worked: string, task: TaskMeta | null): string {
  const text =
    status === 'OUT' ? 'Lexisora Tracker · Not punched in' : `${statusLabel} · ${worked}${task ? ` · ${task.key} ${task.title}` : ''}`;
  return text.length > 127 ? `${text.slice(0, 126)}…` : text;
}

/** Punch in is blocked when the offline queue is older than the retention window (spec T5 §1). */
export function offlineBlock(opts: { online: boolean; queued: number; lastSyncAt: number | null; oldestPendingAt: number | null; now: number; retentionDays: number }): string | null {
  if (opts.online || opts.queued === 0) return null;
  const since = opts.lastSyncAt ?? opts.oldestPendingAt;
  if (since === null) return null;
  const days = (opts.now - since) / 86_400_000;
  if (days <= opts.retentionDays) return null;
  return `Connect to the internet to sync ${plural(Math.ceil(days), 'day')} of tracking before punching in`;
}

const SOURCE_LABEL: Record<string, string> = { WEB: 'web', BIOMETRIC: 'biometric', DESKTOP: 'desktop', MOBILE: 'mobile', REGULARIZATION: 'regularization', SYSTEM: 'HR' };

/** "Punched in via web at 09:30 · Continue tracking here" (spec T3 §1). */
export function serverSessionView(today: Pick<TrackerToday, 'status' | 'punchedInAt' | 'punchSource'> | null): { label: string; action: string } | null {
  if (!today || today.status === 'OUT' || !today.punchedInAt) return null;
  const src = SOURCE_LABEL[today.punchSource ?? ''] ?? 'another device';
  return { label: `Punched in via ${src} at ${clock(Date.parse(today.punchedInAt))}`, action: 'Continue tracking here' };
}

/** "9:41" */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function permissionsLine(perms: readonly string[] | undefined | null): string {
  const list = perms && perms.length ? perms : DEFAULT_PERMISSIONS;
  return `Permissions: ${list.join(', ')}`;
}
