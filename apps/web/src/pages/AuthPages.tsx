import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Loading } from '@/components/ui';
import type { LoginResponse } from '@lexisora/shared';
import { post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { PasswordInput } from '@/components/form';
import { Icon } from '@/components/icons';
import { RcEmpty, RcHero } from '@/modules/people/recruit-ui';
import { AuthShell } from './AuthShell';

const RECOVER_ASIDE = {
  title: 'Locked out? Get back in within a minute.',
  lede: 'We email a one-time reset link to your official address. It works once and expires in one hour, so your account stays safe.',
  foot: 'Never share reset links. Lexisora staff will never ask for your password.',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ForgotPasswordPage() {
  const [sp] = useSearchParams();
  const [workspace, setWorkspace] = useState(sp.get('workspace') ?? '');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmedWorkspace = workspace.trim();
  const trimmedEmail = email.trim();
  const emailValid = EMAIL_RE.test(trimmedEmail);
  const canSubmit = trimmedWorkspace.length > 0 && emailValid && !busy;
  return (
    <AuthShell label="Forgot password" aside={RECOVER_ASIDE} title="Reset your password" sub={sent ? undefined : 'Enter your workspace and official email; we will send you a reset link.'}>
      {sent ? (
        <div className="lg-sent">
          <span className="lg-sent-ic" aria-hidden="true"><Icon name="send" size={20} /></span>
          <span>We have sent a reset link to <b>{trimmedEmail}</b>. It expires in one hour.</span>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            if (!trimmedWorkspace) return setError('Enter your workspace');
            if (!emailValid) return setError('Enter a valid email address');
            setBusy(true);
            try {
              await post('/auth/forgot-password', { workspace: trimmedWorkspace, email: trimmedEmail });
              setSent(true);
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="field">
            <label htmlFor="fp-ws">Workspace</label>
            <input
              id="fp-ws"
              className="input"
              value={workspace}
              onChange={(e) => { setWorkspace(e.target.value); setError(null); }}
              placeholder="e.g. lexisora.hrms.app"
              autoComplete="off"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="fp-email">Official email</label>
            <input
              id="fp-email"
              className="input"
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              placeholder="name@company.com"
              autoComplete="email"
              aria-invalid={!!error}
              aria-describedby={error ? 'fp-error' : undefined}
              required
            />
          </div>
          {error && <div id="fp-error" className="field-error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-block lg-submit" disabled={!canSubmit}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </form>
      )}
      <div className="lg-links" style={{ fontSize: 13 }}>
        <Link to="/login">← Back to sign in</Link>
      </div>
    </AuthShell>
  );
}

/**
 * Opened by the desktop tracker after "Switch account" (<server>/tracker-signin?t=…): this browser signs
 * in as the person now using the tracker on this PC. Whoever was signed in here is signed out (the server
 * ends that session; other open tabs reload as the new person).
 */
export function TrackerSignInPage() {
  const { ready, acceptSession } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  // Read once, then drop it from the address bar: the code is single-use.
  const [token] = useState(() => new URLSearchParams(window.location.search).get('t') ?? '');
  const started = useRef(false);
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);
  useEffect(() => {
    // Wait for the page-load session restore, so it can't put the previous person back afterwards.
    if (!ready || started.current) return;
    started.current = true;
    if (!token) return setError('This sign-in link is incomplete. Sign in with your email and password.');
    post<LoginResponse>('/auth/tracker-signin', { token })
      .then((r) => {
        qc.clear();
        acceptSession(r);
        nav('/dashboard', { replace: true });
      })
      .catch((err) => setError((err as Error).message));
  }, [ready, token, acceptSession, nav, qc]);
  return (
    <AuthShell label="Tracker sign-in" aside={RECOVER_ASIDE} title="Signing you in" sub={error ? undefined : 'Following the account you switched to in the Lexisora Tracker…'}>
      {error ? <div className="field-error" role="alert">{error}</div> : <Loading label="Signing in…" />}
      <div className="lg-links" style={{ fontSize: 13 }}>
        <Link to="/login">Sign in with email and password</Link>
      </div>
    </AuthShell>
  );
}

function checkPasswordRules(pw: string) {
  return {
    length: pw.length >= 8,
    upper: /[A-Z]/.test(pw),
    lower: /[a-z]/.test(pw),
    number: /\d/.test(pw),
    symbol: /[^A-Za-z0-9]/.test(pw),
  };
}

function SetPasswordForm({ submitLabel, onSubmit, canSubmit = true }: { submitLabel: string; onSubmit: (pw: string) => Promise<void>; canSubmit?: boolean }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rules = checkPasswordRules(pw);
  const allRulesPass = rules.length && rules.upper && rules.lower && rules.number && rules.symbol;
  const matches = pw.length > 0 && pw === pw2;
  const formValid = allRulesPass && matches && canSubmit;
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        if (!canSubmit) return setError('Enter your current password');
        if (!allRulesPass) return setError('New password must meet all the rules below');
        if (pw !== pw2) return setError('New password and confirm password do not match');
        setBusy(true);
        try {
          await onSubmit(pw);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="field"><label htmlFor="pw-new">New password</label><PasswordInput id="pw-new" value={pw} onChange={setPw} autoComplete="new-password" /></div>
      {pw.length > 0 && (
        <ul className="pw-rules" aria-live="polite">
          <RuleRow ok={rules.length} text="At least 8 characters" />
          <RuleRow ok={rules.upper} text="One uppercase letter (A–Z)" />
          <RuleRow ok={rules.lower} text="One lowercase letter (a–z)" />
          <RuleRow ok={rules.number} text="One number (0–9)" />
          <RuleRow ok={rules.symbol} text="One symbol (!@#$…)" />
        </ul>
      )}
      <div className="field"><label htmlFor="pw-confirm">Confirm password</label><PasswordInput id="pw-confirm" value={pw2} onChange={setPw2} autoComplete="new-password" /></div>
      {pw2.length > 0 && (
        <div className={matches ? 'pw-match ok' : 'pw-match bad'} aria-live="polite">
          {matches ? '✓ Passwords match' : '✗ Passwords do not match'}
        </div>
      )}
      {error && <div className="field-error">{error}</div>}
      <button className="btn btn-primary btn-block" disabled={busy || !formValid}>{busy ? 'Saving…' : submitLabel}</button>
    </form>
  );
}

function RuleRow({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className={ok ? 'pw-rule ok' : 'pw-rule bad'}>
      <span aria-hidden="true">{ok ? '✓' : '○'}</span> {text}
    </li>
  );
}

export function ResetPasswordPage() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const { toast } = useToast();
  return (
    <AuthShell label="Reset password" aside={RECOVER_ASIDE} title="Choose a new password" sub="Use at least 8 characters. You will sign in with it from now on.">
      <SetPasswordForm
        submitLabel="Set password"
        onSubmit={async (password) => {
          await post('/auth/reset-password', { token: sp.get('token') ?? '', password });
          toast('Password updated · sign in with your new password');
          nav('/login');
        }}
      />
      <div className="lg-links" style={{ fontSize: 13 }}>
        <Link to="/login">← Back to sign in</Link>
      </div>
    </AuthShell>
  );
}

/** Onboarding invite link from "Add & send onboarding invite". */
export function AcceptInvitePage() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const { acceptSession } = useAuth();
  return (
    <AuthShell
      label="Accept invite"
      aside={{
        title: 'Welcome aboard. Your first day starts here.',
        lede: 'Set your password, then finish paperless onboarding: personal details, documents and your welcome kit, all in one place.',
        foot: 'Your documents are stored encrypted and visible only to you and HR.',
      }}
      title="Welcome to Lexisora"
      sub="Set a password to start your paperless onboarding."
    >
      <SetPasswordForm
        submitLabel="Set password & continue"
        onSubmit={async (password) => {
          const r = await post<LoginResponse>('/auth/accept-invite', { token: sp.get('token') ?? '', password });
          acceptSession(r);
          nav('/onboarding');
        }}
      />
    </AuthShell>
  );
}

export function ChangePasswordPage() {
  const { toast } = useToast();
  const { logout } = useAuth();
  const nav = useNavigate();
  const [current, setCurrent] = useState('');
  return (
    <div data-screen-label="Change password" className="stack rc-page em-page" style={{ gap: 18 }}>
      <RcHero icon="key" title="Change password" sub="Use at least 8 characters. For your safety, every other device will be signed out after you change it." />
      <section className="cp-card">
        <div className="cp-card-head">
          <span className="cp-card-ic" aria-hidden="true"><Icon name="lock" size={18} /></span>
          <div>
            <b>Your password</b>
            <small>Enter the current one, then the new one twice.</small>
          </div>
        </div>
        <div className="field"><label htmlFor="pw-current">Current password</label><PasswordInput id="pw-current" value={current} onChange={setCurrent} autoComplete="current-password" /></div>
        <SetPasswordForm
          submitLabel="Update password"
          canSubmit={current.length > 0}
          onSubmit={async (newPassword) => {
            if (newPassword === current) throw new Error('New password must be different from the current one');
            await post('/auth/change-password', { currentPassword: current, newPassword });
            setCurrent('');
            toast('Password updated · please sign in again');
            await logout();
            nav('/login', { replace: true });
          }}
        />
      </section>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div data-screen-label="Not found" className="stack rc-page" style={{ gap: 14, paddingTop: 24, alignItems: 'center' }}>
      <RcEmpty icon="globe" title="Page not found">
        The link may be old, or this screen is not part of your role.
      </RcEmpty>
      <Link className="btn btn-primary" to="/dashboard">
        <Icon name="arrowLeft" size={15} />
        Go to dashboard
      </Link>
    </div>
  );
}
