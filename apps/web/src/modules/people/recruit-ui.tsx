import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import './recruit.css';

/*
 * Recruitment look (Candidates, Interviews): a deep navy hero with its own figures, gradient-ring avatars,
 * score rings and a three-step stage track. Deliberately different from the shared card / table kit.
 */

/** Navy hero band: icon, title, sub, actions on the left; `aside` (figures, pipeline) on the right. */
export function RcHero({ icon, title, sub, actions, aside }: { icon: IconName; title: ReactNode; sub?: ReactNode; actions?: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rc-hero">
      <svg className="rc-hero-art" viewBox="0 0 400 240" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeWidth="1">
          <circle cx="330" cy="40" r="70" />
          <circle cx="330" cy="40" r="120" strokeDasharray="2 7" />
          <circle cx="330" cy="40" r="170" />
        </g>
      </svg>
      <div className="rc-hero-main">
        <div className="rc-hero-text">
          <span className="rc-hero-ic" aria-hidden="true"><Icon name={icon} size={24} /></span>
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
        </div>
        {actions && <div className="rc-hero-actions">{actions}</div>}
      </div>
      {aside && <div className="rc-hero-aside">{aside}</div>}
    </section>
  );
}

/** One figure in the hero: big number, label, small icon. Clickable when `onClick` is given. */
export function RcFigure({ value, label, icon, tone = 'blue', on, onClick }: { value: ReactNode; label: ReactNode; icon: IconName; tone?: RcTone; on?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <span className="rc-fig-ic" aria-hidden="true"><Icon name={icon} size={15} /></span>
      <span className="rc-fig-n tnum">{value}</span>
      <span className="rc-fig-l">{label}</span>
    </>
  );
  return onClick ? (
    <button type="button" className={`rc-fig t-${tone}${on ? ' on' : ''}`} aria-pressed={!!on} onClick={onClick}>{body}</button>
  ) : (
    <div className={`rc-fig t-${tone}`}>{body}</div>
  );
}

export type RcTone = 'blue' | 'amber' | 'violet' | 'green' | 'red' | 'slate' | 'teal';

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

/** Initials inside a conic gradient ring, hue fixed per name. */
export function RcAvatar({ name, size = 42 }: { name: string; size?: number }) {
  return (
    <span className="rc-ava" style={{ width: size, height: size, fontSize: Math.round(size * 0.36), '--h': hueOf(name) } as CSSProperties} aria-hidden="true">
      <span>{initialsOf(name) || '?'}</span>
    </span>
  );
}

/** Score out of 10 as a ring; empty ring with a dash when unscored. */
export function ScoreRing({ score, size = 46 }: { score: number | null | undefined; size?: number }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const v = score == null ? 0 : Math.max(0, Math.min(10, score));
  const band = score == null ? 'none' : v >= 7.5 ? 'hi' : v >= 5 ? 'mid' : 'lo';
  return (
    <span className={`rc-ring b-${band}`} style={{ width: size, height: size }} title={score == null ? 'Not scored yet' : `${v.toFixed(1)} out of 10`}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle className="trk" cx="22" cy="22" r={r} />
        <circle className="val" cx="22" cy="22" r={r} strokeDasharray={`${(v / 10) * c} ${c}`} />
      </svg>
      <b className="tnum">{score == null ? '—' : v.toFixed(1)}</b>
    </span>
  );
}

const TRACK = ['Screening', 'Interview', 'Offer'] as const;
/** Where an application sits: index on the three-step track, and a colour family. */
export function stageInfo(stage: string): { step: number; tone: RcTone; closed: boolean } {
  switch (stage) {
    case 'SCREENING': return { step: 0, tone: 'amber', closed: false };
    case 'INTERVIEW': return { step: 1, tone: 'blue', closed: false };
    case 'OFFERED': return { step: 2, tone: 'violet', closed: false };
    case 'HIRED': return { step: 3, tone: 'green', closed: false };
    case 'REJECTED': return { step: -1, tone: 'red', closed: true };
    default: return { step: -1, tone: 'slate', closed: true };
  }
}

/** Three dots joined by a line, filled up to the current step; closed-out stages show the label in their colour. */
export function StageTrack({ stage, label }: { stage: string; label: string }) {
  const s = stageInfo(stage);
  return (
    <span className={`rc-track t-${s.tone}${s.closed ? ' closed' : ''}`} style={{ '--p': s.closed ? 0 : Math.min(s.step, 2) / 2 } as CSSProperties}>
      <span className="rc-track-rail" aria-hidden="true">
        <span className="rc-track-fill" />
        {TRACK.map((t, i) => (
          <span key={t} className={`rc-track-dot${!s.closed && i <= s.step ? ' done' : ''}${!s.closed && i === Math.min(s.step, 2) ? ' cur' : ''}`} />
        ))}
      </span>
      <span className="rc-track-label">
        {s.closed && <Icon name={stage === 'REJECTED' ? 'xCircle' : 'dot'} size={13} />}
        {stage === 'HIRED' && <Icon name="checkCircle" size={13} />}
        {label}
      </span>
    </span>
  );
}

/** Segmented control with counts (Interviews tabs, panel filter). */
export function RcSeg<T extends string>({ options, value, onChange, label }: { options: { value: T; label: ReactNode; count?: number; icon?: IconName }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="rc-seg" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} className={`rc-seg-btn${o.value === value ? ' on' : ''}`} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label}
          {o.count != null && <span className="rc-seg-n tnum">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Class for recruitment dialogs (navy header band, soft fields, blue footer button). */
export const RC_DLG = 'rc-dlg';

/** Dialog title: glass icon tile, title and an optional one-line sub. */
export function RcDlgTitle({ icon, sub, children }: { icon: IconName; sub?: ReactNode; children: ReactNode }) {
  return (
    <span className="rc-dlg-title">
      <span className="rc-dlg-ic" aria-hidden="true"><Icon name={icon} size={19} /></span>
      <span className="rc-dlg-text">
        <span className="rc-dlg-name">{children}</span>
        {sub && <span className="rc-dlg-sub">{sub}</span>}
      </span>
    </span>
  );
}

/** Empty state with an icon medallion. */
export function RcEmpty({ icon, title, children }: { icon: IconName; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="rc-empty">
      <span className="rc-empty-ic" aria-hidden="true"><Icon name={icon} size={26} /></span>
      <b>{title}</b>
      {children && <span>{children}</span>}
    </div>
  );
}
