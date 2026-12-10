import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, formatINR, formatMonthYear, zonedDateKey, type ExpenseCategory, type ExpensePolicy, type ExpenseRow, type ExpenseStatus } from '@lexisora/shared';
import { useCan, useIsEmployee } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { fileUrl } from '@/lib/api';
import { FormModal } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, Facts, HealthPill, Person, PillTabs, SectionHead, StatTiles, WorkHero, type Health } from '@/components/premium';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { expenseApi, expenseKeys } from '../expenses-api';
import '../expenses.css';

type Tab = 'mine' | 'team' | 'all';
const PILL: Record<ExpenseStatus, Health> = { SUBMITTED: 'warn', APPROVED: 'done', REIMBURSED: 'good', REJECTED: 'bad', CANCELLED: 'idle' };
const money = (p: number) => formatINR(p, { decimals: true });

/** Centred icon + title + sub, shown instead of an empty table. */
function Empty({ icon, title, sub, good }: { icon: IconName; title: string; sub?: string; good?: boolean }) {
  return (
    <div className={`ex-empty${good ? ' is-good' : ''}`}>
      <span className="ex-empty-ic" aria-hidden="true"><Icon name={icon} size={24} /></span>
      <div className="ex-empty-title">{title}</div>
      {sub && <div className="ex-empty-sub">{sub}</div>}
    </div>
  );
}

/**
 * Expenses: claim with a receipt, track it until paid; approvers decide claims routed to them;
 * HR / finance sees every claim, sets the policy and can mark claims paid outside payroll.
 */
export default function ExpensesPage() {
  const can = useCan();
  const canSelf = can('expenses.self');
  const canApprove = can(['expenses.approve', 'expenses.manage']);
  const manage = can('expenses.manage');
  const [params, setParams] = useSearchParams();
  const want = (params.get('tab') as Tab | null) ?? (canSelf ? 'mine' : 'team');
  const tab: Tab = want === 'all' && manage ? 'all' : want === 'team' && canApprove ? 'team' : canSelf ? 'mine' : 'team';
  const [claim, setClaim] = useState(false);
  const [policy, setPolicy] = useState(false);
  const setTab = (t: Tab) => setParams(t === 'mine' ? {} : { tab: t }, { replace: true });
  // Tab counts read whatever the tabs have already loaded (enabled: false = cache only, no extra request).
  const mineCache = useQuery({ queryKey: expenseKeys.mine, queryFn: expenseApi.mine, enabled: false });
  const teamCache = useQuery({ queryKey: expenseKeys.list('team', 'SUBMITTED', ''), queryFn: () => expenseApi.list('team', 'SUBMITTED'), enabled: false });
  const tabs: { value: Tab; label: string; icon: IconName; count?: number | null }[] = [
    ...(canSelf ? [{ value: 'mine' as Tab, label: 'My claims', icon: 'receipt' as IconName, count: mineCache.data?.rows.length }] : []),
    ...(canApprove ? [{ value: 'team' as Tab, label: 'To approve', icon: 'checkCircle' as IconName, count: teamCache.data?.counts.SUBMITTED }] : []),
    ...(manage ? [{ value: 'all' as Tab, label: 'All claims', icon: 'layers' as IconName }] : []),
  ];

  return (
    <div data-screen-label="Expenses" className="stack" style={{ gap: 18 }}>
      <WorkHero
        icon="receipt"
        kicker="Claims & reimbursements"
        title="Expenses"
        sub="Claim business expenses with a receipt. Approved claims are paid with the next salary, tax-free as a reimbursement."
        actions={
          (manage || canSelf) && (
            <>
              {manage && <button className="btn btn-secondary" onClick={() => setPolicy(true)}><Icon name="settings" size={15} />Expense policy</button>}
              {canSelf && <button className="btn btn-primary" onClick={() => setClaim(true)}><Icon name="plus" size={15} />New claim</button>}
            </>
          )
        }
      />
      {tabs.length > 1 && <PillTabs<Tab> label="Expense views" tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'mine' ? <Mine /> : <Approvals scope={tab === 'all' ? 'all' : 'team'} manage={manage} />}
      {claim && <ClaimModal onClose={() => setClaim(false)} />}
      {policy && <PolicyModal onClose={() => setPolicy(false)} />}
    </div>
  );
}

