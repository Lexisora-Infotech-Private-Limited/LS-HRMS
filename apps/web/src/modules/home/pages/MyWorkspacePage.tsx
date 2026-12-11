import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ageLabel,
  formatHm,
  formatINR,
  type ApprovalInboxDto,
  type AttendanceToday,
  type ExpenseMineDto,
  type HolidayGroup,
  type LeaveBalanceView,
  type LeaveRequestRow,
  type Paginated,
  type PayslipRow,
  type PermissionKey,
  type RegularizationRow,
  type UpcomingItem,
} from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { get } from '@/lib/api';
import { onRealtime } from '@/lib/socket';
import { Icon, type IconName } from '@/components/icons';
import { HealthPill, SectionHead, WorkHero } from '@/components/premium';
import { PunchCard } from '@/modules/time/punch';
import { TodoCard } from '@/modules/workplace/components/TodoCard';
import { wpApi, wpKeys } from '@/modules/workplace/api';
import { homeApi, homeKeys } from '../home-api';
import { queueLook, type QueueTone as Tone } from '../queues';
import '../home.css';
type Pending = { key: string; what: string; detail: string; link: string; icon: IconName; tone: Tone };

const APPROVER_PERMS: PermissionKey[] = ['leave.approve', 'leave.manage', 'attendance.regularize.approve', 'attendance.manage', 'timesheet.approve.l1', 'timesheet.approve.l2', 'expenses.approve', 'expenses.manage'];

