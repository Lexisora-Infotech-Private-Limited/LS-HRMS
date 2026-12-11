import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type ResignationDto, type ResignationStatusKey } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { Icon } from '@/components/icons';
import { DialogTitle, HealthPill, Person, PillTabs, SectionHead, StatTiles, WorkHero, type Health, type StatItem } from '@/components/premium';
import { DataTable, type Column } from '@/components/table';
import { ErrorBlock, Loading } from '@/components/ui';
import { peopleKeys } from '../api';
import { lifecycleApi, lifecycleKeys } from '../lifecycle-api';
import '../resignations.css';

type Tab = 'SUBMITTED' | 'ALL';
const PILL: Record<ResignationStatusKey, Health> = { SUBMITTED: 'warn', ACCEPTED: 'done', DECLINED: 'bad', WITHDRAWN: 'idle' };

/** Earliest YYYY-MM-DD value in a list, or null. */
const earliest = (xs: (string | null)[]) => xs.filter((x): x is string => !!x).sort()[0] ?? null;

/** Tiles computed from the rows the current tab already loaded. */
function stats(tab: Tab, rows: ResignationDto[]): StatItem[] {
  const n = (s: ResignationStatusKey) => rows.filter((r) => r.status === s).length;
  if (tab === 'SUBMITTED') {
    const oldest = earliest(rows.map((r) => r.submittedOn));
    const nearest = earliest(rows.map((r) => r.proposedLastDay));
    return [
      { label: 'Waiting for HR', value: rows.length, sub: rows.length ? 'accept or decline' : 'all decided', icon: 'hourglass', tone: rows.length ? 'amber' : 'green' },
      { label: 'Oldest request', value: oldest ? formatDate(oldest) : '—', sub: oldest ? 'submitted on' : 'nothing waiting', icon: 'history', tone: 'slate' },
      { label: 'Earliest proposed last day', value: nearest ? formatDate(nearest) : '—', sub: nearest ? 'among waiting requests' : 'notice period applies', icon: 'calendar', tone: 'violet' },
    ];
  }
  return [
    { label: 'Resignations', value: rows.length, sub: 'in the list', icon: 'layers', tone: 'blue' },
    { label: 'Waiting for HR', value: n('SUBMITTED'), icon: 'hourglass', tone: n('SUBMITTED') ? 'amber' : 'green' },
    { label: 'Accepted', value: n('ACCEPTED'), sub: 'notice period started', icon: 'checkCircle', tone: 'violet' },
    { label: 'Declined · withdrawn', value: n('DECLINED') + n('WITHDRAWN'), icon: 'xCircle', tone: 'slate' },
  ];
}

