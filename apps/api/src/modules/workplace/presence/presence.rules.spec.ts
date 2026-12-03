import { describe, expect, it } from 'vitest';
import { presenceSetSchema } from '@lexisora/shared';
import { liveManual, pickBusy, resolvePresence, type PresenceInputs } from './presence.rules';

const now = new Date('2026-12-03T10:00:00Z');
const base: PresenceInputs = { web: [], tracker: null, busy: null, manual: null, manualUntil: null, now };
const meetingEnd = new Date(now.getTime() + 30 * 60_000);
const meeting = { activity: 'IN_A_MEETING' as const, until: meetingEnd };
const call = { activity: 'IN_A_CALL' as const, until: null };

describe('resolvePresence', () => {
  it('is Offline with no session, even with a chosen status', () => {
    expect(resolvePresence(base).status).toBe('OFFLINE');
    expect(resolvePresence({ ...base, manual: 'BUSY' }).status).toBe('OFFLINE');
  });

  it('is Available while any tab is active, Away when every tab is idle', () => {
    expect(resolvePresence({ ...base, web: [{ idle: true }, { idle: false }] }).status).toBe('AVAILABLE');
    expect(resolvePresence({ ...base, web: [{ idle: true }, { idle: true }] }).status).toBe('AWAY');
  });

  it('counts a working tracker as active and an idle / break tracker as idle', () => {
    expect(resolvePresence({ ...base, tracker: 'WORKING' }).status).toBe('AVAILABLE');
    expect(resolvePresence({ ...base, web: [{ idle: true }], tracker: 'WORKING' }).status).toBe('AVAILABLE');
    expect(resolvePresence({ ...base, tracker: 'IDLE' }).status).toBe('AWAY');
    expect(resolvePresence({ ...base, tracker: 'BREAK' }).status).toBe('AWAY');
    expect(resolvePresence({ ...base, tracker: 'OUT' }).status).toBe('OFFLINE');
  });

  it('shows a chosen status while connected, whatever the activity', () => {
    expect(resolvePresence({ ...base, web: [{ idle: false }], manual: 'DO_NOT_DISTURB' }).status).toBe('DO_NOT_DISTURB');
    expect(resolvePresence({ ...base, web: [{ idle: true }], manual: 'AVAILABLE' }).status).toBe('AVAILABLE');
  });

  it('shows Appear offline as Offline to others but keeps the choice for me', () => {
    const r = resolvePresence({ ...base, web: [{ idle: false }], manual: 'OFFLINE' });
    expect(r.status).toBe('OFFLINE');
    expect(r.self).toMatchObject({ manual: 'OFFLINE', auto: 'AVAILABLE' });
  });

  it('drops a chosen status once its end time has passed', () => {
    const past = new Date(now.getTime() - 1000);
    const future = new Date(now.getTime() + 60_000);
    expect(liveManual('BUSY', past, now)).toBeNull();
    expect(liveManual('BUSY', future, now)).toBe('BUSY');
    const r = resolvePresence({ ...base, web: [{ idle: false }], manual: 'BUSY', manualUntil: past });
    expect(r.status).toBe('AVAILABLE');
    expect(r.self.manual).toBeNull();
    expect(resolvePresence({ ...base, web: [{ idle: false }], manual: 'BUSY', manualUntil: future }).self.until).toBe(future.toISOString());
  });
});

