import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { alertCategory, type AlertDto, type AlertPage } from '@lexisora/shared';
import { get, post } from './api';
import { onRealtime } from './socket';
import { isDoNotDisturb } from './presence';
import { Icon } from '@/components/icons';
import './alert-toast.css';

/**
 * Alert pop-ups: a new alert (the server's realtime 'notification' event) shows a card at the top right
 * for 7 s — click it to open the alert's page (it is marked read), × only hides it. Alerts that already
 * existed never pop up: only pushed ones do, each once per tab session. Do not disturb: no pop-ups.
 */

const SHOW_MS = 7_000;
const MAX_VISIBLE = 4;
const SEEN_KEY = 'lx.alertToasts.seen';
const SOUND_KEY = 'lx.alertSound';
/** The alert sound is on unless the person turned it off (user menu → Alert sound). */
export const ALERT_SOUND_DEFAULT = true;

type ShownAlert = Pick<AlertDto, 'id' | 'type' | 'title' | 'body' | 'link' | 'fromLabel' | 'createdAt'>;
type Item = { alert: ShownAlert; leaving: boolean };
type AlertToastApi = {
  /** Pop an alert up (ignored if this tab already showed it). */
  show: (alert: ShownAlert) => void;
};

const Ctx = createContext<AlertToastApi | null>(null);

// ── once per tab session ───────────────────────────────────────────────────
function seenIds(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}
/** True the first time this tab sees `id` (kept across page changes; the newest 300 ids). */
function firstSight(id: string): boolean {
  const seen = seenIds();
  if (seen.includes(id)) return false;
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seen, id].slice(-300)));
  } catch {}
  return true;
}

// ── sound ───────────────────────────────────────────────────────────────────
export function alertSoundOn(): boolean {
  try {
    const v = localStorage.getItem(SOUND_KEY);
    return v === null ? ALERT_SOUND_DEFAULT : v === 'on';
  } catch {
    return ALERT_SOUND_DEFAULT;
  }
}
export function setAlertSound(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {}
}
let audio: AudioContext | null = null;
/** Play the alert sound once now (user menu → Alert sound: On, so people hear what it is). */
export function previewAlertSound() {
  ping();
}
/** A soft two-note ping. Silent if the browser blocks audio (no click on the page yet). */
function ping() {
  if (!alertSoundOn()) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => undefined);
    const t = audio.currentTime;
    for (const [freq, at] of [[880, 0], [1320, 0.09]] as const) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + at);
      gain.gain.exponentialRampToValueAtTime(0.06, t + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.22);
      osc.connect(gain).connect(audio.destination);
      osc.start(t + at);
      osc.stop(t + at + 0.25);
    }
  } catch {
    /* no audio here */
  }
}

const isApproval = (a: ShownAlert) => alertCategory(a.type, a.link, a.title) === 'approval';
function agoLabel(createdAt: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(createdAt)) / 1000));
  if (!Number.isFinite(s) || s < 60) return 'just now';
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

