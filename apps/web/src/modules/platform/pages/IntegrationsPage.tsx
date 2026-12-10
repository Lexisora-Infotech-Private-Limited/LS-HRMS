import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  INTEGRATION_STATE_LABELS,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_KEYS,
  WEBHOOK_KIND_LABELS,
  WEBHOOK_KINDS,
  ageLabel,
  formatDate,
  webhookUrlError,
  type CreateWebhookInput,
  type IntegrationLogRow,
  type IntegrationState,
  type IntegrationStatus,
  type IntegrationsDto,
  type WebhookCreatedDto,
  type WebhookDto,
  type WebhookKind,
} from '@lexisora/shared';
import { del, get, patch, post } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FormModal } from '@/components/form';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { HealthPill, PillTabs, SectionHead, StatTiles, WorkHero, type Health } from '@/components/premium';
import '../integrations.css';

const keys = {
  overview: ['integrations', 'overview'] as const,
  log: ['integrations', 'log'] as const,
  hooks: ['integrations', 'webhooks'] as const,
};
const api = {
  overview: () => get<IntegrationsDto>('/integrations'),
  log: (status: string) => get<IntegrationLogRow[]>('/integrations/log', { status }),
  retry: (id: string) => post<{ ok: boolean; message: string }>(`/integrations/log/${id}/retry`),
  dismiss: (id: string) => post(`/integrations/log/${id}/dismiss`),
  hooks: () => get<WebhookDto[]>('/webhooks'),
  create: (b: CreateWebhookInput) => post<WebhookCreatedDto>('/webhooks', b),
  update: (id: string, b: Partial<Pick<WebhookDto, 'name' | 'events' | 'active'>>) => patch<WebhookDto>(`/webhooks/${id}`, b),
  remove: (id: string) => del(`/webhooks/${id}`),
  test: (id: string) => post<{ ok: boolean; message: string }>(`/webhooks/${id}/test`),
};
const ALL = [keys.overview, keys.log, keys.hooks];

const STATE_PILL: Record<IntegrationState, Health> = { connected: 'good', attention: 'warn', not_connected: 'idle', not_available: 'idle' };
const CATEGORY_ICON: Record<IntegrationStatus['category'], IconName> = {
  Communication: 'chat',
  'Time & devices': 'clock',
  Work: 'briefcase',
  'Finance & payroll': 'wallet',
  Government: 'shield',
  AI: 'sparkle',
};
const INTEGRATION_ICON: Record<string, IconName> = {
  email: 'send',
  webhooks: 'link',
  video: 'video',
  jobs: 'server',
  ai: 'sparkle',
  hmrc: 'shield',
  'statutory-in': 'shield',
  biometric: 'idCard',
  tracker: 'monitor',
  gitlab: 'gitBranch',
};
const KIND_ICON: Record<WebhookKind, IconName> = { SLACK: 'hash', TEAMS: 'users', GENERIC: 'code' };
const integrationIcon = (i: IntegrationStatus): IconName => INTEGRATION_ICON[i.key] ?? CATEGORY_ICON[i.category] ?? 'link';

/**
 * Integration centre: the real state of every outside connection, outgoing Slack / Teams /
 * webhook notifications, and a log of failed jobs and deliveries with a safe retry.
 */
