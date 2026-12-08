import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  formatGameClock,
  GAME_INFO,
  GAME_KEYS,
  GAME_MAX_HINTS,
  GAME_REVEAL_AFTER_SEC,
  isLadderWord,
  oneLetterApart,
  type GameAnswer,
  type GameHint,
  type GameKey,
  type GameResult,
  type GameStart,
  type LadderBoardView,
  type LeaderboardResponse,
  type QueensBoardView,
  type SudokuBoardView,
  type WellnessTile,
} from '@lexisora/shared';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, PillTabs, SectionHead, StatTiles, WorkHero } from '@/components/premium';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { hubApi, hubKeys } from '../api-b';
import '../workplace.css';
import '../hub.css';
import { GAME_THEME, GameArt, GameGlyph, themeVars, type ArtKey } from './gameArt';
import './wellness.css';

type Solve = (solution: unknown, moves: number) => void;
/** Hints come from the server (it holds the solution and counts them); `answer` arrives only once the game is over. */
type Controls = { hintsLeft: number; requestHint: (state: unknown, selected?: [number, number]) => Promise<GameHint | null>; locked: boolean; answer: GameAnswer | null; onSolve: Solve };

/** Escape key → callback (skipped while `enabled` is false, e.g. when a dialog owns Escape). */
function useEscape(onEscape: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onEscape();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onEscape, enabled]);
}

/** Wellness games — GEN.wellness tiles, game screens and the weekly leaderboard (spec §10). */
export default function WellnessPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get('game');
  const open = (g: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      g ? n.set('game', g) : n.delete('game');
      return n;
    });
  const today = useQuery({ queryKey: hubKeys.wellnessToday, queryFn: hubApi.wellnessToday });
  const settings = useQuery({ queryKey: hubKeys.wellnessSettings, queryFn: hubApi.wellnessSettings });
  const [editSettings, setEditSettings] = useState(false);

  if (view === 'leaderboard') return <LeaderboardView onBack={() => open(null)} />;
  if (view && (GAME_KEYS as readonly string[]).includes(view)) return <GameScreen key={view} game={view as GameKey} onBack={() => open(null)} onLeaderboard={() => open('leaderboard')} />;

  const t = today.data;
  const games = t ? t.tiles.filter((x) => x.key !== 'leaderboard') : [];
  const solved = games.filter((x) => x.state === 'SOLVED').length;
  const played = games.filter((x) => x.state === 'SOLVED' || x.state === 'REVEALED').length;
  const todayPts = games.reduce((s, x) => s + (x.points ?? 0), 0);
  return (
    <div data-screen-label="Wellness games" className="stack wg2" style={{ gap: 20 }}>
      <WorkHero
        icon="heart"
        title="Wellness games"
        sub="Short daily puzzles for a five-minute break. A new set unlocks every morning."
        kicker={
          <>
            <Icon name="sun" size={13} />
            {t ? t.dateLabel : 'Daily brain breaks'}
          </>
        }
        actions={
          <>
            <button className="btn btn-secondary" onClick={() => open('leaderboard')}>
              <Icon name="trophy" size={16} />
              Leaderboard
            </button>
            {settings.data?.canManage && (
              <button className="btn btn-secondary" onClick={() => setEditSettings(true)}>
                <Icon name="settings" size={16} />
                Settings
              </button>
            )}
          </>
        }
      />
      {today.isLoading ? (
        <Loading />
      ) : today.error ? (
        <ErrorBlock error={today.error} retry={() => void today.refetch()} />
      ) : t ? (
        <>
          <StatTiles
            items={[
              { icon: 'activity', tone: 'amber', label: 'Streak', value: <span className="tnum">{t.streak}<small className="wg2-of"> {t.streak === 1 ? 'day' : 'days'}</small></span>, sub: t.streak > 0 ? 'Keep it going — play today' : 'Start a streak today' },
              { icon: 'star', tone: 'violet', label: 'Points this week', value: <span className="tnum">{t.weekPoints}</span>, sub: todayPts ? `+${todayPts} pts today` : 'Faster solves score more' },
              { icon: 'checkCircle', tone: 'green', label: 'Solved today', value: <span className="tnum">{solved}<small className="wg2-of"> / {games.length}</small></span>, sub: games.length && played === games.length ? 'All done for today' : `${games.length - played} still to play` },
              { icon: 'clock', tone: 'blue', label: 'Next set', value: <span className="wg2-next-val">{t.nextUnlockLabel}</span>, sub: 'New puzzles every morning' },
            ]}
          />
          {t.tiles.length <= 1 ? (
            <div className="pcard wg2-empty">
              <span className="wg2-empty-art" style={themeVars('queens')}><GameArt game="queens" size={120} /></span>
              <b>Wellness games are switched off</b>
              <span>Your organisation has not enabled any daily games yet.</span>
            </div>
          ) : (
            <>
              <div className="wg2-grid">
                {t.tiles.map((tile) => <GameCard key={tile.key} tile={tile} onOpen={() => open(tile.key)} />)}
              </div>
              <div className="wk-hint">
                <Icon name="sparkle" size={15} />
                <span>Each puzzle is the same for everyone today. Hints cost 3 points (up to {GAME_MAX_HINTS}); reveal unlocks after 10 minutes and scores 0, but your streak still counts.</span>
              </div>
            </>
          )}
        </>
      ) : null}
      {editSettings && settings.data && <SettingsModal value={settings.data} onClose={() => setEditSettings(false)} />}
    </div>
  );
}

