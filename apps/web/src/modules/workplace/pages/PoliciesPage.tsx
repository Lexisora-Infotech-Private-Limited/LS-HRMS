import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { WP_POLICY_CATEGORIES, WP_POLICY_CATEGORY_LABEL, type PolicyComplianceRow, type PolicyCompliancePerson, type PolicyDetail, type PolicyRow, type WpAudienceRule, type WpHolidayRow } from '@lexisora/shared';
import { download, fileUrl } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, Facts, HealthPill, PillTabs, Progress, SearchBox, SectionHead, StatTiles, WorkHero } from '@/components/premium';
import { Check, ConfirmDialog, ErrorBlock, Loading, Seg } from '@/components/ui';
import { DataTable, type Column } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { dayMonthTime, longDay, wpApi, wpKeys } from '../api';
import '../workplace.css';
import { FestivalArt } from './festivalArt';
import './policies.css';

type PageTab = 'all' | 'pending' | 'holidays' | 'compliance' | 'archived';

/** Each policy category keeps one icon and colour (card rail, reader header). */
const CAT: Record<string, { icon: IconName; color: string }> = {
  HANDBOOK: { icon: 'book', color: '#2563eb' },
  HR: { icon: 'users', color: '#7c3aed' },
  LEAVE_ATTENDANCE: { icon: 'calendarCheck', color: '#0d9488' },
  IT_SECURITY: { icon: 'lock', color: '#4f46e5' },
  POSH: { icon: 'shield', color: '#db2777' },
  HOLIDAY_LIST: { icon: 'sun', color: '#ea580c' },
  COMPLIANCE: { icon: 'scroll', color: '#059669' },
  OTHER: { icon: 'fileText', color: '#64748b' },
};
const catOf = (c: string) => CAT[c] ?? CAT.OTHER!;
const catLabel = (c: string) => WP_POLICY_CATEGORY_LABEL[c as keyof typeof WP_POLICY_CATEGORY_LABEL] ?? c;
const tint = (color: string) => ({ '--pc': color }) as CSSProperties;

/**
 * Audience picker options — the same departments / projects the notice form offers (D:/P: keys).
 * Nothing picked = everyone.
 */
function useAudienceField(): FieldDef {
  const opts = useQuery({ queryKey: wpKeys.noticeAudiences, queryFn: wpApi.noticeAudiences, staleTime: 60_000 });
  const options = [
    ...(opts.data?.departments ?? []).map((d) => ({ value: `D:${d.value}`, label: d.label })),
    ...(opts.data?.projects ?? []).map((p) => ({ value: `P:${p.value}`, label: `${p.label} (project)` })),
  ];
  return { name: 'audience', label: 'Applies to', type: 'multiselect', span: 2, options, hint: 'Pick departments or projects — leave empty for everyone' };
}
const audienceKeys = (rules: WpAudienceRule[]) => rules.filter((r) => r.refId && (r.type === 'DEPARTMENT' || r.type === 'PROJECT')).map((r) => `${r.type === 'DEPARTMENT' ? 'D' : 'P'}:${r.refId}`);
const audienceRules = (keys: unknown): WpAudienceRule[] =>
  (Array.isArray(keys) ? (keys as string[]) : []).map((k) => ({ type: k.startsWith('D:') ? ('DEPARTMENT' as const) : ('PROJECT' as const), refId: k.slice(2) }));

/** "12 / 40" → [12, 40]. */
const ratio = (s: string | null): [number, number] | null => {
  const m = s?.match(/(\d+)\s*\/\s*(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
};

// ── Dates (the API sends "1 Jan 2026") ────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function parseDay(s: string): Date | null {
  const [d, m, y] = s.split(' ');
  const mi = MONTHS.indexOf(m ?? '');
  if (!d || mi < 0 || !y) return null;
  return new Date(Number(y), mi, Number(d));
}
const startOfToday = () => {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
};
const daysFrom = (d: Date) => Math.round((d.getTime() - startOfToday().getTime()) / 86_400_000);
const inDays = (n: number) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n > 0 ? `In ${n} days` : n === -1 ? 'Yesterday' : `${-n} days ago`);
/** Friday / Monday make a 3-day weekend; Thursday / Tuesday need one day of leave for four. */
function weekendNote(d: Date): { label: string; tip: string } | null {
  const w = d.getDay();
  if (w === 5 || w === 1) return { label: 'Long weekend', tip: '3 days off in a row' };
  if (w === 4 || w === 2) return { label: 'Bridge day', tip: `Take ${w === 4 ? 'Friday' : 'Monday'} off for a 4-day break` };
  if (w === 0 || w === 6) return { label: 'On a weekend', tip: 'Falls on a Saturday or Sunday' };
  return null;
}

