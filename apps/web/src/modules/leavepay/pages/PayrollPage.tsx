import { useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatINR, formatINRCompact, type PayrollItemRow, type PayrollPeriodView, type SalaryListRow } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal, type Tone } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { RC_DLG, RcAvatar, RcDlgTitle, RcHero, RcSeg, type RcTone } from '@/modules/people/recruit-ui';
import { currentPeriod, fmtDays, fmtHm, lpApi, lpKeys } from '../api';
import { SalaryEditor } from './SalaryEditor';
import { UkFpsCard, UkRatesCard } from './UkPayroll';
import { useMe } from '@/lib/auth';
import '../leavepay.css';
import '../hr-leavepay.css';

const ITEM_TONE: Record<string, Tone> = { READY: 'accent', FINALIZED: 'accent', PAID: 'accent', TIMESHEET_PENDING: 'outline', ON_HOLD: 'outline', STALE: 'outline', EXCLUDED: 'neutral', ERROR: 'danger' };
const RUN_LABEL: Record<string, string> = { CALCULATING: 'Calculating', CALCULATED: 'Calculated · review', FINALIZED: 'Finalized', PAID: 'Paid', FAILED: 'Failed', DRAFT: 'Draft', CANCELLED: 'Voided' };
/** Item tone → shared directory pill colour. */
const TONE_PILL: Record<Tone, string> = { accent: 's-active', outline: 's-notice', neutral: 's-exited', danger: 's-deleted' };
const itemPill = (status: string) => TONE_PILL[ITEM_TONE[status] ?? 'neutral'];
/** Precheck tone → pill colour. */
const PRE_PILL: Record<string, string> = { outline: 's-notice', neutral: 's-other', danger: 's-deleted' };

type Tab = 'run' | 'salaries' | 'uk';

/** Hero KPI: same look as RcFigure, with a sub line. */
function Kpi({ icon, tone, value, label, sub, money }: { icon: IconName; tone: RcTone; value: ReactNode; label: ReactNode; sub?: ReactNode; money?: boolean }) {
  return (
    <div className={`rc-fig t-${tone} hrl-kpi${money ? ' money' : ''}`}>
      <span className="rc-fig-ic" aria-hidden="true"><Icon name={icon} size={15} /></span>
      <span className="rc-fig-n tnum">{value}</span>
      <span className="rc-fig-l">{label}</span>
      {sub && <span className="hrl-kpi-sub">{sub}</span>}
    </div>
  );
}

const STEPS = ['Preview', 'Calculated', 'Finalized', 'Paid'] as const;
/** Where the run sits on Preview → Calculated → Finalized → Paid. */
function stepOf(status: string | undefined): { at: number; state: 'ok' | 'busy' | 'fail' | 'void' } {
  switch (status) {
    case 'CALCULATING': return { at: 1, state: 'busy' };
    case 'CALCULATED': return { at: 1, state: 'ok' };
    case 'FAILED': return { at: 1, state: 'fail' };
    case 'FINALIZED': return { at: 2, state: 'ok' };
    case 'PAID': return { at: 3, state: 'ok' };
    case 'CANCELLED': return { at: 0, state: 'void' };
    default: return { at: 0, state: 'ok' };
  }
}

