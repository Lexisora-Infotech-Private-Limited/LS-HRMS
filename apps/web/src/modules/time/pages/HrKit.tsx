import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import type { RcTone } from '@/modules/people/recruit-ui';

/*
 * Small premium atoms for the HR-facing time screens (approvals, shifts, locations, ID compliance,
 * attendance policy). Styles: ../time.css, "HR premium" block (`hr-` classes).
 */

/** Rounded icon chip in a tone colour (row type marker). */
export function HrIc({ icon, tone = 'blue', size = 36, solid }: { icon: IconName; tone?: RcTone; size?: number; solid?: boolean }) {
  return (
    <span className={`hr-ic t-${tone}${solid ? ' solid' : ''}`} style={{ width: size, height: size } as CSSProperties} aria-hidden="true">
      <Icon name={icon} size={Math.round(size * 0.46)} />
    </span>
  );
}

/** Tinted pill with an optional leading icon or dot. */
export function HrPill({ tone = 'blue', icon, dot, children, title }: { tone?: RcTone; icon?: IconName; dot?: boolean; children: ReactNode; title?: string }) {
  return (
    <span className={`hr-pill t-${tone}`} title={title}>
      {icon ? <Icon name={icon} size={13} /> : dot ? <i aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

/**
 * Toggle switch with the same semantics as the matrix `Check` (role="checkbox", aria-checked,
 * click toggles, disabled when there is no handler).
 */
export function HrSwitch({ checked, onChange, disabled, label }: { checked: boolean; onChange?: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      className={`hr-switch${checked ? ' on' : ''}`}
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled || !onChange}
      onClick={(e) => {
        e.stopPropagation();
        onChange?.(!checked);
      }}
    >
      <span className="hr-switch-knob">{checked && <Icon name="check" size={11} />}</span>
    </button>
  );
}
