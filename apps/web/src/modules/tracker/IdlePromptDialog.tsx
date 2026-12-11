import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TRACKER_IDLE_PROMPT_EVENT, type TrackerCoworker, type TrackerIdleAnswer, type TrackerIdlePromptView } from '@lexisora/shared';
import { Modal } from '@/components/ui';
import { get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';

/** How long to wait for the tracker to confirm a web answer before saying so. */
const CONFIRM_TIMEOUT_MS = 20_000;

/**
 * The desktop tracker's idle dialog ("You've been idle…"), shown on the web too: the tracker may be
 * minimised and then the dialog goes unseen. Same three choices and rules as in the tracker; the
 * answer is sent to the tracker, which applies it as if clicked there. Answering in either place
 * closes both. Mounted once in the app shell.
 */
export function TrackerIdlePromptDialog() {
  const { user } = useAuth();
  const emp = user?.employeeId ?? null;
  const [prompt, setPrompt] = useState<TrackerIdlePromptView | null>(null);
  /** "Later": hidden for this idle period only (the tracker still asks; a new idle period shows again). */
  const [hiddenSince, setHiddenSince] = useState<string | null>(null);

  useEffect(() => {
    if (!emp) return;
    let alive = true;
    const load = () =>
      get<{ prompt: TrackerIdlePromptView | null }>('/tracker/idle-prompt')
        .then((r) => alive && setPrompt(r.prompt))
        .catch(() => undefined);
    void load();
    const off = onRealtime(TRACKER_IDLE_PROMPT_EVENT, (p: unknown) => setPrompt((p as TrackerIdlePromptView | null) ?? null));
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      off();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [emp]);

  if (!emp || !prompt || prompt.since === hiddenSince) return null;
  return <IdleAnswerDialog key={prompt.since} prompt={prompt} onHide={() => setHiddenSince(prompt.since)} />;
}

function IdleAnswerDialog({ prompt, onHide }: { prompt: TrackerIdlePromptView; onHide: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [step, setStep] = useState<'main' | 'internal' | 'other'>('main');
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => void (timer.current && window.clearTimeout(timer.current)), []);
  // "Internal meeting": the same coworker list the tracker shows.
  const coworkers = useQuery({
    queryKey: ['tracker', 'idle-coworkers'],
    queryFn: () => get<TrackerCoworker[]>('/tracker/idle-prompt/coworkers'),
    enabled: step === 'internal',
    staleTime: 10 * 60_000,
  });
  const shown = (coworkers.data ?? []).filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));
  const canSendOther = !busy && note.trim().length > 0;

  const answer = async (resolution: TrackerIdleAnswer['resolution'], withNote?: string) => {
    setBusy(true);
    setErr(null);
    try {
      await post('/tracker/idle-prompt/answer', {
        since: prompt.since,
        resolution,
        ...(withNote ? { note: withNote.slice(0, 140) } : {}),
      } satisfies TrackerIdleAnswer);
      // The tracker applies it and reports the dialog closed (this popup then disappears).
      setWaiting(true);
      toast(resolution === 'WORKING' ? 'Submitted · counted as active time' : resolution === 'BREAK' ? 'Submitted · counted as a break (not active time)' : 'Submitted · idle time logged');
      void qc.invalidateQueries({ queryKey: ['tracker'] });
      timer.current = window.setTimeout(() => {
        setWaiting(false);
        setBusy(false);
        setErr("Your tracker didn't confirm. Check that Lexisora Tracker is open and online, then try again or answer in the tracker.");
      }, CONFIRM_TIMEOUT_MS);
    } catch (e) {
      setBusy(false);
      toastError(e);
    }
  };
  const sendOther = () => {
    if (canSendOther) void answer('WORKING', note.trim());
  };
  const breaks = (
    <>
      <button className="btn btn-secondary" disabled={busy} onClick={() => void answer('BREAK')}>Tea break</button>
      <button className="btn btn-secondary" disabled={busy} onClick={() => void answer('BREAK')}>Lunch break</button>
    </>
  );

  return (
    <Modal title={prompt.title} onClose={onHide}>
      <div className="dialog-body">
        {prompt.body} <span className="faint">From your desktop tracker · answer here or in the tracker.</span>
      </div>
      {waiting ? (
        <div className="faint" role="status" style={{ fontSize: 13 }}>Sending to your tracker…</div>
      ) : step === 'other' ? (
        <div className="stack" style={{ gap: 10 }}>
          <div className="field">
            <label htmlFor="trk-idle-note">Reason (required)</label>
            <input
              id="trk-idle-note"
              className="input"
              maxLength={140}
              autoFocus
              value={note}
              placeholder="e.g. Waiting for a task · system update"
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && sendOther()}
            />
            <div className="field-hint row-between">
              <span>Counts as active time right away · your lead can see the reason.</span>
              <span className="tnum">{note.length}/140</span>
            </div>
          </div>
          <div className="dialog-actions" style={{ marginTop: 0 }}>
            <button className="btn btn-secondary" disabled={busy} onClick={() => setStep('main')}>Back</button>
            <button className="btn btn-primary" disabled={!canSendOther} onClick={sendOther}>Submit</button>
          </div>
        </div>
      ) : step === 'internal' ? (
        <div className="stack" style={{ gap: 8 }}>
          <input id="trk-idle-coworker" className="input" autoFocus placeholder="Search coworkers…" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="stack" style={{ gap: 6, maxHeight: 260, overflowY: 'auto' }}>
            {coworkers.isError ? (
              <div className="field-hint">Couldn't load coworkers · try again</div>
            ) : coworkers.isLoading ? (
              <div className="field-hint">Loading…</div>
            ) : !shown.length ? (
              <div className="field-hint">No matches</div>
            ) : (
              shown.slice(0, 50).map((c) => (
                <button key={c.id} className="btn btn-secondary" disabled={busy} onClick={() => void answer('WORKING', `Internal meeting with ${c.name}`)}>
                  {c.name}
                </button>
              ))
            )}
          </div>
          <button className="btn btn-secondary" disabled={busy} onClick={() => setStep('main')}>Back</button>
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {prompt.claimsAllowed ? (
            <>
              <button className="btn btn-secondary" disabled={busy} onClick={() => void answer('WORKING', 'Client meeting')}>Client meeting</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => { setQ(''); setStep('internal'); }}>Internal meeting</button>
              {breaks}
              <button className="btn btn-primary" disabled={busy} onClick={() => { setNote(''); setStep('other'); }}>Others</button>
            </>
          ) : (
            <>
              {breaks}
              <button className="btn btn-primary" disabled={busy} onClick={() => void answer('IDLE')}>Mark as idle &amp; resume</button>
            </>
          )}
        </div>
      )}
      {err && <div className="field-error">{err}</div>}
    </Modal>
  );
}
