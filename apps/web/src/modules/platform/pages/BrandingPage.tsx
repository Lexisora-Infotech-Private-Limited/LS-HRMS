import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { DEFAULT_FONT_KEY, FONT_PAIRS, HEX_RE, ROOT_DOMAIN, fontPairOf, brandContrastWarnings, formatDate, normalizeLoginDomain, sidebarForeground, type BrandPalette, type BrandingDto } from '@lexisora/shared';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { FileDrop } from '@/components/form';
import { Icon } from '@/components/icons';
import { RC_DLG, RcDlgTitle, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { HttpError, uploadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { loadFontPair } from '@/lib/fonts';
import { brandingApi, saasKeys, useBranding } from '../api';
import '../platform.css';
import '../branding-premium.css';

type Draft = { preset: string; primary: string; secondary: string; font: string; productName: string; domain: string; logoFileId: string | null; logoUrl: string | null };

const draftOf = (b: BrandingDto): Draft => ({
  preset: b.presetKey ?? 'custom',
  primary: b.primaryHex,
  secondary: b.secondaryHex,
  font: b.fontKey,
  productName: b.productName ?? '',
  domain: b.domain,
  logoFileId: b.logoFileId,
  logoUrl: b.logoUrl,
});

const FALLBACK = { primary: '#0047ab', secondary: '#061533' };

/** Live preview (wireframe mock): sidebar in the secondary colour, cards and button in the primary. */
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

function LoginPreview({ d, logoSrc, name, enterprise }: { d: Draft; logoSrc: string | null; name: string; enterprise: boolean }) {
  const primary = HEX_RE.test(d.primary) ? d.primary : FALLBACK.primary;
  const secondary = HEX_RE.test(d.secondary) ? d.secondary : FALLBACK.secondary;
  const f = fontPairOf(d.font);
  return (
    <div className="bd-login" aria-label="Login page preview" style={{ '--bd-p': primary, '--bd-s': secondary, '--bd-fh': f.headingStack, '--bd-fb': f.bodyStack } as CSSProperties}>
      <div className="bd-login-card">
        {logoSrc ? <img src={logoSrc} alt="" /> : <div className="bd-login-name">{name}</div>}
        <div className="bd-login-sub">Sign in to {normalizeLoginDomain(d.domain || 'workspace')}</div>
        <div className="bd-login-input"><Icon name="user" size={12} /></div>
        <div className="bd-login-input"><Icon name="lock" size={12} /></div>
        <div className="bd-login-btn" style={{ background: primary }}>Sign in</div>
        {!enterprise && <div className="bd-login-foot">Powered by Lexisora HRMS</div>}
      </div>
    </div>
  );
}

/** One palette tile: a mini app mock in its colours, name, tagline and both hex codes. */
function PaletteTile({ p, selected, live, disabled, onPick }: { p: BrandPalette; selected: boolean; live: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`bd-pal${selected ? ' on' : ''}`} aria-pressed={selected} disabled={disabled} onClick={onPick} style={{ '--bd-p': p.primary, '--bd-s': p.secondary } as CSSProperties}>
      <span className="bd-pal-mock" aria-hidden="true">
        <span className="bd-pal-side">
          <i /><i /><i />
        </span>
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

/** One font pairing tile: a big "Aa" and a headline in the heading font, a sample line in the body font. */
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

/** One colour field of the Custom editor: a large swatch that opens the picker, and the hex input. */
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

/** Branding (wireframe "Branding"): built-in palettes or custom colours, logo, product name, login domain. */
export default function BrandingPage() {
  const qc = useQueryClient();
  const { reload } = useAuth();
  const { toast, toastError } = useToast();
  const q = useBranding();
  const [d, setD] = useState<Draft | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [mode, setMode] = useState<'app' | 'login'>('app');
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

  if (q.isLoading || (!d && !q.error)) return <Loading />;
  if (q.error || !q.data || !d) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const b = q.data;
  const locked = b.locked;
  const set = (patch: Partial<Draft>) => setD((s) => (s ? { ...s, ...patch } : s));
  const warnings = brandContrastWarnings(d.primary, d.secondary);
  const name = d.productName.trim() || b.tenantName;
  const logoSrc = filePreview ?? d.logoUrl;
  const hexOk = HEX_RE.test(d.primary) && HEX_RE.test(d.secondary);
  const domainChanged = normalizeLoginDomain(d.domain) !== b.domain;
  const livePalette = b.palettes.find((p) => p.id === b.presetKey) ?? null;
  const liveName = livePalette?.name ?? 'Custom colours';
  const dirty =
    d.primary.toLowerCase() !== b.primaryHex.toLowerCase() ||
    d.secondary.toLowerCase() !== b.secondaryHex.toLowerCase() ||
    d.font !== b.fontKey ||
    (d.productName.trim() || null) !== (b.productName ?? null) ||
    domainChanged ||
    d.logoFileId !== b.logoFileId ||
    logoFile !== null;
  const canPublish = !locked && !busy && hexOk && !(domainMsg !== null && !domainMsg.ok);
  const onPublish = () => (domainChanged ? setConfirmDomain(true) : void publish());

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
      await brandingApi.publish({ presetKey: d.preset === 'custom' ? null : d.preset, primaryHex: d.primary, secondaryHex: d.secondary, fontKey: d.font, logoFileId, productName: d.productName.trim() || null, domain: d.domain });
      setLogoFile(null);
      setDomainMsg(null);
      await qc.invalidateQueries({ queryKey: saasKeys.branding });
      await reload();
      toast('Saved');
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
      await reload();
      toast('Saved');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
      setRestore(null);
    }
  }

  return (
    <div data-screen-label="Branding" className="stack rc-page bd-page" style={{ gap: 20 }}>
      <RcHero
        icon="palette"
        title="Branding"
        sub="Each client tenant gets its own colors, logo and login domain."
        actions={
          <button className="btn rc-btn-glow" disabled={!canPublish} onClick={onPublish}>
            <Icon name="sparkle" size={15} />
            {busy ? 'Publishing…' : 'Publish theme'}
          </button>
        }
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
              <div className="wide"><span>Font</span><b>{fontPairOf(b.fontKey).name} · {fontPairOf(b.fontKey).heading} / {fontPairOf(b.fontKey).body}</b></div>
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

      <div className="bd-grid">
        <div className="bd-col">
          {/* Brand palette */}
          <section className="bd-card">
            <header className="bd-card-head">
              <span className="bd-card-ic"><Icon name="palette" size={17} /></span>
              <div className="grow">
                <span className="bd-kicker">Brand palette</span>
                <h3>Pick a look</h3>
              </div>
              <span className="bd-count">{b.palettes.length} built-in · 1 custom</span>
            </header>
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
          </section>

          {/* Typography */}
          <section className="bd-card">
            <header className="bd-card-head">
              <span className="bd-card-ic rose"><Icon name="fileText" size={17} /></span>
              <div className="grow">
                <span className="bd-kicker">Typography</span>
                <h3>Font pairing</h3>
              </div>
              <span className="bd-count">{FONT_PAIRS.length} pairings</span>
            </header>
            <div className="bd-fonts" role="radiogroup" aria-label="Font pairing">
              {FONT_PAIRS.map((f) => (
                <FontTile key={f.key} f={f} selected={d.font === f.key} live={b.fontKey === f.key} disabled={locked} onPick={() => set({ font: f.key })} />
              ))}
            </div>
            <div className="bd-font-note">
              <Icon name="sparkle" size={13} />
              Headings use the first font and all other text the second, across the whole app for everyone in this workspace.
            </div>
          </section>

          {/* Identity */}
          <section className="bd-card">
            <header className="bd-card-head">
              <span className="bd-card-ic violet"><Icon name="idCard" size={17} /></span>
              <div className="grow">
                <span className="bd-kicker">Identity</span>
                <h3>Logo, name &amp; address</h3>
              </div>
            </header>

            <div className="field">
              <label>Logo</label>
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
              <div className="field-hint">SVG, or PNG at least 64 px tall, up to 7 MB. Shown at 28 px in the sidebar and 40 px on the login page.</div>
            </div>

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
          </section>

          {/* Publish */}
          <div className={`bd-publish${dirty ? ' dirty' : ''}`}>
            <div className="grow">
              <b>{dirty ? 'Unpublished changes' : 'Everything is live'}</b>
              {b.version && (
                <span>
                  Live: v{b.version} · published {formatDate(b.publishedAt)}{b.publishedByName ? ` by ${b.publishedByName}` : ''}
                </span>
              )}
            </div>
            <button className="btn rc-btn-glow" disabled={!canPublish} onClick={onPublish}>
              <Icon name="sparkle" size={15} />
              {busy ? 'Publishing…' : 'Publish theme'}
            </button>
          </div>
        </div>

        <div className="bd-col bd-side">
          <section className="bd-card bd-preview-card">
            <header className="bd-card-head">
              <span className="bd-card-ic teal"><Icon name="eye" size={17} /></span>
              <div className="grow">
                <span className="bd-kicker">Live preview</span>
                <h3>
                  {d.preset === 'custom' ? 'Custom colours' : b.palettes.find((p) => p.id === d.preset)?.name ?? 'Custom colours'} · {fontPairOf(d.font).name}
                </h3>
              </div>
              <RcSeg<'app' | 'login'>
                label="Preview"
                options={[
                  { value: 'app', label: 'App preview', icon: 'monitor' },
                  { value: 'login', label: 'Preview login page', icon: 'login' },
                ]}
                value={mode}
                onChange={setMode}
              />
            </header>
            <div className="bd-browser">
              <div className="bd-browser-bar">
                <span className="bd-dots"><i /><i /><i /></span>
                <span className="bd-url"><Icon name="lock" size={11} /> {normalizeLoginDomain(d.domain || 'workspace')}</span>
              </div>
              {mode === 'app' ? <AppPreview d={d} logoSrc={logoSrc} name={name} /> : <LoginPreview d={d} logoSrc={logoSrc} name={name} enterprise={b.planCode === 'ENTERPRISE'} />}
            </div>
          </section>

          <section className="bd-card">
            <header className="bd-card-head">
              <span className="bd-card-ic amber"><Icon name="history" size={17} /></span>
              <div className="grow">
                <span className="bd-kicker">History</span>
                <h3>Published themes</h3>
              </div>
              <span className="bd-count">{b.versions.length}</span>
            </header>
            <div className="bd-versions">
              {b.versions.length === 0 && <div className="muted">Nothing published yet.</div>}
              {b.versions.map((v) => {
                const isLive = v.status === 'PUBLISHED';
                return (
                  <div key={v.id} className={`bd-ver${isLive ? ' live' : ''}`}>
                    <span className="bd-ver-dot" aria-hidden="true" />
                    <span className="bd-ver-sw" aria-hidden="true">
                      <i style={{ background: v.primaryHex }} />
                      <i style={{ background: v.secondaryHex }} />
                    </span>
                    <span className="grow bd-ver-txt">
                      <b>v{v.version} · {v.paletteName ?? `Custom ${v.primaryHex} / ${v.secondaryHex}`}</b>
                      <span className="bd-ver-font">{fontPairOf(v.fontKey).name}</span>
                      <span>{formatDate(v.publishedAt)}{v.publishedByName ? ` · ${v.publishedByName}` : ''}</span>
                    </span>
                    {isLive ? (
                      <span className="em-status s-active bd-ver-live">Live</span>
                    ) : (
                      <button className="btn rc-btn-ghost btn-sm" disabled={locked || busy} onClick={() => setRestore(v)}>
                        <Icon name="rotate" size={13} /> Restore
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>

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
            <p>The colours, logo and product name of that version are published again as a new version. Your login domain stays as it is.</p>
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
