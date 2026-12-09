import { useEffect, useState, type CSSProperties } from 'react';
import { DEFAULT_LOGIN_BRANDING, DEFAULT_FONT_KEY, LOGIN_DEFAULT_TEXT, fontPairOf, sidebarForeground, type LoginBranding, type LoginBrandingPublic } from '@lexisora/shared';
import { get } from './api';
import { loadFontPair } from './fonts';

/**
 * Login page branding (Branding → Login page). The page is shown before anyone signs in, so the
 * workspace's look is fetched by its address (GET /auth/login-branding) and cached per workspace in
 * the browser, so a returning visitor sees their company's page at once instead of a flash of the
 * default Lexisora design.
 */
const CACHE_KEY = 'lx.loginBrand';

type Cache = Record<string, LoginBrandingPublic | null>;

const keyOf = (workspace: string) => workspace.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');

function readCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const c = raw ? (JSON.parse(raw) as unknown) : null;
    return c && typeof c === 'object' ? (c as Cache) : {};
  } catch {
    return {};
  }
}

function writeCache(workspace: string, v: LoginBrandingPublic | null) {
  try {
    const c = readCache();
    c[keyOf(workspace)] = v;
    // Keep the cache small: the last few workspaces are plenty on one browser.
    const keys = Object.keys(c);
    if (keys.length > 6) delete c[keys[0]!];
    localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {}
}

const isBrand = (v: unknown): v is LoginBrandingPublic => !!v && typeof v === 'object' && 'login' in v && 'productName' in v;

/** The workspace's login branding (null: default Lexisora look). Re-fetched as the workspace field changes. */
export function useLoginBranding(workspace: string): LoginBrandingPublic | null {
  const key = keyOf(workspace);
  const [brand, setBrand] = useState<LoginBrandingPublic | null>(() => readCache()[key] ?? null);
  useEffect(() => {
    if (!key) return;
    const cached = readCache()[key];
    if (cached !== undefined) setBrand(cached);
    let live = true;
    // Wait for typing to settle before asking the server.
    const t = setTimeout(() => {
      get<unknown>('/auth/login-branding', { workspace: key })
        .then((r) => {
          const v = isBrand(r) ? r : null;
          writeCache(key, v);
          if (live) setBrand(v);
        })
        .catch(() => undefined);
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]);
  useEffect(() => {
    if (brand && brand.fontKey !== DEFAULT_FONT_KEY) void loadFontPair(brand.fontKey);
  }, [brand]);
  return brand;
}

/** The workspace for the sign-in screens: a link's ?workspace=, else the last one typed on the login page. */
export function savedWorkspace(): string {
  // A link from an invite email (/login?workspace=ridex.hrms.app) wins over the last one used.
  const fromLink = new URLSearchParams(window.location.search).get('workspace')?.trim();
  if (fromLink) return fromLink;
  // No default: every customer signs in on this page, so prefilling Lexisora's workspace misleads them.
  try {
    return localStorage.getItem('lx.workspace') ?? '';
  } catch {
    return '';
  }
}

/** CSS variables for a login design (used by the real login page and the Branding preview). */
export function loginVars(l: Omit<LoginBranding, 'logoFileId'>, fontKey?: string | null): CSSProperties {
  const f = fontKey && fontKey !== DEFAULT_FONT_KEY ? fontPairOf(fontKey) : null;
  return {
    '--lg-panel': l.panelHex,
    '--lg-panel-fg': sidebarForeground(l.panelHex),
    '--lg-bg': l.backgroundHex,
    '--lg-teal': l.accentHex,
    '--lg-pink': l.accent2Hex,
    '--lg-btn': l.buttonHex,
    ...(f ? { '--font-heading': f.headingStack, '--font-body': f.bodyStack, fontFamily: f.bodyStack } : {}),
  } as CSSProperties;
}

/** Panel words: the workspace's own, else the defaults. */
export function loginText(l: Pick<LoginBranding, 'tagline' | 'headline' | 'lede'> | null) {
  return {
    tagline: l?.tagline || LOGIN_DEFAULT_TEXT.tagline,
    headline: l?.headline || LOGIN_DEFAULT_TEXT.headline,
    lede: l?.lede || LOGIN_DEFAULT_TEXT.lede,
  };
}

export { DEFAULT_LOGIN_BRANDING };
