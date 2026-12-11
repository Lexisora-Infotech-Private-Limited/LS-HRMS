import type { KeyStore } from './store';

export const LOCK_KEY = 'lx.water.owner';
/** How often the tab showing the reminder re-stamps its lock. */
export const BEAT_MS = 2_000;
/** A lock not re-stamped for this long is abandoned: its tab was closed, crashed or frozen. */
export const STALE_MS = 7_000;

/**
 * Which tab shows the reminder, when several are open. Only one may: two characters walking across
 * two tabs of the same app is a bug, not a feature.
 *
 * It is a lease in localStorage — owner id plus a timestamp the owner re-stamps every `BEAT_MS`.
 * A tab may take it when it is free, already its own, or stale. Staleness is what makes it safe
 * against the failure a message channel cannot see: a tab that crashes or is killed never says
 * goodbye, so a lock that waits for a release would be held forever. This one lapses on its own.
 *
 * The scheduler does most of the duplicate prevention by itself — the owner pushes the due time
 * forward the moment it starts, so every other tab sees "not due" on its next check. The lease
 * covers the narrow race where two tabs check in the same instant, and keeps a preview in one tab
 * from being joined by a due reminder in another.
 */
type Lock = { id: string; ts: number };

export type Leader = {
  /** Take or keep the lease. False means another live tab holds it. */
  claim(): boolean;
  /** Give the lease up, if it is ours. Safe to call when it is not. */
  release(): void;
};

export function createLeader(store: KeyStore, id: string, now: () => number = Date.now): Leader {
  const read = (): Lock | null => {
    const raw = store.get(LOCK_KEY);
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as Partial<Lock>;
      return typeof v.id === 'string' && typeof v.ts === 'number' ? { id: v.id, ts: v.ts } : null;
    } catch {
      return null;
    }
  };
  return {
    claim() {
      const lock = read();
      const free = lock === null || lock.id === id || lock.ts <= now() - STALE_MS;
      if (free) store.set(LOCK_KEY, JSON.stringify({ id, ts: now() } satisfies Lock));
      return free;
    },
    release() {
      if (read()?.id === id) store.remove(LOCK_KEY);
    },
  };
}

/** A per-tab id: unique enough to tell open tabs apart, and never stored past the tab's life. */
export function newTabId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
