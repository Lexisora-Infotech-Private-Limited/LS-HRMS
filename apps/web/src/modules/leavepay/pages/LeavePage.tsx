import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { HALF_DAY_OPTIONS, LEAVE_ATTACHMENT_ACCEPT, LEAVE_ATTACHMENT_MAX_BYTES, LEAVE_STATUS_TONE, type CompOffRow, type LeaveApplyInput, type LeaveRequestRow, type TeamRequestRow, zoneOffsetMinutes } from '@lexisora/shared';
import { uploadFile } from '@/lib/api';
import { useCan, useIsEmployee, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FileDrop, MultiSelect } from '@/components/form';
import { useLookups, opts } from '@/components/lookups';
import { DataTable, type Column } from '@/components/table';
import { Check, Empty, ErrorBlock, Loading, Modal, Seg, Tabs, Tag, rt } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { LEAVE_ALL, fmtDays, lpApi, lpKeys } from '../api';
import { LeaveDocument, RejectModal } from '../components';
import { BalanceRing } from '../widgets';
import '../leavepay.css';

type Tab = 'mine' | 'team';

export default function LeavePage() {
  const can = useCan();
  const canApprove = can(['leave.approve', 'leave.manage']);
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'team' && canApprove ? 'team' : 'mine';
  const [applyOpen, setApplyOpen] = useState(params.get('apply') === '1');
  const [openId, setOpenId] = useState<string | null>(null);
  const team = useQuery({ queryKey: [...lpKeys.team, 'PENDING'], queryFn: () => lpApi.team('PENDING'), enabled: canApprove });

  useEffect(() => {
    if (params.get('apply') === '1') {
      setApplyOpen(true);
      const p = new URLSearchParams(params);
      p.delete('apply');
      setParams(p, { replace: true });
    }
  }, [params, setParams]);

  const setTab = (t: Tab) => {
    const p = new URLSearchParams(params);
    if (t === 'team') p.set('tab', 'team');
    else p.delete('tab');
    setParams(p, { replace: true });
  };

  return (
    <div data-screen-label="Time off" className="stack" style={{ gap: 20 }}>
      <section className="phero">
        <svg className="phero-art" viewBox="0 0 220 180" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="150" cy="70" r="38" />
            <circle cx="150" cy="70" r="66" />
            <circle cx="150" cy="70" r="94" strokeDasharray="3 6" />
          </g>
        </svg>
        <div className="phero-main">
          <span className="phero-ic" aria-hidden="true">
            <Icon name="sun" size={26} />
          </span>
          <div className="phero-text">
            <h2>{rt('Time off')}</h2>
            <p>{rt('Requests route to your Reporting Manager, or the next manager up who can approve leave; approved leave flows into payroll.')}</p>
          </div>
          <button className="btn btn-primary" onClick={() => setApplyOpen(true)}>
            <Icon name="calendarPlus" size={17} />
            Apply time off
          </button>
        </div>
      </section>
      {canApprove && (
        <Tabs<Tab>
          tabs={[
            { value: 'mine', label: 'My time off' },
            { value: 'team', label: `Team requests${team.data ? ` · ${team.data.length}` : ''}` },
          ]}
          value={tab}
          onChange={setTab}
        />
      )}
      {tab === 'mine' ? <MyTimeOff onOpen={setOpenId} /> : <TeamRequests onOpen={setOpenId} />}
      {applyOpen && <ApplyModal onClose={() => setApplyOpen(false)} />}
      {openId && <RequestModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

// ── My time off ──────────────────────────────────────────────────────────

function MyTimeOff({ onOpen }: { onOpen: (id: string) => void }) {
  const isEmp = useIsEmployee();
  const balances = useQuery({ queryKey: lpKeys.balances, queryFn: lpApi.balances, enabled: isEmp });
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [page, setPage] = useState(1);
  const status = HISTORY_FILTERS.find((f) => f.value === filter)?.status;
  const history = useQuery({
    queryKey: [...lpKeys.myRequests, 'page', filter, page],
    queryFn: () => lpApi.myRequests({ page, pageSize: HISTORY_PAGE, ...(status ? { status } : {}) }),
    placeholderData: (prev) => prev,
    enabled: isEmp,
  });
  const total = history.data?.total ?? 0;
  const upcoming = useQuery({ queryKey: lpKeys.upcoming, queryFn: lpApi.upcoming, enabled: isEmp });
  const cols: Column<LeaveRequestRow>[] = [
    {
      key: 't',
      header: 'Type',
      render: (r) => (
        <span className="lp-type">
          <span className="lp-type-ic" aria-hidden="true">
            <Icon name={typeIcon(r.typeName)} size={15} />
          </span>
          <span>
            {r.typeName}
            {r.autoReason === 'LATE_ARRIVAL' && <> <Tag tone="outline" title="Booked by attendance: you were very late, or late more times this month than allowed. Excusing the late mark removes it.">Late arrival</Tag></>}
            {r.hasAttachment && <> <LeaveDocument row={r} /></>}
          </span>
        </span>
      ),
    },
    {
      key: 'd',
      header: 'Dates',
      render: (r) => (
        <span className="lp-dates">
          <Icon name="calendar" size={14} />
          {r.dates}
        </span>
      ),
    },
    { key: 'n', header: 'Days', render: (r) => <span className="lp-days-chip">{fmtDays(r.days)}</span> },
    { key: 'r', header: 'Reason', render: (r) => r.reason ?? <span className="faint">—</span> },
    { key: 's', header: 'Status', render: (r) => <StatusPill status={r.status} label={r.statusLabel} /> },
  ];
  return (
    <>
      {balances.error ? (
        <ErrorBlock error={balances.error} retry={() => balances.refetch()} />
      ) : (
        <div className="lp-balances">
          {balances.isLoading && <Loading />}
          {(balances.data ?? []).map((b, i) => (
            <div key={b.leaveTypeId} className={`lp-bal r${i % 4}`}>
              <svg className="lp-bal-art" viewBox="0 0 100 100" aria-hidden="true">
                <circle cx="80" cy="20" r="34" />
                <circle cx="80" cy="20" r="52" />
              </svg>
              <div className="lp-bal-head">
                <span className="lp-bal-ic" aria-hidden="true">
                  <Icon name={typeIcon(b.name)} size={17} />
                </span>
                <span className="lp-bal-name">{b.name}</span>
              </div>
              <div className="lp-bal-body">
                <BalanceRing available={b.available} total={b.total} />
                <div className="lp-bal-meta">
                  <span className="lp-bal-label">days available</span>
                  {b.meta && <span>{b.meta}</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="lp-stack">
        <div className="lp-side">
          <section className="pcard">
            <div className="pcard-h">
              <IconTile name="calendar" size={32} />
              <h3>Upcoming</h3>
            </div>
            {upcoming.isLoading && <Loading />}
            {!!upcoming.data?.length && (
              <ul className="lp-rows">
                {upcoming.data.map((u, i) => (
                  <li key={`${u.kind}-${u.date}-${i}`} className={u.kind === 'HOLIDAY' ? 'k-holiday' : 'k-leave'}>
                    <span className="lp-row-ic" aria-hidden="true">
                      <Icon name={u.kind === 'HOLIDAY' ? 'sparkle' : 'sun'} size={16} />
                    </span>
                    <span className="lp-row-main">
                      {u.label}
                      {u.status && u.status !== 'Approved' && <span className="faint"> · {u.status}</span>}
                    </span>
                    <span className="lp-row-end">{u.dates}</span>
                  </li>
                ))}
              </ul>
            )}
            {upcoming.data && !upcoming.data.length && <div className="faint" style={{ fontSize: 13.5 }}>No holidays or leave in the next four months.</div>}
          </section>
          <CompOffList />
        </div>
        <section className="pcard">
          <div className="pcard-h lp-hist-h">
            <IconTile name="history" size={32} />
            <h3>History</h3>
            <div className="lp-filters" role="tablist" aria-label="Filter history by status">
              {HISTORY_FILTERS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.value}
                  className={`lp-filter${filter === f.value ? ' on' : ''} f-${f.value}`}
                  onClick={() => {
                    setFilter(f.value);
                    setPage(1);
                  }}
                >
                  <i aria-hidden="true" />
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          {history.error ? (
            <ErrorBlock error={history.error} retry={() => history.refetch()} />
          ) : (
            <div className={`ptable${history.isFetching && !history.isLoading ? ' busy' : ''}`}>
              <DataTable
                columns={cols}
                rows={history.data?.items}
                loading={history.isLoading}
                rowKey={(r) => r.id}
                onRowClick={(r) => onOpen(r.id)}
                empty={filter === 'all' ? 'No time off requests yet.' : 'No requests with this status.'}
              />
            </div>
          )}
          {total > HISTORY_PAGE && <HistoryPager page={page} total={total} onPage={setPage} />}
        </section>
      </div>
    </>
  );
}

const HISTORY_PAGE = 10;
type HistoryFilter = 'all' | 'pending' | 'approved' | 'rejected' | 'cancelled';
const HISTORY_FILTERS: { value: HistoryFilter; label: string; status?: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending', status: 'PENDING,CANCELLATION_PENDING' },
  { value: 'approved', label: 'Approved', status: 'APPROVED' },
  { value: 'rejected', label: 'Rejected', status: 'REJECTED' },
  { value: 'cancelled', label: 'Cancelled', status: 'CANCELLED,WITHDRAWN' },
];

/** "11–20 of 23" with previous / numbered / next buttons. */
function HistoryPager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / HISTORY_PAGE));
  // Up to 5 numbers around the current page.
  const start = Math.max(1, Math.min(page - 2, pages - 4));
  const nums = Array.from({ length: Math.min(5, pages) }, (_, i) => start + i);
  return (
    <nav className="lp-pager" aria-label="History pages">
      <span className="lp-pager-info">
        {(page - 1) * HISTORY_PAGE + 1}–{Math.min(total, page * HISTORY_PAGE)} of {total}
      </span>
      <div className="lp-pager-btns">
        <button type="button" className="lp-pg" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <Icon name="arrowRight" size={14} className="flip" />
        </button>
        {nums.map((n) => (
          <button key={n} type="button" className={`lp-pg${n === page ? ' on' : ''}`} aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>
            {n}
          </button>
        ))}
        <button type="button" className="lp-pg" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <Icon name="arrowRight" size={14} />
        </button>
      </div>
    </nav>
  );
}

/** Glyph for a leave type by its name (Earned, Casual, Sick, Comp-off…); anything else gets a calendar. */
function typeIcon(name: string): IconName {
  const n = name.toLowerCase();
  if (n.includes('sick') || n.includes('medical')) return 'heart';
  if (n.includes('casual')) return 'sun';
  if (n.includes('comp')) return 'award';
  if (n.includes('earned') || n.includes('privilege') || n.includes('annual')) return 'leaf';
  return 'calendar';
}

/** Leave status as a coloured pill: pending amber, approved green, the rest grey. */
function StatusPill({ status, label }: { status: string; label: string }) {
  const cls = status === 'PENDING' || status === 'CANCELLATION_PENDING' ? 'st-pending' : status === 'APPROVED' ? 'st-approved' : 'st-other';
  return (
    <span className={`lp-st ${cls}`}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

const COMP_OFF_SOURCE: Record<string, string> = { TIMESHEET: 'from timesheet', REQUEST: 'requested', MANUAL: 'HR credit' };
const shortDate = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Comp-off earned for work on weekly offs / holidays (auto-credited from approved timesheets, requests, HR credits). */
function CompOffList() {
  const q = useQuery({ queryKey: lpKeys.compOffs, queryFn: lpApi.myCompOffs, enabled: useIsEmployee() });
  const rows = (q.data ?? []).filter((g) => g.status !== 'REJECTED' && g.status !== 'CANCELLED').slice(0, 8);
  if (!rows.length) return null;
  const state = (g: CompOffRow) =>
    g.status === 'PENDING' ? 'Pending approval' : g.status === 'USED' ? 'Used' : g.status === 'EXPIRED' ? 'Expired' : `${fmtDays(g.remaining)} left · use by ${shortDate(g.expiresOn)}`;
  return (
    <section className="pcard">
      <div className="pcard-h">
        <IconTile name="award" size={32} />
        <h3>Comp-off</h3>
      </div>
      <ul className="lp-rows">
        {rows.map((g) => {
          const done = g.status === 'EXPIRED' || g.status === 'USED';
          return (
            <li key={g.id} title={g.reason ?? undefined} className={done ? 'k-done' : g.status === 'PENDING' ? 'k-pending' : 'k-live'}>
              <span className="lp-row-ic" aria-hidden="true">
                <Icon name={done ? 'xCircle' : g.status === 'PENDING' ? 'hourglass' : 'checkCircle'} size={16} />
              </span>
              <span className="lp-row-main">
                {fmtDays(g.units)} day · worked {shortDate(g.workedDate)}
                <span className="faint"> · {COMP_OFF_SOURCE[g.source] ?? g.source.toLowerCase()}</span>
              </span>
              <span className="lp-row-end">{state(g)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ── Team requests ────────────────────────────────────────────────────────

function TeamRequests({ onOpen }: { onOpen: (id: string) => void }) {
  const [view, setView] = useState<'PENDING' | 'HISTORY'>('PENDING');
  const [rejecting, setRejecting] = useState<TeamRequestRow | null>(null);
  const q = useQuery({ queryKey: [...lpKeys.team, view], queryFn: () => lpApi.team(view) });
  const approve = useAction((r: TeamRequestRow) => (r.kind === 'COMP_OFF' ? lpApi.approveCompOff(r.id) : r.status === 'CANCELLATION_PENDING' ? lpApi.decideCancellation(r.id, true) : lpApi.approve(r.id)), {
    success: (_x, r) => `${r.kind === 'COMP_OFF' ? 'Comp-off' : r.typeName} for ${r.employeeName} approved`,
    invalidate: [LEAVE_ALL, ['approvals']],
  });
  const cols: Column<TeamRequestRow>[] = [
    { key: 'e', header: 'Employee', render: (r) => <div><div>{r.employeeName}</div><div className="faint" style={{ fontSize: 11.5 }}>{r.employeeCode}{r.department ? ` · ${r.department}` : ''}</div></div> },
    { key: 't', header: 'Type', render: (r) => <span>{r.typeName}{r.hasAttachment && <> <LeaveDocument row={r} /></>}</span> },
    { key: 'd', header: 'Dates', render: (r) => r.dates },
    { key: 'n', header: 'Days', num: true, render: (r) => fmtDays(r.days) },
    { key: 'r', header: 'Reason', render: (r) => r.reason ?? r.evidence ?? <span className="faint">—</span> },
    { key: 'b', header: 'Balance after', num: true, render: (r) => (r.balanceAfter === null ? '—' : fmtDays(r.balanceAfter)) },
    { key: 'o', header: 'Team off', num: true, render: (r) => (r.teamOverlap ? <Tag tone="outline">{r.teamOverlap}</Tag> : '0') },
    {
      key: 'a',
      header: view === 'PENDING' ? '' : 'Status',
      render: (r) =>
        view === 'PENDING' ? (
          <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
            <button className="btn btn-secondary btn-sm" onClick={() => setRejecting(r)}>Reject</button>
            <button className="btn btn-primary btn-sm" disabled={approve.isPending} onClick={() => approve.mutate(r)}>Approve</button>
          </div>
        ) : (
          <Tag tone={LEAVE_STATUS_TONE[r.status]}>{r.statusLabel}</Tag>
        ),
    },
  ];
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row-between">
        <Seg options={[{ value: 'PENDING', label: 'Pending' }, { value: 'HISTORY', label: 'Decided' }]} value={view} onChange={setView} />
        <span className="faint" style={{ fontSize: 12.5 }}>Balance after, and how many of your team are already off on those dates.</span>
      </div>
      {q.error ? <ErrorBlock error={q.error} retry={() => q.refetch()} /> : <DataTable columns={cols} rows={q.data} loading={q.isLoading} rowKey={(r) => `${r.kind}-${r.id}`} onRowClick={(r) => r.kind === 'LEAVE' && onOpen(r.id)} empty={view === 'PENDING' ? 'No requests waiting for you.' : 'Nothing decided yet.'} />}
      {rejecting && <RejectModal row={rejecting} onClose={() => setRejecting(null)} />}
    </div>
  );
}

// ── Apply ────────────────────────────────────────────────────────────────

const LEAVE_DOC_TYPES = LEAVE_ATTACHMENT_ACCEPT.split(',');
/** The picked supporting document: uploaded as soon as it is chosen, so the preview and Submit know it's there. */
type PickedDoc = { file: File; id: string | null; uploading: boolean; error: string | null };

const istToday = () => new Date(Date.now() + zoneOffsetMinutes(new Date()) * 60_000).toISOString().slice(0, 10);
const addDaysKey = (key: string, n: number) => new Date(new Date(`${key}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

function ApplyModal({ onClose }: { onClose: () => void }) {
  const look = useLookups(['leaveTypes', 'employees']);
  const typeRows = useQuery({ queryKey: lpKeys.types, queryFn: lpApi.types });
  const balances = useQuery({ queryKey: lpKeys.balances, queryFn: lpApi.balances });
  // Only the types that apply to me (my balances list): an intern sees Sick leave, not Earned / Casual… (L20).
  const types = opts(look.data, 'leaveTypes').filter((t) => !balances.data || balances.data.some((b) => b.leaveTypeId === t.value));
  const me = useMe();
  const [v, setV] = useState({ leaveTypeId: '', fromDate: '', toDate: '', halfDay: 'NONE' as LeaveApplyInput['halfDay'], notify: [] as string[], reason: '', acceptLop: false });
  const set = (k: keyof typeof v, val: any) => setV((s) => ({ ...s, [k]: val }));
  const [doc, setDoc] = useState<PickedDoc | null>(null);
  const pickDoc = (file: File | null) => {
    if (!file) return setDoc(null);
    if (!LEAVE_DOC_TYPES.includes(file.type)) return setDoc({ file, id: null, uploading: false, error: 'Attach the document as a PDF or an image (PNG, JPG, WebP)' });
    if (file.size > LEAVE_ATTACHMENT_MAX_BYTES) return setDoc({ file, id: null, uploading: false, error: 'The document is larger than 10 MB' });
    setDoc({ file, id: null, uploading: true, error: null });
    // Ignore the result if another file was picked (or this one removed) while it uploaded.
    uploadFile(file, 'leave')
      .then((f) => setDoc((d) => (d?.file === file ? { ...d, id: f.id, uploading: false } : d)))
      .catch((e: Error) => setDoc((d) => (d?.file === file ? { ...d, uploading: false, error: e.message || 'Upload failed · try again' } : d)));
  };
  useEffect(() => {
    // Pick the first type that applies (also when the list narrows once my balances arrive).
    if (types.length && !types.some((t) => t.value === v.leaveTypeId)) set('leaveTypeId', types[0]!.value);
  }, [types, v.leaveTypeId]);
  const backdateLimitDays = typeRows.data?.find((t) => t.id === v.leaveTypeId)?.backdateLimitDays ?? 0;
  const minFromDate = addDaysKey(istToday(), -backdateLimitDays);
  // Clamp an already-picked From date when switching to a leave type with a tighter backdating limit.
  useEffect(() => {
    if (v.fromDate && v.fromDate < minFromDate) set('fromDate', minFromDate);
  }, [minFromDate, v.fromDate]);
  const single = !!v.fromDate && (v.fromDate === v.toDate || !v.toDate);
  // A type without half days (e.g. Comp-off) turns an earlier "First half" back into a full day (L19).
  const halfAllowed = balances.data?.find((b) => b.leaveTypeId === v.leaveTypeId)?.allowHalfDay !== false;
  const halfDay: LeaveApplyInput['halfDay'] = single && halfAllowed ? v.halfDay : 'NONE';
  const body: LeaveApplyInput | null = useMemo(() => {
    if (!v.leaveTypeId || !v.fromDate) return null;
    const to = v.toDate || v.fromDate;
    if (to < v.fromDate) return null;
    return { leaveTypeId: v.leaveTypeId, fromDate: v.fromDate, toDate: to, halfDay, fromSession: 'FULL', toSession: 'FULL', notifyEmployeeIds: v.notify, reason: v.reason.trim(), acceptLop: v.acceptLop, attachmentFileId: doc?.id ?? null };
  }, [v, halfDay, doc?.id]);
  const preview = useQuery({
    queryKey: ['leavepay', 'preview', body && { ...body, reason: '' }],
    queryFn: () => lpApi.preview(body!),
    enabled: !!body,
    placeholderData: (p) => p,
    retry: false,
  });
  const p = body ? preview.data : undefined;
  // My approver is known before any dates are picked; the preview (once dates are in) has the final say.
  const myApprover = useQuery({ queryKey: lpKeys.myApprover, queryFn: lpApi.myApprover });
  const approver = p?.approver ?? myApprover.data?.approver ?? null;
  const approverName = approver?.name ?? null;
  // CEO / MD… (Leave setup → auto-approve designations): approved on submit, no approver.
  const autoApprove = p?.autoApprove ?? myApprover.data?.autoApprove ?? false;
  const submit = useAction(() => lpApi.apply(body!), {
    success: () => (autoApprove ? 'Time off approved' : `Request sent to ${approverName ?? 'your Reporting Manager'}`),
    invalidate: [LEAVE_ALL, ['approvals']],
    onSuccess: onClose,
  });
  const bal = balances.data?.find((b) => b.leaveTypeId === v.leaveTypeId);
  // FYI recipients: anyone but me and my approver (who is notified anyway). The API takes up to 10.
  const approverId = approver?.id ?? null;
  const people = opts(look.data, 'employees').filter((o) => o.value !== me.employeeId && o.value !== approverId);
  const notifyIds = v.notify.filter((id) => id !== approverId);
  // The leave type decides when a document is needed (Leave setup → "Document required after N days").
  const docMissing = !!p?.documentRequired && !doc?.id;
  const blocked = !body || !p || p.blocks.length > 0 || (p.lopDays > 0 && !v.acceptLop) || preview.isFetching || !!doc?.uploading || docMissing;
  return (
    <Modal
      title={
        <>
          <IconTile name="calendarPlus" size={34} />
          <span>Apply time off</span>
        </>
      }
      onClose={onClose}
      wide
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={blocked || submit.isPending} onClick={() => submit.mutate(undefined)}>
            {!submit.isPending && <Icon name="arrowRight" size={16} />}
            {submit.isPending ? 'Sending…' : autoApprove ? 'Book time off' : 'Submit request'}
          </button>
        </>
      }
    >
      <form className="form-grid lp-apply" onSubmit={(e) => e.preventDefault()}>
        <div className="field span-2">
          <label htmlFor="lv-type">Leave type</label>
          <select
            id="lv-type"
            className="input"
            value={v.leaveTypeId}
            onChange={(e) => {
              const id = e.target.value;
              const allows = balances.data?.find((b) => b.leaveTypeId === id)?.allowHalfDay !== false;
              setV((s) => ({ ...s, leaveTypeId: id, halfDay: allows ? s.halfDay : 'NONE' }));
            }}
          >
            {types.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
          {bal && (
            <div className="lp-balhint">
              <Icon name="leaf" size={15} />
              <span>{fmtDays(bal.available)} of {fmtDays(bal.total)} available{bal.meta ? ` · ${bal.meta}` : ''}</span>
            </div>
          )}
        </div>
        <div className="field">
          <label htmlFor="lv-from">From</label>
          <input id="lv-from" type="date" className="input" min={minFromDate} value={v.fromDate} onChange={(e) => setV((s) => ({ ...s, fromDate: e.target.value, toDate: !s.toDate || s.toDate < e.target.value ? e.target.value : s.toDate }))} />
          {backdateLimitDays > 0 && <div className="field-hint">Can be applied at most {backdateLimitDays} day{backdateLimitDays === 1 ? '' : 's'} back</div>}
        </div>
        <div className="field">
          <label htmlFor="lv-to">To</label>
          <input id="lv-to" type="date" className="input" min={v.fromDate && v.fromDate > minFromDate ? v.fromDate : minFromDate} value={v.toDate} onChange={(e) => set('toDate', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="lv-half">Half day</label>
          <select id="lv-half" className="input" value={halfDay} disabled={!single || !halfAllowed} onChange={(e) => set('halfDay', e.target.value)}>
            {HALF_DAY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          {!single && v.fromDate && <div className="field-hint">Half day applies to single-day requests</div>}
        </div>
        <div className="field">
          <label>Notify</label>
          <MultiSelect
            options={people}
            value={notifyIds}
            onChange={(ids) => set('notify', ids.slice(0, 10))}
            locked={approver ? [{ value: approver.id, label: `${approver.name} · Approver` }] : []}
          />
          <div className="field-hint">
            {autoApprove ? 'Your time off is approved automatically; no one is notified unless you add them here.' : approver ? 'Your approver is always notified.' : 'No approver found · ask HR to set your Reporting Manager.'} Add anyone else who should know (up to 10); they only get an FYI.
          </div>
        </div>
        <div className="field span-2">
          <label htmlFor="lv-reason">Reason</label>
          <textarea id="lv-reason" className="input" value={v.reason} maxLength={500} onChange={(e) => set('reason', e.target.value)} />
        </div>
        <div className="field span-2">
          <label>
            Supporting document{' '}
            {p?.documentRequired ? <Tag tone="outline">Required</Tag> : <span className="faint">(optional)</span>}
          </label>
          <FileDrop file={doc?.file ?? null} onFile={pickDoc} accept={LEAVE_ATTACHMENT_ACCEPT} label="Drop a medical certificate or other proof here, or browse · PDF or image, up to 10 MB" />
          {doc?.uploading && <div className="field-hint">Uploading…</div>}
          {doc?.error && <div className="field-error">{doc.error}</div>}
          {docMissing && !doc && <div className="field-error">{bal?.name ?? 'This leave'} for {fmtDays(p!.totalDays)} days needs a supporting document</div>}
          {!doc?.error && <div className="field-hint">Only you, your approver and HR can open it.</div>}
        </div>
      </form>
      {body && (
        <div className="lp-preview">
          {preview.error && !p ? (
            <div className="field-error">{(preview.error as Error).message}</div>
          ) : !p ? (
            <span className="faint">Checking balance and calendar…</span>
          ) : (
            <>
              <div className="row-between">
                <strong>{p.summary}</strong>
                <span className="faint">Balance after: {fmtDays(p.balanceAfter)}</span>
              </div>
              {p.days.some((d) => d.kind !== 'WORKING' || d.isSandwich) && (
                <div className="lp-days">
                  {p.days.map((d) => (
                    <span key={`${d.date}-${d.session}`} className={`lp-day ${d.units > 0 ? 'on' : ''}`} title={d.holidayName ?? d.kind.replace('_', ' ').toLowerCase()}>
                      {d.date.slice(8)}
                      <small>{d.units > 0 ? (d.units === 1 ? (d.isSandwich ? 'sandwich' : 'leave') : '½') : d.kind === 'HOLIDAY' ? 'holiday' : 'off'}</small>
                    </span>
                  ))}
                </div>
              )}
              {p.blocks.map((b) => (
                <div key={b} className="field-error">{b}</div>
              ))}
              {p.warnings.map((w) => (
                <div key={w} className="field-hint">{w}</div>
              ))}
              {p.lopDays > 0 && !p.blocks.length && <Check checked={v.acceptLop} onChange={(x) => set('acceptLop', x)} label={`Accept ${fmtDays(p.lopDays)} day(s) as unpaid leave (LOP)`} />}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

// ── Request detail ───────────────────────────────────────────────────────

function RequestModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: lpKeys.request(id), queryFn: () => lpApi.detail(id) });
  const [rejecting, setRejecting] = useState(false);
  const inv = { invalidate: [LEAVE_ALL, ['approvals']] };
  const withdraw = useAction(() => lpApi.withdraw(id), { success: 'Request withdrawn', ...inv, onSuccess: onClose });
  const cancel = useAction(() => lpApi.cancel(id), { success: (r) => (r.status === 'CANCELLATION_PENDING' ? 'Cancellation sent to your approver' : 'Leave cancelled'), ...inv, onSuccess: onClose });
  const approve = useAction(() => lpApi.approve(id), { success: 'Request approved', ...inv, onSuccess: onClose });
  const decideCancel = useAction((ok: boolean) => lpApi.decideCancellation(id, ok), { success: (_r, ok) => (ok ? 'Cancellation approved' : 'Cancellation declined'), ...inv, onSuccess: onClose });
  const r = q.data;
  return (
    <Modal
      title={r ? `${r.typeName} · ${r.dates}` : 'Time off request'}
      onClose={onClose}
      wide
      actions={
        r && (
          <>
            <button className="btn btn-secondary" onClick={onClose}>Close</button>
            {r.can.withdraw && <button className="btn btn-secondary" disabled={withdraw.isPending} onClick={() => withdraw.mutate(undefined)}>Withdraw</button>}
            {(r.can.cancel || r.can.requestCancel) && <button className="btn btn-danger" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined)}>{r.can.cancel ? 'Cancel leave' : 'Request cancellation'}</button>}
            {r.can.decideCancellation && (
              <>
                <button className="btn btn-secondary" disabled={decideCancel.isPending} onClick={() => decideCancel.mutate(false)}>Keep leave</button>
                {!r.payrollClosed && <button className="btn btn-primary" disabled={decideCancel.isPending} onClick={() => decideCancel.mutate(true)}>Approve cancellation</button>}
              </>
            )}
            {r.can.reject && <button className="btn btn-secondary" onClick={() => setRejecting(true)}>Reject</button>}
            {r.can.approve && <button className="btn btn-primary" disabled={approve.isPending} onClick={() => approve.mutate(undefined)}>Approve</button>}
          </>
        )
      }
    >
      {q.isLoading && <Loading />}
      {q.error && <ErrorBlock error={q.error} />}
      {r && (
        <div className="stack" style={{ gap: 14 }}>
          <div className="lp-kv">
            <span>Employee</span><span>{r.employeeName} · {r.employeeCode}</span>
            <span>Request</span><span>{r.requestNo}</span>
            <span>Status</span><span><Tag tone={LEAVE_STATUS_TONE[r.status]}>{r.statusLabel}</Tag></span>
            <span>Days</span><span>{fmtDays(r.days)}{r.lopDays ? ` (${fmtDays(r.lopDays)} unpaid)` : ''}</span>
            <span>Approver</span><span>{r.approverName ?? '—'}</span>
            <span>Reason</span><span>{r.reason ?? '—'}</span>
            {r.attachment && (<><span>Document</span><span><LeaveDocument row={r} name={r.attachment.name} /></span></>)}
            {r.decisionNote &&(<><span>Comment</span><span>{r.decisionNote}</span></>)}
            {r.balanceAfter !== null && (<><span>Balance after</span><span>{fmtDays(r.balanceAfter)}</span></>)}
            {r.teamOverlap > 0 && (<><span>Team off</span><span>{r.teamOverlap} teammate(s) off on these dates</span></>)}
            {r.notify.length > 0 && (<><span>Notified</span><span>{r.notify.map((n) => n.name).join(', ')}</span></>)}
          </div>
          {r.payrollClosed && <div className="field-hint">{r.payrollClosed} for these dates, so this leave can't be cancelled any more. Ask payroll to correct it in the next run.</div>}
          {r.breakdown.length > 0 && (
            <div className="lp-days">
              {r.breakdown.map((d) => (
                <span key={`${d.date}-${d.session}`} className={`lp-day ${d.units > 0 ? 'on' : ''}`} title={d.holidayName ?? d.kind.toLowerCase()}>
                  {d.date.slice(8)}
                  <small>{d.units > 0 ? (d.units === 1 ? (d.isSandwich ? 'sandwich' : 'leave') : '½') : d.kind === 'HOLIDAY' ? 'holiday' : 'off'}</small>
                </span>
              ))}
            </div>
          )}
          {r.timeline.length > 0 && (
            <div className="lp-timeline">
              {r.timeline.map((t, i) => (
                <div key={i}><span className="faint">{new Date(t.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> {t.text}</div>
              ))}
            </div>
          )}
          {!r.breakdown.length && !r.timeline.length && <Empty>No day breakdown.</Empty>}
        </div>
      )}
      {rejecting && r && <RejectModal row={{ id: r.id, employeeName: r.employeeName, typeName: r.typeName, status: r.status }} onClose={() => { setRejecting(false); onClose(); }} />}
    </Modal>
  );
}
