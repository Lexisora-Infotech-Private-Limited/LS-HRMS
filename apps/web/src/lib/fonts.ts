import { DEFAULT_FONT_KEY, fontPairOf } from '@lexisora/shared';

/**
 * Tenant font pairing (Branding → Font). The classic pair (Cormorant Garamond + Lora) is bundled
 * in main.tsx; every other family is loaded on demand, so a workspace only downloads its own fonts.
 */
const LOADERS: Record<string, () => Promise<unknown>> = {
  'Cormorant Garamond': async () => undefined,
  Lora: async () => undefined,
  Inter: () => Promise.all([import('@fontsource/inter/400.css'), import('@fontsource/inter/600.css'), import('@fontsource/inter/700.css')]),
  Poppins: () => Promise.all([import('@fontsource/poppins/400.css'), import('@fontsource/poppins/600.css'), import('@fontsource/poppins/700.css')]),
  'Playfair Display': () => Promise.all([import('@fontsource/playfair-display/400.css'), import('@fontsource/playfair-display/600.css'), import('@fontsource/playfair-display/700.css')]),
  Lato: () => Promise.all([import('@fontsource/lato/400.css'), import('@fontsource/lato/700.css')]),
  Montserrat: () => Promise.all([import('@fontsource/montserrat/400.css'), import('@fontsource/montserrat/600.css'), import('@fontsource/montserrat/700.css')]),
  'Open Sans': () => Promise.all([import('@fontsource/open-sans/400.css'), import('@fontsource/open-sans/600.css'), import('@fontsource/open-sans/700.css')]),
  Nunito: () => Promise.all([import('@fontsource/nunito/400.css'), import('@fontsource/nunito/600.css'), import('@fontsource/nunito/700.css')]),
  Raleway: () => Promise.all([import('@fontsource/raleway/400.css'), import('@fontsource/raleway/600.css'), import('@fontsource/raleway/700.css')]),
  Roboto: () => Promise.all([import('@fontsource/roboto/400.css'), import('@fontsource/roboto/600.css'), import('@fontsource/roboto/700.css')]),
  Merriweather: () => Promise.all([import('@fontsource/merriweather/400.css'), import('@fontsource/merriweather/600.css'), import('@fontsource/merriweather/700.css')]),
};

const loaded = new Map<string, Promise<unknown>>();

/** Load both families of a pairing (once each). */
export function loadFontPair(key: string | null | undefined): Promise<unknown> {
  const f = fontPairOf(key);
  return Promise.all(
    [f.heading, f.body].map((family) => {
      if (!loaded.has(family)) loaded.set(family, (LOADERS[family] ?? (async () => undefined))().catch(() => undefined));
      return loaded.get(family)!;
    }),
  );
}

/** Apply a tenant's font pairing app-wide; the classic pair (or none) clears the override. */
export function applyFont(key: string | null | undefined) {
  const root = document.documentElement.style;
  const f = fontPairOf(key);
  if (!key || f.key === DEFAULT_FONT_KEY) {
    root.removeProperty('--font-heading');
    root.removeProperty('--font-body');
    return;
  }
  void loadFontPair(f.key);
  root.setProperty('--font-heading', f.headingStack);
  root.setProperty('--font-body', f.bodyStack);
}
