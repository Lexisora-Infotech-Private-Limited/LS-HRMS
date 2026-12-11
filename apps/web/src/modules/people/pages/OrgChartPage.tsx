import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { OrgChartNode } from '@lexisora/shared';
import { Avatar, ErrorBlock, Loading } from '@/components/ui';
import { Icon } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { RcEmpty } from '../recruit-ui';
import { peopleApi, peopleKeys } from '../api';
import '../org-chart.css';

type Tree = {
  byId: Map<string, OrgChartNode>;
  kids: Map<string, string[]>;
  roots: string[];
  /** Everyone below a person (direct and indirect). */
  teamSize: Map<string, number>;
  depth: Map<string, number>;
  levels: number;
};

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 1.6;
const STEP = 1.15;
/** Fit may enlarge a small chart up to this, so a few people still read large. */
const FIT_MAX = 1.5;
/** Above this many people the chart opens folded below the second level. */
const FOLD_OVER = 30;

/** Parent → children from the manager links (cycle-safe: anyone not reachable from a top becomes one). */
function buildTree(nodes: OrgChartNode[]): Tree {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.managerId) kids.set(n.managerId, [...(kids.get(n.managerId) ?? []), n.id]);
  const roots = nodes.filter((n) => !n.managerId).map((n) => n.id);
  const depth = new Map<string, number>();
  const walk = (id: string, d: number) => {
    if (depth.has(id)) return;
    depth.set(id, d);
    for (const k of kids.get(id) ?? []) walk(k, d + 1);
  };
  roots.forEach((r) => walk(r, 0));
  // Managers in a loop (A → B → A) have no top: show the first of each loop as one.
  for (const n of nodes) {
    if (depth.has(n.id)) continue;
    roots.push(n.id);
    kids.forEach((list, parent) => kids.set(parent, list.filter((k) => k !== n.id)));
    walk(n.id, 0);
  }
  const teamSize = new Map<string, number>();
  const size = (id: string): number => {
    const cached = teamSize.get(id);
    if (cached != null) return cached;
    const s = (kids.get(id) ?? []).reduce((t, k) => t + 1 + size(k), 0);
    teamSize.set(id, s);
    return s;
  };
  nodes.forEach((n) => size(n.id));
  // Bigger teams first so the tree reads from the main branches.
  kids.forEach((list) => list.sort((a, b) => (teamSize.get(b) ?? 0) - (teamSize.get(a) ?? 0) || byId.get(a)!.name.localeCompare(byId.get(b)!.name)));
  roots.sort((a, b) => (teamSize.get(b) ?? 0) - (teamSize.get(a) ?? 0));
  return { byId, kids, roots, teamSize, depth, levels: Math.max(0, ...depth.values()) + 1 };
}

const ancestorsOf = (t: Tree, id: string): string[] => {
  const out: string[] = [];
  let cur = t.byId.get(id)?.managerId ?? null;
  while (cur && !out.includes(cur)) {
    out.push(cur);
    cur = t.byId.get(cur)?.managerId ?? null;
  }
  return out;
};

const deptStyle = (dept: string | null) => ({ '--dh': dept ? hueOf(dept) : 215 }) as CSSProperties;

