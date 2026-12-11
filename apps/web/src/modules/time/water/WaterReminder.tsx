import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { Icon } from '@/components/icons';
import { usePunch } from '../punch';
import { playChime } from './chime';
import { BEAT_MS, createLeader, newTabId } from './leader';
import {
  SNOOZE_MS,
  useReducedMotion,
  useWaterCharacter,
  useWaterInterval,
  useWaterReminder,
  useWaterSound,
} from './prefs';
import { createSchedule } from './schedule';
import { beatAt, BUBBLE_FROM, BUBBLE_UNTIL, type Plan, planMs, planVisit, SEQUENCE, stepPx, STOP_X, walkMs, xAt } from './sequence';
import { localKeyStore } from './store';
import { FIGURE_PER_CANVAS, ImageCompanion } from './ImageCompanion';
import { VectorCompanion } from './VectorCompanion';
import './water.css';

/**
 * The water companion: every N minutes of punched-in time (30 by default) a character walks in from
 * the left, stops, waves, drinks from a bottle, gives a thumbs-up and walks off to the right, with a
 * short reminder to drink some water.
 *
 * It lives only in this web app, mounted once in the signed-in app shell — so it starts with the
 * session and is gone with it — and it is decoration: it never blocks the page, never takes focus,
 * and leaves by itself.
 *
 * ── When it comes ──
 * The due time is a stored wall-clock moment (see schedule.ts), so navigating between modules,
 * reloading, or opening another tab never resets it, and a tab that was hidden or asleep catches up
 * the moment it is looked at again. The clock runs only while the person is punched in and off a
 * break: punching out or starting a break stops it, and the next one is a full interval later.
 *
 * ── Only one tab ──
 * Whichever visible tab notices first takes a short lease (leader.ts) and moves the due time on, so
 * every other tab sees "not due". A tab that crashes mid-visit lets its lease lapse in seconds.
 */

/**
 * A rigged GLB/GLTF character to use instead of the drawn one — set `VITE_WATER_COMPANION_GLB` at
 * build time to its URL, e.g. `/companion/water-buddy.glb` for a file in `apps/web/public`. What
 * the model needs is listed in GlbCompanion.tsx. Unset, the drawn character is used, and three.js is
 * never downloaded.
 */
const COMPANION_GLB: string | null = (import.meta.env.VITE_WATER_COMPANION_GLB as string | undefined) || null;
const GlbCompanion = lazy(() => import('./GlbCompanion'));
/**
 * A cut-out picture of the character (transparent PNG/WebP), used when there is no 3D model. Swap
 * the file at this path, or point `VITE_WATER_COMPANION_IMAGE` elsewhere; set it to `none` for the
 * drawn character.
 */
const COMPANION_IMAGE: string | null = ((): string | null => {
  const v = (import.meta.env.VITE_WATER_COMPANION_IMAGE as string | undefined) ?? '/companion/water-buddy.webp';
  return v && v !== 'none' ? v : null;
})();
/** Set once a model or picture fails (or WebGL is missing), so later visits do not try again. */
let glbBroken = false;
let imageBroken = false;

/** How often a waiting tab looks at the due time — one localStorage read. */
const CHECK_MS = 5_000;
/** How long the reminder stays when it is the speech bubble alone. */
const SOLO_MS = 15_000;

const store = localKeyStore();
const schedule = createSchedule(store);
const leader = createLeader(store, newTabId());

/**
 * Show it now, whatever the punch state: the Customize tab's "Show it now", so the settings can be
 * judged without waiting half an hour or being punched in.
 */
const previewListeners = new Set<() => void>();
export function previewWaterReminder(): void {
  previewListeners.forEach((l) => l());
}

/**
 * Walk lengths for this screen: the distance in and out (the walker starts and ends just off-screen)
 * at a strolling pace for a figure of the size drawn, so a wide monitor gets a longer walk, not a
 * hurried one.
 */
function measurePlan(walker: HTMLElement, stage: HTMLElement): Plan {
  const mate = walker.querySelector('.wc-mate'); // an <svg> for the drawn character, so any Element
  const step = stepPx((mate?.clientHeight || 160) * FIGURE_PER_CANVAS);
  const span = stage.clientWidth + walker.offsetWidth;
  return planVisit(walkMs(STOP_X * span, step), walkMs((1 - STOP_X) * span, step));
}

