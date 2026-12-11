import { useState } from 'react';
import type { PeriodLockReadiness, PeriodLockRow } from '@lexisora/shared';
import { DataTable } from '@/components/table';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { post } from '@/lib/api';
import { useAction } from '@/lib/query';
import { dayKeyLabel, istToday, monthLabel, shiftMonth, stamp, tk, useLockReadiness, useLocks } from '../api';
import '../time.css';

/**
 * Attendance period locks (HR). A locked range rejects punches, corrections, day overrides and
 * timesheet edits with PERIOD_LOCKED. Payroll locks the month automatically when it runs.
 */
export function PeriodLocksPanel() {
  const today = istToday();
  const current = today.slice(0, 7);
  const [month, setMonth] = useState(shiftMonth(current, -1));
  const locks = useLocks();
  const ready = useLockReadiness(month);
  const [locking, setLocking] = useState(false);
  const [unlocking, setUnlocking] = useState<PeriodLockRow | null>(null);
  const months = [0, 1, 2, 3, 4, 5].map((i) => shiftMonth(current, -i));

  const lock = ready.data?.lock;
  return (
    <div className="time-panel">
      <section className="pcard pl-card">
        <div className="pcard-h att-days-h">
          <IconTile name="lock" size={32} />
          <h3>Before you lock</h3>
          {ready.data &&
            (lock?.active ? (
              <span className="att-chip accent"><Icon name="lock" size={12} />Locked up to {dayKeyLabel(lock.lockedUpTo)}</span>
            ) : (
              <span className="att-chip"><Icon name="calendar" size={12} />Open</span>
            ))}
          <div className="att-pager">
            <label className="att-date-pick">
              <Icon name="calendar" size={13} />
              <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>
                {months.map((m) => <option key={m} value={m}>{monthLabel(m)}{m === current ? ' (running)' : ''}</option>)}
              </select>
            </label>
            <button className="att-pg accent" onClick={() => setLocking(true)}>
              <Icon name="lock" size={13} />
              Lock {monthLabel(month).split(' ')[0]}
            </button>
          </div>
        </div>
        {ready.isLoading && <Loading />}
        {ready.isError && <ErrorBlock error={ready.error} retry={() => void ready.refetch()} />}
        {ready.data && <Readiness r={ready.data} />}
      </section>

      <section className="pcard pl-card">
        <div className="pcard-h">
          <IconTile name="history" size={32} />
          <h3>Lock history</h3>
          {!!locks.data?.length && <span className="att-chip">{locks.data.length} {locks.data.length === 1 ? 'month' : 'months'}</span>}
        </div>
        {locks.isError ? (
          <ErrorBlock error={locks.error} />
        ) : (
          <div className="ptable">
            <DataTable
              loading={locks.isLoading}
              rows={locks.data}
              rowKey={(r) => r.month}
              empty="No periods locked yet. Payroll locks a month automatically when it runs."
              columns={[
                { key: 'm', header: 'Month', render: (r) => <b>{monthLabel(r.month)}</b> },
                { key: 'u', header: 'Locked up to', render: (r) => dayKeyLabel(r.lockedUpTo) },
                { key: 'b', header: 'Locked by', render: (r) => r.lockedBy ?? <span className="att-src">System</span> },
                { key: 'a', header: 'Locked at', render: (r) => stamp(r.lockedAt) },
                {
                  key: 's',
                  header: 'Status',
                  render: (r) =>
                    r.active ? (
                      <span className="att-chip accent"><Icon name="lock" size={12} />Locked</span>
                    ) : (
                      <span className="att-chip" title={r.unlockReason ?? undefined}><Icon name="refresh" size={12} />Unlocked {stamp(r.unlockedAt)}</span>
                    ),
                },
                {
                  key: 'x',
                  header: '',
                  render: (r) =>
                    r.active ? (
                      <button className="btn btn-ghost btn-sm" onClick={() => setUnlocking(r)}>Unlock</button>
                    ) : (
                      <span className="time-row-note">{r.unlockReason}</span>
                    ),
                },
              ]}
            />
          </div>
        )}
      </section>
      {locking && <LockDialog month={month} readiness={ready.data} onClose={() => setLocking(false)} />}
      {unlocking && <UnlockDialog row={unlocking} onClose={() => setUnlocking(null)} />}
    </div>
  );
}

