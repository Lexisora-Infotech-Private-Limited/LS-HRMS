import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { PRESENCE_ACTIVITY_LABELS, PRESENCE_LABELS, PRESENCE_MENU_LABELS, type PresenceSelf, type PresenceStatus } from '@lexisora/shared';
import { presenceKeys, setMyPresence, usePresenceSelf } from '@/lib/presence';
import { useToast } from '@/lib/toast';
import { Icon } from './icons';
import { PresenceDot, untilText } from './presence-dot';
import { Modal } from './ui';

export { PresenceDot, PresenceRing, presenceRingStyle, presenceText, untilText } from './presence-dot';

/** The order of the "set status" menu (as in Teams). */
export const MENU_STATUSES: PresenceStatus[] = ['AVAILABLE', 'BUSY', 'DO_NOT_DISTURB', 'BE_RIGHT_BACK', 'AWAY', 'OFFLINE'];

/** My status as I see it: a chosen one (with its menu wording) or the automatic one. */
export function selfLabel(s: PresenceSelf | undefined): string {
  if (!s) return '';
  if (s.punchedOut) return PRESENCE_MENU_LABELS.OFFLINE;
  if (s.manual) return PRESENCE_MENU_LABELS[s.manual];
  if (s.auto === 'BUSY' && s.activity) return PRESENCE_ACTIVITY_LABELS[s.activity];
  return PRESENCE_LABELS[s.auto === 'OFFLINE' ? 'AVAILABLE' : s.auto];
}
/** Second line under my status: when a chosen status ends, or when my meeting ends. */
export function selfSubLabel(s: PresenceSelf | undefined): string {
  if (!s) return '';
  if (s.punchedOut) return 'punched out · automatic';
  if (s.manual) return s.until ? untilText(s.until) : '';
  if (s.auto === 'BUSY') return s.activityUntil ? `${untilText(s.activityUntil)} · automatic` : 'automatic';
  return 'automatic';
}
/** The colour I see for myself ("Appear offline" or punched out: grey; automatic Available / Away / Busy). */
export const selfStatus = (s: PresenceSelf | undefined): PresenceStatus => (!s ? 'AVAILABLE' : s.punchedOut ? 'OFFLINE' : (s.manual ?? (s.auto === 'OFFLINE' ? 'AVAILABLE' : s.auto)));

function useSetStatus() {
  const qc = useQueryClient();
  const { toastError } = useToast();
  return async (status: PresenceStatus | null, until: string | null = null) => {
    try {
      qc.setQueryData(presenceKeys.me, await setMyPresence({ status, until }));
    } catch (e) {
      toastError(e);
    }
  };
}

/**
 * Status section of the profile menu (Teams-style): the current status, a list to change it,
 * "Duration" (a status until a time) and "Reset status" (back to automatic).
 */
