import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { HttpError, post } from '@/lib/api';
import { PasswordInput } from '@/components/form';
import logoUrl from '@/assets/lexisora-logo.png';
import { AuthAside } from './AuthShell';

const DEMO = [
  ['priya.sharma@lexisora.com', 'Employee'],
  ['arjun.mehta@lexisora.com', 'Team / Project Lead'],
  ['neha.kapoor@lexisora.com', 'Reporting Manager'],
  ['kavya.iyer@lexisora.com', 'HR'],
  ['rohit.verma@lexisora.com', 'Admin / CEO'],
] as const;
const SHOW_DEMO = import.meta.env.VITE_DEMO_LOGINS !== 'false';

function savedWorkspace() {
  // A link from an invite email (/login?workspace=ridex.hrms.app) wins over the last one used.
  const fromLink = new URLSearchParams(window.location.search).get('workspace')?.trim();
  if (fromLink) return fromLink;
  // No default: every customer signs in on this page, so prefilling Lexisora's workspace misleads them.
  try {
    return localStorage.getItem('lx.workspace') ?? '';
  } catch {
    return '';
  }
}

/** Workspace of the demo accounts below. */
const DEMO_WORKSPACE = 'lexisora.hrms.app';

export function LoginPage() {
  const { login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [workspace, setWorkspace] = useState(savedWorkspace);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e?: React.FormEvent, override?: { workspace: string; email: string; password: string }) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({ workspace: override?.workspace ?? workspace, email: override?.email ?? email, password: override?.password ?? password });
      nav(loc.state?.from ?? '/dashboard', { replace: true });
    } catch (err) {
      setError((err as Error).message);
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
    <div className="login" data-screen-label="Login">
      <AuthAside
        title="Attendance, projects, payroll and people in one ledger."
        lede="Sign in to your company workspace. Your role decides which modules you see; the desktop tracker handles punch, breaks and idle time on your laptop."
        foot="Mobile access is enabled only for CEO, Admin and HR roles."
      />
      <div className="login-right">
        <form className="lg-card stack" onSubmit={submit}>
          <img className="lg-card-logo" src={logoUrl} alt="Lexisora Infotech" />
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
      </div>
    </div>
  );
}
