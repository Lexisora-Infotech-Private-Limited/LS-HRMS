import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_IDLE_REASONS, idleReasonNote, type IdleReasonNode, type TrackerCoworker } from '@lexisora/shared';
import { get } from '@/lib/api';
import { onRealtime } from '@/lib/socket';

const KEY = ['idle-reasons', 'me'] as const;

/** My idle popup buttons (Admin › Idle reasons, filtered for my role). Refreshes when an admin changes them. */
export function useIdleReasons(enabled = true): IdleReasonNode[] {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => get<IdleReasonNode[]>('/idle-reasons/me'), enabled, staleTime: 5 * 60_000 });
  useEffect(() => onRealtime('idleReasons.updated', () => void qc.invalidateQueries({ queryKey: KEY })), [qc]);
  return q.data?.length ? q.data : DEFAULT_IDLE_REASONS;
}

/**
 * The idle popup's buttons, the same in the web and the desktop tracker: groups (Meeting, Break) open
 * their options; an option is answered at once, or after picking a coworker / typing a note when it asks.
 * `onPick` gets the option and the note to save ("Internal meeting with Arjun Mehta", "Others · …").
 */
export function IdleReasonPicker({ reasons, busy, onPick }: { reasons: IdleReasonNode[]; busy: boolean; onPick: (option: IdleReasonNode, note: string) => void }) {
  const [group, setGroup] = useState<IdleReasonNode | null>(null);
  const [option, setOption] = useState<IdleReasonNode | null>(null);
  const [coworker, setCoworker] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const askingCoworker = !!option?.pickCoworker && !coworker;
  const askingNote = !!option && option.note !== 'NONE' && !askingCoworker;
  const coworkers = useQuery({
    queryKey: ['tracker', 'idle-coworkers'],
    queryFn: () => get<TrackerCoworker[]>('/tracker/idle-prompt/coworkers'),
    enabled: askingCoworker,
    staleTime: 10 * 60_000,
  });
  const shown = (coworkers.data ?? []).filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));

  const pick = (o: IdleReasonNode) => {
    if (o.kind === 'GROUP') return setGroup(o);
    setOption(o);
    setCoworker(null);
    setNote('');
    setQ('');
    if (!o.pickCoworker && o.note === 'NONE') onPick(o, idleReasonNote(o));
  };
  const chooseCoworker = (name: string) => {
    if (!option) return;
    if (option.note === 'NONE') return onPick(option, idleReasonNote(option, { coworker: name }));
    setCoworker(name);
  };
  const back = () => {
    if (option) {
      setOption(null);
      setCoworker(null);
    } else setGroup(null);
  };
  const canSend = !busy && (option?.note !== 'REQUIRED' || note.trim().length > 0);
  const send = () => {
    if (option && canSend) onPick(option, idleReasonNote(option, { coworker, text: note }));
  };

  if (askingNote && option) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div className="field">
          <label htmlFor="idle-reason-note">
            {option.label}
            {coworker ? ` with ${coworker}` : ''} · {option.note === 'REQUIRED' ? 'reason (required)' : 'note (optional)'}
          </label>
          <input
            id="idle-reason-note"
            className="input"
            maxLength={120}
            autoFocus
            value={note}
            placeholder="e.g. Waiting for a task · system update"
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
          />
          <div className="field-hint row-between">
            <span>{option.kind === 'BREAK' ? 'Counted as a break.' : option.kind === 'IDLE' ? 'Cut from your worked time.' : 'Counts as active time right away · your lead can see the reason.'}</span>
            <span className="tnum">{note.length}/120</span>
          </div>
        </div>
        <div className="dialog-actions" style={{ marginTop: 0 }}>
          <button className="btn btn-secondary" disabled={busy} onClick={back}>Back</button>
          <button className="btn btn-primary" disabled={!canSend} onClick={send}>Submit</button>
        </div>
      </div>
    );
  }
  if (askingCoworker) {
    return (
      <div className="stack" style={{ gap: 8 }}>
        <input id="idle-reason-coworker" className="input" autoFocus placeholder="Search coworkers…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="stack" style={{ gap: 6, maxHeight: 260, overflowY: 'auto' }}>
          {coworkers.isError ? (
            <div className="field-hint">Couldn't load coworkers · try again</div>
          ) : coworkers.isLoading ? (
            <div className="field-hint">Loading…</div>
          ) : !shown.length ? (
            <div className="field-hint">No matches</div>
          ) : (
            shown.slice(0, 50).map((c) => (
              <button key={c.id} className="btn btn-secondary" disabled={busy} onClick={() => chooseCoworker(c.name)}>
                {c.name}
              </button>
            ))
          )}
        </div>
        <button className="btn btn-secondary" disabled={busy} onClick={back}>Back</button>
      </div>
    );
  }
  const list = group?.children ?? reasons;
  return (
    <div className="stack" style={{ gap: 8 }}>
      {group && <div className="faint" style={{ fontSize: 13 }}>{group.label}</div>}
      <div className="time-idle-choices">
        {list.map((o) => (
          <button key={o.id} className="btn btn-secondary" disabled={busy} onClick={() => pick(o)}>
            {o.label}
            {o.kind === 'GROUP' ? ' ›' : ''}
          </button>
        ))}
      </div>
      {group && (
        <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={back}>
          Back
        </button>
      )}
    </div>
  );
}
