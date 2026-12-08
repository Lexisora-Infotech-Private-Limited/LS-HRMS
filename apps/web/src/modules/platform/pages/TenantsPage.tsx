import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  FREE_SEATS,
  GROWTH_PRICE_PAISE,
  GST_STATE_NAMES,
  ROOT_DOMAIN,
  formatRupees,
  SUPPORT_STATUS_LABELS_PLATFORM,
  formatDate,
  formatINR,
  formatINRCompact,
  supportStatusTone,
  type SupportStatusKey,
  type TenantRowDto,
  type TenantTab,
} from '@lexisora/shared';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Tag } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { DataTable, Pager, type Column } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { download } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { saasKeys, tenantsApi, useTenant, useTenants } from '../api';
import '../platform.css';
import '../tenants-premium.css';

/** em-status colour for a tenant: suspended red, needs-attention amber, free grey, active green. */
function statusClass(r: { status: string; statusTone: string }): string {
  if (/suspend/i.test(r.status) || r.statusTone === 'danger') return 's-deleted';
  if (/free/i.test(r.status)) return 's-exited';
  if (r.statusTone === 'outline') return 's-notice';
  if (r.statusTone === 'accent') return 's-active';
  return 's-other';
}

const STATE_OPTIONS = Object.entries(GST_STATE_NAMES).map(([value, label]) => ({ value, label }));

/** Paid plans start above the free seats (same rule as the API's initialQuantity). */
const MIN_PAID_SEATS = FREE_SEATS + 1;
const INVITE_VALID_DAYS = 7;
const INVOICE_DUE_DAYS = 15;

/** Start + 1 or 12 months, the way the API sets currentPeriodEnd (billing.logic addCycle). */
function addMonths(d: Date, months: number): Date {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + months);
  return out;
}

/**
 * Live summary of what "Create tenant" will set up: term (start → renewal, days), users, price and
 * invoice. Mirrors TenantsService.create / BillingService.issueOpeningInvoice; GST is added on the invoice.
 */
