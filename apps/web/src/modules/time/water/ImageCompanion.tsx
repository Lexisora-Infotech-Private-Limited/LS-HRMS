import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { stepPx, walkFrameAtDistance, type Pose } from './sequence';

/**
 * The companion as pictures in `apps/web/public/companion/` (all the same file type):
 *
 *   walk-1.webp … walk-8.webp  side view facing RIGHT, the way he travels — a walk cycle
 *   water-buddy.webp           facing you, waving with the bottle — shown when he stops to talk
 *
 * He walks in side-on, stops, turns to you (a quick cross-fade to the standing picture) for the
 * message, then walks off side-on. All eight frames must load, or none are used and he travels
 * across on the standing picture with a gentle sway instead.
 *
 * All nine share one canvas (231 × 360): same figure height, feet on the bottom edge, head on the
 * centre line — so frames swap without him shifting, and the turn to face you does not jump. They
 * were cut from a 4 × 2 sprite sheet, scaled to one height and aligned that way; new art needs the
 * same treatment, and the gait numbers below re-measured.
 */
export const WALK_FRAME_COUNT = 8;

/**
 * Gait of the shipped frames, measured from the sprite sheet: the 8 frames hold 4 steps (footfall,
 * passing, footfall, passing…), and one step covers about a third of his height (STEP_PER_HEIGHT in
 * sequence.ts). Together they set how much ground one frame covers, so his feet stay planted as he
 * moves. Change these with the art.
 */
const FRAMES_PER_STEP = 2;
/** The figure's share of the canvas height (the rest is headroom above the hair). */
export const FIGURE_PER_CANVAS = 0.944;

type Frames = string[] | null;
/** Per page load: the frame URLs, or null when there are none. */
const framesFor = new Map<string, Promise<Frames>>();

function loadOne(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0);
    img.onerror = () => resolve(false);
    img.src = url;
  });
}

function findFrames(front: string): Promise<Frames> {
  const dir = front.slice(0, front.lastIndexOf('/') + 1);
  const ext = front.slice(front.lastIndexOf('.'));
  let p = framesFor.get(dir + ext);
  if (!p) {
    const urls = Array.from({ length: WALK_FRAME_COUNT }, (_, i) => `${dir}walk-${i + 1}${ext}`);
    // Look for the first before asking for the rest, so a folder without frames costs one request.
    p = loadOne(urls[0]).then(async (first) => (first && (await Promise.all(urls.slice(1).map(loadOne))).every(Boolean) ? urls : null));
    framesFor.set(dir + ext, p);
  }
  return p;
}

export function ImageCompanion({ src, pose, onFail }: { src: string; pose: Pose; onFail: () => void }) {
  const [frames, setFrames] = useState<Frames>(null);
  const box = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void findFrames(src).then((f) => alive && setFrames(f));
    return () => {
      alive = false;
    };
  }, [src]);

  // While walking, show the frame for the ground covered so far — read from where the walker
  // actually is on screen, so pauses, resizes and the walk's own speed changes are all accounted for.
  // Exactly one frame is ever visible: every frame is hidden first (the walk in leaves its last one
  // showing), and the first is shown before the browser paints, so there is never a blank or a double.
  const walking = pose === 'walking';
  useLayoutEffect(() => {
    const el = box.current;
    const imgs = stack.current?.children;
    if (!frames || !walking || !el || !imgs) return;
    const hideAll = () => {
      for (const img of Array.from(imgs)) (img as HTMLElement).style.visibility = 'hidden';
    };
    hideAll();
    const startX = el.getBoundingClientRect().left;
    let shown = -1;
    let raf = 0;
    const tick = () => {
      const framePx = stepPx(el.clientHeight * FIGURE_PER_CANVAS) / FRAMES_PER_STEP;
      const i = walkFrameAtDistance(Math.abs(el.getBoundingClientRect().left - startX), imgs.length, framePx);
      if (i !== shown) {
        if (shown >= 0) (imgs[shown] as HTMLElement).style.visibility = 'hidden';
        (imgs[i] as HTMLElement).style.visibility = 'visible';
        shown = i;
      }
    };
    const loop = () => {
      tick();
      raf = requestAnimationFrame(loop);
    };
    tick();
    raf = requestAnimationFrame(loop);
    // Stopping hides the frames too, so none is left behind the front picture.
    return () => {
      cancelAnimationFrame(raf);
      hideAll();
    };
  }, [frames, walking]);

  return (
    <div ref={box} className={`wc-mate wc-pic pose-${pose}${frames ? ' has-frames' : ''}`} aria-hidden="true">
      <span className="wc-pic-shadow" />
      <div className="wc-pic-front">
        <img className="wc-pic-img" src={src} alt="" draggable={false} decoding="async" onError={onFail} />
      </div>
      {frames && (
        <div className="wc-pic-walk" ref={stack}>
          {frames.map((f) => (
            <img key={f} src={f} alt="" draggable={false} />
          ))}
        </div>
      )}
      {pose === 'drinking' && (
        <span className="wc-pic-fx drops">
          <i>💧</i>
          <i>💧</i>
          <i>💧</i>
        </span>
      )}
      {pose === 'cheering' && <span className="wc-pic-fx thumb">👍</span>}
    </div>
  );
}