function ClaimCell({ r, meta }: { r: ExpenseRow; meta: string }) {
  return (
    <span className="ex-claim">
      <span className="ex-claim-ic" aria-hidden="true"><Icon name="receipt" size={16} /></span>
      <span className="ex-claim-text">
        <span className="ex-claim-title">{r.title}</span>
        <span className="ex-claim-meta">{meta}</span>
      </span>
    </span>
  );
}

function Mine() {
  const q = useQuery({ queryKey: expenseKeys.mine, queryFn: expenseApi.mine, enabled: useIsEmployee() });
  const [cancelling, setCancelling] = useState<ExpenseRow | null>(null);
  const [open, setOpen] = useState<ExpenseRow | null>(null);
  const cancel = useAction((id: string) => expenseApi.cancel(id), { success: 'Claim cancelled', invalidate: [expenseKeys.all], onSuccess: () => setCancelling(null) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const cols: Column<ExpenseRow>[] = [
    { key: 'title', header: 'Claim', render: (r) => <ClaimCell r={r} meta={`${r.claimNo} · ${r.categoryLabel}`} /> },
    { key: 'date', header: 'Spent on', render: (r) => <span className="ex-date"><Icon name="calendar" size={13} />{formatDate(r.expenseDate)}</span> },
    { key: 'amount', header: 'Amount', num: true, render: (r) => <span className="ex-amount">{money(r.amountPaise)}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusCell r={r} /> },
    {
      key: 'act',
      header: '',
      render: (r) =>
        r.status === 'SUBMITTED' && (
          <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={(e) => { e.stopPropagation(); setCancelling(r); }}>
            <Icon name="xCircle" size={13} />Cancel
          </button>
        ),
    },
  ];
  return (
    <>
      <StatTiles
        items={[
          { label: 'Waiting for approval', value: money(d.totals.pendingPaise), icon: 'hourglass', tone: 'amber' },
          { label: 'Approved · to be paid', value: money(d.totals.approvedPaise), sub: 'with your next salary', icon: 'checkCircle', tone: 'blue' },
          { label: 'Paid this year', value: money(d.totals.paidThisYearPaise), icon: 'wallet', tone: 'green' },
        ]}
      />
      <section className="pcard">
        <SectionHead icon="receipt" title="My claims" count={d.rows.length} />
        {d.rows.length === 0 ? (
          <Empty icon="receipt" title="No claims yet" sub="Use New claim to claim an expense." />
        ) : (
          <div className="ptable wk-ptable">
            <DataTable columns={cols} rows={d.rows} rowKey={(r) => r.id} onRowClick={setOpen} mobileCards />
          </div>
        )}
      </section>
      {open && <ClaimDetail r={open} onClose={() => setOpen(null)} />}
      {cancelling && (
        <ConfirmDialog
          title={<DialogTitle icon="xCircle">Cancel this claim?</DialogTitle>}
          body={`${cancelling.title} · ${money(cancelling.amountPaise)}`}
          confirmLabel="Cancel claim"
          danger
          busy={cancel.isPending}
          onConfirm={() => cancel.mutate(cancelling.id)}
          onClose={() => setCancelling(null)}
        />
      )}
    </>
  );
}

function StatusCell({ r }: { r: ExpenseRow }) {
  const extra = r.status === 'APPROVED' && r.payPeriod ? `pay run ${formatMonthYear(`${r.payPeriod}-01`)}` : r.status === 'REIMBURSED' ? (r.reimbursedVia === 'OUTSIDE' ? 'paid outside payroll' : r.payPeriod ? `in ${formatMonthYear(`${r.payPeriod}-01`)} salary` : '') : r.status === 'SUBMITTED' && r.approverName ? `with ${r.approverName}` : '';
  return (
    <span className="ex-status">
      <HealthPill kind={PILL[r.status]}>{r.statusLabel}</HealthPill>
      {extra && <span className="ex-status-extra">{extra}</span>}
    </span>
  );
}

function Approvals({ scope, manage }: { scope: 'team' | 'all'; manage: boolean }) {
  const [status, setStatus] = useState<ExpenseStatus | 'ALL'>(scope === 'all' ? 'APPROVED' : 'SUBMITTED');
  const [month, setMonth] = useState('');
  const [open, setOpen] = useState<ExpenseRow | null>(null);
  const q = useQuery({ queryKey: expenseKeys.list(scope, status, month), queryFn: () => expenseApi.list(scope, status, month || undefined) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const cols: Column<ExpenseRow>[] = [
    { key: 'who', header: 'Employee', render: (r) => <Person name={r.employeeName} sub={r.claimNo} /> },
    { key: 'title', header: 'Claim', render: (r) => <ClaimCell r={r} meta={`${r.categoryLabel} · ${formatDate(r.expenseDate)}`} /> },
    { key: 'amount', header: 'Amount', num: true, render: (r) => <span className="ex-amount">{money(r.amountPaise)}</span> },
    {
      key: 'receipt',
      header: 'Receipt',
      render: (r) =>
        r.receiptFileId ? (
          <a className="ex-receipt" href={fileUrl(r.receiptFileId)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            <Icon name="paperclip" size={13} />View
          </a>
        ) : (
          <span className="faint">None</span>
        ),
    },
    { key: 'status', header: 'Status', render: (r) => <StatusCell r={r} /> },
  ];
  const opts: { value: ExpenseStatus | 'ALL'; label: string; n?: number }[] = [
    { value: 'SUBMITTED', label: 'Waiting', n: d.counts.SUBMITTED },
    { value: 'APPROVED', label: 'To be paid', n: d.counts.APPROVED },
    { value: 'REIMBURSED', label: 'Paid', n: d.counts.REIMBURSED },
    { value: 'REJECTED', label: 'Rejected', n: d.counts.REJECTED },
    { value: 'ALL', label: 'All' },
  ];
  return (
    <>
      <StatTiles
        items={[
          { label: 'Waiting', value: d.counts.SUBMITTED, sub: scope === 'team' ? 'for your decision' : 'for a decision', icon: 'hourglass', tone: d.counts.SUBMITTED ? 'amber' : 'green' },
          { label: 'To be paid', value: d.counts.APPROVED, sub: 'with the next pay run', icon: 'checkCircle', tone: 'blue' },
          { label: 'Paid', value: d.counts.REIMBURSED, icon: 'wallet', tone: 'green' },
          { label: 'Rejected', value: d.counts.REJECTED, icon: 'xCircle', tone: 'slate' },
        ]}
      />
      <section className="pcard">
        <SectionHead icon={scope === 'all' ? 'layers' : 'checkCircle'} title={scope === 'all' ? 'All claims' : 'Claims to approve'} count={d.rows.length} />
        <div className="ex-toolbar">
          <div className="ex-filters" role="group" aria-label="Filter by status">
            {opts.map((o) => (
              <button key={o.value} type="button" className="ex-chip" aria-pressed={o.value === status} onClick={() => setStatus(o.value)}>
                {o.label}
                {o.n != null && <span className="ex-chip-n">{o.n}</span>}
              </button>
            ))}
          </div>
          <div className="ex-tools-end">
            <input className="input ex-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month spent" />
            <span className="ex-total"><Icon name="wallet" size={14} />Total <b>{money(d.totalPaise)}</b></span>
          </div>
        </div>
        {d.rows.length === 0 ? (
          status === 'SUBMITTED' ? (
            <Empty icon="check" good title="All caught up" sub="Nothing waiting for your decision." />
          ) : (
            <Empty icon="receipt" title="No claims here" sub="Try another status or month." />
          )
        ) : (
          <div className="ptable wk-ptable">
            <DataTable columns={cols} rows={d.rows} rowKey={(r) => r.id} onRowClick={setOpen} mobileCards />
          </div>
        )}
      </section>
      {open && <ClaimDetail r={open} manage={manage} onClose={() => setOpen(null)} />}
    </>
  );
}

function ClaimDetail({ r, manage, onClose }: { r: ExpenseRow; manage?: boolean; onClose: () => void }) {
  const [reject, setReject] = useState(false);
  const [paid, setPaid] = useState(false);
  const [comment, setComment] = useState('');
  const decide = useAction((b: { decision: 'APPROVE' | 'REJECT'; comment?: string }) => expenseApi.decide(r.id, b), {
    success: (x) => (x.status === 'APPROVED' ? 'Approved · it will be paid with the next pay run' : 'Claim rejected'),
    invalidate: [expenseKeys.all],
    onSuccess: onClose,
  });
  const markPaid = useAction((note: string) => expenseApi.markPaid(r.id, { note }), { success: 'Marked as paid', invalidate: [expenseKeys.all], onSuccess: onClose });
  return (
    <Modal
      title={<DialogTitle icon="receipt">{`${r.claimNo} · ${r.title}`}</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          {r.canDecide && !reject && (
            <>
              <button className="btn btn-secondary" onClick={() => setReject(true)}><Icon name="xCircle" size={15} />Reject</button>
              <button className="btn btn-primary" disabled={decide.isPending} onClick={() => decide.mutate({ decision: 'APPROVE', comment: comment || undefined })}><Icon name="check" size={15} />Approve</button>
            </>
          )}
          {r.canDecide && reject && (
            <button className="btn btn-danger" disabled={decide.isPending || comment.trim().length < 3} onClick={() => decide.mutate({ decision: 'REJECT', comment })}>Reject claim</button>
          )}
          {manage && r.status === 'APPROVED' && !paid && <button className="btn btn-secondary" onClick={() => setPaid(true)}><Icon name="wallet" size={15} />Paid outside payroll</button>}
          {manage && paid && <button className="btn btn-primary" disabled={markPaid.isPending || comment.trim().length < 3} onClick={() => markPaid.mutate(comment)}>Mark as paid</button>}
        </>
      }
    >
      <Facts
        rows={[
          { icon: 'user', label: 'Employee', value: <Person name={r.employeeName} size={24} /> },
          { icon: 'layers', label: 'Category', value: r.categoryLabel },
          { icon: 'calendar', label: 'Spent on', value: formatDate(r.expenseDate) },
          { icon: 'wallet', label: 'Amount', value: <b>{money(r.amountPaise)}</b> },
          { icon: 'checkCircle', label: 'Status', value: <StatusCell r={r} /> },
          { icon: 'fileText', label: 'Details', value: r.description, hide: !r.description },
          { icon: 'paperclip', label: 'Receipt', value: r.receiptFileId ? <a href={fileUrl(r.receiptFileId)} target="_blank" rel="noreferrer">Open receipt</a> : 'None' },
          { icon: 'user', label: 'Decided by', value: `${r.decidedByName}${r.decidedAt ? ` · ${formatDate(r.decidedAt)}` : ''}`, hide: !r.decidedByName },
          { icon: 'pen', label: 'Comment', value: r.decisionComment, hide: !r.decisionComment },
        ]}
      />
      {(r.canDecide || paid) && (
        <label className="field" style={{ marginTop: 8 }}>
          <span>{paid ? 'How was it paid? (e.g. bank transfer ref)' : reject ? 'Reason for rejecting (the employee sees this)' : 'Comment (optional)'}</span>
          <textarea className="input" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />
        </label>
      )}
    </Modal>
  );
}

function ClaimModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: expenseKeys.policy, queryFn: expenseApi.policy });
  const save = useAction((v: Record<string, any>) => expenseApi.create({ category: v.category, title: v.title, description: v.description || null, expenseDate: v.expenseDate, amountPaise: v.amountPaise, receiptFileId: v.receiptFileId || null }), {
    success: (x) => `Claim ${x.claimNo} sent${x.approverName ? ` to ${x.approverName}` : ''}`,
    invalidate: [expenseKeys.all],
    onSuccess: onClose,
  });
  if (q.isLoading || !q.data) return null;
  const p = q.data;
  const today = zonedDateKey(new Date());
  return (
    <FormModal
      title={<DialogTitle icon="receipt">New expense claim</DialogTitle>}
      intro={<span className="faint" style={{ fontSize: 12.5 }}>{p.receiptRequiredAbovePaise === 0 ? 'A receipt is required for every claim.' : `A receipt is required above ${money(p.receiptRequiredAbovePaise)}.`} Expenses older than {p.maxAgeDays} days can't be claimed.</span>}
      fields={[
        { name: 'category', label: 'Category', type: 'select', required: true, options: p.categories.filter((c) => c.active !== false).map((c) => ({ value: c.key, label: c.maxPerClaimPaise != null ? `${c.label} (up to ${money(c.maxPerClaimPaise)})` : c.label })) },
        { name: 'expenseDate', label: 'Spent on', type: 'date', required: true, max: today },
        { name: 'title', label: 'What was it for?', type: 'text', span: 2, required: true, placeholder: 'e.g. Taxi to client office', maxLength: 120 },
        { name: 'amountPaise', label: 'Amount', type: 'money', required: true },
        { name: 'receiptFileId', label: 'Receipt (photo or PDF)', type: 'file', category: 'bill', accept: 'image/*,application/pdf', required: p.receiptRequiredAbovePaise === 0 },
        { name: 'description', label: 'Details (optional)', type: 'area', span: 2, maxLength: 1000 },
      ]}
      initial={{ expenseDate: today }}
      submitLabel="Submit claim"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync(v)}
    />
  );
}

function PolicyModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: expenseKeys.policy, queryFn: expenseApi.policy });
  const [draft, setDraft] = useState<ExpensePolicy | null>(null);
  const save = useAction((b: ExpensePolicy) => expenseApi.savePolicy(b), { success: 'Expense policy saved', invalidate: [expenseKeys.all], onSuccess: onClose });
  if (q.isLoading || !q.data) return null;
  const p = draft ?? q.data;
  const set = (patch: Partial<ExpensePolicy>) => setDraft({ ...p, ...patch });
  const setCat = (i: number, patch: Partial<ExpenseCategory>) => set({ categories: p.categories.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const toMinor = (s: string) => (s.trim() === '' ? null : Math.round(Number(s.replace(/[,₹£\s]/g, '')) * 100));
  const keyFor = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `cat-${p.categories.length + 1}`;
  return (
    <Modal
      title={<DialogTitle icon="settings">Expense policy</DialogTitle>}
      wide
      onClose={onClose}
      actions={<button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate(p)}><Icon name="check" size={15} />Save policy</button>}
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="wk-hint">
          <Icon name="book" size={15} />
          <span>Company policy. Reimbursements are paid tax-free with salary; amounts above what the tax rules allow as tax-free (e.g. mileage above the approved rate) should be paid as a taxable earning instead.</span>
        </div>
        <div className="grid-2-1" style={{ gap: 12 }}>
          <label className="field">
            <span>Receipt required above (0 = always)</span>
            <input className="input" inputMode="decimal" defaultValue={p.receiptRequiredAbovePaise / 100} onChange={(e) => set({ receiptRequiredAbovePaise: toMinor(e.target.value) ?? 0 })} />
          </label>
          <label className="field">
            <span>Oldest claimable expense (days)</span>
            <input className="input" type="number" min={1} max={365} value={p.maxAgeDays} onChange={(e) => set({ maxAgeDays: Number(e.target.value) || 1 })} />
          </label>
        </div>
        <div className="ptable ex-policy-table">
          <table className="table">
            <thead>
              <tr>
                <th>Category</th>
                <th>Limit per claim (empty = none)</th>
                <th>In use</th>
              </tr>
            </thead>
            <tbody>
              {p.categories.map((c, i) => (
                <tr key={c.key}>
                  <td><input className="input" value={c.label} onChange={(e) => setCat(i, { label: e.target.value })} maxLength={60} aria-label="Category name" /></td>
                  <td><input className="input" inputMode="decimal" defaultValue={c.maxPerClaimPaise != null ? c.maxPerClaimPaise / 100 : ''} onChange={(e) => setCat(i, { maxPerClaimPaise: toMinor(e.target.value) })} aria-label={`Limit per claim for ${c.label}`} /></td>
                  <td><input type="checkbox" checked={c.active !== false} onChange={(e) => setCat(i, { active: e.target.checked })} aria-label={`${c.label} in use`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          className="btn btn-secondary btn-sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => {
            const label = window.prompt('New category name');
            if (label?.trim()) set({ categories: [...p.categories, { key: keyFor(label), label: label.trim(), maxPerClaimPaise: null, active: true }] });
          }}
        >
          <Icon name="plus" size={14} />Add category
        </button>
      </div>
    </Modal>
  );
}
