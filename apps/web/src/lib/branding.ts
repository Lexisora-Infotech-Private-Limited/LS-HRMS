import { isOriginalBrand, sidebarForeground } from '@lexisora/shared';
import { applyFont } from './fonts';

/**
 * Tenant white-label, applied at runtime exactly like the Branding page preview:
 *  - primary colour (`accent`)  → accent ramp (links, tags, highlights) and filled primary buttons;
 *  - secondary colour (`accent2`) → the sidebar, with readable text picked by contrast.
 * Ramps are derived with color-mix so every component that uses the tokens follows the palette.
 * A published theme is applied exactly as published, whatever its colours (so the app always matches
 * the Branding page preview). No branding (`null`: the workspace never published a theme) clears every
 * override, and the app shows its built-in theme from design-system.css.
 */

export function applyBranding(b: Brand | null | undefined) {
  rememberBranding(b);
  paint(b);
}

type Brand = { accent: string; accent2: string; font?: string | null };
const STORE_KEY = 'lx.branding';
const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Keep the last tenant theme in the browser so the login page (shown before any session exists)
 * uses the same colours as the app. Without this the login page always showed the stock navy
 * theme while the app switched to the published brand after sign-in.
 */
function rememberBranding(b: Brand | null | undefined) {
  try {
    if (b) localStorage.setItem(STORE_KEY, JSON.stringify({ accent: b.accent, accent2: b.accent2, font: b.font ?? null }));
    else localStorage.removeItem(STORE_KEY);
  } catch {}
}

/** Paint the remembered theme at startup, before the session is restored. */
export function restoreBranding() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const b = JSON.parse(raw) as Partial<Brand>;
    if (typeof b.accent === 'string' && typeof b.accent2 === 'string' && HEX.test(b.accent) && HEX.test(b.accent2)) paint({ accent: b.accent, accent2: b.accent2, font: typeof b.font === 'string' ? b.font : null });
  } catch {}
}

function paint(b: Brand | null | undefined) {
  const root = document.documentElement.style;
  for (const k of BRAND_KEYS) root.removeProperty(k);
  applyFont(b?.font);
  if (!b) return;
  // "Lexisora original" (or the stock colours) is the built-in theme itself: nothing to override.
  if (isOriginalBrand(b.accent, b.accent2)) return;
  const a = b.accent;
  root.setProperty('--color-accent', a);
  root.setProperty('--color-accent-2', b.accent2);
  root.setProperty('--color-accent-2-100', `color-mix(in srgb, ${b.accent2} 10%, white)`);
  root.setProperty('--color-accent-2-800', `color-mix(in srgb, ${b.accent2} 52%, black)`);
  root.setProperty('--color-accent-100', `color-mix(in srgb, ${a} 10%, white)`);
  root.setProperty('--color-accent-200', `color-mix(in srgb, ${a} 22%, white)`);
  root.setProperty('--color-accent-300', `color-mix(in srgb, ${a} 45%, white)`);
  root.setProperty('--color-accent-400', `color-mix(in srgb, ${a} 70%, white)`);
  root.setProperty('--color-accent-500', a);
  root.setProperty('--color-accent-600', `color-mix(in srgb, ${a} 85%, black)`);
  root.setProperty('--color-accent-700', `color-mix(in srgb, ${a} 70%, black)`);
  root.setProperty('--color-accent-800', `color-mix(in srgb, ${a} 52%, black)`);
  root.setProperty('--color-accent-900', `color-mix(in srgb, ${a} 35%, black)`);
  // Filled primary buttons ("Primary action" in the preview).
  root.setProperty('--color-btn-primary', a);
  // Punch in / out buttons follow the brand too: highlight, body, and the darker 3D edge.
  root.setProperty('--punch-1', `color-mix(in srgb, ${a} 62%, white)`);
  root.setProperty('--punch-2', a);
  root.setProperty('--punch-3', `color-mix(in srgb, ${a} 62%, black)`);
  // Sidebar in the secondary colour.
  applySidebar(root, b.accent2);
}

/** Sidebar in the secondary colour ("Secondary (sidebar)" in the preview), with readable text picked by contrast. */
function applySidebar(root: CSSStyleDeclaration, s: string) {
  const fg = sidebarForeground(s);
  root.setProperty('--color-sidebar-bg', s);
  root.setProperty('--color-sidebar-text', `color-mix(in srgb, ${fg} 92%, ${s})`);
  root.setProperty('--color-sidebar-text-muted', `color-mix(in srgb, ${fg} 62%, ${s})`);
  root.setProperty('--color-sidebar-active-text', fg);
  root.setProperty('--color-sidebar-hover', `color-mix(in srgb, ${fg} 10%, transparent)`);
  root.setProperty('--color-sidebar-active-bg', `color-mix(in srgb, ${fg} 18%, transparent)`);
  root.setProperty('--color-sidebar-border', `color-mix(in srgb, ${fg} 14%, transparent)`);
  // Accent Rail details (active rail, icon, group titles, monogram/badge) in the readable foreground.
  root.setProperty('--color-sidebar-active-icon', fg);
  root.setProperty('--color-sidebar-rail', fg);
  root.setProperty('--color-sidebar-rail-strong', `color-mix(in srgb, ${fg} 30%, ${s})`);
  root.setProperty('--color-sidebar-group', `color-mix(in srgb, ${fg} 62%, ${s})`);
  // Heroes, active chips and table heads carry white text on the brand ink: a light secondary is
  // darkened for them (the sidebar itself keeps the exact colour, with dark text).
  if (fg !== '#ffffff') root.setProperty('--brand-ink-base', `color-mix(in srgb, ${s} 28%, #0b1220)`);
}

const BRAND_KEYS = [
  '--color-accent',
  '--color-accent-2',
  '--color-accent-2-100',
  '--color-accent-2-800',
  ...[100, 200, 300, 400, 500, 600, 700, 800, 900].map((n) => `--color-accent-${n}`),
  '--color-btn-primary',
  '--punch-1',
  '--punch-2',
  '--punch-3',
  '--color-sidebar-bg',
  '--color-sidebar-text',
  '--color-sidebar-text-muted',
  '--color-sidebar-active-text',
  '--color-sidebar-hover',
  '--color-sidebar-active-bg',
  '--color-sidebar-border',
  '--color-sidebar-active-icon',
  '--color-sidebar-rail',
  '--color-sidebar-rail-strong',
  '--color-sidebar-group',
  '--brand-ink-base',
];
