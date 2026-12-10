import { useId, useState, type ReactNode } from 'react';
import { CHART_TONES, columnPath, monthLabel, niceMax, useWidth, type ChartPoint, type ChartTone } from './ColumnChart';

/*
 * Plain-SVG trend charts that share ColumnChart's frame (axis on the left, month labels below, one
 * hover band per month with a tooltip), so every chart on a page reads the same way:
 *  - AreaChart: a level or rate over time (headcount, absence %, payroll), estimates dashed.
 *  - DivergingChart: two opposing counts per month (joiners up, leavers down) around one zero line.
 */

const LEFT = 44;
const TOP = 18;
const BOTTOM = 22;

function ticksFor(values: number[]) {
  const dataMax = Math.max(0, ...values);
  const allInt = values.every((v) => Number.isInteger(v));
  const max = allInt ? Math.max(niceMax(dataMax), 2) : niceMax(dataMax);
  const ticks = allInt && !Number.isInteger(max / 2) ? [0, max] : [0, max / 2, max];
  return { max, ticks, dataMax };
}

function Tip({ x, width, title, children }: { x: number; width: number; title: string; children: ReactNode }) {
  const w = 132;
  return (
    <div role="status" className="tc-tip" style={{ left: Math.min(Math.max(x - w / 2, 0), Math.max(0, width - w)), width: w }}>
      <div className="tc-tip-h">{title}</div>
      {children}
    </div>
  );
}