describe('automatic Busy (calls and meetings, as in Teams)', () => {
  it('shows In a call while in a comms-hub call, even when idle', () => {
    const r = resolvePresence({ ...base, web: [{ idle: true }], busy: call });
    expect(r).toMatchObject({ status: 'BUSY', activity: 'IN_A_CALL', activityUntil: null });
    expect(r.self.auto).toBe('BUSY');
  });

  it('shows In a meeting until the meeting ends, even when not signed in', () => {
    expect(resolvePresence({ ...base, web: [{ idle: false }], busy: meeting })).toMatchObject({ status: 'BUSY', activity: 'IN_A_MEETING', activityUntil: meetingEnd.toISOString() });
    expect(resolvePresence({ ...base, busy: meeting })).toMatchObject({ status: 'BUSY', activity: 'IN_A_MEETING' });
  });

  it('lets a chosen status win while signed in, and Appear offline always', () => {
    expect(resolvePresence({ ...base, web: [{ idle: false }], busy: meeting, manual: 'DO_NOT_DISTURB' })).toMatchObject({ status: 'DO_NOT_DISTURB', activity: null });
    expect(resolvePresence({ ...base, web: [{ idle: false }], busy: call, manual: 'OFFLINE' })).toMatchObject({ status: 'OFFLINE', activity: null });
    expect(resolvePresence({ ...base, busy: meeting, manual: 'OFFLINE' }).status).toBe('OFFLINE');
    // Not signed in: a chosen Busy waits, the meeting still shows.
    expect(resolvePresence({ ...base, busy: meeting, manual: 'BE_RIGHT_BACK' })).toMatchObject({ status: 'BUSY', activity: 'IN_A_MEETING' });
  });

  it('goes back to Available / Away once the call or meeting is over', () => {
    expect(resolvePresence({ ...base, web: [{ idle: false }] }).status).toBe('AVAILABLE');
    expect(resolvePresence({ ...base, web: [{ idle: true }] }).status).toBe('AWAY');
  });

  it('prefers a call to a meeting, and the later-ending meeting', () => {
    expect(pickBusy(meeting, call)).toBe(call);
    const longer = { activity: 'IN_A_MEETING' as const, until: new Date(meetingEnd.getTime() + 60_000) };
    expect(pickBusy(meeting, longer)).toBe(longer);
    expect(pickBusy(null, meeting)).toBe(meeting);
  });
});

describe('attendance (punch in / out)', () => {
  it('is Available once punched in and active', () => {
    expect(resolvePresence({ ...base, web: [{ idle: false }], punchedIn: true })).toMatchObject({ status: 'AVAILABLE', self: { punchedOut: false } });
  });

  it('shows Offline while punched out, even when signed in, in a meeting or with a chosen status', () => {
    const r = resolvePresence({ ...base, web: [{ idle: false }], busy: meeting, manual: 'DO_NOT_DISTURB', punchedIn: false });
    expect(r).toMatchObject({ status: 'OFFLINE', activity: null, connected: true, self: { status: 'OFFLINE', auto: 'OFFLINE', punchedOut: true, manual: 'DO_NOT_DISTURB' } });
  });

  it('ignores attendance for someone who does not punch', () => {
    expect(resolvePresence({ ...base, web: [{ idle: false }], punchedIn: null }).status).toBe('AVAILABLE');
  });
});

describe('presenceSetSchema', () => {
  it('takes a status with or without an end time, and null to reset', () => {
    expect(presenceSetSchema.safeParse({ status: 'BUSY' }).success).toBe(true);
    expect(presenceSetSchema.safeParse({ status: 'BUSY', until: new Date(Date.now() + 3_600_000).toISOString() }).success).toBe(true);
    expect(presenceSetSchema.safeParse({ status: null }).success).toBe(true);
  });

  it('rejects past, too-far or unreadable end times and unknown statuses', () => {
    expect(presenceSetSchema.safeParse({ status: 'BUSY', until: new Date(Date.now() - 1000).toISOString() }).success).toBe(false);
    expect(presenceSetSchema.safeParse({ status: 'BUSY', until: new Date(Date.now() + 40 * 86_400_000).toISOString() }).success).toBe(false);
    expect(presenceSetSchema.safeParse({ status: 'BUSY', until: 'tomorrow' }).success).toBe(false);
    expect(presenceSetSchema.safeParse({ status: 'IN_A_MEETING' }).success).toBe(false);
    expect(presenceSetSchema.safeParse({ status: null, until: new Date(Date.now() + 60_000).toISOString() }).success).toBe(false);
  });
});
