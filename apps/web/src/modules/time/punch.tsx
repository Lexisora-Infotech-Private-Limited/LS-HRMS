import { activeTimezone, istDateKey, regionText } from '@lexisora/shared';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AttendanceToday, AwayBreakResult, LatePrompt, PunchResult } from '@lexisora/shared';
import { Link } from 'react-router-dom';
import { Modal } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { HttpError, api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { onRealtime } from '@/lib/socket';
import { isInstalledApp } from '@/lib/pwa';
import { handTrackerToMe } from '@/lib/tracker-handover';
import { useToast } from '@/lib/toast';
import { dur, hhmmss, tk, useToday } from './api';
import { requestIdlePermission } from './idle';
import { moodFor, usePunchReactions } from './punch-mood';
// The dashboard's PunchCard uses time-* classes (timer, notes): load them with the card, not only
// when an Attendance / Timesheet page happened to be opened first.
import './time.css';
// The Today card's look (db-today, round punch button) is shared with the dashboard.
import '@/modules/workplace/workplace.css';

/** "9:05 am" in the company's time zone (IST or UK time), whatever the browser's own zone is. */
const clockTime = (at: string | number): string =>
  new Intl.DateTimeFormat(undefined, { timeZone: activeTimezone(), hour: 'numeric', minute: '2-digit' }).format(new Date(at));

/**
 * Punch controls owned by Time (ARCHITECTURE §8):
 *  - usePunch(): shared state + toggle (server-driven, policy-aware)
 *  - PunchButton: header "Punch in / Punch out"
 *  - PunchCard: dashboard "Today" card
 *  - LatePunchDialog (app shell): "You're late" — the server answers a late first punch-in with
 *    422 LATE_REASON_REQUIRED + the figures (within the month's allowed lates: the reason is the
 *    permission), or 422 LATE_CONFIRM_REQUIRED (beyond the limit: a notice that the first half
 *    becomes half-day leave); the punch is re-sent with the reason / acknowledgement given here.
 * Every punch button shares one busy flag (module store), and each click sends one Idempotency-Key,
 * so a double click / two buttons can't punch twice.
 */

function getGeo(): Promise<{ lat: number; lng: number; accuracyM: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 },
    );
  });
}

