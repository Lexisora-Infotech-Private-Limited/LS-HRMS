import type { CSSProperties } from 'react';
import { PRESENCE_ACTIVITY_LABELS, PRESENCE_LABELS, PRESENCE_TONES, type PresenceActivity, type PresenceEntry, type PresenceStatus } from '@lexisora/shared';

/* Status rings and dots (kept apart from the status menu so Avatar in ui.tsx can use them without a cycle). */

const RING: Record<'green' | 'red' | 'yellow' | 'grey', string> = { green: '#13a10e', red: '#d13438', yellow: '#eaa300', grey: '#a19f9d' };

/** On avatars the whole ring takes the status colour: green, red, yellow or grey (CSS reads --presence). */
export const presenceRingStyle = (status: PresenceStatus): CSSProperties => ({ ['--presence' as string]: RING[PRESENCE_TONES[status]] });

/** A status ring laid over a round avatar the page draws itself (e.g. the comms hub). */
export function PresenceRing({ status, title, className = 'presence-ring' }: { status: PresenceStatus; title?: string; className?: string }) {
  return <i className={className} style={presenceRingStyle(status)} title={title ?? PRESENCE_LABELS[status]} aria-hidden="true" />;
}

/** Status icon for the "set status" menu (Teams-style): green tick, red, red with a bar, amber clock, grey cross. */
export function PresenceDot({ status, size = 12, title, className }: { status: PresenceStatus; size?: number; title?: string; className?: string }) {
  const tone = PRESENCE_TONES[status];
  const glyph =
    status === 'AVAILABLE' ? <path d="M4.6 8.2 7 10.5l4.4-4.6" /> :
    status === 'DO_NOT_DISTURB' ? <path d="M4.5 8h7" /> :
    status === 'BE_RIGHT_BACK' || status === 'AWAY' ? <path d="M8 4.6V8l2.2 1.6" /> :
    status === 'OFFLINE' ? <path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8" /> : null;
  return (
    <span className={`presence-dot tone-${tone}${className ? ` ${className}` : ''}`} style={{ width: size, height: size }} title={title ?? PRESENCE_LABELS[status]} role="img" aria-label={title ?? PRESENCE_LABELS[status]}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r={status === 'OFFLINE' ? 6.6 : 8} />
        {glyph}
      </svg>
    </span>
  );
}

/** "Available", or "Offline · last seen 2 h ago". */
export function presenceText(e: PresenceEntry | null): string {
  if (!e) return PRESENCE_LABELS.OFFLINE;
  if (e.activity) return activityText(e.activity, e.activityUntil);
  if (e.status !== 'OFFLINE' || !e.lastSeenAt) return PRESENCE_LABELS[e.status];
  return `${PRESENCE_LABELS.OFFLINE} · last seen ${ago(e.lastSeenAt)}`;
}

function ago(iso: string): string {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Automatic Busy: "In a call", "In a meeting · until 3:30 PM". */
export function activityText(activity: PresenceActivity, until: string | null): string {
  return `${PRESENCE_ACTIVITY_LABELS[activity]}${until ? ` · ${untilText(until)}` : ''}`;
}

/** When a chosen status ends: "until 5:30 pm", "until Fri 5 Dec, 6:00 pm". */
export function untilText(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return sameDay ? `until ${time}` : `until ${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}
