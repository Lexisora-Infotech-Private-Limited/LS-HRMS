import { describe, expect, it } from 'vitest';
import { assignmentLabel, bucketCount, courseProgressPct, courseTile, creditBuckets, dueAtFor, dueInfo, isVideoComplete, lessonFraction, wallAllowance, type TileInput } from './lms.rules';

const base: TileInput = {
  courseId: 'c1',
  title: 'Secure coding guidelines',
  description: null,
  category: 'REQUIRED',
  totalDurationSec: 40 * 60,
  certificateOnCompletion: true,
  firstLessonType: 'VIDEO',
  lessonsTotal: 5,
  enrollment: null,
};
const enr = (p: Partial<NonNullable<TileInput['enrollment']>>): NonNullable<TileInput['enrollment']> => ({ id: 'e1', status: 'NOT_STARTED', lessonsDone: 0, progressPct: 0, dueAt: null, required: true, certificateId: null, certificateDownloadedAt: null, ...p });
const NOW = new Date('2026-09-29T04:10:00Z');

describe('video progress', () => {
  it('credits buckets only for real playback', () => {
    expect(bucketCount(95)).toBe(10);
    expect(creditBuckets([], 0, 15, 1, 100)).toEqual({ buckets: [0, 1], credited: true, position: 15 });
    expect(creditBuckets([0, 1], 15, 300, 1, 600).credited).toBe(false); // a seek
    expect(creditBuckets([], 0, 30, 1.5, 600).credited).toBe(true); // 1.5× playback
    expect(creditBuckets([], 0, 40, 1, 600).credited).toBe(false);
  });
  it('merges parallel tabs as a set union', () => {
    expect(creditBuckets([0, 1, 5], 20, 30, 1, 100).buckets).toEqual([0, 1, 2, 5]);
  });
  it('completes a video at 90 % of its buckets', () => {
    expect(isVideoComplete([0, 1, 2, 3, 4, 5, 6, 7, 8], 100)).toBe(true);
    expect(isVideoComplete([0, 1, 2, 3, 4, 5, 6, 7], 100)).toBe(false);
  });
  it('counts completed lessons as 1 and partial videos by share (max 0.9)', () => {
    expect(lessonFraction({ type: 'VIDEO', durationSec: 100 }, { completedAt: new Date(), watchedBuckets: [] })).toBe(1);
    expect(lessonFraction({ type: 'VIDEO', durationSec: 100 }, { completedAt: null, watchedBuckets: [0, 1, 2, 3, 4] })).toBe(0.5);
    expect(lessonFraction({ type: 'DOCUMENT', durationSec: 0 }, { completedAt: null, watchedBuckets: [] })).toBe(0);
    expect(courseProgressPct([1, 1, 1, 0.5, 0])).toBe(70);
    expect(courseProgressPct([])).toBe(0);
  });
});

describe('due dates', () => {
  it('ends at 23:59:59 IST, N days later', () => {
    expect(dueAtFor(new Date('2026-09-28T04:30:00Z'), 14).toISOString()).toBe('2026-10-12T18:29:59.000Z');
  });
  it('labels and flags overdue', () => {
    const due = new Date('2026-10-12T18:29:59Z');
    expect(dueInfo(due, false, NOW)).toEqual({ label: 'Due 12 Oct', overdue: false });
    expect(dueInfo(new Date('2026-09-28T18:29:59Z'), false, NOW).overdue).toBe(true);
    expect(dueInfo(new Date('2026-09-28T18:29:59Z'), true, NOW).overdue).toBe(false);
  });
});

