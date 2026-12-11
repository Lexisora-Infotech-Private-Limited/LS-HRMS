import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DELEGATION_STATUS_LABELS, ageLabel, formatDate, zonedDateKey, type ApprovalInboxRow, type DelegationDto, type SlaState } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { FormModal } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { ConfirmDialog, ErrorBlock, Loading } from '@/components/ui';
import { Icon } from '@/components/icons';
import { HealthPill, Person, SectionHead, StatTiles, WorkHero, type Health } from '@/components/premium';
import { homeApi, homeKeys } from '../home-api';
import { queueLook } from '../queues';
import '../home.css';

const SLA_PILL: Record<SlaState, { kind: Health; label: string }> = {
  late: { kind: 'bad', label: 'Past deadline' },
  due: { kind: 'warn', label: 'Nearly due' },
  ok: { kind: 'good', label: 'On time' },
};

/**
 * Approvals inbox: every queue waiting on me in one place (time off, attendance corrections,
 * timesheets, expenses, resignations, documents…), oldest first with how long it has waited and how
 * much of the decision deadline is used, plus out-of-office delegation so nothing stalls while an
 * approver is away, and the company's reminder / escalation rules.
 */
export default function InboxPage() {
  const nav = useNavigate();
  const can = useCan();
  const qc = useQueryClient();
  const [delegate, setDelegate] = useState(false);
  const [sla, setSla] = useState(false);
  const [revoking, setRevoking] = useState<DelegationDto | null>(null);
  const q = useQuery({ queryKey: homeKeys.inbox, queryFn: homeApi.inbox, refetchInterval: 2 * 60_000 });
  useEffect(() => onRealtime('approvals.counts', () => void qc.invalidateQueries({ queryKey: homeKeys.inbox })), [qc]);
  const revoke = useAction((id: string) => homeApi.revoke(id), { success: 'Delegation cancelled · pending requests went back', invalidate: [homeKeys.inbox, homeKeys.delegations], onSuccess: () => setRevoking(null) });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const now = new Date();
  const rows = d.rows.filter((r) => r.count > 0);
  const oldest = rows.map((r) => r.oldestAt).filter((x): x is string => !!x).sort()[0] ?? null;
  const dueSoon = rows.filter((r) => r.sla === 'due').reduce((a, r) => a + r.count, 0);
  const active = d.delegations.filter((x) => x.status === 'ACTIVE').length;

  return (
    <div data-screen-label="Approvals inbox" className="stack hm-page" style={{ gap: 18 }}>
      <WorkHero
        icon="checkCircle"
        kicker={<>Decide within {d.sla.slaHours} hours</>}
        title="Approvals inbox"
        sub={
          <>
            Everything waiting for your decision, oldest first.
            <div className="hm-hero-chips">
              <span className={`hm-hero-chip ${d.late ? 'is-off' : 'is-on'}`}>
                <span className="hm-live" />
                {d.total === 0 ? 'Inbox zero' : d.late ? `${d.late} past the deadline` : 'Everything within the deadline'}
              </span>
              {active > 0 && (
                <span className="hm-hero-chip">
                  <Icon name="users" size={13} />
                  {active} delegation{active === 1 ? '' : 's'} active
                </span>
              )}
            </div>
          </>
        }
        actions={
          <>
            {d.canManageDelegations && <button className="btn btn-secondary" onClick={() => setSla(true)}>Reminder settings</button>}
            <button className="btn btn-primary" onClick={() => setDelegate(true)}>I'm away · delegate</button>
          </>
        }
      />

      <StatTiles
        items={[
          { label: 'Waiting on you', icon: 'hourglass', tone: 'blue', value: d.total, sub: rows.length ? `in ${rows.length} queue${rows.length === 1 ? '' : 's'}` : 'all clear' },
          { label: 'Past deadline', icon: 'alert', tone: d.late ? 'amber' : 'green', value: d.late, sub: `older than ${d.sla.slaHours} h` },
          { label: 'Nearly due', icon: 'clock', tone: 'violet', value: dueSoon, sub: 'in the last quarter of the deadline' },
          { label: 'Oldest request', icon: 'history', tone: 'slate', value: oldest ? ageLabel(oldest, now) : '—', sub: oldest ? `since ${formatDate(oldest)}` : 'nothing waiting' },
        ]}
      />

      <section className="pcard">
        <SectionHead icon="layers" title="Queues" count={rows.length} />
        {rows.length === 0 ? (
          <div className="hm-empty is-good">
            <span className="hm-empty-ic"><Icon name="check" size={24} /></span>
            <div className="hm-empty-title">Inbox zero</div>
            <div className="hm-empty-sub">Nothing is waiting for your decision. New requests from your team show up here as soon as they are submitted.</div>
          </div>
        ) : (
          <div className="hm-queues">
            {rows.map((r) => (
              <QueueCard key={r.key} r={r} now={now} slaHours={d.sla.slaHours} onOpen={() => nav(r.link)} />
            ))}
          </div>
        )}
      </section>

      <div className="hm-grid">
        <section className="pcard">
          <SectionHead icon="users" title="Out of office" count={d.delegations.length || undefined} end={<button className="hm-link" onClick={() => setDelegate(true)}>New delegation <Icon name="plus" size={14} /></button>} />
          {d.delegations.length === 0 ? (
            <div className="hm-empty">
              <span className="hm-empty-ic"><Icon name="calendar" size={24} /></span>
              <div className="hm-empty-title">No delegation planned</div>
              <div className="hm-empty-sub">Going on leave? Hand your approvals to a colleague for those dates: new and waiting requests go to them, and come back to you when the dates end.</div>
            </div>
          ) : (
            <div className="hm-deleg">
              {d.delegations.map((x) => (
                <div key={x.id} className="hm-deleg-row">
                  <div className="hm-deleg-who">
                    <Person name={x.fromName} sub="away" />
                    <span className="hm-deleg-arrow" aria-label="hands approvals to"><Icon name="arrowRight" size={16} /></span>
                    <Person name={x.toName} sub="approves" />
                  </div>
                  <div className="hm-deleg-end">
                    <HealthPill kind={x.status === 'ACTIVE' ? 'good' : x.status === 'SCHEDULED' ? 'done' : 'idle'}>{DELEGATION_STATUS_LABELS[x.status]}</HealthPill>
                    {x.canRevoke && (
                      <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setRevoking(x)}>
                        Cancel
                      </button>
                    )}
                  </div>
                  <div className="hm-deleg-meta">
                    <Icon name="calendar" size={13} />
                    {formatDate(x.startsOn)} – {formatDate(x.endsOn)}
                    {x.reason ? ` · ${x.reason}` : ''}
                    {x.createdByName ? ` · set by ${x.createdByName}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="wk-hint">
            <Icon name="shield" size={15} />
            <span>A delegate only receives the kinds of request their own role can already approve. Nobody ever approves their own request.</span>
          </div>
        </section>

        <section className="pcard">
          <SectionHead icon="bell" title="Reminder rules" end={d.canManageDelegations ? <button className="hm-link" onClick={() => setSla(true)}>Change <Icon name="arrowRight" size={14} /></button> : undefined} />
          <div className="hm-steps">
            <div className="hm-step">
              <span className="hm-step-ic"><Icon name="hourglass" size={16} /></span>
              <div>
                <div className="hm-step-title">Decide within <span className="hm-step-val">{d.sla.slaHours} h</span></div>
                <div className="hm-step-sub">Requests older than this show as past the deadline.</div>
              </div>
            </div>
            <div className="hm-step">
              <span className="hm-step-ic"><Icon name="bell" size={16} /></span>
              <div>
                <div className="hm-step-title">First reminder after <span className="hm-step-val">{d.sla.reminderHours} h</span></div>
                <div className="hm-step-sub">Then one reminder a day until it is decided.</div>
              </div>
            </div>
            <div className="hm-step">
              <span className="hm-step-ic"><Icon name="trendingUp" size={16} /></span>
              <div>
                <div className="hm-step-title">{d.sla.escalateAfterDays > 0 ? <>Escalate after <span className="hm-step-val">{d.sla.escalateAfterDays} day{d.sla.escalateAfterDays === 1 ? '' : 's'}</span></> : 'No escalation'}</div>
                <div className="hm-step-sub">{d.sla.escalateAfterDays > 0 ? "Still undecided requests go to the approver's manager." : 'Requests stay with the approver however long they wait.'}</div>
              </div>
            </div>
          </div>
        </section>
      </div>

      {delegate && <DelegateModal hr={can('approvals.delegate.manage')} onClose={() => setDelegate(false)} />}
      {sla && <SlaModal onClose={() => setSla(false)} />}
      {revoking && (
        <ConfirmDialog
          title="Cancel this delegation?"
          body={`${revoking.toName} stops approving for ${revoking.fromName}. Requests ${revoking.toName} hasn't decided yet go back to the usual approver.`}
          confirmLabel="Cancel delegation"
          danger
          busy={revoke.isPending}
          onConfirm={() => revoke.mutate(revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </div>
  );
}

function QueueCard({ r, now, slaHours, onOpen }: { r: ApprovalInboxRow; now: Date; slaHours: number; onOpen: () => void }) {
  const look = queueLook(r.key);
  const waitedH = r.oldestAt ? Math.max(0, (now.getTime() - new Date(r.oldestAt).getTime()) / 3_600_000) : 0;
  const used = slaHours > 0 ? Math.min(100, Math.round((waitedH / slaHours) * 100)) : 0;
  const pill = SLA_PILL[r.sla];
  return (
    <button type="button" className={`hm-queue t-${look.tone}${r.sla === 'late' ? ' is-late' : ''}`} onClick={onOpen}>
      <div className="hm-queue-top">
        <span className="hm-queue-ic" aria-hidden="true"><Icon name={look.icon} size={19} /></span>
        <span className="hm-queue-label">{r.label}</span>
        <span className="hm-queue-count">{r.count}</span>
      </div>
      {r.oldestAt && (
        <div className="hm-sla">
          <div className={`hm-sla-bar${r.sla === 'late' ? ' is-late' : r.sla === 'due' ? ' is-due' : ''}`} role="progressbar" aria-label="Deadline used" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${Math.max(4, used)}%` }} />
          </div>
          <div className="hm-sla-text">
            <span>Oldest waiting {ageLabel(r.oldestAt, now)}</span>
            <span>{used >= 100 ? 'deadline passed' : `${used}% of ${slaHours} h`}</span>
          </div>
        </div>
      )}
      <div className="hm-queue-foot">
        {r.oldestAt ? <HealthPill kind={pill.kind}>{pill.label}</HealthPill> : <span className="hm-queue-age">Waiting for your decision</span>}
        <span className="hm-queue-open">Review <Icon name="arrowRight" size={14} /></span>
      </div>
    </button>
  );
}

function DelegateModal({ hr, onClose }: { hr: boolean; onClose: () => void }) {
  const lk = useLookups(hr ? ['approvers', 'employees'] : ['approvers']);
  const save = useAction(
    (v: Record<string, any>) => homeApi.delegate({ fromEmployeeId: v.fromEmployeeId || null, toEmployeeId: v.toEmployeeId, startsOn: v.startsOn, endsOn: v.endsOn, reason: v.reason || null }),
    { success: (x) => `${x.toName} will approve for ${x.fromName} from ${formatDate(x.startsOn)}`, invalidate: [homeKeys.inbox, homeKeys.delegations], onSuccess: onClose },
  );
  const today = zonedDateKey(new Date());
  return (
    <FormModal
      title="Delegate approvals while away"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>From the start date, new and waiting requests that would come to the person away go to the delegate. After the end date, anything not yet decided goes back.</span>}
      fields={[
        ...(hr ? [{ name: 'fromEmployeeId', label: 'Person away (leave empty for yourself)', type: 'searchselect' as const, span: 2 as const, options: opts(lk.data, 'employees') }] : []),
        { name: 'toEmployeeId', label: 'Delegate to', type: 'searchselect', span: 2, required: true, options: opts(lk.data, 'approvers'), hint: 'Only people whose role can approve requests are listed.' },
        { name: 'startsOn', label: 'From', type: 'date', required: true, min: today },
        { name: 'endsOn', label: 'Until (inclusive)', type: 'date', required: true, min: today },
        { name: 'reason', label: 'Reason (optional)', type: 'text', span: 2, placeholder: 'e.g. Annual leave', maxLength: 300 },
      ]}
      initial={{ startsOn: today, endsOn: today }}
      submitLabel="Delegate"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync(v)}
    />
  );
}

function SlaModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: homeKeys.sla, queryFn: homeApi.sla });
  const save = useAction((b: { slaHours: number; reminderHours: number; escalateAfterDays: number }) => homeApi.saveSla(b), { success: 'Reminder settings saved', invalidate: [homeKeys.sla, homeKeys.inbox], onSuccess: onClose });
  if (q.isLoading || !q.data) return null;
  return (
    <FormModal
      title="Approval reminders & escalation"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Company policy for attendance corrections and expense claims, and for the inbox ageing. Time off and timesheets keep their own settings (Leave setup, Attendance policy).</span>}
      fields={[
        { name: 'slaHours', label: 'Decide within (hours)', type: 'number', required: true, hint: 'Older requests show as past the deadline.' },
        { name: 'reminderHours', label: 'First reminder after (hours)', type: 'number', required: true, hint: 'Then one reminder a day.' },
        { name: 'escalateAfterDays', label: "Escalate to the approver's manager after (days)", type: 'number', required: true, hint: '0 = never escalate.' },
      ]}
      initial={q.data}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync({ slaHours: Number(v.slaHours), reminderHours: Number(v.reminderHours), escalateAfterDays: Number(v.escalateAfterDays) })}
    />
  );
}
