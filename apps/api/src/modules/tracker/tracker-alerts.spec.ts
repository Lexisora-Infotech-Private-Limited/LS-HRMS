import { describe, expect, it } from 'vitest';
import { breakOverSeconds, idleTooLong, offlineSince, shortMinutes } from './tracker.rules';

const at = (hms: string) => new Date(`2026-12-03T${hms}+05:30`);

describe('offlineSince (tracker silent while punched in)', () => {
  it('no alert before 15 minutes of silence', () => {
    expect(offlineSince({ sessionStart: at('09:00:00'), lastSeenAt: at('10:00:00'), now: at('10:14:00') })).toBeNull();
  });
  it('alerts from the last heartbeat once 15 minutes pass', () => {
    expect(offlineSince({ sessionStart: at('09:00:00'), lastSeenAt: at('10:00:00'), now: at('10:15:00') })).toEqual(at('10:00:00'));
  });
  it('a heartbeat from before the punch counts from the punch', () => {
    expect(offlineSince({ sessionStart: at('09:00:00'), lastSeenAt: at('08:00:00'), now: at('09:10:00') })).toBeNull();
    expect(offlineSince({ sessionStart: at('09:00:00'), lastSeenAt: null, now: at('09:20:00') })).toEqual(at('09:00:00'));
  });
});

describe('idleTooLong', () => {
  it('only an unresolved idle start of 30+ minutes', () => {
    expect(idleTooLong({ type: 'IDLE_START', at: at('10:00:00') }, at('10:29:00'))).toBe(false);
    expect(idleTooLong({ type: 'IDLE_START', at: at('10:00:00') }, at('10:30:00'))).toBe(true);
    expect(idleTooLong({ type: 'IDLE_RESOLVED', at: at('10:00:00') }, at('11:00:00'))).toBe(false);
    expect(idleTooLong(null, at('11:00:00'))).toBe(false);
  });
});

describe('breakOverSeconds', () => {
  it('synced break plus the running one, beyond the allowance', () => {
    expect(breakOverSeconds({ syncedBreakSec: 50 * 60, runningSince: null, now: at('12:00:00'), allowanceMin: 60 })).toBe(0);
    expect(breakOverSeconds({ syncedBreakSec: 50 * 60, runningSince: at('12:00:00'), now: at('12:25:00'), allowanceMin: 60 })).toBe(15 * 60);
  });
});

describe('shortMinutes', () => {
  it('formats minutes and hours', () => {
    expect(shortMinutes(45 * 60)).toBe('45m');
    expect(shortMinutes(75 * 60)).toBe('1h 15m');
  });
});
