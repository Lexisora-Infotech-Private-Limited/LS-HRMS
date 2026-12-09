import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, formatINR, formatMonthYear, zonedDateKey, type ExpenseCategory, type ExpensePolicy, type ExpenseRow, type ExpenseStatus } from '@lexisora/shared';
import { useCan, useIsEmployee } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { fileUrl } from '@/lib/api';
import { FormModal } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Kpis, Loading, Modal, PageHeader, Pills, Tabs, Tag, type Tone } from '@/components/ui';
import { expenseApi, expenseKeys } from '../expenses-api';

type Tab = 'mine' | 'team' | 'all';
const TONE: Record<ExpenseStatus, Tone> = { SUBMITTED: 'accent', APPROVED: 'outline', REIMBURSED: 'neutral', REJECTED: 'danger', CANCELLED: 'neutral' };
const money = (p: number) => formatINR(p, { decimals: true });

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
  const tabs = [
    ...(canSelf ? [{ value: 'mine' as Tab, label: 'My claims' }] : []),
    ...(canApprove ? [{ value: 'team' as Tab, label: 'To approve' }] : []),
    ...(manage ? [{ value: 'all' as Tab, label: 'All claims' }] : []),
  ];

  return (
    <div data-screen-label="Expenses" className="stack" style={{ gap: 18 }}>
      <PageHeader
        title="Expenses"
        sub="Claim business expenses with a receipt. Approved claims are paid with the next salary, tax-free as a reimbursement."
        actions={
          <div className="row" style={{ gap: 8 }}>
            {manage && <button className="btn btn-secondary" onClick={() => setPolicy(true)}>Expense policy</button>}
            {canSelf && <button className="btn btn-primary" onClick={() => setClaim(true)}>New claim</button>}
          </div>
        }
      />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'mine' ? <Mine /> : <Approvals scope={tab === 'all' ? 'all' : 'team'} manage={manage} />}
      {claim && <ClaimModal onClose={() => setClaim(false)} />}
      {policy && <PolicyModal onClose={() => setPolicy(false)} />}
    </div>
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
    { key: 'title', header: 'Claim', render: (r) => <div><div>{r.title}</div><div className="faint" style={{ fontSize: 12 }}>{r.claimNo} · {r.categoryLabel}</div></div> },
    { key: 'date', header: 'Spent on', render: (r) => formatDate(r.expenseDate) },
    { key: 'amount', header: 'Amount', num: true, render: (r) => money(r.amountPaise) },
    { key: 'status', header: 'Status', render: (r) => <StatusCell r={r} /> },
    { key: 'act', header: '', render: (r) => r.status === 'SUBMITTED' && <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); setCancelling(r); }}>Cancel</button> },
  ];
  return (
    <>
      <Kpis
        items={[
          { label: 'Waiting for approval', value: money(d.totals.pendingPaise) },
          { label: 'Approved · to be paid', value: money(d.totals.approvedPaise), sub: 'with your next salary' },
          { label: 'Paid this year', value: money(d.totals.paidThisYearPaise) },
        ]}
      />
      <DataTable columns={cols} rows={d.rows} rowKey={(r) => r.id} onRowClick={setOpen} mobileCards empty="No claims yet. Use New claim to claim an expense." />
      {open && <ClaimDetail r={open} onClose={() => setOpen(null)} />}
      {cancelling && <ConfirmDialog title="Cancel this claim?" body={`${cancelling.title} · ${money(cancelling.amountPaise)}`} confirmLabel="Cancel claim" danger busy={cancel.isPending} onConfirm={() => cancel.mutate(cancelling.id)} onClose={() => setCancelling(null)} />}
    </>
  );
}

