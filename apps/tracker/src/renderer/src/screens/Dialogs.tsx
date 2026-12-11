import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { CoworkerOption, IdleDialogView, ShiftDoneView, ShutdownAskView, StartPromptView, ViewState } from '@tracker-shared/ipc';
import { CONFIRM_CODES, run } from '../bridge';

/** Modal over the window below the title bar (wireframe: inset 34px 0 0 0, neutral-900 45 %). */
function Overlay({ children, labelledBy, onEscape }: { children: ReactNode; labelledBy: string; onEscape?: () => void }) {
  useEffect(() => {
    if (!onEscape) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onEscape]);
  return (
    <div className="tw-overlay" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
      <div className="dialog tw-dialog">{children}</div>
    </div>
  );
}

/**
 * "You were idle": five answers while claims are allowed —
 *   Client meeting      → IDLE_WORK claim, note "Client meeting"
 *   Internal meeting     → pick a coworker → IDLE_WORK claim, note "Internal meeting with <name>"
 *   Tea break / Lunch break → BREAK
 *   Others               → type a reason → IDLE_WORK claim with that note
 * No approval step: the claims count as active time once submitted; the lead sees the reason and can mark it "not work".
 * With idle claims turned off by HR, only the two break buttons and a plain "Mark as idle & resume"
 * (deducted, no review) are offered.
 */
export function IdleDialog({ idle }: { idle: IdleDialogView }) {
  const [step, setStep] = useState<'main' | 'internal' | 'other'>('main');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [coworkers, setCoworkers] = useState<CoworkerOption[] | null>(null);
  const [coworkersError, setCoworkersError] = useState<string | null>(null);
  const [q, setQ] = useState('');

  const resolve = async (resolution: 'WORKING' | 'BREAK' | 'IDLE', withNote?: string) => {
    setBusy(true);
    await run({ type: 'idle.resolve', resolution, ...(withNote ? { note: withNote.slice(0, 140) } : {}) });
    setBusy(false);
  };

  const openInternal = () => {
    setStep('internal');
    setQ('');
    if (!coworkers && !busy) {
      setCoworkersError(null);
      void run<CoworkerOption[]>({ type: 'idle.coworkers' }).then((r) => {
        if (r.ok) setCoworkers(r.data ?? []);
        else setCoworkersError(r.error);
      });
    }
  };

  const canSendOther = !busy && note.trim().length > 0;
  const sendOther = () => {
    if (canSendOther) void resolve('WORKING', note.trim());
  };

  const shown = (coworkers ?? []).filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <Overlay labelledBy="tw-idle-title">
      <div className="dialog-title" id="tw-idle-title">
        {idle.title}
      </div>
      <div className="dialog-body">{idle.body}</div>
      {step === 'other' ? (
        <div className="tw-stack">
          <div className="field">
            <label htmlFor="tw-idle-note">Reason (required)</label>
            <input
              id="tw-idle-note"
              className="input"
              maxLength={140}
              value={note}
              autoFocus
              placeholder="e.g. Waiting for a task · system update"
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendOther();
              }}
            />
            <div className="field-hint tw-row-between">
              <span>Counts as active time right away · your lead can see the reason.</span>
              <span className="tw-tnum">{note.length}/140</span>
            </div>
          </div>
          <div className="tw-grid-2">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setStep('main')}>
              Back
            </button>
            <button type="button" className="btn btn-primary" disabled={!canSendOther} onClick={sendOther}>
              Submit
            </button>
          </div>
        </div>
      ) : step === 'internal' ? (
        <div className="tw-stack">
          <input className="input" autoFocus placeholder="Search coworkers…" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="tw-idle-coworkers">
            {coworkersError ? (
              <div className="field-hint">{coworkersError}</div>
            ) : !coworkers ? (
              <div className="field-hint">Loading…</div>
            ) : !shown.length ? (
              <div className="field-hint">No matches</div>
            ) : (
              shown.slice(0, 50).map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void resolve('WORKING', `Internal meeting with ${c.name}`)}
                >
                  {c.name}
                </button>
              ))
            )}
          </div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setStep('main')}>
            Back
          </button>
        </div>
      ) : (
        <div className="tw-stack">
          {idle.claimsAllowed ? (
            <>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void resolve('WORKING', 'Client meeting')}>
                Client meeting
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={openInternal}>
                Internal meeting
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void resolve('BREAK')}>
                Tea break
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void resolve('BREAK')}>
                Lunch break
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => {
                  setNote('');
                  setStep('other');
                }}
              >
                Others
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void resolve('BREAK')}>
                Tea break
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void resolve('BREAK')}>
                Lunch break
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void resolve('IDLE')}>
                Mark as idle &amp; resume
              </button>
            </>
          )}
        </div>
      )}
    </Overlay>
  );
}