function PlanSummary({ v }: { v: Record<string, any> }) {
  const plan = String(v.planCode ?? 'FREE');
  const start = new Date();
  const n = Number(v.seats);
  const seats = plan === 'FREE' ? FREE_SEATS : Math.max(MIN_PAID_SEATS, Number.isFinite(n) && n > 0 ? Math.floor(n) : MIN_PAID_SEATS);
  const rows: { k: string; v: ReactNode }[] = [];
  let title = '';
  if (plan === 'FREE') {
    title = 'Free plan';
    rows.push(
      { k: 'Term', v: `Starts ${formatDate(start)} · no end date, nothing to renew` },
      { k: 'Users', v: `Up to ${FREE_SEATS} users` },
      { k: 'Price', v: `${formatRupees(0)} · no invoice` },
    );
  } else {
    const yearly = plan === 'ENTERPRISE' || v.cycle === 'YEARLY';
    const months = yearly ? 12 : 1;
    const end = addMonths(start, months);
    const days = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    const billed = seats - FREE_SEATS;
    title = plan === 'ENTERPRISE' ? 'Enterprise · 1-year contract' : `Growth · ${yearly ? 'yearly (12 months)' : 'monthly (1 month)'}`;
    rows.push(
      { k: 'Term', v: <>{formatDate(start)} → {formatDate(end)} · <b>{days} days</b>, then renews {yearly ? 'yearly' : 'monthly'}</> },
      { k: 'Users', v: <><b>{seats} seats</b> · {FREE_SEATS} free + {billed} billed</> },
    );
    if (plan === 'GROWTH') {
      const unit = GROWTH_PRICE_PAISE[yearly ? 'YEARLY' : 'MONTHLY'];
      const subtotal = billed * unit * months;
      rows.push(
        { k: 'Price', v: <>{billed} × {formatRupees(unit)}{months > 1 ? ` × ${months} months` : ' × 1 month'} = <b>{formatRupees(subtotal)}</b> + GST</> },
        { k: 'Invoice', v: `Issued today, due in ${INVOICE_DUE_DAYS} days · prices in ₹ for every country` },
      );
    } else {
      rows.push({ k: 'Price', v: 'Custom contract price · no invoice is created here, bill it offline' });
    }
  }
  rows.push({ k: 'Admin login', v: `Invite email, link valid ${INVITE_VALID_DAYS} days · workspace ${v.domain ? `${v.domain}.${ROOT_DOMAIN}` : `<domain>.${ROOT_DOMAIN}`}` });
  return (
    <section className="tn-plansum" aria-live="polite">
      <div className="tn-plansum-head">
        <Icon name="receipt" size={16} />
        <b>Plan summary</b>
        <span>{title}{v.region === 'GB' ? ' · United Kingdom' : ' · India'}</span>
      </div>
      <dl>
        {rows.map((r) => (
          <div key={r.k}>
            <dt>{r.k}</dt>
            <dd>{r.v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Add tenant (wireframe FORMS "tenant"), with the spec's paid-plan reveals. */
const tenantFields: FieldDef[] = [
  { name: 'company', label: 'Company', type: 'text', span: 2, required: true, placeholder: 'Nova Clinics' },
  {
    name: 'region',
    label: 'Country',
    type: 'select',
    required: true,
    options: [
      { value: 'IN', label: 'India' },
      { value: 'GB', label: 'United Kingdom' },
    ],
    hint: 'Currency, time zone, payroll and tax rules. The company admin can change it until the first pay run is finalised.',
  },
  { name: 'domain', label: 'Login domain', type: 'text', required: true, placeholder: 'nova', hint: `Becomes nova.${ROOT_DOMAIN}` },
  {
    name: 'planCode',
    label: 'Plan',
    type: 'select',
    required: true,
    options: [
      { value: 'FREE', label: `Free · up to ${FREE_SEATS} users · no end date` },
      { value: 'GROWTH', label: 'Growth · per user · monthly or yearly' },
      { value: 'ENTERPRISE', label: 'Enterprise · 1-year contract · custom price' },
    ],
  },
  { name: 'adminEmail', label: 'Admin email', type: 'email', span: 2, required: true, placeholder: 'admin@company.com' },
  { name: 'adminName', label: 'Admin name', type: 'text', span: 2, placeholder: 'Optional — taken from the email otherwise' },
  {
    name: 'cycle',
    label: 'Billing cycle',
    type: 'select',
    required: true,
    options: [
      { value: 'YEARLY', label: `Yearly · 12 months · ${formatRupees(GROWTH_PRICE_PAISE.YEARLY)} / user / month` },
      { value: 'MONTHLY', label: `Monthly · 1 month · ${formatRupees(GROWTH_PRICE_PAISE.MONTHLY)} / user / month` },
    ],
    showIf: (v) => v.planCode === 'GROWTH',
  },
  {
    name: 'seats',
    label: 'Seats (users)',
    type: 'number',
    required: true,
    min: MIN_PAID_SEATS,
    placeholder: `e.g. 50 · at least ${MIN_PAID_SEATS}`,
    hint: `Total users, including the first ${FREE_SEATS} free seats`,
    validate: (v) => (v !== '' && v !== null && v !== undefined && (!Number.isInteger(Number(v)) || Number(v) < MIN_PAID_SEATS) ? `Enter at least ${MIN_PAID_SEATS} seats (the first ${FREE_SEATS} are free)` : null),
    showIf: (v) => v.planCode !== 'FREE',
  },
  { name: 'stateCode', label: 'State (place of supply)', type: 'select', required: true, options: STATE_OPTIONS, showIf: (v) => v.planCode !== 'FREE' && v.region !== 'GB' },
  { name: 'gstin', label: 'GSTIN', type: 'text', placeholder: 'Optional', showIf: (v) => v.planCode !== 'FREE' && v.region !== 'GB' },
];

function NotOperator() {
  return (
    <div data-screen-label="Tenants" className="stack rc-page tn-page" style={{ gap: 18 }}>
      <RcHero icon="building" title="Tenants" sub="Client companies on the platform." />
      <RcEmpty icon="lock" title="Platform administrators only">Your workspace’s plan, seats and invoices are under Subscription &amp; billing.</RcEmpty>
    </div>
  );
}

/** Tenant detail: metadata only — never employees, chats, salaries or documents. */
function TenantDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const t = useTenant(id);
  const [confirm, setConfirm] = useState<'suspend' | 'reactivate' | null>(null);
  const [reason, setReason] = useState('');
  const refresh = [saasKeys.tenantsAll];
  const suspend = useAction(() => tenantsApi.suspend(id, reason.trim() || null), { success: (r) => `${r.company} suspended`, invalidate: refresh, onSuccess: () => setConfirm(null) });
  const reactivate = useAction(() => tenantsApi.reactivate(id), { success: (r) => `${r.company} reactivated`, invalidate: refresh, onSuccess: () => setConfirm(null) });
  const grace = useAction(() => tenantsApi.extendGrace(id, 7), { success: 'Grace period extended by 7 days', invalidate: refresh });
  const invite = useAction(() => tenantsApi.resendInvite(id), { success: (r) => r.message, invalidate: refresh });
  const { toast } = useToast();
  const [editingEmail, setEditingEmail] = useState(false);

  const shell = (body: ReactNode) => (
    <Modal className={`${RC_DLG} tn-dlg`} title={<RcDlgTitle icon="building">Tenant</RcDlgTitle>} onClose={onClose} wide>{body}</Modal>
  );
  if (t.isLoading) return shell(<Loading />);
  if (t.error || !t.data) return shell(<ErrorBlock error={t.error} retry={() => void t.refetch()} />);
  const d = t.data;
  const suspended = d.status === 'Suspended';
  const pastDue = d.subscription && ['PAST_DUE', 'READ_ONLY'].includes(d.subscription.status);
  const invited = d.adminContacts.some((a) => a.status === 'INVITED');
  const paid = d.planCode === 'GROWTH' || d.planCode === 'ENTERPRISE';
  const pct = paid && d.quantity > 0 ? Math.min(100, Math.round((d.seatsUsed / d.quantity) * 100)) : 0;
  const kv = (icon: IconName, label: string, value: ReactNode) => (
    <div className="tn-kv">
      <span className="tn-kv-l"><Icon name={icon} size={13} />{label}</span>
      <span className="tn-kv-v">{value}</span>
    </div>
  );

  return (
    <Modal
      wide
      className={`${RC_DLG} tn-dlg`}
      title={
        <RcDlgTitle icon="building" sub={d.domain}>
          <span className="tn-dlg-name">
            {d.company} <span className={`em-status ${statusClass(d)}`}><i />{d.status}</span>
          </span>
        </RcDlgTitle>
      }
      onClose={onClose}
      actions={
        <>
          {invited && <button className="btn btn-secondary" onClick={() => setEditingEmail(true)}><Icon name="pen" size={14} />Change admin email</button>}
          {invited && <button className="btn btn-secondary" disabled={invite.isPending} onClick={() => invite.mutate(undefined)}><Icon name="send" size={14} />Resend admin invite</button>}
          {pastDue && !suspended && <button className="btn btn-secondary" disabled={grace.isPending} onClick={() => grace.mutate(undefined)}><Icon name="hourglass" size={14} />Extend grace +7 days</button>}
          {!d.isOperator && (suspended || d.subscription?.status === 'READ_ONLY') && <button className="btn btn-primary" onClick={() => setConfirm('reactivate')}><Icon name="refresh" size={14} />Reactivate</button>}
          {!d.isOperator && !suspended && <button className="btn btn-danger" onClick={() => setConfirm('suspend')}><Icon name="power" size={14} />Suspend</button>}
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </>
      }
    >
      <div className="dialog-body tn-detail">
        <div className="tn-strip">
          <div className="tn-strip-cell">
            <span className="tn-strip-l">Plan</span>
            <span className={`tn-plan p-${d.isOperator ? 'internal' : d.planCode.toLowerCase()}`}>{d.planLabel}</span>
          </div>
          <div className="tn-strip-cell">
            <span className="tn-strip-l">Seats</span>
            <b className="tnum">{d.seatsUsed}{paid && <small> / {d.quantity}</small>}</b>
            {paid && <span className="tn-seatbar" aria-hidden="true"><span style={{ width: `${Math.max(pct, 3)}%` }} /></span>}
          </div>
          <div className="tn-strip-cell">
            <span className="tn-strip-l">Active users</span>
            <b className="tnum">{d.activeUsers}</b>
          </div>
          <div className="tn-strip-cell">
            <span className="tn-strip-l">Renewal</span>
            <b>{d.renewal}</b>
          </div>
        </div>

        <div className="tn-grid">
          <section className="tn-card">
            <h4><Icon name="globe" size={14} />Workspace</h4>
            {kv('link', 'Domain', <span className="tn-domain">{d.domain}</span>)}
            {kv('users', 'Seats', `${d.seatsUsed} in use${paid ? ` of ${d.quantity} purchased` : ''}`)}
            {kv('calendar', 'Customer since', formatDate(d.customerSince))}
            {kv('mapPin', 'State', d.stateName ?? '—')}
          </section>
          <section className="tn-card">
            <h4><Icon name="creditCard" size={14} />Subscription</h4>
            {kv('wallet', 'Status', d.isOperator ? 'Operator workspace · not billed' : d.subscription ? `${d.subscription.status.replace(/_/g, ' ').toLowerCase()} · ${d.subscription.collection === 'OFFLINE_INVOICE' ? 'offline invoice' : 'gateway'}` : '—')}
            {kv('calendarCheck', 'Renewal', d.renewal)}
            {d.subscription?.graceEndsAt && kv('hourglass', 'Grace ends', formatDate(d.subscription.graceEndsAt))}
            {kv('user', 'Admin', d.adminContacts.map((a) => `${a.email}${a.status === 'INVITED' ? ' (invited)' : ''}`).join(', ') || '—')}
          </section>
        </div>

        <section className="tn-card">
          <h4><Icon name="receipt" size={14} />Invoices<span className="tn-count tnum">{d.invoices.length}</span></h4>
          {d.invoices.length === 0 ? (
            <div className="tn-none">No invoices.</div>
          ) : (
            d.invoices.map((i) => (
              <div key={i.id} className="tn-row">
                <span className="tn-code">{i.number}</span>
                <span className="tn-row-main">{i.description}<small>{formatDate(i.issueDate)}</small></span>
                <span className="tn-amt tnum">{formatINR(i.totalPaise)}</span>
                <span className={`em-status ${i.status === 'PAID' ? 's-active' : i.status === 'OVERDUE' ? 's-deleted' : 's-notice'}`}><i />{i.status === 'ISSUED' ? 'Due' : i.status.charAt(0) + i.status.slice(1).toLowerCase()}</span>
                <button className="tn-pdf" onClick={() => void download(`/tenants/${id}/invoices/${i.id}/pdf`, `${(i.number ?? i.id).replace(/\//g, '-')}.pdf`)}><Icon name="download" size={13} />PDF</button>
              </div>
            ))
          )}
        </section>

        <div className="tn-grid">
          <section className="tn-card">
            <h4><Icon name="lifebuoy" size={14} />Support requests<span className="tn-count tnum">{d.tickets.length}</span></h4>
            {d.tickets.length === 0 && <div className="tn-none">None.</div>}
            {d.tickets.map((k) => (
              <div key={k.id} className="tn-row">
                <span className="tn-code">{k.code}</span>
                <span className="tn-row-main">{k.subject}</span>
                <Tag tone={supportStatusTone(k.status)}>{SUPPORT_STATUS_LABELS_PLATFORM[k.status as SupportStatusKey] ?? k.status}</Tag>
              </div>
            ))}
          </section>
          <section className="tn-card">
            <h4><Icon name="history" size={14} />Platform audit</h4>
            {d.platformAudit.length === 0 && <div className="tn-none">No platform actions yet.</div>}
            <ol className="tn-tl">
              {d.platformAudit.slice(0, 8).map((a) => (
                <li key={a.id}>
                  <span>{a.summary}</span>
                  <small>{a.actorName} · {formatDate(a.createdAt)}</small>
                </li>
              ))}
            </ol>
          </section>
        </div>
        <div className="tn-guard">
          <Icon name="lock" size={14} />
          <span>Lexisora sees metadata only: no employees, chats, salaries or documents of this workspace (enforced by the platform’s restricted reader).</span>
        </div>
      </div>

      {editingEmail && (
        <FormModal
          className={`${RC_DLG} tn-dlg`}
          title={<RcDlgTitle icon="user" sub={d.company}>Change admin email</RcDlgTitle>}
          fields={[{ name: 'email', label: 'New admin email', type: 'email', span: 2, required: true, placeholder: 'admin@company.com' }]}
          initial={{ email: d.adminContacts.find((a) => a.status === 'INVITED')?.email ?? '' }}
          submitLabel="Change & send invite"
          intro="Only while the invite is pending. The old invite link stops working and a new one goes to this address."
          onSubmit={async (v) => {
            const r = await tenantsApi.changeAdminEmail(id, String(v.email ?? ''));
            await qc.invalidateQueries({ queryKey: saasKeys.tenantsAll });
            toast(r.message);
          }}
          onClose={() => setEditingEmail(false)}
        />
      )}
      {confirm === 'suspend' && (
        <ConfirmDialog
          title={`Suspend ${d.company}?`}
          danger
          confirmLabel="Suspend"
          busy={suspend.isPending}
          body={
            <div className="stack" style={{ gap: 8 }}>
              <span>Everyone at {d.domain} is signed out and can’t sign in until you reactivate the workspace. Their data is kept. The admins are emailed.</span>
              <input className="input" placeholder="Reason (shown to the tenant)" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          }
          onConfirm={() => suspend.mutate(undefined)}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm === 'reactivate' && (
        <ConfirmDialog
          title={`Reactivate ${d.company}?`}
          body="Sign-ins work again straight away. If an invoice is overdue the workspace returns to Payment due with a 7-day grace period."
          confirmLabel="Reactivate"
          busy={reactivate.isPending}
          onConfirm={() => {
            reactivate.mutate(undefined);
            void qc.invalidateQueries({ queryKey: saasKeys.tenant(id) });
          }}
          onClose={() => setConfirm(null)}
        />
      )}
    </Modal>
  );
}

function TenantsScreen() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<TenantTab>('all');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = useTenants({ tab, q: q || undefined, page });
  const k = list.data?.kpis;
  const counts = list.data?.counts;

  const columns: Column<TenantRowDto>[] = [
    {
      key: 'company',
      header: 'Company',
      render: (r) => (
        <span className="tn-co">
          <RcAvatar name={r.company} size={38} />
          <span className="tn-co-text">
            <b>{r.company}</b>
            {r.isOperator ? <span className="tn-op"><Icon name="shield" size={11} />Operator</span> : <span className="tn-co-sub">Customer workspace</span>}
          </span>
        </span>
      ),
    },
    { key: 'domain', header: 'Domain', render: (r) => <span className="tn-domain"><Icon name="globe" size={12} />{r.domain}</span> },
    { key: 'plan', header: 'Plan', render: (r) => <span className={`tn-plan p-${r.isOperator ? 'internal' : r.planCode.toLowerCase()}`}>{r.planLabel}</span> },
    {
      key: 'seats',
      header: 'Seats',
      num: true,
      render: (r) => {
        const paid = r.planCode === 'GROWTH' || r.planCode === 'ENTERPRISE';
        const pct = paid && r.quantity > 0 ? Math.min(100, Math.round((r.seatsUsed / r.quantity) * 100)) : 0;
        return (
          <span className="tn-seats" title={paid ? `${r.seatsUsed} of ${r.quantity} seats in use` : `${r.seatsUsed} users`}>
            <b className="tnum">{r.seats}</b>
            {paid && (
              <>
                <span className="tn-seatbar" aria-hidden="true"><span style={{ width: `${Math.max(pct, 3)}%` }} /></span>
                <span className="tn-seat-sub tnum">{r.seatsUsed} in use</span>
              </>
            )}
          </span>
        );
      },
    },
    { key: 'renewal', header: 'Renewal', render: (r) => (r.renewal && r.renewal !== '—' ? <span className="tn-renew"><Icon name="calendar" size={12} />{r.renewal}</span> : <span className="tn-dash">—</span>) },
    { key: 'status', header: 'Status', render: (r) => <span className={`em-status ${statusClass(r)}`}><i />{r.status}</span> },
    { key: 'go', header: '', render: () => <span className="em-go tn-go" aria-hidden="true"><Icon name="chevronRight" size={15} /></span> },
  ];
  const paidN = counts?.paid ?? 0;
  const freeN = counts?.free ?? 0;
  const attnN = counts?.attention ?? 0;
  const delta = (n: number) => `${n >= 0 ? '+' : ''}${n}`;

  return (
    <div data-screen-label="Tenants" className="stack rc-page tn-page" style={{ gap: 18 }}>
      <RcHero
        icon="building"
        title="Tenants"
        sub="Client companies on the platform. Each has isolated data and its own login domain (Enterprise: dedicated database)."
        actions={
          <button className="btn rc-btn-glow" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} />
            Add tenant
          </button>
        }
        aside={
          <div className="rc-pipe">
            <div className="rc-figs">
              <RcFigure value={k ? k.tenants : '—'} label="Tenants" icon="building" tone="blue" />
              <RcFigure value={k ? k.seatsBilled.toLocaleString('en-IN') : '—'} label="Seats billed" icon="users" tone="violet" />
              <RcFigure value={k ? formatINRCompact(k.mrrPaise) : '—'} label="MRR" icon="trendingUp" tone="green" />
            </div>
            {k && (
              <div className="tn-deltas">
                <span>{k.freeTier} on free tier</span>
                <span className={k.seatsDelta >= 0 ? 'up' : 'down'}>{delta(k.seatsDelta)} seats this month</span>
                <span className={k.mrrDeltaPct === null ? '' : k.mrrDeltaPct >= 0 ? 'up' : 'down'}>{k.mrrDeltaPct === null ? 'MRR excl. GST' : `${delta(k.mrrDeltaPct)}% MRR vs 30 days ago`}</span>
              </div>
            )}
            {paidN + freeN + attnN > 0 && (
              <div className="rc-funnel" aria-hidden="true">
                {paidN > 0 && <span className="rc-funnel-seg t-green" style={{ flex: paidN }} />}
                {freeN > 0 && <span className="rc-funnel-seg t-slate" style={{ flex: freeN }} />}
                {attnN > 0 && <span className="rc-funnel-seg t-amber" style={{ flex: attnN }} />}
              </div>
            )}
          </div>
        }
      />
      {list.error && <ErrorBlock error={list.error} retry={() => void list.refetch()} />}
      <div className="tn-bar">
        <RcSeg<TenantTab>
          label="Tenant filter"
          options={[
            { value: 'all', label: 'All', icon: 'layers', count: counts?.all ?? 0 },
            { value: 'paid', label: 'Paid', icon: 'creditCard', count: paidN },
            { value: 'free', label: 'Free', icon: 'gift', count: freeN },
            { value: 'attention', label: 'Attention', icon: 'alert', count: attnN },
          ]}
          value={tab}
          onChange={(v) => {
            setTab(v);
            setPage(1);
          }}
        />
        <label className="tn-search">
          <Icon name="search" size={15} />
          <input placeholder="Search company or domain" aria-label="Search tenants" value={text} onChange={(e) => setText(e.target.value)} />
          {text && <button type="button" aria-label="Clear search" onClick={() => setText('')}><Icon name="x" size={13} /></button>}
        </label>
      </div>
      {list.data && !list.data.items.length && !list.isLoading ? (
        <RcEmpty icon="building" title="No tenants match">{q ? 'Try a different company or domain.' : 'Nothing in this view yet.'}</RcEmpty>
      ) : (
        <div className={`rc-table em-table tn-table${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(r) => r.id}
            loading={list.isLoading}
            onRowClick={(r) => setOpenId(r.id)}
            empty="No tenants match."
            footer={list.data && list.data.total > list.data.pageSize ? <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /> : undefined}
          />
        </div>
      )}

      {adding && (
        <FormModal
          className={`${RC_DLG} tn-dlg`}
          title={<RcDlgTitle icon="building" sub="New workspace, roles, subscription and admin login">Add tenant</RcDlgTitle>}
          fields={tenantFields}
          submitLabel="Create tenant"
          intro="Creates the workspace with the 5 standard roles, its subscription and an admin login. The admin gets an invite email to set a password."
          footer={(v) => <PlanSummary v={v} />}
          onSubmit={async (v) => {
            await tenantsApi.create(v);
            await qc.invalidateQueries({ queryKey: saasKeys.tenantsAll });
            toast('Tenant provisioned');
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {openId && <TenantDetail id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** Tenants (wireframe GEN "tenants") — Lexisora platform administrators only. */
export default function TenantsPage() {
  const me = useMe();
  if (!me.isPlatformAdmin) return <NotOperator />;
  return <TenantsScreen />;
}