export function StatusMenuSection({ onDone }: { onDone: () => void }) {
  const me = usePresenceSelf().data;
  const set = useSetStatus();
  const [open, setOpen] = useState(false);
  const [duration, setDuration] = useState(false);
  const current = selfStatus(me);
  return (
    <>
      <button type="button" className="pm-status" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <PresenceDot status={current} size={16} />
        <span className="pm-status-text">
          <span>{selfLabel(me) || 'Available'}</span>
          {selfSubLabel(me) && <span className="pm-until">{selfSubLabel(me)}</span>}
        </span>
        <Icon name="chevronDown" size={14} className={`pm-chev${open ? ' open' : ''}`} />
      </button>
      {open && (
        <div className="pm-list" role="group" aria-label="Set status">
          {me?.punchedOut && <div className="pm-note">You're punched out, so you show as offline. Punch in to change your status.</div>}
          {MENU_STATUSES.map((s) => (
            <button
              type="button"
              key={s}
              role="menuitemradio"
              disabled={me?.punchedOut}
              aria-checked={me?.manual === s}
              className={me?.manual === s ? 'on' : undefined}
              onClick={() => {
                void set(s);
                onDone();
              }}
            >
              <PresenceDot status={s} size={14} />
              <span>{PRESENCE_MENU_LABELS[s]}</span>
            </button>
          ))}
          <div className="pm-sep" />
          <button type="button" disabled={me?.punchedOut} onClick={() => setDuration(true)}>
            <Icon name="clock" size={15} />
            <span>Duration</span>
          </button>
          <button
            type="button"
            disabled={!me?.manual}
            onClick={() => {
              void set(null);
              onDone();
            }}
          >
            <Icon name="refresh" size={15} />
            <span>Reset status</span>
          </button>
        </div>
      )}
      {duration &&
        createPortal(
        <DurationDialog
          initial={me?.manual ?? 'BUSY'}
          onClose={() => setDuration(false)}
          onSaved={() => {
            setDuration(false);
            onDone();
          }}
        />,
        document.body,
      )}
    </>
  );
}

const DURATIONS = [
  { key: '30m', label: '30 minutes' },
  { key: '1h', label: '1 hour' },
  { key: '2h', label: '2 hours' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'custom', label: 'Custom' },
] as const;
type DurationKey = (typeof DURATIONS)[number]['key'];

function endOf(key: DurationKey, custom: string): Date | null {
  const now = new Date();
  if (key === '30m') return new Date(now.getTime() + 30 * 60_000);
  if (key === '1h') return new Date(now.getTime() + 60 * 60_000);
  if (key === '2h') return new Date(now.getTime() + 2 * 60 * 60_000);
  if (key === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
  if (key === 'week') {
    // To the end of Sunday.
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
    d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
    return d;
  }
  return custom ? new Date(custom) : null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Status + "Reset status after", like Teams' Duration dialog. */
function DurationDialog({ initial, onClose, onSaved }: { initial: PresenceStatus; onClose: () => void; onSaved: () => void }) {
  const set = useSetStatus();
  const [status, setStatus] = useState<PresenceStatus>(initial);
  const [key, setKey] = useState<DurationKey>('1h');
  const [custom, setCustom] = useState(() => localInput(new Date(Date.now() + 2 * 60 * 60_000)));
  const [busy, setBusy] = useState(false);
  const end = endOf(key, custom);
  const invalid = !end || Number.isNaN(end.getTime()) || end.getTime() <= Date.now();
  return (
    <Modal
      title="Duration"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || invalid}
            onClick={async () => {
              setBusy(true);
              await set(status, end!.toISOString());
              setBusy(false);
              onSaved();
            }}
          >
            Done
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="field">
          <label>Status</label>
          <div className="pm-choice-grid" role="radiogroup" aria-label="Status">
            {MENU_STATUSES.map((s) => (
              <button type="button" key={s} role="radio" aria-checked={status === s} className={`pm-choice${status === s ? ' on' : ''}`} onClick={() => setStatus(s)}>
                <PresenceDot status={s} size={14} />
                {PRESENCE_MENU_LABELS[s]}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="presence-duration">Reset status after</label>
          <select id="presence-duration" className="input" value={key} onChange={(e) => setKey(e.target.value as DurationKey)}>
            {DURATIONS.map((d) => (
              <option key={d.key} value={d.key}>{d.label}</option>
            ))}
          </select>
        </div>
        {key === 'custom' && (
          <div className="field">
            <label htmlFor="presence-until">Until</label>
            <input id="presence-until" type="datetime-local" className="input" value={custom} min={localInput(new Date())} onChange={(e) => setCustom(e.target.value)} />
          </div>
        )}
        <div className="faint" style={{ fontSize: 12.5 }}>
          {invalid ? 'Choose a time in the future.' : `You'll show as ${PRESENCE_MENU_LABELS[status].replace('Appear ', '').toLowerCase()} ${untilText(end!.toISOString())}, then go back to automatic.`}
        </div>
      </div>
    </Modal>
  );
}