export default function IntegrationsPage() {
  const [tab, setTab] = useState<'connections' | 'webhooks' | 'log'>('connections');
  const q = useQuery({ queryKey: keys.overview, queryFn: api.overview, refetchInterval: 60_000 });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const count = (s: IntegrationState) => d.integrations.filter((i) => i.state === s).length;
  const attention = count('attention');

  return (
    <div data-screen-label="Integrations" className="stack ig-page" style={{ gap: 18 }}>
      <WorkHero
        icon="link"
        kicker="Integration centre"
        title="Integrations"
        sub={
          <>
            What the HRMS is connected to, what it sends out, and anything that failed on the way. Statuses come from real settings and deliveries.
            <div className="ig-hero-chips">
              <span className={`ig-hero-chip ${attention || d.openFailures ? 'is-off' : 'is-on'}`}>
                <span className="ig-live" />
                {attention || d.openFailures ? `${attention} need${attention === 1 ? 's' : ''} attention · ${d.openFailures} open failure${d.openFailures === 1 ? '' : 's'}` : 'Everything is running'}
              </span>
              <span className="ig-hero-chip">
                <Icon name="link" size={13} />
                {count('connected')} of {d.integrations.length} connected
              </span>
            </div>
          </>
        }
      />
      <StatTiles
        items={[
          { label: 'Connected', icon: 'check', tone: 'green', value: count('connected'), sub: `of ${d.integrations.length} listed` },
          { label: 'Need attention', icon: 'alert', tone: attention ? 'amber' : 'slate', value: <span className={attention ? 'ig-bad' : undefined}>{attention}</span>, sub: 'see the details below' },
          { label: 'Open failures', icon: 'xCircle', tone: d.openFailures ? 'amber' : 'slate', value: <span className={d.openFailures ? 'ig-bad' : undefined}>{d.openFailures}</span>, sub: 'last 30 days, not yet retried or dismissed' },
        ]}
      />
      <PillTabs
        label="Integrations"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'connections', label: 'Connections', icon: 'link', count: d.integrations.length },
          { value: 'webhooks', label: 'Slack, Teams & webhooks', icon: 'send' },
          { value: 'log', label: d.openFailures ? 'Failures' : 'Log', icon: 'history', count: d.openFailures || null },
        ]}
      />
      {tab === 'connections' && <Connections list={d.integrations} />}
      {tab === 'webhooks' && <Webhooks />}
      {tab === 'log' && <LogView />}
    </div>
  );
}