function StatusCell({ r }: { r: ExpenseRow }) {
  const extra = r.status === 'APPROVED' && r.payPeriod ? `pay run ${formatMonthYear(`${r.payPeriod}-01`)}` : r.status === 'REIMBURSED' ? (r.reimbursedVia === 'OUTSIDE' ? 'paid outside payroll' : r.payPeriod ? `in ${formatMonthYear(`${r.payPeriod}-01`)} salary` : '') : r.status === 'SUBMITTED' && r.approverName ? `with ${r.approverName}` : '';
  return (
    <div>
      <Tag tone={TONE[r.status]}>{r.statusLabel}</Tag>
      {extra && <div className="faint" style={{ fontSize: 11.5, marginTop: 2 }}>{extra}</div>}
    </div>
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
    { key: 'who', header: 'Employee', render: (r) => <div><div>{r.employeeName}</div><div className="faint" style={{ fontSize: 12 }}>{r.claimNo}</div></div> },
    { key: 'title', header: 'Claim', render: (r) => <div><div>{r.title}</div><div className="faint" style={{ fontSize: 12 }}>{r.categoryLabel} · {formatDate(r.expenseDate)}</div></div> },
    { key: 'amount', header: 'Amount', num: true, render: (r) => money(r.amountPaise) },
    { key: 'receipt', header: 'Receipt', render: (r) => (r.receiptFileId ? <a href={fileUrl(r.receiptFileId)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>View</a> : <span className="faint">None</span>) },
    { key: 'status', header: 'Status', render: (r) => <StatusCell r={r} /> },
  ];
  const opts: { value: ExpenseStatus | 'ALL'; label: string }[] = [
    { value: 'SUBMITTED', label: `Waiting (${d.counts.SUBMITTED})` },
    { value: 'APPROVED', label: `To be paid (${d.counts.APPROVED})` },
    { value: 'REIMBURSED', label: `Paid (${d.counts.REIMBURSED})` },
    { value: 'REJECTED', label: `Rejected (${d.counts.REJECTED})` },
    { value: 'ALL', label: 'All' },
  ];
  return (
    <>
      <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Pills options={opts} value={status} onChange={setStatus} />
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month spent" />
          <span className="faint" style={{ fontSize: 13 }}>Total {money(d.totalPaise)}</span>
        </div>
      </div>
      <DataTable columns={cols} rows={d.rows} rowKey={(r) => r.id} onRowClick={setOpen} mobileCards empty={status === 'SUBMITTED' ? 'Nothing waiting for your decision.' : 'No claims here.'} />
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
  const kv = (k: string, v: React.ReactNode) => (
    <div className="kv-row">
      <span className="faint">{k}</span>
      <span>{v}</span>
    </div>
  );
  return (
    <Modal
      title={`${r.claimNo} · ${r.title}`}
      onClose={onClose}
      actions={
        <>
          {r.canDecide && !reject && (
            <>
              <button className="btn btn-secondary" onClick={() => setReject(true)}>Reject</button>
              <button className="btn btn-primary" disabled={decide.isPending} onClick={() => decide.mutate({ decision: 'APPROVE', comment: comment || undefined })}>Approve</button>
            </>
          )}
          {r.canDecide && reject && (
            <button className="btn btn-danger" disabled={decide.isPending || comment.trim().length < 3} onClick={() => decide.mutate({ decision: 'REJECT', comment })}>Reject claim</button>
          )}
          {manage && r.status === 'APPROVED' && !paid && <button className="btn btn-secondary" onClick={() => setPaid(true)}>Paid outside payroll</button>}
          {manage && paid && <button className="btn btn-primary" disabled={markPaid.isPending || comment.trim().length < 3} onClick={() => markPaid.mutate(comment)}>Mark as paid</button>}
        </>
      }
    >
      <div className="stack" style={{ gap: 6 }}>
        {kv('Employee', r.employeeName)}
        {kv('Category', r.categoryLabel)}
        {kv('Spent on', formatDate(r.expenseDate))}
        {kv('Amount', <b>{money(r.amountPaise)}</b>)}
        {kv('Status', <StatusCell r={r} />)}
        {r.description && kv('Details', r.description)}
        {kv('Receipt', r.receiptFileId ? <a href={fileUrl(r.receiptFileId)} target="_blank" rel="noreferrer">Open receipt</a> : 'None')}
        {r.decidedByName && kv('Decided by', `${r.decidedByName}${r.decidedAt ? ` · ${formatDate(r.decidedAt)}` : ''}`)}
        {r.decisionComment && kv('Comment', r.decisionComment)}
        {(r.canDecide || paid) && (
          <label className="field" style={{ marginTop: 8 }}>
            <span>{paid ? 'How was it paid? (e.g. bank transfer ref)' : reject ? 'Reason for rejecting (the employee sees this)' : 'Comment (optional)'}</span>
            <textarea className="input" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />
          </label>
        )}
      </div>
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
      title="New expense claim"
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
      title="Expense policy"
      wide
      onClose={onClose}
      actions={<button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate(p)}>Save policy</button>}
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="faint" style={{ fontSize: 12.5 }}>Company policy. Reimbursements are paid tax-free with salary; amounts above what the tax rules allow as tax-free (e.g. mileage above the approved rate) should be paid as a taxable earning instead.</div>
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
                <td><input className="input" value={c.label} onChange={(e) => setCat(i, { label: e.target.value })} maxLength={60} /></td>
                <td><input className="input" inputMode="decimal" defaultValue={c.maxPerClaimPaise != null ? c.maxPerClaimPaise / 100 : ''} onChange={(e) => setCat(i, { maxPerClaimPaise: toMinor(e.target.value) })} /></td>
                <td><input type="checkbox" checked={c.active !== false} onChange={(e) => setCat(i, { active: e.target.checked })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          className="btn btn-secondary btn-sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => {
            const label = window.prompt('New category name');
            if (label?.trim()) set({ categories: [...p.categories, { key: keyFor(label), label: label.trim(), maxPerClaimPaise: null, active: true }] });
          }}
        >
          Add category
        </button>
      </div>
    </Modal>
  );
}
