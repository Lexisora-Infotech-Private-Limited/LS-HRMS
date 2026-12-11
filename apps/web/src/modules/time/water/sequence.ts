/**
 * The companion's visit, as a timeline: walk in from the left, stop, turn and wave with the bottle
 * raised, drink, thumbs-up, walk out to the right.
 *
 * Both characters play this same timeline. The drawn one maps each pose to a CSS pose class; a 3D
 * model maps each pose to an animation clip and cross-fades between them. Keeping the timeline here,
 * pure, is what lets both stay in step and lets it be tested without a browser.
 */
export type Pose = 'walking' | 'waving' | 'drinking' | 'cheering';

export type Step = { pose: Pose; ms: number };
/** One visit's timeline. The walks' lengths depend on the screen (see planVisit); the rest is fixed. */
export type Plan = readonly Step[];

/** The visit with default walk lengths — used until the screen has been measured, and in tests. */
export const SEQUENCE: Plan = [
  { pose: 'walking', ms: 3_800 }, // in from the left edge
  { pose: 'waving', ms: 2_800 }, // stops, faces you, waves with the bottle up
  { pose: 'drinking', ms: 3_000 }, // bottle to mouth
  { pose: 'cheering', ms: 2_000 }, // smile, thumbs-up
  { pose: 'walking', ms: 3_800 }, // out past the right edge
];

export const planMs = (plan: Plan): number => plan.reduce((n, s) => n + s.ms, 0);
export const SEQUENCE_MS = planMs(SEQUENCE);

/**
 * Pace of the walk: one full cycle (left step + right step) takes about a second — an unhurried,
 * confident stroll. A step is about a third of the figure's height, so the ground covered per second
 * scales with how big he is drawn, and the walk takes longer on a wide screen instead of hurrying.
 */
export const CYCLE_MS = 1_000;
export const STEP_PER_HEIGHT = 0.33;
/** Walks are kept between these, so a phone still gets a few steps and a very wide screen is not a trek. */
export const MIN_WALK_MS = 2_000;
export const MAX_WALK_MS = 10_000;

/** Length of one step for a figure `figurePx` tall. */
export function stepPx(figurePx: number): number {
  return figurePx * STEP_PER_HEIGHT;
}

/** How long walking `distancePx` takes at the strolling pace, for steps `stepLengthPx` long. */
export function walkMs(distancePx: number, stepLengthPx: number): number {
  if (!(distancePx > 0) || !(stepLengthPx > 0)) return MIN_WALK_MS;
  const ms = (distancePx / (2 * stepLengthPx)) * CYCLE_MS;
  return Math.min(MAX_WALK_MS, Math.max(MIN_WALK_MS, ms));
}

/** The visit with walks of the given lengths; the standing part is unchanged. */
export function planVisit(walkInMs: number, walkOutMs: number): Plan {
  const last = SEQUENCE.length - 1;
  return SEQUENCE.map((s, i) => (i === 0 ? { ...s, ms: walkInMs } : i === last ? { ...s, ms: walkOutMs } : s));
}

/** The step the speech bubble appears on, and the one it leaves before. */
export const BUBBLE_FROM = 1;
export const BUBBLE_UNTIL = SEQUENCE.length - 1;

export type Beat = {
  index: number;
  pose: Pose;
  /** 0 → 1 through the current step. */
  progress: number;
};

/** Where the visit is after `elapsed` ms; null before it starts and once it has finished. */
export function beatAt(elapsed: number, plan: Plan = SEQUENCE): Beat | null {
  if (!(elapsed >= 0) || elapsed >= planMs(plan)) return null;
  let t = elapsed;
  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    if (t < step.ms) return { index: i, pose: step.pose, progress: t / step.ms };
    t -= step.ms;
  }
  return null;
}

/** One footfall at the strolling pace. Each walk is split into a whole number of strides near it. */
const TARGET_STRIDE_MS = CYCLE_MS / 2;

function strides(step: Step): number {
  return Math.max(1, Math.round(step.ms / TARGET_STRIDE_MS));
}

/** One footfall's length for a walking step — the character's bob runs at this rate to stay in step. */
export function strideMs(step: Step): number {
  return step.ms / strides(step);
}

/**
 * Which walk frame to show once the figure has covered `distance` px. Frames advance with ground
 * covered, not with time: a planted foot then stays put on the floor at any walking speed and on any
 * screen width (the walk crosses a phone and a wide monitor in the same seconds, at very different
 * speeds). `framePx` is the ground one frame covers — a step's length over the frames per step.
 */
export function walkFrameAtDistance(distance: number, count: number, framePx: number): number {
  if (count <= 1 || !(distance > 0) || !(framePx > 0)) return 0;
  return Math.floor(distance / framePx) % count;
}

/**
 * How strongly the body surges forward mid-stride and slows as each foot lands (0 = a glide). Kept
 * slight: a real walk varies its speed only a little, and walk frames carry the step themselves.
 */
const SURGE = 0.12;

/**
 * Walking progress with a step in it. Speed rises and falls once per stride (∝ 1 − SURGE·cos), so the
 * figure pushes forward and settles on each footfall instead of sliding at a constant speed. Speed
 * never reaches zero or goes negative, and with a whole number of strides it still runs exactly 0 → 1.
 */
export function stepped(progress: number, count: number): number {
  const a = 2 * Math.PI * count;
  return progress - (SURGE * Math.sin(a * progress)) / a;
}

/**
 * Horizontal position, as a fraction of the viewport width (0 = left edge, 1 = right edge). The
 * character's own width is added by the caller, so ENTER and EXIT sit just past each edge whatever
 * the screen size. It stops right of centre: clear of the sidebar, and where the eye already goes
 * for a toast.
 */
export const ENTER_X = 0;
export const STOP_X = 0.62;
export const EXIT_X = 1;

export function xAt(beat: Beat, plan: Plan = SEQUENCE): number {
  const last = plan.length - 1;
  if (beat.index === 0) return ENTER_X + (STOP_X - ENTER_X) * stepped(beat.progress, strides(plan[0]));
  if (beat.index === last) return STOP_X + (EXIT_X - STOP_X) * stepped(beat.progress, strides(plan[last]));
  return STOP_X;
}
