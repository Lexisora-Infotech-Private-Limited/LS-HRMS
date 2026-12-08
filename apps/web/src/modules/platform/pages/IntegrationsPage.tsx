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
import { Card, ConfirmDialog, ErrorBlock, Kpis, Loading, Modal, PageHeader, Tabs, Tag, type Tone } from '@/components/ui';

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

const STATE_TONE: Record<IntegrationState, Tone> = { connected: 'accent', attention: 'danger', not_connected: 'outline', not_available: 'neutral' };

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

  return (
    <div data-screen-label="Integrations" className="stack" style={{ gap: 18 }}>
      <PageHeader title="Integrations" sub="What the HRMS is connected to, what it sends out, and anything that failed on the way. Statuses come from real settings and deliveries." />
      <Kpis
        items={[
          { label: 'Connected', value: count('connected'), sub: `of ${d.integrations.length} listed` },
          { label: 'Need attention', value: <span style={{ color: count('attention') ? 'var(--color-danger)' : undefined }}>{count('attention')}</span>, sub: 'see the details below' },
          { label: 'Open failures', value: <span style={{ color: d.openFailures ? 'var(--color-danger)' : undefined }}>{d.openFailures}</span>, sub: 'last 30 days, not yet retried or dismissed' },
        ]}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'connections', label: 'Connections' },
          { value: 'webhooks', label: 'Slack, Teams & webhooks' },
          { value: 'log', label: d.openFailures ? `Failures (${d.openFailures})` : 'Log' },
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
  return (
    <div className="stack" style={{ gap: 14 }}>
      {groups.map((g) => (
        <Card key={g} kicker={g}>
          <div className="stack" style={{ gap: 12 }}>
            {list
              .filter((i) => i.category === g)
              .map((i) => (
                <div key={i.key} className="row" style={{ gap: 12, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                    <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                      <span style={{ fontWeight: 600 }}>{i.label}</span>
                      <Tag tone={STATE_TONE[i.state]}>{INTEGRATION_STATE_LABELS[i.state]}</Tag>
                    </div>
                    <div className="faint" style={{ fontSize: 13, marginTop: 2 }}>{i.detail}</div>
                    {i.lastActivityAt && <div className="faint" style={{ fontSize: 12 }}>Last activity {ageLabel(i.lastActivityAt, now)} ago</div>}
                  </div>
                  {i.link && (
                    <Link className="btn btn-secondary btn-sm" to={i.link}>
                      Open
                    </Link>
                  )}
                </div>
              ))}
          </div>
        </Card>
      ))}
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
    <Card
      kicker="Outgoing notifications"
      title="Slack, Teams & webhooks"
      actions={
        <button className="btn btn-primary btn-sm" onClick={() => setAdding(true)}>
          Add webhook
        </button>
      }
    >
      <div className="faint" style={{ fontSize: 13, marginBottom: 12 }}>
        Messages are short and private by design: approval alerts never include names or reasons, payroll never includes amounts, and only celebrations (welcome, kudos, employee of the month) name a person.
      </div>
      {q.data.length === 0 ? (
        <div className="faint" style={{ fontSize: 13 }}>No webhooks yet. Add a Slack incoming webhook or a Teams Workflows webhook to post updates to a channel.</div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {q.data.map((h) => (
            <div key={h.id} className="card" style={{ padding: 12 }}>
              <div className="row" style={{ gap: 8, justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0, flex: '1 1 300px' }}>
                  <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>{h.name}</span>
                    <Tag tone="outline">{WEBHOOK_KIND_LABELS[h.kind]}</Tag>
                    {!h.active ? <Tag tone="neutral">Paused</Tag> : h.failCount ? <Tag tone="danger">Failing ({h.failCount})</Tag> : null}
                  </div>
                  <div className="faint" style={{ fontSize: 12 }}>{h.urlHint}</div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>{h.events.map((e) => WEBHOOK_EVENTS[e].label).join(' · ')}</div>
                  {h.lastAt && (
                    <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>
                      Last send {ageLabel(h.lastAt, now)} ago: {h.lastStatus}
                    </div>
                  )}
                </div>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button className="btn btn-secondary btn-sm" disabled={test.isPending} onClick={() => test.mutate(h.id)}>
                    Send test
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => update.mutate({ id: h.id, b: { active: !h.active } })}>
                    {h.active ? 'Pause' : 'Turn on'}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setEditing(h)}>
                    Edit
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setRemoving(h)}>
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ))}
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
    </Card>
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
    <Card
      kicker="Failed jobs & deliveries"
      title="Log"
      actions={
        <select className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Show">
          <option value="open">Open failures</option>
          <option value="FAILED">All failures</option>
          <option value="">Everything</option>
        </select>
      }
    >
      <div className="faint" style={{ fontSize: 13, marginBottom: 10 }}>
        Retry is offered only where running again is safe (attendance recalculation, timesheets, ID cards, certificates, webhook deliveries). Payroll is re-run from the Payroll screen, where its locks apply.
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error || !q.data ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <div className="faint" style={{ fontSize: 13 }}>{status === 'open' ? 'Nothing has failed. All clear.' : 'No entries.'}</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>What</th>
                <th>Result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data.map((r) => (
                <tr key={r.id}>
                  <td style={{ whiteSpace: 'nowrap' }} title={formatDate(r.createdAt)}>{ageLabel(r.createdAt, now)} ago</td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.action}</div>
                    <div className="faint" style={{ fontSize: 12 }}>
                      {r.integration === 'job' ? 'Background job' : r.integration === 'webhook' ? 'Webhook' : r.integration === 'mail' ? 'Email' : r.integration}
                      {r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}
                    </div>
                  </td>
                  <td style={{ maxWidth: 420 }}>
                    <Tag tone={r.status === 'FAILED' ? 'danger' : 'accent'}>{r.status === 'FAILED' ? 'Failed' : 'OK'}</Tag> <span style={{ fontSize: 13 }}>{r.message}</span>
                    {r.resolvedAt && <div className="faint" style={{ fontSize: 12 }}>{r.resolvedByName ?? 'Resolved'}</div>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                    {r.retryable && (
                      <button className="btn btn-secondary btn-sm" disabled={retry.isPending} onClick={() => retry.mutate(r.id)}>
                        Retry
                      </button>
                    )}{' '}
                    {r.status === 'FAILED' && !r.resolvedAt && (
                      <button className="btn btn-secondary btn-sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate(r.id)}>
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
    </Card>
  );
}
