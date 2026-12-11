import { describe, expect, it } from 'vitest';
import { createSchedule, SCHEDULE_KEY } from './schedule';
import { memoryKeyStore } from './store';

const MIN = 60_000;
const EVERY = 30 * MIN;

function setup(start = 1_000_000) {
  let t = start;
  const store = memoryKeyStore();
  const clock = { now: () => t, advance: (ms: number) => void (t += ms) };
  return { store, clock, schedule: createSchedule(store, clock.now) };
}

describe('water schedule', () => {
  it('starts a full interval out when the person signs in', () => {
    const { schedule, clock } = setup();
    expect(schedule.ensure('u1', EVERY)).toBe(clock.now() + EVERY);
    expect(schedule.isDue('u1')).toBe(false);
  });

  it('is due once the interval has elapsed', () => {
    const { schedule, clock } = setup();
    schedule.ensure('u1', EVERY);
    clock.advance(EVERY - 1);
    expect(schedule.isDue('u1')).toBe(false);
    clock.advance(1);
    expect(schedule.isDue('u1')).toBe(true);
  });

  it('keeps the due time when navigating between modules (ensure is called again)', () => {
    const { schedule, clock } = setup();
    const first = schedule.ensure('u1', EVERY);
    clock.advance(12 * MIN);
    expect(schedule.ensure('u1', EVERY)).toBe(first);
  });

  it('keeps the due time across a browser refresh (a fresh instance over the same storage)', () => {
    const { store, schedule, clock } = setup();
    const first = schedule.ensure('u1', EVERY);
    clock.advance(20 * MIN);
    const afterReload = createSchedule(store, clock.now);
    expect(afterReload.ensure('u1', EVERY)).toBe(first);
    expect(afterReload.dueAt('u1')).toBe(first);
  });

  it('shows a reminder that fell due while the tab was hidden, when the tab is looked at again', () => {
    const { schedule, clock } = setup();
    const first = schedule.ensure('u1', EVERY);
    clock.advance(EVERY + 10 * MIN);
    expect(schedule.ensure('u1', EVERY)).toBe(first);
    expect(schedule.isDue('u1')).toBe(true);
  });

  it('restarts rather than firing at once after a long absence (over one interval overdue)', () => {
    const { schedule, clock } = setup();
    schedule.ensure('u1', EVERY);
    clock.advance(EVERY * 2 + 1);
    expect(schedule.ensure('u1', EVERY)).toBe(clock.now() + EVERY);
    expect(schedule.isDue('u1')).toBe(false);
  });

  it('pulls a far-off reminder in when the interval is shortened', () => {
    const { schedule, clock } = setup();
    schedule.ensure('u1', 90 * MIN);
    expect(schedule.ensure('u1', 15 * MIN)).toBe(clock.now() + 15 * MIN);
  });

  it('moves the next reminder a full interval on once one is shown', () => {
    const { schedule, clock } = setup();
    schedule.ensure('u1', EVERY);
    clock.advance(EVERY);
    expect(schedule.isDue('u1')).toBe(true);
    schedule.push('u1', EVERY);
    expect(schedule.isDue('u1')).toBe(false);
    expect(schedule.dueAt('u1')).toBe(clock.now() + EVERY);
  });

  it('"Remind me later" postpones by the snooze time', () => {
    const { schedule, clock } = setup();
    schedule.push('u1', 10 * MIN);
    clock.advance(10 * MIN - 1);
    expect(schedule.isDue('u1')).toBe(false);
    clock.advance(1);
    expect(schedule.isDue('u1')).toBe(true);
  });

  it('stops on clear — logging out, punching out, or turning the reminder off', () => {
    const { schedule, store, clock } = setup();
    schedule.ensure('u1', EVERY);
    schedule.clear();
    clock.advance(EVERY * 3);
    expect(schedule.isDue('u1')).toBe(false);
    expect(schedule.dueAt('u1')).toBeNull();
    expect(store.get(SCHEDULE_KEY)).toBeNull();
  });

  it('never hands one person\'s schedule to the next person who signs in on the same browser', () => {
    const { schedule, clock } = setup();
    schedule.ensure('u1', EVERY);
    clock.advance(EVERY);
    expect(schedule.isDue('u2')).toBe(false);
    expect(schedule.dueAt('u2')).toBeNull();
    expect(schedule.ensure('u2', EVERY)).toBe(clock.now() + EVERY);
  });

  it('treats unreadable stored data as no schedule', () => {
    const { schedule, store, clock } = setup();
    store.set(SCHEDULE_KEY, '{not json');
    expect(schedule.dueAt('u1')).toBeNull();
    expect(schedule.ensure('u1', EVERY)).toBe(clock.now() + EVERY);
  });
});
