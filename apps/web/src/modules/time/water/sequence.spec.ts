import { describe, expect, it } from 'vitest';
import {
  beatAt,
  BUBBLE_FROM,
  BUBBLE_UNTIL,
  CYCLE_MS,
  ENTER_X,
  EXIT_X,
  MAX_WALK_MS,
  MIN_WALK_MS,
  planMs,
  planVisit,
  SEQUENCE,
  SEQUENCE_MS,
  stepped,
  stepPx,
  STOP_X,
  strideMs,
  walkFrameAtDistance,
  walkMs,
  xAt,
} from './sequence';

describe('water companion visit', () => {
  it('runs walk in → wave → drink → thumbs-up → walk out', () => {
    expect(SEQUENCE.map((s) => s.pose)).toEqual(['walking', 'waving', 'drinking', 'cheering', 'walking']);
    expect(SEQUENCE_MS).toBe(SEQUENCE.reduce((n, s) => n + s.ms, 0));
  });

  it('is over before it starts and after it ends', () => {
    expect(beatAt(-1)).toBeNull();
    expect(beatAt(SEQUENCE_MS)).toBeNull();
    expect(beatAt(Number.NaN)).toBeNull();
    expect(beatAt(0)).toMatchObject({ index: 0, pose: 'walking', progress: 0 });
    expect(beatAt(SEQUENCE_MS - 1)?.index).toBe(SEQUENCE.length - 1);
  });

  it('moves to each step exactly at its boundary', () => {
    let at = 0;
    SEQUENCE.forEach((step, i) => {
      expect(beatAt(at)).toMatchObject({ index: i, pose: step.pose, progress: 0 });
      at += step.ms;
    });
  });

  it('enters at the left edge, stops right of centre, and leaves past the right edge', () => {
    const last = SEQUENCE.length - 1;
    expect(xAt({ index: 0, pose: 'walking', progress: 0 })).toBe(ENTER_X);
    expect(xAt({ index: 0, pose: 'walking', progress: 1 })).toBeCloseTo(STOP_X);
    for (let i = 1; i < last; i++) expect(xAt({ index: i, pose: SEQUENCE[i].pose, progress: 0.5 })).toBe(STOP_X);
    expect(xAt({ index: last, pose: 'walking', progress: 0 })).toBe(STOP_X);
    expect(xAt({ index: last, pose: 'walking', progress: 1 })).toBeCloseTo(EXIT_X);
    expect(STOP_X).toBeGreaterThan(0.5);
  });

  it('walks steadily — never backwards — on the way in and out', () => {
    let prev = -Infinity;
    for (let e = 0; e < SEQUENCE_MS; e += 50) {
      const b = beatAt(e)!;
      const x = xAt(b);
      expect(x).toBeGreaterThanOrEqual(prev);
      prev = x;
    }
  });

  it('walks in steps: slow as each foot lands, quick mid-stride, never backwards, exact at both ends', () => {
    const n = 7;
    expect(stepped(0, n)).toBe(0);
    expect(stepped(1, n)).toBeCloseTo(1, 12);
    const speed = (p: number) => (stepped(p + 1e-6, n) - stepped(p, n)) / 1e-6;
    for (let k = 0; k < n; k++) {
      const plant = k / n;
      const mid = (k + 0.5) / n;
      expect(speed(plant)).toBeGreaterThan(0);
      expect(speed(mid)).toBeGreaterThan(speed(plant) * 1.2);
    }
  });

  it('splits each walk into whole strides, so the bob and the steps stay in time', () => {
    for (const step of SEQUENCE.filter((s) => s.pose === 'walking')) {
      const count = step.ms / strideMs(step);
      expect(count).toBeCloseTo(Math.round(count), 9);
      expect(strideMs(step)).toBeGreaterThan(400);
      expect(strideMs(step)).toBeLessThan(700);
    }
  });

  it('plays the walk frames in order as ground is covered, then loops', () => {
    const framePx = 25;
    const n = 8;
    expect(walkFrameAtDistance(0, n, framePx)).toBe(0);
    for (let i = 0; i < n; i++) expect(walkFrameAtDistance(i * framePx + 1, n, framePx)).toBe(i);
    expect(walkFrameAtDistance(n * framePx + 1, n, framePx)).toBe(0);
    expect(walkFrameAtDistance(-5, n, framePx)).toBe(0);
    expect(walkFrameAtDistance(999, 1, framePx)).toBe(0);
    expect(walkFrameAtDistance(999, n, 0)).toBe(0);
  });

  it('keeps a planted foot still: the frame depends only on distance, not on how fast it was covered', () => {
    // Same 120 px covered on a phone (slow) and on a wide monitor (fast) lands on the same frame.
    expect(walkFrameAtDistance(120, 8, 25)).toBe(walkFrameAtDistance(120.0001, 8, 25));
    expect(walkFrameAtDistance(120, 8, 25)).toBe(4);
  });

  it('strolls: one full walk cycle (two steps) takes about a second, at any screen width', () => {
    const step = 50; // px, for a figure ~150 px tall
    for (const distance of [300, 600, 900]) {
      const ms = walkMs(distance, step);
      const cycles = distance / (2 * step);
      expect(ms / cycles).toBeGreaterThanOrEqual(800);
      expect(ms / cycles).toBeLessThanOrEqual(1_200);
    }
    expect(CYCLE_MS).toBe(1_000);
    expect(stepPx(150)).toBeCloseTo(150 * 0.33);
  });

  it('keeps every walk between a few steps and ten seconds', () => {
    expect(walkMs(10, 50)).toBe(MIN_WALK_MS);
    expect(walkMs(50_000, 50)).toBe(MAX_WALK_MS);
    expect(walkMs(Number.NaN, 50)).toBe(MIN_WALK_MS);
    expect(walkMs(500, 0)).toBe(MIN_WALK_MS);
  });

  it('fits only the walks to the screen; the standing part and the poses stay the same', () => {
    const p = planVisit(9_000, 6_000);
    expect(p.map((s) => s.pose)).toEqual(SEQUENCE.map((s) => s.pose));
    expect(p[0].ms).toBe(9_000);
    expect(p[p.length - 1].ms).toBe(6_000);
    for (let i = 1; i < p.length - 1; i++) expect(p[i].ms).toBe(SEQUENCE[i].ms);
    expect(planMs(p)).toBe(SEQUENCE_MS - 3_800 - 3_800 + 15_000);
    // The timeline follows the plan it is given.
    expect(beatAt(8_999, p)).toMatchObject({ index: 0, pose: 'walking' });
    expect(beatAt(9_000, p)).toMatchObject({ index: 1, pose: 'waving', progress: 0 });
    expect(beatAt(planMs(p), p)).toBeNull();
    expect(xAt({ index: 0, pose: 'walking', progress: 1 }, p)).toBeCloseTo(STOP_X);
    expect(xAt({ index: p.length - 1, pose: 'walking', progress: 1 }, p)).toBeCloseTo(EXIT_X);
  });

  it('shows the speech bubble only while the character is standing still', () => {
    for (let i = 0; i < SEQUENCE.length; i++) {
      const standing = SEQUENCE[i].pose !== 'walking';
      expect(i >= BUBBLE_FROM && i < BUBBLE_UNTIL).toBe(standing);
    }
  });
});