/** People → Org chart: a top-down tree; the top of the company is shown as the spotlight card. */
export default function OrgChartPage() {
  const q = useQuery({ queryKey: peopleKeys.orgChart, queryFn: peopleApi.orgChart });
  const tree = useMemo(() => (q.data ? buildTree(q.data) : null), [q.data]);
  const navigate = useNavigate();
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [search, setSearch] = useState('');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [revealTick, setRevealTick] = useState(0);
  const cards = useRef(new Map<string, HTMLElement>());
  const stage = useRef<HTMLDivElement>(null);

  // Open folded below the second level when the company is large.
  useEffect(() => {
    if (!tree || !q.data) return;
    if (q.data.length <= FOLD_OVER) return setFolded(new Set());
    setFolded(new Set([...tree.kids.keys()].filter((id) => (tree.depth.get(id) ?? 0) >= 1)));
  }, [tree, q.data]);

  const term = search.trim().toLowerCase();
  const hits = useMemo(() => {
    if (!tree || !term) return [] as string[];
    return [...tree.byId.values()].filter((n) => `${n.name} ${n.designation ?? ''} ${n.department ?? ''}`.toLowerCase().includes(term)).map((n) => n.id);
  }, [tree, term]);
  const hitSet = useMemo(() => new Set(hits), [hits]);

  /** Unfold the way to a person, then bring their card into view. */
  const reveal = (id: string) => {
    if (!tree) return;
    const up = ancestorsOf(tree, id);
    // Someone with no manager and no team sits under the CEO: unfold that too.
    if (!tree.byId.get(id)?.managerId && !tree.kids.get(id)?.length && tree.roots[0] && tree.roots[0] !== id) up.push(tree.roots[0]);
    setFolded((f) => {
      const n = new Set(f);
      up.forEach((a) => n.delete(a));
      return n;
    });
    setFocusId(id);
    setRevealTick((t) => t + 1);
  };
  // After the unfold has rendered, scroll the card to the middle of the canvas.
  useEffect(() => {
    if (!focusId || !revealTick) return;
    const t = window.setTimeout(() => cards.current.get(focusId)?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }), 60);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealTick]);

  // The canvas takes the rest of the window's height.
  const [stageH, setStageH] = useState(480);
  useLayoutEffect(() => {
    const size = () => {
      const el = stage.current;
      if (el) setStageH(Math.max(360, Math.floor(window.innerHeight - el.getBoundingClientRect().top - 20)));
    };
    size();
    window.addEventListener('resize', size);
    return () => window.removeEventListener('resize', size);
  }, [tree]);

  // Fit to screen: scale the whole chart to the canvas (never above 100%), so a small company needs no scrolling.
  const [fit, setFit] = useState(true);
  const treeEl = useRef<HTMLDivElement>(null);
  const fitNow = useCallback(() => {
    const el = stage.current;
    const t = treeEl.current;
    if (!el || !t) return;
    const prev = t.style.zoom;
    t.style.zoom = '1';
    const w = t.offsetWidth;
    const h = t.offsetHeight;
    t.style.zoom = prev;
    if (!w || !h) return;
    const z = Math.max(MIN_ZOOM, Math.min(FIT_MAX, (el.clientWidth - 4) / w, (el.clientHeight - 4) / h));
    setZoom(Math.floor(z * 100) / 100);
  }, []);
  useLayoutEffect(() => {
    if (fit) fitNow();
  }, [fit, fitNow, tree, folded, stageH]);
  useEffect(() => {
    const el = stage.current;
    if (!el || !fit) return;
    const ro = new ResizeObserver(() => fitNow());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, fitNow, tree]);

  useEffect(() => {
    if (hits[0]) reveal(hits[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hits]);

  // Drag the empty canvas to pan.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input')) return;
    const el = stage.current;
    if (!el) return;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const el = stage.current;
    if (!d || !el) return;
    el.scrollLeft = d.left - (e.clientX - d.x);
    el.scrollTop = d.top - (e.clientY - d.y);
  };
  const onUp = () => {
    drag.current = null;
    stage.current?.classList.remove('dragging');
  };

  const zoomBy = (f: number) => {
    setFit(false);
    setZoom((z) => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * f)) * 100) / 100);
  };
  const toggle = (id: string) =>
    setFolded((f) => {
      const n = new Set(f);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  if (q.error) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  if (q.isLoading || !tree) return <Loading />;

  const people = tree.byId.size;
  const depts = new Set([...tree.byId.values()].map((n) => n.department).filter(Boolean) as string[]);
  const me = [...tree.byId.values()].find((n) => n.isMe);
  // The spotlight is the top of the biggest tree (the CEO). Other tops with a team stay as plain tree tops;
  // people with no manager and no team hang under the CEO, so everyone sits in the one tree.
  const spotId = (tree.teamSize.get(tree.roots[0] ?? '') ?? 0) > 0 ? tree.roots[0]! : null;
  const treeRoots = tree.roots.filter((r) => r === spotId || (tree.teamSize.get(r) ?? 0) > 0);
  const unlinked = spotId ? tree.roots.filter((r) => !treeRoots.includes(r)) : [];
  const shownRoots = spotId ? treeRoots : tree.roots;
  const kidsOf = (id: string) => [...(tree.kids.get(id) ?? []), ...(id === spotId ? unlinked : [])];

  const renderNode = (id: string, asCard = false): JSX.Element => {
    const n = tree.byId.get(id)!;
    const kids = kidsOf(id);
    const top = id === spotId;
    const closed = folded.has(id);
    const team = (tree.teamSize.get(id) ?? 0) + (top ? unlinked.length : 0);
    const cls = ['oc-card', top ? 'spot' : '', n.isMe ? 'me' : '', hitSet.has(id) ? 'hit' : '', focusId === id ? 'focus' : '', n.canOpen ? 'can-open' : ''].filter(Boolean).join(' ');
    const body = (
      <>
        <Avatar name={n.name} photoFileId={n.photoFileId} size={top ? 52 : 34} employeeId={n.id} />
        <span className="oc-text">
          <b className="oc-name">
            {n.name}
            {n.isMe && <span className="oc-you">You</span>}
          </b>
          <span className="oc-role">{n.designation ?? '—'}</span>
          {top ? (
            <span className="oc-meta">{kids.length} direct · {team} in team</span>
          ) : (
            n.department && <span className="oc-dept">{n.department}</span>
          )}
        </span>
      </>
    );
    const card = (
        <div key={id} className="oc-node" ref={(el) => (el ? cards.current.set(id, el) : cards.current.delete(id))}>
          {n.canOpen ? (
            <button type="button" className={cls} style={deptStyle(n.department)} onClick={() => navigate(n.isMe ? '/me' : `/employees/${id}`)} title={`Open ${n.name}'s profile`}>
              {body}
            </button>
          ) : (
            <div className={cls} style={deptStyle(n.department)}>{body}</div>
          )}
          {kids.length > 0 && (
            <button type="button" className={`oc-fold${closed ? ' closed' : ''}`} onClick={() => toggle(id)} aria-expanded={!closed} aria-label={`${closed ? 'Show' : 'Hide'} ${n.name}'s team`}>
              {closed ? (
                <>
                  <Icon name="plus" size={11} />
                  {team}
                </>
              ) : (
                <Icon name="chevronDown" size={12} />
              )}
            </button>
          )}
        </div>
    );
    if (asCard) return card;
    // People with no team of their own stack in one column (keeps a wide team narrow); sub-teams spread side by side.
    const leaves = kids.filter((k) => !(tree.kids.get(k)?.length));
    const stack = leaves.length >= 2;
    const branches = stack ? kids.filter((k) => !leaves.includes(k)) : kids;
    return (
      <li key={id}>
        {card}
        {kids.length > 0 && !closed && (
          <ul style={{ '--lh': n.department ? hueOf(n.department) : 215 } as CSSProperties}>
            {branches.map((k) => renderNode(k))}
            {stack && (
              <li className="oc-stack-li">
                <div className="oc-stack">{leaves.map((k) => renderNode(k, true))}</div>
              </li>
            )}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div data-screen-label="Org chart" className="rc-page oc-page">
      <section className="pcard oc-card-wrap">
        <div className="oc-toolbar">
          <h1 className="oc-title">
            Org chart <span>{people} people</span>
          </h1>
          <label className="oc-search">
            <Icon name="search" size={14} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a person, role or department" aria-label="Find a person" />
            {term && <span className="oc-count">{hits.length ? `${hits.indexOf(focusId ?? '') + 1 || 1} of ${hits.length}` : 'No match'}</span>}
          </label>
          {hits.length > 1 && (
            <button
              type="button"
              className="oc-btn"
              onClick={() => {
                const i = hits.indexOf(focusId ?? '');
                reveal(hits[(i + 1) % hits.length]!);
              }}
            >
              Next match
            </button>
          )}
          <span className="oc-gap" />
          {me && (
            <button type="button" className="oc-btn" onClick={() => reveal(me.id)}>
              <Icon name="user" size={14} />
              Show me
            </button>
          )}
          <button type="button" className="oc-btn" onClick={() => setFolded(new Set())}>Expand all</button>
          <button type="button" className="oc-btn" onClick={() => setFolded(new Set(tree.roots.flatMap((r) => tree.kids.get(r) ?? []).filter((id) => tree.kids.has(id))))}>Collapse</button>
          <div className="oc-zoom" role="group" aria-label="Zoom">
            <button type="button" aria-label="Zoom out" disabled={zoom <= MIN_ZOOM} onClick={() => zoomBy(1 / STEP)}>−</button>
            <span className="oc-zoom-val" aria-live="polite">{Math.round(zoom * 100)}%</span>
            <button type="button" aria-label="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => zoomBy(STEP)}>+</button>
            <button type="button" className={`oc-zoom-fit${fit ? ' on' : ''}`} aria-pressed={fit} onClick={() => (fit ? fitNow() : setFit(true))} title="Fit the whole chart on screen">
              Fit
            </button>
          </div>
        </div>

        {!!depts.size && (
          <div className="oc-legend">
            {[...depts].sort().map((d) => (
              <span key={d} style={deptStyle(d)}>
                <i />
                {d}
              </span>
            ))}
          </div>
        )}

        {people ? (
          <div ref={stage} className="oc-stage" style={{ height: stageH }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
            <div ref={treeEl} className="oc-tree" style={{ zoom } as CSSProperties}>
              <ul>{shownRoots.map((r) => renderNode(r))}</ul>
            </div>
          </div>
        ) : (
          <RcEmpty icon="users" title="No one on the chart yet.">Add employees and set each one's reporting manager.</RcEmpty>
        )}
      </section>
    </div>
  );
}
