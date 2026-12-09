import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  formatDate,
  formatHm,
  formatINR,
  zonedDateKey,
  type OvertimeListDto,
  type OvertimePolicy,
  type OvertimeRow,
  type ShiftSwapRow,
  type WorkingTimeDto,
  type WorkingTimeSettings,
} from '@lexisora/shared';
import { useCan, useIsEmployee } from '@/lib/auth';
import { get, post, put } from '@/lib/api';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { DataTable, type Column } from '@/components/table';
import { Card, ErrorBlock, Kpis, Loading, Modal, PageHeader, Pills, Tabs, Tag, type Tone } from '@/components/ui';

type Tab = 'mine' | 'team' | 'swaps' | 'working-time';
const wk = {
  all: ['time', 'workforce'] as const,
  mine: ['time', 'workforce', 'ot-mine'] as const,
  team: (s: string) => ['time', 'workforce', 'ot-team', s] as const,
  swaps: ['time', 'workforce', 'swaps'] as const,
  wt: ['time', 'workforce', 'wt'] as const,
  policy: ['time', 'workforce', 'ot-policy'] as const,
};
const mins = (m: number) => formatHm(m * 60);
const OT_TONE: Record<OvertimeRow['status'], Tone> = { PENDING: 'accent', APPROVED: 'neutral', REJECTED: 'danger' };

/**
 * Overtime (found from finished days, approved by the manager, paid through payroll when the
 * company policy says so), one-day shift swaps between colleagues, and working-time monitoring
 * (HR). Insights here support decisions; they never act on anyone automatically.
 */
export default function WorkforcePage() {
  const can = useCan();
  const self = can('attendance.self');
  const approver = can(['attendance.regularize.approve', 'attendance.manage']);
  const hr = can('attendance.manage');
  const [params, setParams] = useSearchParams();
  const tabs = [
    ...(self ? [{ value: 'mine' as Tab, label: 'My overtime' }] : []),
    ...(approver ? [{ value: 'team' as Tab, label: 'Overtime to approve' }] : []),
    { value: 'swaps' as Tab, label: 'Shift swaps' },
    ...(hr ? [{ value: 'working-time' as Tab, label: 'Working time' }] : []),
  ];
  const want = params.get('tab') as Tab | null;
  const tab: Tab = tabs.some((t) => t.value === want) ? want! : tabs[0]!.value;
  const [policy, setPolicy] = useState(false);

  return (
    <div data-screen-label="Overtime & shift swaps" className="stack" style={{ gap: 18 }}>
      <PageHeader
        title="Overtime & shift swaps"
        sub="Extra hours are picked up from your finished attendance days. Swap a shift with a colleague; your manager approves."
        actions={hr && <button className="btn btn-secondary" onClick={() => setPolicy(true)}>Overtime policy</button>}
      />
      <Tabs tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'mine' && <MyOvertime />}
      {tab === 'team' && <TeamOvertime />}
      {tab === 'swaps' && <Swaps self={self} />}
      {tab === 'working-time' && <WorkingTime />}
      {policy && <PolicyModal onClose={() => setPolicy(false)} />}
    </div>
  );
}

function PolicyNote({ p }: { p: OvertimePolicy }) {
  if (!p.enabled) return <div className="note">Overtime tracking is off for your company. HR can turn it on in Overtime policy.</div>;
  const pay = p.payMode === 'NONE' ? 'tracked and approved (not paid through payroll)' : p.payMode === 'FLAT' ? `paid at ${formatINR(p.flatHourlyPaise, { decimals: true })} an hour` : `paid at ${p.multiplier}× your hourly rate (${p.offDayMultiplier}× on weekly offs and holidays)`;
  return <div className="faint" style={{ fontSize: 12.5 }}>Overtime counts from {p.minMinutes} minutes beyond your shift, rounded down to {p.roundDownTo} minutes, and is {pay}.</div>;
}

function otColumns(team: boolean, onOpen: (r: OvertimeRow) => void): Column<OvertimeRow>[] {
  return [
    ...(team ? [{ key: 'who', header: 'Employee', render: (r: OvertimeRow) => r.employeeName }] : []),
    { key: 'date', header: 'Day', render: (r) => <div><div>{formatDate(r.date)}</div><div className="faint" style={{ fontSize: 12 }}>{r.kindLabel}</div></div> },
    { key: 'worked', header: 'Worked', num: true, render: (r) => mins(r.workedMinutes) },
    { key: 'ot', header: 'Overtime', num: true, render: (r) => <b>{mins(r.approvedMinutes ?? r.overtimeMinutes)}</b> },
    { key: 'status', header: 'Status', render: (r) => <div><Tag tone={OT_TONE[r.status]}>{r.status === 'PENDING' ? 'Waiting' : r.status === 'APPROVED' ? 'Approved' : 'Not approved'}</Tag>{r.status === 'PENDING' && r.approverName && <div className="faint" style={{ fontSize: 11.5 }}>with {r.approverName}</div>}</div> },
    { key: 'act', header: '', render: (r) => <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); onOpen(r); }}>{r.canDecide ? 'Review' : 'Details'}</button> },
  ];
}

