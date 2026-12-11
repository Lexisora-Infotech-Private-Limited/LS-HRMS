import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { LeaveBalanceView } from '@lexisora/shared';
import { useCan, useIsEmployee } from '@/lib/auth';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { fmtDays, lpApi, lpKeys } from './api';

/**
 * Dashboard widgets owned by Leave (implemented by the Leavepay module).
 *  - LeaveBalanceCard: "Leave balance" card with type rows "left / total" + "Apply time off"
 *  - LeaveHistoryList: "Leave history" list on the dashboard's right column
 */

export function useLeaveBalances() {
  const can = useCan();
  const isEmp = useIsEmployee();
  return useQuery<LeaveBalanceView[]>({ queryKey: lpKeys.balances, queryFn: lpApi.balances, enabled: can('leave.self') && isEmp });
}

export function LeaveBalanceCard() {
  const nav = useNavigate();
  const { data, isLoading, error } = useLeaveBalances();
  return (
    <section className="db-card db-glow">
      <div className="db-h">
        <IconTile name="leaf" size={32} />
        <h3>Leave balance</h3>
      </div>
      {isLoading && <div className="db-muted">Loading…</div>}
      {error && <div className="db-muted">Balances are unavailable right now.</div>}
      {!!data?.length && (
        <div className="db-rings">
          {data.map((b, i) => (
            <div key={b.leaveTypeId} className={`db-ring-tile r${i % 4}`} title={b.meta ?? undefined}>
              <BalanceRing available={b.available} total={b.total} />
              <div className="db-ring-name">{b.name}</div>
            </div>
          ))}
        </div>
      )}
      {data && !data.length && <div className="db-muted">No leave types apply to you yet.</div>}
      <button className="btn btn-soft db-wide" onClick={() => nav('/leave?apply=1')}>
        <Icon name="calendarPlus" size={16} />
        Apply time off
      </button>
    </section>
  );
}

/** Ring of what is left of the year's allowance, with "left / total" in the middle. */
export function BalanceRing({ available, total, className }: { available: number; total: number; className?: string }) {
  const r = 19;
  const c = 2 * Math.PI * r;
  const f = total > 0 ? Math.max(0, Math.min(1, available / total)) : 0;
  const left = fmtDays(available);
  const of = fmtDays(total);
  // "12 / 12" fits on one line inside the ring; "25.5 / 25.5" does not, so stack it.
  const fit = left.length + of.length > 5 ? (left.length > 4 ? ' db-ring-stacked db-ring-tight' : ' db-ring-stacked') : '';
  return (
    <div className={`db-ring${className ? ` ${className}` : ''}`}>
      <svg viewBox="0 0 50 50" aria-hidden="true">
        <circle className="track" cx="25" cy="25" r={r} />
        {f > 0 && <circle className="fill" cx="25" cy="25" r={r} strokeDasharray={`${(c * f).toFixed(1)} ${c.toFixed(1)}`} />}
      </svg>
      <div className={`db-ring-val${fit}`}>
        <span>
          <b>{left}</b>
          <small>/ {of}</small>
        </span>
      </div>
    </div>
  );
}

const HIST_STYLE: Record<string, { cls: string; icon: IconName }> = {
  PENDING: { cls: 'st-pending', icon: 'hourglass' },
  CANCELLATION_PENDING: { cls: 'st-pending', icon: 'hourglass' },
  APPROVED: { cls: 'st-approved', icon: 'checkCircle' },
};

export function LeaveHistoryList({ limit = 4, heading = true }: { limit?: number; heading?: boolean }) {
  const can = useCan();
  const isEmp = useIsEmployee();
  const nav = useNavigate();
  const { data } = useQuery({ queryKey: [...lpKeys.myRequests, 'widget'], queryFn: () => lpApi.myRequests({ pageSize: limit }), enabled: can('leave.self') && isEmp });
  const rows = data?.items ?? [];
  return (
    <section className="db-card">
      {heading && (
        <div className="db-h">
          <IconTile name="history" size={32} />
          <h3>Leave history</h3>
        </div>
      )}
      {!!rows.length && (
        <ul className="db-hist">
          {rows.map((l) => {
            const s = HIST_STYLE[l.status] ?? { cls: 'st-other', icon: 'xCircle' as IconName };
            return (
              <li key={l.id} className={s.cls} onClick={() => nav('/leave')}>
                <span className="db-hist-ic">
                  <Icon name={s.icon} size={17} />
                </span>
                <span className="db-hist-what">
                  {l.typeName} · {fmtDays(l.days)}
                </span>
                <span className="db-hist-st">{l.statusLabel}</span>
              </li>
            );
          })}
        </ul>
      )}
      {data && !rows.length && <div className="db-muted">No time off taken yet.</div>}
    </section>
  );
}
