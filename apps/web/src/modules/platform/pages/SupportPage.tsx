import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  SUPPORT_CATEGORIES,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_SEVERITY_LABELS,
  SUPPORT_STATUSES,
  SUPPORT_STATUS_LABELS_PLATFORM,
  formatDate,
  formatTime,
  type SupportStatusKey,
  type SupportTab,
  type SupportTicketDetailDto,
  type SupportTicketRowDto,
} from '@lexisora/shared';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { DataTable, Pager, type Column } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { onRealtime } from '@/lib/socket';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { saasKeys, supportApi, useSupportTicket, useSupportTickets } from '../api';
import '../platform.css';
import '../support-premium.css';

/** New support request (wireframe FORMS "b2b") + the spec's Category. */
const requestFields: FieldDef[] = [
  { name: 'subject', label: 'Subject', type: 'text', span: 2, required: true, placeholder: 'SSO login failing for 3 users' },
  { name: 'severity', label: 'Severity', type: 'select', span: 2, required: true, options: [{ value: 'HIGH', label: 'High' }, { value: 'MEDIUM', label: 'Medium' }, { value: 'LOW', label: 'Low' }] },
  { name: 'category', label: 'Category', type: 'select', span: 2, required: true, options: SUPPORT_CATEGORIES.map((c) => ({ value: c, label: SUPPORT_CATEGORY_LABELS[c] })) },
  { name: 'description', label: 'Description', type: 'area', span: 2, required: true, placeholder: 'What happened, who is affected, since when…', hint: 'Don’t paste salaries or personal documents — Lexisora never needs them.' },
];

const when = (iso: string) => `${formatDate(iso)} · ${formatTime(iso)}`;
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/** Severity chip: High red, Medium amber, Low slate. */
function SevChip({ sev }: { sev: string }) {
  const k = sev === 'HIGH' ? 'high' : sev === 'MEDIUM' ? 'med' : 'low';
  return (
    <span className={`su-sev v-${k}`}>
      <Icon name={sev === 'HIGH' ? 'alert' : sev === 'MEDIUM' ? 'flag' : 'dot'} size={12} />
      {SUPPORT_SEVERITY_LABELS[sev as keyof typeof SUPPORT_SEVERITY_LABELS] ?? sev}
    </span>
  );
}

const STATUS_CLASS: Record<string, string> = {
  OPEN: 's-other',
  ENGINEER_ASSIGNED: 's-intern',
  IN_PROGRESS: 's-progress',
  WAITING_ON_CUSTOMER: 's-notice',
  RESOLVED: 's-active',
  CLOSED: 's-exited',
};
function StatusPill({ status, label }: { status: string; label: string }) {
  return <span className={`em-status ${STATUS_CLASS[status] ?? 's-other'}`}><i />{label}</span>;
}

/** First-response SLA: met / breached once answered, else the deadline. */
function slaCell(r: SupportTicketRowDto) {
  if (r.slaBreached) return <span className="su-sla v-breach"><Icon name="alert" size={12} />Breached</span>;
  if (r.firstRespondedAt) return <span className="su-sla v-met"><Icon name="checkCircle" size={12} />Met · {formatTime(r.firstRespondedAt)}</span>;
  if (r.status === 'RESOLVED' || r.status === 'CLOSED') return <span className="muted">—</span>;
  return <span className="su-sla v-due"><Icon name="hourglass" size={12} />by {formatDate(r.slaDueAt)} {formatTime(r.slaDueAt)}</span>;
}

/** Header note on a ticket: when the first response is due, or when it came. */
function slaNote(d: SupportTicketRowDto): string {
  if (d.firstRespondedAt) return `First response ${when(d.firstRespondedAt)}${d.slaBreached ? ' (after the SLA)' : ''}`;
  if (d.status === 'RESOLVED' || d.status === 'CLOSED') return '';
  return `First response ${d.slaBreached ? 'overdue' : `due by ${when(d.slaDueAt)}`}`;
}

function Meta({ icon, children }: { icon: IconName; children: ReactNode }) {
  return <span className="su-meta"><Icon name={icon} size={13} />{children}</span>;
}