const STATE_LABEL: Record<WellnessTile['state'], { label: string; icon: IconName } | null> = {
  NEW: { label: 'New today', icon: 'sparkle' },
  STARTED: { label: 'In progress', icon: 'hourglass' },
  SOLVED: { label: 'Solved', icon: 'check' },
  REVEALED: { label: 'Revealed', icon: 'eye' },
  BOARD: null,
};

function GameCard({ tile, onOpen }: { tile: WellnessTile; onOpen: () => void }) {
  const k = tile.key as ArtKey;
  const st = STATE_LABEL[tile.state];
  const isBoard = tile.key === 'leaderboard';
  return (
    <article className={`wg2-card s-${tile.state.toLowerCase()}`} style={themeVars(k)}>
      <div className="wg2-card-art" aria-hidden="true">
        <GameArt game={k} size={230} />
      </div>
      <div className="wg2-card-top">
        <span className="wg2-card-ic" aria-hidden="true"><GameGlyph game={k} size={22} /></span>
        <span className="wg2-card-kicker">{tile.kicker}</span>
        {st && (
          <span className="wg2-badge">
            <Icon name={st.icon} size={12} />
            {st.label}
          </span>
        )}
      </div>
      <div className="wg2-card-body">
        <span className="wg2-card-cat">{GAME_THEME[k].label}</span>
        <h3>{tile.title}</h3>
        <p>{tile.sub}</p>
      </div>
      <div className="wg2-card-foot">
        <button type="button" className="wg2-play" onClick={onOpen}>
          <Icon name={isBoard ? 'trophy' : tile.state === 'SOLVED' || tile.state === 'REVEALED' ? 'eye' : 'play'} size={15} />
          {tile.cta}
          <Icon name="arrowRight" size={14} />
        </button>
        {(tile.points != null || tile.elapsedSec != null) && (
          <span className="wg2-card-res">
            {tile.points != null && <b>+{tile.points} pts</b>}
            {tile.elapsedSec != null && (
              <span>
                <Icon name="clock" size={12} />
                {formatGameClock(tile.elapsedSec)}
              </span>
            )}
          </span>
        )}
      </div>
    </article>
  );
}

/** Coloured stage header shared by the game and leaderboard screens. */
function StageHead({ art, kicker, title, sub, onBack, end }: { art: ArtKey; kicker: ReactNode; title: ReactNode; sub?: ReactNode; onBack: () => void; end?: ReactNode }) {
  return (
    <section className="wg2-stage" style={themeVars(art)}>
      <div className="wg2-stage-art" aria-hidden="true"><GameArt game={art} size={260} /></div>
      <div className="wg2-stage-bar">
        <button type="button" className="wg2-back" onClick={onBack}>
          <Icon name="arrowLeft" size={15} />
          <span>Wellness games</span>
        </button>
        {end && <div className="wg2-stage-end">{end}</div>}
      </div>
      <div className="wg2-stage-main">
        <span className="wg2-stage-ic" aria-hidden="true"><GameGlyph game={art} size={30} /></span>
        <div className="wg2-stage-text">
          <span className="wg2-stage-kicker">{kicker}</span>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
      </div>
    </section>
  );
}

// ── Game screen ──────────────────────────────────────────────────────────