function MyOvertime() {
  const isEmp = useIsEmployee();
  const q = useQuery({ queryKey: wk.mine, queryFn: () => get<OvertimeListDto>('/workforce/overtime/mine'), enabled: isEmp });
  const [open, setOpen] = useState<OvertimeRow | null>(null);
  if (!isEmp) return <div className="note">This account has no employee profile, so there is no personal overtime to show. Use “Overtime to approve” to review your team’s overtime.</div>;
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <>
      <PolicyNote p={d.policy} />
      <Kpis items={[{ label: 'Waiting for approval', value: mins(d.pendingMinutes) }, { label: 'Approved', value: mins(d.approvedMinutes) }, { label: 'Days with overtime', value: d.rows.length }]} />
      <DataTable columns={otColumns(false, setOpen)} rows={d.rows} rowKey={(r) => r.id} mobileCards empty="No overtime recorded." />
      {open && <OvertimeModal r={open} mine onClose={() => setOpen(null)} />}
    </>
  );
}

function TeamOvertime() {
  const [status, setStatus] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const q = useQuery({ queryKey: wk.team(status), queryFn: () => get<OvertimeListDto>('/workforce/overtime/team', { status }) });
  const [open, setOpen] = useState<OvertimeRow | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  return (
    <>
      <PolicyNote p={q.data.policy} />
      <Pills options={[{ value: 'PENDING', label: 'Waiting' }, { value: 'APPROVED', label: 'Approved' }, { value: 'REJECTED', label: 'Not approved' }, { value: 'ALL', label: 'All' }]} value={status} onChange={setStatus} />
      <DataTable columns={otColumns(true, setOpen)} rows={q.data.rows} rowKey={(r) => r.id} onRowClick={setOpen} mobileCards empty={status === 'PENDING' ? 'No overtime waiting for you.' : 'Nothing here.'} />
      {open && <OvertimeModal r={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function OvertimeModal({ r, mine, onClose }: { r: OvertimeRow; mine?: boolean; onClose: () => void }) {
  const [comment, setComment] = useState(r.employeeNote && mine ? r.employeeNote : '');
  const [minutes, setMinutes] = useState(String(r.overtimeMinutes));
  const decide = useAction((b: { decision: 'APPROVE' | 'REJECT' }) => post<OvertimeRow>(`/workforce/overtime/${r.id}/decide`, { decision: b.decision, approvedMinutes: b.decision === 'APPROVE' ? Number(minutes) : null, comment: comment || null }), { success: (x) => (x.status === 'APPROVED' ? 'Overtime approved' : 'Overtime not approved'), invalidate: [wk.all], onSuccess: onClose });
  const note = useAction(() => put<OvertimeRow>(`/workforce/overtime/${r.id}/note`, { note: comment }), { success: 'Note saved', invalidate: [wk.all], onSuccess: onClose });
  return (
    <Modal
      title={`Overtime · ${formatDate(r.date)}`}
      onClose={onClose}
      actions={
        <>
          {mine && r.status === 'PENDING' && <button className="btn btn-primary" disabled={note.isPending || comment.trim().length < 3} onClick={() => note.mutate(undefined)}>Save note</button>}
          {r.canDecide && (
            <>
              <button className="btn btn-danger" disabled={decide.isPending || comment.trim().length < 3} onClick={() => decide.mutate({ decision: 'REJECT' })}>Don't approve</button>
              <button className="btn btn-primary" disabled={decide.isPending} onClick={() => decide.mutate({ decision: 'APPROVE' })}>Approve</button>
            </>
          )}
        </>
      }
    >
      <div className="stack" style={{ gap: 6 }}>
        {!mine && <div className="kv-row"><span className="faint">Employee</span><span>{r.employeeName}</span></div>}
        <div className="kv-row"><span className="faint">Kind</span><span>{r.kindLabel}</span></div>
        <div className="kv-row"><span className="faint">Worked</span><span>{mins(r.workedMinutes)}{r.expectedMinutes ? ` (shift ${mins(r.expectedMinutes)})` : ''}</span></div>
        <div className="kv-row"><span className="faint">Overtime found</span><b>{mins(r.overtimeMinutes)}</b></div>
        {r.employeeNote && !mine && <div className="kv-row"><span className="faint">Employee's note</span><span>{r.employeeNote}</span></div>}
        {r.decidedByName && <div className="kv-row"><span className="faint">Decided by</span><span>{r.decidedByName}{r.decisionComment ? ` · ${r.decisionComment}` : ''}</span></div>}
        {r.canDecide && (
          <label className="field" style={{ marginTop: 6 }}>
            <span>Minutes to approve (up to {r.overtimeMinutes})</span>
            <input className="input" type="number" min={1} max={r.overtimeMinutes} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </label>
        )}
        {(r.canDecide || (mine && r.status === 'PENDING')) && (
          <label className="field">
            <span>{mine ? 'What was the extra time for?' : 'Comment (required if you do not approve)'}</span>
            <textarea className="input" rows={2} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
          </label>
        )}
      </div>
    </Modal>
  );
}

function Swaps({ self }: { self: boolean }) {
  const q = useQuery({ queryKey: wk.swaps, queryFn: () => get<ShiftSwapRow[]>('/workforce/swaps') });
  const [ask, setAsk] = useState(false);
  const act = useAction((a: { id: string; path: string; body?: unknown; msg: string }) => post<ShiftSwapRow>(`/workforce/swaps/${a.id}/${a.path}`, a.body ?? {}), { success: (_r, a) => a.msg, invalidate: [wk.all] });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const cols: Column<ShiftSwapRow>[] = [
    { key: 'date', header: 'Day', render: (r) => formatDate(r.date) },
    { key: 'who', header: 'Swap', render: (r) => <div><div>{r.requesterName} ↔ {r.peerName}</div><div className="faint" style={{ fontSize: 12 }}>{r.requesterShift} ↔ {r.peerShift}</div></div> },
    { key: 'reason', header: 'Reason', render: (r) => r.reason ?? <span className="faint">—</span> },
    { key: 'status', header: 'Status', render: (r) => <div><Tag tone={r.status === 'APPROVED' ? 'neutral' : r.status === 'DECLINED' ? 'danger' : r.status === 'CANCELLED' ? 'neutral' : 'accent'}>{r.statusLabel}</Tag>{r.approverName && <div className="faint" style={{ fontSize: 11.5 }}>{r.status === 'PENDING_MANAGER' ? `with ${r.approverName}` : r.approverName}</div>}</div> },
    {
      key: 'act',
      header: '',
      render: (r) => (
        <div className="row" style={{ gap: 6 }}>
          {r.can.respond && <><button className="btn btn-primary btn-sm" onClick={() => act.mutate({ id: r.id, path: 'respond', body: { accept: true }, msg: 'You agreed · sent for approval' })}>Agree</button><button className="btn btn-ghost btn-sm" onClick={() => act.mutate({ id: r.id, path: 'respond', body: { accept: false }, msg: 'Swap declined' })}>Decline</button></>}
          {r.can.decide && <><button className="btn btn-primary btn-sm" onClick={() => act.mutate({ id: r.id, path: 'decide', body: { decision: 'APPROVE' }, msg: 'Swap approved · both shifts updated' })}>Approve</button><button className="btn btn-ghost btn-sm" onClick={() => act.mutate({ id: r.id, path: 'decide', body: { decision: 'DECLINE' }, msg: 'Swap declined' })}>Decline</button></>}
          {r.can.cancel && <button className="btn btn-ghost btn-sm" onClick={() => act.mutate({ id: r.id, path: 'cancel', msg: 'Swap request cancelled' })}>Cancel</button>}
        </div>
      ),
    },
  ];
  return (
    <>
      {self && (
        <div className="row-between" style={{ gap: 10 }}>
          <span className="faint" style={{ fontSize: 13 }}>Swap your shift with a colleague for one day. They agree first, then your manager approves.</span>
          <button className="btn btn-primary" onClick={() => setAsk(true)}>Ask to swap</button>
        </div>
      )}
      <DataTable columns={cols} rows={q.data} rowKey={(r) => r.id} mobileCards empty="No shift swaps." />
      {ask && <SwapModal onClose={() => setAsk(false)} />}
    </>
  );
}

function SwapModal({ onClose }: { onClose: () => void }) {
  const lk = useLookups(['employees']);
  const save = useAction((v: Record<string, any>) => post<ShiftSwapRow>('/workforce/swaps', { peerEmployeeId: v.peerEmployeeId, date: v.date, reason: v.reason || null }), { success: (r) => `Asked ${r.peerName} to swap on ${formatDate(r.date)}`, invalidate: [wk.all], onSuccess: onClose });
  const tomorrow = new Date(Date.now() + 86_400_000);
  return (
    <FormModal
      title="Ask a colleague to swap shifts"
      fields={[
        { name: 'peerEmployeeId', label: 'Colleague', type: 'select', span: 2, required: true, options: opts(lk.data, 'employees') },
        { name: 'date', label: 'Day', type: 'date', required: true, min: zonedDateKey(tomorrow) },
        { name: 'reason', label: 'Reason (optional)', type: 'text', maxLength: 300 },
      ]}
      initial={{ date: zonedDateKey(tomorrow) }}
      submitLabel="Send request"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync(v)}
    />
  );
}

function WorkingTime() {
  const q = useQuery({ queryKey: wk.wt, queryFn: () => get<WorkingTimeDto>('/workforce/working-time') });
  const [settings, setSettings] = useState(false);
  const [optOut, setOptOut] = useState(false);
  const withdraw = useAction((id: string) => post(`/workforce/working-time/opt-outs/${id}/withdraw`, { withdrawnOn: zonedDateKey(new Date()) }), { success: 'Opt-out withdrawn', invalidate: [wk.wt] });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const cols: Column<WorkingTimeDto['rows'][number]>[] = [
    { key: 'who', header: 'Employee', render: (r) => r.employeeName },
    { key: 'avg', header: `Avg / week (${d.settings.referenceWeeks} wk)`, num: true, render: (r) => `${r.averageWeeklyHours} h` },
    { key: 'opt', header: 'Opt-out', render: (r) => (r.optedOut ? <Tag tone="outline">Signed</Tag> : <span className="faint">—</span>) },
    { key: 'rest', header: 'Short rests', num: true, render: (r) => r.shortRests || '—' },
    { key: 'run', header: 'Longest run', num: true, render: (r) => `${r.longestRun} d` },
    { key: 'sev', header: '', render: (r) => (r.severity === 'ok' ? <span className="faint">OK</span> : <div><Tag tone={r.severity === 'overdue' ? 'danger' : 'accent'}>{r.severity === 'overdue' ? 'Over limit' : 'Check'}</Tag><div className="faint" style={{ fontSize: 11.5 }}>{r.notes.join(' · ')}</div></div>) },
  ];
  return (
    <>
      <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="faint" style={{ fontSize: 12.5, maxWidth: 680 }}>
          {d.settings.enabled ? `Average weekly hours from attendance, ${formatDate(d.periodFrom)} – ${formatDate(d.periodTo)}. Days without attendance count as 0 h, so treat this as an estimate. Rest checks cover the last 30 days.` : 'Working-time monitoring is off. Turn it on in Settings.'} This is information for HR to act on with the employee; nothing happens automatically.
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={() => setSettings(true)}>Settings</button>
          <button className="btn btn-secondary btn-sm" onClick={() => setOptOut(true)}>Record opt-out</button>
        </div>
      </div>
      {d.settings.enabled && <DataTable columns={cols} rows={d.rows} rowKey={(r) => r.employeeId} mobileCards empty="No attendance in this period." />}
      <Card kicker="Written agreements" title="Weekly limit opt-outs">
        {d.optOuts.length === 0 ? (
          <div className="faint" style={{ fontSize: 13 }}>No opt-outs on file.</div>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            {d.optOuts.map((o) => (
              <div key={o.id} className="row-between" style={{ gap: 8 }}>
                <span>{o.employeeName} · signed {formatDate(o.signedOn)}{o.withdrawnOn ? ` · withdrawn ${formatDate(o.withdrawnOn)}` : ''}{o.note ? ` · ${o.note}` : ''}</span>
                {!o.withdrawnOn && <button className="btn btn-ghost btn-sm" onClick={() => withdraw.mutate(o.id)}>Withdraw</button>}
              </div>
            ))}
          </div>
        )}
      </Card>
      {settings && <WtSettingsModal s={d.settings} onClose={() => setSettings(false)} />}
      {optOut && <OptOutModal onClose={() => setOptOut(false)} />}
    </>
  );
}

function WtSettingsModal({ s, onClose }: { s: WorkingTimeSettings; onClose: () => void }) {
  const save = useAction((b: WorkingTimeSettings) => put('/workforce/working-time/settings', b), { success: 'Working-time settings saved', invalidate: [wk.wt], onSuccess: onClose });
  return (
    <FormModal
      title="Working-time monitoring"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>UK defaults follow the Working Time Regulations (48 h average over 17 weeks, 11 h daily rest, a day off each week). Check the current law and any agreements that apply to your workers.</span>}
      fields={[
        { name: 'enabled', label: 'Monitor working time', type: 'toggle', span: 2 },
        { name: 'weeklyLimitHours', label: 'Weekly average limit (hours)', type: 'number', required: true },
        { name: 'referenceWeeks', label: 'Reference period (weeks)', type: 'number', required: true },
        { name: 'dailyRestHours', label: 'Daily rest between working days (hours)', type: 'number', required: true },
        { name: 'maxConsecutiveDays', label: 'Most days in a row before a day off', type: 'number', required: true },
      ]}
      initial={s}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync({ enabled: !!v.enabled, weeklyLimitHours: Number(v.weeklyLimitHours), referenceWeeks: Number(v.referenceWeeks), dailyRestHours: Number(v.dailyRestHours), maxConsecutiveDays: Number(v.maxConsecutiveDays) })}
    />
  );
}

function OptOutModal({ onClose }: { onClose: () => void }) {
  const lk = useLookups(['employees']);
  const save = useAction((v: Record<string, any>) => post('/workforce/working-time/opt-outs', { employeeId: v.employeeId, signedOn: v.signedOn, fileId: v.fileId || null, note: v.note || null }), { success: 'Opt-out recorded', invalidate: [wk.wt], onSuccess: onClose });
  return (
    <FormModal
      title="Record a weekly-limit opt-out"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Only with the worker's signed, voluntary written agreement. They can withdraw it at any time with notice.</span>}
      fields={[
        { name: 'employeeId', label: 'Employee', type: 'select', span: 2, required: true, options: opts(lk.data, 'employees') },
        { name: 'signedOn', label: 'Signed on', type: 'date', required: true, max: zonedDateKey(new Date()) },
        { name: 'fileId', label: 'Signed copy (optional)', type: 'file', category: 'vault', accept: 'application/pdf,image/*' },
        { name: 'note', label: 'Note (optional)', type: 'text', span: 2, maxLength: 300 },
      ]}
      submitLabel="Record"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync(v)}
    />
  );
}

function PolicyModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: wk.policy, queryFn: () => get<OvertimePolicy>('/workforce/overtime/policy') });
  const save = useAction((b: OvertimePolicy) => put<OvertimePolicy>('/workforce/overtime/policy', b), { success: 'Overtime policy saved', invalidate: [wk.all], onSuccess: onClose });
  if (q.isLoading || !q.data) return null;
  return (
    <FormModal
      title="Overtime policy"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Company policy. Check what the law and employment contracts require for your workers (for example, overtime rates for factory workers in India).</span>}
      fields={[
        { name: 'enabled', label: 'Track overtime', type: 'toggle', span: 2 },
        { name: 'minMinutes', label: 'Counts from (minutes beyond shift)', type: 'number', required: true },
        { name: 'roundDownTo', label: 'Round down to (minutes)', type: 'select', required: true, options: [1, 5, 10, 15, 30].map((n) => ({ value: String(n), label: String(n) })) },
        { name: 'payMode', label: 'Payment', type: 'select', span: 2, required: true, options: [{ value: 'NONE', label: 'Track and approve only' }, { value: 'MULTIPLIER', label: 'Hourly rate × multiplier, through payroll' }, { value: 'FLAT', label: 'Fixed amount per hour, through payroll' }] },
        { name: 'multiplier', label: 'Multiplier (working days)', type: 'number' },
        { name: 'offDayMultiplier', label: 'Multiplier (weekly off / holiday)', type: 'number' },
        { name: 'standardMonthlyHours', label: 'Hours in a month (hourly rate = gross ÷ this)', type: 'number' },
        { name: 'flatHourlyPaise', label: 'Fixed amount per hour', type: 'money' },
      ]}
      initial={{ ...q.data, roundDownTo: String(q.data.roundDownTo), flatHourlyPaise: q.data.flatHourlyPaise / 100 }}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) =>
        save.mutateAsync({
          enabled: !!v.enabled,
          minMinutes: Number(v.minMinutes),
          roundDownTo: Number(v.roundDownTo),
          payMode: v.payMode,
          multiplier: Number(v.multiplier),
          offDayMultiplier: Number(v.offDayMultiplier),
          standardMonthlyHours: Number(v.standardMonthlyHours),
          flatHourlyPaise: Number(v.flatHourlyPaise ?? 0),
        })
      }
    />
  );
}
