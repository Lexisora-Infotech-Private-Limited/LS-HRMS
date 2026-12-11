import type { KeyStore } from './store';

export const SCHEDULE_KEY = 'lx.water.schedule';

/**
 * When the next reminder is due, as a wall-clock time — never a countdown held by a timer.
 *
 * A `setInterval` restarts with every page load and drifts while the tab is throttled in the
 * background. A stored due time does neither: a refresh, a route change or a second tab all read the
 * same moment, and checking it is a single comparison with `Date.now()`, so it stays right after the
 * laptop sleeps or the tab is hidden for an hour.
 *
 * The due time is stored with the signed-in user's id, so it is session state: a different person
 * signing in on the same browser never inherits the last person's half-elapsed reminder.
 */
type Stored = { user: string; at: number };

export type Schedule = {
  /**
   * Start the clock for `user`, or leave a running one alone. Called on every mount, so it must keep
   * a due time that is already set — that is what stops navigation and reloads resetting it. It does
   * restart when the stored time belongs to someone else, is further away than one interval (the
   * interval was shortened) or is over one interval overdue (the tab was closed overnight, and firing
   * the instant they come back would be a jump-scare).
   */
  ensure(user: string, intervalMs: number): number;
  /** The reminder was shown, or snoozed: the next one is `ms` from now. */
  push(user: string, ms: number): number;
  /** Stop — punched out, on a break, or the setting was turned off. */
  clear(): void;
  /** The due time if `user` has a running schedule, otherwise null. */
  dueAt(user: string): number | null;
  isDue(user: string): boolean;
};

export function createSchedule(store: KeyStore, now: () => number = Date.now): Schedule {
  const read = (): Stored | null => {
    const raw = store.get(SCHEDULE_KEY);
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as Partial<Stored>;
      return typeof v.user === 'string' && typeof v.at === 'number' && Number.isFinite(v.at) ? { user: v.user, at: v.at } : null;
    } catch {
      return null;
    }
  };
  const write = (user: string, at: number): number => {
    store.set(SCHEDULE_KEY, JSON.stringify({ user, at } satisfies Stored));
    return at;
  };
  const dueAt = (user: string): number | null => {
    const s = read();
    return s && s.user === user ? s.at : null;
  };

  return {
    ensure(user, intervalMs) {
      const at = dueAt(user);
      const t = now();
      if (at !== null && at > t - intervalMs && at <= t + intervalMs) return at;
      return write(user, t + intervalMs);
    },
    push: (user, ms) => write(user, now() + ms),
    clear: () => store.remove(SCHEDULE_KEY),
    dueAt,
    isDue(user) {
      const at = dueAt(user);
      return at !== null && at <= now();
    },
  };
}
