import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { HttpError, post } from '@/lib/api';
import { PasswordInput } from '@/components/form';
import logoUrl from '@/assets/lexisora-logo.png';

const DEMO = [
  ['priya.sharma@lexisora.com', 'Employee'],
  ['arjun.mehta@lexisora.com', 'Team / Project Lead'],
  ['neha.kapoor@lexisora.com', 'Reporting Manager'],
  ['kavya.iyer@lexisora.com', 'HR'],
  ['rohit.verma@lexisora.com', 'Admin / CEO'],
] as const;
const SHOW_DEMO = import.meta.env.VITE_DEMO_LOGINS !== 'false';

function savedWorkspace() {
  try {
    return localStorage.getItem('lx.workspace') ?? 'lexisora.hrms.app';
  } catch {
    return 'lexisora.hrms.app';
  }
}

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

  async function submit(e?: React.FormEvent, override?: { email: string; password: string }) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({ workspace, email: override?.email ?? email, password: override?.password ?? password });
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
      <div className="login-left">
        <svg className="lg-ribbons" viewBox="0 0 600 300" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="lg-rib-teal" x1="0" x2="1">
              <stop offset="0" stopColor="#1fb3c8" stopOpacity=".2" />
              <stop offset="1" stopColor="#1fb3c8" stopOpacity=".95" />
            </linearGradient>
            <linearGradient id="lg-rib-pink" x1="0" x2="1">
              <stop offset="0" stopColor="#e2408e" stopOpacity=".15" />
              <stop offset="1" stopColor="#e2408e" stopOpacity=".92" />
            </linearGradient>
          </defs>
          <path d="M0 260 C150 230 260 120 420 140 C510 150 560 110 600 70 L600 300 L0 300Z" fill="url(#lg-rib-teal)" />
          <path d="M80 300 C220 250 330 200 450 210 C530 216 570 180 600 150 L600 300Z" fill="url(#lg-rib-pink)" />
        </svg>
        <div className="lg-brand">
          <span className="lg-logo-card">
            <img src={logoUrl} alt="Lexisora Infotech" />
          </span>
          <span className="lg-brand-text">
            <span className="lg-brand-name serif">Lexisora</span>
            <span className="kicker">People &amp; Operations Suite</span>
          </span>
        </div>
        <div className="lg-hero">
          <h1 className="lg-title">Attendance, projects, payroll and people in one ledger.</h1>
          <p className="lg-lede">
            Sign in to your company workspace. Your role decides which modules you see; the desktop tracker handles punch, breaks and idle time on your laptop.
          </p>
        </div>
        <div className="lg-foot">
          <span className="lg-dot" aria-hidden="true" />
          Mobile access is enabled only for CEO, Admin and HR roles.
        </div>
      </div>
      <div className="login-right">
        <form className="lg-card stack" onSubmit={submit}>
          <img className="lg-card-logo" src={logoUrl} alt="Lexisora Infotech" />
          <div className="stack" style={{ gap: 4 }}>
            <h3 className="lg-card-title">Sign in</h3>
            <span className="lg-card-bar" aria-hidden="true" />
          </div>
          <div className="field">
            <label htmlFor="ws">Workspace</label>
            <input id="ws" className="input" value={workspace} onChange={(e) => setWorkspace(e.target.value)} autoComplete="organization" required />
          </div>
          <div className="field">
            <label htmlFor="em">Official email</label>
            <input id="em" className="input" type="email" placeholder="name@lexisora.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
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
                      setEmail(em);
                      setPassword('password');
                      void submit(undefined, { email: em, password: 'password' });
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
