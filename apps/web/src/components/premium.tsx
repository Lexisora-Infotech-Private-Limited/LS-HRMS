import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import './premium.css';

/*
 * Premium page kit shared by module pages: hero, stat tiles, pill tabs, search box, section heads,
 * monogram / avatar chips, status pills, fact rows, dialog titles and progress bars.
 * Styles: premium.css (on top of the .phero / .pcard / .ptable / .ptabs rules in styles/app.css).
 */
/** Page hero: gradient icon tile, optional kicker, title, sub and actions (same look as Attendance / Time off). */
export function WorkHero({ icon, title, sub, kicker, actions, lead }: { icon: IconName; title: ReactNode; sub?: ReactNode; kicker?: ReactNode; actions?: ReactNode; lead?: ReactNode }) {
  return (
    <section className="phero wk-hero">
      <svg className="phero-art" viewBox="0 0 220 180" aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeWidth="1.2">
          <rect x="96" y="22" width="96" height="96" rx="22" transform="rotate(12 144 70)" />
          <rect x="70" y="0" width="148" height="148" rx="34" transform="rotate(12 144 70)" strokeDasharray="3 6" />
          <circle cx="144" cy="70" r="20" />
        </g>
      </svg>
      <div className="phero-main">
        {lead ?? (
          <span className="phero-ic" aria-hidden="true">
            <Icon name={icon} size={26} />
          </span>
        )}
        <div className="phero-text">
          {kicker && <div className="wk-hero-kicker">{kicker}</div>}
          <h2>{title}</h2>
          {sub && <div className="wk-hero-sub">{sub}</div>}
        </div>
        {actions && <div className="wk-hero-actions">{actions}</div>}
      </div>
    </section>
  );
}

export type StatTone = 'blue' | 'green' | 'amber' | 'violet' | 'slate' | 'red';
export type StatItem = { label: ReactNode; value: ReactNode; sub?: ReactNode; icon: IconName; tone?: StatTone };
/** KPI row as raised tiles with a tinted icon chip. */
export function StatTiles({ items }: { items: StatItem[] }) {
  return (
    <div className="wk-stats">
      {items.map((k, i) => (
        <div key={i} className={`wk-stat t-${k.tone ?? 'blue'}`}>
          <span className="wk-stat-ic" aria-hidden="true"><Icon name={k.icon} size={18} /></span>
          <div className="wk-stat-label">{k.label}</div>
          <div className="wk-stat-value">{k.value}</div>
          {k.sub && <div className="wk-stat-sub">{k.sub}</div>}
        </div>
      ))}
    </div>
  );
}

/** Pill tabs with an icon and optional count. */
export function PillTabs<T extends string>({ tabs, value, onChange, label }: { tabs: { value: T; label: ReactNode; icon: IconName; count?: number | null }[]; value: T; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="ptabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" aria-selected={t.value === value} className={`ptab${t.value === value ? ' on' : ''}`} onClick={() => onChange(t.value)}>
          <Icon name={t.icon} size={15} />
          <span>{t.label}</span>
          {t.count != null && <span className="ptab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Search input with a leading magnifier and a clear button. */
export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="wk-searchbox">
      <Icon name="search" size={16} />
      <input className="input" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
      {value && (
        <button type="button" className="wk-searchbox-clear" aria-label="Clear search" onClick={() => onChange('')}>
          <Icon name="x" size={14} />
        </button>
      )}
    </label>
  );
}

/** Card section heading: icon tile, title, optional trailing slot. */
export function SectionHead({ icon, title, end, count }: { icon: IconName; title: ReactNode; end?: ReactNode; count?: number }) {
  return (
    <div className="pcard-h wk-sec-h">
      <span className="wk-sec-ic" aria-hidden="true"><Icon name={icon} size={16} /></span>
      <h3>{title}</h3>
      {count != null && <span className="wk-count">{count}</span>}
      {end && <span className="end">{end}</span>}
    </div>
  );
}

/** Deterministic hue per string, so a project / person keeps its colour everywhere. */
const HUES = [221, 199, 262, 168, 24, 338, 142, 291];
export function hueOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length] ?? 221;
}
/** Size + `--h` hue custom property for avatar / monogram tiles. */
const tile = (size: number, font: number, seed: string): CSSProperties => ({ width: size, height: size, fontSize: font, '--h': hueOf(seed) }) as CSSProperties;

/** Project key tile ("AT") in the project's colour. */
export function Monogram({ text, seed, size = 38 }: { text: string; seed?: string; size?: number }) {
  return (
    <span className="wk-mono" style={tile(size, Math.round(size * 0.34), seed ?? text)} aria-hidden="true">
      {text.slice(0, 3)}
    </span>
  );
}

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
/** Avatar initials + name. */
export function Person({ name, sub, size = 28 }: { name: string | null | undefined; sub?: ReactNode; size?: number }) {
  if (!name) return <span className="faint">—</span>;
  return (
    <span className="wk-person">
      <span className="wk-ava" style={tile(size, Math.round(size * 0.38), name)} aria-hidden="true">{initialsOf(name)}</span>
      <span className="wk-person-text">
        <span className="wk-person-name">{name}</span>
        {sub && <span className="wk-person-sub">{sub}</span>}
      </span>
    </span>
  );
}

/** Overlapping avatar stack. */
export function AvatarStack({ names, max = 5 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  return (
    <span className="wk-ava-stack" aria-hidden="true">
      {shown.map((n) => (
        <span key={n} className="wk-ava" title={n} style={tile(28, 11, n)}>{initialsOf(n)}</span>
      ))}
      {names.length > max && <span className="wk-ava more" style={{ width: 28, height: 28, fontSize: 11 }}>+{names.length - max}</span>}
    </span>
  );
}


export type Health = 'good' | 'warn' | 'bad' | 'done' | 'idle';
/** Status pill with a glowing dot; `kind` picks the colour. */
export function HealthPill({ kind, children, title }: { kind: Health; children: ReactNode; title?: string }) {
  return (
    <span className={`wk-pill k-${kind}`} title={title}>
      <span className="wk-pill-dot" />
      {children}
    </span>
  );
}

/** Tech stack as small chips. */
export function TechChips({ items }: { items: string[] }) {
  return (
    <span className="wk-chips">
      {items.map((t) => <span key={t} className="wk-chip">{t}</span>)}
    </span>
  );
}

/** Label + value row with a leading icon (drawers, about cards). */
export function Facts({ rows }: { rows: { icon: IconName; label: ReactNode; value: ReactNode; hide?: boolean }[] }) {
  return (
    <div className="wk-facts">
      {rows.filter((r) => !r.hide).map((r, i) => (
        <div key={i} className="wk-fact">
          <span className="wk-fact-ic" aria-hidden="true"><Icon name={r.icon} size={15} /></span>
          <span className="wk-fact-label">{r.label}</span>
          <span className="wk-fact-value">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Dialog title with a leading icon tile. */
export function DialogTitle({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <>
      <span className="wk-dlg-ic" aria-hidden="true"><Icon name={icon} size={17} /></span>
      <span>{children}</span>
    </>
  );
}

export function Progress({ pct }: { pct: number }) {
  const v = Math.max(0, Math.min(100, pct));
  return (
    <div className={`wk-progress${v >= 100 ? ' full' : ''}`}>
      <span className="tnum wk-progress-pct">{pct}%</span>
      <div className="wk-progress-bar" role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${v}%` }} /></div>
    </div>
  );
}

