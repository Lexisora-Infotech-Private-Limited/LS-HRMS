import { describe, expect, it } from 'vitest';
import { DEFAULT_FONT_KEY, DEFAULT_LOGIN_BRANDING, FONT_PAIRS, LOGIN_PALETTES, fontPairOf, loginBrandingOf, loginBrandingSchema, publishBrandingSchema } from '@lexisora/shared';

describe('login page branding', () => {
  it('a workspace with no login design gets the default Lexisora login', () => {
    expect(loginBrandingOf(null)).toEqual(DEFAULT_LOGIN_BRANDING);
    expect(loginBrandingOf(undefined)).toEqual(DEFAULT_LOGIN_BRANDING);
  });

  it('a damaged stored design falls back to the default instead of breaking the login page', () => {
    expect(loginBrandingOf({ layout: 'sideways', panelHex: 'navy' })).toEqual(DEFAULT_LOGIN_BRANDING);
  });

  it('keeps a valid design and stores colours in lower case', () => {
    const l = loginBrandingSchema.parse({ ...DEFAULT_LOGIN_BRANDING, layout: 'spotlight', panelHex: '#ABCDEF', headline: 'Welcome to Acme' });
    expect(l.layout).toBe('spotlight');
    expect(l.panelHex).toBe('#abcdef');
    expect(loginBrandingOf(l)).toEqual(l);
  });

  it('rejects colours that are not #rrggbb and over-long panel text', () => {
    expect(loginBrandingSchema.safeParse({ ...DEFAULT_LOGIN_BRANDING, buttonHex: 'blue' }).success).toBe(false);
    expect(loginBrandingSchema.safeParse({ ...DEFAULT_LOGIN_BRANDING, headline: 'x'.repeat(91) }).success).toBe(false);
  });

  it('publish: login left out keeps the current design, null resets it to the default', () => {
    const base = { primaryHex: '#0047ab', secondaryHex: '#061533', domain: 'acme' };
    expect(publishBrandingSchema.parse(base).login).toBeUndefined();
    expect(publishBrandingSchema.parse({ ...base, login: null }).login).toBeNull();
    expect(publishBrandingSchema.parse({ ...base, login: DEFAULT_LOGIN_BRANDING }).login?.layout).toBe('split');
  });

  it('every ready-made login colour set is valid', () => {
    for (const p of LOGIN_PALETTES) {
      const r = loginBrandingSchema.safeParse({ ...DEFAULT_LOGIN_BRANDING, panelHex: p.panel, backgroundHex: p.background, accentHex: p.accent, accent2Hex: p.accent2, buttonHex: p.button });
      expect(r.success, p.id).toBe(true);
    }
  });
});

describe('font pairings', () => {
  it('keys are unique and the stored keys of earlier releases still resolve', () => {
    const keys = FONT_PAIRS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of ['classic', 'modern', 'clean', 'editorial', 'corporate', 'friendly', 'humanist', 'bookish']) expect(fontPairOf(k).key).toBe(k);
  });

  it('an unknown key falls back to the classic pair', () => {
    expect(fontPairOf('no-such-font').key).toBe(DEFAULT_FONT_KEY);
  });
});
