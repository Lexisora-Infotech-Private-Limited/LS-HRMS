import { TRACKER_PROTOCOL, type TrackerHandoverCreated } from '@lexisora/shared';
import { post } from './api';
import { isInstalledApp } from './pwa';

/** Phones, tablets and the installed mobile app have no desktop tracker. */
function onDesktop(): boolean {
  if (typeof navigator === 'undefined' || isInstalledApp()) return false;
  const ua = navigator.userAgent;
  return !/Android|iPhone|iPad|iPod|Mobile/i.test(ua) && /Windows|Macintosh|Linux|CrOS/i.test(ua);
}

/**
 * "The tracker follows who signed in on the web on this PC": after a web sign-in (and a web punch-in)
 * the server gives a 2-minute one-time code and the browser opens lexisora-tracker://handover?t=….
 * The browser asks "Open Lexisora Tracker?" (tick "Always allow" once). If the tracker on this PC is
 * signed in as someone else, it asks there whether to switch to this person — no password, no pairing
 * code. Same person, no tracker installed, or not an employee: nothing visible happens.
 */
export async function handTrackerToMe(): Promise<void> {
  if (!onDesktop()) return;
  let r: TrackerHandoverCreated;
  try {
    r = await post<TrackerHandoverCreated>('/devices/tracker-handover');
  } catch {
    return; // not an employee, or offline: nothing to hand over
  }
  const link = `${TRACKER_PROTOCOL}://handover?t=${encodeURIComponent(r.token)}`;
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
