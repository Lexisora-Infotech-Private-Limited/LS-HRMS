import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';

/**
 * Employee photo editor, used for the ID card and the profile picture.
 *  - Position: drag to move, zoom (slider, wheel, pinch, +/-, keys), straighten (fine tilt), rotate left/right,
 *    flip, "Fit whole photo" (zoom out below cover; the gap takes the background colour) and "Fill frame".
 *  - Adjust: brightness, contrast, saturation.
 *  - Background: colour behind transparent or zoomed-out photos (white, light grey, light blue or any colour).
 *  - Live previews of the ID card photo and the round profile picture.
 * The frame is the ID card's photo box (22 × 25.6 mm, about 6:7); the dashed circle is what the round profile
 * picture keeps. The result is a JPEG of exactly the framed area, so the card and the avatar show the same crop.
 */
export const PHOTO_ASPECT = 22 / 25.6;
const FRAME_W = 280;
const OUT_W = 720; // output pixels (about 830 dpi on the 22 mm card frame: plenty for print)
const MAX_ZOOM = 5;
const MAX_TILT = 20;

type Img = { el: HTMLImageElement; w: number; h: number; url: string };
/** zoom is relative to "cover" (1 = just fills the frame; below 1 shows the background); x, y = image top-left in frame px. */
type View = { zoom: number; x: number; y: number };
type Adjust = { brightness: number; contrast: number; saturation: number }; // -50…50 (%)

const NO_ADJUST: Adjust = { brightness: 0, contrast: 0, saturation: 0 };
const BACKGROUNDS = [
  { value: '#ffffff', label: 'White' },
  { value: '#eef1f5', label: 'Light grey' },
  { value: '#dbe9fb', label: 'Light blue' },
];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('This image could not be opened. Choose a JPG, PNG or WebP photo.'));
    im.src = src;
  });
}

/** Turn 90° (left / right) or mirror the image into a new one: baked in, so moving and zooming stay simple. */
async function transformed(img: Img, op: 'left' | 'right' | 'flip'): Promise<Img> {
  const c = document.createElement('canvas');
  const turn = op !== 'flip';
  c.width = turn ? img.h : img.w;
  c.height = turn ? img.w : img.h;
  const ctx = c.getContext('2d')!;
  if (op === 'right') {
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
  } else if (op === 'left') {
    ctx.translate(0, c.height);
    ctx.rotate(-Math.PI / 2);
  } else {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img.el, 0, 0);
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
  const url = URL.createObjectURL(blob);
  const el = await loadImage(url);
  return { el, w: el.naturalWidth, h: el.naturalHeight, url };
}

const factors = (a: Adjust) => ({ b: 1 + a.brightness / 100, c: 1 + a.contrast / 100, s: 1 + a.saturation / 100 });
const cssFilter = (a: Adjust) => {
  const f = factors(a);
  return f.b === 1 && f.c === 1 && f.s === 1 ? undefined : `brightness(${f.b}) contrast(${f.c}) saturate(${f.s})`;
};

/**
 * Apply brightness → contrast → saturate to canvas pixels with the same formulas as the CSS filters used in the
 * preview (canvas `filter` is missing in some browsers, so it is done by hand).
 */
function applyAdjust(ctx: CanvasRenderingContext2D, w: number, h: number, a: Adjust) {
  const { b, c, s } = factors(a);
  if (b === 1 && c === 1 && s === 1) return;
  const data = ctx.getImageData(0, 0, w, h);
  const p = data.data;
  const ci = 127.5 * (1 - c);
  const m = [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s];
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] === 0) continue;
    // Uint8ClampedArray: each step is clamped to 0…255 on write, like the CSS filter chain.
    const r1 = Math.min(255, p[i]! * b) * c + ci;
    const g1 = Math.min(255, p[i + 1]! * b) * c + ci;
    const b1 = Math.min(255, p[i + 2]! * b) * c + ci;
    const r = clamp(r1, 0, 255);
    const g = clamp(g1, 0, 255);
    const bl = clamp(b1, 0, 255);
    p[i] = m[0]! * r + m[1]! * g + m[2]! * bl;
    p[i + 1] = m[3]! * r + m[4]! * g + m[5]! * bl;
    p[i + 2] = m[6]! * r + m[7]! * g + m[8]! * bl;
  }
  ctx.putImageData(data, 0, 0);
}

