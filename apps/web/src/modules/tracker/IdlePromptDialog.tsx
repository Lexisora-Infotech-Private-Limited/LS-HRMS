import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { idleReasonResolution, TRACKER_IDLE_PROMPT_EVENT, type IdleReasonNode, type TrackerIdleAnswer, type TrackerIdlePromptView } from '@lexisora/shared';
import { IdleReasonPicker, useIdleReasons } from '@/modules/time/IdleReasonPicker';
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
  // Same buttons as the tracker (Admin › Idle reasons, my role); with claims off only breaks + Mark as idle.
  const all = useIdleReasons();
  const reasons = prompt.claimsAllowed ? all : withoutClaims(all);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => void (timer.current && window.clearTimeout(timer.current)), []);

  const answer = async (option: IdleReasonNode, note: string) => {
    const resolution = idleReasonResolution(option.kind);
    setBusy(true);
    setErr(null);
    try {
      await post('/tracker/idle-prompt/answer', { since: prompt.since, resolution, ...(note ? { note: note.slice(0, 140) } : {}) } satisfies TrackerIdleAnswer);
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

  return (
    <Modal title={prompt.title} onClose={onHide}>
      <div className="dialog-body">
        {prompt.body} <span className="faint">From your desktop tracker · answer here or in the tracker.</span>
      </div>
      {waiting ? (
        <div className="faint" role="status" style={{ fontSize: 13 }}>Sending to your tracker…</div>
      ) : (
        <IdleReasonPicker reasons={reasons} busy={busy} onPick={(o, note) => void answer(o, note)} />
      )}
      {err && <div className="field-error">{err}</div>}
    </Modal>
  );
}

/** Idle claims turned off: options that count as active time are left out; "Mark as idle & resume" is offered. */
function withoutClaims(nodes: IdleReasonNode[]): IdleReasonNode[] {
  const out = nodes
    .map((n) => (n.kind === 'GROUP' ? { ...n, children: (n.children ?? []).filter((c) => c.kind !== 'WORK') } : n))
    .filter((n) => (n.kind === 'GROUP' ? (n.children?.length ?? 0) > 0 : n.kind !== 'WORK'));
  return [...out, { id: 'mark-idle', label: 'Mark as idle & resume', kind: 'IDLE', note: 'NONE', pickCoworker: false }];
}
