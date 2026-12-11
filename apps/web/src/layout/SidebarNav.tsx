import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { NavGroup, NavItem } from '@lexisora/shared';
import { Icon, NAV_ICONS } from '@/components/icons';

type Hit = { it: NavItem; at: number; len: number };
type HitGroup = { group: string; hits: Hit[]; whole: boolean };

/** Where `q` starts a word in `s` (-1 if nowhere). */
function wordAt(s: string, q: string): number {
  const l = s.toLowerCase();
  for (let k = 0; k < l.length; k++) {
    if ((k === 0 || !/[a-z0-9]/.test(l[k - 1]!)) && l.startsWith(q, k)) return k;
  }
  return -1;
}

/**
 * Menu search. One or two letters match the start of a word ("t" finds Time off, Task board);
 * three or more also match inside a name ("slip" finds My payslips) or start a section name
 * ("fin" lists every Finance page). Below three letters a section name never matches, so "t"
 * doesn't pull in Time pages that have no "t" word. No fuzzy matching: a typo finds nothing.
 */
export function searchNav(groups: NavGroup[], raw: string): HitGroup[] {
  const q = raw.trim().toLowerCase();
  if (!q) return [];
  return groups
    .map((g) => {
      const whole = q.length >= 3 && wordAt(g.group, q) === 0;
      const hits: Hit[] = [];
      for (const it of g.items) {
        let at = wordAt(it.label, q);
        if (at < 0 && q.length >= 3) at = it.label.toLowerCase().indexOf(q);
        if (at >= 0 || whole) hits.push({ it, at, len: q.length });
      }
      return { group: g.group, hits, whole };
    })
    .filter((g) => g.hits.length);
}

/** One icon per menu section, shown in front of its name. */
const SECTION_ICONS: Record<string, string> = {
  Home: 'home',
  Time: 'clock',
  Work: 'briefcase',
  People: 'users',
  Finance: 'wallet',
  Workplace: 'building',
  Admin: 'shield',
  SaaS: 'globe',
};
const SectionIcon = ({ group, size }: { group: string; size: number }) => (
  <Icon name={SECTION_ICONS[group] ?? 'layers'} size={size} className="nav-sec-ic" />
);

const isActivePath =(path: string, at: string) => at === path || at.startsWith(`${path}/`);

function Marked({ h }: { h: Hit }) {
  if (h.at < 0) return <>{h.it.label}</>;
  const s = h.it.label;
  return (
    <>
      {s.slice(0, h.at)}
      <mark>{s.slice(h.at, h.at + h.len)}</mark>
      {s.slice(h.at + h.len)}
    </>
  );
}

/**
 * Sidebar menu: a search box under the brand, then the sections as an accordion. One section is
 * open at a time, and the section of the page you're on opens by itself, so the menu stays short.
 * Typing filters every section at once; Enter opens the first match, Escape clears, "/" jumps in.
 */
export function SidebarNav({ groups, badges, onNavigate }: { groups: NavGroup[]; badges: Record<string, number | undefined>; onNavigate: () => void }) {
  const loc = useLocation();
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const current = groups.find((g) => g.items.some((i) => isActivePath(i.path, loc.pathname)))?.group ?? null;
  const [open, setOpen] = useState<string | null>(current ?? groups[0]?.group ?? null);
  const results = useMemo(() => searchNav(groups, q), [groups, q]);
  const found = results.reduce((s, g) => s + g.hits.length, 0);

  // Going to a page opens its section (pages outside the menu, like My profile, leave it as it is).
  useEffect(() => {
    if (current) setOpen(current);
  }, [current]);

  // "/" jumps to the search from anywhere, unless you're already typing somewhere.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const picked = () => {
    setQ('');
    onNavigate();
  };

  const link = (it: NavItem, label: ReactNode) => (
    <NavLink key={it.id} to={it.path} onClick={picked} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
      <span className="nav-label">
        <Icon name={NAV_ICONS[it.id] ?? 'dot'} size={16} />
        <span>{label}</span>
      </span>
      {!!badges[it.id] && <span className="nav-badge tnum">{badges[it.id]}</span>}
    </NavLink>
  );

  return (
    <>
      <div className="nav-search" role="search">
        <label className="nav-search-box">
          <Icon name="search" size={15} />
          <input
            ref={input}
            type="text"
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search menu"
            aria-label="Search the menu"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setQ('');
              }
              if (e.key === 'Enter' && results[0]) {
                e.preventDefault();
                nav(results[0].hits[0]!.it.path);
                picked();
                input.current?.blur();
              }
            }}
          />
          {q ? (
            <button
              type="button"
              className="nav-search-clear"
              aria-label="Clear search"
              onClick={() => {
                setQ('');
                input.current?.focus();
              }}
            >
              <Icon name="x" size={12} />
            </button>
          ) : (
            <kbd className="nav-search-kbd" aria-hidden="true">/</kbd>
          )}
        </label>
      </div>

      {q.trim() ? (
        found ? (
          <div className="nav-results">
            <div className="nav-found" role="status">{found} page{found === 1 ? '' : 's'} found</div>
            {results.map((g) => (
              <nav className="nav-group" key={g.group} aria-label={g.group}>
                <div className="nav-group-title has-ic">
                  <SectionIcon group={g.group} size={13} />
                  <span>
                    {g.whole ? (
                      <>
                        <mark>{g.group.slice(0, q.trim().length)}</mark>
                        {g.group.slice(q.trim().length)}
                      </>
                    ) : (
                      g.group
                    )}
                  </span>
                  <span className="nav-group-count tnum">{g.hits.length}</span>
                </div>
                {g.hits.map((h) => link(h.it, <Marked h={h} />))}
              </nav>
            ))}
          </div>
        ) : (
          <div className="nav-none" role="status">
            <span className="nav-none-ic" aria-hidden="true"><Icon name="x" size={18} /></span>
            <b>No page found</b>
            <span>Nothing in the menu matches “{q.trim()}”. Check the spelling or try fewer letters.</span>
          </div>
        )
      ) : (
        <div className="nav-acc">
          {groups.map((g) => {
            const isOpen = open === g.group;
            const waiting = g.items.reduce((s, it) => s + (badges[it.id] ?? 0), 0);
            const id = `nav-sec-${g.group.toLowerCase()}`;
            return (
              <nav className={`nav-group nav-sec${isOpen ? ' open' : ''}${g.group === current ? ' current' : ''}`} key={g.group} aria-label={g.group}>
                <button type="button" className="nav-sec-head" aria-expanded={isOpen} aria-controls={id} onClick={() => setOpen(isOpen ? null : g.group)}>
                  <span className="nav-sec-tile" aria-hidden="true">
                    <SectionIcon group={g.group} size={15} />
                  </span>
                  <span className="nav-sec-name">{g.group}</span>
                  {!isOpen && waiting > 0 ? <span className="nav-badge tnum">{waiting}</span> : <span className="nav-group-count tnum">{g.items.length}</span>}
                  <Icon name="chevronRight" size={14} className="nav-sec-chev" />
                </button>
                <div className="nav-sec-body" id={id}>
                  {/* Closed sections are inert: their links can't be tabbed to (React 18 passes the attribute as-is). */}
                  <div {...(isOpen ? {} : { inert: '' })}>{g.items.map((it) => link(it, it.label))}</div>
                </div>
              </nav>
            );
          })}
        </div>
      )}
    </>
  );
}