/** "Start your day?" — shown when the PC starts or wakes and the user isn't punched in yet. */
export function StartPromptDialog({ prompt }: { prompt: StartPromptView }) {
  const [busy, setBusy] = useState(false);
  const answer = async (action: 'punchIn' | 'dismiss') => {
    setBusy(true);
    await run({ type: 'startPrompt', action });
    setBusy(false);
  };
  return (
    <Overlay labelledBy="tw-start-title" onEscape={() => void answer('dismiss')}>
      <div className="dialog-title" id="tw-start-title">
        {prompt.title}
      </div>
      <div className="dialog-body">{prompt.body}</div>
      {prompt.canPunch && prompt.blocked && <div className="field-error">{prompt.blocked}</div>}
      <div className="dialog-actions">
        {prompt.canPunch ? (
          <>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void answer('dismiss')}>
              Not now
            </button>
            <button type="button" className="btn btn-primary" autoFocus disabled={busy || !!prompt.blocked} onClick={() => void answer('punchIn')}>
              {busy ? 'Punching in…' : 'Punch in'}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" autoFocus disabled={busy} onClick={() => void answer('dismiss')}>
            OK
          </button>
        )}
      </div>
    </Overlay>
  );
}

/**
 * "Your shift time is complete" — once a day when today's worked time reaches the shift's required time.
 * It pops up on its own, so "Continue working" has the focus: Enter never punches out by accident.
 */
export function ShiftDoneDialog({ view }: { view: ShiftDoneView }) {
  const [busy, setBusy] = useState<'continue' | 'punchOut' | null>(null);
  const answer = async (action: 'continue' | 'punchOut') => {
    setBusy(action);
    await run({ type: 'shiftDone', action });
    setBusy(null);
  };
  return (
    <Overlay labelledBy="tw-shiftdone-title" onEscape={busy ? undefined : () => void answer('continue')}>
      <div className="dialog-title" id="tw-shiftdone-title">
        {view.title}
      </div>
      <div className="dialog-body">{view.body}</div>
      <div className="dialog-actions">
        {view.canPunch ? (
          <>
            <button type="button" className="btn btn-secondary" autoFocus disabled={!!busy} onClick={() => void answer('continue')}>
              Continue working
            </button>
            <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void answer('punchOut')}>
              {busy === 'punchOut' ? 'Punching out…' : 'Punch out'}
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" autoFocus disabled={!!busy} onClick={() => void answer('continue')}>
            OK
          </button>
        )}
      </div>
    </Overlay>
  );
}

/**
 * "You haven't punched out" — Windows is shutting down / restarting / signing out while still punched
 * in (Windows waits on its "preventing shutdown" screen). Punch out (done for the day), take a break
 * (back later), or keep working (shutdown cancelled).
 */