/** HR: resignations submitted by employees. Accepting opens the exit checklist (notice period). */
export default function ResignationsPage() {
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>('SUBMITTED');
  const [deciding, setDeciding] = useState<{ r: ResignationDto; decision: 'ACCEPT' | 'DECLINE' } | null>(null);
  const q = useQuery({ queryKey: lifecycleKeys.resignations(tab), queryFn: () => lifecycleApi.resignations(tab) });
  // Tab counts from whatever each tab has already loaded (enabled: false = cache only, no extra request).
  const waitingCache = useQuery({ queryKey: lifecycleKeys.resignations('SUBMITTED'), queryFn: () => lifecycleApi.resignations('SUBMITTED'), enabled: false });
  const allCache = useQuery({ queryKey: lifecycleKeys.resignations('ALL'), queryFn: () => lifecycleApi.resignations('ALL'), enabled: false });
  const cols: Column<ResignationDto>[] = [
    {
      key: 'e',
      header: 'Employee',
      render: (r) => (
        <button type="button" className="rs-who" onClick={() => nav(`/employees/${r.employeeId}?tab=career`)} aria-label={`Open ${r.employeeName}'s profile`}>
          <Person name={r.employeeName} sub={r.empCode} />
        </button>
      ),
    },
    { key: 'd', header: 'Department', render: (r) => r.department ?? '—' },
    { key: 's', header: 'Submitted', render: (r) => <span className="rs-date"><Icon name="calendar" size={13} />{formatDate(r.submittedOn)}</span> },
    { key: 'l', header: 'Proposed last day', render: (r) => (r.proposedLastDay ? <span className="rs-date"><Icon name="logout" size={13} />{formatDate(r.proposedLastDay)}</span> : <span className="rs-notice">Notice period</span>) },
    { key: 'r', header: 'Reason', render: (r) => <span className="rs-reason" title={r.reason}>{r.reason}</span> },
    { key: 't', header: 'Status', render: (r) => <HealthPill kind={PILL[r.status] ?? 'idle'}>{r.statusLabel}</HealthPill> },
    {
      key: 'a',
      header: '',
      render: (r) =>
        r.canDecide ? (
          <span className="rs-actions">
            <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setDeciding({ r, decision: 'DECLINE' })}><Icon name="xCircle" size={13} />Decline</button>
            <button className="btn btn-primary btn-sm" onClick={() => setDeciding({ r, decision: 'ACCEPT' })}><Icon name="check" size={13} />Accept</button>
          </span>
        ) : null,
    },
  ];
  const rows = q.data;
  return (
    <div data-screen-label="Resignations" className="stack" style={{ gap: 18 }}>
      <WorkHero icon="logout" kicker="Exits" title="Resignations" sub="Submitted by employees from their profile. Accepting starts the notice period and the exit checklist." />
      <PillTabs<Tab>
        label="Resignation views"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'SUBMITTED', label: 'Waiting for HR', icon: 'hourglass', count: waitingCache.data?.length },
          { value: 'ALL', label: 'All', icon: 'listChecks', count: allCache.data?.length },
        ]}
      />
      {q.error ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        <>
          {rows && <StatTiles items={stats(tab, rows)} />}
          <section className="pcard">
            <SectionHead icon={tab === 'SUBMITTED' ? 'hourglass' : 'logout'} title={tab === 'SUBMITTED' ? 'Waiting for HR' : 'All resignations'} count={rows?.length} />
            {q.isLoading && !rows ? (
              <Loading />
            ) : rows && rows.length === 0 ? (
              tab === 'SUBMITTED' ? (
                <div className="rs-empty is-good">
                  <span className="rs-empty-ic" aria-hidden="true"><Icon name="check" size={24} /></span>
                  <div className="rs-empty-title">No resignations waiting</div>
                  <div className="rs-empty-sub">When an employee resigns from their profile, it shows up here for HR to accept or decline.</div>
                </div>
              ) : (
                <div className="rs-empty">
                  <span className="rs-empty-ic" aria-hidden="true"><Icon name="logout" size={24} /></span>
                  <div className="rs-empty-title">No resignations yet</div>
                  <div className="rs-empty-sub">Resignations employees submit, and what HR decided, are listed here.</div>
                </div>
              )
            ) : (
              <div className="ptable wk-ptable">
                <DataTable columns={cols} rows={rows} loading={q.isLoading} rowKey={(r) => r.id} mobileCards />
              </div>
            )}
          </section>
        </>
      )}
      {deciding && <Decide r={deciding.r} decision={deciding.decision} onClose={() => setDeciding(null)} />}
    </div>
  );
}

function Decide({ r, decision, onClose }: { r: ResignationDto; decision: 'ACCEPT' | 'DECLINE'; onClose: () => void }) {
  const run = useAction((b: { lastWorkingDay?: string | null; note?: string | null }) => lifecycleApi.decideResignation(r.id, { decision, ...b }), {
    success: decision === 'ACCEPT' ? `${r.employeeName} is now serving notice` : 'Resignation declined',
    invalidate: [['people', 'resignations'], peopleKeys.employees, ['approvals']],
    onSuccess: onClose,
  });
  const accept = decision === 'ACCEPT';
  return (
    <FormModal
      title={<DialogTitle icon={accept ? 'checkCircle' : 'xCircle'}>{accept ? `Accept ${r.employeeName}'s resignation` : `Decline ${r.employeeName}'s resignation`}</DialogTitle>}
      intro={<span className="faint" style={{ fontSize: 12.5 }}>{accept ? 'Starts the notice period and the exit checklist (asset return, handover, full & final). The employee and their manager are told.' : 'For example, the employee agreed to stay after a discussion. The note is shared with the employee.'}</span>}
      fields={
        accept
          ? [
              { name: 'lastWorkingDay', label: 'Agreed last working day', type: 'date', hint: 'Blank = the proposed day, or the notice period from policy' },
              { name: 'note', label: 'Note to the employee', type: 'area', span: 2 },
            ]
          : [{ name: 'note', label: 'Note to the employee', type: 'area', required: true, span: 2 }]
      }
      initial={accept ? { lastWorkingDay: r.proposedLastDay ?? '' } : {}}
      submitLabel={accept ? 'Accept and start exit' : 'Decline'}
      onClose={onClose}
      onSubmit={(v) => run.mutateAsync({ lastWorkingDay: (v.lastWorkingDay as string) || null, note: (v.note as string) || null })}
    />
  );
}