/** Policies & rulebook — GEN.policies + FORMS.policy (spec §9), with the holiday list and compliance. */
export default function PoliciesPage() {
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as PageTab) || 'all';
  const readId = params.get('read');
  const manage = can('policies.manage');
  const [upload, setUpload] = useState(false);
  const [search, setSearch] = useState('');
  const [cat, setCat] = useState('ALL');

  const listTab = tab === 'pending' || tab === 'archived' ? tab : 'all';
  const isListTab = tab === 'all' || tab === 'pending' || tab === 'archived';
  const list = useQuery({ queryKey: wpKeys.policyList(listTab), queryFn: () => wpApi.policies(listTab), enabled: isListTab });
  const overview = useQuery({ queryKey: wpKeys.policyList('all'), queryFn: () => wpApi.policies('all') });
  const hol = useQuery({ queryKey: wpKeys.holidays(null), queryFn: () => wpApi.holidays(null) });
  const counts = list.data?.counts ?? overview.data?.counts;

  const setTab = (t: PageTab) => {
    setCat('ALL');
    setSearch('');
    setParams({ tab: t });
  };
  const openReader = (id: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (id) n.set('read', id);
      else n.delete('read');
      return n;
    });
  const openRow = (r: PolicyRow) => (r.isHolidayList ? setTab('holidays') : openReader(r.id));

  // Overview numbers (always from the full list, whatever tab is open).
  const all = overview.data?.items ?? [];
  const required = all.filter((r) => r.myState !== 'NA');
  const acked = required.filter((r) => r.myState === 'ACKNOWLEDGED').length;
  const pendingRows = required.filter((r) => r.myState === 'PENDING').sort((a, b) => Number(b.overdue) - Number(a.overdue));
  const overdue = pendingRows.filter((r) => r.overdue).length;
  const nextHoliday = useMemo(() => {
    for (const h of hol.data?.items ?? []) {
      const d = parseDay(h.date);
      if (d && daysFrom(d) >= 0) return { h, d, n: daysFrom(d) };
    }
    return null;
  }, [hol.data]);

  const rows = list.data?.items;
  const cats = useMemo(() => [...new Set((rows ?? []).map((r) => r.category))], [rows]);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (rows ?? []).filter((r) => (cat === 'ALL' || r.category === cat) && (!s || r.title.toLowerCase().includes(s) || catLabel(r.category).toLowerCase().includes(s)));
  }, [rows, cat, search]);

  const tabs: { value: PageTab; label: string; icon: IconName; count?: number | null }[] = [
    { value: 'all', label: 'All policies', icon: 'book', count: counts?.all ?? null },
    { value: 'pending', label: 'Pending for me', icon: 'hourglass', count: counts?.pending ?? null },
    { value: 'holidays', label: 'Holiday list', icon: 'sun' },
    // Managers see compliance for their own team (scoped by the API); HR sees everyone.
    ...(manage || overview.data?.complianceScope ? [{ value: 'compliance' as const, label: overview.data?.complianceScope === 'team' ? 'Team compliance' : 'Compliance', icon: 'shield' as IconName }] : []),
    ...(manage ? [{ value: 'archived' as const, label: 'Archived', icon: 'archive' as IconName, count: counts?.archived || null }] : []),
  ];

  return (
    <div data-screen-label="Policies & rulebook" className="stack" style={{ gap: 20 }}>
      <WorkHero
        icon="scroll"
        title="Policies & rulebook"
        sub="Official rules, HR policies, the holiday calendar and compliance guidelines. Some need your acknowledgement."
        kicker={
          <>
            <Icon name="shield" size={13} />
            Company handbook · always the latest version
          </>
        }
        actions={
          manage ? (
            <button className="btn btn-primary" onClick={() => setUpload(true)}>
              <Icon name="upload" size={16} />
              Upload policy
            </button>
          ) : undefined
        }
      />

      {isListTab && overview.data && (
        <StatTiles
          items={[
            { icon: 'book', tone: 'blue', label: 'Policies', value: overview.data.counts.all, sub: `${new Set(all.map((r) => r.category)).size} categories` },
            {
              icon: 'checkCircle',
              tone: 'green',
              label: 'Acknowledged',
              value: (
                <span className="tnum">
                  {acked}
                  <small className="pl-of"> / {required.length}</small>
                </span>
              ),
              sub: required.length ? `${Math.round((acked / required.length) * 100)}% of required reading` : 'Nothing to acknowledge',
            },
            { icon: 'hourglass', tone: pendingRows.length ? 'amber' : 'slate', label: 'Waiting for you', value: pendingRows.length, sub: overdue ? `${overdue} overdue — read today` : pendingRows.length ? 'Read and acknowledge' : 'All caught up' },
            {
              icon: 'sun',
              tone: 'violet',
              label: 'Next holiday',
              value: <span className="pl-next-val">{nextHoliday ? nextHoliday.h.name : '—'}</span>,
              sub: nextHoliday ? `${nextHoliday.h.date} · ${inDays(nextHoliday.n).toLowerCase()}` : 'No more holidays this year',
            },
          ]}
        />
      )}

      {isListTab && pendingRows.length > 0 && (
        <div className={`pl-banner${overdue ? ' is-bad' : ''}`}>
          <span className="pl-banner-ic" aria-hidden="true">
            <Icon name={overdue ? 'alert' : 'bell'} size={18} />
          </span>
          <div className="pl-banner-text">
            <b>
              {pendingRows.length} {pendingRows.length === 1 ? 'policy needs' : 'policies need'} your acknowledgement
            </b>
            <span>
              {pendingRows[0]!.title}
              {pendingRows[0]!.dueAt ? ` · ${pendingRows[0]!.overdue ? 'was due' : 'due'} ${dayMonthTime(pendingRows[0]!.dueAt)}` : ''}
              {pendingRows.length > 1 ? ` · and ${pendingRows.length - 1} more` : ''}
            </span>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => openReader(pendingRows[0]!.id)}>
            <Icon name="eye" size={14} />
            Read now
          </button>
        </div>
      )}

      <PillTabs<PageTab> label="Policies" tabs={tabs} value={tab} onChange={setTab} />

      {isListTab && (
        <div className="pcard wk-list-card">
          <SectionHead
            icon={tab === 'pending' ? 'hourglass' : tab === 'archived' ? 'archive' : 'book'}
            title={tab === 'pending' ? 'Waiting for your acknowledgement' : tab === 'archived' ? 'Archived policies' : 'Rulebook'}
            count={rows ? shown.length : undefined}
          />
          {(cats.length > 1 || (rows?.length ?? 0) > 4) && (
            <div className="wk-filterbar">
              {cats.length > 1 ? (
                <div className="pl-chips" role="group" aria-label="Category">
                  <button type="button" className={`pl-chip${cat === 'ALL' ? ' on' : ''}`} onClick={() => setCat('ALL')}>
                    All <span>{rows?.length ?? 0}</span>
                  </button>
                  {cats.map((c) => (
                    <button key={c} type="button" className={`pl-chip${cat === c ? ' on' : ''}`} style={tint(catOf(c).color)} onClick={() => setCat(cat === c ? 'ALL' : c)}>
                      <Icon name={catOf(c).icon} size={13} />
                      {catLabel(c)} <span>{rows?.filter((r) => r.category === c).length}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <span />
              )}
              {(rows?.length ?? 0) > 4 && <SearchBox value={search} onChange={setSearch} placeholder="Search policies" />}
            </div>
          )}
          {list.error && <ErrorBlock error={list.error} retry={() => void list.refetch()} />}
          {list.isLoading && <Loading />}
          {rows && !shown.length && (
            <div className="pl-empty">
              <span className="pl-empty-ic" aria-hidden="true">
                <Icon name={tab === 'pending' ? 'checkCircle' : 'scroll'} size={26} />
              </span>
              <b>{search || cat !== 'ALL' ? 'No policies match' : tab === 'pending' ? 'You’re all caught up' : tab === 'archived' ? 'No archived policies' : 'No policies published yet'}</b>
              <span>{search || cat !== 'ALL' ? 'Try another search or category.' : tab === 'pending' ? 'Nothing is waiting for your acknowledgement.' : tab === 'archived' ? 'Archived policies appear here.' : manage ? 'Upload the first policy to build your rulebook.' : 'HR will publish policies here.'}</span>
            </div>
          )}
          {shown.length > 0 && (
            <div className="pl-ledger">
              <div className="pl-ledger-h" aria-hidden="true">
                <span>Document</span>
                <span>Effective</span>
                <span>Status</span>
                <span />
              </div>
              {(cat === 'ALL' && cats.length > 1
                ? WP_POLICY_CATEGORIES.filter((c) => shown.some((r) => r.category === c)).map((c) => [c, shown.filter((r) => r.category === c)] as const)
                : [[null, shown] as const]
              ).map(([c, rs]) => (
                <div key={c ?? 'all'} className="pl-group" style={c ? tint(catOf(c).color) : undefined}>
                  {c && (
                    <div className="pl-group-h">
                      <Icon name={catOf(c).icon} size={14} />
                      {catLabel(c)}
                      <span>{rs.length}</span>
                    </div>
                  )}
                  {rs.map((r) => (
                    <PolicyLine key={r.id} r={r} onOpen={() => openRow(r)} />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {tab === 'holidays' && <HolidayTab />}
      {tab === 'compliance' && (manage || !!overview.data?.complianceScope) && <ComplianceTab onOpen={(id) => openReader(id)} canRemind={manage} />}

      {readId && <PolicyReader id={readId} onClose={() => openReader(null)} />}
      {upload && <UploadPolicyForm onClose={() => setUpload(false)} />}
    </div>
  );
}

function PolicyState({ r }: { r: PolicyRow }) {
  if (r.isHolidayList) return <HealthPill kind="idle">Reference</HealthPill>;
  if (r.status === 'ARCHIVED') return <HealthPill kind="idle">Archived</HealthPill>;
  if (r.myState === 'ACKNOWLEDGED')
    return (
      <HealthPill kind="good" title={r.acknowledgedAt ? `Acknowledged ${dayMonthTime(r.acknowledgedAt)}` : undefined}>
        You acknowledged
      </HealthPill>
    );
  if (r.myState === 'PENDING')
    return (
      <HealthPill kind={r.overdue ? 'bad' : 'warn'} title={r.dueAt ? `Due ${dayMonthTime(r.dueAt)}` : undefined}>
        {r.overdue ? 'Overdue · read now' : r.dueAt ? `Due ${dayMonthTime(r.dueAt)}` : 'Pending · read now'}
      </HealthPill>
    );
  return <HealthPill kind="done">For information</HealthPill>;
}

/** One policy as a ledger row: icon, title + meta, effective date, status, action. */
function PolicyLine({ r, onOpen }: { r: PolicyRow; onOpen: () => void }) {
  const c = catOf(r.category);
  const comp = ratio(r.compliance);
  return (
    <button type="button" className={`pl-line${r.myState === 'PENDING' ? (r.overdue ? ' is-overdue' : ' is-pending') : ''}`} style={tint(c.color)} onClick={onOpen}>
      <span className="pl-line-doc">
        <span className="pl-ic sm" aria-hidden="true">
          <Icon name={c.icon} size={16} />
        </span>
        <span className="pl-line-text">
          <b>
            {r.title}
            {r.version > 1 && <span className="pl-ver">v{r.version}</span>}
          </b>
          <span>
            {catLabel(r.category)} · {r.isHolidayList ? 'Reference list' : r.requiresAck ? 'Acknowledgement required' : 'Read only'}
          </span>
        </span>
      </span>
      <span className="pl-line-date tnum">
        <Icon name="calendar" size={13} />
        {r.updated}
      </span>
      <span className="pl-line-state">
        <PolicyState r={r} />
        {comp && (
          <span className="pl-line-comp" title="Team acknowledgement">
            <span className="nd-progress">
              <i style={{ width: `${comp[1] ? (comp[0] / comp[1]) * 100 : 0}%` }} />
            </span>
            <b className="tnum">
              {comp[0]}/{comp[1]}
            </b>
          </span>
        )}
      </span>
      <span className="pl-go">
        {r.isHolidayList ? 'View holidays' : r.myState === 'PENDING' ? 'Read & sign' : 'Open'}
        <Icon name="arrowRight" size={14} />
      </span>
    </button>
  );
}

// ── Reader ─────────────────────────────────────────────────────────────────

function ReadRing({ remaining, total }: { remaining: number; total: number }) {
  const r = 17;
  const c = 2 * Math.PI * r;
  const done = total ? (total - remaining) / total : 1;
  return (
    <span className={`pr-ring${remaining ? '' : ' done'}`} aria-hidden="true">
      <svg viewBox="0 0 40 40" width="44" height="44">
        <circle cx="20" cy="20" r={r} className="pr-ring-bg" />
        <circle cx="20" cy="20" r={r} className="pr-ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - done)} transform="rotate(-90 20 20)" />
      </svg>
      <span>{remaining ? `${remaining}s` : <Icon name="check" size={16} />}</span>
    </span>
  );
}

function PolicyReader({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const manage = can('policies.manage');
  const { data: p, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.policy(id), queryFn: () => wpApi.policy(id) });
  const [versionId, setVersionId] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [newVersion, setNewVersion] = useState(false);
  const [editAudience, setEditAudience] = useState(false);
  const [confirm, setConfirm] = useState<'archive' | null>(null);
  const opened = useRef(Date.now());
  /** Seconds still to wait per the server (which records the first open); counts down from `opened`. */
  const [serverWait, setServerWait] = useState<number | null>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !newVersion && !confirm && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, newVersion, confirm]);
  useEffect(() => {
    opened.current = Date.now();
    setSeconds(0);
    setChecked(false);
    const t = window.setInterval(() => setSeconds(Math.floor((Date.now() - opened.current) / 1000)), 1000);
    return () => window.clearInterval(t);
  }, [id]);

  const current = p?.versions.find((v) => v.isCurrent) ?? null;
  const shown = p?.versions.find((v) => v.id === (versionId ?? current?.id)) ?? current;
  const needsAck = !!p && p.myState === 'PENDING' && shown?.id === current?.id;
  const minRead = p?.minReadSeconds ?? 10;
  const remaining = Math.max(0, (serverWait ?? minRead) - seconds);
  // Tell the server the reader is open: the minimum read time is enforced from its first-open time.
  const currentId = needsAck ? current?.id : undefined;
  useEffect(() => {
    if (!currentId) return;
    let live = true;
    wpApi
      .openPolicy(currentId)
      .then((r) => {
        if (!live) return;
        opened.current = Date.now();
        setSeconds(0);
        setServerWait(r.remainingSeconds);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [currentId]);
  const c = catOf(p?.category ?? 'OTHER');
  const comp = ratio(p?.compliance ?? null);

  const inv = [wpKeys.policies, wpKeys.dashboard, wpKeys.todos];
  const ack = useAction(() => wpApi.acknowledge(current!.id, seconds), {
    success: 'Policy acknowledged',
    invalidate: inv,
    onSuccess: (d) => qc.setQueryData(wpKeys.policy(id), d),
  });
  const archive = useAction(() => wpApi.archivePolicy(id), { success: 'Policy archived', invalidate: inv, onSuccess: onClose });
  const restore = useAction(() => wpApi.restorePolicy(id), { success: 'Policy restored', invalidate: inv });

  const ver = shown?.version ?? p?.version ?? 1;
  const pct = comp && comp[1] ? (comp[0] / comp[1]) * 100 : 0;

  return (
    <div className="prx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !newVersion && !confirm && onClose()}>
      <section className="prx" role="dialog" aria-modal aria-label="Policy" data-screen-label="Policy reader" style={tint(c.color)}>
        <header className="prx-top">
          <button type="button" className="prx-back" onClick={onClose}>
            <Icon name="arrowLeft" size={16} />
            <span>Back to policies</span>
          </button>
          <span className="prx-sep" aria-hidden="true" />
          <div className="prx-title">
            {p && (
              <>
                <span className="prx-ic" aria-hidden="true">
                  <Icon name={c.icon} size={18} />
                </span>
                <div className="prx-title-text">
                  <span className="prx-kicker">
                    {catLabel(p.category)} · Version {ver}
                    {shown && !shown.isCurrent ? ' (older)' : ''}
                  </span>
                  <h2>{p.title}</h2>
                </div>
              </>
            )}
          </div>
          <div className="prx-acts">
            {shown?.fileId && (
              <>
                <a className="btn btn-ghost btn-sm prx-hide-sm" href={fileUrl(shown.fileId)} target="_blank" rel="noreferrer">
                  <Icon name="external" size={14} />
                  Open in new tab
                </a>
                <a className="btn btn-secondary btn-sm" href={fileUrl(shown.fileId)} download={`${p?.title ?? 'policy'} v${ver}.pdf`} aria-label="Download">
                  <Icon name="download" size={14} />
                  <span className="prx-hide-sm">Download</span>
                </a>
              </>
            )}
            <button className="nd-close" onClick={onClose} aria-label="Close">
              <Icon name="x" size={16} />
            </button>
          </div>
        </header>

        {isLoading && <Loading />}
        {error && <ErrorBlock error={error} retry={() => void refetch()} />}
        {p && (
          <div className="prx-body">
            <div className="prx-doc">
              {shown?.fileId ? (
                <iframe title={`${p.title} v${ver}`} src={`${fileUrl(shown.fileId)}#view=FitH`} />
              ) : (
                <div className="pr-nofile">
                  <Icon name="fileText" size={28} />
                  <span>No document attached to this version.</span>
                </div>
              )}
            </div>

            <aside className="prx-side">
              {needsAck && (
                <div className={`prx-card pr-ack${remaining ? '' : ' ready'}`}>
                  <div className="pr-ack-top">
                    <ReadRing remaining={remaining} total={minRead} />
                    <div className="pr-ack-main">
                      <b>{remaining ? 'Take a moment to read' : 'Confirm you have read it'}</b>
                      <span>{remaining ? `You can acknowledge in ${remaining} s` : p.dueAt ? `${p.overdue ? 'Was due' : 'Due'} ${dayMonthTime(p.dueAt)}` : 'Recorded with the date and version.'}</span>
                    </div>
                  </div>
                  <label className="row pr-ack-check" style={{ gap: 10, flexWrap: 'nowrap', opacity: remaining ? 0.55 : 1 }}>
                    <Check checked={checked} onChange={remaining ? undefined : setChecked} label="I have read and understood this policy" />
                    <span>I have read and understood this policy</span>
                  </label>
                  <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} disabled={!checked || !!remaining || ack.isPending} onClick={() => ack.mutate(undefined)}>
                    <Icon name="checkCircle" size={16} />
                    {ack.isPending ? 'Saving…' : 'Acknowledge policy'}
                  </button>
                </div>
              )}
              {p.myState === 'PENDING' && shown?.id !== current?.id && (
                <div className="wk-banner is-warn">
                  <Icon name="alert" size={16} />
                  <span>
                    You’re viewing an older version.{' '}
                    <button className="wp-link" onClick={() => setVersionId(null)}>
                      Switch to the current version
                    </button>{' '}
                    to acknowledge it.
                  </span>
                </div>
              )}
              {p.myState === 'ACKNOWLEDGED' && p.acknowledgedAt && (
                <div className="pr-acked">
                  <span className="pr-acked-ic" aria-hidden="true">
                    <Icon name="checkCircle" size={20} />
                  </span>
                  <div>
                    <b>You acknowledged this</b>
                    <span>
                      Version {p.version} · {dayMonthTime(p.acknowledgedAt)}
                    </span>
                  </div>
                </div>
              )}
              {!p.requiresAck && (
                <div className="wk-hint">
                  <Icon name="eye" size={15} />
                  <span>For your information — no acknowledgement is needed.</span>
                </div>
              )}

              {shown?.changeSummary && (
                <div className="pr-changed">
                  <Icon name="sparkle" size={16} />
                  <div>
                    <b>What changed in v{shown.version}</b>
                    <p>{shown.changeSummary}</p>
                  </div>
                </div>
              )}

              <div className="prx-card">
                <div className="nd-sec-title">
                  <Icon name="fileText" size={13} />
                  Details
                </div>
                <Facts
                  rows={[
                    { icon: c.icon, label: 'Category', value: catLabel(p.category) },
                    { icon: 'layers', label: 'Version', value: `v${ver}${shown?.isCurrent ? ' · current' : ''}` },
                    { icon: 'calendarCheck', label: 'Effective', value: longDay(shown?.effectiveFrom ? `${shown.effectiveFrom}T00:00:00Z` : null) },
                    { icon: 'user', label: 'Published by', value: shown?.publishedBy ?? '—', hide: !shown?.publishedBy },
                    { icon: 'clock', label: 'Published', value: shown?.publishedAt ? dayMonthTime(shown.publishedAt) : '—', hide: !shown?.publishedAt },
                    { icon: 'pen', label: 'Acknowledgement', value: p.requiresAck ? `Required · within ${p.ackDueDays} days` : 'Not needed' },
                    { icon: 'users', label: 'Applies to', value: p.audienceLabel, hide: !manage },
                    { icon: 'hourglass', label: 'Your due date', value: p.dueAt ? dayMonthTime(p.dueAt) : '—', hide: p.myState !== 'PENDING' || !p.dueAt },
                  ]}
                />
              </div>

              {p.versions.length > 1 && (
                <div className="prx-card">
                  <div className="nd-sec-title">
                    <Icon name="history" size={13} />
                    Version history
                  </div>
                  <div className="prx-vers" role="group" aria-label="Version history">
                    {p.versions.map((v) => (
                      <button key={v.id} type="button" className={`prx-ver${v.id === shown?.id ? ' on' : ''}`} onClick={() => setVersionId(v.id)}>
                        <span className="prx-ver-dot" aria-hidden="true" />
                        <span className="prx-ver-text">
                          <b>
                            Version {v.version}
                            {v.isCurrent && <i>Current</i>}
                          </b>
                          <span>Effective {longDay(`${v.effectiveFrom}T00:00:00Z`)}</span>
                          {v.changeSummary && <span className="prx-ver-sum">{v.changeSummary}</span>}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {manage && (
                <div className="prx-card pr-manage">
                  <div className="row-between">
                    <span className="nd-sec-title" style={{ margin: 0 }}>
                      <Icon name="settings" size={13} />
                      Manage
                    </span>
                    {comp && (
                      <span className="faint tnum" style={{ fontSize: 12.5 }}>
                        {comp[0]} / {comp[1]} acknowledged
                      </span>
                    )}
                  </div>
                  {comp && (
                    <div className="nd-progress">
                      <i style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {p.status !== 'ARCHIVED' ? (
                      <>
                        <button className="btn btn-secondary btn-sm" onClick={() => setNewVersion(true)}>
                          <Icon name="upload" size={14} />
                          New version
                        </button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setEditAudience(true)}>
                          <Icon name="users" size={14} />
                          Audience
                        </button>
                        <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setConfirm('archive')}>
                          <Icon name="archive" size={14} />
                          Archive
                        </button>
                      </>
                    ) : (
                      <button className="btn btn-secondary btn-sm" disabled={restore.isPending} onClick={() => restore.mutate(undefined)}>
                        <Icon name="refresh" size={14} />
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              )}
            </aside>
          </div>
        )}
        {newVersion && p && <NewVersionForm policy={p} onClose={() => setNewVersion(false)} />}
        {editAudience && p && <AudienceForm policy={p} onClose={() => setEditAudience(false)} />}
        {confirm === 'archive' && (
          <ConfirmDialog
            title="Archive this policy?"
            body="It is hidden from employees and reminders stop. Acknowledgement history is kept."
            confirmLabel="Archive"
            busy={archive.isPending}
            onConfirm={() => archive.mutate(undefined)}
            onClose={() => setConfirm(null)}
          />
        )}
      </section>
    </div>
  );
}

// ── Forms ──────────────────────────────────────────────────────────────────

const yesNo = [
  { value: 'Yes', label: 'Yes' },
  { value: 'No', label: 'No' },
];

function UploadPolicyForm({ onClose }: { onClose: () => void }) {
  const create = useAction((b: Record<string, unknown>) => wpApi.createPolicy(b), { success: 'Policy published', invalidate: [wpKeys.policies, wpKeys.dashboard] });
  const audience = useAudienceField();
  const fields: FieldDef[] = [
    { name: 'title', label: 'Title', type: 'text', required: true, span: 2 },
    { name: 'fileId', label: 'File', type: 'file', required: true, span: 2, category: 'policy', accept: 'application/pdf', hint: 'PDF, up to 20 MB' },
    { name: 'requiresAck', label: 'Require acknowledgement', type: 'select', required: true, options: yesNo },
    {
      name: 'category',
      label: 'Category',
      type: 'select',
      required: true,
      options: WP_POLICY_CATEGORIES.filter((c) => c !== 'HOLIDAY_LIST').map((c) => ({ value: c, label: WP_POLICY_CATEGORY_LABEL[c] })),
    },
    { name: 'effectiveFrom', label: 'Effective from', type: 'date' },
    { name: 'ackDueDays', label: 'Acknowledge within (days)', type: 'number', showIf: (v) => v.requiresAck !== 'No' },
    audience,
    { name: 'changeSummary', label: 'What changed', type: 'area', span: 2, placeholder: 'Optional summary shown above the document' },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="scroll">Upload policy</DialogTitle>}
      intro={
        <div className="wk-hint">
          <Icon name="bell" size={15} />
          <span>Everyone it applies to is notified when you publish. Policies that need acknowledgement show up in each employee’s to-do list until they confirm.</span>
        </div>
      }
      fields={fields}
      initial={{ requiresAck: 'Yes', category: 'HR', ackDueDays: 7 }}
      submitLabel="Publish"
      onClose={onClose}
      onSubmit={(v) =>
        create.mutateAsync({
          title: v.title,
          fileId: v.fileId,
          requiresAck: v.requiresAck !== 'No',
          category: v.category,
          effectiveFrom: v.effectiveFrom || null,
          ackDueDays: Number(v.ackDueDays) > 0 ? Number(v.ackDueDays) : 7,
          changeSummary: v.changeSummary || null,
          audiences: audienceRules(v.audience),
        })
      }
    />
  );
}

function NewVersionForm({ policy, onClose }: { policy: PolicyDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const save = useAction((b: Record<string, unknown>) => wpApi.newPolicyVersion(policy.id, b), {
    success: 'New version published',
    invalidate: [wpKeys.policies, wpKeys.dashboard],
    onSuccess: (d) => qc.setQueryData(wpKeys.policy(policy.id), d),
  });
  const fields: FieldDef[] = [
    { name: 'fileId', label: 'File', type: 'file', required: true, span: 2, category: 'policy', accept: 'application/pdf', hint: 'PDF, up to 20 MB' },
    { name: 'effectiveFrom', label: 'Effective from', type: 'date' },
    ...(policy.requiresAck ? [{ name: 'requiresReack', label: 'Require re-acknowledgement', type: 'select' as const, required: true, options: yesNo }] : []),
    { name: 'changeSummary', label: 'What changed', type: 'area', span: 2 },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="layers">New version of {policy.title}</DialogTitle>}
      intro={
        <div className="wk-hint">
          <Icon name="history" size={15} />
          <span>Earlier versions stay in the version history. With re-acknowledgement on, everyone confirms the new version again.</span>
        </div>
      }
      fields={fields}
      initial={{ requiresReack: 'Yes' }}
      submitLabel="Publish version"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync({ fileId: v.fileId, effectiveFrom: v.effectiveFrom || null, changeSummary: v.changeSummary || null, requiresReack: v.requiresReack !== 'No' })}
    />
  );
}

/** Change who the policy applies to: newcomers get a requirement, pending ones outside it are dropped. */
function AudienceForm({ policy, onClose }: { policy: PolicyDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const audience = useAudienceField();
  const save = useAction((b: { audiences: WpAudienceRule[] }) => wpApi.setPolicyAudience(policy.id, b.audiences), {
    success: 'Audience updated',
    invalidate: [wpKeys.policies, wpKeys.dashboard],
    onSuccess: (d) => qc.setQueryData(wpKeys.policy(policy.id), d),
  });
  return (
    <FormModal
      title={<DialogTitle icon="users">Who {policy.title} applies to</DialogTitle>}
      intro={
        <div className="wk-hint">
          <Icon name="bell" size={15} />
          <span>People added to the audience are asked to acknowledge the current version. Acknowledgements already given are kept.</span>
        </div>
      }
      fields={[audience]}
      initial={{ audience: audienceKeys(policy.audiences) }}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync({ audiences: audienceRules(v.audience) })}
    />
  );
}

// ── Holiday list ───────────────────────────────────────────────────────────

type Hol = WpHolidayRow & { d: Date; until: number; wk: ReturnType<typeof weekendNote> };

/** One soft accent per month (month header, row marker, calendar dots). */
const MONTH_COLOR = ['#2563eb', '#7c3aed', '#0d9488', '#16a34a', '#ca8a04', '#0891b2', '#4f46e5', '#059669', '#d97706', '#db2777', '#9333ea', '#dc2626'];
const monthTint = (m: number) => ({ '--mc': MONTH_COLOR[m] ?? '#2563eb' }) as CSSProperties;

/** Every holiday as an all-day event, for Google / Outlook / Apple calendars. */
function downloadIcs(items: Hol[], year: number) {
  const ymd = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const esc = (s: string) => s.replace(/[\\;,]/g, (m) => `\\${m}`);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lexisora HRMS//Holidays//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:Holidays ${year}`];
  for (const h of items) {
    const next = new Date(h.d.getFullYear(), h.d.getMonth(), h.d.getDate() + 1);
    lines.push('BEGIN:VEVENT', `UID:${h.id}@hrms`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${ymd(h.d)}`, `DTEND;VALUE=DATE:${ymd(next)}`, `SUMMARY:${esc(h.name)}`, `DESCRIPTION:${esc(`${h.typeLabel} holiday · ${h.location}`)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `holidays-${year}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readView(): 'list' | 'calendar' {
  try {
    return localStorage.getItem('holidays.view') === 'calendar' ? 'calendar' : 'list';
  } catch {
    return 'list';
  }
}

function HolidayTab() {
  const { toastError } = useToast();
  const [year, setYear] = useState<number | null>(null);
  const [kind, setKind] = useState<'ALL' | 'MANDATORY' | 'OPTIONAL'>('ALL');
  const [view, setView] = useState<'list' | 'calendar'>(readView);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.holidays(year), queryFn: () => wpApi.holidays(year) });
  const y = data?.year ?? year ?? new Date().getFullYear();

  const items = useMemo<Hol[]>(
    () =>
      (data?.items ?? []).flatMap((h) => {
        const d = parseDay(h.date);
        return d ? [{ ...h, d, until: daysFrom(d), wk: weekendNote(d) }] : [];
      }),
    [data],
  );
  const shown = items.filter((h) => kind === 'ALL' || h.type === kind);
  const next = items.find((h) => h.until >= 0) ?? null;
  const mandatory = items.filter((h) => h.type === 'MANDATORY').length;
  const upcoming = items.filter((h) => h.until >= 0).length;
  const longWeekends = items.filter((h) => h.wk?.label === 'Long weekend').length;
  const bridges = items.filter((h) => h.wk?.label === 'Bridge day').length;

  const byMonth = useMemo(() => {
    const m = new Map<number, Hol[]>();
    for (const h of shown) m.set(h.d.getMonth(), [...(m.get(h.d.getMonth()) ?? []), h]);
    return [...m.entries()];
  }, [shown]);

  const setViewKept = (v: 'list' | 'calendar') => {
    setView(v);
    try {
      localStorage.setItem('holidays.view', v);
    } catch {
      /* private mode */
    }
  };

  return (
    <div className="stack" style={{ gap: 18 }}>
      {error && <ErrorBlock error={error} retry={() => void refetch()} />}
      {isLoading && <Loading />}

      {data && (
        <div className="hl-top">
          <div className={`hl-next${next ? ' is-fill' : ''}`} style={next ? monthTint(next.d.getMonth()) : undefined}>
            {next ? (
              <>
                <span className="hl-next-wm" aria-hidden="true">
                  <FestivalArt name={next.name} size={170} />
                </span>
                <span className="hl-next-art" aria-hidden="true">
                  <FestivalArt name={next.name} size={44} />
                </span>
                <div className="hl-next-date">
                  <span>{MONTHS[next.d.getMonth()]}</span>
                  <b className="tnum">{next.d.getDate()}</b>
                </div>
                <div className="hl-next-text">
                  <span className="hl-next-k">{next.until === 0 ? 'Today is a holiday' : 'Next holiday'}</span>
                  <h3>{next.name}</h3>
                  <span className="hl-next-sub">
                    {next.day} · {next.typeLabel}
                    {next.wk && next.wk.label !== 'On a weekend' ? ` · ${next.wk.label}` : ''}
                  </span>
                </div>
                <div className="hl-next-count">
                  <b className="tnum">{next.until}</b>
                  <span>{next.until === 1 ? 'day to go' : next.until === 0 ? 'enjoy!' : 'days to go'}</span>
                </div>
              </>
            ) : (
              <div className="hl-next-text">
                <span className="hl-next-k">Holiday list {y}</span>
                <h3>{items.length ? `That’s every holiday for ${y}` : `No holidays published for ${y} yet`}</h3>
                <span className="hl-next-sub">{items.length ? 'Next year’s list appears here as soon as HR publishes it.' : 'HR maintains the list under Leave setup → Holidays.'}</span>
              </div>
            )}
          </div>
          <StatTiles
            items={[
              { icon: 'calendar', tone: 'blue', label: `Holidays in ${y}`, value: items.length, sub: `${mandatory} mandatory · ${items.length - mandatory} optional` },
              { icon: 'hourglass', tone: 'slate', label: 'Still to come', value: upcoming, sub: upcoming ? `Next: ${next?.name}` : 'All done for the year' },
              { icon: 'sun', tone: 'slate', label: 'Long weekends', value: longWeekends, sub: bridges ? `+${bridges} bridge ${bridges === 1 ? 'day' : 'days'} for a 4-day break` : 'Friday or Monday holidays' },
              { icon: 'star', tone: 'slate', label: 'Optional (restricted)', value: items.length - mandatory, sub: 'Take against your leave plan' },
            ]}
          />
        </div>
      )}

      {data && (
        <div className="pcard wk-list-card">
          <SectionHead
            icon="calendar"
            title={`Holiday calendar ${y}`}
            count={shown.length}
            end={
              <span className="pl-view" role="group" aria-label="View">
                <button type="button" className={view === 'list' ? 'on' : ''} onClick={() => setViewKept('list')} aria-pressed={view === 'list'} title="Table">
                  <Icon name="listChecks" size={15} />
                </button>
                <button type="button" className={view === 'calendar' ? 'on' : ''} onClick={() => setViewKept('calendar')} aria-pressed={view === 'calendar'} title="Year at a glance">
                  <Icon name="grid" size={15} />
                </button>
              </span>
            }
          />
          <div className="wk-filterbar">
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              {data.years.length > 1 && <Seg options={data.years.map((x) => ({ value: String(x), label: String(x) }))} value={String(y)} onChange={(v) => setYear(Number(v))} />}
              <Seg
                options={[
                  { value: 'ALL', label: 'All' },
                  { value: 'MANDATORY', label: 'Mandatory' },
                  { value: 'OPTIONAL', label: 'Optional' },
                ]}
                value={kind}
                onChange={(v) => setKind(v as typeof kind)}
              />
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-ghost btn-sm" disabled={!items.length} onClick={() => downloadIcs(items, y)} title="Add every holiday to Google, Outlook or Apple Calendar">
                <Icon name="calendarPlus" size={14} />
                Add to calendar
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => void download(`/policies/holidays/${y}/pdf`).catch(toastError)}>
                <Icon name="download" size={14} />
                Download PDF
              </button>
            </div>
          </div>

          {!shown.length && (
            <div className="pl-empty">
              <span className="pl-empty-ic" aria-hidden="true">
                <Icon name="calendar" size={26} />
              </span>
              <b>{items.length ? 'No holidays match' : `No holidays have been published for ${y} yet`}</b>
              <span>{items.length ? 'Try another filter.' : 'HR maintains the list under Leave setup → Holidays.'}</span>
            </div>
          )}

          {view === 'list' && shown.length > 0 && (
            <div className="hl-table-wrap">
              <table className="hl-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Day</th>
                    <th>Holiday</th>
                    <th>Type</th>
                    <th>Location</th>
                    <th className="hl-r">Status</th>
                  </tr>
                </thead>
                {byMonth.map(([m, hs]) => (
                  <tbody key={m} style={monthTint(m)}>
                    <tr className="hl-mrow">
                      <td colSpan={6}>
                        <span className="hl-mname">{MONTHS_LONG[m]}</span>
                        <span className="hl-mcount">
                          {hs.length} {hs.length === 1 ? 'holiday' : 'holidays'}
                        </span>
                      </td>
                    </tr>
                    {hs.map((h) => {
                      const past = h.until < 0;
                      return (
                        <tr key={h.id} className={`hl-row${h.id === next?.id ? ' is-next' : ''}`}>
                          <td className="hl-dcell tnum">
                            <b>{h.d.getDate()}</b> {MONTHS[m]}
                          </td>
                          <td>{h.day}</td>
                          <td className="hl-ncell">
                            {h.name}
                            {h.id === next?.id && <span className="hl-next-badge">Up next</span>}
                            {h.wk && !past && h.wk.label !== 'On a weekend' && (
                              <span className="hl-wk" title={h.wk.tip}>
                                {h.wk.label}
                              </span>
                            )}
                          </td>
                          <td>
                            <span className={`hl-type${h.type === 'MANDATORY' ? ' is-m' : ''}`}>{h.typeLabel}</span>
                          </td>
                          <td className="hl-loc">{h.location}</td>
                          <td className="hl-r hl-when">{past ? 'Done' : inDays(h.until)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                ))}
              </table>
            </div>
          )}
          {view === 'calendar' && shown.length > 0 && <YearGrid year={y} items={shown} />}

          <div className="wk-hint">
            <Icon name="lifebuoy" size={15} />
            <span>Mandatory holidays are paid days off for everyone; optional (restricted) holidays can be taken against your leave plan. The list is maintained by HR under Leave setup → Holidays.</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Twelve mini months; holidays are marked in that month's colour. */
function YearGrid({ year, items }: { year: number; items: Hol[] }) {
  const today = startOfToday();
  const byKey = new Map(items.map((h) => [`${h.d.getMonth()}-${h.d.getDate()}`, h]));
  return (
    <div className="hl-year">
      {MONTHS_LONG.map((name, m) => {
        const first = new Date(year, m, 1);
        const offset = (first.getDay() + 6) % 7;
        const days = new Date(year, m + 1, 0).getDate();
        const count = items.filter((h) => h.d.getMonth() === m).length;
        return (
          <div key={m} className={`hl-mini${count ? ' has' : ''}`} style={monthTint(m)}>
            <div className="hl-mini-h">
              <b>{name}</b>
              {count > 0 && <span>{count}</span>}
            </div>
            <div className="hl-mini-grid">
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                <span key={`h${i}`} className="hl-mini-wd">
                  {d}
                </span>
              ))}
              {Array.from({ length: offset }, (_, i) => (
                <span key={`e${i}`} />
              ))}
              {Array.from({ length: days }, (_, i) => {
                const day = i + 1;
                const h = byKey.get(`${m}-${day}`);
                const wd = (offset + i) % 7;
                const isToday = today.getFullYear() === year && today.getMonth() === m && today.getDate() === day;
                return (
                  <span key={day} className={`hl-mini-d${h ? ' hol' : ''}${wd >= 5 ? ' we' : ''}${isToday ? ' today' : ''}`} title={h ? `${h.name} · ${h.typeLabel}` : undefined}>
                    {day}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── Compliance ─────────────────────────────────────────────────────────────

function ComplianceTab({ onOpen, canRemind }: { onOpen: (id: string) => void; canRemind: boolean }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.compliance, queryFn: wpApi.compliance });
  const [sel, setSel] = useState<PolicyComplianceRow | null>(null);
  const rows = data ?? [];
  const req = rows.reduce((s, r) => s + r.required, 0);
  const ackd = rows.reduce((s, r) => s + r.acknowledged, 0);
  const od = rows.reduce((s, r) => s + r.overdue, 0);
  const pend = rows.reduce((s, r) => s + r.pending, 0);
  const cols: Column<PolicyComplianceRow>[] = [
    {
      key: 't',
      header: 'Policy',
      render: (r) => (
        <span className="pl-doc-text">
          <b>{r.title}</b>
          {r.version > 1 && <span>Version {r.version}</span>}
        </span>
      ),
    },
    { key: 'r', header: 'Required', num: true, render: (r) => r.required },
    { key: 'a', header: 'Acknowledged', num: true, render: (r) => r.acknowledged },
    { key: 'p', header: 'Pending', num: true, render: (r) => r.pending },
    { key: 'o', header: 'Overdue', num: true, render: (r) => (r.overdue ? <HealthPill kind="bad">{r.overdue}</HealthPill> : <span className="faint">0</span>) },
    { key: 'c', header: 'Compliance', render: (r) => <Progress pct={r.pct} /> },
  ];
  return (
    <>
      {error && <ErrorBlock error={error} retry={() => void refetch()} />}
      {data && (
        <StatTiles
          items={[
            { icon: 'shield', tone: 'blue', label: 'Overall compliance', value: `${req ? Math.round((ackd / req) * 100) : 100}%`, sub: `${ackd} of ${req} acknowledgements` },
            { icon: 'scroll', tone: 'violet', label: 'Tracked policies', value: rows.length, sub: 'Need acknowledgement' },
            { icon: 'hourglass', tone: pend ? 'amber' : 'slate', label: 'Pending', value: pend, sub: 'Still within the due date' },
            { icon: 'alert', tone: od ? 'amber' : 'green', label: 'Overdue', value: od, sub: od ? 'Send a reminder from the policy' : 'Nobody is late' },
          ]}
        />
      )}
      <div className="pcard wk-list-card">
        <SectionHead icon="shield" title="Acknowledgement tracker" count={data ? rows.length : undefined} />
        <div className="ptable wk-ptable">
          <DataTable columns={cols} rows={data} rowKey={(r) => r.id} loading={isLoading} onRowClick={setSel} empty="No policies require acknowledgement." />
        </div>
      </div>
      {sel && <ComplianceDrawer row={sel} canRemind={canRemind} onClose={() => setSel(null)} onOpen={() => onOpen(sel.id)} />}
    </>
  );
}

function ComplianceDrawer({ row, canRemind, onClose, onOpen }: { row: PolicyComplianceRow; canRemind: boolean; onClose: () => void; onOpen: () => void }) {
  const { toastError } = useToast();
  const [state, setState] = useState<'pending' | 'overdue' | 'done'>('pending');
  const { data, isLoading } = useQuery({ queryKey: wpKeys.compliancePeople(row.id, state), queryFn: () => wpApi.compliancePeople(row.id, state) });
  const remind = useAction(() => wpApi.remindPolicy(row.id), {
    success: (r) => (r.reminded ? `Reminder sent to ${r.reminded} ${r.reminded === 1 ? 'person' : 'people'}` : 'Everyone pending was reminded in the last 24 hours'),
    invalidate: [wpKeys.compliance],
  });
  const people = useMemo(() => data ?? [], [data]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="wp-drawer-backdrop">
      <aside className="wp-drawer nd" role="dialog" aria-modal aria-label="Compliance" onMouseDown={(e) => e.stopPropagation()}>
        <header className="nd-hero">
          <div className="nd-hero-top">
            <span className="nd-scope" aria-hidden="true">
              <Icon name="shield" size={22} />
            </span>
            <div className="nd-tags">
              <HealthPill kind={row.overdue ? 'bad' : row.pct >= 100 ? 'good' : 'warn'}>{row.pct}% compliant</HealthPill>
            </div>
            <button className="nd-close" onClick={onClose} aria-label="Close">
              <Icon name="x" size={16} />
            </button>
          </div>
          <h2 className="nd-title">{row.title}</h2>
          <div className="nd-meta">
            <span>
              <Icon name="checkCircle" size={13} />
              {row.acknowledged} / {row.required} acknowledged
            </span>
            <span>
              <Icon name="alert" size={13} />
              {row.overdue} overdue
            </span>
          </div>
        </header>
        <div className="nd-body">
          <div className="nd-progress">
            <i style={{ width: `${row.pct}%` }} />
          </div>
          <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <Seg
              options={[
                { value: 'pending', label: `Pending · ${row.pending}` },
                { value: 'overdue', label: `Overdue · ${row.overdue}` },
                { value: 'done', label: `Done · ${row.acknowledged}` },
              ]}
              value={state}
              onChange={(v) => setState(v as typeof state)}
            />
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-ghost btn-sm" onClick={() => void download(`/policies/${row.id}/compliance/csv`).catch(toastError)}>
                <Icon name="download" size={14} />
                Export CSV
              </button>
              {canRemind && (
                <button className="btn btn-secondary btn-sm" disabled={!row.pending || remind.isPending} onClick={() => remind.mutate(undefined)}>
                  <Icon name="bell" size={14} />
                  Remind
                </button>
              )}
            </div>
          </div>
          {isLoading && <Loading />}
          <div>
            {people.map((x: PolicyCompliancePerson) => (
              <div key={x.employeeId} className="wp-person">
                <span className="avatar" style={{ width: 28, height: 28, fontSize: 11 }}>
                  {x.initials}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>{x.name}</div>
                  <div className="faint" style={{ fontSize: 12 }}>
                    {x.department ?? '—'}
                    {x.lastRemindedAt && !x.acknowledgedAt ? ` · reminded ${dayMonthTime(x.lastRemindedAt)}` : ''}
                  </div>
                </div>
                <span style={{ fontSize: 12.5 }} className="tnum">
                  {x.acknowledgedAt ? <HealthPill kind="good">{dayMonthTime(x.acknowledgedAt)}</HealthPill> : x.overdue ? <HealthPill kind="bad">Overdue</HealthPill> : `Due ${dayMonthTime(x.dueAt)}`}
                </span>
              </div>
            ))}
            {data && !people.length && <div className="faint" style={{ fontSize: 13, padding: '8px 0' }}>{state === 'done' ? 'No acknowledgements yet.' : 'Nobody here — all caught up.'}</div>}
          </div>
          <button className="btn btn-soft btn-sm" style={{ alignSelf: 'flex-start' }} onClick={onOpen}>
            <Icon name="eye" size={14} />
            Open the policy
          </button>
        </div>
      </aside>
    </div>
  );
}
