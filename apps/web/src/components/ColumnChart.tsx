import { useEffect, useRef, useState } from 'react';

export type ChartPoint = { month: string; value: number };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-03" → "Mar" (or "Mar 2026" with the year). */
export function monthLabel(m: string, withYear = false): string {
  const [y, mm] = m.split('-');
  const name = MONTHS[Number(mm) - 1] ?? m;
  return withYear ? `${name} ${y}` : name;
}

/** Clean axis maximum (a round step × a power of ten), at least the data max, never far above it. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    setW(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** A column with a 4px rounded data-end and a square baseline. */
function columnPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * Single-series monthly column chart in plain SVG (no chart library). One hue: actual months in
 * the accent, trend estimates in a lighter step of the same ramp. Hover or focus a month for its
 * value; only the latest actual month is labelled directly. The page offers a table view too.
 */
export function ColumnChart({ points, estimates = [], format = (v) => v.toLocaleString(), height = 168, label }: { points: ChartPoint[]; estimates?: ChartPoint[]; format?: (v: number) => string; height?: number; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const all = [...points.map((p) => ({ ...p, est: false })), ...estimates.map((p) => ({ ...p, est: true }))];
  const dataMax = Math.max(0, ...all.map((p) => p.value));
  const allInt = all.every((p) => Number.isInteger(p.value));
  const max = allInt ? Math.max(niceMax(dataMax), 2) : niceMax(dataMax);
  // Counts never get a fractional tick (no "0.5 leavers").
  const ticks = allInt && !Number.isInteger(max / 2) ? [0, max] : [0, max / 2, max];
  const left = 44;
  const top = 18;
  const bottom = 22;
  const plotW = Math.max(0, width - left - 4);
  const plotH = height - top - bottom;
  const band = all.length ? plotW / all.length : 0;
  const barW = Math.max(4, Math.min(24, band - 2, band * 0.6));
  const yOf = (v: number) => top + plotH - (v / max) * plotH;
  const lastActual = points.length - 1;
  const h = hover === null ? null : all[hover];

  const empty = all.length > 0 && dataMax === 0;

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      {empty && (
        <div className="faint" style={{ height, display: 'grid', placeItems: 'center', fontSize: 13 }}>
          None in these months
        </div>
      )}
      {width > 0 && !empty && (
        <svg width={width} height={height} role="img" aria-label={`${label}: ${points.map((p) => `${monthLabel(p.month, true)} ${format(p.value)}`).join(', ')}`} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={width - 4} y1={yOf(t)} y2={yOf(t)} stroke="var(--color-neutral-200)" strokeWidth={1} />
              <text x={left - 6} y={yOf(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-neutral-600)" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {format(t)}
              </text>
            </g>
          ))}
          {all.map((p, i) => {
            const x = left + i * band + (band - barW) / 2;
            const y = yOf(p.value);
            const bh = top + plotH - y;
            const active = hover === i;
            return (
              <g key={p.month}>
                {bh > 0 && <path d={columnPath(x, y, barW, bh)} fill={p.est ? 'var(--color-accent-200)' : active ? 'var(--color-accent-800)' : 'var(--color-accent-600)'} />}
                {i === lastActual && hover === null && (
                  <text x={x + barW / 2} y={y - 5} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--color-text)">
                    {format(p.value)}
                  </text>
                )}
                <text x={left + i * band + band / 2} y={height - 6} textAnchor="middle" fontSize={11} fill={p.est ? 'var(--color-neutral-500)' : 'var(--color-neutral-600)'}>
                  {monthLabel(p.month)}
                </text>
                {/* Hit target: the whole month band, larger than the column. */}
                <rect x={left + i * band} y={top} width={band} height={plotH + bottom} fill="transparent" tabIndex={0} aria-label={`${monthLabel(p.month, true)}${p.est ? ' (estimate)' : ''}: ${format(p.value)}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
              </g>
            );
          })}
        </svg>
      )}
      {h && hover !== null && (
        <div
          role="status"
          style={{
            position: 'absolute',
            left: Math.min(Math.max(left + hover * band + band / 2 - 60, 0), Math.max(0, width - 120)),
            top: 0,
            width: 120,
            pointerEvents: 'none',
            background: 'var(--color-neutral-900)',
            color: '#fff',
            borderRadius: 6,
            padding: '4px 8px',
            fontSize: 12,
            textAlign: 'center',
          }}
        >
          <div style={{ opacity: 0.8 }}>{monthLabel(h.month, true)}{h.est ? ' · estimate' : ''}</div>
          <div style={{ fontWeight: 600 }}>{format(h.value)}</div>
        </div>
      )}
    </div>
  );
}
