import type { CSSProperties, ReactNode } from 'react';
import type { GameKey } from '@lexisora/shared';

/** Wellness game artwork: a colour theme, a big background illustration and a small crisp glyph per game (original art). */
export type ArtKey = GameKey | 'leaderboard';

export const GAME_THEME: Record<ArtKey, { c1: string; c2: string; ink: string; glow: string; label: string }> = {
  queens: { c1: '#8b5cf6', c2: '#4c1d95', ink: '#3b0f7a', glow: '#f0abfc', label: 'Logic' },
  sudoku6: { c1: '#14b8a6', c2: '#115e59', ink: '#0f4c48', glow: '#99f6e4', label: 'Numbers' },
  wordladder: { c1: '#f59e0b', c2: '#c2410c', ink: '#7c2d12', glow: '#fde68a', label: 'Words' },
  leaderboard: { c1: '#3b82f6', c2: '#1e3a8a', ink: '#172554', glow: '#bfdbfe', label: 'Compete' },
};

export const themeVars = (k: ArtKey): CSSProperties => {
  const t = GAME_THEME[k];
  return { '--g1': t.c1, '--g2': t.c2, '--gink': t.ink, '--gglow': t.glow } as CSSProperties;
};

const W = '#ffffff';

/** Large decorative illustration (200×200), drawn mostly in white tints so it sits on the coloured card. */
export function GameArt({ game, size = 200, className }: { game: ArtKey; size?: number; className?: string }) {
  const ink = GAME_THEME[game].ink;
  const svg = (children: ReactNode) => (
    <svg className={className} width={size} height={size} viewBox="0 0 200 200" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
  switch (game) {
    case 'queens': {
      const regions = ['#f9a8d4', '#c4b5fd', '#fde68a', '#a5f3fc', '#bbf7d0'];
      return svg(
        <>
          <g transform="rotate(-14 100 110)">
            <rect x="22" y="46" width="156" height="156" rx="16" fill={W} opacity=".14" />
            {Array.from({ length: 25 }, (_, i) => {
              const r = Math.floor(i / 5);
              const c = i % 5;
              const reg = (r * 2 + c * 3 + (r > 2 ? 1 : 0)) % 5;
              return <rect key={i} x={30 + c * 28.5} y={54 + r * 28.5} width="26" height="26" rx="5" fill={regions[reg]} opacity={(r + c) % 2 ? 0.5 : 0.32} />;
            })}
            <text x="73" y="108" fontSize="22" textAnchor="middle" fill={W} opacity=".9">♛</text>
            <text x="158" y="79" fontSize="22" textAnchor="middle" fill={W} opacity=".9">♛</text>
            <text x="44" y="165" fontSize="16" textAnchor="middle" fill={W} opacity=".7">×</text>
          </g>
          <g transform="translate(46 22)">
            <path d="M10 92 L0 30 L32 58 L54 14 L76 58 L108 30 L98 92 Z" fill={W} />
            <path d="M10 92 L0 30 L32 58 L54 14 L54 92 Z" fill={ink} opacity=".08" />
            <rect x="8" y="92" width="92" height="16" rx="6" fill={W} />
            <rect x="8" y="98" width="92" height="4" fill={ink} opacity=".12" />
            <circle cx="0" cy="28" r="7" fill="#fde68a" />
            <circle cx="54" cy="11" r="8" fill="#fde68a" />
            <circle cx="108" cy="28" r="7" fill="#fde68a" />
            <circle cx="54" cy="66" r="9" fill="#f472b6" />
            <circle cx="28" cy="76" r="5" fill="#a78bfa" />
            <circle cx="80" cy="76" r="5" fill="#a78bfa" />
          </g>
        </>,
      );
    }
    case 'sudoku6': {
      const digits: (number | 0)[] = [3, 0, 5, 0, 1, 0, 0, 6, 0, 2, 0, 4, 1, 0, 0, 0, 6, 0, 0, 2, 0, 0, 0, 5, 6, 0, 1, 0, 3, 0, 0, 3, 0, 6, 0, 1];
      return svg(
        <g transform="rotate(-10 100 100)">
          <rect x="18" y="18" width="164" height="164" rx="20" fill={W} opacity=".96" />
          {digits.map((d, i) => {
            const r = Math.floor(i / 6);
            const c = i % 6;
            const x = 28 + c * 24.5;
            const y = 28 + r * 24.5;
            const hi = r === 2 && c === 3;
            return (
              <g key={i}>
                <rect x={x} y={y} width="22" height="22" rx="5" fill={hi ? '#fbbf24' : ink} opacity={hi ? 1 : (Math.floor(r / 2) + Math.floor(c / 3)) % 2 ? 0.1 : 0.05} />
                {(d || hi) && (
                  <text x={x + 11} y={y + 16.5} fontSize="15" fontWeight="800" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fill={hi ? W : ink} opacity={hi ? 1 : 0.85}>
                    {hi ? 4 : d}
                  </text>
                )}
              </g>
            );
          })}
          <path d="M101.5 26v148M26 76.5h148M26 125.5h148" stroke={ink} strokeWidth="2.4" opacity=".45" strokeLinecap="round" />
        </g>,
      );
    }
    case 'wordladder': {
      const tiles = [
        ['C', 'A', 'T'],
        ['C', 'O', 'T'],
        ['D', 'O', 'T'],
        ['D', 'O', 'G'],
      ];
      return svg(
        <>
          <g transform="rotate(14 100 100)" opacity=".5">
            <rect x="52" y="-6" width="9" height="220" rx="4.5" fill={W} />
            <rect x="140" y="-6" width="9" height="220" rx="4.5" fill={W} />
            {[18, 62, 106, 150, 194].map((y) => <rect key={y} x="56" y={y} width="88" height="7" rx="3.5" fill={W} />)}
          </g>
          {tiles.map((row, r) => (
            <g key={r} transform={`translate(${44 + r * 6} ${22 + r * 42}) rotate(${-6 + r * 3})`}>
              {row.map((ch, c) => {
                const changed = r > 0 && tiles[r - 1]![c] !== ch;
                return (
                  <g key={c} transform={`translate(${c * 38} 0)`}>
                    <rect width="34" height="34" rx="8" fill={changed ? '#fde68a' : W} />
                    <rect y="28" width="34" height="6" rx="3" fill={ink} opacity=".12" />
                    <text x="17" y="24.5" fontSize="20" fontWeight="800" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fill={ink}>
                      {ch}
                    </text>
                  </g>
                );
              })}
            </g>
          ))}
        </>,
      );
    }
    default:
      return svg(
        <>
          <g opacity=".9">
            <rect x="22" y="134" width="50" height="50" rx="8" fill={W} opacity=".55" />
            <rect x="75" y="112" width="50" height="72" rx="8" fill={W} />
            <rect x="128" y="146" width="50" height="38" rx="8" fill={W} opacity=".4" />
            <text x="100" y="158" fontSize="30" fontWeight="800" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fill={ink}>1</text>
            <text x="47" y="168" fontSize="22" fontWeight="800" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fill={ink} opacity=".7">2</text>
            <text x="153" y="174" fontSize="18" fontWeight="800" textAnchor="middle" fontFamily="ui-sans-serif, system-ui, sans-serif" fill={ink} opacity=".7">3</text>
          </g>
          <g transform="translate(64 14)">
            <path d="M8 6h56v26c0 17-12.5 30-28 30S8 49 8 32z" fill="#fde68a" />
            <path d="M36 6h28v26c0 17-12.5 30-28 30z" fill="#f59e0b" opacity=".45" />
            <path d="M8 14H0v8c0 9 6 15 13 16M64 14h8v8c0 9-6 15-13 16" stroke="#fde68a" strokeWidth="5" fill="none" strokeLinecap="round" />
            <rect x="30" y="60" width="12" height="16" fill="#fbbf24" />
            <rect x="20" y="74" width="32" height="10" rx="3" fill="#fde68a" />
            <path d="M36 18l3.2 6.6 7.3 1-5.3 5.1 1.3 7.2-6.5-3.4-6.5 3.4 1.3-7.2-5.3-5.1 7.3-1z" fill={W} />
          </g>
          <path d="M30 40l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM168 60l1.6 4 4 1.6-4 1.6-1.6 4-1.6-4-4-1.6 4-1.6zM160 18l1.2 3 3 1.2-3 1.2-1.2 3-1.2-3-3-1.2 3-1.2z" fill={W} opacity=".85" />
        </>,
      );
  }
}

/** Small crisp glyph (24×24, currentColor) for chips, headers and buttons. */
export function GameGlyph({ game, size = 22 }: { game: ArtKey; size?: number }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, focusable: false } as const;
  switch (game) {
    case 'queens':
      return (
        <svg {...p} fill="currentColor">
          <path d="M4 18 2.5 7.5l5 4L12 4l4.5 7.5 5-4L20 18z" />
          <rect x="4" y="19" width="16" height="2.6" rx="1.2" />
        </svg>
      );
    case 'sudoku6':
      return (
        <svg {...p} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <rect x="3" y="3" width="18" height="18" rx="3.5" />
          <path d="M12 3v18M3 9h18M3 15h18" opacity=".55" />
          <path d="M6.2 5.4h1.2v2.4M15.5 11.2c.4-.6 1.8-.6 2 .2.3.9-2 1.6-2 2.4h2.2" strokeWidth="1.4" />
        </svg>
      );
    case 'wordladder':
      return (
        <svg {...p} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M7 2.5v19M17 2.5v19" />
          <path d="M7 6.5h10M7 12h10M7 17.5h10" opacity=".7" />
        </svg>
      );
    default:
      return (
        <svg {...p} fill="currentColor">
          <path d="M6 3h12v5.5A6 6 0 0 1 12 14.5a6 6 0 0 1-6-6z" />
          <path d="M6 5H3v2a4 4 0 0 0 3.5 4M18 5h3v2a4 4 0 0 1-3.5 4" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <rect x="10.8" y="14" width="2.4" height="4" />
          <rect x="7.5" y="18" width="9" height="3" rx="1" />
        </svg>
      );
  }
}