/** Line + soft area for one series; the latest actual month is labelled, estimates continue dashed. */
export function AreaChart({ points, estimates = [], format = (v) => v.toLocaleString(), height = 168, label, tone = 'accent' }: { points: ChartPoint[]; estimates?: ChartPoint[]; format?: (v: number) => string; height?: number; label: string; tone?: ChartTone }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, '');
  const c = CHART_TONES[tone];
  const all = [...points.map((p) => ({ ...p, est: false })), ...estimates.map((p) => ({ ...p, est: true }))];
  const { max, ticks, dataMax } = ticksFor(all.map((p) => p.value));
  const plotW = Math.max(0, width - LEFT - 4);
  const plotH = height - TOP - BOTTOM;
  const band = all.length ? plotW / all.length : 0;
  const xOf = (i: number) => LEFT + i * band + band / 2;
  const yOf = (v: number) => TOP + plotH - (v / max) * plotH;
  const lastActual = points.length - 1;
  const line = (from: number, to: number) => all.slice(from, to + 1).map((p, k) => `${k ? 'L' : 'M'}${xOf(from + k).toFixed(1)},${yOf(p.value).toFixed(1)}`).join('');
  const actualPath = lastActual >= 0 ? line(0, lastActual) : '';
  const areaPath = lastActual >= 0 ? `${actualPath}L${xOf(lastActual).toFixed(1)},${TOP + plotH}L${xOf(0).toFixed(1)},${TOP + plotH}Z` : '';
  const estPath = estimates.length && lastActual >= 0 ? line(lastActual, all.length - 1) : '';
  const h = hover === null ? null : all[hover];
  const empty = all.length > 0 && dataMax === 0;

  return (
    <div ref={ref} className="tc-wrap">
      {empty && <div className="faint tc-empty" style={{ height }}>None in these months</div>}
      {width > 0 && !empty && (
        <svg width={width} height={height} role="img" aria-label={`${label}: ${points.map((p) => `${monthLabel(p.month, true)} ${format(p.value)}`).join(', ')}`} onMouseLeave={() => setHover(null)}>
          <defs>
            <linearGradient id={`g${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={c.main} stopOpacity={0.22} />
              <stop offset="100%" stopColor={c.main} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={LEFT} x2={width - 4} y1={yOf(t)} y2={yOf(t)} stroke="var(--color-neutral-200)" strokeWidth={1} strokeDasharray={t ? '3 4' : undefined} />
              <text x={LEFT - 6} y={yOf(t) + 4} textAnchor="end" className="tc-axis">{format(t)}</text>
            </g>
          ))}
          {hover !== null && <line x1={xOf(hover)} x2={xOf(hover)} y1={TOP} y2={TOP + plotH} stroke="var(--color-neutral-300, #cbd5e1)" strokeWidth={1} />}
          <path d={areaPath} fill={`url(#g${gid})`} />
          {estPath && <path d={estPath} fill="none" stroke={c.main} strokeOpacity={0.55} strokeWidth={2} strokeDasharray="4 5" strokeLinecap="round" />}
          <path d={actualPath} fill="none" stroke={c.main} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {all.map((p, i) => {
            const last = i === lastActual;
            const on = hover === i || last;
            return (
              <g key={p.month}>
                <circle cx={xOf(i)} cy={yOf(p.value)} r={on ? 4.5 : 3} fill={p.est ? '#fff' : on ? c.main : '#fff'} stroke={p.est ? c.light : c.main} strokeWidth={2} />
                {last && hover === null && (
                  <text x={xOf(i)} y={yOf(p.value) - 10} textAnchor="middle" className="tc-label">{format(p.value)}</text>
                )}
                <text x={xOf(i)} y={height - 6} textAnchor="middle" className={`tc-axis${p.est ? ' is-est' : ''}`}>{monthLabel(p.month)}</text>
                <rect x={LEFT + i * band} y={TOP} width={band} height={plotH + BOTTOM} fill="transparent" tabIndex={0} aria-label={`${monthLabel(p.month, true)}${p.est ? ' (estimate)' : ''}: ${format(p.value)}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
              </g>
            );
          })}
        </svg>
      )}
      {h && hover !== null && (
        <Tip x={xOf(hover)} width={width} title={`${monthLabel(h.month, true)}${h.est ? ' · estimate' : ''}`}>
          <div className="tc-tip-v">{format(h.value)}</div>
        </Tip>
      )}
    </div>
  );
}

/** Two opposing monthly counts around a zero line: `up` above, `down` below, both in absolute numbers. */
export function DivergingChart({ up, down, upLabel, downLabel, height = 190, label }: { up: ChartPoint[]; down: ChartPoint[]; upLabel: string; downLabel: string; height?: number; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const U = CHART_TONES.blue;
  const D = CHART_TONES.rose;
  const months = up.map((p) => p.month);
  const downOf = (m: string) => down.find((p) => p.month === m)?.value ?? 0;
  const { max } = ticksFor([...up.map((p) => p.value), ...down.map((p) => p.value)]);
  const plotW = Math.max(0, width - LEFT - 4);
  const plotH = height - TOP - BOTTOM;
  const half = plotH / 2;
  const zero = TOP + half;
  const band = months.length ? plotW / months.length : 0;
  const barW = Math.max(4, Math.min(22, band - 2, band * 0.5));
  const empty = months.length > 0 && up.every((p) => !p.value) && down.every((p) => !p.value);
  const h = hover === null ? null : months[hover];

  return (
    <div ref={ref} className="tc-wrap">
      <div className="tc-legend">
        <span><i style={{ background: U.main }} />{upLabel} <b>{up.reduce((s, p) => s + p.value, 0)}</b></span>
        <span><i style={{ background: D.main }} />{downLabel} <b>{down.reduce((s, p) => s + p.value, 0)}</b></span>
      </div>
      {empty && <div className="faint tc-empty" style={{ height }}>None in these months</div>}
      {width > 0 && !empty && (
        <svg width={width} height={height} role="img" aria-label={`${label}: ${months.map((m, i) => `${monthLabel(m, true)} ${up[i]!.value} ${upLabel.toLowerCase()}, ${downOf(m)} ${downLabel.toLowerCase()}`).join('; ')}`} onMouseLeave={() => setHover(null)}>
          {[TOP, zero, TOP + plotH].map((y, k) => (
            <g key={k}>
              <line x1={LEFT} x2={width - 4} y1={y} y2={y} stroke={k === 1 ? 'var(--color-neutral-400, #94a3b8)' : 'var(--color-neutral-200)'} strokeWidth={1} strokeDasharray={k === 1 ? undefined : '3 4'} />
              <text x={LEFT - 6} y={y + 4} textAnchor="end" className="tc-axis">{k === 1 ? 0 : max}</text>
            </g>
          ))}
          {months.map((m, i) => {
            const x = LEFT + i * band + (band - barW) / 2;
            const u = up[i]!.value;
            const d = downOf(m);
            const uh = (u / max) * half;
            const dh = (d / max) * half;
            const on = hover === i;
            return (
              <g key={m}>
                {uh > 0 && <path d={columnPath(x, zero - uh - 1, barW, uh)} fill={on ? U.dark : U.main} />}
                {dh > 0 && <path d={columnPath(x, zero + 1 - dh, barW, dh)} transform={`translate(0 ${2 * zero + 2}) scale(1 -1)`} fill={on ? D.dark : D.main} />}
                <text x={LEFT + i * band + band / 2} y={height - 6} textAnchor="middle" className="tc-axis">{monthLabel(m)}</text>
                <rect x={LEFT + i * band} y={TOP} width={band} height={plotH + BOTTOM} fill="transparent" tabIndex={0} aria-label={`${monthLabel(m, true)}: ${u} ${upLabel.toLowerCase()}, ${d} ${downLabel.toLowerCase()}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
              </g>
            );
          })}
        </svg>
      )}
      {h && hover !== null && (
        <Tip x={LEFT + hover * band + band / 2} width={width} title={monthLabel(h, true)}>
          <div className="tc-tip-row"><i style={{ background: U.main }} />{upLabel}<b>{up[hover]!.value}</b></div>
          <div className="tc-tip-row"><i style={{ background: D.main }} />{downLabel}<b>{downOf(h)}</b></div>
        </Tip>
      )}
    </div>
  );
}