function RunStepper({ status }: { status: string | undefined }) {
  const s = stepOf(status);
  return (
    <ol className={`hrl-steps st-${s.state}`} aria-label="Payroll run progress">
      {STEPS.map((label, i) => {
        const cls = i < s.at ? 'done' : i === s.at ? 'cur' : '';
        return (
          <li key={label} className={`hrl-step ${cls}`} aria-current={i === s.at ? 'step' : undefined}>
            <span className="hrl-step-dot" aria-hidden="true">
              {i < s.at || (i === s.at && s.state === 'ok' && i === 3) ? <Icon name="check" size={13} /> : i === s.at && s.state === 'fail' ? <Icon name="x" size={13} /> : <span className="tnum">{i + 1}</span>}
            </span>
            <span className="hrl-step-l">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

export default function PayrollPage() {
  const [tab, setTab] = useState<Tab>('run');
  const [period, setPeriod] = useState(currentPeriod());
  const q = useQuery({
    queryKey: lpKeys.period(period),
    queryFn: () => lpApi.period(period),
    refetchInterval: (query) => (query.state.data?.run?.status === 'CALCULATING' ? 2000 : false),
  });
  const v = q.data;
  const short = v?.periodLabel ?? period;
  const [form, setForm] = useState(false);
  const [confirm, setConfirm] = useState<'finalize' | 'paid' | 'void' | null>(null);
  const run = v?.run ?? null;
  const editable = !run || ['CALCULATED', 'FAILED'].includes(run.status);
  const uk = useMe().region === 'GB';
  const k = v?.kpis;
  const delta = k ? (k.grossDeltaPct === null ? 'first run on record' : `${k.grossDeltaPct >= 0 ? '+' : ''}${k.grossDeltaPct}% vs ${k.prevPeriodLabel}`) : '';

  return (
    <div data-screen-label="Payroll run" className="stack rc-page em-page hrl-page" style={{ gap: 18 }}>
      <RcHero
        icon="wallet"
        title={uk ? 'Pay run (PAYE)' : 'Payroll run'}
        sub={uk ? 'PAYE tax, National Insurance, student loans, workplace pension and statutory pay from approved timesheets and absence. Lock attendance before running.' : 'Payroll uses RM-approved timesheets, leave and idle deductions. Lock attendance before running.'}
        actions={
          tab === 'run' && v ? (
            <>
              <label className="hrl-period">
                <Icon name="calendar" size={15} />
                <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Payroll month">
                  {v.periods.map((p) => (
                    <option key={p.period} value={p.period}>{p.label}{p.status ? ` · ${RUN_LABEL[p.status] ?? p.status}` : ''}</option>
                  ))}
                </select>
              </label>
              {editable && (
                <button className={`btn ${run ? 'rc-btn-ghost' : 'rc-btn-glow'}`} onClick={() => setForm(true)}>
                  <Icon name={run ? 'refresh' : 'play'} size={16} />
                  Run payroll · {short}
                </button>
              )}
              {run?.status === 'CALCULATING' && (
                <button className="btn rc-btn-ghost" disabled>
                  <Icon name="hourglass" size={16} />
                  Calculating…
                </button>
              )}
              {run && ['CALCULATED', 'FAILED', 'CALCULATING'].includes(run.status) && (
                <button className="btn rc-btn-ghost" onClick={() => setConfirm('void')}>
                  <Icon name="xCircle" size={16} />
                  Void run
                </button>
              )}
              {run?.status === 'CALCULATED' && (
                <button className="btn rc-btn-glow" onClick={() => setConfirm('finalize')}>
                  <Icon name="send" size={16} />
                  Finalize &amp; publish payslips
                </button>
              )}
              {run?.status === 'FINALIZED' && (
                <button className="btn rc-btn-glow" onClick={() => setConfirm('paid')}>
                  <Icon name="checkCircle" size={16} />
                  Mark as paid
                </button>
              )}
            </>
          ) : undefined
        }
        aside={
          tab === 'run' && v && k ? (
            <div className="rc-figs hrl-kpis">
              <Kpi icon="users" tone="blue" value={k.employees} label="Employees" sub={`${k.interns} ${k.interns === 1 ? 'intern' : 'interns'} on stipend`} />
              <Kpi icon="calendarCheck" tone="teal" value={k.timesheetsApproved} label="Timesheets approved" sub={`${k.timesheetsPending} pending RM`} />
              <Kpi icon="trendingUp" tone="green" value={formatINRCompact(k.grossPaise)} label="Gross" sub={delta} money />
              <Kpi icon="wallet" tone="violet" value={formatINRCompact(k.netPaise)} label="Net pay" sub={`after ${formatINRCompact(k.deductionsPaise)} deductions`} money />
              <Kpi icon="hourglass" tone="amber" value={formatINR(k.idleDeductionPaise)} label="Idle deductions" sub={`from ${k.idleEmployees} ${k.idleEmployees === 1 ? 'employee' : 'employees'}`} money />
            </div>
          ) : undefined
        }
      />
      <div className="rc-toolbar">
        <RcSeg<Tab>
          label="Payroll sections"
          options={[
            { value: 'run', label: 'Run', icon: 'play' },
            { value: 'salaries', label: uk ? 'Pay & PAYE details' : 'Salary structures', icon: 'layers' },
            ...(uk ? [{ value: 'uk' as Tab, label: 'UK rates', icon: 'flag' as IconName }] : []),
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      {tab === 'uk' && uk ? (
        <UkRatesCard />
      ) : tab === 'salaries' ? (
        <SalariesTab />
      ) : q.isLoading ? (
        <Loading label="Calculating payroll preview…" />
      ) : q.error ? (
        <ErrorBlock error={q.error} retry={() => q.refetch()} />
      ) : v ? (
        <>
          <RunView v={v} />
          {uk && run && ['FINALIZED', 'PAID'].includes(run.status) && <UkFpsCard runId={run.id} />}
        </>
      ) : null}
      {form && v && <RunForm v={v} onClose={() => setForm(false)} />}
      {confirm && v && run && <RunConfirm kind={confirm} v={v} onClose={() => setConfirm(null)} />}
    </div>
  );
}

function RunView({ v }: { v: PayrollPeriodView }) {
  const [open, setOpen] = useState<PayrollItemRow | null>(null);
  const k = v.kpis;
  const run = v.run;
  const remind = useAction(() => lpApi.remindRms(v.period), { success: (r) => `Reminder sent to ${r.managers} ${r.managers === 1 ? 'manager' : 'managers'}` });
  const cols: Column<PayrollItemRow>[] = [
    {
      key: 'e',
      header: 'Employee',
      render: (r) => (
        <span className="em-person">
          <RcAvatar name={r.name} size={34} />
          <span className="em-person-text">
            <b className="hrl-name">{r.name}</b>
            <small>{r.code}{r.department ? ` · ${r.department}` : ''}{r.payType === 'STIPEND' ? ' · stipend' : ''}</small>
          </span>
        </span>
      ),
    },
    { key: 'p', header: 'Paid days', num: true, render: (r) => <span className="tnum hrl-days" title={`${fmtDays(r.workingDays)} working days`}>{fmtDays(r.paidDays)}<small>/{fmtDays(r.workingDays)}</small></span> },
    { key: 'l', header: 'Leave', render: (r) => <span className="hrl-wrap">{r.leave}</span> },
    { key: 'i', header: 'Idle', render: (r) => <span className="tnum" title={r.idleRawMinutes !== r.idleMinutes ? `${fmtHm(r.idleRawMinutes)} idle before allowance` : undefined}>{fmtHm(r.idleRawMinutes)}</span> },
    { key: 'g', header: 'Gross', num: true, render: (r) => <span className="hrl-money">{formatINR(r.grossPaise)}</span> },
    { key: 'd', header: 'Deductions', num: true, render: (r) => <span className={`hrl-money${r.deductionsPaise ? ' ded' : ''}`}>{formatINR(r.deductionsPaise)}</span> },
    { key: 'n', header: 'Net', num: true, render: (r) => <span className="hrl-money net">{formatINR(r.netPaise)}</span> },
    { key: 's', header: 'Status', render: (r) => <span className={`em-status ${itemPill(r.status)}`} title={r.errors.join(' · ') || undefined}><i aria-hidden="true" />{r.statusLabel}</span> },
  ];
  const runTone = !run ? 's-exited' : run.status === 'FAILED' ? 's-deleted' : run.status === 'CALCULATED' || run.status === 'CALCULATING' ? 's-notice' : run.status === 'CANCELLED' ? 's-exited' : 's-active';
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="hrl-run">
        <div className="hrl-run-head">
          <div className="hrl-run-id">
            <span className={`em-status ${runTone}`}><i aria-hidden="true" />{run ? RUN_LABEL[run.status] ?? run.status : 'Preview · not run yet'}</span>
            {run && <span className="em-code tnum">{run.runNo}</span>}
            <b className="hrl-run-period">{v.periodLabel}</b>
          </div>
          <RunStepper status={run?.status} />
        </div>
        {run && (run.attendanceLockDate || run.paymentDate || run.finalizedAt) && (
          <div className="hrl-run-meta">
            {run.attendanceLockDate && <span><Icon name="lock" size={13} />Attendance locked to <b className="tnum">{run.attendanceLockDate}</b></span>}
            {run.paymentDate && <span><Icon name="calendar" size={13} />Pay date <b className="tnum">{run.paymentDate}</b></span>}
            {run.finalizedAt && <span><Icon name="checkCircle" size={13} />Finalized by <b>{run.finalizedBy ?? 'HR'}</b></span>}
          </div>
        )}
        {v.precheck.length > 0 && (
          <div className="hrl-run-checks">
            {v.precheck.map((p) => (
              <span key={p.key} className="hrl-check">
                <span className={`em-status ${PRE_PILL[p.tone] ?? 's-other'}`}><i aria-hidden="true" />{p.text}</span>
                {p.action === 'REMIND_RMS' && (!run || run.status === 'CALCULATED') && (
                  <button className="hrl-act" disabled={remind.isPending} onClick={() => remind.mutate(undefined)}>
                    <Icon name="bell" size={13} />
                    Remind RMs
                  </button>
                )}
              </span>
            ))}
          </div>
        )}
        {run?.lastError && (
          <div className="hrl-note danger">
            <Icon name="alert" size={16} />
            <span>{run.lastError}</span>
          </div>
        )}
      </section>
      <div className="rc-table em-table hrl-table hrl-paytable">
        <DataTable
          columns={cols}
          rows={v.items}
          rowKey={(r) => r.id}
          onRowClick={v.isPreview ? undefined : setOpen}
          empty="No employees are due for payroll this month."
          footer={
            v.items.length ? (
              <tr className="hrl-total">
                <td colSpan={4}>Total ({k.employees - v.items.filter((i) => i.status === 'EXCLUDED').length} paid)</td>
                <td className="num"><span className="hrl-money">{formatINR(k.grossPaise)}</span></td>
                <td className="num"><span className="hrl-money">{formatINR(k.deductionsPaise)}</span></td>
                <td className="num"><span className="hrl-money net">{formatINR(k.netPaise)}</span></td>
                <td />
              </tr>
            ) : undefined
          }
        />
      </div>
      {v.isPreview && (
        <div className="hrl-note">
          <Icon name="eye" size={16} />
          <span>Preview from attendance, approved leave and idle so far; days after today are projected as present. Run payroll to lock attendance and calculate.</span>
        </div>
      )}
      {open && run && <ItemModal runId={run.id} runStatus={run.status} itemId={open.id} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RunForm({ v, onClose }: { v: PayrollPeriodView; onClose: () => void }) {
  const isUkRegion = useMe().region === 'GB';
  const run = v.run;
  const save = useAction(
    (x: Record<string, any>) => {
      const body = { period: v.period, attendanceLockDate: x.lock, includeIdleDeduction: x.idle !== 'NO', pendingTimesheetMode: x.pending, paymentDate: x.pay };
      return run ? lpApi.updateRun(run.id, body) : lpApi.createRun(body);
    },
    { success: `Payroll for ${v.periodLabel} is calculating — review it, then finalize to publish payslips`, invalidate: [lpKeys.payroll] },
  );
  const fields: FieldDef[] = [
    { name: 'lock', label: 'Lock attendance up to', type: 'date', span: 2, required: true, hint: 'Days after the lock are paid as projected present days' },
    { name: 'idle', label: 'Include idle deduction', type: 'select', required: true, options: [{ value: 'YES', label: 'Yes' }, { value: 'NO', label: 'No' }] },
    { name: 'pending', label: 'Pending timesheets', type: 'select', required: true, options: [{ value: 'EXCLUDE', label: `Exclude (${v.defaults.pendingCount})` }, { value: 'WAIT', label: 'Wait' }] },
    { name: 'pay', label: 'Payment date', type: 'date', span: 2, required: true },
  ];
  const initial = {
    lock: run?.attendanceLockDate ?? v.defaults.attendanceLockDate,
    idle: (run?.includeIdleDeduction ?? v.defaults.includeIdleDeduction) ? 'YES' : 'NO',
    pending: run?.pendingTimesheetMode ?? 'EXCLUDE',
    pay: run?.paymentDate ?? v.defaults.paymentDate,
  };
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="play" sub={run ? `Re-run ${run.runNo}` : 'Lock attendance and calculate'}>{`Run payroll · ${longLabel(v.period)}`}</RcDlgTitle>}
      fields={fields}
      initial={initial}
      submitLabel={run ? 'Re-run payroll' : 'Run payroll'}
      intro={<span className="faint">{isUkRegion ? 'Locks attendance and absence up to the lock date, then calculates PAYE tax, National Insurance, student loans, pension and statutory pay (SSP, SMP and others) for every employee.' : 'Locks attendance and leave up to the lock date, then calculates PF, ESI, professional tax, TDS, LOP and idle deductions for every employee.'}</span>}
      onSubmit={(x) => save.mutateAsync(x)}
      onClose={onClose}
    />
  );
}

function RunConfirm({ kind, v, onClose }: { kind: 'finalize' | 'paid' | 'void'; v: PayrollPeriodView; onClose: () => void }) {
  const run = v.run!;
  const [reason, setReason] = useState('');
  const inv = { invalidate: [lpKeys.payroll, lpKeys.payslips], onSuccess: onClose };
  const finalize = useAction(() => lpApi.finalize(run.id), { success: (r) => `Payslips generated for ${r.payslips} employees`, ...inv });
  const paid = useAction(() => lpApi.markPaid(run.id), { success: `${v.periodLabel} payroll marked as paid`, ...inv });
  const voidRun = useAction(() => lpApi.cancelRun(run.id, reason), { success: `${v.periodLabel} run voided; attendance unlocked`, ...inv });
  if (kind === 'void')
    return (
      <Modal
        className={RC_DLG}
        title={<RcDlgTitle icon="xCircle" sub={v.periodLabel}>{`Void ${run.runNo}?`}</RcDlgTitle>}
        onClose={onClose}
        actions={
          <>
            <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn btn-danger" disabled={reason.trim().length < 3 || voidRun.isPending} onClick={() => voidRun.mutate(undefined)}>Void run</button>
          </>
        }
      >
        <div className="dialog-body">The calculated items are discarded and the attendance lock is released. You can run payroll again afterwards.</div>
        <div className="field">
          <label htmlFor="void-r">Reason</label>
          <input id="void-r" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Late leave approvals" />
        </div>
      </Modal>
    );
  const k = v.kpis;
  if (kind === 'paid') return <ConfirmDialog title={`Mark ${v.periodLabel} as paid?`} body={`Net ${formatINR(k.netPaise)} has been transferred to employees.`} confirmLabel="Mark as paid" busy={paid.isPending} onConfirm={() => paid.mutate(undefined)} onClose={onClose} />;
  const excluded = v.items.filter((i) => i.status === 'TIMESHEET_PENDING').length;
  return (
    <ConfirmDialog
      title={`Finalize ${v.periodLabel} payroll?`}
      body={`${k.ready} employees · gross ${formatINR(k.grossPaise)} · net ${formatINR(k.netPaise)}.${excluded ? ` ${excluded} with pending timesheets will be excluded and paid in a later run.` : ''} Payslip PDFs are generated and every employee is notified. This can't be undone.`}
      confirmLabel="Finalize & publish"
      busy={finalize.isPending}
      onConfirm={() => finalize.mutate(undefined)}
      onClose={onClose}
    />
  );
}

function ItemModal({ runId, runStatus, itemId, onClose }: { runId: string; runStatus: string; itemId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: lpKeys.item(itemId), queryFn: () => lpApi.item(itemId) });
  const [holdReason, setHoldReason] = useState('');
  const [holding, setHolding] = useState(false);
  const inv = { invalidate: [lpKeys.payroll, lpKeys.item(itemId)] };
  const hold = useAction(() => lpApi.hold(runId, itemId, holdReason), { success: 'Salary put on hold', ...inv, onSuccess: () => setHolding(false) });
  const release = useAction(() => lpApi.release(runId, itemId), { success: 'Hold released and recalculated', ...inv });
  const d = q.data;
  const earn = d?.lines.filter((l) => l.kind === 'EARNING') ?? [];
  const ded = d?.lines.filter((l) => l.kind === 'DEDUCTION') ?? [];
  const emp = d?.lines.filter((l) => l.kind === 'EMPLOYER') ?? [];
  return (
    <Modal
      className={`${RC_DLG} hrl-item-dlg`}
      title={<RcDlgTitle icon="receipt" sub={d ? [d.department, d.payType === 'STIPEND' ? 'Stipend' : 'Salary'].filter(Boolean).join(' · ') : undefined}>{d ? `${d.name} · ${d.code}` : 'Payroll item'}</RcDlgTitle>}
      onClose={onClose}
      wide
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
          {d?.payslipId && <button className="btn btn-secondary" onClick={() => lpApi.downloadPayslip(d.payslipId!)}>Payslip PDF</button>}
          {runStatus === 'CALCULATED' && d && d.status === 'ON_HOLD' && <button className="btn btn-primary" disabled={release.isPending} onClick={() => release.mutate(undefined)}>Release hold</button>}
          {runStatus === 'CALCULATED' && d && d.status !== 'ON_HOLD' && d.status !== 'EXCLUDED' && <button className="btn btn-secondary" onClick={() => setHolding(true)}>Hold salary</button>}
        </>
      }
    >
      {q.isLoading && <Loading />}
      {q.error && <ErrorBlock error={q.error} />}
      {d && (
        <div className="stack" style={{ gap: 14 }}>
          <div className="row">
            <span className={`em-status ${itemPill(d.status)}`}><i aria-hidden="true" />{d.statusLabel}</span>
            {d.holdReason && <span className="faint">{d.holdReason}</span>}
            {d.errors.map((e) => <span key={e} className="em-status s-deleted"><i aria-hidden="true" />{e}</span>)}
          </div>
          <div className="lp-two">
            <div className="hrl-lines earn">
              <div className="hrl-lines-h"><Icon name="trendingUp" size={14} />Earnings</div>
              <table className="lp-lines">
                <tbody>
                  {earn.map((l) => (
                    <tr key={l.code + l.label}><td>{l.label}</td><td className="num">{formatINR(l.amountPaise)}</td></tr>
                  ))}
                  <tr className="total"><td>Total earnings</td><td className="num">{formatINR(d.grossPaise)}</td></tr>
                </tbody>
              </table>
            </div>
            <div className="hrl-lines ded">
              <div className="hrl-lines-h"><Icon name="arrowDown" size={14} />Deductions</div>
              <table className="lp-lines">
                <tbody>
                  {ded.map((l) => (
                    <tr key={l.code + l.label}><td>{l.label}</td><td className="num">{formatINR(l.amountPaise)}</td></tr>
                  ))}
                  {!ded.length && <tr><td className="faint">No deductions</td><td className="num">{formatINR(0)}</td></tr>}
                  <tr className="total"><td>Total deductions</td><td className="num">{formatINR(d.deductionsPaise)}</td></tr>
                </tbody>
              </table>
            </div>
          </div>
          <div className="hrl-netbar">
            <strong className="tnum">Net {formatINR(d.netPaise)}</strong>
            {emp.length > 0 && <span className="hrl-netbar-emp">Employer: {emp.map((l) => `${l.label} ${formatINR(l.amountPaise)}`).join(' · ')}</span>}
          </div>
          <div className="lp-kv">
            {d.inputs.map((i) => (
              <span key={i.label} style={{ display: 'contents' }}><span>{i.label}</span><span>{i.value}</span></span>
            ))}
          </div>
          {d.trace.length > 0 && <div className="lp-trace">{d.trace.join('\n')}</div>}
          {holding && (
            <div className="field">
              <label htmlFor="hold-r">Hold reason</label>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <input id="hold-r" className="input" value={holdReason} onChange={(e) => setHoldReason(e.target.value)} placeholder="e.g. Exit clearance pending" />
                <button className="btn btn-primary" disabled={holdReason.trim().length < 3 || hold.isPending} onClick={() => hold.mutate(undefined)}>Hold</button>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function SalariesTab() {
  const uk = useMe().region === 'GB';
  const q = useQuery({ queryKey: lpKeys.salaries, queryFn: lpApi.salaries });
  const [open, setOpen] = useState<SalaryListRow | null>(null);
  const allCols: Column<SalaryListRow>[] = [
    {
      key: 'e',
      header: 'Employee',
      render: (r) => (
        <span className="em-person">
          <RcAvatar name={r.name} size={34} />
          <span className="em-person-text">
            <b className="hrl-name">
              {r.name} {r.hold && <span className="hrl-flag">On hold</span>}
            </b>
            <small>{r.code}</small>
          </span>
        </span>
      ),
    },
    { key: 'dp', header: 'Department', render: (r) => (r.department ? <span className="em-dept" style={{ '--h': hueOf(r.department) } as CSSProperties}><i aria-hidden="true" />{r.department}</span> : <span className="faint">—</span>) },
    { key: 't', header: 'Pay type', render: (r) => <span className={`hrl-chip${r.payType === 'STIPEND' ? ' violet' : ''}`}>{r.payType === 'STIPEND' ? 'Stipend' : 'Salary'}</span> },
    { key: 'c', header: 'CTC / year', num: true, render: (r) => (r.ctcAnnualPaise ? <span className="hrl-money net">{formatINR(r.ctcAnnualPaise)}</span> : <span className="em-status s-deleted"><i aria-hidden="true" />No structure</span>) },
    { key: 'g', header: 'Gross / month', num: true, render: (r) => (r.grossMonthlyPaise ? <span className="hrl-money">{formatINR(r.grossMonthlyPaise)}</span> : '—') },
    { key: 'f', header: 'Effective from', render: (r) => <span className="tnum">{r.effectiveFrom ?? '—'}</span> },
    { key: 'r', header: 'Tax regime', render: (r) => (r.payType === 'STIPEND' ? '—' : <span className="em-code">{r.taxRegime === 'OLD' ? 'Old' : 'New'}</span>) },
  ];
  const cols = allCols.filter((c) => !(uk && c.key === 'r'));
  return (
    <>
      {q.error ? (
        <ErrorBlock error={q.error} retry={() => q.refetch()} />
      ) : (
        <div className="rc-table em-table hrl-table">
          <DataTable columns={cols} rows={q.data} loading={q.isLoading} rowKey={(r) => r.employeeId} onRowClick={setOpen} empty="No employees." mobileCards />
        </div>
      )}
      {open && <SalaryEditor employeeId={open.employeeId} onClose={() => setOpen(null)} />}
    </>
  );
}

function longLabel(period: string) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
