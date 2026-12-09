import { useId, type ReactNode } from 'react';
import { DEFAULT_LOGIN_BRANDING, type LoginBrandingPublic } from '@lexisora/shared';
import defaultLogoUrl from '@/assets/lexisora-logo.png';
import { loginText, loginVars, savedWorkspace, useLoginBranding } from '@/lib/login-branding';

type Brand = LoginBrandingPublic | null;
type AsideText = { title?: ReactNode; lede?: ReactNode; foot?: ReactNode };

/**
 * Ribbon waves (or a soft glow) in the login accents; drawn on the brand panel, or the backdrop in
 * Spotlight. Gradient ids are unique per instance: the Branding page shows many designs side by side.
 */
export function LoginDecor({ decor, className = 'lg-ribbons' }: { decor: 'ribbons' | 'glow' | 'plain'; className?: string }) {
  const id = useId().replace(/:/g, '');
  if (decor === 'plain') return null;
  if (decor === 'glow') return <span className="lg-glow" aria-hidden="true" />;
  return (
    <svg className={className} viewBox="0 0 600 300" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-a`} x1="0" x2="1">
          <stop offset="0" style={{ stopColor: 'var(--lg-teal)', stopOpacity: 0.2 }} />
          <stop offset="1" style={{ stopColor: 'var(--lg-teal)', stopOpacity: 0.95 }} />
        </linearGradient>
        <linearGradient id={`${id}-b`} x1="0" x2="1">
          <stop offset="0" style={{ stopColor: 'var(--lg-pink)', stopOpacity: 0.15 }} />
          <stop offset="1" style={{ stopColor: 'var(--lg-pink)', stopOpacity: 0.92 }} />
        </linearGradient>
      </defs>
      <path d="M0 260 C150 230 260 120 420 140 C510 150 560 110 600 70 L600 300 L0 300Z" fill={`url(#${id}-a)`} />
      <path d="M80 300 C220 250 330 200 450 210 C530 216 570 180 600 150 L600 300Z" fill={`url(#${id}-b)`} />
    </svg>
  );
}

/** The workspace logo (or the default Lexisora logo; or the product name when a branded workspace has none). */
function BrandLogo({ brand, className }: { brand: Brand; className: string }) {
  if (!brand) return <img className={className} src={defaultLogoUrl} alt="Lexisora Infotech" />;
  if (brand.logoUrl) return <img className={className} src={brand.logoUrl} alt={brand.productName} />;
  return <span className={`${className} lg-wordmark`}>{brand.productName}</span>;
}

/** Brand panel of the split layouts (Login, forgot / reset password, accept invite). */
export function AuthAside({ brand = null, title, lede, foot }: AsideText & { brand?: Brand }) {
  const l = brand?.login ?? DEFAULT_LOGIN_BRANDING;
  const text = loginText(brand?.login ?? null);
  const tile = !brand || l.logoTile;
  return (
    <div className="login-left">
      <LoginDecor decor={l.decor} />
      <div className="lg-brand">
        <span className={tile ? 'lg-logo-card' : 'lg-logo-bare'}>
          <BrandLogo brand={brand} className="lg-logo-img" />
        </span>
        <span className="lg-brand-text">
          <span className="lg-brand-name serif">{brand?.productName ?? 'Lexisora'}</span>
          <span className="kicker">{text.tagline}</span>
        </span>
      </div>
      <div className="lg-hero">
        <h1 className="lg-title">{title ?? text.headline}</h1>
        <p className="lg-lede">{lede ?? text.lede}</p>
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

/**
 * The sign-in page frame in the workspace's login design: layout (split either way, spotlight,
 * minimal), side colours, decor and logo. `card` renders the form card (the login page makes it
 * its <form>) and gets the workspace logo to put on top.
 */
export function LoginFrame({ brand, label, aside, card }: { brand: Brand; label: string; aside: AsideText; card: (logo: ReactNode) => ReactNode }) {
  const l = brand?.login ?? DEFAULT_LOGIN_BRANDING;
  const split = l.layout === 'split' || l.layout === 'split-reverse';
  return (
    <div className={`login lg-l-${l.layout} lg-d-${l.decor}`} data-screen-label={label} style={brand ? loginVars(brand.login, brand.fontKey) : undefined}>
      {split && <AuthAside brand={brand} {...aside} />}
      <div className="login-right">
        {l.layout === 'spotlight' && <LoginDecor decor={l.decor} />}
        {card(<BrandLogo brand={brand} className="lg-card-logo" />)}
      </div>
    </div>
  );
}

/** Full sign-in layout for the secondary screens: brand panel + the form card. */
export function AuthShell({ label, aside, title, sub, children }: { label: string; aside: { title: ReactNode; lede: ReactNode; foot?: ReactNode }; title: string; sub?: ReactNode; children: ReactNode }) {
  const brand = useLoginBranding(savedWorkspace());
  return (
    <LoginFrame
      brand={brand}
      label={label}
      aside={aside}
      card={(logo) => (
        <div className="lg-card stack">
          {logo}
          <div className="stack" style={{ gap: 4 }}>
            <h3 className="lg-card-title">{title}</h3>
            <span className="lg-card-bar" aria-hidden="true" />
          </div>
          {sub && <p className="lg-card-sub">{sub}</p>}
          {children}
        </div>
      )}
    />
  );
}