export function ShutdownAskDialog({ view }: { view: ShutdownAskView }) {
  const [busy, setBusy] = useState<'punchOut' | 'break' | 'keep' | null>(null);
  const answer = async (action: 'punchOut' | 'break' | 'keep') => {
    setBusy(action);
    await run({ type: 'shutdownAsk', action });
    setBusy(null);
  };
  return (
    <Overlay labelledBy="tw-shutdown-title" onEscape={busy ? undefined : () => void answer('keep')}>
      <div className="dialog-title" id="tw-shutdown-title">
        {view.title}
      </div>
      <div className="dialog-body">{view.body}</div>
      <div className="tw-stack">
        <button type="button" className="btn btn-primary" autoFocus disabled={!!busy} onClick={() => void answer('punchOut')}>
          {busy === 'punchOut' ? 'Punching out…' : 'Punch out'}
        </button>
        <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void answer('break')}>
          {busy === 'break' ? 'Starting break…' : 'Take a break'}
        </button>
        <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void answer('keep')}>
          Keep working
        </button>
      </div>
    </Overlay>
  );
}

export function ConfirmDialog(props: {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}) {
  return (
    <Overlay labelledBy="tw-confirm-title" onEscape={props.onCancel}>
      <div className="dialog-title" id="tw-confirm-title">
        {props.title}
      </div>
      <div className="dialog-body">{props.body}</div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={props.onCancel}>
          {props.cancelLabel ?? 'Cancel'}
        </button>
        <button type="button" className="btn btn-primary" autoFocus onClick={() => void props.onConfirm()}>
          {props.confirmLabel}
        </button>
      </div>
    </Overlay>
  );
}

/** Someone else signed in on the web portal on this PC: switch the tracker to them? (lexisora-tracker://handover) */
export function HandoverDialog({ h }: { h: NonNullable<ViewState['handover']> }) {
  const answer = (accept: boolean) => void run({ type: 'handover.answer', accept }, { silent: true });
  const consequence = !h.punchedIn
    ? `${h.current} will be signed out of this tracker.`
    : h.monitorOnly
      ? `${h.current} is punched in with biometric. Tracking stops for them on this PC and they will be signed out of this tracker.`
      : `${h.current} is punched in. They will be signed out of this tracker and put on break; their time so far is saved first.`;
  return (
    <Overlay labelledBy="tw-handover-title" onEscape={h.busy ? undefined : () => answer(false)}>
      <div className="dialog-title" id="tw-handover-title">
        {h.punchedIn ? `${h.current} is still working on this tracker` : 'Someone is already signed in'}
      </div>
      <div className="dialog-body">
        <b>{h.next}</b> signed in on the web portal on this PC, but the tracker is signed in as <b>{h.current}</b>. Do you want to switch the tracker to{' '}
        <b>{h.next}</b>? {consequence}
      </div>
      {h.error && (
        <div className="field-error" role="alert">
          {h.error}
        </div>
      )}
      <div className="dialog-actions">
        {/* Cancel has the focus: this dialog pops up on its own (a link), so Enter must never switch the account. */}
        <button type="button" className="btn btn-secondary" autoFocus disabled={h.busy} onClick={() => answer(false)}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={h.busy} onClick={() => answer(true)}>
          {h.busy ? 'Switching…' : 'OK, switch account'}
        </button>
      </div>
    </Overlay>
  );
}

type SwitchConfirm ={ current: string; next: string; punchedIn: boolean; monitorOnly: boolean };

/**
 * "Switch account" (a shared or borrowed PC): sign in with another account on this paired tracker.
 * Step 1 checks the email + password; step 2 warns who is signed in now and asks to switch.
 * No pairing code: this PC is already a paired company device.
 */
