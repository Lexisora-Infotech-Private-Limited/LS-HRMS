import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_FONT_KEY,
  DEFAULT_LOGIN_BRANDING,
  FONT_CATEGORIES,
  FONT_PAIRS,
  HEX_RE,
  LOGIN_DECORS,
  LOGIN_DEFAULT_TEXT,
  LOGIN_LAYOUTS,
  LOGIN_PALETTES,
  ROOT_DOMAIN,
  brandContrastWarnings,
  fontPairOf,
  formatDate,
  initialsOf,
  normalizeLoginDomain,
  sidebarForeground,
  type BrandPalette,
  type BrandingDto,
  type FontCategory,
  type LoginBranding,
  type LoginDecor as LoginDecorKey,
  type LoginLayout,
} from '@lexisora/shared';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { FileDrop } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { RC_DLG, RcDlgTitle, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { HttpError, uploadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { loadFontPair } from '@/lib/fonts';
import { loginText, loginVars } from '@/lib/login-branding';
import { LoginDecor } from '@/pages/AuthShell';
import { brandingApi, saasKeys, useBranding } from '../api';
import '../platform.css';
import '../branding-premium.css';

type Draft = {
  preset: string;
  primary: string;
  secondary: string;
  font: string;
  productName: string;
  domain: string;
  logoFileId: string | null;
  logoUrl: string | null;
  /** Login page: 'default' publishes no design of its own (the Lexisora login). */
  loginMode: 'default' | 'custom';
  login: LoginBranding;
  loginLogoUrl: string | null;
};

const draftOf = (b: BrandingDto): Draft => ({
  preset: b.presetKey ?? 'custom',
  primary: b.primaryHex,
  secondary: b.secondaryHex,
  font: b.fontKey,
  productName: b.productName ?? '',
  domain: b.domain,
  logoFileId: b.logoFileId,
  logoUrl: b.logoUrl,
  loginMode: b.loginIsDefault ? 'default' : 'custom',
  login: b.login,
  loginLogoUrl: b.loginLogoUrl,
});

const FALLBACK = { primary: '#0047ab', secondary: '#061533' };
const LOGIN_COLOURS: { key: 'panelHex' | 'backgroundHex' | 'accentHex' | 'accent2Hex' | 'buttonHex'; label: string; hint: string }[] = [
  { key: 'panelHex', label: 'Brand side', hint: 'Panel with logo and words' },
  { key: 'backgroundHex', label: 'Sign-in side', hint: 'Behind the sign-in card' },
  { key: 'buttonHex', label: 'Button', hint: 'Sign in button and links' },
  { key: 'accentHex', label: 'Accent 1', hint: 'Ribbon, glow, dots' },
  { key: 'accent2Hex', label: 'Accent 2', hint: 'Second ribbon, tagline' },
];
const SECTIONS: { id: string; n: string; label: string; icon: IconName }[] = [
  { id: 'bd-sec-login', n: '01', label: 'Login page', icon: 'login' },
  { id: 'bd-sec-theme', n: '02', label: 'App theme', icon: 'palette' },
  { id: 'bd-sec-logo', n: '03', label: 'Logo & identity', icon: 'idCard' },
  { id: 'bd-sec-font', n: '04', label: 'Typography', icon: 'fileText' },
  { id: 'bd-sec-history', n: '05', label: 'History', icon: 'history' },
];

/** Mix two #rrggbb colours (t = share of b). */
function mixHex(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/** Human "3 days ago" for the history. */
function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  const m = s / 60;
  if (m < 60) return `${Math.floor(m)} min ago`;
  const h = m / 60;
  if (h < 24) return `${Math.floor(h)} h ago`;
  const d = h / 24;
  if (d < 30) return `${Math.floor(d)} day${Math.floor(d) === 1 ? '' : 's'} ago`;
  const mo = d / 30;
  return mo < 12 ? `${Math.floor(mo)} mo ago` : `${Math.floor(mo / 12)} yr ago`;
}

const sameLogin = (a: LoginBranding, b: LoginBranding) => JSON.stringify({ ...a, logoFileId: a.logoFileId ?? null }) === JSON.stringify({ ...b, logoFileId: b.logoFileId ?? null });

// ── Previews ────────────────────────────────────────────────────────────────

/**
 * A miniature of the real login page in a login design: the same layouts, colours and decor
 * (it uses the login page's own CSS variables). `tile` draws a small thumbnail without words.
 */
function LoginMock({ l, logoSrc, name, fontKey, tile = false }: { l: LoginBranding; logoSrc: string | null; name: string; fontKey?: string; tile?: boolean }) {
  const text = loginText(l);
  const split = l.layout === 'split' || l.layout === 'split-reverse';
  const logo = logoSrc ? <img src={logoSrc} alt="" /> : <span className="bd-lm-word">{name}</span>;
  return (
    <div className={`bd-lm l-${l.layout}${tile ? ' tile' : ''}`} style={loginVars(l, fontKey)} aria-hidden={tile || undefined}>
      {split && (
        <div className="bd-lm-panel">
          <LoginDecor decor={l.decor} className="bd-lm-rib" />
          <div className="bd-lm-brand">
            <span className={l.logoTile ? 'bd-lm-tile' : 'bd-lm-bare'}>{logo}</span>
            {!tile && (
              <span className="bd-lm-bt">
                <b>{name}</b>
                <em>{text.tagline}</em>
              </span>
            )}
          </div>
          {tile ? (
            <div className="bd-lm-lines"><i /><i /><i /></div>
          ) : (
            <div className="bd-lm-hero">
              <h4>{text.headline}</h4>
              <p>{text.lede}</p>
            </div>
          )}
        </div>
      )}
      <div className="bd-lm-side">
        {l.layout === 'spotlight' && <LoginDecor decor={l.decor} className="bd-lm-rib" />}
        <div className="bd-lm-card">
          <span className="bd-lm-clogo">{logo}</span>
          {!tile && <b className="bd-lm-ctitle">Sign in</b>}
          <i className="bd-lm-in" />
          <i className="bd-lm-in" />
          <span className="bd-lm-btn">{tile ? '' : 'Sign in'}</span>
        </div>
      </div>
    </div>
  );
}

/** App preview: sidebar in the secondary colour, cards and button in the primary. */
function AppPreview({ d, logoSrc, name }: { d: Draft; logoSrc: string | null; name: string }) {
  const ok = HEX_RE.test(d.primary) && HEX_RE.test(d.secondary);
  const primary = ok ? d.primary : FALLBACK.primary;
  const secondary = ok ? d.secondary : FALLBACK.secondary;
  const fg = sidebarForeground(secondary);
  const bar = (o: number) => (fg === '#ffffff' ? `rgba(255,255,255,${o})` : `rgba(45,43,43,${o})`);
  const f = fontPairOf(d.font);
  return (
    <div className="bd-app" aria-label="Theme preview" style={{ '--bd-fh': f.headingStack, '--bd-fb': f.bodyStack } as CSSProperties}>
      <div className="bd-app-side" style={{ background: secondary, color: fg }}>
        {logoSrc ? <img src={logoSrc} alt="" /> : <div className="bd-app-word">{name}</div>}
        <div className="bd-app-nav on" style={{ background: bar(0.16) }}>
          <span style={{ background: fg }} />
          <i style={{ background: bar(0.85) }} />
        </div>
        {[70, 55, 78, 48, 62].map((w, i) => (
          <div key={i} className="bd-app-nav">
            <span style={{ background: bar(0.45) }} />
            <i style={{ width: `${w}%`, background: bar(0.35) }} />
          </div>
        ))}
      </div>
      <div className="bd-app-main">
        <div className="bd-app-top">
          <div>
            <div className="bd-app-h">Good morning, Priya</div>
            <div className="bd-app-p">Here’s what’s happening across your team today.</div>
          </div>
          <div className="bd-app-avatar" style={{ background: primary }} />
        </div>
        <div className="bd-app-cards">
          {[0, 1, 2].map((i) => (
            <div key={i} className="bd-app-card" style={{ borderTopColor: primary }}>
              <i style={{ background: `color-mix(in srgb, ${primary} 14%, white)`, color: primary }}>●</i>
              <b style={{ color: primary }}>{['128', '96%', '12'][i]}</b>
              <em>{['Employees', 'Attendance', 'On leave'][i]}</em>
            </div>
          ))}
        </div>
        <div className="bd-app-row">
          <span className="bd-app-tag" style={{ color: primary, background: `color-mix(in srgb, ${primary} 12%, white)` }}>Approved</span>
          <span className="bd-app-link" style={{ color: primary }}>Text link</span>
        </div>
        <div className="bd-app-btn" style={{ background: primary }}>Primary action</div>
      </div>
    </div>
  );
}

/** Browser chrome around a preview. */
function Browser({ url, children }: { url: string; children: ReactNode }) {
  return (
    <div className="bd-browser">
      <div className="bd-browser-bar">
        <span className="bd-dots"><i /><i /><i /></span>
        <span className="bd-url"><Icon name="lock" size={11} /> {url}</span>
      </div>
      {children}
    </div>
  );
}

// ── Pickers ─────────────────────────────────────────────────────────────────

function PaletteTile({ p, selected, live, disabled, onPick }: { p: BrandPalette; selected: boolean; live: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`bd-pal${selected ? ' on' : ''}`} aria-pressed={selected} disabled={disabled} onClick={onPick} style={{ '--bd-p': p.primary, '--bd-s': p.secondary } as CSSProperties}>
      <span className="bd-pal-mock" aria-hidden="true">
        <span className="bd-pal-side"><i /><i /><i /></span>
        <span className="bd-pal-body">
          <i className="bd-pal-line" />
          <i className="bd-pal-btn" />
        </span>
      </span>
      <span className="bd-pal-info">
        <span className="bd-pal-name">
          {p.name}
          {p.isDefault && <em className="bd-pal-badge def">Default</em>}
          {live && <em className="bd-pal-badge live">Live</em>}
        </span>
        {p.tagline && <span className="bd-pal-tag">{p.tagline}</span>}
        <span className="bd-pal-hex">
          <span><i style={{ background: p.primary }} />{p.primary}</span>
          <span><i style={{ background: p.secondary }} />{p.secondary}</span>
        </span>
      </span>
      <span className="bd-pal-check" aria-hidden="true"><Icon name="check" size={13} /></span>
    </button>
  );
}

/** One font pairing: a big "Aa" and a headline in the heading font, a sample line in the body font. */
function FontTile({ f, selected, live, disabled, onPick }: { f: (typeof FONT_PAIRS)[number]; selected: boolean; live: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`bd-font${selected ? ' on' : ''}`} aria-pressed={selected} disabled={disabled} onClick={onPick}>
      <span className="bd-font-aa" style={{ fontFamily: f.headingStack }} aria-hidden="true">Aa</span>
      <span className="bd-font-info">
        <span className="bd-pal-name">
          {f.name}
          {f.key === DEFAULT_FONT_KEY && <em className="bd-pal-badge def">Default</em>}
          {live && <em className="bd-pal-badge live">Live</em>}
        </span>
        <span className="bd-font-sample-h" style={{ fontFamily: f.headingStack }}>Payroll approved</span>
        <span className="bd-font-sample-b" style={{ fontFamily: f.bodyStack }}>{f.tagline}</span>
        <span className="bd-font-names">
          <span><b>H</b>{f.heading}</span>
          <span><b>B</b>{f.body}</span>
        </span>
      </span>
      <span className="bd-pal-check" aria-hidden="true"><Icon name="check" size={13} /></span>
    </button>
  );
}

