import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { ActiveSessionDetails } from '@lexisora/shared';
import { useAuth } from '@/lib/auth';
import { HttpError, post } from '@/lib/api';
import { handTrackerToMe } from '@/lib/tracker-handover';
import { PasswordInput } from '@/components/form';
import { ConfirmDialog } from '@/components/ui';
import { savedWorkspace, useLoginBranding } from '@/lib/login-branding';
import { LoginFrame } from './AuthShell';

const DEMO = [
  ['priya.sharma@lexisora.com', 'Employee'],
  ['arjun.mehta@lexisora.com', 'Team / Project Lead'],
  ['neha.kapoor@lexisora.com', 'Reporting Manager'],
  ['kavya.iyer@lexisora.com', 'HR'],
  ['rohit.verma@lexisora.com', 'Admin / CEO'],
] as const;
const SHOW_DEMO = import.meta.env.VITE_DEMO_LOGINS !== 'false';

/** Workspace of the demo accounts below. */
const DEMO_WORKSPACE = 'lexisora.hrms.app';

export function LoginPage() {
  const { login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [workspace, setWorkspace] = useState(savedWorkspace);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(() => {
    try {
      const r = sessionStorage.getItem('lx.signoutReason');
      if (r) sessionStorage.removeItem('lx.signoutReason');
      return r;
    } catch {
      return null;
    }
  });
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activeSession, setActiveSession] = useState<{ workspace: string; email: string; password: string; details: ActiveSessionDetails } | null>(null);
  // The workspace's own login design (layout, colours, logo, words), followed as the workspace field changes.
  const brand = useLoginBranding(workspace);

  async function doLogin(creds: { workspace: string; email: string; password: string; force?: boolean }) {
    await login(creds);
    nav(loc.state?.from ?? '/dashboard', { replace: true });
    // The desktop tracker on this PC follows this sign-in (asks there first if someone else is signed in).
    void handTrackerToMe();
  }

  async function submit(e?: React.FormEvent, override?: { workspace: string; email: string; password: string }) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    const creds = {
      workspace: override?.workspace ?? workspace,
      email: override?.email ?? email,
      password: override?.password ?? password,
    };
    try {
      await doLogin(creds);
    } catch (err) {
      if (err instanceof HttpError && err.code === 'ACTIVE_SESSION_EXISTS' && err.details) {
        setActiveSession({ ...creds, details: err.details as ActiveSessionDetails });
      } else {
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmForceLogin() {
    if (!activeSession) return;
    setBusy(true);
    setError(null);
    const { workspace, email, password } = activeSession;
    try {
      await doLogin({ workspace, email, password, force: true });
      setActiveSession(null);
    } catch (err) {
      setError((err as Error).message);
      setActiveSession(null);
    } finally {
      setBusy(false);
    }
  }

  async function sso() {
    setError(null);
    try {
      await post('/auth/sso/start', { workspace });
    } catch (err) {
      setError(err instanceof HttpError ? err.message : 'SSO is not available');
    }
  }

  return (
    <>
    <LoginFrame
      brand={brand}
      label="Login"
      aside={{ foot: 'Mobile access is enabled only for CEO, Admin and HR roles.' }}
      card={(logo) => (
        <form className="lg-card stack" onSubmit={submit}>
          {logo}
          <div className="stack" style={{ gap: 4 }}>
            <h3 className="lg-card-title">Sign in</h3>
            <span className="lg-card-bar" aria-hidden="true" />
          </div>
          <div className="field">
            <label htmlFor="ws">Workspace</label>
            <input id="ws" className="input" placeholder="yourcompany.hrms.app" value={workspace} onChange={(e) => setWorkspace(e.target.value)} autoComplete="organization" required />
          </div>
          <div className="field">
            <label htmlFor="em">Official email</label>
            <input id="em" className="input" type="email" placeholder="name@yourcompany.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
          </div>
          <div className="field">
            <label htmlFor="pw">Password</label>
            <PasswordInput id="pw" value={password} onChange={setPassword} autoComplete="current-password" required />
          </div>
          {SHOW_DEMO && (
            <div className="field">
              <label>Demo: sign in as</label>
              <div className="row lg-demo" style={{ gap: 6 }}>
                {DEMO.map(([em, label]) => (
                  <button
                    key={em}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setWorkspace(DEMO_WORKSPACE);
                      setEmail(em);
                      setPassword('password');
                      void submit(undefined, { workspace: DEMO_WORKSPACE, email: em, password: 'password' });
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {error && <div className="field-error" role="alert">{error}</div>}
          {info && <div className="note">{info}</div>}
          <button className="btn btn-primary btn-block lg-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <div className="row-between lg-links" style={{ fontSize: 13 }}>
            <Link to={`/forgot-password?workspace=${encodeURIComponent(workspace)}`} onClick={() => setInfo(null)}>Forgot password</Link>
            <a href="#" onClick={(e) => { e.preventDefault(); void sso(); }}>Use SSO</a>
          </div>
        </form>
      )}
    />
    {activeSession && createPortal(
      <ConfirmDialog
        title="Active session detected"
        body={
          <div className="stack" style={{ gap: 6 }}>
            <div>Your account is already signed in on another device. Continue here to sign the other session out.</div>
            <div className="faint" style={{ fontSize: 12.5 }}>
              <div>Signed in on: <b>{activeSession.details.client}</b></div>
              <div>Since: {new Date(activeSession.details.loginAt).toLocaleString()}</div>
              {activeSession.details.ip && <div>From: {activeSession.details.ip}</div>}
            </div>
          </div>
        }
        confirmLabel="Force login"
        busy={busy}
        onConfirm={() => void confirmForceLogin()}
        onClose={() => setActiveSession(null)}
      />,
      document.body,
    )}
    </>
  );
}
