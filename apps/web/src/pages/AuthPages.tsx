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

export function ForgotPasswordPage() {
  const [sp] = useSearchParams();
  const [workspace, setWorkspace] = useState(sp.get('workspace') ?? '');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AuthShell label="Forgot password" aside={RECOVER_ASIDE} title="Reset your password" sub={sent ? undefined : 'Enter your workspace and official email; we will send you a reset link.'}>
      {sent ? (
        <div className="lg-sent">
          <span className="lg-sent-ic" aria-hidden="true"><Icon name="send" size={20} /></span>
          <span>We have sent a reset link to <b>{email}</b>. It expires in one hour.</span>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await post('/auth/forgot-password', { workspace, email });
              setSent(true);
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          <div className="field"><label htmlFor="fp-ws">Workspace</label><input id="fp-ws" className="input" value={workspace} onChange={(e) => { setWorkspace(e.target.value); setError(null); }} required /></div>
          <div className="field"><label htmlFor="fp-email">Official email</label><input id="fp-email" className="input" type="email" value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} aria-invalid={!!error} aria-describedby={error ? 'fp-error' : undefined} required /></div>
          {error && <div id="fp-error" className="field-error" role="alert">{error}</div>}
          <button className="btn btn-primary btn-block lg-submit">Send reset link</button>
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

function SetPasswordForm({ submitLabel, onSubmit }: { submitLabel: string; onSubmit: (pw: string) => Promise<void> }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        if (pw.length < 8) return setError('Use at least 8 characters');
        if (pw !== pw2) return setError('Passwords do not match');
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
      <div className="field"><label htmlFor="pw-confirm">Confirm password</label><PasswordInput id="pw-confirm" value={pw2} onChange={setPw2} autoComplete="new-password" /></div>
      {error && <div className="field-error">{error}</div>}
      <button className="btn btn-primary btn-block lg-submit" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
    </form>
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
  const [current, setCurrent] = useState('');
  return (
    <div data-screen-label="Change password" className="stack rc-page em-page" style={{ gap: 18 }}>
      <RcHero icon="key" title="Change password" sub="Use at least 8 characters. Keep it to yourself; HR and Lexisora staff never ask for it." />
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
          onSubmit={async (newPassword) => {
            await post('/auth/change-password', { currentPassword: current, newPassword });
            toast('Password updated');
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
