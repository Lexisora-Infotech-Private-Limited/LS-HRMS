import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DELEGATION_STATUS_LABELS, ageLabel, formatDate, zonedDateKey, type ApprovalInboxRow, type DelegationDto, type SlaState } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { FormModal } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { Card, ConfirmDialog, ErrorBlock, Kpis, Loading, PageHeader, Tag, type Tone } from '@/components/ui';
import { homeApi, homeKeys } from '../home-api';

const SLA_TONE: Record<SlaState, Tone> = { late: 'danger', due: 'accent', ok: 'neutral' };
const SLA_LABEL: Record<SlaState, string> = { late: 'Past SLA', due: 'Nearly due', ok: 'On time' };

/**
 * Approvals inbox: every queue waiting on me in one place (time off, attendance corrections,
 * timesheets, expenses, resignations, documents…), oldest first with how long it has waited,
 * plus out-of-office delegation so nothing stalls while an approver is away.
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
  const oldest = d.rows[0]?.oldestAt ?? null;

  return (
    <div data-screen-label="Approvals inbox" className="stack" style={{ gap: 18 }}>
      <PageHeader
        title="Approvals inbox"
        sub={`Everything waiting for your decision, oldest first. Requests are expected to be decided within ${d.sla.slaHours} hours.`}
        actions={
          <div className="row" style={{ gap: 8 }}>
            {d.canManageDelegations && <button className="btn btn-secondary" onClick={() => setSla(true)}>Reminder settings</button>}
            <button className="btn btn-primary" onClick={() => setDelegate(true)}>I'm away · delegate</button>
          </div>
        }
      />
      <Kpis
        items={[
          { label: 'Waiting on you', value: d.total, sub: d.rows.length ? `${d.rows.length} queue${d.rows.length === 1 ? '' : 's'}` : 'all clear' },
          { label: 'Past SLA', value: <span style={{ color: d.late ? 'var(--color-danger)' : undefined }}>{d.late}</span>, sub: `older than ${d.sla.slaHours} h` },
          { label: 'Oldest', value: oldest ? ageLabel(oldest, now) : '—', sub: oldest ? `since ${formatDate(oldest)}` : 'nothing waiting' },
        ]}
      />

      {d.rows.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 28 }}>
          <div style={{ fontSize: 15 }}>Inbox zero</div>
          <div className="faint" style={{ fontSize: 13 }}>Nothing is waiting for your decision.</div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {d.rows.map((r) => (
            <QueueRow key={r.key} r={r} now={now} onOpen={() => nav(r.link)} />
          ))}
        </div>
      )}

      <Card
        kicker="Out of office"
        title="Delegations"
        actions={<button className="btn btn-secondary btn-sm" onClick={() => setDelegate(true)}>New delegation</button>}
      >
        {d.delegations.length === 0 ? (
          <div className="faint" style={{ fontSize: 13 }}>
            No delegation is active or planned. Going on leave? Hand your approvals to a colleague for those dates: new and waiting requests go to them, and come back to you when the dates end.
          </div>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {d.delegations.map((x) => (
              <div key={x.id} className="row-between" style={{ gap: 10, flexWrap: 'wrap', borderBottom: '1px solid var(--color-divider)', paddingBottom: 8 }}>
                <div>
                  <div style={{ fontSize: 14 }}>
                    <b>{x.toName}</b> approves for <b>{x.fromName}</b>
                  </div>
                  <div className="faint" style={{ fontSize: 12.5 }}>
                    {formatDate(x.startsOn)} – {formatDate(x.endsOn)}
                    {x.reason ? ` · ${x.reason}` : ''}
                    {x.createdByName ? ` · set by ${x.createdByName}` : ''}
                  </div>
                </div>
                <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <Tag tone={x.status === 'ACTIVE' ? 'accent' : 'neutral'}>{DELEGATION_STATUS_LABELS[x.status]}</Tag>
                  {x.canRevoke && (
                    <button className="btn btn-ghost btn-sm" onClick={() => setRevoking(x)}>
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="faint" style={{ fontSize: 12, marginTop: 10 }}>
          A delegate only receives the kinds of request their own role can already approve. Nobody ever approves their own request.
        </div>
      </Card>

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

function QueueRow({ r, now, onOpen }: { r: ApprovalInboxRow; now: Date; onOpen: () => void }) {
  return (
    <div className="card row-between" style={{ gap: 12, flexWrap: 'wrap', borderLeft: `3px solid ${r.sla === 'late' ? 'var(--color-danger)' : r.sla === 'due' ? 'var(--color-accent)' : 'var(--color-divider)'}` }}>
      <div style={{ minWidth: 220, flex: 1 }}>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 15 }}>{r.label}</span>
          <Tag tone="outline">{r.count}</Tag>
          {r.oldestAt && <Tag tone={SLA_TONE[r.sla]}>{SLA_LABEL[r.sla]}</Tag>}
        </div>
        <div className="faint" style={{ fontSize: 12.5, marginTop: 2 }}>{r.oldestAt ? `Oldest waiting ${ageLabel(r.oldestAt, now)}` : 'Waiting for your decision'}</div>
      </div>
      <button className="btn btn-secondary btn-sm" onClick={onOpen}>
        Open
      </button>
    </div>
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
        ...(hr ? [{ name: 'fromEmployeeId', label: 'Person away (leave empty for yourself)', type: 'select' as const, span: 2 as const, options: opts(lk.data, 'employees') }] : []),
        { name: 'toEmployeeId', label: 'Delegate to', type: 'select', span: 2, required: true, options: opts(lk.data, 'approvers'), hint: 'Only people whose role can approve requests are listed.' },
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
        { name: 'slaHours', label: 'Decide within (hours)', type: 'number', required: true, hint: 'Older requests show as past SLA.' },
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