function greeting(d: Date): string {
  const h = d.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/**
 * My workspace: the person's own desk. "What do I need to do?" Their to-dos, decisions waiting on
 * them, their own requests, today's punch, leave balances, what's coming up for them and their pay.
 * Company-wide numbers live on the Dashboard. Each card loads on its own, so one slow or unavailable
 * area never blanks the page, and cards for modules the person can't use are hidden.
 * Everyone punches (managers, HR, CEO too); only people HR marked "Punch-in not required" get no
 * punch card or attendance status.
 */
export default function MyWorkspacePage() {
  const me = useMe();
  const can = useCan();
  const nav = useNavigate();
  const qc = useQueryClient();
  const hasEmp = !!me.employeeId;
  const punches = hasEmp && can('attendance.self') && !me.punchExempt;
  const approver = can(APPROVER_PERMS);
  const leaveSelf = hasEmp && can('leave.self');
  const todos = useQuery({ queryKey: [...wpKeys.dashboard, 'todos'], queryFn: () => wpApi.dashboard(['todos']), refetchInterval: 60_000 });
  const today = useQuery({ queryKey: ['home', 'today'], queryFn: () => get<AttendanceToday>('/attendance/me/today'), enabled: punches, refetchInterval: 120_000 });
  const balances = useQuery({ queryKey: ['home', 'balances'], queryFn: () => get<LeaveBalanceView[]>('/leave/me/balances'), enabled: leaveSelf });
  const leaves = useQuery({ queryKey: ['home', 'leave-requests'], queryFn: () => get<Paginated<LeaveRequestRow>>('/leave/me/requests', { pageSize: 20, status: 'PENDING' }), enabled: leaveSelf });
  const upcoming = useQuery({ queryKey: ['home', 'upcoming'], queryFn: () => get<UpcomingItem[]>('/leave/me/upcoming'), enabled: leaveSelf });
  const regs = useQuery({ queryKey: ['home', 'regs'], queryFn: () => get<RegularizationRow[]>('/regularizations/mine'), enabled: hasEmp && can('attendance.self') });
  const expenses = useQuery({ queryKey: ['home', 'expenses'], queryFn: () => get<ExpenseMineDto>('/expenses/mine'), enabled: hasEmp && can('expenses.self') });
  const payslips = useQuery({ queryKey: ['home', 'payslips'], queryFn: () => get<PayslipRow[]>('/payslips/me'), enabled: hasEmp && can('payslips.self') });
  const inbox = useQuery<ApprovalInboxDto>({ queryKey: homeKeys.inbox, queryFn: homeApi.inbox, enabled: approver, refetchInterval: 2 * 60_000 });
  const holidays = useQuery({ queryKey: ['time', 'holidays-upcoming'], queryFn: () => get<HolidayGroup[]>('/holidays/upcoming'), enabled: !leaveSelf });

  // To-dos refresh live, as on the old dashboard card.
  useEffect(() => onRealtime('dashboard:invalidate', () => void qc.invalidateQueries({ queryKey: wpKeys.dashboard })), [qc]);

  const now = new Date();
  const pending: Pending[] = [
    ...(leaves.data?.items ?? []).filter((r) => r.status === 'PENDING' || r.status === 'CANCELLATION_PENDING').map((r) => ({ key: `l${r.id}`, what: `${r.typeName} · ${r.dates}`, detail: `${r.statusLabel}${r.approverName ? ` · with ${r.approverName}` : ''}`, link: '/leave', icon: 'calendarPlus' as IconName, tone: 'blue' as Tone })),
    ...(regs.data ?? []).filter((r) => r.status === 'PENDING').map((r) => ({ key: `r${r.id}`, what: `Attendance correction · ${r.dateLabel}`, detail: `${r.typeLabel}${r.approverName ? ` · with ${r.approverName}` : ''}`, link: '/attendance', icon: 'calendarCheck' as IconName, tone: 'teal' as Tone })),
    ...(expenses.data?.rows ?? []).filter((r) => r.status === 'SUBMITTED').map((r) => ({ key: `e${r.id}`, what: `Expense · ${r.title}`, detail: `${formatINR(r.amountPaise, { decimals: true })}${r.approverName ? ` · with ${r.approverName}` : ''}`, link: '/expenses', icon: 'receipt' as IconName, tone: 'amber' as Tone })),
  ];
  const lastSlip = payslips.data?.find((p) => p.status === 'PUBLISHED') ?? null;
  const bal = (balances.data ?? []).filter((b) => b.total > 0 || b.available > 0);
  const queues = (inbox.data?.rows ?? []).filter((r) => r.count > 0);
  const todoList = todos.data?.todos ?? [];
  const overdue = todoList.filter((t) => t.overdue).length;
  const nextLeave = upcoming.data?.find((u) => u.kind === 'LEAVE');
  const coming: { key: string; date: string; title: string; sub: string; kind: 'HOLIDAY' | 'LEAVE'; status?: string }[] = leaveSelf
    ? (upcoming.data ?? []).map((u) => ({ key: `${u.kind}${u.date}${u.label}`, date: u.date, title: u.label, sub: u.dates, kind: u.kind, status: u.status }))
    : (holidays.data ?? []).map((h) => ({ key: `${h.from}${h.name}`, date: h.from, title: h.name, sub: h.label, kind: 'HOLIDAY' as const }));

  const actions: { label: string; to: string; icon: IconName; tone: Tone; show: boolean }[] = [
    { label: 'Apply time off', to: '/leave?apply=1', icon: 'calendarPlus', tone: 'blue', show: can('leave.self') },
    { label: 'Attendance', to: '/attendance', icon: 'clock', tone: 'teal', show: punches },
    { label: 'Claim expense', to: '/expenses', icon: 'receipt', tone: 'amber', show: can('expenses.self') },
    { label: 'Timesheet', to: '/timesheet', icon: 'listChecks', tone: 'violet', show: can('timesheet.self') },
    { label: 'Payslips', to: '/payslips', icon: 'wallet', tone: 'green', show: can('payslips.self') },
    { label: 'Documents', to: '/vault', icon: 'archive', tone: 'slate', show: can('vault.self') },
    { label: 'HR assistant', to: '/assistant', icon: 'sparkle', tone: 'violet', show: can('assistant.use') },
    { label: 'My profile', to: '/me', icon: 'user', tone: 'blue', show: hasEmp },
  ];

  if (!hasEmp) {
    return (
      <div data-screen-label="My workspace" className="stack hm-page" style={{ gap: 18 }}>
        <WorkHero icon="grid" kicker={`${greeting(now)}, ${me.firstName}`} title="My workspace" sub="Your account isn't linked to an employee record, so there is nothing personal to show here." />
      </div>
    );
  }

  // Today's status for the hero: punch state for people who punch, otherwise their next leave.
  const t = today.data;
  const statusChip = punches && t
    ? t.state === 'IN'
      ? { tone: 'is-on', text: `Punched in · ${formatHm(t.workedSecondsClosed)} worked` }
      : t.workedSecondsClosed > 0
        ? { tone: '', text: `${formatHm(t.workedSecondsClosed)} worked today` }
        : { tone: 'is-off', text: `Not punched in · shift ${t.shift.start}` }
    : null;

  const comingCard = (
    <section className="pcard">
      <SectionHead icon="calendar" title="Coming up for you" />
      {(leaveSelf ? upcoming.isLoading : holidays.isLoading) ? (
        <span className="hm-muted">Loading…</span>
      ) : !coming.length ? (
        <span className="hm-muted">Nothing on your calendar yet.</span>
      ) : (
        <div className="hm-hol">
          {coming.slice(0, 5).map((c) => {
            const d = new Date(`${c.date}T00:00:00`);
            return (
              <div key={c.key} className={`hm-hol-row k-${c.kind.toLowerCase()}`}>
                <span className="hm-hol-date" aria-hidden="true">
                  <span className="hm-hol-mon">{d.toLocaleDateString(undefined, { month: 'short' })}</span>
                  <span className="hm-hol-day">{d.getDate()}</span>
                </span>
                <span className="hm-hol-text">
                  <span className="hm-hol-name">{c.title}</span>
                  <span className="hm-hol-sub">{c.kind === 'LEAVE' ? 'Your leave' : 'Holiday'} · {c.sub}</span>
                </span>
                {c.status && <HealthPill kind={c.status === 'Approved' ? 'good' : 'warn'}>{c.status}</HealthPill>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <div data-screen-label="My workspace" className="stack hm-page hm-desk" style={{ gap: 18 }}>
      <section className="hm-desk-hero">
        <DeskArt />
        <div className="hm-desk-main">
          <span className="hm-desk-ava" aria-hidden="true">{me.initials}</span>
          <div className="hm-desk-text">
            <span className="hm-desk-kicker">
              <Icon name="calendar" size={13} />
              {now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
            </span>
            <h2>{greeting(now)}, {me.firstName}</h2>
            <p>Your personal desk: your to-dos, requests, time off and pay.</p>
            <div className="hm-desk-chips">
              {statusChip && (
                <span className={`hm-desk-chip ${statusChip.tone}`}>
                  <span className="hm-live" />
                  {statusChip.text}
                </span>
              )}
              {todos.data && (
                <span className={`hm-desk-chip${overdue ? ' is-off' : ''}`}>
                  <Icon name="listChecks" size={13} />
                  {todoList.length ? `${todoList.length} to-do${todoList.length === 1 ? '' : 's'}${overdue ? ` · ${overdue} overdue` : ''}` : 'No to-dos'}
                </span>
              )}
              {approver && inbox.data && (
                <span className={`hm-desk-chip${inbox.data.late ? ' is-off' : ''}`}>
                  <Icon name="checkCircle" size={13} />
                  {inbox.data.total ? `${inbox.data.total} waiting on you` : 'Inbox zero'}
                </span>
              )}
              {nextLeave && (
                <span className="hm-desk-chip">
                  <Icon name="sun" size={13} />
                  {nextLeave.label} · {nextLeave.dates}
                </span>
              )}
            </div>
          </div>
          <div className="hm-desk-actions">
            {can('leave.self') && (
              <button className="btn btn-primary" onClick={() => nav('/leave?apply=1')}>
                <Icon name="calendarPlus" size={16} />
                Apply for time off
              </button>
            )}
            {approver && (
              <button className="btn btn-secondary" onClick={() => nav('/inbox')}>
                Approvals inbox{inbox.data?.total ? <span className="hm-hero-count">{inbox.data.total}</span> : null}
              </button>
            )}
          </div>
        </div>
        <nav className="hm-dock" aria-label="Shortcuts">
          {actions
            .filter((a) => a.show)
            .map((a) => (
              <button key={a.to} type="button" className={`hm-dock-btn t-${a.tone}`} onClick={() => nav(a.to)}>
                <span className="hm-dock-ic" aria-hidden="true"><Icon name={a.icon} size={16} /></span>
                {a.label}
              </button>
            ))}
        </nav>
      </section>

      <div className="hm-grid">
        <div className="hm-col">
          <TodoCard todos={todoList} more={todos.data?.todosMore ?? 0} failed={!!todos.data?.failed?.includes('todos') || todos.isError} onRetry={() => void todos.refetch()} />

          {approver && (
            <section className="pcard">
              <SectionHead icon="checkCircle" title="Needs your decision" count={inbox.data?.total} end={<button className="hm-link" onClick={() => nav('/inbox')}>Open inbox <Icon name="arrowRight" size={14} /></button>} />
              {inbox.isLoading ? (
                <span className="hm-muted">Loading…</span>
              ) : queues.length === 0 ? (
                <div className="hm-empty is-good">
                  <span className="hm-empty-ic"><Icon name="check" size={24} /></span>
                  <div className="hm-empty-title">You're all caught up</div>
                  <div className="hm-empty-sub">Nothing from your team is waiting for your decision.</div>
                </div>
              ) : (
                <div className="hm-list">
                  {queues.slice(0, 5).map((r) => {
                    const look = queueLook(r.key);
                    return (
                      <button key={r.key} type="button" className={`hm-row t-${look.tone}`} onClick={() => nav(r.link)}>
                        <span className="hm-row-ic"><Icon name={look.icon} size={17} /></span>
                        <span className="hm-row-text">
                          <span className="hm-row-title">{r.label}</span>
                          <span className="hm-row-sub">{r.oldestAt ? `Oldest waiting ${ageLabel(r.oldestAt, now)}` : 'Waiting for your decision'}</span>
                        </span>
                        <span className="hm-row-end">
                          {r.sla === 'late' && <HealthPill kind="bad">Past deadline</HealthPill>}
                          {r.sla === 'due' && <HealthPill kind="warn">Nearly due</HealthPill>}
                          <span className="hm-row-count">{r.count}</span>
                          <span className="hm-row-go"><Icon name="chevronRight" size={16} /></span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          <section className="pcard">
            <SectionHead icon="hourglass" title="My requests" count={pending.length} />
            {pending.length === 0 ? (
              <div className="hm-empty">
                <span className="hm-empty-ic"><Icon name="listChecks" size={24} /></span>
                <div className="hm-empty-title">Nothing waiting</div>
                <div className="hm-empty-sub">Your time-off requests, attendance corrections and expense claims show here until they are decided.</div>
              </div>
            ) : (
              <div className="hm-list">
                {pending.map((p) => (
                  <button key={p.key} type="button" className={`hm-row t-${p.tone}`} onClick={() => nav(p.link)}>
                    <span className="hm-row-ic"><Icon name={p.icon} size={17} /></span>
                    <span className="hm-row-text">
                      <span className="hm-row-title">{p.what}</span>
                      <span className="hm-row-sub">{p.detail}</span>
                    </span>
                    <span className="hm-row-end">
                      <HealthPill kind="warn">Pending</HealthPill>
                      <span className="hm-row-go"><Icon name="chevronRight" size={16} /></span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {punches && comingCard}

          {can('expenses.self') && expenses.data && (expenses.data.totals.approvedPaise > 0 || expenses.data.totals.pendingPaise > 0) && (
            <section className="pcard">
              <SectionHead icon="receipt" title="Money coming back to you" end={<button className="hm-link" onClick={() => nav('/expenses')}>Expenses <Icon name="arrowRight" size={14} /></button>} />
              <div className="hm-split">
                <div><span>Waiting for approval</span><b>{formatINR(expenses.data.totals.pendingPaise, { decimals: true })}</b></div>
                <div><span>With your next salary</span><b>{formatINR(expenses.data.totals.approvedPaise, { decimals: true })}</b></div>
              </div>
            </section>
          )}
        </div>

        <div className="hm-col">
          {punches && <PunchCard />}

          {can('leave.self') && (
            <section className="pcard">
              <SectionHead icon="calendarPlus" title="Time off" end={<button className="hm-link" onClick={() => nav('/leave?apply=1')}>Apply <Icon name="arrowRight" size={14} /></button>} />
              {balances.isLoading ? (
                <span className="hm-muted">Loading…</span>
              ) : bal.length === 0 ? (
                <span className="hm-muted">No leave types assigned yet.</span>
              ) : (
                <div className="hm-bal">
                  {bal.slice(0, 6).map((b) => (
                    <div key={b.leaveTypeId} className="hm-bal-row">
                      <div className="hm-bal-top">
                        <span className="hm-bal-name">{b.name}</span>
                        <span className="hm-bal-val"><b>{b.available}</b> / {b.total}</span>
                      </div>
                      <div className="hm-bar" role="progressbar" aria-label={`${b.name} available`} aria-valuenow={b.available} aria-valuemin={0} aria-valuemax={b.total}>
                        <span style={{ width: `${b.total > 0 ? Math.min(100, (b.available / b.total) * 100) : 0}%` }} />
                      </div>
                      {(b.pending > 0 || b.meta) && <div className="hm-bal-meta">{[b.pending > 0 && !b.meta?.includes('pending') ? `${b.pending} pending approval` : null, b.meta].filter(Boolean).join(' · ')}</div>}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {!punches && comingCard}

          {can('payslips.self') && (
            <section className="pcard">
              <SectionHead icon="wallet" title="Pay" end={<button className="hm-link" onClick={() => nav('/payslips')}>All payslips <Icon name="arrowRight" size={14} /></button>} />
              {lastSlip ? (
                <div className="hm-pay">
                  <span className="hm-pay-label">Net pay · {lastSlip.month}</span>
                  <span className="hm-pay-value">{formatINR(lastSlip.netPaise, { decimals: true })}</span>
                  <span className="hm-pay-sub">Gross {formatINR(lastSlip.grossPaise, { decimals: true })} · {lastSlip.paidDays} of {lastSlip.workingDays} days paid</span>
                </div>
              ) : (
                <span className="hm-muted">{payslips.isLoading ? 'Loading…' : 'No payslip published yet.'}</span>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** Soft desk illustration in the hero's corner: a calendar card and a check, in the accent tint. */
function DeskArt() {
  return (
    <svg className="hm-desk-art" viewBox="0 0 260 200" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.4">
        <circle cx="190" cy="70" r="58" />
        <circle cx="190" cy="70" r="92" strokeDasharray="3 7" />
        <rect x="150" y="40" width="74" height="64" rx="12" />
        <path d="M150 60h74M168 32v16M206 32v16" />
        <path d="M172 82l10 10 20-20" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}
