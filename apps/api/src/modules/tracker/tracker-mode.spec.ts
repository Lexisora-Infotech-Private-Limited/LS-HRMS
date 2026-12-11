import { describe, expect, it } from 'vitest';
import type { LocationRules, PolicyRules } from '../time/lib/policy';
import { policyVersion, trackerPunchMode, untrackedSessionSeconds } from './tracker.rules';

const at = (hms: string) => new Date(`2026-12-03T${hms}+05:30`);

describe('untrackedSessionSeconds (web punches the tracker never saw)', () => {
  it('a web session with no tracker segments counts in full', () => {
    expect(untrackedSessionSeconds([{ startedAt: at('17:20:34'), endedAt: at('17:21:36'), source: 'WEB' }], [])).toBe(62);
  });

  it('only the part no segment covers, overlapping segments counted once', () => {
    const sessions = [{ startedAt: at('10:00:00'), endedAt: at('11:00:00'), source: 'WEB' }];
    const segments = [
      { startAt: at('10:10:00'), endAt: at('10:40:00') },
      { startAt: at('10:30:00'), endAt: at('10:50:00') },
      { startAt: at('11:30:00'), endAt: at('12:00:00') },
    ];
    expect(untrackedSessionSeconds(sessions, segments)).toBe(20 * 60);
  });

  it('skips open and auto-closed web sessions, as attendance does', () => {
    expect(
      untrackedSessionSeconds(
        [
          { startedAt: at('09:00:00'), endedAt: null, source: 'WEB' },
          { startedAt: at('08:00:00'), endedAt: at('08:30:00'), source: 'WEB', autoClosed: true },
        ],
        [],
      ),
    ).toBe(0);
  });
});

const policy = (p: Partial<PolicyRules> = {}): PolicyRules => ({
  biometricMandatory: false,
  allowWebPunch: true,
  allowDesktopPunch: true,
  autoIdleEnabled: true,
  screenshotsEnabled: true,
  blurScreenshots: false,
  deductIdleFromPayroll: true,
  ...p,
});
const loc = (punchMode: string, isRemote: boolean): LocationRules => ({ name: isRemote ? 'Remote' : 'HQ', punchMode, isRemote, lat: null, lng: null, geoRadiusM: null, geoFenceWebPunch: false });
const REMOTE = loc('WEB_DESKTOP_ALLOWED', true);
const HQ = loc('BIOMETRIC_ONLY', false);
const OFFICE_MSG = 'office';

describe('trackerPunchMode (same rule as the web / desktop punch)', () => {
  it('remote staff with desktop punch allowed get the Punch-in button', () => {
    expect(trackerPunchMode({ audience: 'REMOTE', policy: policy(), location: REMOTE, biometricToday: false, officeMessage: OFFICE_MSG })).toEqual({ mode: 'PUNCH', message: null });
  });

  it('remote policy with desktop punch off: monitor only, pointing to the web punch', () => {
    const r = trackerPunchMode({ audience: 'REMOTE', policy: policy({ allowDesktopPunch: false }), location: REMOTE, biometricToday: false, officeMessage: OFFICE_MSG });
    expect(r.mode).toBe('MONITOR_ONLY');
    expect(r.message).toMatch(/web portal/);
  });

  it('office staff at a biometric-only location are monitor only with the office copy', () => {
    expect(trackerPunchMode({ audience: 'OFFICE', policy: policy({ biometricMandatory: true, allowWebPunch: false, allowDesktopPunch: false }), location: HQ, biometricToday: false, officeMessage: OFFICE_MSG })).toEqual({
      mode: 'MONITOR_ONLY',
      message: OFFICE_MSG,
    });
  });

  it('a biometric IN today keeps the tracker in monitor only', () => {
    expect(trackerPunchMode({ audience: 'OFFICE', policy: policy(), location: loc('WEB_DESKTOP_ALLOWED', false), biometricToday: true, officeMessage: OFFICE_MSG }).mode).toBe('MONITOR_ONLY');
  });
});

describe('policyVersion (trackers refetch when anything they show changes)', () => {
  const edited = [new Date('2026-12-01T10:00:00Z'), new Date('2026-12-07T05:52:11Z')];
  const base = { shiftStart: '17:00', shiftEnd: '12:00', breakAllowanceMin: 60, mode: 'PUNCH', serverTime: '2026-12-08T10:00:00Z', updatedAt: 'x' };

  it('changes when the shift timing changes, even with the same edit times', () => {
    expect(policyVersion(base, edited)).not.toBe(policyVersion({ ...base, shiftStart: '11:00', shiftEnd: '20:00' }, edited));
  });
  it('ignores serverTime / updatedAt and key order, so it is stable between heartbeats', () => {
    const v = policyVersion(base, edited);
    expect(policyVersion({ ...base, serverTime: '2026-12-08T10:01:00Z', updatedAt: 'y' }, edited)).toBe(v);
    expect(policyVersion({ mode: 'PUNCH', breakAllowanceMin: 60, shiftEnd: '12:00', shiftStart: '17:00' }, edited)).toBe(v);
    expect(v.startsWith('2026-12-07T05:52:11.000Z#')).toBe(true);
  });
});
