import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type ResignationDto } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ErrorBlock, PageHeader, Tabs, Tag } from '@/components/ui';
import { peopleKeys } from '../api';
import { lifecycleApi, lifecycleKeys } from '../lifecycle-api';

type Tab = 'SUBMITTED' | 'ALL';

/** HR: resignations submitted by employees. Accepting opens the exit checklist (notice period). */
export default function ResignationsPage() {
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>('SUBMITTED');
  const [deciding, setDeciding] = useState<{ r: ResignationDto; decision: 'ACCEPT' | 'DECLINE' } | null>(null);
  const q = useQuery({ queryKey: lifecycleKeys.resignations(tab), queryFn: () => lifecycleApi.resignations(tab) });
  const cols: Column<ResignationDto>[] = [
    { key: 'e', header: 'Employee', render: (r) => <button className="btn btn-ghost btn-sm" style={{ padding: 0 }} onClick={() => nav(`/employees/${r.employeeId}?tab=career`)}>{r.employeeName}</button> },
    { key: 'd', header: 'Department', render: (r) => r.department ?? '—' },
    { key: 's', header: 'Submitted', render: (r) => formatDate(r.submittedOn) },
    { key: 'l', header: 'Proposed last day', render: (r) => (r.proposedLastDay ? formatDate(r.proposedLastDay) : 'Notice period') },
    { key: 'r', header: 'Reason', render: (r) => <span className="muted" style={{ fontSize: 12.5 }}>{r.reason}</span> },
    { key: 't', header: 'Status', render: (r) => <Tag tone={r.status === 'SUBMITTED' ? 'accent' : r.status === 'DECLINED' ? 'danger' : 'neutral'}>{r.statusLabel}</Tag> },
    {
      key: 'a',
      header: '',
      render: (r) =>
        r.canDecide ? (
          <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setDeciding({ r, decision: 'DECLINE' })}>Decline</button>
            <button className="btn btn-primary btn-sm" onClick={() => setDeciding({ r, decision: 'ACCEPT' })}>Accept</button>
          </span>
        ) : null,
    },
  ];
  return (
    <div data-screen-label="Resignations" className="stack" style={{ gap: 16 }}>
      <PageHeader title="Resignations" sub="Submitted by employees from their profile. Accepting starts the notice period and the exit checklist." />
      <Tabs tabs={[{ value: 'SUBMITTED', label: 'Waiting for HR' }, { value: 'ALL', label: 'All' }]} value={tab} onChange={setTab} />
      {q.error ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <DataTable columns={cols} rows={q.data} loading={q.isLoading} rowKey={(r) => r.id} empty={tab === 'SUBMITTED' ? 'No resignations waiting.' : 'No resignations yet.'} mobileCards />}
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
      title={accept ? `Accept ${r.employeeName}'s resignation` : `Decline ${r.employeeName}'s resignation`}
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
