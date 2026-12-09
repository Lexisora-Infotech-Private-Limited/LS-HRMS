import { useState, type FormEvent } from 'react';
import { FOOTER_NOTE, PAIR_CONSENT, PAIR_HELP } from '@tracker-shared/copy';
import type { ViewState } from '@tracker-shared/ipc';
import { pushToast, run } from '../bridge';

/** "Sign in to track your day" (spec T1 §1). */
export function LoginScreen({ s }: { s: ViewState }) {
  const [workspace, setWorkspace] = useState(s.login.workspace);
  const [email, setEmail] = useState(s.login.email);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [server, setServer] = useState(s.serverUrl);
  const busy = s.login.busy;
  const canSubmit = !busy && email.trim() !== '' && password !== '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const r = await run({ type: 'login', workspace: workspace.trim(), email: email.trim(), password }, { silent: true });
    if (r.ok) {
      setPassword('');
      setShowPw(false);
    }
  };

  const saveServer = async () => {
    const r = await run({ type: 'server.set', url: server.trim() });
    if (r.ok) setServerOpen(false);
  };

  // The server's own reason is shown (TRACKER_NOT_ELIGIBLE included) — it says what to do next.
  const inlineError = s.login.error;

  return (
    <form className="tw-pane tw-auth" onSubmit={submit} noValidate data-screen-label="Sign in">
      <div className="tw-h1">Sign in to track your day</div>
      <div className="tw-sub">Use your Lexisora HRMS account.</div>
      {s.login.notice && (
        <div className="tw-note" role="status">
          {s.login.notice}
        </div>
      )}
      <div className="field">
        <label htmlFor="tw-email">Official email</label>
        <input
          id="tw-email"
          className="input"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          spellCheck={false}
          autoFocus={!email}
        />
      </div>
      <div className="field">
        <label htmlFor="tw-pw">Password</label>
        <div className="tw-pw">
          <input
            id="tw-pw"
            className="input"
            type={showPw ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            autoFocus={!!email}
            spellCheck={false}
            aria-invalid={inlineError ? true : undefined}
          />
          <button
            type="button"
            className="tw-pw-toggle"
            onClick={() => setShowPw((v) => !v)}
            aria-label={showPw ? 'Hide password' : 'Show password'}
            aria-pressed={showPw}
            aria-controls="tw-pw"
            title={showPw ? 'Hide password' : 'Show password'}
          >
            <EyeIcon off={showPw} />
          </button>
        </div>
      </div>
      <div className="field">
        <label htmlFor="tw-ws">
          Workspace <span className="tw-muted-11">(optional · found from your email)</span>
        </label>
        <input
          id="tw-ws"
          className="input"
          value={workspace}
          onChange={(e) => setWorkspace(e.target.value)}
          placeholder="yourcompany.hrms.app"
          autoComplete="organization"
          spellCheck={false}
        />
      </div>
      {inlineError && (
        <div className="field-error" role="alert">
          {inlineError}
        </div>
      )}
      <button className="btn btn-primary btn-block" type="submit" disabled={!canSubmit}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>

      <div className="tw-auth-foot">
        {serverOpen ? (
          <div className="tw-server-edit">
            <input
              className="input"
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder="http://your-hrms-server"
              spellCheck={false}
              aria-label="Server address"
            />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void saveServer()}>
              Save
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setServerOpen(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="tw-muted-11">
            Server {s.serverUrl} ·{' '}
            <button
              type="button"
              className="tw-link"
              onClick={() => {
                setServer(s.serverUrl);
                setServerOpen(true);
              }}
            >
              Change
            </button>
          </div>
        )}
        <div className={s.login.notEligible ? 'tw-footnote is-error' : 'tw-footnote'} role={s.login.notEligible ? 'alert' : undefined}>
          {FOOTER_NOTE}
        </div>
      </div>
    </form>
  );
}

/** Eye (show password) / eye with a slash (hide password). */
function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

const STATUS_COPY: Partial<Record<ViewState['pair']['status'], string>> = {
  AWAITING_HR: 'Waiting for HR approval · this screen continues on its own once HR approves.',
  APPROVED: 'Approved · finishing pairing…',
};

/** "Pair this device" · Step 2 of 2 (spec T1 §1, audit fix #9 copy). */
export function PairScreen({ s }: { s: ViewState }) {
  const p = s.pair;
  const [polling, setPolling] = useState(false);
  const dead = p.status === 'EXPIRED' || p.status === 'REJECTED' || p.status === 'ERROR';

  const poll = async () => {
    setPolling(true);
    const r = await run({ type: 'pair.poll' }, { silent: true });
    setPolling(false);
    if (!r.ok) pushToast(r.error, r.code === 'NOT_APPROVED' || r.code === 'AWAITING_HR' ? 'info' : 'error');
  };

  return (
    <div className="tw-pane tw-auth" data-screen-label="Pair this device">
      <div className="tw-kicker-accent">Step 2 of 2</div>
      <div className="tw-h1">Pair this device</div>
      <div className="tw-sub tw-justify">{PAIR_HELP}</div>
      <div className={`tw-code${dead ? ' is-dead' : ''}`} aria-label={`Pairing code ${p.code.join(' ')}`}>
        {p.code.map((c, i) => (
          <span key={i} className="tw-code-box">
            {c || '·'}
          </span>
        ))}
      </div>
      <div className="tw-pair-status" role="status">
        {p.busy && !p.code.some(Boolean) && <span className="tw-muted-12">Requesting a pairing code…</span>}
        {p.status === 'PENDING' && p.expiresIn && <span className="tw-muted-12">Code expires in {p.expiresIn}</span>}
        {p.status === 'PENDING' && p.code.every(Boolean) && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void run({ type: 'pair.copyCode' })}>
            Copy code
          </button>
        )}
        {STATUS_COPY[p.status] && <span className="tw-note">{STATUS_COPY[p.status]}</span>}
        {p.status === 'EXPIRED' && <span className="field-error">This code has expired.</span>}
        {(p.status === 'REJECTED' || p.status === 'ERROR') && p.error && <span className="field-error">{p.error}</span>}
        {dead && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={p.busy} onClick={() => void run({ type: 'pair.newCode' })}>
            {p.busy ? 'Getting a new code…' : 'Get a new code'}
          </button>
        )}
      </div>
      <div className="tw-pair-meta">
        <span>{p.deviceLine}</span>
        <span>{p.permissions}</span>
        {p.userName && <span className="tw-muted-12">Signed in as {p.userName}</span>}
      </div>
      <div className="tw-muted-11">{PAIR_CONSENT}</div>
      <button className="btn btn-primary btn-block" type="button" disabled={dead || polling || p.busy || !p.code.some(Boolean)} onClick={() => void poll()}>
        {polling ? 'Checking…' : "I've approved it · continue"}
      </button>
      <button type="button" className="tw-link tw-center-self" onClick={() => void run({ type: 'pair.cancel' })}>
        Cancel / use another account
      </button>
    </div>
  );
}