function Connections({ list }: { list: IntegrationStatus[] }) {
  const groups = [...new Set(list.map((i) => i.category))];
  const now = new Date();
  if (list.length === 0) {
    return (
      <section className="pcard">
        <Empty icon="link" title="No connections listed" sub="Nothing reports a connection status yet." />
      </section>
    );
  }
  return (
    <div className="stack" style={{ gap: 16 }}>
      {groups.map((g) => {
        const items = list.filter((i) => i.category === g);
        return (
          <section key={g} className="pcard">
            <SectionHead icon={CATEGORY_ICON[g] ?? 'link'} title={g} count={items.length} />
            <div className="ig-list">
              {items.map((i) => (
                <div key={i.key} className={`ig-row s-${i.state}`}>
                  <span className="ig-row-ic" aria-hidden="true"><Icon name={integrationIcon(i)} size={18} /></span>
                  <div className="ig-row-text">
                    <div className="ig-row-top">
                      <span className="ig-row-title">{i.label}</span>
                      <HealthPill kind={STATE_PILL[i.state]}>{INTEGRATION_STATE_LABELS[i.state]}</HealthPill>
                    </div>
                    <div className="ig-row-sub">{i.detail}</div>
                    {i.lastActivityAt && (
                      <div className="ig-row-meta">
                        <Icon name="history" size={12} />
                        Last activity {ageLabel(i.lastActivityAt, now)} ago
                      </div>
                    )}
                  </div>
                  {i.link && (
                    <Link className="btn btn-secondary btn-sm ig-row-act" to={i.link}>
                      Open <Icon name="arrowRight" size={14} />
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Webhooks() {
  const { toast } = useToast();
  const q = useQuery({ queryKey: keys.hooks, queryFn: api.hooks });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<WebhookDto | null>(null);
  const [removing, setRemoving] = useState<WebhookDto | null>(null);
  const [secret, setSecret] = useState<WebhookCreatedDto | null>(null);
  const create = useAction((b: CreateWebhookInput) => api.create(b), { success: 'Webhook added', invalidate: ALL, onSuccess: (r) => (setAdding(false), r.secret && setSecret(r)) });
  const update = useAction(({ id, b }: { id: string; b: Partial<Pick<WebhookDto, 'name' | 'events' | 'active'>> }) => api.update(id, b), { success: 'Saved', invalidate: ALL, onSuccess: () => setEditing(null) });
  const remove = useAction((id: string) => api.remove(id), { success: 'Webhook removed', invalidate: ALL, onSuccess: () => setRemoving(null) });
  const test = useAction((id: string) => api.test(id), { invalidate: ALL, onSuccess: (r) => toast(r.ok ? `Test sent · ${r.message}` : `Test failed · ${r.message}`) });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const now = new Date();

  return (
    <section className="pcard">
      <SectionHead
        icon="send"
        title="Slack, Teams & webhooks"
        count={q.data.length || undefined}
        end={
          <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} /> Add webhook
          </button>
        }
      />
      <div className="ig-label">Outgoing notifications</div>
      <div className="wk-hint">
        <Icon name="shield" size={15} />
        <span>Messages are short and private by design: approval alerts never include names or reasons, payroll never includes amounts, and only celebrations (welcome, kudos, employee of the month) name a person.</span>
      </div>
      {q.data.length === 0 ? (
        <Empty icon="send" title="No webhooks yet" sub="Add a Slack incoming webhook or a Teams Workflows webhook to post updates to a channel." />
      ) : (
        <div className="ig-list">
          {q.data.map((h) => {
            const pill: { kind: Health; label: string } = !h.active ? { kind: 'idle', label: 'Paused' } : h.failCount ? { kind: 'bad', label: `Failing (${h.failCount})` } : { kind: 'good', label: 'Active' };
            return (
              <div key={h.id} className="ig-hook">
                <div className="ig-hook-main">
                  <span className={`ig-row-ic k-${h.kind.toLowerCase()}`} aria-hidden="true"><Icon name={KIND_ICON[h.kind]} size={18} /></span>
                  <div className="ig-row-text">
                    <div className="ig-row-top">
                      <span className="ig-row-title">{h.name}</span>
                      <span className="ig-kind">{WEBHOOK_KIND_LABELS[h.kind]}</span>
                      <HealthPill kind={pill.kind}>{pill.label}</HealthPill>
                    </div>
                    <div className="ig-url">{h.urlHint}</div>
                    <div className="ig-events">
                      {h.events.map((e) => (
                        <span key={e} className="ig-event">{WEBHOOK_EVENTS[e].label}</span>
                      ))}
                    </div>
                    {h.lastAt && (
                      <div className="ig-row-meta">
                        <Icon name="history" size={12} />
                        Last send {ageLabel(h.lastAt, now)} ago: {h.lastStatus}
                      </div>
                    )}
                  </div>
                </div>
                <div className="ig-hook-acts">
                  <button className="btn btn-secondary btn-sm" disabled={test.isPending} onClick={() => test.mutate(h.id)}>
                    <Icon name="send" size={13} /> Send test
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => update.mutate({ id: h.id, b: { active: !h.active } })}>
                    <Icon name={h.active ? 'pause' : 'play'} size={13} /> {h.active ? 'Pause' : 'Turn on'}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setEditing(h)}>
                    <Icon name="pen" size={13} /> Edit
                  </button>
                  <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setRemoving(h)}>
                    <Icon name="trash" size={13} /> Remove
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {adding && (
        <FormModal
          title="Add webhook"
          wide
          intro="Paste the webhook address from Slack (Apps › Incoming Webhooks) or Teams (channel › Workflows › “Post to a channel when a webhook request is received”). The address is stored encrypted and shown only as a short hint afterwards."
          submitLabel="Add webhook"
          initial={{ kind: 'SLACK', events: ['leave.requested', 'policy.published', 'notice.published'] }}
          fields={[
            { name: 'name', label: 'Name', type: 'text', required: true, placeholder: 'e.g. #hr-updates', maxLength: 80 },
            { name: 'kind', label: 'Type', type: 'select', required: true, options: WEBHOOK_KINDS.map((k) => ({ value: k, label: WEBHOOK_KIND_LABELS[k] })) },
            { name: 'url', label: 'Webhook address', type: 'text', span: 2, required: true, placeholder: 'https://hooks.slack.com/services/…', validate: (v, { values }) => (v ? webhookUrlError(values.kind as WebhookKind, String(v)) : null) },
            { name: 'events', label: 'Send these events', type: 'multiselect', span: 2, required: true, options: WEBHOOK_EVENT_KEYS.map((k) => ({ value: k, label: WEBHOOK_EVENTS[k].label })) },
          ]}
          onSubmit={(v) => create.mutateAsync({ name: v.name, kind: v.kind, url: v.url, events: v.events } as CreateWebhookInput)}
          onClose={() => setAdding(false)}
        />
      )}
      {editing && (
        <FormModal
          title={`Edit ${editing.name}`}
          wide
          initial={{ name: editing.name, events: editing.events }}
          fields={[
            { name: 'name', label: 'Name', type: 'text', span: 2, required: true, maxLength: 80 },
            { name: 'events', label: 'Send these events', type: 'multiselect', span: 2, required: true, options: WEBHOOK_EVENT_KEYS.map((k) => ({ value: k, label: WEBHOOK_EVENTS[k].label })) },
          ]}
          onSubmit={(v) => update.mutateAsync({ id: editing.id, b: { name: v.name, events: v.events } })}
          onClose={() => setEditing(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          body="Nothing more will be sent to this address. Past log entries stay."
          confirmLabel="Remove"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
      {secret && (
        <Modal
          title="Signing secret"
          onClose={() => setSecret(null)}
          actions={
            <button className="btn btn-primary" onClick={() => setSecret(null)}>
              I have saved it
            </button>
          }
        >
          <p style={{ fontSize: 14 }}>Give this secret to the receiving system. It is shown only now.</p>
          <code style={{ display: 'block', padding: 10, background: 'var(--color-neutral-100)', borderRadius: 6, wordBreak: 'break-all' }}>{secret.secret}</code>
          <p className="faint" style={{ fontSize: 12, marginTop: 10 }}>
            Every request carries <code>X-Lexisora-Timestamp</code> and <code>X-Lexisora-Signature: sha256=HMAC(secret, timestamp + "." + body)</code>. Reject requests whose signature does not match or whose timestamp is more than 5 minutes old.
          </p>
        </Modal>
      )}
    </section>
  );
}

function LogView() {
  const { toast } = useToast();
  const [status, setStatus] = useState<'open' | 'FAILED' | 'SUCCESS' | ''>('open');
  const q = useQuery({ queryKey: [...keys.log, status], queryFn: () => api.log(status) });
  const retry = useAction((id: string) => api.retry(id), { invalidate: ALL, onSuccess: (r) => toast(r.ok ? r.message : `Still failing · ${r.message}`) });
  const dismiss = useAction((id: string) => api.dismiss(id), { success: 'Dismissed', invalidate: ALL });
  const now = new Date();

  return (
    <section className="pcard">
      <SectionHead
        icon="history"
        title="Log"
        count={q.data?.length || undefined}
        end={
          <select className="input wk-inline-select" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Show">
            <option value="open">Open failures</option>
            <option value="FAILED">All failures</option>
            <option value="">Everything</option>
          </select>
        }
      />
      <div className="ig-label">Failed jobs &amp; deliveries</div>
      <div className="wk-hint">
        <Icon name="refresh" size={15} />
        <span>Retry is offered only where running again is safe (attendance recalculation, timesheets, ID cards, certificates, webhook deliveries). Payroll is re-run from the Payroll screen, where its locks apply.</span>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error || !q.data ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        status === 'open' ? <Empty good icon="check" title="All clear" sub="Nothing has failed." /> : <Empty icon="history" title="No entries" sub="Nothing to show for this filter." />
      ) : (
        <div className="ptable">
          <table className="table ig-log">
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>Result</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {q.data.map((r) => (
                <tr key={r.id}>
                  <td className="ig-when" title={formatDate(r.createdAt)}>{ageLabel(r.createdAt, now)} ago</td>
                  <td>
                    <div className="ig-row-title">{r.action}</div>
                    <div className="ig-row-meta">
                      {r.integration === 'job' ? 'Background job' : r.integration === 'webhook' ? 'Webhook' : r.integration === 'mail' ? 'Email' : r.integration}
                      {r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}
                    </div>
                  </td>
                  <td className="ig-result">
                    <div className="ig-result-top">
                      <HealthPill kind={r.status === 'FAILED' ? 'bad' : 'good'}>{r.status === 'FAILED' ? 'Failed' : 'OK'}</HealthPill>
                      <span className="ig-result-msg">{r.message}</span>
                    </div>
                    {r.resolvedAt && <div className="ig-row-meta">{r.resolvedByName ?? 'Resolved'}</div>}
                  </td>
                  <td className="ig-acts">
                    {r.retryable && (
                      <button className="btn btn-secondary btn-sm" disabled={retry.isPending} onClick={() => retry.mutate(r.id)}>
                        <Icon name="refresh" size={13} /> Retry
                      </button>
                    )}
                    {r.status === 'FAILED' && !r.resolvedAt && (
                      <button className="btn btn-ghost btn-sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate(r.id)}>
                        Dismiss
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Empty({ icon, title, sub, good }: { icon: IconName; title: string; sub: string; good?: boolean }) {
  return (
    <div className={`ig-empty${good ? ' is-good' : ''}`}>
      <span className="ig-empty-ic" aria-hidden="true"><Icon name={icon} size={24} /></span>
      <div className="ig-empty-title">{title}</div>
      <div className="ig-empty-sub">{sub}</div>
    </div>
  );
}
