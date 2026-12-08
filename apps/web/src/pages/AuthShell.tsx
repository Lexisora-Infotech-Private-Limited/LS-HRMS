import type { ReactNode } from 'react';
import logoUrl from '@/assets/lexisora-logo.png';

/** Brand panel on the left of the sign-in screens (Login, forgot / reset password, accept invite). */
export function AuthAside({ title, lede, foot }: { title: ReactNode; lede: ReactNode; foot?: ReactNode }) {
  return (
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
        <h1 className="lg-title">{title}</h1>
        <p className="lg-lede">{lede}</p>
      </div>
      {foot && (
        <div className="lg-foot">
          <span className="lg-dot" aria-hidden="true" />
          {foot}
        </div>
      )}
    </div>
  );
}

/** Full sign-in layout: brand panel + the form card on the right. */
export function AuthShell({ label, aside, title, sub, children }: { label: string; aside: { title: ReactNode; lede: ReactNode; foot?: ReactNode }; title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="login" data-screen-label={label}>
      <AuthAside {...aside} />
      <div className="login-right">
        <div className="lg-card stack">
          <img className="lg-card-logo" src={logoUrl} alt="Lexisora Infotech" />
          <div className="stack" style={{ gap: 4 }}>
            <h3 className="lg-card-title">{title}</h3>
            <span className="lg-card-bar" aria-hidden="true" />
          </div>
          {sub && <p className="lg-card-sub">{sub}</p>}
          {children}
        </div>
      </div>
    </div>
  );
}
