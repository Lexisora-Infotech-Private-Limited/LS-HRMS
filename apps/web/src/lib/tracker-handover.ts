import { TRACKER_PROTOCOL, type TrackerHandoverCreated } from '@lexisora/shared';
import { post } from './api';
import { isInstalledApp } from './pwa';

/** Phones, tablets and the installed mobile app have no desktop tracker. */
function onDesktop(): boolean {
  if (typeof navigator === 'undefined' || isInstalledApp()) return false;
  const ua = navigator.userAgent;
  return !/Android|iPhone|iPad|iPod|Mobile/i.test(ua) && /Windows|Macintosh|Linux|CrOS/i.test(ua);
}

/** The server's one-time code lives 2 minutes: older than this, ask for a fresh one before opening. */
const TOKEN_FRESH_MS = 90_000;

type Pending = { token: string; at: number };
let pending: Pending | null = null;
const listeners = new Set<() => void>();
const setPending = (p: Pending | null) => {
  pending = p;
  listeners.forEach((l) => l());
};

/** For the themed "Connect Lexisora Tracker" dialog (TrackerHandoverDialog). */
export const trackerHandoverStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => pending,
};

async function newToken(): Promise<string | null> {
  try {
    return (await post<TrackerHandoverCreated>('/devices/tracker-handover')).token;
  } catch {
    return null; // not an employee, or offline: nothing to hand over
  }
}

function openTrackerLink(token: string) {
  const link = `${TRACKER_PROTOCOL}://handover?t=${encodeURIComponent(token)}`;
  // Chromium (Chrome, Edge) shows its "Open app?" prompt and stays on the page, or does nothing when the
  // tracker isn't installed. Other browsers would show an error page for an unknown scheme, so they
  // get the link in a hidden frame instead.
  if (/Chrome|Chromium|Edg\//.test(navigator.userAgent)) {
    window.location.href = link;
    return;
  }
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  frame.src = link;
  document.body.appendChild(frame);
  setTimeout(() => frame.remove(), 5_000);
}

/**
 * "The tracker follows who signed in on the web on this PC": after a web sign-in (and a web punch-in)
 * the server gives a 2-minute one-time code and the browser opens lexisora-tracker://handover?t=….
 * The browser's own "Open Lexisora Tracker?" box can't be styled, so by default our themed dialog asks
 * first and the link opens only from its button. `ask: false` (the person already clicked a "switch it
 * to me" button) opens it straight away. If the tracker on this PC is signed in as someone else, it asks
 * there whether to switch to this person. Phones, or not an employee: nothing visible happens.
 */
export async function handTrackerToMe({ ask = true }: { ask?: boolean } = {}): Promise<void> {
  if (!onDesktop()) return;
  const token = await newToken();
  if (!token) return;
  if (ask) setPending({ token, at: Date.now() });
  else openTrackerLink(token);
}

/** "Open tracker" in the dialog. */
export async function confirmTrackerHandover(): Promise<void> {
  const p = pending;
  setPending(null);
  if (!p) return;
  const token = Date.now() - p.at < TOKEN_FRESH_MS ? p.token : await newToken();
  if (token) openTrackerLink(token);
}

/** "Not now" / ×. */
export function dismissTrackerHandover(): void {
  setPending(null);
}