function useClock(start: GameStart | undefined, stopAt: number | null): number {
  const offset = useRef(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (start) offset.current = Date.parse(start.serverNow) - Date.now();
  }, [start]);
  useEffect(() => {
    if (stopAt !== null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [stopAt]);
  if (!start) return 0;
  if (stopAt !== null) return stopAt;
  return Math.max(0, Math.floor((now + offset.current - Date.parse(start.startedAt)) / 1000));
}

function GameScreen({ game, onBack, onLeaderboard }: { game: GameKey; onBack: () => void; onLeaderboard: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const info = GAME_INFO[game];
  const start = useQuery({ queryKey: [...hubKeys.wellness, 'start', game], queryFn: () => hubApi.startGame(game), staleTime: Infinity, gcTime: 0, retry: false });
  const [result, setResult] = useState<GameResult | null>(null);
  const [hintsTaken, setHintsTaken] = useState<number | null>(null);
  const hintsUsed = hintsTaken ?? start.data?.hintsUsed ?? 0;
  const [busy, setBusy] = useState(false);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const done = result ?? start.data?.result ?? null;
  const elapsed = useClock(start.data, done ? done.elapsedSec : null);
  // Escape leaves a finished (or failed-to-load) game; an in-progress board is never thrown away by a stray key.
  useEscape(onBack, !confirmReveal && (!!done || !!start.error));

  async function submit(solution: unknown, moves: number, revealed: boolean) {
    if (!start.data || busy) return;
    setBusy(true);
    try {
      const r = await hubApi.completeGame(game, { startToken: start.data.startToken, solution: revealed ? null : solution, moves, revealed });
      setResult(r);
      void start.refetch(); // the finished session now carries the answer
      toast(revealed ? 'Solution revealed · 0 pts' : `Solved in ${formatGameClock(r.elapsedSec)} · +${r.points} pts`);
      void qc.invalidateQueries({ queryKey: hubKeys.wellnessToday });
      void qc.invalidateQueries({ queryKey: [...hubKeys.wellness, 'board'] });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  const controls: Controls = {
    hintsLeft: GAME_MAX_HINTS - hintsUsed,
    requestHint: async (state, selected) => {
      if (!start.data || hintsUsed >= GAME_MAX_HINTS || done || busy) return null;
      setBusy(true);
      try {
        const h = await hubApi.gameHint(game, { startToken: start.data.startToken, state, selected });
        setHintsTaken(h.hintsUsed);
        return h;
      } catch (e) {
        toastError(e);
        return null;
      } finally {
        setBusy(false);
      }
    },
    locked: !!done || busy,
    answer: done ? (start.data?.answer ?? null) : null,
    onSolve: (solution, moves) => void submit(solution, moves, false),
  };
  const revealIn = GAME_REVEAL_AFTER_SEC - elapsed;
  const hintsLeft = Math.max(0, GAME_MAX_HINTS - hintsUsed);

  return (
    <div data-screen-label={`Wellness · ${info.title}`} className="stack wg2" style={{ gap: 18, ...themeVars(game) }}>
      <StageHead
        art={game}
        kicker={
          <>
            <Icon name="clock" size={12} />
            {info.kicker}
          </>
        }
        title={info.title}
        sub={info.sub}
        onBack={onBack}
        end={
          <>
            {start.data && (
              <span className={`wg2-status${done ? (done.revealed ? ' is-rev' : ' is-done') : ''}`}>
                <span className="wg2-status-dot" />
                {done ? (done.revealed ? 'Revealed' : 'Solved') : busy ? 'Checking…' : 'In play'}
              </span>
            )}
            <button type="button" className="wg2-glass-btn" onClick={onLeaderboard}>
              <Icon name="trophy" size={15} />
              <span>Leaderboard</span>
            </button>
          </>
        }
      />
      {start.isLoading ? (
        <Loading />
      ) : start.error ? (
        <ErrorBlock error={start.error} retry={() => void start.refetch()} />
      ) : start.data ? (
        <div className="wg2-play-grid">
          <div className={`pcard wg2-board${done ? ' is-done' : ''}`}>
            {game === 'queens' && start.data.queens && <QueensBoard p={start.data.queens} c={controls} />}
            {game === 'sudoku6' && start.data.sudoku && <SudokuBoard p={start.data.sudoku} c={controls} />}
            {game === 'wordladder' && start.data.ladder && <LadderBoard p={start.data.ladder} c={controls} />}
          </div>
          <div className="wg2-side">
            <div className="pcard wg2-clock-card">
              <div className="wg2-side-k">
                <Icon name={done ? 'checkCircle' : 'clock'} size={14} />
                {done ? 'Final time' : 'Time'}
              </div>
              <div className="wg2-clock" aria-live="off">{formatGameClock(elapsed)}</div>
              <div className="wg2-clock-meta">
                <span>
                  <Icon name="calendar" size={13} />
                  Puzzle for {start.data.puzzleDate.split('-').reverse().join('-')}
                </span>
                <span className="wg2-hints" title={`${hintsLeft} hint${hintsLeft === 1 ? '' : 's'} left`}>
                  {Array.from({ length: GAME_MAX_HINTS }, (_, i) => <i key={i} className={i < hintsLeft ? 'on' : ''} />)}
                  hints left {hintsLeft}
                </span>
              </div>
            </div>
            {done ? (
              <div className={`wg2-result${done.revealed ? ' is-rev' : ''}`}>
                <div className="wg2-result-art" aria-hidden="true"><GameArt game="leaderboard" size={150} /></div>
                <div className="wg2-side-k">{done.revealed ? 'Revealed' : 'Solved'}</div>
                <div className="wg2-result-pts">{done.revealed ? '0 pts' : `+${done.points} pts`}</div>
                <p>
                  {done.revealed ? 'The solution is shown on the board. Try again tomorrow.' : `Solved in ${formatGameClock(done.elapsedSec)}${done.hintsUsed ? ` with ${done.hintsUsed} hint${done.hintsUsed > 1 ? 's' : ''}` : ''}.`}
                  {` You are #${done.rank} of ${done.players} today.`}
                </p>
                <div className="wg2-result-rank">
                  <span>
                    <b>#{done.rank}</b> rank today
                  </span>
                  <span>
                    <b>{done.players}</b> {done.players === 1 ? 'player' : 'players'}
                  </span>
                </div>
                <div className="wg2-result-acts">
                  <button className="wg2-btn-light" onClick={onBack}>
                    <Icon name="grid" size={15} />
                    More games
                  </button>
                  <button className="wg2-btn-glass" onClick={onLeaderboard}>
                    <Icon name="trophy" size={15} />
                    Leaderboard
                  </button>
                </div>
              </div>
            ) : (
              <div className="pcard wg2-stuck">
                <div className="wg2-side-k">
                  <Icon name="lifebuoy" size={14} />
                  Stuck?
                </div>
                <p>A hint costs 3 points (up to {GAME_MAX_HINTS}). Reveal unlocks after 10 minutes and scores 0.</p>
                <div className="wg2-reveal-bar" aria-hidden="true">
                  <span style={{ width: `${Math.min(100, (elapsed / GAME_REVEAL_AFTER_SEC) * 100)}%` }} />
                </div>
                <button className="btn btn-secondary wg2-reveal" disabled={revealIn > 0 || busy} onClick={() => setConfirmReveal(true)}>
                  <Icon name={revealIn > 0 ? 'lock' : 'eye'} size={15} />
                  {revealIn > 0 ? `Reveal in ${formatGameClock(revealIn)}` : 'Reveal'}
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}
      {confirmReveal && (
        <ConfirmDialog
          title={<DialogTitle icon="eye">Reveal the solution?</DialogTitle>}
          body="You score 0 points for today's puzzle. Your streak still counts."
          confirmLabel="Reveal"
          onConfirm={() => { setConfirmReveal(false); void submit(null, 0, true); }}
          onClose={() => setConfirmReveal(false)}
        />
      )}
    </div>
  );
}

function Toolbar({ c, onUndo, onClear, onHint, canUndo, extra }: { c: Controls; onUndo: () => void; onClear: () => void; onHint: () => void; canUndo: boolean; extra?: ReactNode }) {
  return (
    <div className="wg2-tools">
      <button className="wg2-tool" disabled={c.locked || !canUndo} onClick={onUndo}>
        <Icon name="history" size={15} />
        Undo
      </button>
      <button className="wg2-tool" disabled={c.locked || !canUndo} onClick={onClear}>
        <Icon name="refresh" size={15} />
        Clear
      </button>
      <button className="wg2-tool is-hint" disabled={c.locked || c.hintsLeft <= 0} onClick={onHint}>
        <Icon name="sparkle" size={15} />
        Hint <span className="wg2-tool-n">{c.hintsLeft}</span>
      </button>
      {extra}
    </div>
  );
}

function RuleNote({ children }: { children: ReactNode }) {
  return (
    <div className="wg2-rule">
      <Icon name="sparkle" size={14} />
      <span>{children}</span>
    </div>
  );
}

// ── Queens ───────────────────────────────────────────────────────────────

const REGION_COLORS = ['#f4c7a1', '#b9d7f0', '#c9e4b4', '#f2b8c6', '#e0cdf3', '#f7e19c', '#b6e3dd', '#d9d4c7', '#f0a9a0', '#a9c1f0', '#d6eaa0', '#f5cba7'];

function QueensBoard({ p, c }: { p: QueensBoardView; c: Controls }) {
  const n = p.n;
  const empty = () => Array.from({ length: n }, () => Array<number>(n).fill(0));
  const [cells, setCells] = useState<number[][]>(empty);
  const [history, setHistory] = useState<number[][][]>([]);
  const [hinted, setHinted] = useState<Set<string>>(new Set());
  const lastSent = useRef('');
  const solution = c.answer?.queens;
  const board = solution ? Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, col) => (solution[r] === col ? 2 : 0))) : cells;

  const conflicts = useMemo(() => {
    const qs: [number, number][] = [];
    board.forEach((row, r) => row.forEach((v, col) => v === 2 && qs.push([r, col])));
    const bad = new Set<string>();
    for (let i = 0; i < qs.length; i++)
      for (let j = i + 1; j < qs.length; j++) {
        const [r1, c1] = qs[i]!;
        const [r2, c2] = qs[j]!;
        if (r1 === r2 || c1 === c2 || p.regions[r1]![c1] === p.regions[r2]![c2] || (Math.abs(r1 - r2) <= 1 && Math.abs(c1 - c2) <= 1)) {
          bad.add(`${r1}:${c1}`);
          bad.add(`${r2}:${c2}`);
        }
      }
    return { bad, count: qs.length };
  }, [board, p.regions]);

  useEffect(() => {
    if (c.locked || conflicts.count !== n || conflicts.bad.size) return;
    const cols = cells.map((row) => row.indexOf(2));
    const sig = cols.join(',');
    if (sig === lastSent.current) return; // a rejected board is not resent until it changes
    lastSent.current = sig;
    c.onSolve(cols, history.length);
  }, [cells, conflicts, n, c, history.length]);

  const commit = (next: number[][]) => {
    setHistory((h) => [...h, cells]);
    setCells(next);
  };
  const tap = (r: number, col: number) => {
    if (c.locked || hinted.has(`${r}:${col}`)) return;
    const next = cells.map((row) => [...row]);
    next[r]![col] = (next[r]![col]! + 1) % 3; // empty → × → queen → empty
    commit(next);
  };
  const hint = async () => {
    const h = await c.requestHint(cells);
    if (h?.game !== 'queens') return;
    const { row: r, col } = h;
    const next = cells.map((row) => row.map((v) => v));
    for (let x = 0; x < n; x++) if (next[r]![x] === 2) next[r]![x] = 0;
    for (let y = 0; y < n; y++) if (next[y]![col] === 2) next[y]![col] = 0;
    next[r]![col] = 2;
    setHinted((h) => new Set(h).add(`${r}:${col}`));
    commit(next);
  };

  return (
    <div className="wg2-board-in">
      <div className="wg2-board-meta">
        <span>
          <GameGlyph game="queens" size={14} />
          <b>{conflicts.count}</b> / {n} queens
        </span>
        {conflicts.bad.size > 0 && <span className="wg2-warn"><Icon name="alert" size={13} /> Queens clash</span>}
      </div>
      <div className="wp-queens wg2-queens" style={{ gridTemplateColumns: `repeat(${n}, 1fr)` }} role="grid" aria-label={`Queens ${n} by ${n}`}>
        {board.map((row, r) =>
          row.map((v, col) => {
            const g = p.regions[r]![col]!;
            const key = `${r}:${col}`;
            return (
              <button
                key={key}
                type="button"
                className={`${conflicts.bad.has(key) ? 'is-conflict' : ''}${hinted.has(key) ? ' is-hint' : ''}${v === 2 ? ' is-queen' : ''}`}
                style={{
                  background: REGION_COLORS[g % REGION_COLORS.length],
                  borderRight: col < n - 1 && p.regions[r]![col + 1] !== g ? '2px solid #1c1b1a' : undefined,
                  borderBottom: r < n - 1 && p.regions[r + 1]![col] !== g ? '2px solid #1c1b1a' : undefined,
                }}
                aria-label={`Row ${r + 1} column ${col + 1}${v === 2 ? ' queen' : v === 1 ? ' marked' : ''}`}
                onClick={() => tap(r, col)}
              >
                {v === 2 ? <span className="wg2-queen">♛</span> : v === 1 ? <span className="wg2-mark">×</span> : ''}
              </button>
            );
          }),
        )}
      </div>
      <RuleNote>Tap once to mark ×, twice for a queen. Queens may not touch, even diagonally.</RuleNote>
      {!solution && <Toolbar c={c} canUndo={history.length > 0} onUndo={() => { setCells(history[history.length - 1] ?? empty()); setHistory((h) => h.slice(0, -1)); }} onClear={() => commit(empty().map((row, r) => row.map((_, col) => (hinted.has(`${r}:${col}`) ? 2 : 0))))} onHint={() => void hint()} />}
    </div>
  );
}

// ── Mini Sudoku 6×6 ──────────────────────────────────────────────────────

function SudokuBoard({ p, c }: { p: SudokuBoardView; c: Controls }) {
  const [grid, setGrid] = useState<number[][]>(() => p.givens.map((r) => [...r]));
  const [history, setHistory] = useState<number[][][]>([]);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [hinted, setHinted] = useState<Set<string>>(new Set());
  const lastSent = useRef('');
  const solution = c.answer?.sudoku;
  const board = solution ?? grid;
  const fixed = (r: number, col: number) => p.givens[r]![col] !== 0 || hinted.has(`${r}:${col}`);

  const conflicts = useMemo(() => {
    const bad = new Set<string>();
    for (let r = 0; r < 6; r++)
      for (let col = 0; col < 6; col++) {
        const v = board[r]![col]!;
        if (!v) continue;
        for (let k = 0; k < 6; k++) {
          if (k !== col && board[r]![k] === v) bad.add(`${r}:${col}`);
          if (k !== r && board[k]![col] === v) bad.add(`${r}:${col}`);
        }
        const br = Math.floor(r / 2) * 2;
        const bc = Math.floor(col / 3) * 3;
        for (let y = br; y < br + 2; y++) for (let x = bc; x < bc + 3; x++) if ((y !== r || x !== col) && board[y]![x] === v) bad.add(`${r}:${col}`);
      }
    return bad;
  }, [board]);

  useEffect(() => {
    if (c.locked || conflicts.size || grid.some((row) => row.some((v) => !v))) return;
    const sig = grid.map((row) => row.join('')).join('|');
    if (sig === lastSent.current) return;
    lastSent.current = sig;
    c.onSolve(grid, history.length);
  }, [grid, conflicts, c, history.length]);

  const put = (v: number) => {
    if (!sel || c.locked) return;
    const [r, col] = sel;
    if (fixed(r, col) || grid[r]![col] === v) return;
    setHistory((h) => [...h, grid]);
    setGrid((g) => g.map((row, y) => row.map((x, xi) => (y === r && xi === col ? v : x))));
  };
  const hint = async () => {
    const h = await c.requestHint(grid, sel && !fixed(...sel) ? sel : undefined);
    if (h?.game !== 'sudoku6') return;
    const { row: r, col, value } = h;
    setHinted((s) => new Set(s).add(`${r}:${col}`));
    setHistory((hs) => [...hs, grid]);
    setGrid((g) => g.map((row, y) => row.map((x, xi) => (y === r && xi === col ? value : x))));
    setSel([r, col]);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (/^[1-6]$/.test(e.key)) put(Number(e.key));
    else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') put(0);
    else if (sel && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const [r, col] = sel;
      const d: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      const [dr, dc] = d[e.key] ?? [0, 0];
      setSel([Math.min(5, Math.max(0, r + dr)), Math.min(5, Math.max(0, col + dc))]);
    }
  };
  const filled = board.reduce((s, row) => s + row.filter(Boolean).length, 0);
  const selVal = sel ? board[sel[0]]![sel[1]]! : 0;

  return (
    <div className="wg2-board-in" onKeyDown={onKey}>
      <div className="wg2-board-meta">
        <span>
          <GameGlyph game="sudoku6" size={14} />
          <b>{filled}</b> / 36 filled
        </span>
        {conflicts.size > 0 && <span className="wg2-warn"><Icon name="alert" size={13} /> Duplicate digits</span>}
      </div>
      <div className="wp-sudoku wg2-sudoku" role="grid" aria-label="Mini Sudoku 6 by 6">
        {board.map((row, r) =>
          row.map((v, col) => {
            const key = `${r}:${col}`;
            const peer = !!sel && (sel[0] === r || sel[1] === col) && !(sel[0] === r && sel[1] === col);
            const same = !!selVal && v === selVal && !(sel && sel[0] === r && sel[1] === col);
            const cls = [fixed(r, col) ? 'is-given' : '', sel && sel[0] === r && sel[1] === col ? 'is-sel' : '', conflicts.has(key) ? 'is-conflict' : '', col === 2 ? 'box-r' : '', r === 1 || r === 3 ? 'box-b' : '', hinted.has(key) ? 'is-hint' : '', peer ? 'is-peer' : '', same ? 'is-same' : ''].filter(Boolean).join(' ');
            return (
              <button key={key} type="button" className={cls} aria-label={`Row ${r + 1} column ${col + 1}${v ? ` ${v}` : ' empty'}`} onClick={() => setSel([r, col])}>
                {v || ''}
              </button>
            );
          }),
        )}
      </div>
      {!solution && (
        <>
          <div className="wp-keypad wg2-keypad">
            {[1, 2, 3, 4, 5, 6].map((d) => <button key={d} className="wg2-key" disabled={c.locked || !sel} onClick={() => put(d)}>{d}</button>)}
            <button className="wg2-key is-erase" disabled={c.locked || !sel} onClick={() => put(0)} aria-label="Erase">
              <Icon name="x" size={15} />
              <span>Erase</span>
            </button>
          </div>
          <RuleNote>Fill every row, column and 2×3 box with 1–6. You can type digits and use the arrow keys.</RuleNote>
          <Toolbar c={c} canUndo={history.length > 0} onUndo={() => { setGrid(history[history.length - 1] ?? p.givens.map((r) => [...r])); setHistory((h) => h.slice(0, -1)); }} onClear={() => { setHistory((h) => [...h, grid]); setGrid(p.givens.map((r, y) => r.map((v, x) => (hinted.has(`${y}:${x}`) ? grid[y]![x]! : v)))); }} onHint={() => void hint()} />
        </>
      )}
    </div>
  );
}

// ── Word ladder ──────────────────────────────────────────────────────────

function LadderBoard({ p, c }: { p: LadderBoardView; c: Controls }) {
  const [words, setWords] = useState<string[]>([p.start]);
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const example = c.answer?.ladder;
  const shown = example ?? words;
  const last = words[words.length - 1]!;
  const reached = last === p.target;

  const add = (w: string) => {
    const word = w.trim().toLowerCase();
    if (word.length !== p.start.length) return setErr(`Use a ${p.start.length}-letter word`);
    if (!oneLetterApart(last, word)) return setErr(`Change exactly one letter of ${last.toUpperCase()}`);
    if (!isLadderWord(word)) return setErr(`${word.toUpperCase()} is not in the word list`);
    if (words.includes(word)) return setErr(`${word.toUpperCase()} is already in your ladder`);
    setErr(null);
    setDraft('');
    const next = [...words, word];
    setWords(next);
    if (word === p.target) c.onSolve(next, next.length - 1);
  };
  const hint = async () => {
    // The server continues from the furthest word that can still reach the target.
    const h = await c.requestHint(words);
    if (h?.game !== 'wordladder') return;
    const next = [...words.slice(0, h.keep), h.word];
    setWords(next);
    setErr(h.keep < words.length ? `Went back to ${words[h.keep - 1]!.toUpperCase()} — the later words were a dead end` : null);
    if (h.word === p.target) c.onSolve(next, next.length - 1);
  };
  const steps = words.length - 1;

  return (
    <div className="wg2-board-in">
      <div className="wg2-board-meta">
        <span>
          <GameGlyph game="wordladder" size={14} />
          {example ? <>Par <b>{p.par}</b> moves</> : <><b>{steps}</b> {steps === 1 ? 'move' : 'moves'} · par {p.par}</>}
        </span>
        <span className="wg2-ladder-goal">
          {p.start.toUpperCase()} <Icon name="arrowRight" size={12} /> {p.target.toUpperCase()}
        </span>
      </div>
      <div className="wp-ladder wg2-ladder" aria-label="Word ladder">
        {shown.map((w, i) => {
          const prev = i > 0 ? shown[i - 1]! : null;
          const isEnd = w === p.target;
          return (
            <div key={`${w}-${i}`} className={`wg2-rung${i === 0 ? ' is-start' : ''}${isEnd ? ' is-end' : ''}`}>
              <span className="wg2-rung-n">{i === 0 ? 'Start' : `${i}`}</span>
              <span className="wg2-letters" aria-label={w}>
                {[...w].map((ch, k) => <span key={k} className={`wg2-letter${prev && prev[k] !== ch ? ' ch' : ''}`}>{ch}</span>)}
              </span>
            </div>
          );
        })}
        {!example && !reached && (
          <>
            <form onSubmit={(e) => { e.preventDefault(); add(draft); }} className="wg2-ladder-form">
              <input
                className="input wg2-ladder-input"
                maxLength={p.start.length}
                value={draft}
                autoFocus
                disabled={c.locked}
                aria-label="Next word"
                placeholder={'_'.repeat(p.start.length)}
                onChange={(e) => setDraft(e.target.value.replace(/[^a-zA-Z]/g, ''))}
              />
              <button className="btn btn-primary wg2-ladder-add" type="submit" disabled={c.locked || draft.length !== p.start.length}>
                <Icon name="plus" size={15} />
                Add
              </button>
            </form>
            {err && (
              <div className="wg2-ladder-err" role="alert">
                <Icon name="alert" size={14} />
                {err}
              </div>
            )}
            <div className="wg2-rung is-target">
              <span className="wg2-rung-n">Target</span>
              <span className="wg2-letters" aria-label={p.target}>
                {[...p.target].map((ch, k) => <span key={k} className="wg2-letter">{ch}</span>)}
              </span>
            </div>
          </>
        )}
      </div>
      <RuleNote>{example ? `One shortest ladder · ${p.par} moves.` : `Par ${p.par} moves · ${words.length - 1} so far. Every step must be a real word.`}</RuleNote>
      {!example && (
        <Toolbar
          c={c}
          canUndo={words.length > 1}
          onUndo={() => { setWords((w) => (w.length > 1 ? w.slice(0, -1) : w)); setErr(null); }}
          onClear={() => { setWords([p.start]); setErr(null); }}
          onHint={() => void hint()}
        />
      )}
    </div>
  );
}

// ── Leaderboard ──────────────────────────────────────────────────────────

type LbTab = 'current' | 'last' | 'people';

function LeaderboardView({ onBack }: { onBack: () => void }) {
  const [tab, setTab] = useState<LbTab>('current');
  const week = tab === 'last' ? 'last' : 'current';
  const board = useQuery({ queryKey: hubKeys.leaderboard(week), queryFn: () => hubApi.leaderboard(week) });
  useEscape(onBack);
  const d = board.data;
  const myTeam = d?.teams.find((t) => t.mine);
  const me = d?.people.find((p) => p.mine);
  return (
    <div data-screen-label="Wellness · Team leaderboard" className="stack wg2" style={{ gap: 18 }}>
      <StageHead
        art="leaderboard"
        kicker={
          <>
            <Icon name="calendar" size={12} />
            {d ? d.label : 'Mon–Sun'}
          </>
        }
        title="Team leaderboard"
        sub={d ? `${d.label}${d.leader ? ` · ${d.leader} leads` : ''}` : 'Department scores for this week (Mon–Sun).'}
        onBack={onBack}
      />
      {d && (myTeam || me) && (
        <StatTiles
          items={[
            ...(myTeam ? [{ icon: 'users' as IconName, tone: 'blue' as const, label: 'Your team', value: <span className="tnum">{myTeam.rank ? `#${myTeam.rank}` : '—'}</span>, sub: `${myTeam.department} · ${myTeam.scorePerMember.toFixed(1)} per member` }] : []),
            ...(myTeam ? [{ icon: 'activity' as IconName, tone: 'green' as const, label: 'Team players', value: <span className="tnum">{myTeam.players}<small className="wg2-of"> / {myTeam.headcount}</small></span>, sub: `${myTeam.points} pts together` }] : []),
            ...(me ? [{ icon: 'star' as IconName, tone: 'violet' as const, label: 'You', value: <span className="tnum">#{me.rank}</span>, sub: `${me.points} pts · ${me.games} ${me.games === 1 ? 'game' : 'games'}` }] : []),
          ]}
        />
      )}
      <PillTabs<LbTab>
        label="Leaderboard"
        tabs={[
          { value: 'current', label: 'This week', icon: 'calendar' },
          { value: 'last', label: 'Last week', icon: 'history' },
          { value: 'people', label: 'Individuals', icon: 'users' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {board.isLoading ? <Loading /> : board.error ? <ErrorBlock error={board.error} retry={() => void board.refetch()} /> : d ? (tab === 'people' ? <PeopleTable data={d} /> : <TeamTable data={d} />) : null}
    </div>
  );
}

type PodiumItem = { key: string; rank: number; name: string; sub: ReactNode; value: ReactNode; mine: boolean };

function Podium({ items }: { items: PodiumItem[] }) {
  const top = items.filter((x) => x.rank >= 1 && x.rank <= 3).slice(0, 3);
  if (!top.length) return null;
  const order = [top.find((x) => x.rank === 2), top.find((x) => x.rank === 1), top.find((x) => x.rank === 3)].filter((x): x is PodiumItem => !!x);
  return (
    <div className="wg2-podium" role="list" aria-label="Top three">
      {order.map((x) => (
        <div key={x.key} role="listitem" className={`wg2-pod r${x.rank}${x.mine ? ' is-mine' : ''}`}>
          <span className="wg2-pod-ava" aria-hidden="true">
            {x.name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
            {x.rank === 1 && <span className="wg2-pod-crown"><GameGlyph game="queens" size={16} /></span>}
          </span>
          <b className="wg2-pod-name">{x.name}</b>
          <span className="wg2-pod-sub">{x.sub}</span>
          <div className="wg2-pod-step">
            <span className="wg2-pod-rank">{x.rank}</span>
            <span className="wg2-pod-val">{x.value}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function RankCell({ rank }: { rank: number | null }) {
  if (rank == null) return <span className="faint">—</span>;
  return <span className={`wg2-rank${rank <= 3 ? ` m${rank}` : ''}`}>{rank}</span>;
}

function LbEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="pcard wg2-empty">
      <span className="wg2-empty-art" style={themeVars('leaderboard')}><GameArt game="leaderboard" size={120} /></span>
      <b>No scores yet</b>
      <span>{children}</span>
    </div>
  );
}

function TeamTable({ data }: { data: LeaderboardResponse }) {
  if (!data.teams.some((t) => t.players > 0)) return <LbEmpty>No games played {data.week === 'last' ? 'last week' : 'yet this week'}.</LbEmpty>;
  const max = Math.max(...data.teams.map((t) => t.scorePerMember), 0.0001);
  return (
    <div className="pcard wg2-lb">
      <Podium items={data.teams.filter((t) => t.players > 0 && t.rank != null).map((t) => ({ key: t.departmentId, rank: t.rank!, name: t.department, sub: `${t.players} / ${t.headcount} playing`, value: <>{t.scorePerMember.toFixed(1)}<small> /member</small></>, mine: t.mine }))} />
      <SectionHead icon="users" title="All departments" count={data.teams.length} />
      <div className="ptable wk-ptable wg2-table">
        <table className="table">
          <thead><tr><th className="num">Rank</th><th>Department</th><th className="num">Players</th><th className="num">Points</th><th>Score per member</th></tr></thead>
          <tbody>
            {data.teams.map((t) => (
              <tr key={t.departmentId} className={t.mine ? 'wp-board-row is-mine' : 'wp-board-row'}>
                <td className="num"><RankCell rank={t.rank} /></td>
                <td><strong>{t.department}</strong>{t.mine && <span className="wg2-you">your team</span>}</td>
                <td className="num">{t.players} / {t.headcount}</td>
                <td className="num"><b>{t.points}</b></td>
                <td>
                  <span className="wg2-spm">
                    <span className="wg2-spm-bar"><span style={{ width: `${(t.scorePerMember / max) * 100}%` }} /></span>
                    <span className="tnum">{t.scorePerMember.toFixed(1)}</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="wk-hint">
        <Icon name="sparkle" size={15} />
        <span>Score per member = points ÷ department headcount, so small and large teams compete fairly.</span>
      </div>
    </div>
  );
}

function PeopleTable({ data }: { data: LeaderboardResponse }) {
  if (!data.people.length) return <LbEmpty>No games played yet this week.</LbEmpty>;
  return (
    <div className="pcard wg2-lb">
      <Podium items={data.people.map((p) => ({ key: p.employeeId, rank: p.rank, name: p.name, sub: p.department ?? '—', value: <>{p.points}<small> pts</small></>, mine: p.mine }))} />
      <SectionHead icon="star" title="Top players" count={Math.min(20, data.people.length)} />
      <div className="ptable wk-ptable wg2-table">
        <table className="table">
          <thead><tr><th className="num">#</th><th>Name</th><th>Department</th><th className="num">Games</th><th className="num">Points</th></tr></thead>
          <tbody>
            {data.people.slice(0, 20).map((p) => (
              <tr key={p.employeeId} className={p.mine ? 'wp-board-row is-mine' : 'wp-board-row'}>
                <td className="num"><RankCell rank={p.rank} /></td>
                <td>
                  <span className="wg2-person">
                    <span className="wg2-ava" aria-hidden="true">{p.initials}</span>
                    <span>{p.name}</span>
                    {p.mine && <span className="wg2-you">you</span>}
                  </span>
                </td>
                <td>{p.department ?? '—'}</td>
                <td className="num">{p.games}</td>
                <td className="num"><b>{p.points}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Settings (HR / Admin) ────────────────────────────────────────────────

function SettingsModal({ value, onClose }: { value: { enabledGames: GameKey[]; unlockTime: string; breakOnly: boolean }; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [games, setGames] = useState<GameKey[]>(value.enabledGames);
  const [unlock, setUnlock] = useState(value.unlockTime);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await hubApi.updateWellnessSettings({ enabledGames: games, unlockTime: unlock });
      toast('Wellness settings saved');
      await qc.invalidateQueries({ queryKey: hubKeys.wellness });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={<DialogTitle icon="settings">Wellness settings</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
            <Icon name="check" size={15} />
            Save
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="field">
          <label>Games</label>
          <div className="wg2-opts">
            {GAME_KEYS.map((g) => {
              const on = games.includes(g);
              return (
                <label key={g} className={`wg2-opt${on ? ' on' : ''}`} style={themeVars(g)}>
                  <input type="checkbox" checked={on} onChange={(e) => setGames((x) => (e.target.checked ? [...x, g] : x.filter((y) => y !== g)))} />
                  <span className="wg2-opt-ic" aria-hidden="true"><GameGlyph game={g} size={18} /></span>
                  <span className="wg2-opt-text">
                    <b>{GAME_INFO[g].title}</b>
                    <span>{GAME_INFO[g].kicker}</span>
                  </span>
                  <span className="wg2-opt-check" aria-hidden="true">{on && <Icon name="check" size={13} />}</span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="field"><label htmlFor="w-unlock">New set unlocks at (IST)</label><input id="w-unlock" className="input" type="time" style={{ width: 140 }} value={unlock} onChange={(e) => setUnlock(e.target.value)} /></div>
        <label className="row" style={{ gap: 8, alignItems: 'center', fontSize: 14, opacity: 0.6 }}>
          <input type="checkbox" disabled checked={value.breakOnly} /> Playable only when on break or not punched in
        </label>
        <div className="wk-hint">
          <Icon name="alert" size={15} />
          <span>Break-only play needs live break status from the desktop tracker and is not available yet.</span>
        </div>
      </div>
      {err && <div className="field-error" role="alert">{err}</div>}
    </Modal>
  );
}