export function SwitchAccountDialog({ current, onClose }: { current: string; onClose: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<SwitchConfirm | null>(null);
  const cmd = { type: 'account.switch' as const, workspace: workspace.trim(), email: email.trim(), password };

  const check = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !email.trim() || !password) return;
    setBusy(true);
    setError(null);
    const r = await run(cmd, { silent: true });
    setBusy(false);
    if (r.ok) return onClose();
    if (r.code === CONFIRM_CODES.switchAccount) setConfirm(r.meta as SwitchConfirm);
    else setError(r.error);
  };

  const doSwitch = async () => {
    setBusy(true);
    setError(null);
    const r = await run({ ...cmd, confirmed: true }, { silent: true });
    setBusy(false);
    if (r.ok) return onClose();
    setConfirm(null);
    setError(r.error);
  };

  if (confirm) {
    const consequence = !confirm.punchedIn
      ? `${confirm.current} will be signed out of this tracker.`
      : confirm.monitorOnly
        ? `${confirm.current} is punched in with biometric. Tracking stops for them on this PC and they will be signed out of this tracker.`
        : `${confirm.current} is punched in. They will be signed out of this tracker and put on break; their time so far is saved first.`;
    return (
      <Overlay labelledBy="tw-switch-title" onEscape={busy ? undefined : () => setConfirm(null)}>
        <div className="dialog-title" id="tw-switch-title">
          Someone is already signed in
        </div>
        <div className="dialog-body">
          <b>{confirm.current}</b> is already signed in on this tracker. Do you want to switch to <b>{confirm.next}</b>? {consequence}
        </div>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm(null)}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" autoFocus disabled={busy} onClick={() => void doSwitch()}>
            {busy ? 'Switching…' : 'OK, switch account'}
          </button>
        </div>
      </Overlay>
    );
  }

  return (
    <Overlay labelledBy="tw-switch-title" onEscape={busy ? undefined : onClose}>
      <form className="tw-stack" onSubmit={check} noValidate>
        <div className="dialog-title" id="tw-switch-title">
          Switch account
        </div>
        <div className="dialog-body">
          Signed in now: <b>{current}</b>. Sign in with your own HRMS account to use this tracker. No pairing code is needed on this PC.
        </div>
        <div className="field">
          <label htmlFor="tw-sw-email">Official email</label>
          <input id="tw-sw-email" className="input" type="email" value={email} autoFocus spellCheck={false} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="tw-sw-pw">Password</label>
          <input
            id="tw-sw-pw"
            className="input"
            type="password"
            value={password}
            autoComplete="off"
            aria-invalid={error ? true : undefined}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="tw-sw-ws">
            Workspace <span className="tw-muted-11">(optional)</span>
          </label>
          <input id="tw-sw-ws" className="input" value={workspace} spellCheck={false} placeholder="yourcompany.hrms.app" onChange={(e) => setWorkspace(e.target.value)} />
        </div>
        {error && (
          <div className="field-error" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !email.trim() || !password}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </div>
      </form>
    </Overlay>
  );
}

/** "{N} entries not synced — connect first", with the "Unpair anyway (discard)" escape that needs UNPAIR typed (spec T7). */
export function UnpairOfflineDialog({ message, onCancel, onDiscard }: { message: string; onCancel: () => void; onDiscard: () => void }) {
  const [discarding, setDiscarding] = useState(false);
  const [typed, setTyped] = useState('');
  return (
    <Overlay labelledBy="tw-unpair-title" onEscape={onCancel}>
      <div className="dialog-title" id="tw-unpair-title">
        {message}
      </div>
      <div className="dialog-body">
        Unsynced time stays encrypted on this PC until it reaches the server. Connect to the internet and try again.
      </div>
      {discarding ? (
        <div className="tw-stack">
          <div className="field">
            <label htmlFor="tw-unpair-typed">Type UNPAIR to discard the unsynced entries</label>
            <input id="tw-unpair-typed" className="input" value={typed} autoFocus spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" disabled={typed.trim() !== 'UNPAIR'} onClick={onDiscard}>
              Unpair &amp; discard
            </button>
          </div>
        </div>
      ) : (
        <div className="dialog-actions tw-actions-split">
          <button type="button" className="tw-link tw-link-danger" onClick={() => setDiscarding(true)}>
            Unpair anyway (discard)
          </button>
          <button type="button" className="btn btn-primary" autoFocus onClick={onCancel}>
            OK
          </button>
        </div>
      )}
    </Overlay>
  );
}
