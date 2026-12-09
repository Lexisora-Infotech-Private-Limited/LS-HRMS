import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  formatHm,
  formatINR,
  type AttendanceToday,
  type ExpenseMineDto,
  type LeaveBalanceView,
  type LeaveRequestRow,
  type Paginated,
  type PayslipRow,
  type RegularizationRow,
} from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { get } from '@/lib/api';
import { Card, PageHeader, Tag } from '@/components/ui';

type Pending = { key: string; what: string; detail: string; link: string };

/**
 * My workspace: one self-service page for everything about me: today's attendance, leave
 * balances, requests still waiting (time off, attendance corrections, expenses), my latest
 * payslip and the actions people look for most. Each card loads on its own, so one slow or
 * unavailable area never blanks the page, and cards for modules the person can't use are hidden.
 */
export default function MyWorkspacePage() {
  const me = useMe();
  const can = useCan();
  const nav = useNavigate();
  const hasEmp = !!me.employeeId;
  const today = useQuery({ queryKey: ['home', 'today'], queryFn: () => get<AttendanceToday>('/attendance/me/today'), enabled: hasEmp && can('attendance.self'), refetchInterval: 120_000 });
  const balances = useQuery({ queryKey: ['home', 'balances'], queryFn: () => get<LeaveBalanceView[]>('/leave/me/balances'), enabled: hasEmp && can('leave.self') });
  const leaves = useQuery({ queryKey: ['home', 'leave-requests'], queryFn: () => get<Paginated<LeaveRequestRow>>('/leave/me/requests', { pageSize: 20, status: 'PENDING' }), enabled: hasEmp && can('leave.self') });
  const regs = useQuery({ queryKey: ['home', 'regs'], queryFn: () => get<RegularizationRow[]>('/regularizations/mine'), enabled: hasEmp && can('attendance.self') });
  const expenses = useQuery({ queryKey: ['home', 'expenses'], queryFn: () => get<ExpenseMineDto>('/expenses/mine'), enabled: hasEmp && can('expenses.self') });
  const payslips = useQuery({ queryKey: ['home', 'payslips'], queryFn: () => get<PayslipRow[]>('/payslips/me'), enabled: hasEmp && can('payslips.self') });

  const pending: Pending[] = [
    ...(leaves.data?.items ?? []).filter((r) => r.status === 'PENDING' || r.status === 'CANCELLATION_PENDING').map((r) => ({ key: `l${r.id}`, what: `${r.typeName} · ${r.dates}`, detail: `${r.statusLabel}${r.approverName ? ` · with ${r.approverName}` : ''}`, link: '/leave' })),
    ...(regs.data ?? []).filter((r) => r.status === 'PENDING').map((r) => ({ key: `r${r.id}`, what: `Attendance correction · ${r.dateLabel}`, detail: `${r.typeLabel}${r.approverName ? ` · with ${r.approverName}` : ''}`, link: '/attendance' })),
    ...(expenses.data?.rows ?? []).filter((r) => r.status === 'SUBMITTED').map((r) => ({ key: `e${r.id}`, what: `Expense · ${r.title}`, detail: `${formatINR(r.amountPaise, { decimals: true })}${r.approverName ? ` · with ${r.approverName}` : ''}`, link: '/expenses' })),
  ];
  const lastSlip = payslips.data?.find((p) => p.status === 'PUBLISHED') ?? null;

  const actions: { label: string; to: string; show: boolean }[] = [
    { label: 'Apply for time off', to: '/leave?apply=1', show: can('leave.self') },
    { label: 'Mark attendance', to: '/attendance', show: can('attendance.self') },
    { label: 'Claim an expense', to: '/expenses', show: can('expenses.self') },
    { label: 'Fill my timesheet', to: '/timesheet', show: can('timesheet.self') },
    { label: 'Download payslip', to: '/payslips', show: can('payslips.self') },
    { label: 'My documents', to: '/vault', show: can('vault.self') },
    { label: 'My profile', to: '/me', show: hasEmp },
    { label: 'Approvals inbox', to: '/inbox', show: can(['leave.approve', 'attendance.regularize.approve', 'timesheet.approve.l1', 'timesheet.approve.l2', 'expenses.approve']) },
  ];

  if (!hasEmp) {
    return (
      <div className="stack" style={{ gap: 18 }}>
        <PageHeader title="My workspace" sub="Your account isn't linked to an employee record, so there is nothing personal to show here." />
      </div>
    );
  }

  return (
    <div data-screen-label="My workspace" className="stack" style={{ gap: 18 }}>
      <PageHeader title={`Hello, ${me.firstName}`} sub="Everything about you in one place: attendance, time off, requests, pay and documents." />

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {actions
          .filter((a) => a.show)
          .map((a) => (
            <button key={a.to} className="btn btn-secondary btn-sm" onClick={() => nav(a.to)}>
              {a.label}
            </button>
          ))}
      </div>

      <div className="grid-2-1" style={{ gap: 16, alignItems: 'start' }}>
        <div className="stack" style={{ gap: 16 }}>
          {can('attendance.self') && (
            <Card kicker="Today" title={today.data?.title ?? 'Attendance'} actions={<button className="btn btn-ghost btn-sm" onClick={() => nav('/attendance')}>Open</button>}>
              {today.isLoading ? (
                <span className="faint">Loading…</span>
              ) : today.data ? (
                <div className="faint" style={{ fontSize: 13 }}>
                  {today.data.shift.name} · {today.data.shift.start}–{today.data.shift.end} · {today.data.effectiveMode === 'REMOTE' ? 'Remote' : today.data.location.name}
                  {today.data.workedSecondsClosed > 0 && ` · worked ${formatHm(today.data.workedSecondsClosed)} so far`}
                </div>
              ) : (
                <span className="faint">Attendance isn't available right now.</span>
              )}
            </Card>
          )}

          <Card kicker="Waiting" title={pending.length ? `${pending.length} request${pending.length === 1 ? '' : 's'} waiting for a decision` : 'Nothing waiting'}>
            {pending.length === 0 ? (
              <div className="faint" style={{ fontSize: 13 }}>Your time-off requests, attendance corrections and expense claims show here until they are decided.</div>
            ) : (
              <div className="stack" style={{ gap: 6 }}>
                {pending.map((p) => (
                  <button key={p.key} className="list-row" style={{ textAlign: 'left', background: 'none', border: 0, padding: '6px 0', cursor: 'pointer' }} onClick={() => nav(p.link)}>
                    <div style={{ fontSize: 14 }}>{p.what}</div>
                    <div className="faint" style={{ fontSize: 12.5 }}>{p.detail}</div>
                  </button>
                ))}
              </div>
            )}
          </Card>

          {can('expenses.self') && expenses.data && (expenses.data.totals.approvedPaise > 0 || expenses.data.totals.pendingPaise > 0) && (
            <Card kicker="Expenses" title="Money coming back to you" actions={<button className="btn btn-ghost btn-sm" onClick={() => nav('/expenses')}>Open</button>}>
              <div className="row" style={{ gap: 18, flexWrap: 'wrap', fontSize: 13 }}>
                <span>Waiting for approval <b>{formatINR(expenses.data.totals.pendingPaise, { decimals: true })}</b></span>
                <span>With your next salary <b>{formatINR(expenses.data.totals.approvedPaise, { decimals: true })}</b></span>
              </div>
            </Card>
          )}
        </div>

        <div className="stack" style={{ gap: 16 }}>
          {can('leave.self') && (
            <Card kicker="Time off" title="Balances" actions={<button className="btn btn-ghost btn-sm" onClick={() => nav('/leave?apply=1')}>Apply</button>}>
              {balances.isLoading ? (
                <span className="faint">Loading…</span>
              ) : (balances.data ?? []).length === 0 ? (
                <span className="faint" style={{ fontSize: 13 }}>No leave types assigned yet.</span>
              ) : (
                <div className="stack" style={{ gap: 4 }}>
                  {(balances.data ?? []).slice(0, 6).map((b) => (
                    <div key={b.leaveTypeId} className="kv-row">
                      <span>{b.name}</span>
                      <span>
                        <b>{b.available}</b>
                        <span className="faint"> / {b.total}</span>
                        {b.pending > 0 && <Tag tone="accent">{b.pending} pending</Tag>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}

          {can('payslips.self') && (
            <Card kicker="Pay" title={lastSlip ? `Payslip · ${lastSlip.month}` : 'Payslips'} actions={<button className="btn btn-ghost btn-sm" onClick={() => nav('/payslips')}>All payslips</button>}>
              {lastSlip ? (
                <div className="stack" style={{ gap: 4 }}>
                  <div className="kv-row"><span className="faint">Net pay</span><b>{formatINR(lastSlip.netPaise, { decimals: true })}</b></div>
                  <div className="kv-row"><span className="faint">Gross</span><span>{formatINR(lastSlip.grossPaise, { decimals: true })}</span></div>
                  <div className="kv-row"><span className="faint">Paid days</span><span>{lastSlip.paidDays} / {lastSlip.workingDays}</span></div>
                </div>
              ) : (
                <span className="faint" style={{ fontSize: 13 }}>{payslips.isLoading ? 'Loading…' : 'No payslip published yet.'}</span>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
