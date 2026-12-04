// After a redeploy an open tab still references the previous build's hashed chunks (now 404).
// Reload once to pick up the new build instead of showing the router error screen.
const KEY = 'lx.chunkReload';

export const isChunkLoadError = (err: unknown): boolean =>
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    String((err as { message?: string })?.message ?? err),
  );

export function reloadForNewBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < 10000) return false; // avoid reload loops
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* storage blocked: still reload */
  }
  window.location.reload();
  return true;
}