/** One colour: a swatch that opens the picker, and the hex input. */
function ColourField({ label, hint, value, fallback, disabled, onChange }: { label: string; hint: string; value: string; fallback: string; disabled: boolean; onChange: (v: string) => void }) {
  const ok = HEX_RE.test(value);
  return (
    <div className="bd-colour">
      <label className="bd-colour-swatch" style={{ background: ok ? value : 'transparent' }}>
        <input type="color" aria-label={`${label} colour picker`} value={ok ? value : fallback} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        <Icon name="pen" size={13} />
      </label>
      <div className="bd-colour-meta">
        <span className="bd-colour-l">{label}</span>
        <input className="input bd-colour-hex" aria-label={`${label} colour`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value.trim())} />
        <span className="bd-colour-h">{hint}</span>
      </div>
    </div>
  );
}

/** Numbered section with its controls on the left and a sticky live preview on the right. */
function Section({ id, n, icon, kicker, title, sub, tools, preview, children, tone }: { id: string; n: string; icon: IconName; kicker: string; title: string; sub: string; tools?: ReactNode; preview?: ReactNode; children: ReactNode; tone?: string }) {
  return (
    <section id={id} className="bd-sec">
      <header className="bd-sec-head">
        <span className="bd-sec-n" aria-hidden="true">{n}</span>
        <span className={`bd-card-ic${tone ? ` ${tone}` : ''}`}><Icon name={icon} size={17} /></span>
        <div className="grow">
          <span className="bd-kicker">{kicker}</span>
          <h3>{title}</h3>
          <p>{sub}</p>
        </div>
        {tools}
      </header>
      <div className={preview ? 'bd-sec-grid' : 'bd-sec-full'}>
        <div className="bd-sec-main">{children}</div>
        {preview && <aside className="bd-sec-preview">{preview}</aside>}
      </div>
    </section>
  );
}

