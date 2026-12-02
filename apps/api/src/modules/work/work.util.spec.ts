import { afterEach, describe, expect, it } from 'vitest';
import { setRegionResolver } from '@lexisora/shared';
import { minuteOfDay } from './work.util';

const CUTOFF = 18 * 60 + 30;

describe('minuteOfDay (intern 18:30 "Not done" cutoff)', () => {
  afterEach(() => setRegionResolver(() => 'IN'));

  it('India tenants keep the IST clock (unchanged)', () => {
    // 13:00 UTC = 18:30 IST
    expect(minuteOfDay(new Date('2026-12-01T13:00:00Z'))).toBe(CUTOFF);
    expect(minuteOfDay(new Date('2026-12-01T12:59:00Z'))).toBe(CUTOFF - 1);
  });

  it('UK tenants use London time (GMT in winter, BST in summer)', () => {
    setRegionResolver(() => 'GB');
    // Same instant as 18:30 IST is only 13:00 in London — not past the cutoff yet.
    expect(minuteOfDay(new Date('2026-12-01T13:00:00Z'))).toBe(13 * 60);
    expect(minuteOfDay(new Date('2026-12-01T18:30:00Z'))).toBe(CUTOFF);
    expect(minuteOfDay(new Date('2026-07-01T17:30:00Z'))).toBe(CUTOFF);
  });

  it('midnight is minute 0, not 24:00', () => {
    expect(minuteOfDay(new Date('2026-12-01T00:00:00Z'), 'Europe/London')).toBe(0);
    expect(minuteOfDay(new Date('2026-12-01T18:30:00Z'), 'Asia/Kolkata')).toBe(0);
  });
});