function Readiness({ r }: { r: PeriodLockReadiness }) {
  const items: { n: number; label: string; warn: boolean; icon: IconName }[] = [
    { n: r.pendingCorrections, label: 'Correction requests pending', warn: r.pendingCorrections > 0, icon: 'pen' },
    { n: r.missedPunchDays, label: 'Days with a missed punch', warn: r.missedPunchDays > 0, icon: 'alert' },
    { n: r.openSessions, label: 'Sessions still open', warn: r.openSessions > 0, icon: 'clock' },
    { n: r.timesheetsPending, label: 'Timesheets not yet approved', warn: r.timesheetsPending > 0, icon: 'hourglass' },
    { n: r.timesheetsApproved, label: 'Timesheets approved', warn: false, icon: 'checkCircle' },
  ];
  const open = items.filter((i) => i.warn).length;
  return (
    <>
      <div className="pl-checks">
        {items.map((i) => (
          <div key={i.label} className={`pl-check${i.warn ? ' warn' : ' ok'}`}>
            <span className="pl-check-ic" aria-hidden="true"><Icon name={i.warn ? i.icon : 'check'} size={15} /></span>
            <b className="tnum">{i.n}</b>
            <span>{i.label}</span>
          </div>
        ))}
      </div>
      <div className={`pl-note${open ? ' warn' : ''}`}>
        <Icon name={open ? 'alert' : 'checkCircle'} size={15} />
        <span>
          {open ? 'Items above stay frozen once the month is locked. Clear them first or unlock later with a reason.' : 'Nothing outstanding. Locking freezes punches, corrections and timesheet edits for these days.'}
          {' '}{r.attendanceDays} attendance day records in {monthLabel(r.month)}.
        </span>
      </div>
    </>
  );
}

function LockDialog({ month, readiness, onClose }: { month: string; readiness?: PeriodLockReadiness; onClose: () => void }) {
  const today = istToday();
  const [y, m] = month.split('-').map(Number) as [number, number];
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  // The running month locks up to yesterday at most (today's sessions still need to punch out).
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const maxUpTo = monthEnd < today ? monthEnd : yesterday;
  const [upTo, setUpTo] = useState(maxUpTo < `${month}-01` ? '' : maxUpTo);
  const act = useAction(() => post<PeriodLockRow>('/period-locks', { month, upTo }), {
    success: (r) => `${monthLabel(r.month)} locked up to ${dayKeyLabel(r.lockedUpTo)}`,
    invalidate: [tk.all],
    onSuccess: onClose,
  });
  const pending = (readiness?.pendingCorrections ?? 0) + (readiness?.timesheetsPending ?? 0);
  return (
    <Modal
      title={`Lock attendance · ${monthLabel(month)}`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!upTo || act.isPending} onClick={() => act.mutate(undefined)}>Lock period</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="lock-upto">Lock attendance up to</label>
          <input id="lock-upto" className="input" type="date" value={upTo} min={`${month}-01`} max={maxUpTo} onChange={(e) => setUpTo(e.target.value)} />
          <div className="field-hint">Days from the 1st up to this date reject punches, corrections and timesheet edits (PERIOD_LOCKED).</div>
        </div>
        {pending > 0 && <div className="note">{pending} open item{pending === 1 ? '' : 's'} (corrections or timesheets) will be frozen as they are.</div>}
      </div>
    </Modal>
  );
}

function UnlockDialog({ row, onClose }: { row: PeriodLockRow; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const act = useAction(() => post(`/period-locks/${row.month}/unlock`, { reason: reason.trim() }), {
    success: `${monthLabel(row.month)} unlocked`,
    invalidate: [tk.all],
    onSuccess: onClose,
  });
  return (
    <Modal
      title={`Unlock ${monthLabel(row.month)}?`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-danger" disabled={reason.trim().length < 5 || act.isPending} onClick={() => act.mutate(undefined)}>Unlock</button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="unlock-reason">Reason (kept in the audit log)</label>
        <textarea id="unlock-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Late biometric sync from the Pune device" />
      </div>
    </Modal>
  );
}