/** A labelled slider; double-click puts it back to `neutral`. Signed values show a "+". */
function Slider({ label, value, min, max, step = 1, unit = '', neutral = 0, signed = true, onChange, disabled }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; neutral?: number; signed?: boolean; onChange: (v: number) => void; disabled?: boolean }) {
  const shown = Math.round(value * 10) / 10;
  return (
    <label className="photo-crop-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} aria-label={label} title="Double-click to reset" onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => onChange(neutral)} />
      <span className="photo-crop-value">{signed && shown > 0 ? '+' : ''}{shown}{unit}</span>
    </label>
  );
}

function Section({ title, onReset, children }: { title: string; onReset?: () => void; children: ReactNode }) {
  return (
    <section className="photo-crop-section">
      <div className="photo-crop-section-head">
        <span>{title}</span>
        {onReset && <button type="button" className="photo-crop-reset" onClick={onReset}>Reset</button>}
      </div>
      {children}
    </section>
  );
}

export function PhotoCropper({ file, aspect = PHOTO_ASPECT, onCancel, onApply }: { file: File; aspect?: number; onCancel: () => void; onApply: (cropped: File) => void }) {
  const frameH = Math.round(FRAME_W / aspect);
  const [original, setOriginal] = useState<Img | null>(null);
  const [img, setImg] = useState<Img | null>(null);
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [tilt, setTilt] = useState(0);
  const [adjust, setAdjust] = useState<Adjust>(NO_ADJUST);
  const [bg, setBg] = useState('#ffffff');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ id: number; sx: number; sy: number; vx: number; vy: number } | null>(null);
  const pinch = useRef<{ d: number; zoom: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const urls = useRef<string[]>([]);

  // Scale (frame px per image px) at which the image just covers the frame; the smallest zoom shows it whole.
  const coverOf = useCallback((im: Img) => Math.max(FRAME_W / im.w, frameH / im.h), [frameH]);
  const minZoomOf = useCallback((im: Img) => Math.min(FRAME_W / im.w, frameH / im.h) / coverOf(im), [frameH, coverOf]);
  const cover = img ? coverOf(img) : 1;
  const minZoom = img ? minZoomOf(img) : 1;
  const scale = cover * view.zoom;

  /** Keep the image in place: covering the frame where it is larger, inside the frame where it is smaller. */
  const fit = useCallback(
    (v: View, im: Img | null = img): View => {
      if (!im) return v;
      const zoom = clamp(v.zoom, minZoomOf(im), MAX_ZOOM);
      const s = coverOf(im) * zoom;
      const dx = FRAME_W - im.w * s;
      const dy = frameH - im.h * s;
      return { zoom, x: clamp(v.x, Math.min(0, dx), Math.max(0, dx)), y: clamp(v.y, Math.min(0, dy), Math.max(0, dy)) };
    },
    [img, frameH, coverOf, minZoomOf],
  );

  /** Fill the frame. Portraits keep the top (faces sit in the upper part); centred sideways. */
  const centre = useCallback(
    (im: Img, zoom = 1): View => {
      const s = coverOf(im) * zoom;
      const w = im.w * s;
      const h = im.h * s;
      return { zoom, x: (FRAME_W - w) / 2, y: h > frameH && zoom === 1 ? Math.min(0, (frameH - h) * 0.25) : (frameH - h) / 2 };
    },
    [frameH, coverOf],
  );

  useEffect(() => {
    const url = URL.createObjectURL(file);
    let alive = true;
    // The URL is only handed to the unmount clean-up once it has loaded: revoking it mid-load
    // (StrictMode's dev remount does exactly that) logs a needless ERR_FILE_NOT_FOUND.
    loadImage(url)
      .then((el) => {
        if (!alive) return URL.revokeObjectURL(url);
        urls.current.push(url);
        const im = { el, w: el.naturalWidth, h: el.naturalHeight, url };
        setOriginal(im);
        setImg(im);
        setView(centre(im));
      })
      .catch((e: Error) => {
        URL.revokeObjectURL(url);
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [file, centre]);

  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  /** Zoom around a point in the frame (default: the centre), keeping that point still. */
  const zoomTo = useCallback(
    (z: number, px = FRAME_W / 2, py = frameH / 2) => {
      setView((v) => {
        if (!img) return v;
        const zoom = clamp(z, minZoomOf(img), MAX_ZOOM);
        const k = zoom / v.zoom;
        return fit({ zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
      });
    },
    [img, frameH, fit, minZoomOf],
  );

  // Escape closes only this dialog (capture phase, so the form underneath does not close too).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onCancel]);

  const frameRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setView((v) => {
        if (!img) return v;
        const zoom = clamp(v.zoom * Math.exp(-e.deltaY * 0.0015), minZoomOf(img), MAX_ZOOM);
        const k = zoom / v.zoom;
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        return fit({ zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [img, fit, minZoomOf]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!img) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), zoom: view.zoom };
      drag.current = null;
    } else drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      zoomTo(pinch.current.zoom * (Math.hypot(a!.x - b!.x, a!.y - b!.y) / pinch.current.d));
    } else if (drag.current?.id === e.pointerId) {
      const d = drag.current;
      setView((v) => fit({ zoom: v.zoom, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy }));
    }
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (drag.current?.id === e.pointerId) drag.current = null;
  };

  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 20 : 5;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key]!;
      setView((v) => fit({ zoom: v.zoom, x: v.x + dx, y: v.y + dy }));
    } else if (e.key === '+' || e.key === '=') zoomTo(view.zoom * 1.1);
    else if (e.key === '-') zoomTo(view.zoom / 1.1);
  };

  async function turn(op: 'left' | 'right' | 'flip') {
    if (!img) return;
    setBusy(true);
    try {
      const r = await transformed(img, op);
      urls.current.push(r.url);
      setImg(r);
      // A flip keeps the framing (and tilt) mirrored; a turn starts again from "fill".
      if (op === 'flip') {
        setView(fit({ zoom: view.zoom, x: FRAME_W - view.x - r.w * scale, y: view.y }, r));
        setTilt((t) => -t);
      } else setView(centre(r));
    } finally {
      setBusy(false);
    }
  }

  function resetAll() {
    if (!original) return;
    setImg(original);
    setView(centre(original));
    setTilt(0);
    setAdjust(NO_ADJUST);
    setBg('#ffffff');
  }

  async function apply() {
    if (!img) return;
    setBusy(true);
    try {
      const outH = Math.round(OUT_W / aspect);
      const k = OUT_W / FRAME_W;
      // The photo (moved, zoomed, tilted, adjusted) on its own layer, then laid on the background colour.
      const layer = document.createElement('canvas');
      layer.width = OUT_W;
      layer.height = outH;
      const lc = layer.getContext('2d', { willReadFrequently: true })!;
      lc.imageSmoothingQuality = 'high';
      const w = img.w * scale * k;
      const h = img.h * scale * k;
      lc.translate(view.x * k + w / 2, view.y * k + h / 2);
      lc.rotate((tilt * Math.PI) / 180);
      lc.drawImage(img.el, -w / 2, -h / 2, w, h);
      lc.setTransform(1, 0, 0, 1, 0, 0);
      applyAdjust(lc, OUT_W, outH, adjust);

      const c = document.createElement('canvas');
      c.width = OUT_W;
      c.height = outH;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, OUT_W, outH);
      ctx.drawImage(layer, 0, 0);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
      if (!blob) throw new Error('Could not create the edited photo');
      const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
      onApply(new File([blob], `${base}-cropped.jpg`, { type: 'image/jpeg' }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // The profile picture is the centre square of the photo, shown round: its circle spans the frame's width.
  const circle = Math.min(FRAME_W, frameH);
  const photoStyle: CSSProperties | undefined = img
    ? { left: view.x, top: view.y, width: img.w * scale, height: img.h * scale, transform: tilt ? `rotate(${tilt}deg)` : undefined, filter: cssFilter(adjust) }
    : undefined;
  const photo = img ? <img src={img.url} alt="" draggable={false} style={photoStyle} /> : null;

  /** The framed photo, scaled down: the same picture the output will be. */
  const preview = (k: number, round: boolean) => {
    const size = round ? { width: circle * k, height: circle * k } : { width: FRAME_W * k, height: frameH * k };
    const off = round ? { left: (-(FRAME_W - circle) / 2) * k, top: (-(frameH - circle) / 2) * k } : { left: 0, top: 0 };
    return (
      <div className={`photo-crop-mini${round ? ' round' : ''}`} style={size}>
        <div className="photo-crop-mini-stage" style={{ width: FRAME_W, height: frameH, background: bg, transform: `scale(${k})`, ...off }}>
          {photo}
        </div>
      </div>
    );
  };

  const off = !img || busy;

  return createPortal(
    <div className="dialog-backdrop photo-crop-backdrop">
      <div className="dialog photo-crop" role="dialog" aria-modal aria-label="Adjust photo" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <div className="dialog-title">Adjust photo</div>
          <button type="button" className="dialog-close" aria-label="Close" onClick={onCancel}>×</button>
        </div>
        <div className="dialog-body photo-crop-body">
          {error ? (
            <div className="field-error" role="alert">{error}</div>
          ) : (
            <>
              <div className="photo-crop-stage">
                <div
                  ref={frameRef}
                  className="photo-crop-frame"
                  style={{ width: FRAME_W, height: frameH, background: img ? bg : undefined }}
                  tabIndex={0}
                  aria-label="Photo. Drag to move, scroll or use + and - to zoom, arrow keys to nudge."
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerUp}
                  onKeyDown={onKey}
                >
                  {photo}
                  <div className="photo-crop-circle" style={{ width: circle, height: circle }} aria-hidden="true" />
                  <div className="photo-crop-grid" aria-hidden="true" />
                </div>
                <div className="photo-crop-legend faint">
                  <span><span className="photo-crop-key rect" />ID card</span>
                  <span><span className="photo-crop-key round" />Profile picture</span>
                </div>
                <div className="faint photo-crop-help">Drag to move · scroll to zoom · keep the face inside the circle</div>
              </div>

              <div className="photo-crop-panel">
                <Section title="Position" onReset={() => { if (img) { setView(centre(img)); setTilt(0); } }}>
                  <Slider label="Zoom" value={Math.round(view.zoom * 100)} min={Math.floor(minZoom * 100)} max={MAX_ZOOM * 100} unit="%" neutral={100} signed={false} disabled={!img} onChange={(v) => zoomTo(v / 100)} />
                  <Slider label="Straighten" value={tilt} min={-MAX_TILT} max={MAX_TILT} step={0.5} unit="°" disabled={!img} onChange={setTilt} />
                  <div className="photo-crop-buttons">
                    <button type="button" className="btn btn-secondary btn-sm" disabled={off} onClick={() => void turn('left')} title="Rotate 90° left"><Icon name="rotate" size={14} />Rotate left</button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={off} onClick={() => void turn('right')} title="Rotate 90° right"><span className="photo-crop-mirror"><Icon name="rotate" size={14} /></span>Rotate right</button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={off} onClick={() => void turn('flip')} title="Mirror left ↔ right">⇋ Flip</button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={!img} onClick={() => img && setView(centre(img, minZoomOf(img)))} title="Zoom out to show the whole photo">Fit whole</button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={!img} onClick={() => img && setView(centre(img))} title="Fill the frame, no empty edges">Fill frame</button>
                  </div>
                </Section>

                <Section title="Adjust" onReset={() => setAdjust(NO_ADJUST)}>
                  <Slider label="Brightness" value={adjust.brightness} min={-50} max={50} disabled={!img} onChange={(v) => setAdjust((a) => ({ ...a, brightness: v }))} />
                  <Slider label="Contrast" value={adjust.contrast} min={-50} max={50} disabled={!img} onChange={(v) => setAdjust((a) => ({ ...a, contrast: v }))} />
                  <Slider label="Saturation" value={adjust.saturation} min={-50} max={50} disabled={!img} onChange={(v) => setAdjust((a) => ({ ...a, saturation: v }))} />
                </Section>

                <Section title="Background">
                  <div className="photo-crop-swatches" role="radiogroup" aria-label="Background colour">
                    {BACKGROUNDS.map((b) => (
                      <button key={b.value} type="button" role="radio" aria-checked={bg === b.value} aria-label={b.label} title={b.label} className={`photo-crop-swatch${bg === b.value ? ' on' : ''}`} style={{ background: b.value }} onClick={() => setBg(b.value)} />
                    ))}
                    <label className={`photo-crop-swatch custom${BACKGROUNDS.some((b) => b.value === bg) ? '' : ' on'}`} title="Any colour" style={BACKGROUNDS.some((b) => b.value === bg) ? undefined : { background: bg }}>
                      <input type="color" value={bg} aria-label="Custom background colour" onChange={(e) => setBg(e.target.value)} />
                    </label>
                    <span className="faint photo-crop-note">Shows behind transparent photos and when zoomed out or straightened.</span>
                  </div>
                </Section>

                <Section title="Preview">
                  <div className="photo-crop-previews">
                    <figure>{preview(0.3, false)}<figcaption>ID card</figcaption></figure>
                    <figure>{preview(0.3, true)}<figcaption>Profile</figcaption></figure>
                    <figure>{preview(0.14, true)}<figcaption>Small</figcaption></figure>
                  </div>
                </Section>
              </div>
            </>
          )}
        </div>
        <div className="dialog-actions photo-crop-actions">
          <button type="button" className="btn btn-ghost" disabled={!original || busy} onClick={resetAll}>Reset all</button>
          <span className="photo-crop-spacer" />
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!img || busy || !!error} onClick={() => void apply()}>{busy ? 'Working…' : 'Use photo'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