/** A labelled group inside a section. */
function Group({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="bd-group">
      <div className="bd-group-h">
        <b>{label}</b>
        {hint && <span>{hint}</span>}
      </div>
      {children}
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

/** Branding: login page, app theme, logo & identity, typography and the published history. */
export default function BrandingPage() {
  const qc = useQueryClient();
  const { reload } = useAuth();
  const { toast, toastError } = useToast();
  const q = useBranding();
  const [d, setD] = useState<Draft | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [loginLogoFile, setLoginLogoFile] = useState<File | null>(null);
  const [fontCat, setFontCat] = useState<'all' | FontCategory>('all');
  const [domainMsg, setDomainMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<BrandingDto['versions'][number] | null>(null);
  const [confirmDomain, setConfirmDomain] = useState(false);

  useEffect(() => {
    if (q.data) setD(draftOf(q.data));
  }, [q.data]);
  // Every pairing is shown in its own fonts on this page, so load them all here (once each).
  useEffect(() => {
    FONT_PAIRS.forEach((f) => void loadFontPair(f.key));
  }, []);

  const filePreview = useMemo(() => (logoFile ? URL.createObjectURL(logoFile) : null), [logoFile]);
  useEffect(() => () => (filePreview ? URL.revokeObjectURL(filePreview) : undefined), [filePreview]);
  const loginFilePreview = useMemo(() => (loginLogoFile ? URL.createObjectURL(loginLogoFile) : null), [loginLogoFile]);
  useEffect(() => () => (loginFilePreview ? URL.revokeObjectURL(loginFilePreview) : undefined), [loginFilePreview]);

  if (q.isLoading || (!d && !q.error)) return <Loading />;
  if (q.error || !q.data || !d) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const b = q.data;
  const locked = b.locked;
  const set = (patch: Partial<Draft>) => setD((s) => (s ? { ...s, ...patch } : s));
  const setLogin = (patch: Partial<LoginBranding>) => setD((s) => (s ? { ...s, loginMode: 'custom', login: { ...s.login, ...patch } } : s));
  const warnings = brandContrastWarnings(d.primary, d.secondary);
  const name = d.productName.trim() || b.tenantName;
  const logoSrc = filePreview ?? d.logoUrl;
  const loginLogoSrc = loginFilePreview ?? d.loginLogoUrl ?? logoSrc;
  const hexOk = HEX_RE.test(d.primary) && HEX_RE.test(d.secondary);
  const loginHexOk = LOGIN_COLOURS.every((c) => HEX_RE.test(d.login[c.key]));
  const domainChanged = normalizeLoginDomain(d.domain) !== b.domain;
  const livePalette = b.palettes.find((p) => p.id === b.presetKey) ?? null;
  const liveName = livePalette?.name ?? 'Custom colours';
  const liveLayout = LOGIN_LAYOUTS.find((x) => x.key === b.login.layout)?.name ?? 'Split';
  const loginChanged = d.loginMode !== (b.loginIsDefault ? 'default' : 'custom') || (d.loginMode === 'custom' && !sameLogin(d.login, b.login)) || loginLogoFile !== null;
  const changes = [
    loginChanged && 'Login page',
    (d.primary.toLowerCase() !== b.primaryHex.toLowerCase() || d.secondary.toLowerCase() !== b.secondaryHex.toLowerCase()) && 'App theme',
    (d.logoFileId !== b.logoFileId || logoFile !== null || (d.productName.trim() || null) !== (b.productName ?? null) || domainChanged) && 'Logo & identity',
    d.font !== b.fontKey && 'Typography',
  ].filter(Boolean) as string[];
  const dirty = changes.length > 0;
  const canPublish = !locked && !busy && hexOk && loginHexOk && dirty && !(domainMsg !== null && !domainMsg.ok);
  const onPublish = () => (domainChanged ? setConfirmDomain(true) : void publish());
  const loginPalette = LOGIN_PALETTES.find((p) => p.panel === d.login.panelHex && p.background === d.login.backgroundHex && p.accent === d.login.accentHex && p.accent2 === d.login.accent2Hex && p.button === d.login.buttonHex);
  const shownFonts = FONT_PAIRS.filter((f) => fontCat === 'all' || f.category === fontCat);
  const draftFont = fontPairOf(d.font);

  async function checkDomain() {
    if (!d || !d.domain.trim()) return;
    try {
      const r = await brandingApi.domainCheck(d.domain);
      setDomainMsg(r.domain === b.domain ? null : { ok: r.available, text: r.message });
    } catch (e) {
      setDomainMsg({ ok: false, text: (e as Error).message });
    }
  }

  async function publish() {
    if (!d) return;
    setBusy(true);
    try {
      let logoFileId = d.logoFileId;
      if (logoFile) logoFileId = (await uploadFile(logoFile, 'brand-logo')).id;
      let login: LoginBranding | null = null;
      if (d.loginMode === 'custom') {
        let loginLogo = d.login.logoFileId ?? null;
        if (loginLogoFile) loginLogo = (await uploadFile(loginLogoFile, 'brand-logo')).id;
        login = { ...d.login, logoFileId: loginLogo, tagline: d.login.tagline?.trim() || null, headline: d.login.headline?.trim() || null, lede: d.login.lede?.trim() || null };
      }
      await brandingApi.publish({ presetKey: d.preset === 'custom' ? null : d.preset, primaryHex: d.primary, secondaryHex: d.secondary, fontKey: d.font, logoFileId, productName: d.productName.trim() || null, domain: d.domain, login });
      setLogoFile(null);
      setLoginLogoFile(null);
      setDomainMsg(null);
      await qc.invalidateQueries({ queryKey: saasKeys.branding });
      await reload();
      toast('Published');
    } catch (e) {
      if (e instanceof HttpError && e.code === 'DOMAIN_TAKEN') setDomainMsg({ ok: false, text: e.message });
      toastError(e);
    } finally {
      setBusy(false);
      setConfirmDomain(false);
    }
  }

  async function doRestore(versionId: string) {
    setBusy(true);
    try {
      const r = await brandingApi.restore(versionId);
      qc.setQueryData(saasKeys.branding, r);
      setD(draftOf(r));
      setLogoFile(null);
      setLoginLogoFile(null);
      await reload();
      toast('Restored');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      setRestore(null);
    }
  }

  const publishBtn = (cls = 'btn rc-btn-glow') => (
    <button className={cls} disabled={!canPublish} onClick={onPublish}>
      <Icon name="sparkle" size={15} />
      {busy ? 'Publishing…' : 'Publish theme'}
    </button>
  );

  return (
    <div data-screen-label="Branding" className="stack rc-page bd-page" style={{ gap: 20 }}>
      <RcHero
        icon="palette"
        title="Branding"
        sub="Your login page, app colours, logo and fonts: each client workspace looks like its own company."
        actions={publishBtn()}
        aside={
          <div className="bd-glance">
            <span className="bd-glance-k">Live theme</span>
            <div className="bd-glance-sw">
              <i style={{ background: b.primaryHex }} />
              <i style={{ background: b.secondaryHex }} />
              <b>{liveName}</b>
            </div>
            <div className="bd-glance-grid">
              <div><span>Version</span><b>{b.version ? `v${b.version}` : '—'}</b></div>
              <div><span>Published</span><b>{b.publishedAt ? formatDate(b.publishedAt) : '—'}</b></div>
              <div><span>Login page</span><b>{b.loginIsDefault ? 'Lexisora default' : liveLayout}</b></div>
              <div><span>Font</span><b>{fontPairOf(b.fontKey).name}</b></div>
              <div className="wide"><span>Login domain</span><b>{b.domain}</b></div>
            </div>
          </div>
        }
      />

      {locked && (
        <div className="bd-lock">
          <span className="bd-lock-ic"><Icon name="lock" size={16} /></span>
          <span className="grow">Branding is available on Growth. Your workspace uses the Default theme.</span>
          <Link to="/billing" className="btn rc-btn-glow btn-sm">Upgrade</Link>
        </div>
      )}

      {/* Sticky step bar: jump to a section; publish from anywhere. */}
      <nav className={`bd-nav${dirty ? ' dirty' : ''}`} aria-label="Branding sections">
        <div className="bd-nav-steps">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className={`bd-step${changes.includes(s.label) ? ' changed' : ''}`} onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>
              <span className="bd-step-n">{s.n}</span>
              <Icon name={s.icon} size={14} />
              <span>{s.label}</span>
            </a>
          ))}
        </div>
        <div className="bd-nav-state">
          <span className="bd-nav-dot" aria-hidden="true" />
          <span className="bd-nav-txt">
            <b>{dirty ? `${changes.length} unpublished change${changes.length === 1 ? '' : 's'}` : 'Everything is live'}</b>
            <span>{dirty ? changes.join(' · ') : b.version ? `v${b.version} · ${formatDate(b.publishedAt)}${b.publishedByName ? ` · ${b.publishedByName}` : ''}` : 'Nothing published yet'}</span>
          </span>
          {dirty && (
            <button type="button" className="btn rc-btn-ghost btn-sm" disabled={busy} onClick={() => { setD(draftOf(b)); setLogoFile(null); setLoginLogoFile(null); setDomainMsg(null); }}>
              Discard
            </button>
          )}
          {publishBtn('btn rc-btn-glow btn-sm')}
        </div>
      </nav>

      {/* 01 · Login page */}
      <Section
        id="bd-sec-login"
        n="01"
        icon="login"
        tone="teal"
        kicker="Login page"
        title="Sign-in screen"
        sub="What everyone sees before they sign in: layout, the two side colours, decoration, logo and words."
        tools={
          d.loginMode === 'custom' ? (
            <button type="button" className="btn rc-btn-ghost btn-sm" disabled={locked} onClick={() => { set({ loginMode: 'default', login: DEFAULT_LOGIN_BRANDING, loginLogoUrl: null }); setLoginLogoFile(null); }}>
              <Icon name="rotate" size={13} /> Use Lexisora default
            </button>
          ) : (
            <span className="bd-count">Lexisora default</span>
          )
        }
        preview={
          <div className="bd-prev-stick">
            <Browser url={`${normalizeLoginDomain(d.domain || 'workspace')}/login`}>
              <LoginMock l={d.login} logoSrc={loginLogoSrc} name={name} fontKey={d.font} />
            </Browser>
            <div className="bd-prev-note"><Icon name="eye" size={13} /> Live preview · narrow screens show the sign-in card only</div>
          </div>
        }
      >
        <Group label="Format" hint="Where the brand panel and the sign-in card sit">
          <div className="bd-layouts" role="radiogroup" aria-label="Login format">
            {LOGIN_LAYOUTS.map((x) => (
              <button key={x.key} type="button" className={`bd-layout${d.login.layout === x.key ? ' on' : ''}`} aria-pressed={d.login.layout === x.key} disabled={locked} onClick={() => setLogin({ layout: x.key as LoginLayout })}>
                <LoginMock l={{ ...d.login, layout: x.key as LoginLayout }} logoSrc={loginLogoSrc} name={name} tile />
                <span className="bd-layout-t">
                  <b>{x.name}</b>
                  <span>{x.tagline}</span>
                </span>
                <span className="bd-pal-check" aria-hidden="true"><Icon name="check" size={13} /></span>
              </button>
            ))}
          </div>
        </Group>

        <Group label="Colours" hint="Pick a set, or fine-tune each colour below">
          <div className="bd-lpals" role="radiogroup" aria-label="Login colours">
            {LOGIN_PALETTES.map((p) => {
              const on = loginPalette?.id === p.id;
              return (
                <button key={p.id} type="button" className={`bd-lpal${on ? ' on' : ''}`} aria-pressed={on} disabled={locked} onClick={() => setLogin({ panelHex: p.panel, backgroundHex: p.background, accentHex: p.accent, accent2Hex: p.accent2, buttonHex: p.button })}>
                  <span className="bd-lpal-sw" aria-hidden="true">
                    <i style={{ background: p.panel }} />
                    <i style={{ background: p.background }} />
                    <i style={{ background: `linear-gradient(135deg, ${p.accent}, ${p.accent2})` }} />
                  </span>
                  <span className="bd-lpal-t"><b>{p.name}</b><span>{p.tagline}</span></span>
                </button>
              );
            })}
            <button
              type="button"
              className="bd-lpal match"
              disabled={locked || !hexOk}
              onClick={() => setLogin({ panelHex: d.secondary.toLowerCase(), backgroundHex: mixHex(d.primary, '#ffffff', 0.92), accentHex: mixHex(d.primary, '#ffffff', 0.35), accent2Hex: mixHex(d.primary, '#ffffff', 0.6), buttonHex: d.primary.toLowerCase() })}
            >
              <span className="bd-lpal-sw" aria-hidden="true">
                <i style={{ background: d.secondary }} />
                <i style={{ background: d.primary }} />
                <i className="bd-lpal-link"><Icon name="link" size={11} /></i>
              </span>
              <span className="bd-lpal-t"><b>Match app theme</b><span>Use the app colours</span></span>
            </button>
          </div>
          <div className="bd-lcolours">
            {LOGIN_COLOURS.map((c) => (
              <ColourField key={c.key} label={c.label} hint={c.hint} value={d.login[c.key]} fallback={DEFAULT_LOGIN_BRANDING[c.key]} disabled={locked} onChange={(v) => setLogin({ [c.key]: v.toLowerCase() } as Partial<LoginBranding>)} />
            ))}
          </div>
          {!loginHexOk && <div className="field-error">Use colours like #c62828</div>}
        </Group>

        <Group label="Decoration">
          <RcSeg<LoginDecorKey>
            label="Decoration"
            options={LOGIN_DECORS.map((x) => ({ value: x.key, label: x.name, icon: x.key === 'ribbons' ? 'activity' : x.key === 'glow' ? 'sun' : 'layers' }))}
            value={d.login.decor}
            onChange={(v) => !locked && setLogin({ decor: v })}
          />
        </Group>

        <Group label="Login logo" hint="Leave empty to use the app logo (section 03)">
          <div className="bd-logo">
            <div className="bd-logo-drop">
              {locked ? <div className="dropzone" aria-disabled>Drop SVG or PNG</div> : <FileDrop file={loginLogoFile} onFile={(f) => { setLoginLogoFile(f); if (f) set({ loginMode: 'custom' }); }} accept="image/svg+xml,image/png" label="Drop SVG or PNG" />}
            </div>
            <div className="bd-logo-stage" style={{ background: d.login.logoTile ? '#ffffff' : d.login.panelHex }}>
              {loginLogoSrc ? <img src={loginLogoSrc} alt="Login logo preview" /> : <span style={{ color: d.login.logoTile ? '#0f1b33' : sidebarForeground(d.login.panelHex) }}>{name}</span>}
            </div>
          </div>
          <div className="bd-inline">
            <label className="bd-switch">
              <input type="checkbox" role="switch" checked={d.login.logoTile} disabled={locked} onChange={(e) => setLogin({ logoTile: e.target.checked })} />
              <span>Show the logo on a white tile <em>for logos drawn on white</em></span>
            </label>
            {!loginLogoFile && d.login.logoFileId && !locked && (
              <button type="button" className="btn rc-btn-ghost btn-sm" onClick={() => setD((s) => (s ? { ...s, loginMode: 'custom', login: { ...s.login, logoFileId: null }, loginLogoUrl: null } : s))}>
                <Icon name="trash" size={13} /> Use the app logo
              </button>
            )}
          </div>
        </Group>

        <Group label="Words on the brand panel" hint="Blank uses the default text">
          <div className="bd-words">
            <div className="field">
              <label htmlFor="bd-l-tag">Tagline</label>
              <input id="bd-l-tag" className="input" maxLength={40} placeholder={LOGIN_DEFAULT_TEXT.tagline} value={d.login.tagline ?? ''} disabled={locked} onChange={(e) => setLogin({ tagline: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="bd-l-head">Headline</label>
              <input id="bd-l-head" className="input" maxLength={90} placeholder={LOGIN_DEFAULT_TEXT.headline} value={d.login.headline ?? ''} disabled={locked} onChange={(e) => setLogin({ headline: e.target.value })} />
            </div>
            <div className="field bd-words-wide">
              <label htmlFor="bd-l-lede">Supporting text</label>
              <textarea id="bd-l-lede" className="input" rows={3} maxLength={240} placeholder={LOGIN_DEFAULT_TEXT.lede} value={d.login.lede ?? ''} disabled={locked} onChange={(e) => setLogin({ lede: e.target.value })} />
              <span className="field-hint">{(d.login.lede ?? '').length}/240</span>
            </div>
          </div>
        </Group>
      </Section>

      {/* 02 · App theme */}
      <Section
        id="bd-sec-theme"
        n="02"
        icon="palette"
        kicker="App theme"
        title="Colours inside the app"
        sub="Primary colour for buttons, links and highlights; secondary for the sidebar. Punch buttons follow the primary."
        tools={<span className="bd-count">{b.palettes.length} built-in · 1 custom</span>}
        preview={
          <div className="bd-prev-stick">
            <Browser url={`${normalizeLoginDomain(d.domain || 'workspace')}/dashboard`}>
              <AppPreview d={d} logoSrc={logoSrc} name={name} />
            </Browser>
          </div>
        }
      >
        <div className="bd-pals" role="radiogroup" aria-label="Brand palette">
          {b.palettes.map((p) => (
            <PaletteTile key={p.id} p={p} selected={d.preset === p.id} live={b.presetKey === p.id} disabled={locked} onPick={() => set({ preset: p.id, primary: p.primary, secondary: p.secondary })} />
          ))}
          <button type="button" className={`bd-pal bd-pal-custom${d.preset === 'custom' ? ' on' : ''}`} aria-pressed={d.preset === 'custom'} disabled={locked} onClick={() => set({ preset: 'custom' })}>
            <span className="bd-custom-art" aria-hidden="true">
              <span className="bd-custom-wheel" />
              <span className="bd-custom-dots">
                <i style={{ background: hexOk ? d.primary : 'transparent' }} />
                <i style={{ background: hexOk ? d.secondary : 'transparent' }} />
              </span>
            </span>
            <span className="bd-pal-info">
              <span className="bd-pal-name">
                Custom
                {b.presetKey === null && <em className="bd-pal-badge live">Live</em>}
              </span>
              <span className="bd-pal-tag">Your own primary &amp; sidebar colours</span>
              <span className="bd-pal-edit"><Icon name="pen" size={12} /> Editable</span>
            </span>
            <span className="bd-pal-check" aria-hidden="true"><Icon name="check" size={13} /></span>
          </button>
        </div>
        {d.preset === 'custom' && (
          <div className="bd-custom">
            <div className="bd-custom-head">
              <Icon name="pen" size={14} />
              <b>Custom colours</b>
              <span className="muted">Only the Custom palette can be edited.</span>
            </div>
            <div className="bd-custom-fields">
              <ColourField label="Primary" hint="Buttons, links, highlights" value={d.primary} fallback={FALLBACK.primary} disabled={locked} onChange={(v) => set({ primary: v })} />
              <ColourField label="Secondary (sidebar)" hint="Sidebar background" value={d.secondary} fallback={FALLBACK.secondary} disabled={locked} onChange={(v) => set({ secondary: v })} />
            </div>
            {!hexOk && <div className="field-error">Use colours like #c62828</div>}
          </div>
        )}
        {warnings.map((w) => (
          <div key={w} className="bd-warn">
            <Icon name="alert" size={14} />
            <span>{w}</span>
          </div>
        ))}
      </Section>

      {/* 03 · Logo & identity */}
      <Section
        id="bd-sec-logo"
        n="03"
        icon="idCard"
        tone="violet"
        kicker="Logo & identity"
        title="App logo, name & address"
        sub="The logo and name in the sidebar, and the address people sign in at."
        preview={
          <div className="bd-prev-stick">
            <div className="bd-idprev">
              <div className="bd-idprev-side" style={{ background: hexOk ? d.secondary : FALLBACK.secondary, color: sidebarForeground(hexOk ? d.secondary : FALLBACK.secondary) }}>
                <div className="bd-idprev-brand">
                  {logoSrc ? <img src={logoSrc} alt="" /> : <span className="bd-idprev-mono">{initialsOf(name)}</span>}
                  <span>
                    <b>{name}</b>
                    <em>People &amp; Operations</em>
                  </span>
                </div>
                {['Dashboard', 'Attendance', 'Projects', 'Employees'].map((x, i) => (
                  <div key={x} className={`bd-idprev-nav${i === 0 ? ' on' : ''}`}>
                    <i />
                    {x}
                  </div>
                ))}
              </div>
              <div className="bd-idprev-main">
                <div className="bd-idprev-tab">
                  <span className="bd-idprev-fav">{logoSrc ? <img src={logoSrc} alt="" /> : initialsOf(name).slice(0, 1)}</span>
                  <span>{name} · Dashboard</span>
                </div>
                <div className="bd-idprev-url"><Icon name="lock" size={11} /> {normalizeLoginDomain(d.domain || 'workspace')}</div>
                <div className="bd-idprev-sizes">
                  <span><b>28 px</b> sidebar</span>
                  <span><b>40 px</b> login</span>
                </div>
              </div>
            </div>
          </div>
        }
      >
        <Group label="App logo" hint="SVG, or PNG at least 64 px tall, up to 7 MB">
          <div className="bd-logo">
            <div className="bd-logo-drop">
              {locked ? <div className="dropzone" aria-disabled>Drop SVG or PNG</div> : <FileDrop file={logoFile} onFile={setLogoFile} accept="image/svg+xml,image/png" label="Drop SVG or PNG" />}
            </div>
            <div className="bd-logo-stage" style={{ background: hexOk ? d.secondary : FALLBACK.secondary }}>
              {logoSrc ? <img src={logoSrc} alt="Logo preview" /> : <span style={{ color: sidebarForeground(hexOk ? d.secondary : FALLBACK.secondary) }}>{name}</span>}
            </div>
          </div>
          {!logoFile && d.logoFileId && !locked && (
            <button type="button" className="btn rc-btn-ghost btn-sm bd-logo-rm" onClick={() => set({ logoFileId: null, logoUrl: null })}>
              <Icon name="trash" size={13} /> Remove logo
            </button>
          )}
        </Group>

        <div className="field">
          <label htmlFor="pf-product">Product name</label>
          <div className="bd-input-ic">
            <Icon name="tag" size={14} />
            <input id="pf-product" className="input" maxLength={40} placeholder={b.tenantName} value={d.productName} disabled={locked} onChange={(e) => set({ productName: e.target.value })} />
          </div>
          <div className="field-hint">Replaces “{b.tenantName}” in the sidebar and on the login page.</div>
        </div>

        <div className="field">
          <label htmlFor="pf-domain">Login domain</label>
          <div className={`bd-input-ic${domainMsg ? (domainMsg.ok ? ' ok' : ' bad') : ''}`}>
            <Icon name="globe" size={14} />
            <input
              id="pf-domain"
              className="input"
              value={d.domain}
              disabled={locked}
              onChange={(e) => {
                set({ domain: e.target.value });
                setDomainMsg(null);
              }}
              onBlur={() => void checkDomain()}
            />
            {domainMsg && <Icon name={domainMsg.ok ? 'checkCircle' : 'xCircle'} size={15} className="bd-input-state" />}
          </div>
          {domainMsg ? <div className={domainMsg.ok ? 'field-hint bd-ok' : 'field-error'}>{domainMsg.text}</div> : <div className="field-hint">Your workspace address, e.g. acme.{ROOT_DOMAIN}. Custom domains (hr.yourcompany.com) are available on Enterprise.</div>}
        </div>
      </Section>

      {/* 04 · Typography */}
      <Section
        id="bd-sec-font"
        n="04"
        icon="fileText"
        tone="rose"
        kicker="Typography"
        title="Font pairing"
        sub="A heading font and a body font, used across the app and the login page."
        tools={
          <RcSeg<'all' | FontCategory>
            label="Font style"
            options={[{ value: 'all', label: 'All', count: FONT_PAIRS.length }, ...FONT_CATEGORIES.map((c) => ({ value: c.key, label: c.name, count: FONT_PAIRS.filter((f) => f.category === c.key).length }))]}
            value={fontCat}
            onChange={setFontCat}
          />
        }
        preview={
          <div className="bd-prev-stick">
            <div className="bd-spec" style={{ '--bd-fh': draftFont.headingStack, '--bd-fb': draftFont.bodyStack, '--bd-p': hexOk ? d.primary : FALLBACK.primary } as CSSProperties}>
              <span className="bd-spec-k">{draftFont.name} · {draftFont.heading} / {draftFont.body}</span>
              <div className="bd-spec-aa">Aa</div>
              <h4>Payroll approved for 128 people</h4>
              <p>December salaries are ready. Payslips reach everyone’s inbox tonight, and the bank file is waiting for your approval.</p>
              <div className="bd-spec-nums">
                <span><b>₹4,82,500</b><em>Net pay</em></span>
                <span><b>96.4%</b><em>Attendance</em></span>
                <span><b>12</b><em>On leave</em></span>
              </div>
              <div className="bd-spec-row">
                <span className="bd-spec-btn">Approve payroll</span>
                <span className="bd-spec-tag">Ready</span>
              </div>
              <div className="bd-spec-abc">ABCDEFGHIJKLMNOPQRSTUVWXYZ<br />abcdefghijklmnopqrstuvwxyz · 0123456789</div>
            </div>
          </div>
        }
      >
        <div className="bd-fonts" role="radiogroup" aria-label="Font pairing">
          {shownFonts.map((f) => (
            <FontTile key={f.key} f={f} selected={d.font === f.key} live={b.fontKey === f.key} disabled={locked} onPick={() => set({ font: f.key })} />
          ))}
        </div>
      </Section>

      {/* 05 · History */}
      <Section id="bd-sec-history" n="05" icon="history" tone="amber" kicker="History" title="Published themes" sub="Every publish is kept. Restore one to publish it again as a new version." tools={<span className="bd-count">{b.versions.length} recent</span>}>
        {b.versions.length === 0 ? (
          <div className="bd-hv-empty">
            <Icon name="history" size={22} />
            <b>Nothing published yet</b>
            <span>Your first publish appears here.</span>
          </div>
        ) : (
          <ol className="bd-hist">
            {b.versions.map((v, i) => {
              const isLive = v.status === 'PUBLISHED';
              const prev = b.versions[i + 1];
              const vLogin = v.login ?? DEFAULT_LOGIN_BRANDING;
              const diff = prev
                ? [
                    (v.primaryHex !== prev.primaryHex || v.secondaryHex !== prev.secondaryHex) && 'Colours',
                    v.fontKey !== prev.fontKey && 'Font',
                    JSON.stringify(v.login) !== JSON.stringify(prev.login) && 'Login page',
                    v.hasLogo !== prev.hasLogo && 'Logo',
                    v.productName !== prev.productName && 'Name',
                    v.domain !== prev.domain && 'Domain',
                  ].filter(Boolean)
                : ['First publish'];
              const by = v.publishedByName ?? 'System';
              return (
                <li key={v.id} className={`bd-hv${isLive ? ' live' : ''}`}>
                  <span className="bd-hv-node" aria-hidden="true" />
                  <div className="bd-hv-card">
                    <div className="bd-hv-thumbs" aria-hidden="true">
                      <span className="bd-pal-mock bd-hv-app" style={{ '--bd-p': v.primaryHex, '--bd-s': v.secondaryHex } as CSSProperties}>
                        <span className="bd-pal-side"><i /><i /><i /></span>
                        <span className="bd-pal-body"><i className="bd-pal-line" /><i className="bd-pal-btn" /></span>
                      </span>
                      <span className="bd-hv-login">
                        <LoginMock l={vLogin} logoSrc={null} name={v.productName ?? b.tenantName} tile />
                      </span>
                    </div>
                    <div className="bd-hv-body">
                      <div className="bd-hv-top">
                        <span className="bd-hv-v">v{v.version}</span>
                        <b>{v.paletteName ?? 'Custom colours'}</b>
                        {isLive && <span className="bd-hv-live"><i />Live</span>}
                      </div>
                      <div className="bd-hv-chips">
                        <span><Icon name="fileText" size={11} />{fontPairOf(v.fontKey).name}</span>
                        <span><Icon name="login" size={11} />{v.login ? LOGIN_LAYOUTS.find((x) => x.key === v.login!.layout)?.name : 'Default login'}</span>
                        <span className="sw"><i style={{ background: v.primaryHex }} /><i style={{ background: v.secondaryHex }} />{v.primaryHex}</span>
                      </div>
                      {diff.length > 0 && (
                        <div className="bd-hv-diff">
                          <Icon name="sparkle" size={11} />
                          {diff.join(' · ')}
                        </div>
                      )}
                      <div className="bd-hv-foot">
                        <span className="bd-hv-av">{initialsOf(by)}</span>
                        <span>
                          <b>{by}</b> · {formatDate(v.publishedAt)} <em>({ago(v.publishedAt)})</em>
                        </span>
                      </div>
                    </div>
                    <div className="bd-hv-act">
                      {isLive ? (
                        <span className="bd-hv-current"><Icon name="checkCircle" size={14} />Current</span>
                      ) : (
                        <button className="btn rc-btn-ghost btn-sm" disabled={locked || busy} onClick={() => setRestore(v)}>
                          <Icon name="rotate" size={13} /> Restore
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Section>

      {restore && (
        <Modal
          title={<RcDlgTitle icon="history" sub="Published again as a new version">Restore theme v{restore.version}?</RcDlgTitle>}
          className={`${RC_DLG} bd-dlg`}
          onClose={() => setRestore(null)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setRestore(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={busy} onClick={() => void doRestore(restore.id)}>
                <Icon name="rotate" size={14} /> {busy ? 'Restoring…' : 'Restore'}
              </button>
            </>
          }
        >
          <div className="bd-dlg-body">
            <div className="bd-dlg-sw">
              <i style={{ background: restore.primaryHex }} />
              <i style={{ background: restore.secondaryHex }} />
              <b>{restore.paletteName ?? `Custom ${restore.primaryHex} / ${restore.secondaryHex}`}</b>
              <span className="muted">· {fontPairOf(restore.fontKey).name}</span>
            </div>
            <p>The login page, colours, font, logo and product name of that version are published again as a new version. Your login domain stays as it is.</p>
          </div>
        </Modal>
      )}
      {confirmDomain && (
        <Modal
          title={<RcDlgTitle icon="globe" sub="Everyone signs in at the new address">Move the workspace to {normalizeLoginDomain(d.domain)}?</RcDlgTitle>}
          className={`${RC_DLG} bd-dlg`}
          onClose={() => setConfirmDomain(false)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setConfirmDomain(false)}>Cancel</button>
              <button className="btn btn-primary" disabled={busy} onClick={() => void publish()}>
                <Icon name="globe" size={14} /> {busy ? 'Publishing…' : 'Publish and move'}
              </button>
            </>
          }
        >
          <div className="bd-dlg-body">
            <div className="bd-move">
              <span className="old">{b.domain}</span>
              <Icon name="arrowRight" size={16} />
              <span className="new">{normalizeLoginDomain(d.domain)}</span>
            </div>
            <p>
              Everyone signs in at {normalizeLoginDomain(d.domain)} from now on and {b.domain} stops working. We’ll alert all users by email; desktop tracker users need to update the workspace field.
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}
