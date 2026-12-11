import { describe, expect, it } from 'vitest';
import { BEAT_MS, createLeader, LOCK_KEY, STALE_MS } from './leader';
import { createSchedule } from './schedule';
import { memoryKeyStore } from './store';

function setup() {
  let t = 5_000_000;
  const store = memoryKeyStore();
  const now = () => t;
  const advance = (ms: number) => void (t += ms);
  return { store, now, advance };
}

describe('water reminder — one tab at a time', () => {
  it('lets the first tab take the lease and keeps a second tab out', () => {
    const { store, now } = setup();
    const a = createLeader(store, 'tab-a', now);
    const b = createLeader(store, 'tab-b', now);
    expect(a.claim()).toBe(true);
    expect(b.claim()).toBe(false);
  });

  it('keeps the lease while its tab re-stamps it', () => {
    const { store, now, advance } = setup();
    const a = createLeader(store, 'tab-a', now);
    const b = createLeader(store, 'tab-b', now);
    a.claim();
    for (let i = 0; i < 10; i++) {
      advance(BEAT_MS);
      expect(a.claim()).toBe(true);
      expect(b.claim()).toBe(false);
    }
  });

  it('hands over once the owner releases it', () => {
    const { store, now } = setup();
    const a = createLeader(store, 'tab-a', now);
    const b = createLeader(store, 'tab-b', now);
    a.claim();
    a.release();
    expect(b.claim()).toBe(true);
  });

  it('recovers from a crashed or closed tab: an un-stamped lease lapses', () => {
    const { store, now, advance } = setup();
    const crashed = createLeader(store, 'tab-a', now);
    const b = createLeader(store, 'tab-b', now);
    crashed.claim();
    advance(STALE_MS - 1);
    expect(b.claim()).toBe(false);
    advance(1);
    expect(b.claim()).toBe(true);
  });

  it('does not let a tab release a lease it does not hold', () => {
    const { store, now } = setup();
    const a = createLeader(store, 'tab-a', now);
    const b = createLeader(store, 'tab-b', now);
    a.claim();
    b.release();
    expect(store.get(LOCK_KEY)).toContain('tab-a');
    expect(b.claim()).toBe(false);
  });

  it('shows the reminder in only one of several open tabs', () => {
    const { store, now, advance } = setup();
    const user = 'u1';
    const every = 30 * 60_000;
    // Three tabs over one storage, each with its own schedule and leader, as in the browser.
    const tabs = ['a', 'b', 'c'].map((id) => ({ schedule: createSchedule(store, now), leader: createLeader(store, id, now) }));
    tabs.forEach((t) => t.schedule.ensure(user, every));
    advance(every);

    // Each tab runs the same check the component runs.
    const shown = tabs.filter((t) => {
      if (!t.schedule.isDue(user) || !t.leader.claim()) return false;
      t.schedule.push(user, every);
      return true;
    });
    expect(shown).toHaveLength(1);
  });

  it('ignores an unreadable lock', () => {
    const { store, now } = setup();
    store.set(LOCK_KEY, 'garbage');
    expect(createLeader(store, 'tab-a', now).claim()).toBe(true);
  });
});
