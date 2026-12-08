/**
 * Installable app (PWA) helpers. The service worker only caches the app shell and built assets;
 * it never caches API answers, so nobody sees another session's data or stale payroll offline.
 */

/** True when running as the installed app (home-screen / standalone window), not in a browser tab. */
export function isInstalledApp(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true;
}

/** Register the service worker in production builds (dev keeps Vite's hot reload untouched). */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* Not fatal: the app works the same without it, just not offline or installable. */
    });
  });
}
