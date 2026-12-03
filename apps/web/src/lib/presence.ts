import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PRESENCE_AWAY_AFTER_MS, PRESENCE_EVENTS, type PresenceEntry, type PresenceSelf, type PresenceSetInput } from '@lexisora/shared';
import { get, put } from './api';
import { Detector, useDetectorGranted } from './idle-detector';
import { emitRealtime, getSocket, onRealtime } from './socket';

/**
 * Presence on the web (contract: shared/contracts/presence.ts).
 *  - A company-wide store of everyone's status, seeded from GET /presence and kept live by
 *    `presence:update`; read it with usePresence({ userId } | { employeeId }).
 *  - My own status (usePresenceSelf), kept in step across my tabs and devices by `presence:self`.
 *  - Each tab reports whether its user is active or idle (`presence:state`); the server combines
 *    all tabs and devices, so one active tab keeps you Available.
 * Mount <PresenceSync /> once (app shell).
 */
export const presenceKeys = { all: ['presence'] as const, me: ['presence', 'me'] as const };

// ── everyone's status ──
const byUser = new Map<string, PresenceEntry>();
const userOfEmployee = new Map<string, string>();
let version = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
function changed() {
  version++;
  listeners.forEach((l) => l());
}
function upsert(e: PresenceEntry) {
  byUser.set(e.userId, e);
  if (e.employeeId) userOfEmployee.set(e.employeeId, e.userId);
}

export type PresenceRef = { userId?: string | null; employeeId?: string | null };

export function presenceOf(ref: PresenceRef): PresenceEntry | null {
  const uid = ref.userId ?? (ref.employeeId ? userOfEmployee.get(ref.employeeId) : undefined);
  return uid ? (byUser.get(uid) ?? null) : null;
}

/** Someone's live status (null until known). Re-renders when anyone's status changes. */
export function usePresence(ref: PresenceRef): PresenceEntry | null {
  useSyncExternalStore(subscribe, () => version);
  return presenceOf(ref);
}

/** Re-renders on any status change; for lists that count or sort by status. */
export function usePresenceVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

// ── my own status ──
let mine: PresenceSelf | null = null;
/** "Do not disturb": pop-ups and call rings stay quiet (alerts are still kept). */
export const isDoNotDisturb = () => mine?.status === 'DO_NOT_DISTURB';

export function usePresenceSelf() {
  return useQuery({ queryKey: presenceKeys.me, queryFn: () => get<PresenceSelf>('/presence/me'), staleTime: Infinity });
}

export const setMyPresence = (input: PresenceSetInput) => put<PresenceSelf>('/presence/me', input);

// ── sync + activity ──
/** Mounted once in the app shell: loads statuses, follows live changes and reports this tab's activity. */
export function PresenceSync() {
  const qc = useQueryClient();
  const all = useQuery({ queryKey: presenceKeys.all, queryFn: () => get<PresenceEntry[]>('/presence'), staleTime: 5 * 60_000, refetchInterval: 10 * 60_000 });
  const self = usePresenceSelf();

  useEffect(() => {
    if (!all.data) return;
    byUser.clear();
    userOfEmployee.clear();
    all.data.forEach(upsert);
    changed();
  }, [all.data]);

  useEffect(() => {
    mine = self.data ?? null;
  }, [self.data]);

  useEffect(() => {
    const offs = [
      onRealtime<PresenceEntry>(PRESENCE_EVENTS.update, (e) => {
        upsert(e);
        changed();
      }),
      onRealtime<PresenceSelf>(PRESENCE_EVENTS.self, (s) => {
        mine = s;
        qc.setQueryData(presenceKeys.me, s);
      }),
      // Back after a drop: statuses may have moved on meanwhile.
      onRealtime('connect', () => {
        void qc.invalidateQueries({ queryKey: presenceKeys.all });
      }),
    ];
    return () => offs.forEach((o) => o());
  }, [qc]);

  useActivityReporter();
  return null;
}

/**
 * Tells the server whether this tab's user is active or idle. Idle = no input here for
 * PRESENCE_AWAY_AFTER_MS; with system-wide idle detection allowed, input anywhere on the computer
 * counts and a locked screen is idle at once.
 */
function useActivityReporter() {
  const granted = useDetectorGranted();
  const lastInput = useRef(Date.now());
  const sent = useRef<boolean | null>(null);
  const system = useRef<'active' | 'idle' | null>(null);

  useEffect(() => {
    const isIdle = () => (system.current === 'active' ? false : system.current === 'idle' ? true : Date.now() - lastInput.current >= PRESENCE_AWAY_AFTER_MS);
    const report = (force = false) => {
      const idle = isIdle();
      if (!force && sent.current === idle) return;
      sent.current = idle;
      emitRealtime(PRESENCE_EVENTS.state, { idle });
    };
    const touch = () => {
      lastInput.current = Date.now();
      if (sent.current) report();
    };
    const onVisible = () => document.visibilityState === 'visible' && touch();
    const events = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', onVisible);
    const off = onRealtime('connect', () => report(true));
    if (getSocket()?.connected) report(true);
    const t = window.setInterval(() => report(), 15_000);

    // System-wide: input in any app counts; a locked screen is away.
    const ctl = new AbortController();
    if (granted && Detector) {
      try {
        const d = new Detector();
        d.addEventListener('change', () => {
          system.current = d.userState === null ? null : d.userState === 'active' && d.screenState !== 'locked' ? 'active' : 'idle';
          report();
        });
        d.start({ threshold: Math.max(60_000, PRESENCE_AWAY_AFTER_MS), signal: ctl.signal }).catch(() => undefined);
      } catch {
        /* not available here */
      }
    }
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch, { capture: true }));
      document.removeEventListener('visibilitychange', onVisible);
      off();
      window.clearInterval(t);
      ctl.abort();
      system.current = null;
    };
  }, [granted]);
}