export function AlertToastProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [items, setItems] = useState<Item[]>([]);
  /** Arrived while the tab was hidden: shown when it is visible again (else they'd expire unseen). */
  const waiting = useRef<ShownAlert[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((xs) => xs.map((x) => (x.alert.id === id ? { ...x, leaving: true } : x)));
    window.setTimeout(() => setItems((xs) => xs.filter((x) => x.alert.id !== id)), 220);
  }, []);

  const present = useCallback((list: ShownAlert[]) => {
    if (!list.length) return;
    // Newest on top.
    setItems((xs) => [...[...list].reverse().map((alert) => ({ alert, leaving: false })), ...xs].slice(0, MAX_VISIBLE));
    ping();
  }, []);

  const show = useCallback(
    (alert: ShownAlert) => {
      if (!alert?.id || !firstSight(alert.id)) return;
      // The header badge, the Alerts list and its tab counts follow at once.
      void qc.invalidateQueries({ queryKey: ['notifications'] });
      if (document.visibilityState === 'hidden') waiting.current = [...waiting.current, alert].slice(-MAX_VISIBLE);
      else present([alert]);
    },
    [qc, present],
  );

  // Pushed by the server the moment an alert is created for me.
  useEffect(() => {
    const since = { at: Date.now() };
    const offNew = onRealtime<AlertDto>('notification', (a) => {
      since.at = Math.max(since.at, Date.parse(a?.createdAt ?? '') || 0);
      if (isDoNotDisturb()) {
        // Still counted (badge + Alerts page), just no pop-up.
        void qc.invalidateQueries({ queryKey: ['notifications'] });
        if (a?.id) firstSight(a.id);
        return;
      }
      show(a);
    });
    // Back online after the connection dropped: alerts created meanwhile pop up too (never older ones).
    const offConnect = onRealtime('connect', () => {
      const from = since.at - 5_000;
      void get<AlertPage>('/notifications', { tab: 'unread', limit: 10 })
        .then((page) => {
          const missed = page.items.filter((a) => Date.parse(a.createdAt) > from).reverse();
          for (const a of missed) {
            since.at = Math.max(since.at, Date.parse(a.createdAt));
            if (isDoNotDisturb()) firstSight(a.id);
            else show(a);
          }
        })
        .catch(() => undefined);
    });
    // Taken back or settled meanwhile (e.g. a cancelled pairing request): its pop-up goes too.
    const offGone = onRealtime<{ link?: string }>('notification.withdrawn', (p) => {
      if (!p?.link) return;
      waiting.current = waiting.current.filter((a) => a.link !== p.link);
      setItems((xs) => xs.map((x) => (x.alert.link === p.link ? { ...x, leaving: true } : x)));
      window.setTimeout(() => setItems((xs) => xs.filter((x) => x.alert.link !== p.link)), 220);
    });
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !waiting.current.length) return;
      const list = waiting.current;
      waiting.current = [];
      present(list);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      offNew();
      offConnect();
      offGone();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [qc, show, present]);

  const open = useCallback(
    (a: ShownAlert) => {
      dismiss(a.id);
      void post(`/notifications/${a.id}/read`)
        .then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))
        .catch(() => undefined);
      nav(a.link || '/alerts');
    },
    [dismiss, nav, qc],
  );

  const api = useMemo<AlertToastApi>(() => ({ show }), [show]);
  return (
    <Ctx.Provider value={api}>
      {children}
      {createPortal(
        <div className="alert-toasts" aria-live="polite" aria-label="New alerts">
          {items.map(({ alert, leaving }) => (
            <AlertToastCard key={alert.id} alert={alert} leaving={leaving} onOpen={() => open(alert)} onClose={() => dismiss(alert.id)} />
          ))}
        </div>,
        document.body,
      )}
    </Ctx.Provider>
  );
}

function AlertToastCard({ alert, leaving, onOpen, onClose }: { alert: ShownAlert; leaving: boolean; onOpen: () => void; onClose: () => void }) {
  const approval = isApproval(alert);
  const [paused, setPaused] = useState(false);
  const left = useRef(SHOW_MS);
  const startedAt = useRef(Date.now());

  // Counts down only while not hovered / focused; the bar below pauses with it.
  useEffect(() => {
    if (paused || leaving) return;
    startedAt.current = Date.now();
    const t = window.setTimeout(onClose, left.current);
    return () => {
      window.clearTimeout(t);
      left.current = Math.max(0, left.current - (Date.now() - startedAt.current));
    };
  }, [paused, leaving, onClose]);

  return (
    <div
      className={`alert-toast ${approval ? 'is-approval' : 'is-other'}${leaving ? ' is-leaving' : ''}${paused ? ' is-paused' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${alert.title}. Open alert`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        } else if (e.key === 'Escape') onClose();
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <span className="alert-toast-ic" aria-hidden="true">
        <Icon name={approval ? 'checkCircle' : 'bell'} size={18} />
      </span>
      <span className="alert-toast-main">
        <span className="alert-toast-meta">
          {alert.fromLabel || 'System'} · {agoLabel(alert.createdAt)}
        </span>
        <span className="alert-toast-title">{alert.title}</span>
        {alert.body && <span className="alert-toast-body">{alert.body}</span>}
        <span className="alert-toast-link">
          View alert <Icon name="arrowRight" size={13} />
        </span>
      </span>
      <button
        type="button"
        className="alert-toast-x"
        aria-label="Dismiss"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <Icon name="x" size={14} />
      </button>
      <span className="alert-toast-bar" aria-hidden="true" style={{ animationDuration: `${SHOW_MS}ms` }} />
    </div>
  );
}

/** Pop an alert up from anywhere inside the signed-in app: `useAlertToast().show(alert)`. */
export function useAlertToast(): AlertToastApi {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAlertToast outside AlertToastProvider');
  return c;
}