describe('course tiles (wireframe states)', () => {
  it('in progress: "3 of 5 lessons done" → Continue', () => {
    const t = courseTile({ ...base, enrollment: enr({ status: 'IN_PROGRESS', lessonsDone: 3, progressPct: 60, dueAt: new Date('2026-10-12T18:29:59Z') }) }, NOW);
    expect(t.kicker).toBe('Required · 40 min');
    expect(t.statusLine).toBe('3 of 5 lessons done');
    expect(t.cta).toBe('Continue');
    expect(t.dueLabel).toBe('Due 12 Oct');
  });
  it('completed with an undownloaded certificate → "Completed · certificate ready"', () => {
    const t = courseTile({ ...base, title: 'Git workflow at Lexisora', category: 'ONBOARDING', totalDurationSec: 25 * 60, enrollment: enr({ status: 'COMPLETED', lessonsDone: 3, progressPct: 100, certificateId: 'cert' }) }, NOW);
    expect(t.kicker).toBe('Onboarding · 25 min');
    expect(t.statusLine).toBe('Completed · certificate ready');
    expect(t.cta).toBe('Download certificate');
  });
  it('completed and downloaded → "Completed" with Download certificate', () => {
    const t = courseTile({ ...base, enrollment: enr({ status: 'COMPLETED', certificateId: 'cert', certificateDownloadedAt: new Date() }) }, NOW);
    expect(t.statusLine).toBe('Completed');
    expect(t.cta).toBe('Download certificate');
  });
  it('not started → Start; optional 70 min → "Optional · 1h 10m"', () => {
    const t = courseTile({ ...base, category: 'OPTIONAL', totalDurationSec: 70 * 60, enrollment: enr({}) }, NOW);
    expect(t.kicker).toBe('Optional · 1h 10m');
    expect(t.statusLine).toBe('Not started');
    expect(t.cta).toBe('Start');
  });
  it('catalogue course without enrollment → Enroll; overdue enrollment flagged', () => {
    expect(courseTile(base, NOW).cta).toBe('Enroll');
    const t = courseTile({ ...base, enrollment: enr({ status: 'IN_PROGRESS', lessonsDone: 1, dueAt: new Date('2026-09-20T18:29:59Z') }) }, NOW);
    expect(t.status).toBe('OVERDUE');
    expect(t.overdue).toBe(true);
  });
  it('assignment labels', () => {
    expect(assignmentLabel({ audienceType: 'ALL', label: null })).toBe('All employees');
    expect(assignmentLabel({ audienceType: 'NEW_JOINERS', label: null })).toBe('New joiners');
    expect(assignmentLabel({ audienceType: 'DEPARTMENT', label: 'All developers' })).toBe('All developers');
  });
});

describe('video progress against the wall clock', () => {
  it('allows ~1.25× (up to the reported rate, max 2×) of the elapsed time plus a little grace', () => {
    expect(wallAllowance(0, 1)).toBe(0);
    expect(wallAllowance(15, 1)).toBeCloseTo(15 * 1.25 + 3);
    expect(wallAllowance(1, 1)).toBeCloseTo(1.25 + 1); // grace never exceeds the elapsed time
    expect(wallAllowance(15, 1.5)).toBeCloseTo(15 * 1.5 + 3);
    expect(wallAllowance(15, 16)).toBeCloseTo(15 * 2 + 3);
  });
  it('credits normal 15 s heartbeats in full', () => {
    expect(creditBuckets([], 0, 15, 1, 100, 15)).toMatchObject({ buckets: [0, 1], credited: true, position: 15 });
    expect(creditBuckets([], 0, 30, 2, 600, 15)).toMatchObject({ credited: true, position: 30 });
  });
  it('back-to-back calls cannot complete a 60 s video', () => {
    let buckets: number[] = [];
    let pos = 0;
    for (let i = 1; i <= 30; i++) {
      const r = creditBuckets(buckets, pos, pos + 15, 1, 60, 0.05); // 50 ms apart
      buckets = r.buckets;
      pos = r.position;
    }
    expect(isVideoComplete(buckets, 60)).toBe(false);
    expect(pos).toBeLessThan(10);
  });
  it('the first call (no previous time) earns nothing and the credit stops where the clock allows', () => {
    expect(creditBuckets([], 0, 15, 1, 100, 0)).toMatchObject({ buckets: [], credited: false, position: 0 });
    const r = creditBuckets([], 0, 15, 1, 100, 4);
    expect(r.position).toBeCloseTo(4 * 1.25 + 3);
    expect(r.buckets).toEqual([0]);
  });
  it('a real 60 s watch with 15 s beats completes', () => {
    let buckets: number[] = [];
    let pos = 0;
    for (const t of [15, 30, 45, 60]) {
      const r = creditBuckets(buckets, pos, t, 1, 60, 15);
      buckets = r.buckets;
      pos = r.position;
    }
    expect(isVideoComplete(buckets, 60)).toBe(true);
  });
});