/** Ticket thread: description, replies, and the actions each side may take. */
function TicketModal({ id, platform, onClose }: { id: string; platform: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe();
  const view = platform ? 'platform' : 'tenant';
  const t = useSupportTicket(id, view);
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const refresh = (d: SupportTicketDetailDto) => {
    qc.setQueryData(saasKeys.ticket(id, view), d);
    void qc.invalidateQueries({ queryKey: saasKeys.supportAll });
  };
  const reply = useAction(() => supportApi.reply(id, body.trim(), { internal: platform && internal, asPlatform: platform }), {
    success: platform && internal ? 'Internal note added' : 'Reply sent',
    onSuccess: (d) => {
      setBody('');
      setInternal(false);
      refresh(d);
    },
  });
  const resolve = useAction(() => supportApi.resolve(id), { success: 'Request marked resolved', onSuccess: refresh });
  const reopen = useAction(() => supportApi.reopen(id), { success: 'Request reopened', onSuccess: refresh });
  const rate = useAction((score: number) => supportApi.rate(id, score), { success: 'Thanks for rating our support', onSuccess: refresh });
  const assign = useAction(() => supportApi.update(id, { assignToMe: true }), { success: 'Assigned to you', onSuccess: refresh });
  const setStatus = useAction((status: SupportStatusKey) => supportApi.update(id, { status }), { success: (d) => `${d.code}: ${d.statusLabel}`, onSuccess: refresh });

  const loadingTitle = <RcDlgTitle icon="lifebuoy">Request</RcDlgTitle>;
  if (t.isLoading) return <Modal className={RC_DLG} title={loadingTitle} onClose={onClose} wide><Loading /></Modal>;
  if (t.error || !t.data) return <Modal className={RC_DLG} title={loadingTitle} onClose={onClose} wide><ErrorBlock error={t.error} retry={() => void t.refetch()} /></Modal>;
  const d = t.data;
  const closed = d.status === 'CLOSED';
  const sla = slaNote(d);

  return (
    <Modal
      wide
      className={`${RC_DLG} su-dlg`}
      title={<RcDlgTitle icon="lifebuoy" sub={`${d.code} · ${SUPPORT_CATEGORY_LABELS[d.category as keyof typeof SUPPORT_CATEGORY_LABELS] ?? d.category}`}>{d.subject}</RcDlgTitle>}
      onClose={onClose}
      actions={
        <>
          {platform && d.assigneeName !== me.name && !closed && <button className="btn btn-secondary" disabled={assign.isPending} onClick={() => assign.mutate(undefined)}><Icon name="userPlus" size={15} /> Assign to me</button>}
          {!platform && d.canResolve && <button className="btn btn-secondary" disabled={resolve.isPending} onClick={() => resolve.mutate(undefined)}><Icon name="checkCircle" size={15} /> Mark resolved</button>}
          {!platform && d.canReopen && <button className="btn btn-secondary" disabled={reopen.isPending} onClick={() => reopen.mutate(undefined)}><Icon name="rotate" size={15} /> Reopen</button>}
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </>
      }
    >
      <div className="su-body stack">
        <div className="su-summary">
          <div className="su-chips">
            <SevChip sev={d.severity} />
            <StatusPill status={d.status} label={d.statusLabel} />
          </div>
          <div className="su-metas">
            {platform && d.tenantName && <Meta icon="building">{d.tenantName} · {d.planAtOpen.toLowerCase()}</Meta>}
            <Meta icon="user">{d.assigneeName ?? 'Unassigned'}</Meta>
            {sla && <Meta icon="clock">{sla}</Meta>}
          </div>
          {platform && (
            <label className="su-status-pick" htmlFor="pf-status">
              <span>Status</span>
              <select id="pf-status" className="input" value={d.status} disabled={setStatus.isPending || closed} onChange={(e) => setStatus.mutate(e.target.value as SupportStatusKey)}>
                {SUPPORT_STATUSES.map((s) => (
                  <option key={s} value={s}>{SUPPORT_STATUS_LABELS_PLATFORM[s]}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="su-thread">
          <div className="su-msg from-tenant">
            <RcAvatar name={d.openedByName} size={34} />
            <div className="su-bubble">
              <div className="su-bubble-head"><b>{d.openedByName}</b><span>{when(d.createdAt)}</span></div>
              {d.description}
            </div>
          </div>
          {d.messages.map((m) =>
            m.authorType === 'SYSTEM' ? (
              <div key={m.id} className="su-sys"><span>{m.body} · {when(m.createdAt)}</span></div>
            ) : (
              <div key={m.id} className={`su-msg ${m.authorType === 'PLATFORM_USER' ? 'from-platform' : 'from-tenant'}${m.internal ? ' internal' : ''}`}>
                <RcAvatar name={m.authorName} size={34} />
                <div className="su-bubble">
                  <div className="su-bubble-head">
                    <b>{m.authorName}</b>
                    {m.internal && <span className="su-int"><Icon name="lock" size={11} />Internal note</span>}
                    <span>{when(m.createdAt)}</span>
                  </div>
                  {m.body}
                </div>
              </div>
            ),
          )}
        </div>

        {d.canRate && (
          <div className="su-rate">
            <span>How was our support?</span>
            <span className="su-stars">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" disabled={rate.isPending} onClick={() => rate.mutate(n)} aria-label={`Rate ${n} of 5`}>{n} <Icon name="star" size={13} /></button>
              ))}
            </span>
          </div>
        )}
        {d.csat !== null && <div className="su-rated"><Icon name="star" size={14} />Rated {d.csat}/5</div>}
        {closed ? (
          <div className="su-closed"><Icon name="lock" size={14} />This request is closed. {d.canReopen ? 'Reopen it within 7 days of resolution, or open a new request.' : 'Open a new request if you need more help.'}</div>
        ) : (
          <form
            className={`su-composer${platform && internal ? ' internal' : ''}`}
            onSubmit={(e) => {
              e.preventDefault();
              if (body.trim()) reply.mutate(undefined);
            }}
          >
            <textarea className="input" rows={3} placeholder={platform ? 'Reply to the customer…' : 'Reply to Lexisora support…'} aria-label="Reply" value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="su-composer-bar">
              {platform && (
                <label className="su-internal">
                  <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> <Icon name="lock" size={13} /> Internal note (customer can’t see it)
                </label>
              )}
              <button className="btn btn-primary" type="submit" disabled={!body.trim() || reply.isPending}><Icon name="send" size={15} /> {platform && internal ? 'Add internal note' : 'Send reply'}</button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

/** Lexisora support (wireframe GEN "support"): requests to the Lexisora team; platform admins also work the all-tenant queue. */
export default function SupportPage() {
  const me = useMe();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [sp, setSp] = useSearchParams();
  const scope: 'tenant' | 'all' = sp.get('scope') === 'all' && me.isPlatformAdmin ? 'all' : 'tenant';
  const ticketId = sp.get('ticket');
  const [tab, setTab] = useState<SupportTab>('all');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const list = useSupportTickets({ tab, scope, page });

  useEffect(() => onRealtime('support.ticket.updated', () => void qc.invalidateQueries({ queryKey: saasKeys.supportAll })), [qc]);

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(sp);
    if (v === null) next.delete(k);
    else next.set(k, v);
    setSp(next, { replace: true });
  };
  const counts = list.data?.counts;
  const items = list.data?.items ?? [];
  const high = items.filter((r) => r.severity === 'HIGH').length;
  const slaMet = items.filter((r) => r.firstRespondedAt && !r.slaBreached).length;
  const pickTab = (v: SupportTab) => {
    setTab(v);
    setPage(1);
  };

  const columns: Column<SupportTicketRowDto>[] = [
    { key: 'code', header: 'Request', render: (r) => <span className="em-code su-code">{r.code}</span> },
    ...(scope === 'all'
      ? [
          {
            key: 'tenant',
            header: 'Tenant',
            render: (r: SupportTicketRowDto) => (
              <span className="em-person su-tenant">
                <RcAvatar name={r.tenantName ?? '?'} size={34} />
                <span className="em-person-text">
                  <b>{r.tenantName}</b>
                  <span className={`su-plan p-${r.planAtOpen.toLowerCase()}`}>{titleCase(r.planAtOpen)}</span>
                </span>
              </span>
            ),
          },
        ]
      : []),
    { key: 'subject', header: 'Subject', render: (r) => <span className="su-subject">{r.subject}</span> },
    { key: 'sev', header: 'Severity', render: (r) => <SevChip sev={r.severity} /> },
    ...(scope === 'all'
      ? [
          { key: 'sla', header: 'SLA', render: (r: SupportTicketRowDto) => slaCell(r) },
          {
            key: 'assignee',
            header: 'Assignee',
            render: (r: SupportTicketRowDto) =>
              r.assigneeName ? (
                <span className="em-mgr"><RcAvatar name={r.assigneeName} size={28} />{r.assigneeName}</span>
              ) : (
                <span className="su-unassigned"><Icon name="user" size={13} />Unassigned</span>
              ),
          },
        ]
      : [{ key: 'opened', header: 'Opened', render: (r: SupportTicketRowDto) => <span className="su-opened"><Icon name="calendar" size={13} />{r.opened}</span> }]),
    { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.status} label={r.statusLabel} /> },
  ];

  return (
    <div data-screen-label="Lexisora support" className="stack rc-page em-page su-page">
      <RcHero
        icon="lifebuoy"
        title="Lexisora support"
        sub={
          <>
            24/7 channel for client company admins to reach the Lexisora technical team.
            {list.data?.slaHint && <span className="su-hero-sla"><Icon name="clock" size={13} />{list.data.slaHint}</span>}
          </>
        }
        actions={scope === 'tenant' ? <button className="btn rc-btn-glow" onClick={() => setCreating(true)}><Icon name="plus" size={16} />New request</button> : undefined}
        aside={
          <div className="rc-figs">
            <RcFigure value={counts?.open ?? 0} label="Open" icon="lifebuoy" tone="blue" on={tab === 'open'} onClick={() => pickTab('open')} />
            <RcFigure value={high} label="High severity" icon="alert" tone="red" />
            <RcFigure value={slaMet} label="SLA met" icon="checkCircle" tone="green" />
            <RcFigure value={counts?.resolved ?? 0} label="Resolved" icon="check" tone="teal" on={tab === 'resolved'} onClick={() => pickTab('resolved')} />
          </div>
        }
      />

      <div className="su-toolbar">
        {me.isPlatformAdmin && (
          <RcSeg<'tenant' | 'all'>
            label="Whose requests"
            options={[
              { value: 'tenant', label: 'Our requests', icon: 'building' },
              { value: 'all', label: 'Support queue · all tenants', icon: 'globe' },
            ]}
            value={scope}
            onChange={(v) => {
              setPage(1);
              setParam('scope', v === 'all' ? 'all' : null);
            }}
          />
        )}
        <RcSeg<SupportTab>
          label="Request status"
          options={[
            { value: 'open', label: 'Open', count: counts?.open ?? 0, icon: 'hourglass' },
            { value: 'resolved', label: 'Resolved', count: counts?.resolved ?? 0, icon: 'checkCircle' },
            { value: 'all', label: 'All', count: counts?.all ?? 0, icon: 'listChecks' },
          ]}
          value={tab}
          onChange={pickTab}
        />
      </div>

      {list.error && <ErrorBlock error={list.error} retry={() => void list.refetch()} />}
      <div className="rc-table em-table su-table">
        <DataTable
          columns={columns}
          rows={list.data?.items}
          rowKey={(r) => r.id}
          loading={list.isLoading}
          onRowClick={(r) => setParam('ticket', r.id)}
          mobileCards
          empty={<RcEmpty icon="lifebuoy" title={tab === 'open' ? 'No open requests.' : 'No requests yet.'}>{scope === 'tenant' ? 'Use New request to reach the Lexisora team.' : 'Tenants’ requests will show up here.'}</RcEmpty>}
          footer={list.data && list.data.total > list.data.pageSize ? <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /> : undefined}
        />
      </div>

      {creating && (
        <FormModal
          title={<RcDlgTitle icon="lifebuoy" sub="The Lexisora technical team replies within the SLA for your plan">New support request</RcDlgTitle>}
          className={RC_DLG}
          fields={requestFields}
          submitLabel="Send"
          onSubmit={async (v) => {
            const r = await supportApi.create(v);
            await qc.invalidateQueries({ queryKey: saasKeys.supportAll });
            toast(`Request ${r.code} opened`);
          }}
          onClose={() => setCreating(false)}
        />
      )}
      {ticketId && <TicketModal id={ticketId} platform={scope === 'all'} onClose={() => setParam('ticket', null)} />}
    </div>
  );
}
