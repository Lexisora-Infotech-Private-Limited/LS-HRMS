import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { searchTypeLabel } from '@lexisora/shared';
import { Avatar, ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { RcEmpty, RcHero, RcSeg, type RcTone } from '@/modules/people/recruit-ui';
import { useCan } from '@/lib/auth';
import { isPeople, useSearchGroups } from '../search';
import '../platform.css';

/** Icon and tone of a result group; unknown types fall back to a neutral layers tile. */
const GROUP_LOOK: Record<string, { icon: IconName; tone: RcTone }> = {
  people: { icon: 'users', tone: 'blue' },
  tasks: { icon: 'kanban', tone: 'violet' },
  projects: { icon: 'folder', tone: 'teal' },
  documents: { icon: 'fileText', tone: 'amber' },
  notices: { icon: 'megaphone', tone: 'red' },
  tickets: { icon: 'lifebuoy', tone: 'green' },
  candidates: { icon: 'userPlus', tone: 'violet' },
  payslips: { icon: 'wallet', tone: 'green' },
  goto: { icon: 'arrowRight', tone: 'slate' },
};
const groupLook = (type: string) => GROUP_LOOK[type.toLowerCase()] ?? { icon: 'layers' as IconName, tone: 'slate' as RcTone };

/** "See all results" page for the header search: every group, filter tabs by type. */
export default function SearchPage() {
  const nav = useNavigate();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);
  const [type, setType] = useState('all');
  useEffect(() => setText(q), [q]);
  useEffect(() => setType('all'), [q]);

  const { groups, loading, error } = useSearchGroups(q, 50);
  const total = groups.reduce((n, g) => n + g.hits.length, 0);
  const shown = type === 'all' ? groups : groups.filter((g) => g.type === type);

  return (
    <div className="stack rc-page em-page" style={{ gap: 18 }} data-screen-label="Search">
      <RcHero
        icon="search"
        title="Search"
        sub={q ? `Results for “${q}” across the modules you can open.` : 'Search people, tasks, projects, documents and screens.'}
        aside={
          <form
            className="sr-hero-form"
            onSubmit={(e) => {
              e.preventDefault();
              const t = text.trim();
              if (t) setParams({ q: t });
            }}
          >
            <label className="sr-hero-input">
              <Icon name="search" size={17} />
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search people, tasks, documents" aria-label="Search" autoFocus />
            </label>
            <button className="btn rc-btn-glow" type="submit">Search</button>
          </form>
        }
      />
      {q.trim().length < 2 ? (
        <RcEmpty icon="search" title="Type at least 2 characters.">Try a name, employee ID, a task key such as AT-101, or a screen name.</RcEmpty>
      ) : error ? (
        <ErrorBlock error={error} />
      ) : (
        <>
          {groups.length > 0 && (
            <div className="rc-toolbar">
              <RcSeg<string>
                label="Result type"
                value={type}
                onChange={setType}
                options={[{ value: 'all', label: 'All', count: total }, ...groups.map((g) => ({ value: g.type, label: searchTypeLabel(g.type), count: g.hits.length }))]}
              />
            </div>
          )}
          {loading && !groups.length ? (
            <Loading label="Searching…" />
          ) : !groups.length ? (
            <RcEmpty icon="search" title={`No results for “${q}”.`}>Try a name, employee ID, task key such as AT-101, or a screen name.</RcEmpty>
          ) : (
            shown.map((g) => {
              const look = groupLook(g.type);
              return (
                <section className={`sr-group t-${look.tone}`} key={g.type}>
                  <header className="sr-group-head">
                    <span className="sr-group-ic" aria-hidden="true"><Icon name={look.icon} size={16} /></span>
                    <h3>{searchTypeLabel(g.type)}</h3>
                    <span className="sr-group-n tnum">{g.hits.length}</span>
                  </header>
                  <div className="sr-rows">
                    {g.hits.map((h) =>
                      // People whose profile the viewer can't open: a mini card row (name, designation, Message).
                      isPeople(g.type) && h.link === '/employees' && !can('employees.view') ? (
                        <div key={`${g.type}:${h.id}`} className="sr-row is-static">
                          <Avatar name={h.title} size={34} />
                          <span className="pf-search-text">
                            <span>{h.title}</span>
                            {h.subtitle && <small className="faint">{h.subtitle}</small>}
                          </span>
                          {can('chat.use') && (
                            <button type="button" className="btn btn-secondary btn-sm sr-row-end" onClick={() => nav('/chat')}>
                              <Icon name="send" size={13} />
                              Message
                            </button>
                          )}
                        </div>
                      ) : (
                        <button key={`${g.type}:${h.id}`} type="button" className="sr-row" onClick={() => nav(h.link)}>
                          {isPeople(g.type) ? <Avatar name={h.title} size={34} /> : <span className="sr-row-ic" aria-hidden="true"><Icon name={look.icon} size={15} /></span>}
                          <span className="pf-search-text">
                            <span>{h.title}</span>
                            {h.subtitle && <small className="faint">{h.subtitle}</small>}
                          </span>
                          <Icon name="chevronRight" size={16} className="sr-row-end sr-row-go" />
                        </button>
                      ),
                    )}
                  </div>
                </section>
              );
            })
          )}
        </>
      )}
    </div>
  );
}
