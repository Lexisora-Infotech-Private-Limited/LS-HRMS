import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatINRCompact, type ProjectKpis, type ProjectRow } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { Icon } from '@/components/icons';
import { DataTable, Pager, type Column } from '@/components/table';
import { ErrorBlock } from '@/components/ui';
import { hours, workApi, workKeys } from '../api';
import { CreateProjectModal, HealthPill, Monogram, Person, PillTabs, Progress, SearchBox, StatTiles, WorkHero, projectHealth } from '../components';
import '../work.css';

const BILLABLE_SOURCE_HINT: Record<ProjectKpis['billableSource'], string> = {
  timesheets: 'From timesheets',
  tracker: 'From the desktop tracker',
  mixed: 'From timesheets and the desktop tracker',
  none: 'No billable work logged',
};

type Tab = 'live' | 'active' | 'planning' | 'closed';
const TAB_STATUS: Record<Tab, string | undefined> = { live: undefined, active: 'ACTIVE', planning: 'PLANNING,ON_HOLD', closed: 'COMPLETED,CANCELLED' };

export default function ProjectsPage() {
  const nav = useNavigate();
  const can = useCan();
  const [tab, setTab] = useState<Tab>('live');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const kpis = useQuery({ queryKey: workKeys.kpis, queryFn: workApi.kpis });
  const list = useQuery({
    queryKey: [...workKeys.projects, tab, q, page],
    queryFn: () => workApi.projects({ status: TAB_STATUS[tab], q: q || undefined, page, pageSize: 25 }),
  });
  const k = kpis.data;
  const columns: Column<ProjectRow>[] = [
    {
      key: 'name',
      header: 'Project',
      render: (r) => (
        <div className="wk-proj">
          <Monogram text={r.key} seed={r.key} />
          <div className="wk-proj-text">
            <div className="wk-proj-name">{r.name}</div>
            <div className="wk-proj-meta">
              <span className="wk-key">{r.key}</span>
              {r.deadline && (
                <span className="wk-due">
                  <Icon name="calendar" size={12} />
                  due {new Date(r.deadline).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                </span>
              )}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'client',
      header: 'Client',
      render: (r) => (
        <span className="wk-client">
          <Icon name="briefcase" size={14} />
          {r.clientName}
        </span>
      ),
    },
    { key: 'lead', header: 'Lead', render: (r) => <Person name={r.leadName} /> },
    { key: 'progress', header: 'Progress', render: (r) => <Progress pct={r.progressPct} /> },
    {
      key: 'hours',
      header: 'Estimated vs logged',
      render: (r) => (
        <span className="wk-hours tnum">
          <b>{hours(r.estimatedMinutes, '0h')}</b>
          <span className="wk-hours-sep">/</span>
          <span>{hours(r.loggedMinutes, '0h')}</span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <HealthPill kind={projectHealth(r.status, r.health)} title={r.healthReason ?? undefined}>
          {r.statusLabel}
        </HealthPill>
      ),
    },
    { key: 'go', header: '', width: '40px', render: () => <span className="wk-row-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span> },
  ];
  return (
    <div data-screen-label="Projects" className="stack wk-page" style={{ gap: 20 }}>
      <WorkHero
        icon="folder"
        title="Projects"
        sub="Every client and internal project, with its modules, team and estimate."
        actions={
          <>
            {can('clients.manage') && (
              <button className="btn btn-secondary" onClick={() => nav('/clients')}>
                <Icon name="building" size={15} />Clients
              </button>
            )}
            {can('projects.manage') && (
              <button className="btn btn-primary" onClick={() => setCreating(true)}>
                <Icon name="plus" size={15} />Create project
              </button>
            )}
          </>
        }
      />
      {kpis.error ? (
        <ErrorBlock error={kpis.error} retry={() => void kpis.refetch()} />
      ) : (
        <StatTiles
          items={[
            { icon: 'rocket', tone: 'blue', label: 'Active', value: k ? k.active : '…', sub: k ? `${k.dueThisMonth} due this month` : '' },
            {
              icon: 'clock',
              tone: 'violet',
              label: `Billable hours (${k ? k.monthLabel.split(' ')[0] : '…'})`,
              value: k ? Math.round(k.billableMinutes / 60).toLocaleString('en-IN') : '…',
              sub: k ? (
                <span title={k.rateMissing.length ? `No rate set: ${k.rateMissing.join(', ')}` : BILLABLE_SOURCE_HINT[k.billableSource]}>
                  {k.billablePaise != null ? `${formatINRCompact(k.billablePaise)} billable${k.rateMissing.length ? ' · rate missing' : ''}` : BILLABLE_SOURCE_HINT[k.billableSource]}
                </span>
              ) : '',
            },
            { icon: 'target', tone: k && k.atRisk > 0 ? 'amber' : 'green', label: 'On track', value: k ? k.onTrack : '…', sub: k ? `${k.atRisk} at risk` : '' },
          ]}
        />
      )}
      <div className="pcard wk-list-card">
        <div className="wk-filterbar">
          <PillTabs<Tab>
            label="Project status"
            value={tab}
            onChange={(t) => { setTab(t); setPage(1); }}
            tabs={[
              { value: 'live', label: 'All', icon: 'grid' },
              { value: 'active', label: 'Active', icon: 'activity' },
              { value: 'planning', label: 'Planning & on hold', icon: 'hourglass' },
              { value: 'closed', label: 'Closed', icon: 'checkCircle' },
            ]}
          />
          <SearchBox placeholder="Search project, key or client" value={q} onChange={(v) => { setQ(v); setPage(1); }} />
        </div>
        {list.error ? (
          <ErrorBlock error={list.error} retry={() => void list.refetch()} />
        ) : (
          <div className={`ptable wk-ptable${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
            <DataTable columns={columns} rows={list.data?.items} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={(r) => nav(`/projects/${r.id}`)} empty="No projects match." />
          </div>
        )}
        {list.data && <div className="wk-list-foot"><Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /></div>}
      </div>
      {creating && <CreateProjectModal onClose={() => setCreating(false)} />}
    </div>
  );
}
