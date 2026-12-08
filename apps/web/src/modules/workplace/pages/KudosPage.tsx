import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { KUDOS_LIMITS, type BadgeRow, type EotmRow, type KudosRow, type KudosTab } from '@lexisora/shared';
import { download } from '@/lib/api';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, HealthPill, hueOf, PillTabs, SearchBox, SectionHead, StatTiles, WorkHero } from '@/components/premium';
import { ConfirmDialog, ErrorBlock, Loading } from '@/components/ui';
import { Pager } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { dayMonthOf, wpApi, wpKeys } from '../api';
import { EotmPhoto } from '../components/EotmPhoto';
import '../workplace.css';
import './kudos.css';

type PageTab = KudosTab | 'eotm' | 'badges';
const PAGE_SIZE = 25;

// ── Badge looks: one icon + colour per badge icon key (wall cards, chips, badge tiles) ──

type Look = { icon: IconName; color: string; label: string };
const LOOK: Record<string, Look> = {
  star: { icon: 'star', color: '#d97706', label: 'Star' },
  bug: { icon: 'bug', color: '#059669', label: 'Bug' },
  people: { icon: 'users', color: '#2563eb', label: 'People' },
  rocket: { icon: 'rocket', color: '#7c3aed', label: 'Rocket' },
  heart: { icon: 'heart', color: '#db2777', label: 'Heart' },
  bolt: { icon: 'sparkle', color: '#ea580c', label: 'Bolt' },
  trophy: { icon: 'trophy', color: '#b7791f', label: 'Trophy' },
};
const BADGE_ICON_KEYS = ['star', 'bug', 'people', 'rocket', 'heart', 'bolt'];
const lookOf = (iconKey: string | undefined, name: string): Look => (iconKey && LOOK[iconKey]) || { icon: 'award', color: `hsl(${hueOf(name)} 62% 45%)`, label: name };
const tint = (color: string) => ({ '--kc': color }) as CSSProperties;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Round initials avatar in the person's own hue. */
function Ava({ name, size = 40, ring }: { name: string; size?: number; ring?: boolean }) {
  return (
    <span className={`kd2-ava${ring ? ' is-ring' : ''}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.36), '--h': hueOf(name) } as CSSProperties} aria-hidden="true">
      {initialsOf(name)}
    </span>
  );
}

/** Gold trophy art for the Employee of the Month spotlight. */
function TrophyArt({ size = 120 }: { size?: number }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className="kd2-trophy" viewBox="0 0 120 120" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fef3c7" />
          <stop offset="0.45" stopColor="#fbbf24" />
          <stop offset="1" stopColor="#b45309" />
        </linearGradient>
        <linearGradient id={`b${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#92400e" />
          <stop offset="1" stopColor="#451a03" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#g${id})`} strokeWidth="5" strokeLinecap="round">
        <path d="M40 30H27c0 13 6 21 16 23" />
        <path d="M80 30h13c0 13-6 21-16 23" />
      </g>
      <path d="M38 22h44v20c0 14-9.8 25-22 25S38 56 38 42z" fill={`url(#g${id})`} />
      <path d="M44 26h6v16c0 8 3 14 8 17-9-1-14-9-14-17z" fill="#fff" opacity="0.35" />
      <path d="M60 32l3.1 6.3 7 1-5 4.9 1.2 6.9L60 47.8l-6.3 3.3 1.2-6.9-5-4.9 7-1z" fill="#fff" opacity="0.9" />
      <rect x="55" y="66" width="10" height="12" rx="2" fill={`url(#g${id})`} />
      <rect x="44" y="77" width="32" height="7" rx="2.5" fill={`url(#g${id})`} />
      <rect x="38" y="84" width="44" height="13" rx="3.5" fill={`url(#b${id})`} />
      <rect x="50" y="88" width="20" height="5" rx="1.5" fill="#fbbf24" opacity="0.8" />
      <g fill="#fde68a">
        <path d="M18 18l1.6 4.4L24 24l-4.4 1.6L18 30l-1.6-4.4L12 24l4.4-1.6z" opacity="0.9" />
        <path d="M100 12l1.2 3.3 3.3 1.2-3.3 1.2-1.2 3.3-1.2-3.3-3.3-1.2 3.3-1.2z" opacity="0.8" />
        <path d="M104 64l1 2.8 2.8 1-2.8 1-1 2.8-1-2.8-2.8-1 2.8-1z" opacity="0.7" />
        <circle cx="16" cy="60" r="1.8" opacity="0.7" />
        <circle cx="90" cy="98" r="1.6" opacity="0.6" />
      </g>
    </svg>
  );
}

/** Kudos & Employee of the Month — GEN.kudos + FORMS.kudos / FORMS.eotm (spec §4). */
export default function KudosPage() {
  const can = useCan();
  const me = useMe();
  const { toastError } = useToast();
  const [params, setParams] = useSearchParams();
  // India has Employee of the Month only: no kudos wall, badges or "Give kudos" (the API refuses them too).
  const india = me.region !== 'GB';
  const tab = india ? 'eotm' : (params.get('tab') as PageTab) || 'all';
  const [page, setPage] = useState(1);
  const canGive = !india && can('kudos.give');
  const canEotm = can('kudos.eotm');
  const [form, setForm] = useState<'kudos' | 'eotm' | null>(params.get('give') === '1' && canGive ? 'kudos' : null);
  const [revoke, setRevoke] = useState<KudosRow | null>(null);
  const [badgeFilter, setBadgeFilter] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (params.get('give') === '1' && canGive) setForm('kudos');
  }, [params, canGive]);

  const setTab = (t: PageTab) => {
    setPage(1);
    setBadgeFilter(null);
    setSearch('');
    setParams({ tab: t });
  };

  const listTab: KudosTab = tab === 'given' || tab === 'received' ? tab : 'all';
  const isWall = tab === 'all' || tab === 'given' || tab === 'received';
  const list = useQuery({ queryKey: wpKeys.kudosList(listTab, page), queryFn: () => wpApi.kudos({ tab: listTab, page, pageSize: PAGE_SIZE }) });
  const badges = useQuery({ queryKey: wpKeys.badges, queryFn: wpApi.badges });
  const eotm = useQuery({ queryKey: [...wpKeys.eotm, 'list'], queryFn: wpApi.eotmList });
  const counts = list.data?.counts;
  const kpis = list.data?.kpis;

  const iconByBadge = useMemo(() => new Map((badges.data ?? []).map((b) => [b.name, b.icon])), [badges.data]);
  const look = (name: string) => lookOf(iconByBadge.get(name), name);

  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const badgeNames = useMemo(() => [...new Set(items.map((r) => r.badge))], [items]);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return items.filter((r) => (!badgeFilter || r.badge === badgeFilter) && (!s || [r.employee, r.from, r.message, r.badge].some((x) => x.toLowerCase().includes(s))));
  }, [items, badgeFilter, search]);

  const hall = useMemo(() => [...(eotm.data ?? [])].sort((a, b) => b.month.localeCompare(a.month)), [eotm.data]);
  const current = hall.find((r) => !r.revoked) ?? null;

  const tabs: { value: PageTab; label: string; icon: IconName; count?: number | null }[] = [
    { value: 'all', label: 'Kudos wall', icon: 'sparkle', count: counts?.all ?? null },
    { value: 'given', label: 'Given by me', icon: 'send', count: counts?.given ?? null },
    { value: 'received', label: 'Received', icon: 'gift', count: counts?.received ?? null },
    { value: 'eotm', label: 'Employee of the Month', icon: 'trophy', count: eotm.data ? hall.filter((r) => !r.revoked).length : null },
    ...(canEotm ? [{ value: 'badges' as const, label: 'Badges', icon: 'award' as IconName, count: badges.data?.length ?? null }] : []),
  ];

  const revokeAction = useAction((r: KudosRow) => wpApi.revokeKudos(r.id), { success: 'Kudos withdrawn', invalidate: [wpKeys.kudos, wpKeys.feed], onSuccess: () => setRevoke(null) });
  const downloadCert = (id: string) => void download(wpApi.certificatePdfPath(id)).catch(toastError);

  const wallTitle = tab === 'given' ? 'Kudos you’ve given' : tab === 'received' ? 'Kudos you’ve received' : 'Kudos wall';
  const filtered = !!badgeFilter || !!search.trim();

  return (
    <div data-screen-label="Kudos & Employee of the Month" className="stack kd2" style={{ gap: 20 }}>
      <WorkHero
        icon="trophy"
        title={india ? 'Employee of the Month' : 'Kudos & Employee of the Month'}
        sub={
          india
            ? 'HR announces one Employee of the Month every month on the company feed, with a verifiable certificate.'
            : 'Managers award badges for great work; Employee of the Month is announced on the feed with a verifiable certificate.'
        }
        kicker={
          <>
            <Icon name="sparkle" size={13} />
            {india ? `Recognition · ${plural(hall.filter((r) => !r.revoked).length, 'winner')} so far` : `Recognition${kpis ? ` · ${plural(kpis.thisMonth, 'kudos', 'kudos')} this month` : ''}`}
          </>
        }
        actions={
          canEotm || canGive ? (
            <>
              {canEotm && (
                <button className="btn btn-secondary" onClick={() => setForm('eotm')}>
                  <Icon name="trophy" size={16} />
                  Announce EOTM
                </button>
              )}
              {canGive && (
                <button className="btn btn-primary" onClick={() => setForm('kudos')}>
                  <Icon name="heart" size={16} />
                  Give kudos
                </button>
              )}
            </>
          ) : undefined
        }
      />

      {kpis && (
        <div className={`kd2-top${india ? ' is-solo' : ''}`}>
          <section className={`kd2-spot${india ? ' is-brand' : ''}`} aria-label="Employee of the Month">
            <span className="kd2-spot-glow" aria-hidden="true" />
            <span className="kd2-spot-rays" aria-hidden="true" />
            {india && (
              <span className="kd2-brand-art" aria-hidden="true">
                <span className="kd2-brand-cyan" />
                <span className="kd2-brand-white" />
              </span>
            )}
            <div className="kd2-spot-art">
              {/* India: the winner's photo in the spotlight; elsewhere the trophy. */}
              {india && current ? <EotmPhoto name={current.name} photoFileId={current.photoFileId} size={138} /> : <TrophyArt size={112} />}
            </div>
            <div className="kd2-spot-main">
              <span className="kd2-spot-k">
                <Icon name="award" size={13} />
                Employee of the Month{current ? ` · ${current.monthLabel}` : kpis.eotm ? ` · ${kpis.eotm.month}` : ''}
              </span>
              {current || kpis.eotm ? (
                <>
                  {india ? (
                    <div className="kd2-brand-who">
                      <h3>{current?.name ?? kpis.eotm!.name}</h3>
                      {current?.designation && <span className="kd2-brand-role">{current.designation}</span>}
                    </div>
                  ) : (
                    <div className="kd2-spot-who">
                      <Ava name={current?.name ?? kpis.eotm!.name} size={52} ring />
                      <h3>{current?.name ?? kpis.eotm!.name}</h3>
                    </div>
                  )}
                  {current?.citation && <p className="kd2-spot-cite">“{current.citation}”</p>}
                  <div className="kd2-spot-acts">
                    {current?.certificateId && (
                      <button className="kd2-spot-btn is-gold" onClick={() => downloadCert(current.certificateId!)}>
                        <Icon name="download" size={14} />
                        Certificate
                      </button>
                    )}
                    <button
                      className="kd2-spot-btn"
                      onClick={() => {
                        setTab('eotm');
                        // Already on the EOTM view (always, in India): scroll down to the hall of fame.
                        window.setTimeout(() => document.getElementById('eotm-hall')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
                      }}
                    >
                      Hall of fame
                      <Icon name="arrowRight" size={14} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <h3>Not announced yet</h3>
                  <p className="kd2-spot-cite is-plain">This month’s star will be celebrated here and on the company feed.</p>
                  {canEotm && (
                    <div className="kd2-spot-acts">
                      <button className="kd2-spot-btn is-gold" onClick={() => setForm('eotm')}>
                        <Icon name="trophy" size={14} />
                        Announce now
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
            {india && current && (
              <div className="kd2-brand-trophy" aria-hidden="true">
                <TrophyArt size={104} />
              </div>
            )}
          </section>
          {!india && <StatTiles
            items={[
              { icon: 'heart', tone: 'violet', label: 'Kudos this month', value: kpis.thisMonth, sub: counts ? `${counts.all} all time` : undefined },
              {
                icon: 'award',
                tone: kpis.topBadge ? 'amber' : 'slate',
                label: 'Top badge',
                value: <span className="kd2-stat-text">{kpis.topBadge ?? '—'}</span>,
                sub: kpis.topBadge ? `${plural(kpis.topBadgeCount, 'time')} this month` : 'No kudos yet this month',
              },
              { icon: 'gift', tone: 'green', label: 'Received by you', value: counts?.received ?? 0, sub: counts?.received ? 'Well deserved!' : 'Your kudos land here' },
              { icon: 'send', tone: 'blue', label: 'Given by you', value: counts?.given ?? 0, sub: canGive ? (counts?.given ? 'Thanks for recognising' : 'Celebrate someone today') : 'Managers give kudos' },
            ]}
          />}
        </div>
      )}

      {!india && <PillTabs<PageTab> label="Kudos" tabs={tabs} value={tab} onChange={setTab} />}

      {isWall && (
        <div className={`kd2-wall-wrap${tab === 'all' && items.length > 1 ? ' has-side' : ''}`}>
          <div className="pcard wk-list-card">
            <SectionHead
              icon={tab === 'given' ? 'send' : tab === 'received' ? 'gift' : 'sparkle'}
              title={wallTitle}
              count={list.data ? (filtered ? shown.length : list.data.total) : undefined}
              end={
                canGive && tab !== 'received' ? (
                  <button className="btn btn-soft btn-sm" onClick={() => setForm('kudos')}>
                    <Icon name="plus" size={14} />
                    Give kudos
                  </button>
                ) : undefined
              }
            />
            {(badgeNames.length > 1 || items.length > 4) && (
              <div className="wk-filterbar">
                {badgeNames.length > 1 ? (
                  <div className="kd2-chips" role="group" aria-label="Badge">
                    <button type="button" className={`kd2-chip${!badgeFilter ? ' on' : ''}`} onClick={() => setBadgeFilter(null)}>
                      All <span>{items.length}</span>
                    </button>
                    {badgeNames.map((b) => {
                      const l = look(b);
                      return (
                        <button key={b} type="button" className={`kd2-chip${badgeFilter === b ? ' on' : ''}`} style={tint(l.color)} onClick={() => setBadgeFilter(badgeFilter === b ? null : b)}>
                          <Icon name={l.icon} size={13} />
                          {b} <span>{items.filter((r) => r.badge === b).length}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span />
                )}
                {items.length > 4 && <SearchBox value={search} onChange={setSearch} placeholder="Search people or messages" />}
              </div>
            )}
            {list.error && <ErrorBlock error={list.error} retry={() => void list.refetch()} />}
            {list.isLoading && <Loading />}
            {list.data && !shown.length && (
              <div className="kd2-empty">
                <span className="kd2-empty-ic" aria-hidden="true">
                  <Icon name={filtered ? 'search' : tab === 'received' ? 'gift' : tab === 'given' ? 'send' : 'heart'} size={26} />
                </span>
                <b>{filtered ? 'No kudos match' : tab === 'given' ? 'You haven’t given kudos yet' : tab === 'received' ? 'No kudos received yet' : 'No kudos yet'}</b>
                <span>{filtered ? 'Try another badge or search.' : tab === 'received' ? 'They’ll show up here — keep up the great work.' : canGive ? 'Recognise a teammate for something great they did.' : 'Kudos from managers will appear here.'}</span>
                {!filtered && canGive && tab !== 'received' && (
                  <button className="btn btn-primary btn-sm" onClick={() => setForm('kudos')}>
                    <Icon name="heart" size={14} />
                    Give kudos
                  </button>
                )}
              </div>
            )}
            {shown.length > 0 && (
              <div className="kd2-grid">
                {shown.map((r) => (
                  <KudosCard key={r.id} r={r} look={look(r.badge)} meId={me.employeeId} onCert={downloadCert} onRevoke={() => setRevoke(r)} />
                ))}
              </div>
            )}
            {list.data && list.data.total > PAGE_SIZE && (
              <div className="wk-list-foot">
                <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />
              </div>
            )}
          </div>
          {tab === 'all' && items.length > 1 && <Leaders items={items} look={look} />}
        </div>
      )}
      {tab === 'eotm' && <EotmHistory canManage={canEotm} rows={hall} loading={eotm.isLoading} error={eotm.error} retry={() => void eotm.refetch()} onAnnounce={() => setForm('eotm')} />}
      {tab === 'badges' && canEotm && <BadgesTab />}

      {form === 'kudos' && (
        <GiveKudosForm
          meId={me.employeeId}
          onClose={() => {
            setForm(null);
            if (params.get('give')) setParams({ tab });
          }}
        />
      )}
      {form === 'eotm' && <AnnounceEotmForm onClose={() => setForm(null)} />}
      {revoke && (
        <ConfirmDialog
          title={<DialogTitle icon="alert">Withdraw these kudos?</DialogTitle>}
          body={`The ${revoke.badge} badge for ${revoke.employee} and its feed post will be removed.`}
          confirmLabel="Withdraw"
          danger
          busy={revokeAction.isPending}
          onConfirm={() => revokeAction.mutate(revoke)}
          onClose={() => setRevoke(null)}
        />
      )}
    </div>
  );
}

/** One kudos on the wall: badge ribbon, recipient, quoted message, giver and actions. */
function KudosCard({ r, look, meId, onCert, onRevoke }: { r: KudosRow; look: Look; meId: string | null; onCert: (id: string) => void; onRevoke: () => void }) {
  const l = r.isEotm ? LOOK.trophy! : look;
  return (
    <article className={`kd2-card${r.isEotm ? ' is-eotm' : ''}`} style={tint(l.color)}>
      <span className="kd2-card-wm" aria-hidden="true">
        <Icon name={l.icon} size={96} />
      </span>
      <div className="kd2-card-top">
        <span className="kd2-badge">
          <span className="kd2-badge-ic" aria-hidden="true">
            <Icon name={l.icon} size={13} />
          </span>
          {r.badge}
        </span>
        <span className="kd2-date tnum">{r.date}</span>
      </div>
      <div className="kd2-card-who">
        <Ava name={r.employee} size={44} />
        <div className="kd2-card-name">
          <b>
            {r.employee}
            {meId && r.employeeId === meId && <i className="kd2-you">You</i>}
          </b>
          <span>
            <Icon name="heart" size={11} />
            from {r.from}
          </span>
        </div>
      </div>
      <p className="kd2-msg">{r.message}</p>
      {(r.certificateId || r.canRevoke) && (
        <div className="kd2-card-acts">
          {r.certificateId && (
            <button className="btn btn-ghost btn-sm" onClick={() => onCert(r.certificateId!)}>
              <Icon name="download" size={14} />
              Certificate
            </button>
          )}
          {r.canRevoke && (
            <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={onRevoke}>
              <Icon name="xCircle" size={14} />
              Withdraw
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/** Podium + trending badges, from the kudos loaded on the wall. */
function Leaders({ items, look }: { items: KudosRow[]; look: (b: string) => Look }) {
  const people = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const r of items) {
      const x = m.get(r.employeeId) ?? { name: r.employee, n: 0 };
      x.n += 1;
      m.set(r.employeeId, x);
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }, [items]);
  const trending = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of items) m.set(r.badge, (m.get(r.badge) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [items]);
  const top = people.slice(0, 3);
  const podium = [top[1], top[0], top[2]];
  const max = trending[0]?.[1] ?? 1;
  return (
    <aside className="kd2-side">
      <div className="pcard kd2-side-card">
        <SectionHead icon="trophy" title="Most recognised" />
        <span className="kd2-side-sub">Across the latest {plural(items.length, 'kudos', 'kudos')}</span>
        <div className="kd2-podium">
          {podium.map((p, i) => {
            const rank = i === 1 ? 1 : i === 0 ? 2 : 3;
            return p ? (
              <div key={rank} className={`kd2-step r${rank}`}>
                <span className="kd2-step-ava">
                  <Ava name={p.name} size={rank === 1 ? 50 : 42} />
                  <span className="kd2-medal">{rank}</span>
                </span>
                <b title={p.name}>{p.name.split(' ')[0]}</b>
                <span className="kd2-step-n">{plural(p.n, 'kudos', 'kudos')}</span>
                <span className="kd2-step-block" aria-hidden="true">
                  {rank === 1 && <Icon name="trophy" size={16} />}
                </span>
              </div>
            ) : (
              <div key={rank} className={`kd2-step r${rank} is-empty`} aria-hidden="true">
                <span className="kd2-step-block" />
              </div>
            );
          })}
        </div>
        {people.length > 3 && (
          <ol className="kd2-rank" start={4}>
            {people.slice(3, 6).map((p) => (
              <li key={p.name}>
                <Ava name={p.name} size={26} />
                <span>{p.name}</span>
                <b className="tnum">{p.n}</b>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="pcard kd2-side-card">
        <SectionHead icon="trendingUp" title="Trending badges" />
        <div className="kd2-trend">
          {trending.map(([b, n]) => {
            const l = look(b);
            return (
              <div key={b} className="kd2-trend-row" style={tint(l.color)}>
                <span className="kd2-trend-ic" aria-hidden="true">
                  <Icon name={l.icon} size={14} />
                </span>
                <span className="kd2-trend-main">
                  <span className="kd2-trend-name">
                    {b}
                    <b className="tnum">{n}</b>
                  </span>
                  <span className="kd2-trend-bar">
                    <i style={{ width: `${(n / max) * 100}%` }} />
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

const nameOnly = (label: string) => label.split(' · ')[0] ?? label;

function GiveKudosForm({ meId, onClose }: { meId: string | null; onClose: () => void }) {
  const lk = useLookups(['employees']);
  const badges = useQuery({ queryKey: wpKeys.badges, queryFn: wpApi.badges });
  const give = useAction((v: Record<string, any>) => wpApi.giveKudos({ recipientEmployeeId: v.employee, badgeId: v.badge, message: v.message }), {
    success: 'Kudos posted to feed',
    invalidate: [wpKeys.kudos, wpKeys.feed],
  });
  const people = opts(lk.data, 'employees')
    .filter((o) => o.value !== meId)
    .map((o) => ({ value: o.value, label: nameOnly(o.label) }));
  const badgeOpts = (badges.data ?? []).filter((b) => b.active && !b.system).map((b) => ({ value: b.id, label: b.name }));
  if (!lk.data || !badges.data) return null;
  const fields: FieldDef[] = [
    { name: 'employee', label: 'Employee', type: 'select', required: true, options: people },
    { name: 'badge', label: 'Badge', type: 'select', required: true, options: badgeOpts },
    { name: 'message', label: 'Message', type: 'area', required: true, span: 2, placeholder: 'What did they do? (at least 10 characters)' },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="heart">Give kudos</DialogTitle>}
      intro={
        <div className="wk-hint">
          <Icon name="sparkle" size={15} />
          <span>
            Kudos are posted to the company feed and show on their profile. The same badge can go to the same person once every {KUDOS_LIMITS.sameBadgeDays} days, and you can give up to {KUDOS_LIMITS.maxPerWindow} kudos a week.
          </span>
        </div>
      }
      fields={fields}
      submitLabel="Send kudos"
      onClose={onClose}
      onSubmit={(v) => give.mutateAsync(v)}
    />
  );
}

function AnnounceEotmForm({ onClose }: { onClose: () => void }) {
  const lk = useLookups(['employees']);
  const options = useQuery({ queryKey: [...wpKeys.eotm, 'options'], queryFn: wpApi.eotmOptions });
  const announce = useAction((v: Record<string, any>) => wpApi.announceEotm({ employeeId: v.employee, month: v.month, citation: v.citation }), {
    success: 'Posted to feed · certificate issued',
    invalidate: [wpKeys.kudos, wpKeys.feed],
  });
  if (!lk.data || !options.data) return null;
  const free = options.data.months.filter((m) => !m.taken);
  const taken = options.data.months.filter((m) => m.taken);
  const fields: FieldDef[] = [
    { name: 'employee', label: 'Employee', type: 'select', required: true, options: opts(lk.data, 'employees').map((o) => ({ value: o.value, label: nameOnly(o.label) })) },
    {
      name: 'month',
      label: 'Month',
      type: 'select',
      required: true,
      options: free.map((m) => ({ value: m.value, label: m.label })),
      hint: taken.length ? `Already announced: ${taken.map((m) => m.label).join(', ')}` : undefined,
    },
    { name: 'citation', label: 'Citation', type: 'area', required: true, span: 2, placeholder: 'Why they earned it (at least 20 characters) — shown on the feed and the certificate' },
  ];
  const title = <DialogTitle icon="trophy">Announce Employee of the Month</DialogTitle>;
  if (!free.length) {
    return (
      <FormModal
        title={title}
        fields={[]}
        submitLabel="Close"
        intro={
          <div className="wk-hint">
            <Icon name="checkCircle" size={15} />
            <span>Employee of the Month has already been announced for {taken.map((m) => m.label).join(', ')}.</span>
          </div>
        }
        onClose={onClose}
        onSubmit={() => undefined}
      />
    );
  }
  return (
    <FormModal
      title={title}
      intro={
        <div className="wk-hint">
          <Icon name="award" size={15} />
          <span>The announcement is posted to the company feed and a certificate with a QR verification code is issued to the winner.</span>
        </div>
      }
      fields={fields}
      submitLabel="Announce & issue certificate"
      onClose={onClose}
      onSubmit={(v) => announce.mutateAsync(v)}
    />
  );
}

/** Hall of fame: one medallion card per month. */
function EotmHistory({ canManage, rows, loading, error, retry, onAnnounce }: { canManage: boolean; rows: EotmRow[]; loading: boolean; error: unknown; retry: () => void; onAnnounce: () => void }) {
  const { toastError } = useToast();
  const [revoke, setRevoke] = useState<EotmRow | null>(null);
  const [reason, setReason] = useState('');
  const doRevoke = useAction((r: EotmRow) => wpApi.revokeEotm(r.id, reason.trim()), {
    success: 'Award revoked · certificate revoked',
    invalidate: [wpKeys.kudos, wpKeys.feed],
    onSuccess: () => {
      setRevoke(null);
      setReason('');
    },
  });
  const latestId = rows.find((r) => !r.revoked)?.id;
  const winners = new Set(rows.filter((r) => !r.revoked).map((r) => r.employeeId)).size;
  return (
    <div className="pcard wk-list-card" id="eotm-hall" style={{ scrollMarginTop: 80 }}>
      <SectionHead
        icon="trophy"
        title="Hall of fame"
        count={rows.length ? rows.length : undefined}
        end={
          canManage ? (
            <button className="btn btn-soft btn-sm" onClick={onAnnounce}>
              <Icon name="plus" size={14} />
              Announce
            </button>
          ) : undefined
        }
      />
      {rows.length > 0 && (
        <span className="kd2-side-sub">
          {plural(rows.filter((r) => !r.revoked).length, 'award')} · {plural(winners, 'winner')}
        </span>
      )}
      {!!error && <ErrorBlock error={error} retry={retry} />}
      {loading && <Loading />}
      {!loading && !error && !rows.length && (
        <div className="kd2-empty">
          <span className="kd2-empty-ic is-gold" aria-hidden="true">
            <Icon name="trophy" size={26} />
          </span>
          <b>No Employee of the Month announced yet</b>
          <span>{canManage ? 'Announce the first winner — it’s posted to the feed with a certificate.' : 'Winners will be celebrated here.'}</span>
          {canManage && (
            <button className="btn btn-primary btn-sm" onClick={onAnnounce}>
              <Icon name="trophy" size={14} />
              Announce EOTM
            </button>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <div className="kd2-hof">
          {rows.map((r) => {
            const [y, m] = r.month.split('-');
            return (
              <article key={r.id} className={`kd2-hof-card${r.revoked ? ' is-revoked' : ''}${r.id === latestId ? ' is-latest' : ''}`}>
                <div className="kd2-hof-top">
                  <span className="kd2-medallion" aria-hidden="true">
                    <span>{MONTHS[Number(m) - 1] ?? m}</span>
                    <b className="tnum">{y}</b>
                  </span>
                  <div className="kd2-hof-who">
                    {r.photoFileId ? <EotmPhoto name={r.name} photoFileId={r.photoFileId} size={44} medal={false} /> : <Ava name={r.name} size={40} />}
                    <div>
                      <b>{r.name}</b>
                      <span>{r.monthLabel}</span>
                    </div>
                  </div>
                  {r.revoked ? <HealthPill kind="bad">Revoked</HealthPill> : r.id === latestId ? <span className="kd2-latest">Latest</span> : null}
                </div>
                <p className="kd2-hof-cite">“{r.citation}”</p>
                <div className="kd2-hof-foot">
                  <span className="kd2-hof-by">
                    <Icon name="megaphone" size={12} />
                    {r.announcedBy} · {dayMonthOf(r.announcedAt)}
                  </span>
                  <span className="kd2-hof-acts">
                    {!r.revoked && r.certificateId && (
                      <button className="btn btn-ghost btn-sm" onClick={() => void download(wpApi.certificatePdfPath(r.certificateId!)).catch(toastError)}>
                        <Icon name="download" size={14} />
                        Certificate
                      </button>
                    )}
                    {canManage && !r.revoked && (
                      <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setRevoke(r)}>
                        <Icon name="xCircle" size={14} />
                        Revoke
                      </button>
                    )}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}
      <div className="wk-hint">
        <Icon name="shield" size={15} />
        <span>
          Certificates carry a QR code and a verification code that anyone can check without signing in. See the announcement on the <Link to="/feed">company feed</Link>.
        </span>
      </div>
      {revoke && (
        <ConfirmDialog
          title={<DialogTitle icon="alert">{`Revoke ${revoke.monthLabel} for ${revoke.name}?`}</DialogTitle>}
          body={
            <div className="stack" style={{ gap: 8 }}>
              <span>The feed post is archived and the certificate shows as revoked on the verification page.</span>
              <input className="input" placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          }
          confirmLabel="Revoke award"
          danger
          busy={doRevoke.isPending}
          onConfirm={() => (reason.trim().length >= 3 ? doRevoke.mutate(revoke) : toastError(new Error('Give a reason (at least 3 characters)')))}
          onClose={() => setRevoke(null)}
        />
      )}
    </div>
  );
}

function BadgesTab() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.badges, queryFn: wpApi.badges });
  const [edit, setEdit] = useState<BadgeRow | 'new' | null>(null);
  const save = useAction(
    (v: { id: string | null; name: string; description: string | null; active: boolean; icon: string }) =>
      v.id ? wpApi.updateBadge(v.id, { name: v.name, description: v.description, active: v.active, icon: v.icon }) : wpApi.createBadge({ name: v.name, description: v.description, active: v.active, icon: v.icon }),
    { success: (_r, v) => (v.id ? 'Badge updated' : 'Badge added'), invalidate: [wpKeys.badges] },
  );
  const toggle = useAction((b: BadgeRow) => wpApi.updateBadge(b.id, { name: b.name, description: b.description, active: !b.active, icon: b.icon }), {
    success: (_r, b) => (b.active ? 'Badge deactivated' : 'Badge activated'),
    invalidate: [wpKeys.badges],
  });
  const rows = data ?? [];
  return (
    <div className="pcard wk-list-card">
      <SectionHead
        icon="award"
        title="Badges"
        count={data ? rows.length : undefined}
        end={
          <button className="btn btn-soft btn-sm" onClick={() => setEdit('new')}>
            <Icon name="plus" size={14} />
            Add badge
          </button>
        }
      />
      <div className="wk-hint">
        <Icon name="lifebuoy" size={15} />
        <span>Badges in use can’t be deleted — deactivate them to hide them from the Give kudos form.</span>
      </div>
      {error && <ErrorBlock error={error} retry={() => void refetch()} />}
      {isLoading && <Loading />}
      {data && (
        <div className="kd2-badges">
          {rows.map((b) => {
            const l = lookOf(b.icon, b.name);
            return (
              <article key={b.id} className={`kd2-bdg${!b.active && !b.system ? ' is-off' : ''}`} style={tint(l.color)}>
                <div className="kd2-bdg-top">
                  <span className="kd2-bdg-ic" aria-hidden="true">
                    <Icon name={l.icon} size={20} />
                  </span>
                  {b.system ? <HealthPill kind="done">System</HealthPill> : b.active ? <HealthPill kind="good">Active</HealthPill> : <HealthPill kind="idle">Inactive</HealthPill>}
                </div>
                <b className="kd2-bdg-name">{b.name}</b>
                <p className="kd2-bdg-desc">{b.description ?? <span className="faint">No description</span>}</p>
                <div className="kd2-bdg-foot">
                  <span className="kd2-bdg-uses tnum">
                    <Icon name="heart" size={12} />
                    Given {plural(b.uses, 'time')}
                  </span>
                  {!b.system && (
                    <span className="kd2-bdg-acts">
                      <button className="btn btn-ghost btn-sm" onClick={() => setEdit(b)} aria-label={`Edit ${b.name}`}>
                        <Icon name="pen" size={13} />
                        Edit
                      </button>
                      <button className={`btn btn-ghost btn-sm${b.active ? ' wk-danger-ghost' : ''}`} disabled={toggle.isPending} onClick={() => toggle.mutate(b)}>
                        <Icon name={b.active ? 'eye' : 'refresh'} size={13} />
                        {b.active ? 'Deactivate' : 'Activate'}
                      </button>
                    </span>
                  )}
                </div>
              </article>
            );
          })}
          <button type="button" className="kd2-bdg-add" onClick={() => setEdit('new')}>
            <span aria-hidden="true">
              <Icon name="plus" size={20} />
            </span>
            Add a badge
          </button>
        </div>
      )}
      {edit && (
        <FormModal
          title={<DialogTitle icon="award">{edit === 'new' ? 'Add badge' : 'Edit badge'}</DialogTitle>}
          intro={
            <div className="wk-hint">
              <Icon name="sparkle" size={15} />
              <span>Active badges appear in the Give kudos form. The icon sets the badge’s colour on the kudos wall.</span>
            </div>
          }
          fields={[
            { name: 'name', label: 'Name', type: 'text', required: true },
            { name: 'icon', label: 'Icon', type: 'select', options: BADGE_ICON_KEYS.map((x) => ({ value: x, label: LOOK[x]?.label ?? x })) },
            { name: 'description', label: 'Description', type: 'area', span: 2 },
            { name: 'active', label: 'Active', type: 'checkbox' },
          ]}
          initial={edit === 'new' ? { active: true, icon: 'star' } : { name: edit.name, icon: edit.icon, description: edit.description, active: edit.active }}
          submitLabel="Save"
          onClose={() => setEdit(null)}
          onSubmit={(v) => save.mutateAsync({ id: edit === 'new' ? null : edit.id, name: v.name, description: v.description ?? null, active: !!v.active, icon: v.icon || 'star' })}
        />
      )}
    </div>
  );
}