/** One appearance. `withCharacter` is fixed for the visit, so a setting changed mid-walk waits. */
type Visit = { preview: boolean; withCharacter: boolean; id: number };

/** Live instances, so an unmount can tell signing out from React's development-only remount. */
let mounted = 0;

export function WaterReminder() {
  const { user } = useAuth();
  const p = usePunch();
  const on = useWaterReminder();
  const minutes = useWaterInterval();
  const characterOn = useWaterCharacter();
  const soundOn = useWaterSound();
  const reducedMotion = useReducedMotion();

  const userId = user?.id ?? null;
  const intervalMs = minutes * 60_000;
  /** Today's attendance has loaded — until it has, "not punched in" means "not known yet". */
  const known = p.today !== undefined;
  const active = !!userId && on && p.enabled && p.punchedIn && !p.onBreak;
  const withCharacter = characterOn && !reducedMotion;

  const [visit, setVisit] = useState<Visit | null>(null);
  const [step, setStep] = useState(0);
  /** Re-render after a model or picture gives up, without touching `visit` (that would restart the clock). */
  const [, artFailed] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const walkerRef = useRef<HTMLDivElement>(null);
  /** This visit's timeline, its walk lengths fitted to the screen once the visit is on it. */
  const plan = useRef<Plan | null>(null);

  /**
   * The visit's clock. `start` is moved forward by any time spent held — the tab hidden, or the
   * pointer resting on the bubble to read it — so neither makes the visit skip ahead.
   */
  const clock = useRef({ start: 0, heldAt: null as number | null, holds: new Set<string>() });
  const hold = useCallback((why: string) => {
    const c = clock.current;
    if (c.holds.has(why)) return;
    if (c.holds.size === 0) c.heldAt = Date.now();
    c.holds.add(why);
  }, []);
  const unhold = useCallback((why: string) => {
    const c = clock.current;
    if (!c.holds.delete(why) || c.holds.size > 0 || c.heldAt === null) return;
    c.start += Date.now() - c.heldAt;
    c.heldAt = null;
  }, []);

  const begin = useCallback((preview: boolean) => {
    setVisit((v) => v ?? { preview, withCharacter, id: Date.now() });
  }, [withCharacter]);

  // Signing out unmounts the shell for good: forget the schedule and the lease. A reload never runs
  // this, and React's development double-mount is back before the timeout fires.
  useEffect(() => {
    mounted += 1;
    return () => {
      mounted -= 1;
      window.setTimeout(() => {
        if (mounted > 0) return;
        schedule.clear();
        leader.release();
      }, 0);
    };
  }, []);

  // Start, keep or stop the schedule. While today's attendance is loading nothing is decided, so a
  // reload never wipes a running schedule just because the punch state was not back yet.
  useEffect(() => {
    if (!userId) return;
    if (active) schedule.ensure(userId, intervalMs);
    else if (known || !on || !p.enabled) schedule.clear();
  }, [userId, active, known, on, p.enabled, intervalMs]);

  // Watch for the due time — only in a visible tab, and only one tab wins it.
  useEffect(() => {
    if (!active || !userId || visit) return;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      if (!schedule.isDue(userId) || !leader.claim()) return;
      schedule.push(userId, intervalMs);
      if (soundOn) playChime();
      begin(false);
    };
    check();
    const t = window.setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [active, userId, visit, intervalMs, soundOn, begin]);

  useEffect(() => {
    const l = () => begin(true);
    previewListeners.add(l);
    return () => void previewListeners.delete(l);
  }, [begin]);

  // Hold the lease for as long as the visit is on screen.
  useEffect(() => {
    if (!visit) return;
    leader.claim();
    const t = window.setInterval(() => leader.claim(), BEAT_MS);
    return () => {
      window.clearInterval(t);
      leader.release();
    };
  }, [visit]);

  // Run the visit. Position is written straight to the walker's style each frame, so React only
  // re-renders when the pose changes — five times a visit, not sixty times a second.
  useEffect(() => {
    if (!visit) return;
    const c = clock.current;
    c.start = Date.now();
    c.heldAt = null;
    c.holds.clear();
    setStep(0);

    const onVisibility = () => (document.visibilityState === 'visible' ? unhold('hidden') : hold('hidden'));
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();

    plan.current = null;
    let raf = 0;
    let last = 0;
    const frame = () => {
      const elapsed = (c.heldAt ?? Date.now()) - c.start;
      if (!visit.withCharacter) {
        if (elapsed >= SOLO_MS) return setVisit(null);
      } else {
        const walker = walkerRef.current;
        const stage = stageRef.current;
        // Measure once, on the first frame, so the pace is set for this screen and never changes mid-walk.
        if (!plan.current && walker && stage) plan.current = measurePlan(walker, stage);
        const beat = beatAt(elapsed, plan.current ?? SEQUENCE);
        if (!beat) return setVisit(null);
        if (walker && stage) {
          const w = walker.offsetWidth;
          walker.style.transform = `translate3d(${Math.round(xAt(beat, plan.current ?? SEQUENCE) * (stage.clientWidth + w) - w)}px, 0, 0)`;
        }
        if (beat.index !== last) {
          last = beat.index;
          setStep(beat.index);
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [visit, hold, unhold]);

  /** Wrap up: the character walks off; the bubble alone just goes. */
  const leave = useCallback(() => {
    const c = clock.current;
    if (visit?.withCharacter) {
      const p = plan.current ?? SEQUENCE;
      c.holds.clear();
      c.heldAt = null;
      c.start = Date.now() - (planMs(p) - p[p.length - 1].ms);
    } else {
      setVisit(null);
    }
  }, [visit]);

  const later = useCallback(() => {
    if (userId && active) schedule.push(userId, SNOOZE_MS);
    leave();
  }, [userId, active, leave]);

  if (!visit) return null;

  const pose = SEQUENCE[step].pose;
  const bubbleUp = !visit.withCharacter || (step >= BUBBLE_FROM && step < BUBBLE_UNTIL);
  const glbSrc = glbBroken ? null : COMPANION_GLB;
  const imageSrc = imageBroken ? null : COMPANION_IMAGE;

  return (
    <div className="wc" ref={stageRef}>
      <div ref={walkerRef} className={`wc-walker${visit.withCharacter ? '' : ' wc-solo'}`}>
        {bubbleUp && (
          <section
            className="wc-bubble"
            role="status"
            aria-live="polite"
            onPointerEnter={() => hold('reading')}
            onPointerLeave={() => unhold('reading')}
            onFocus={() => hold('reading')}
            onBlur={() => unhold('reading')}
          >
            <button type="button" className="wc-x" aria-label="Close" onClick={() => setVisit(null)}>
              <Icon name="x" size={14} />
            </button>
            <span className="wc-drop" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 2.5S5.5 9.6 5.5 14.4a6.5 6.5 0 0 0 13 0C18.5 9.6 12 2.5 12 2.5z" />
              </svg>
            </span>
            <div className="wc-copy">
              <b>Hey! Hydration time! 💧</b>
              <p>Take a quick break and drink some water. Your body will thank you!</p>
              <div className="wc-acts">
                <button type="button" className="wc-ok" onClick={leave}>
                  Got it
                </button>
                <button type="button" className="wc-later" onClick={later} title={`Remind me again in ${SNOOZE_MS / 60_000} minutes`}>
                  Remind me later
                </button>
              </div>
            </div>
          </section>
        )}
        {visit.withCharacter &&
          (glbSrc ? (
            <Suspense fallback={<div className="wc-mate" aria-hidden="true" />}>
              <GlbCompanion
                src={glbSrc}
                pose={pose}
                onFail={() => {
                  glbBroken = true;
                  artFailed((n) => n + 1);
                }}
              />
            </Suspense>
          ) : imageSrc ? (
            <ImageCompanion
              src={imageSrc}
              pose={pose}
              onFail={() => {
                imageBroken = true;
                artFailed((n) => n + 1);
              }}
            />
          ) : (
            <VectorCompanion pose={pose} />
          ))}
      </div>
    </div>
  );
}