// ── shared store: busy flag + the open "You're late" question ─────────────
/** null = cancelled (nothing is punched). */
type LateAnswer = { reason: string | null } | null;
type LateAsk = { prompt: LatePrompt; answer: (a: LateAnswer) => void };
let state: { busy: boolean; late: LateAsk | null } = { busy: false, late: null };
const listeners = new Set<() => void>();
const setState = (patch: Partial<typeof state>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const usePunchStore = () => useSyncExternalStore(subscribe, () => state);

/** Opens the dialog and resolves with the answer (reason, optional beyond the limit), or null when cancelled. */
function askLate(prompt: LatePrompt): Promise<LateAnswer> {
  return new Promise((resolve) => setState({ late: { prompt, answer: (a) => (setState({ late: null }), resolve(a)) } }));
}

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** "09:30"–"18:30" → 32400 seconds. Wraps past midnight (e.g., 22:00–06:00 → 8h). */
function shiftDurationSec(start: string, end: string): number {
  const [sh, sm] = start.split(':').map((n) => Number(n) || 0);
  const [eh, em] = end.split(':').map((n) => Number(n) || 0);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  return mins * 60;
}

/**
 * Seconds worked today, ticking every second: closed sessions + the open one, minus the break and
 * idle already recorded (as the day's worked time and the desktop tracker count it). Paused while
 * a tracker break is running.
 */
function useElapsed(today: AttendanceToday | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  const open = today?.openSessionStart;
  const breakSince = today?.breakSince ?? null;
  const serverNow = today?.serverNow;
  const ticking = !!open && !breakSince;
  // Server-minus-client clock offset, captured once per response (half the round trip when the
  // request time is known). Recomputing it on every render would cancel out `now` and freeze the timer.
  const offset = useMemo(() => offsetOf(today), [serverNow]); // eslint-disable-line react-hooks/exhaustive-deps
  // Tick just after each whole second since the punch-in (server time), as the desktop tracker does,
  // so both turn to the same second together.
  useEffect(() => {
    if (!ticking || !open) return;
    const anchor = Date.parse(open) - offset;
    let t = 0;
    const tick = () => {
      setNow(Date.now());
      const into = (((Date.now() - anchor) % 1000) + 1000) % 1000;
      t = window.setTimeout(tick, 1000 - into + 5);
    };
    tick();
    // Browsers slow timers down in background tabs: catch up the moment the tab is seen again.
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(t);
      tick();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [ticking, open, offset]);
  if (!today) return 0;
  // On a break the clock stops at breakSince. `now` may be stale (a throttled background tab, or the
  // last tick before a break that just ended — the ticker restarts only after this render), so never
  // read it as earlier than the server time of this response: no one-frame dip when a break ends.
  const serverAt = serverNow ? Date.parse(serverNow) : 0;
  const at = Math.max(now + offset, serverAt);
  const end = breakSince ? Math.min(at, Date.parse(breakSince)) : at;
  const openSec = open ? Math.max(0, Math.floor((end - Date.parse(open)) / 1000)) : 0;
  return Math.max(0, today.workedSecondsClosed + openSec - (today.deductedSeconds ?? 0));
}

/** Today with the request round trip, so the server clock offset excludes the network delay. */
type TodayTimed = AttendanceToday & { requestedAt?: number; receivedAt?: number };
function offsetOf(t: TodayTimed | undefined): number {
  if (!t?.serverNow) return 0;
  const s = Date.parse(t.serverNow);
  const local = t.requestedAt && t.receivedAt ? (t.requestedAt + t.receivedAt) / 2 : Date.now();
  return Math.round(s - local);
}
/** Stamp a fetched AttendanceToday with when it was requested / received (see offsetOf). */
export function timedToday(t: AttendanceToday, requestedAt: number): TodayTimed {
  return { ...t, requestedAt, receivedAt: Date.now() };
}

/**
 * My worked minutes for `dayKey`, from the same live clock as the header timer (so the Attendance
 * table's today row and "Active hours" match it to the minute; the saved day row is only refreshed
 * now and then). null when the clock isn't for that day: not loaded, or a shift opened on another
 * day (a night shift still running after midnight).
 */
export function useLiveWorkedMinutes(dayKey: string): number | null {
  const { user } = useAuth();
  const enabled = !!user?.employeeId && (user?.permissions ?? []).includes('attendance.self');
  const today = useToday(enabled).data;
  const sec = useElapsed(today);
  if (!today) return null;
  if (today.openSessionStart && istDateKey(new Date(today.openSessionStart)) !== dayKey) return null;
  return Math.floor(sec / 60);
}

export function usePunch() {
  const { user } = useAuth();
  // Admin / CEO don't punch in: no punch button or Today card.
  // Everyone punches (managers, HR, CEO too) unless HR turned on "Punch-in not required" for them.
  const enabled = !!user?.employeeId && (user?.permissions ?? []).includes('attendance.self') && !user?.punchExempt;
  const q = useToday(enabled);
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const { busy } = usePunchStore();
  const today = q.data;
  const elapsedSec = useElapsed(today);

  // Punches from any source (web tab, desktop tracker, biometric) and recomputed days refresh every screen.
  useEffect(() => {
    if (!enabled) return;
    const refreshToday = () => void qc.invalidateQueries({ queryKey: tk.today });
    const refreshDays = () => {
      refreshToday();
      void qc.invalidateQueries({ queryKey: ['time', 'month'] });
      void qc.invalidateQueries({ queryKey: ['time', 'timeline'] });
    };
    // Pairing / unpairing the tracker turns web punch-in on / off when the policy requires a tracker.
    const offs = [
      onRealtime('attendance.state', refreshDays),
      onRealtime('attendance.day.updated', refreshDays),
      onRealtime('policy.updated', refreshToday),
      onRealtime('device.paired', refreshToday),
      onRealtime('device.unpaired', refreshToday),
    ];
    return () => offs.forEach((o) => o());
  }, [enabled, qc]);

  const punchedIn = today?.state === 'IN';
  const blocked = !!today && !punchedIn && !today.webPunchAllowed;
  /** Punched in somewhere the web can't close (biometric): punch out there. */
  const outElsewhere = !!today && punchedIn && !today.canPunchOut;
  const onBreak = !!today?.breakSince && today.title === 'On break';
  const label = regionText(punchedIn ? 'Punch out' : 'Punch in');

  /** Punch in / out; resolves true once the punch is recorded. */
  async function toggle(): Promise<boolean> {
    if (!today || state.busy) return false;
    if (blocked) {
      toast(regionText(today.blockReason ?? 'Web punch is not allowed for you right now'));
      return false;
    }
    if (outElsewhere) {
      toast(regionText(today.blockReason ?? `Punch out where you punched in (${(today.openSessionSource ?? 'device').toLowerCase()})`));
      return false;
    }
    // The browser only shows this prompt on a click; with it, idle sees input in other apps too.
    if (!punchedIn) requestIdlePermission();
    setState({ busy: true });
    const direction = punchedIn ? 'OUT' : 'IN';
    const key = newKey();
    /** When the last punch request went out (for the clock offset, see timedToday). */
    let sentAt = Date.now();
    let geo: { lat: number; lng: number; accuracyM: number } | null = null;
    let lateReason: string | null = null;
    let lateAck = false;
    let lateAnswered = false;
    const send = () => {
      sentAt = Date.now();
      return api<PunchResult>('/attendance/me/punch', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        // From the installed app the server records the punch as MOBILE (only for people with mobile app access).
        body: { direction, ...(geo ?? {}), ...(lateReason ? { lateReason } : {}), ...(lateAck ? { lateAck: true } : {}), ...(isInstalledApp() ? { client: 'mobile' } : {}) },
      });
    };
    try {
      let res: PunchResult | null = null;
      // At most: location retry, then late reason retry.
      for (let attempt = 0; attempt < 3 && !res; attempt++) {
        try {
          res = await send();
        } catch (e) {
          if (e instanceof HttpError && (e.code === 'GEO_REQUIRED' || e.code === 'GEO_LOW_ACCURACY') && !geo) {
            geo = await getGeo();
            if (!geo) throw new HttpError(403, 'GEO_REQUIRED', 'Location permission required · allow location access and try again');
            continue;
          }
          if (e instanceof HttpError && (e.code === 'LATE_REASON_REQUIRED' || e.code === 'LATE_CONFIRM_REQUIRED') && !lateAnswered && e.details) {
            const prompt = e.details as LatePrompt;
            const a = await askLate(prompt);
            if (!a) return false; // cancelled: nothing was punched
            lateAnswered = true;
            lateReason = a.reason;
            lateAck = prompt.overLimit;
            continue;
          }
          throw e;
        }
      }
      if (!res) return false;
      qc.setQueryData(tk.today, timedToday(res.today, sentAt));
      void qc.invalidateQueries({ queryKey: ['time', 'month'] });
      void qc.invalidateQueries({ queryKey: ['time', 'timeline'] });
      if (res.today.late.lateHalfDay && direction === 'IN') void qc.invalidateQueries({ queryKey: ['leavepay'] });
      toast(res.message);
      // Punched in on the web: the desktop tracker on this PC follows this person (asks there if someone else is signed in).
      if (direction === 'IN') void handTrackerToMe();
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setState({ busy: false });
    }
  }

  /**
   * Start / end a break while punched in. The server pauses the working-hours clock, records a Break
   * span and emits attendance.state so every tab + the desktop tracker see it immediately.
   */
  async function breakToggle(): Promise<boolean> {
    if (!today || !punchedIn || state.busy) return false;
    setState({ busy: true });
    try {
      const res = await api<AwayBreakResult>('/attendance/me/break', {
        method: 'POST',
        body: { action: onBreak ? 'END' : 'START' },
      });
      void qc.invalidateQueries({ queryKey: tk.today });
      void qc.invalidateQueries({ queryKey: ['time', 'month'] });
      void qc.invalidateQueries({ queryKey: ['time', 'timeline'] });
      toast(res.onBreak ? regionText('Break started — timer paused') : regionText(res.minutes ? `Break ended · ${res.minutes} min` : 'Break ended'));
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setState({ busy: false });
    }
  }

  return {
    today,
    loading: q.isLoading,
    error: q.error,
    retry: () => void q.refetch(),
    enabled,
    punchedIn,
    blocked,
    outElsewhere,
    onBreak,
    busy,
    label,
    title: regionText(today?.title ?? 'Not punched in'),
    elapsed: hhmmss(elapsedSec),
    elapsedSec,
    toggle,
    breakToggle,
  };
}

/** "Late by 1h 12m" tag text for today (null when on time / not in yet). */
export function lateText(t: AttendanceToday | undefined): string | null {
  const l = t?.late;
  if (!l?.isLate || l.lateByMinutes <= 0) return null;
  const count = l.lateAllowed > 0 && l.lateCount > 0 ? (l.lateOverLimit ? ` · late ${l.lateCount} this month (${l.lateAllowed} allowed)` : ` · ${l.lateCount} of ${l.lateAllowed} allowed`) : '';
  return `Late by ${dur(l.lateByMinutes)}${count}${l.lateHalfDay ? ' · half day' : ''}`;
}

/** Header button. Hidden when the viewer has no employee record (platform admin). */
export function PunchButton() {
  const p = usePunch();
  if (!p.enabled || !p.today) return null;
  const why = p.blocked || p.outElsewhere ? regionText(p.today.blockReason ?? (p.outElsewhere ? 'Punch out where you punched in' : 'Web punch is not allowed')) : undefined;
  return (
    <button
      className={`btn btn-sm topbar-punch tb-punch${p.punchedIn ? ' out' : ''}`}
      onClick={() => void p.toggle()}
      disabled={p.busy}
      aria-disabled={!!why}
      title={why ?? (p.punchedIn ? `Worked ${p.elapsed}` : `Shift ${p.today.shift.start} · late after ${p.today.late.lateAfter}`)}
    >
      {p.punchedIn ? <Icon name="stop" size={15} className="icon-stop" /> : <Icon name="login" size={15} />}
      {p.punchedIn ? `${p.label} · ${p.elapsed}` : p.label}
    </button>
  );
}

/**
 * Shown when someone signs out while still punched in: signing out does not stop the working-hours
 * clock, so they are asked to punch out first (or, punched in on a biometric sensor, to punch out there).
 */
export function PunchedInSignOutDialog({ onClose, onSignOut }: { onClose: () => void; onSignOut: (onBreak?: boolean) => void | Promise<void> }) {
  const p = usePunch();
  const t = p.today;
  const since = t?.openSessionStart ? clockTime(t.openSessionStart) : null;
  const where = (t?.openSessionSource ?? 'device').toLowerCase();
  return (
    <Modal
      title={
        <span className="signout-warn-title">
          <Icon name="alert" size={18} />
          {regionText("You're still punched in")}
        </span>
      }
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={p.busy}>Stay signed in</button>
          {p.outElsewhere ? (
            <button type="button" className="btn btn-danger" onClick={() => void onSignOut()}>Sign out anyway</button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={p.busy}
              onClick={async () => {
                if (await p.toggle()) await onSignOut();
              }}
            >
              {p.busy ? regionText('Punching out…') : regionText('Punch out and sign out')}
            </button>
          )}
        </>
      }
    >
      <div className="signout-warn" role="alert">
        {p.outElsewhere ? (
          <p>
            {regionText(`You punched in on the ${where}${since ? ` at ${since}` : ''} and have not punched out yet. Signing out here will not stop your working hours. Please punch out on the ${where} before you leave.`)}
          </p>
        ) : (
          <>
            <p>
              {regionText(`You punched in${since ? ` at ${since}` : ''} and have not punched out yet (worked ${p.elapsed} today).`)}
            </p>
            <p className="faint">{regionText('Please punch out before you sign out. Otherwise your working hours keep counting and you will still show as online to your team.')}</p>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Why the punch button isn't shown; "Pair the tracker" links to Profile → Devices when that is the reason. */
function BlockNote({ t, outElsewhere }: { t: AttendanceToday; outElsewhere: boolean }) {
  return (
    <div className="db-today-block">
      {regionText(t.blockReason ?? (outElsewhere ? 'Punch out where you punched in.' : 'Web punch is not allowed for you right now.'))}
      {t.trackerNotPaired && !outElsewhere && (
        <>
          {' '}
          <Link to="/me?tab=devices" style={{ color: 'inherit', fontWeight: 600, textDecoration: 'underline' }}>
            Pair the tracker →
          </Link>
          {/* The tracker on this PC is already paired by someone else: it switches to me (no new pairing). */}
          <div style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handTrackerToMe({ ask: false })}>
              Tracker on this PC signed in as someone else? Switch it to me
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Round punch button. Punched out it is plain; punched in a ring in the brand's punch colour
 * circles it and the power icon becomes a stop square, so the state shows on the button itself.
 * On a break the orb morphs into "End break" (amber) and ends the break instead of punching out —
 * you cannot punch out while the timer is paused, so the only action from here is to resume.
 */
function PunchOrb({ p, disabled }: { p: ReturnType<typeof usePunch>; disabled: boolean }) {
  if (p.onBreak) {
    return (
      <button type="button" className="db-punch on-break" onClick={() => void p.breakToggle()} disabled={disabled || p.busy} aria-pressed title={regionText('End break — resume the timer')}>
        <span>
          <Icon name="play" size={30} />
          {p.busy ? 'Saving…' : regionText('End break')}
        </span>
      </button>
    );
  }
  return (
    <button type="button" className={`db-punch${p.punchedIn ? ' out' : ''}`} onClick={() => void p.toggle()} disabled={disabled || p.busy} aria-pressed={p.punchedIn}>
      <span>
        {p.punchedIn ? <Icon name="stop" size={28} className="icon-stop" /> : <Icon name="power" size={30} />}
        {p.busy ? 'Saving…' : p.label}
      </span>
    </button>
  );
}

/**
 * The arrival reaction: a face that answers "how was my punch-in?" — delighted when early, sad
 * once late, cross when the late costs half a day. Off from the profile menu (device preference).
 */
function MoodFace({ p }: { p: ReturnType<typeof usePunch> }) {
  const enabled = usePunchReactions();
  const look = moodFor(p.today, p.punchedIn);
  if (!enabled || !look) return null;
  return (
    <div className={`db-mood m-${look.mood}`} title={look.text}>
      <span className="db-mood-face" role="img" aria-label={look.text}>{look.emoji}</span>
      <span className="db-mood-text">{look.text}</span>
    </div>
  );
}

/** Decorative background inside the Today card: faint rings + drifting dots. Purely visual. */
function TodayBackdrop() {
  return (
    <svg className="db-today-bg" viewBox="0 0 400 400" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
      <defs>
        <radialGradient id="db-today-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.18" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="320" cy="90" r="120" fill="url(#db-today-glow)" />
      <g fill="none" stroke="currentColor" strokeWidth="1" opacity="0.14">
        <circle cx="330" cy="80" r="46" />
        <circle cx="330" cy="80" r="78" strokeDasharray="2 6" />
        <circle cx="330" cy="80" r="112" strokeDasharray="3 10" />
      </g>
      <g className="db-today-dots" fill="currentColor" opacity="0.5">
        {Array.from({ length: 12 }, (_, k) => (
          <circle key={k} cx={30 + (k % 4) * 22} cy={250 + Math.floor(k / 4) * 18} r={1.2} />
        ))}
      </g>
    </svg>
  );
}

/** Amber orb for "Start break" / "End break". `big` renders it hero-sized (same as the Punch orb). */
function BreakOrb({ p, big = false }: { p: ReturnType<typeof usePunch>; big?: boolean }) {
  const isEnd = p.onBreak;
  return (
    <button
      type="button"
      className={`db-break-orb${big ? ' big' : ''}${isEnd ? ' on' : ''}`}
      onClick={() => void p.breakToggle()}
      disabled={p.busy}
      title={isEnd ? regionText('End break — resume the timer') : regionText('Take a break — the timer pauses until you end it')}
    >
      <span>
        <Icon name={isEnd ? 'play' : 'coffee'} size={big ? 30 : 20} />
        {p.busy ? 'Saving…' : isEnd ? regionText('End break') : regionText('Start break')}
      </span>
    </button>
  );
}

/** Dashboard "Today" card: state, live timer, shift + mode note, punch button. */
export function PunchCard({ showSource = false, compact = false }: { showSource?: boolean; compact?: boolean } = {}) {
  const p = usePunch();
  if (!p.enabled) return null;
  const t = p.today;
  const late = lateText(t);
  // Compact (Attendance page): status pill, timer, since time, progress, punch + break buttons, late chip, shift footer.
  if (compact) {
    const since = t?.openSessionStart
      ? clockTime(t.openSessionStart)
      : null;
    const shiftTargetSec = t ? shiftDurationSec(t.shift.start, t.shift.end) : 0;
    const pct = shiftTargetSec > 0 ? Math.min(100, Math.round((p.elapsedSec / shiftTargetSec) * 100)) : 0;
    const expectedOut = t && p.punchedIn && t.openSessionStart && shiftTargetSec > 0
      ? clockTime(Date.parse(t.openSessionStart) + shiftTargetSec * 1000)
      : null;
    const source = t?.openSessionSource ? t.openSessionSource.toLowerCase() : null;
    return (
      <section className="db-today compact" data-screen-label="Punch">
        <TodayBackdrop />
        <span className={`db-status${p.punchedIn ? ' in' : ''}${p.onBreak ? ' break' : ''}`}>
          <i aria-hidden="true" />
          {p.title}
        </span>
        <div className="db-clock">{p.elapsed}</div>
        <MoodFace p={p} />
        {p.punchedIn && since && (
          <div className="db-today-since">
            {regionText(p.onBreak ? 'Paused · in since' : 'In since')} {since}
            {source && <> · {regionText('via')} {source}</>}
          </div>
        )}
        {p.punchedIn && shiftTargetSec > 0 && (
          <div className="db-progress" role="progressbar" aria-label="Shift progress" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="db-progress-bar"><span style={{ width: `${Math.max(2, pct)}%` }} /></div>
            <div className="db-progress-text">
              <span>{pct}% {regionText('of shift')}</span>
              {expectedOut && <span>{regionText('out by')} {expectedOut}</span>}
            </div>
          </div>
        )}
        {p.error && !t ? (
          <div className="db-today-block">
            Couldn't load today's attendance. <button className="btn btn-ghost btn-sm" style={{ color: '#fff' }} onClick={p.retry}>Retry</button>
          </div>
        ) : t && (p.blocked || p.outElsewhere) ? (
          <BlockNote t={t} outElsewhere={p.outElsewhere} />
        ) : p.punchedIn && !p.outElsewhere && !p.onBreak ? (
          <BreakOrb p={p} big />
        ) : (
          <PunchOrb p={p} disabled={!t} />
        )}
        {late && (
          <div className="db-late-chip">
            <Icon name="alert" size={13} />
            <span>{late}{t?.late.reason ? ` · “${t.late.reason}”` : ''}</span>
          </div>
        )}
        {t && (
          <div className="db-foot-chips">
            <span><Icon name="clock" size={12} />{t.shift.start} – {t.shift.end}</span>
            <span><Icon name="mapPin" size={12} />{t.modeChip}</span>
          </div>
        )}
      </section>
    );
  }
  // Shift line as chips: "Shift 09:30 – 18:30", "late after 09:45", then each part of the mode note.
  const chips: { icon: IconName; text: string }[] = t
    ? [
        { icon: 'clock', text: `Shift ${t.shift.start} – ${t.shift.end}` },
        ...(t.late.workingDay ? [{ icon: 'alert' as IconName, text: `late after ${t.late.lateAfter}` }] : []),
        ...t.modeNote
          .split(' · ')
          .filter(Boolean)
          .map((text) => ({ icon: (/punch/i.test(text) ? 'globe' : 'mapPin') as IconName, text })),
      ]
    : [];
  return (
    <section className="db-today" data-screen-label="Today">
      <TodayBackdrop />
      <div className="db-h">
        <IconTile name="clock" size={32} />
        <h3>Today</h3>
        {p.punchedIn && !p.onBreak && (
          <span className="db-live-pill" aria-label="Live">
            <i aria-hidden="true" />
            LIVE
          </span>
        )}
      </div>
      <div className="db-today-main">
        <span className={`db-status${p.punchedIn ? ' in' : ''}${p.onBreak ? ' break' : ''}`}>
          <i aria-hidden="true" />
          {p.title}
        </span>
        <div className="db-clock">{p.elapsed}</div>
        <MoodFace p={p} />
        {late && <div className="db-today-note">{late}{t?.late.reason ? ` · “${t.late.reason}”` : ''}</div>}
        {showSource && t?.openSessionSource && p.punchedIn && <div className="db-today-src">{regionText('Punched in via')} {t.openSessionSource.toLowerCase()}</div>}
        {p.error && !t ? (
          <div className="db-today-block">
            Couldn't load today's attendance. <button className="btn btn-ghost btn-sm" style={{ color: '#fff' }} onClick={p.retry}>Retry</button>
          </div>
        ) : t && (p.blocked || p.outElsewhere) ? (
          <BlockNote t={t} outElsewhere={p.outElsewhere} />
        ) : p.punchedIn && !p.outElsewhere && !p.onBreak ? (
          <BreakOrb p={p} big />
        ) : (
          <PunchOrb p={p} disabled={!t} />
        )}
      </div>
      <div className="db-chips">
        {chips.length ? chips.map((c) => (
          <span key={c.text}>
            <Icon name={c.icon} size={13} />
            {c.text}
          </span>
        )) : !p.error && <span>Loading…</span>}
      </div>
    </section>
  );
}

const SHIFT_DONE_KEY = 'lx.shiftDoneAsked';

/** "8h 05m" for a number of seconds. */
function hmText(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/**
 * "Your shift time is complete" — once a day, when today's worked time reaches the shift's required
 * time (shift − break; half on a half-day leave). Only for a web / mobile session without the desktop
 * tracker today (`shiftDoneOnWeb`): with the tracker, the tracker asks. Continue working, or punch out.
 */
export function ShiftDoneDialog() {
  const p = usePunch();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const t = p.today;
  const day = istDateKey(new Date());
  const key = `${SHIFT_DONE_KEY}:${user?.employeeId ?? ''}`;
  const due = !!t && p.punchedIn && !t.breakSince && !!t.shiftDoneOnWeb && !!t.requiredSeconds && p.elapsedSec >= t.requiredSeconds;
  useEffect(() => {
    if (!due || open) return;
    // Once a day (also across tabs and reloads).
    if (localStorage.getItem(key) === day) return;
    localStorage.setItem(key, day);
    setOpen(true);
  }, [due, open, key, day]);
  // Punched out / went on break some other way while it was open: it's answered.
  useEffect(() => {
    if (open && (!p.punchedIn || t?.breakSince)) setOpen(false);
  }, [open, p.punchedIn, t?.breakSince]);
  if (!open || !t) return null;
  const shift = t.shift.start && t.shift.end ? ` (${t.shift.start} – ${t.shift.end})` : '';
  return (
    <Modal
      title="Your shift time is complete"
      onClose={() => setOpen(false)}
      actions={
        <>
          <button className="btn btn-secondary" autoFocus onClick={() => setOpen(false)}>Continue working</button>
          <button
            className="btn btn-primary"
            disabled={p.busy}
            onClick={async () => {
              if (await p.toggle()) setOpen(false);
            }}
          >
            {regionText(p.busy ? 'Punching out…' : 'Punch out')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div>
          {regionText(`You've worked ${hmText(p.elapsedSec)} today and completed your shift${shift}. Do you want to continue working, or punch out now?`)}
        </div>
        <div className="note">If you continue, your time keeps being counted until you punch out.</div>
      </div>
    </Modal>
  );
}

/**
 * "You're late" — opened by a LATE_REASON_REQUIRED / LATE_CONFIRM_REQUIRED reply to a punch-in.
 * Shows the shift start, grace, the punch time, which late of the month this is and what it costs.
 * Within the month's allowed lates the reason is the permission (required); beyond the limit there is
 * nothing to permit: it is a notice (the first half becomes half-day leave) with an optional note.
 */
export function LatePunchDialog() {
  const { late } = usePunchStore();
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setReason('');
    setErr(null);
  }, [late]);
  if (!late) return null;
  const p = late.prompt;
  const go = () => {
    const r = reason.trim();
    if (p.reasonRequired && r.length < 5) return setErr('Write the reason (at least 5 characters)');
    if (r && r.length < 5) return setErr('Write at least 5 characters, or leave the note empty');
    late.answer({ reason: r || null });
  };
  const title = p.overLimit
    ? `Late ${p.lateCount} times this month — half day`
    : p.halfDay
      ? `You're ${dur(p.lateByMinutes)} late — half day`
      : `You're ${dur(p.lateByMinutes)} late`;
  return (
    <Modal
      title={title}
      onClose={() => late.answer(null)}
      actions={
        <>
          <button className="btn btn-secondary" onClick={() => late.answer(null)}>Cancel</button>
          <button className="btn btn-primary" onClick={go}>{regionText(p.overLimit ? 'OK, punch in' : 'Punch in')}</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="kv-row"><span>Shift starts</span><span className="tnum">{p.shiftStart}</span></div>
        <div className="kv-row"><span>Grace</span><span className="tnum">{p.graceMinutes} min · until {p.lateAfter}</span></div>
        <div className="kv-row"><span>{regionText('Punching in at')}</span><span className="tnum">{p.punchAt}</span></div>
        <div className="kv-row"><span>Late by</span><span className="tnum" style={{ fontWeight: 600 }}>{dur(p.lateByMinutes)}</span></div>
        {p.lateAllowed > 0 && (
          <div className="kv-row">
            <span>Late this month</span>
            <span className="tnum" style={{ fontWeight: 600 }}>{p.overLimit ? `${p.lateCount} · only ${p.lateAllowed} allowed` : `${p.lateCount} of ${p.lateAllowed} allowed`}</span>
          </div>
        )}
        <div className={p.halfDay ? 'time-late-warn' : 'note'}>{p.consequence}</div>
        <div className="field">
          <label htmlFor="late-reason">{p.reasonRequired ? 'Why are you late?' : 'Note (optional)'}</label>
          <textarea id="late-reason" className="input" autoFocus value={reason} maxLength={300} placeholder="e.g. Train delayed by an hour / Hospital visit in the morning" onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && go()} />
          <div className="field-hint">Your manager sees this with your attendance.</div>
        </div>
        {err && <div className="field-error">{err}</div>}
      </div>
    </Modal>
  );
}
