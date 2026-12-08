import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeviceRow, DevicesQuery } from '@lexisora/shared';
import { onRealtime } from '@/lib/socket';
import { DataTable, Pager, type Column } from '@/components/table';
import { ErrorBlock, Tag } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { SearchBox } from '@/components/premium';
import { RcAvatar, RcEmpty, RcFigure, RcHero, RcSeg, type RcTone } from '@/modules/people/recruit-ui';
import { formatDate } from '@lexisora/shared';
import { ago, trackerApi, trackerKeys } from '../api';
import { DeviceStatusTag, HrDecisionDialog, RevokeDeviceDialog } from '../components';
import '../tracker.css';

type Tab = DevicesQuery['tab'];
const TABS: Tab[] = ['all', 'active', 'pending', 'stale', 'revoked'];
const TAB_LABEL: Record<Tab, string> = { all: 'All', active: 'Active', pending: 'Awaiting HR', stale: 'Not seen 7 days', revoked: 'Revoked' };
const TAB_ICON: Record<Tab, IconName> = { all: 'laptop', active: 'checkCircle', pending: 'hourglass', stale: 'alert', revoked: 'xCircle' };
const TAB_TONE: Record<Tab, RcTone> = { all: 'blue', active: 'green', pending: 'amber', stale: 'red', revoked: 'slate' };

/** HR / Admin fleet view of desktop trackers: pending approvals, stale devices, revoke. */
export default function DevicesAdminPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.includes(params.get('tab') as Tab) ? params.get('tab') : 'all') as Tab;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [revoking, setRevoking] = useState<DeviceRow | null>(null);
  const [deciding, setDeciding] = useState<DeviceRow | null>(null);
  const qc = useQueryClient();

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    const off = onRealtime('notification', () => void qc.invalidateQueries({ queryKey: trackerKeys.admin }));
    return off;
  }, [qc]);

  const query = useQuery({
    queryKey: [...trackerKeys.admin, tab, page, q],
    queryFn: () => trackerApi.adminDevices({ tab, page, pageSize: 25, q: q || undefined }),
    placeholderData: keepPreviousData,
  });
  const d = query.data;
  const c = d?.counts;
  const invalidate = [trackerKeys.admin];
  const setTab = (t: Tab) => {
    setPage(1);
    const p = new URLSearchParams(params);
    if (t === 'all') p.delete('tab');
    else p.set('tab', t);
    setParams(p, { replace: true });
  };

  const columns: Column<DeviceRow>[] = [
    {
      key: 'emp',
      header: 'Employee',
      render: (r) =>
        r.employee ? (
          <span className="em-person">
            <RcAvatar name={r.employee.name} size={36} />
            <span className="em-person-text">
              <b>{r.employee.name}</b>
              <small>
                {r.employee.empCode} · {r.employee.workMode === 'OFFICE' ? 'Office' : r.employee.workMode === 'HYBRID' ? 'Hybrid' : 'Remote'}
              </small>
            </span>
          </span>
        ) : (
          '—'
        ),
    },
    { key: 'device', header: 'Device', render: (r) => <span className="row" style={{ gap: 7, flexWrap: 'nowrap' }}><Icon name="laptop" size={15} /><strong style={{ letterSpacing: '0.02em' }}>{r.hostname}</strong></span> },
    { key: 'os', header: 'OS', render: (r) => r.os },
    {
      key: 'ver',
      header: 'Version',
      render: (r) => (
        <span className="row" style={{ gap: 6 }}>
          v{r.appVersion} {r.outdated && <Tag tone="outline">Update available</Tag>}
        </span>
      ),
    },
    { key: 'paired', header: 'Paired', render: (r) => (r.pairedAt ? formatDate(r.pairedAt) : '—') },
    { key: 'seen', header: 'Last seen', render: (r) => (r.status === 'ACTIVE' ? ago(r.lastSeenAt) : r.revokedAt ? formatDate(r.revokedAt) : '—') },
    { key: 'queue', header: 'Queue', num: true, render: (r) => (r.status === 'ACTIVE' ? r.queueDepth : '—') },
    { key: 'status', header: 'Status', render: (r) => <span title={r.revokeReason ?? undefined}><DeviceStatusTag d={r} /></span> },
    {
      key: 'act',
      header: '',
      render: (r) =>
        r.status === 'AWAITING_HR' ? (
          <button className="btn btn-primary btn-sm" onClick={() => setDeciding(r)}>
            Review
          </button>
        ) : r.status === 'ACTIVE' ? (
          <button className="btn btn-ghost btn-sm" onClick={() => setRevoking(r)}>
            <Icon name="xCircle" size={14} />
            Revoke
          </button>
        ) : null,
    },
  ];

  return (
    <div className="stack rc-page em-page" style={{ gap: 18 }} data-screen-label="Tracker devices">
      <RcHero
        icon="laptop"
        title="Tracker devices"
        sub="Desktop trackers paired to employee accounts. Approve pairings over the 2-device limit, spot laptops that stopped syncing and revoke lost or returned ones."
        aside={
          <div className="rc-figs">
            {(['active', 'pending', 'stale', 'revoked'] as Tab[]).map((t) => (
              <RcFigure key={t} value={c ? c[t] : '—'} label={t === 'active' && d?.latestVersion ? `Active · latest v${d.latestVersion}` : TAB_LABEL[t]} icon={TAB_ICON[t]} tone={TAB_TONE[t]} on={tab === t} onClick={() => setTab(tab === t ? 'all' : t)} />
            ))}
          </div>
        }
      />
      <div className="rc-toolbar">
        <RcSeg<Tab> label="Device status" value={tab} onChange={setTab} options={TABS.map((t) => ({ value: t, label: TAB_LABEL[t], icon: TAB_ICON[t], count: c ? c[t] : undefined }))} />
        <SearchBox value={search} onChange={setSearch} placeholder="Search employee or device" />
      </div>
      {query.error ? (
        <ErrorBlock error={query.error} retry={() => void query.refetch()} />
      ) : d && d.items.length === 0 ? (
        <RcEmpty icon="laptop" title={tab === 'pending' ? 'No pairing requests are waiting for HR.' : 'No devices match.'}>
          {q ? 'Try another name or hostname.' : 'Devices appear here once employees pair the desktop tracker.'}
        </RcEmpty>
      ) : (
        <div className={`rc-table em-table${query.isFetching && !query.isLoading ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={d?.items} loading={query.isLoading} rowKey={(r) => r.id} mobileCards empty={tab === 'pending' ? 'No pairing requests are waiting for HR.' : 'No devices match.'} />
        </div>
      )}
      {d && <Pager page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />}
      <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>
        Employees pair their own laptops from Profile → Devices using the code the tracker shows. Revoking signs the tracker out within seconds; events recorded before the revoke still sync.
      </p>
      {revoking && <RevokeDeviceDialog device={revoking} reasonRequired invalidate={invalidate} onClose={() => setRevoking(null)} />}
      {deciding && <HrDecisionDialog device={deciding} invalidate={invalidate} onClose={() => setDeciding(null)} />}
    </div>
  );
}
