import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  formatBizMinutes,
  HELPDESK_PRIORITY_LABEL,
  HELPDESK_STATUS_LABEL,
  type HelpdeskSettings,
  type HelpdeskTicketStatus,
  type TicketDetail,
  type TicketRow,
  type TicketTab,
} from '@lexisora/shared';
import { fileUrl, uploadFile } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { AvatarStack, DialogTitle, Facts, HealthPill, Person, PillTabs, SearchBox, SectionHead, StatTiles, WorkHero, type StatItem } from '@/components/premium';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { DataTable, Pager } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { ago, dayMonthTime, fileSize, wpApi, wpKeys } from '../api';
import '../workplace.css';
import './helpdesk.css';

type PageTab = TicketTab | 'settings';
const PAGE_SIZE = 25;
const statusLabel = (s: string) => HELPDESK_STATUS_LABEL[s as HelpdeskTicketStatus] ?? s;
const prioLabel = (p: string) => HELPDESK_PRIORITY_LABEL[p as keyof typeof HELPDESK_PRIORITY_LABEL] ?? p;

// ── Visual language: one colour per status / priority / SLA state ─────────

const STATUS_COLOR: Record<string, string> = {
  OPEN: '#2563eb',
  IN_PROGRESS: '#7c3aed',
  WAITING: '#d97706',
  RESOLVED: '#16a34a',
  CLOSED: '#64748b',
  CANCELLED: '#94a3b8',
};
const PRIO_COLOR: Record<string, string> = { HIGH: '#dc2626', MEDIUM: '#d97706', LOW: '#64748b' };
const tintVar = (name: string, color: string) => ({ [name]: color }) as CSSProperties;

type SlaKind = 'ok' | 'risk' | 'bad' | 'met';
const rowSla = (r: TicketRow): SlaKind =>
  r.slaLabel.startsWith('Breached') || r.slaLabel === 'Response overdue' ? 'bad' : r.slaState === 'AT_RISK' ? 'risk' : r.slaState === 'MET' ? 'met' : 'ok';
const detailSla = (t: TicketDetail): SlaKind => (t.slaState === 'BREACHED' ? 'bad' : t.slaState === 'AT_RISK' ? 'risk' : t.slaState === 'MET' ? 'met' : 'ok');
const SLA_ICON: Record<SlaKind, IconName> = { ok: 'clock', risk: 'hourglass', bad: 'alert', met: 'checkCircle' };

/** A friendly icon for a category, guessed from its name. */
function catIcon(name: string): IconName {
  const n = name.toLowerCase();
  if (/payroll|salary|pay|reimburse|expense/.test(n)) return 'wallet';
  if (/laptop|hardware|device|it\b|it |software|system|email/.test(n)) return 'laptop';
  if (/access|password|login|account|vpn/.test(n)) return 'key';
  if (/hr|leave|people|policy|benefit/.test(n)) return 'users';
  if (/facilit|admin|office|seat|desk|building/.test(n)) return 'building';
  if (/network|wifi|internet/.test(n)) return 'globe';
  return 'lifebuoy';
}

function StatusPill({ status }: { status: string }) {
  return (
    <span className="wk-pill hd2-status" style={tintVar('--pc', STATUS_COLOR[status] ?? '#64748b')}>
      <span className="wk-pill-dot" />
      {statusLabel(status)}
    </span>
  );
}

function PrioChip({ priority }: { priority: string }) {
  return (
    <span className={`hd2-prio p-${priority.toLowerCase()}`} style={tintVar('--pp', PRIO_COLOR[priority] ?? '#64748b')}>
      <Icon name="flag" size={12} />
      {prioLabel(priority)}
    </span>
  );
}

function SlaChip({ kind, children }: { kind: SlaKind; children: ReactNode }) {
  return (
    <span className={`hd2-sla k-${kind}`}>
      <Icon name={SLA_ICON[kind]} size={13} />
      <span>{children}</span>
    </span>
  );
}

/** Helpdesk — GEN.helpdesk + FORMS.ticket (spec §6). */
export default function HelpdeskPage() {
  const can = useCan();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as PageTab) || 'mine';
  const ticketId = params.get('ticket');
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState({ status: '', categoryId: '', priority: '', sla: '', q: '' });
  // Deep link from other screens: /helpdesk?raise=1&category=Payroll&subject=… opens a prefilled form.
  const [raise, setRaise] = useState(params.get('raise') === '1');
  const prefill = { category: params.get('category'), subject: params.get('subject') };
  const meta = useQuery({ queryKey: wpKeys.helpdeskMeta, queryFn: wpApi.helpdeskMeta });
  const canWork = !!meta.data?.canWork;
  const canAdmin = !!meta.data?.canAdmin;
  const canRaise = can('helpdesk.use');

  const listTab: TicketTab = tab === 'settings' ? 'mine' : tab;
  const q = { tab: listTab, page, pageSize: PAGE_SIZE, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) };
  const list = useQuery({ queryKey: wpKeys.ticketList(q), queryFn: () => wpApi.tickets(q), enabled: tab !== 'settings' });
  const counts = list.data?.counts;
  const rows = list.data?.items;

  useEffect(() => onRealtime('ticket:updated', () => void qc.invalidateQueries({ queryKey: wpKeys.helpdesk })), [qc]);

  const set = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
      return n;
    });
  const setTab = (t: PageTab) => {
    setPage(1);
    set({ tab: t, ticket: null });
  };
  const setFilter = (k: keyof typeof filters, v: string) => {
    setPage(1);
    setFilters((f) => ({ ...f, [k]: v }));
  };
  const anyFilter = Object.values(filters).some(Boolean);
  const clearFilters = () => {
    setPage(1);
    setFilters({ status: '', categoryId: '', priority: '', sla: '', q: '' });
  };

  const showEsc = canAdmin || (counts?.escalations ?? 0) > 0 || tab === 'escalations';
  const tabs: { value: PageTab; label: string; icon: IconName; count?: number | null }[] = [
    { value: 'mine', label: 'My tickets', icon: 'lifebuoy', count: counts?.mine ?? null },
    ...(canWork ? [{ value: 'assigned' as const, label: 'Assigned to me', icon: 'user' as IconName, count: counts?.assigned ?? null }] : []),
    ...(canWork ? [{ value: 'all' as const, label: 'All tickets', icon: 'layers' as IconName, count: counts?.all ?? null }] : []),
    ...(showEsc ? [{ value: 'escalations' as const, label: 'Escalations', icon: 'alert' as IconName, count: counts?.escalations ?? null }] : []),
    ...(canAdmin ? [{ value: 'settings' as const, label: 'Settings', icon: 'settings' as IconName }] : []),
  ];

  const watch = (rows ?? []).filter((r) => {
    const k = rowSla(r);
    return (k === 'bad' || k === 'risk') && r.status !== 'RESOLVED' && r.status !== 'CLOSED' && r.status !== 'CANCELLED';
  }).length;
  const stats: StatItem[] = counts
    ? [
        { icon: 'lifebuoy', tone: 'blue', label: 'My tickets', value: counts.mine, sub: 'Raised by you' },
        ...(canWork ? [{ icon: 'user' as IconName, tone: 'violet' as const, label: 'Assigned to me', value: counts.assigned, sub: counts.assigned ? 'In your queue' : 'Queue is clear' }] : []),
        ...(canWork ? [{ icon: 'layers' as IconName, tone: 'slate' as const, label: 'All tickets', value: counts.all, sub: 'Across the desk' }] : []),
        ...(showEsc ? [{ icon: 'alert' as IconName, tone: counts.escalations ? ('amber' as const) : ('green' as const), label: 'Escalations', value: counts.escalations, sub: counts.escalations ? 'Need a lead’s attention' : 'Nothing escalated' }] : []),
        { icon: 'hourglass', tone: watch ? 'amber' : 'green', label: 'SLA watch', value: watch, sub: watch ? 'Breached or at risk in this list' : 'Everything on track here' },
      ]
    : [];

  const tabTitle: Record<TicketTab, string> = { mine: 'My tickets', assigned: 'Assigned to me', all: 'All tickets', escalations: 'Escalated tickets' };
  const statusChips: { value: string; label: string; color?: string }[] = [
    { value: '', label: 'All' },
    { value: 'open', label: 'Open (any)', color: '#0ea5e9' },
    ...Object.entries(HELPDESK_STATUS_LABEL).map(([k, v]) => ({ value: k, label: v, color: STATUS_COLOR[k] })),
  ];

  return (
    <div data-screen-label="Helpdesk" className="stack hd2" style={{ gap: 20 }}>
      <WorkHero
        icon="lifebuoy"
        title="Helpdesk"
        sub="Raise IT, payroll or HR tickets and follow them to resolution — every ticket runs on a business-hours SLA."
        kicker={
          <>
            <Icon name="shield" size={13} />
            Support desk · tracked to resolution
          </>
        }
        actions={
          canRaise ? (
            <button className="btn btn-primary" onClick={() => setRaise(true)}>
              <Icon name="plus" size={16} />
              Raise ticket
            </button>
          ) : undefined
        }
      />

      {tab !== 'settings' && stats.length > 0 && <StatTiles items={stats} />}

      <PillTabs<PageTab> label="Helpdesk" tabs={tabs} value={tab} onChange={setTab} />

      {tab !== 'settings' && (
        <div className="pcard wk-list-card">
          <SectionHead
            icon={tab === 'escalations' ? 'alert' : tab === 'assigned' ? 'user' : tab === 'all' ? 'layers' : 'lifebuoy'}
            title={tabTitle[listTab]}
            count={list.data ? list.data.total : undefined}
            end={
              anyFilter ? (
                <button className="btn btn-ghost btn-sm" onClick={clearFilters}>
                  <Icon name="x" size={14} />
                  Clear filters
                </button>
              ) : undefined
            }
          />

          <div className="hd2-filters">
            <div className="hd2-chips" role="group" aria-label="Status">
              {statusChips.map((c) => (
                <button
                  key={c.value || 'all'}
                  type="button"
                  className={`hd2-chip${filters.status === c.value ? ' on' : ''}`}
                  style={c.color ? tintVar('--cc', c.color) : undefined}
                  aria-pressed={filters.status === c.value}
                  onClick={() => setFilter('status', c.value)}
                >
                  {c.color && <span className="hd2-chip-dot" aria-hidden="true" />}
                  {c.label}
                </button>
              ))}
            </div>
            <div className="hd2-filter-row">
              <label className="hd2-select">
                <Icon name="tag" size={14} />
                <select className="input" aria-label="Category" value={filters.categoryId} onChange={(e) => setFilter('categoryId', e.target.value)}>
                  <option value="">All categories</option>
                  {(meta.data?.categories ?? []).map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="hd2-select">
                <Icon name="flag" size={14} />
                <select className="input" aria-label="Priority" value={filters.priority} onChange={(e) => setFilter('priority', e.target.value)}>
                  <option value="">All priorities</option>
                  <option value="HIGH">High</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="LOW">Low</option>
                </select>
              </label>
              <label className="hd2-select">
                <Icon name="clock" size={14} />
                <select className="input" aria-label="SLA" value={filters.sla} onChange={(e) => setFilter('sla', e.target.value)}>
                  <option value="">Any SLA</option>
                  <option value="ON_TRACK">On track</option>
                  <option value="AT_RISK">At risk</option>
                  <option value="BREACHED">Breached</option>
                  <option value="MET">Met</option>
                </select>
              </label>
              <SearchBox value={filters.q} onChange={(v) => setFilter('q', v)} placeholder="Search HD-1042 or subject" />
            </div>
          </div>

          {list.error && <ErrorBlock error={list.error} retry={() => void list.refetch()} />}
          {list.isLoading && <Loading />}

          {rows && !rows.length && (
            <div className="hd2-empty">
              <span className="hd2-empty-ic" aria-hidden="true">
                <Icon name={anyFilter ? 'search' : tab === 'escalations' ? 'checkCircle' : 'lifebuoy'} size={26} />
              </span>
              <b>{anyFilter ? 'No tickets match these filters' : tab === 'mine' ? 'You haven’t raised any tickets' : tab === 'escalations' ? 'No escalated tickets' : tab === 'assigned' ? 'Nothing assigned to you' : 'No tickets here'}</b>
              <span>
                {anyFilter
                  ? 'Try another status, category or search.'
                  : tab === 'mine'
                    ? 'Use “Raise ticket” for IT, payroll or HR help — the desk replies within the SLA.'
                    : tab === 'escalations'
                      ? 'Tickets that breach their SLA or are escalated by hand show up here.'
                      : 'New tickets appear here as soon as they are raised.'}
              </span>
              {anyFilter ? (
                <button className="btn btn-secondary btn-sm" onClick={clearFilters}>
                  <Icon name="x" size={14} />
                  Clear filters
                </button>
              ) : (
                tab === 'mine' &&
                canRaise && (
                  <button className="btn btn-primary btn-sm" onClick={() => setRaise(true)}>
                    <Icon name="plus" size={14} />
                    Raise ticket
                  </button>
                )
              )}
            </div>
          )}

          {rows && rows.length > 0 && (
            <div className="hd2-ledger">
              <div className="hd2-ledger-h" aria-hidden="true">
                <span>Ticket</span>
                <span>Status</span>
                <span>SLA</span>
                <span>Updated</span>
                <span />
              </div>
              {rows.map((r) => (
                <TicketLine key={r.id} r={r} showRequester={tab !== 'mine'} onOpen={() => set({ ticket: r.id })} />
              ))}
            </div>
          )}
          {list.data && list.data.total > PAGE_SIZE && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />}
        </div>
      )}
      {tab === 'settings' && canAdmin && <SettingsTab />}

      {ticketId && <TicketDrawer id={ticketId} onClose={() => set({ ticket: null })} />}
      {raise && meta.data && (
        <RaiseTicketForm
          categories={meta.data.categories}
          sla={meta.data.sla}
          prefill={prefill}
          onClose={() => {
            setRaise(false);
            if (params.get('raise')) set({ raise: null, category: null, subject: null });
          }}
          onCreated={(t) => {
            setPage(1);
            set({ tab: 'mine', ticket: t.id, raise: null, category: null, subject: null });
          }}
        />
      )}
    </div>
  );
}

/** One ticket as a ledger row: priority rail, code + subject + meta, status, SLA, updated, go. */
function TicketLine({ r, showRequester, onOpen }: { r: TicketRow; showRequester: boolean; onOpen: () => void }) {
  const sla = rowSla(r);
  const live = r.status !== 'RESOLVED' && r.status !== 'CLOSED' && r.status !== 'CANCELLED';
  return (
    <button type="button" className={`hd2-line${live && sla === 'bad' ? ' is-bad' : ''}`} style={tintVar('--pp', PRIO_COLOR[r.priority] ?? '#64748b')} onClick={onOpen}>
      <span className="hd2-line-main">
        <span className="hd2-line-ic" aria-hidden="true">
          <Icon name={catIcon(r.category)} size={17} />
        </span>
        <span className="hd2-line-text">
          <span className="hd2-line-top">
            <span className="wk-key">{r.code}</span>
            <b>{r.subject}</b>
          </span>
          <span className="hd2-line-meta">
            <PrioChip priority={r.priority} />
            <span>
              <Icon name="tag" size={12} />
              {r.category}
            </span>
            {r.restricted && (
              <span title="Visible only to the requester and the desk">
                <Icon name="lock" size={12} />
                Restricted
              </span>
            )}
            {showRequester && (
              <span>
                <Icon name="user" size={12} />
                {r.requester}
              </span>
            )}
            <span className={r.unassigned ? 'hd2-unassigned' : undefined}>
              <Icon name="users" size={12} />
              {r.assignee}
            </span>
          </span>
        </span>
      </span>
      <span className="hd2-line-status">
        <StatusPill status={r.status} />
      </span>
      <span className="hd2-line-sla">
        <SlaChip kind={sla}>
          {r.slaLabel}
          {r.escalationLevel > 0 && live ? ` · L${r.escalationLevel}` : ''}
        </SlaChip>
      </span>
      <span className="hd2-line-upd">{ago(r.updatedAt)}</span>
      <span className="hd2-go" aria-hidden="true">
        <Icon name="arrowRight" size={15} />
      </span>
    </button>
  );
}

function RaiseTicketForm({
  categories,
  sla,
  prefill,
  onClose,
  onCreated,
}: {
  categories: { value: string; label: string; group: string; restricted: boolean }[];
  sla: { priority: string; firstResponseMins: number; resolutionMins: number }[];
  prefill: { category: string | null; subject: string | null };
  onClose: () => void;
  onCreated: (t: TicketDetail) => void;
}) {
  const preCategory = prefill.category ? categories.find((c) => c.label.toLowerCase() === prefill.category!.toLowerCase())?.value : undefined;
  const raise = useAction((v: Record<string, any>) => wpApi.raiseTicket({ categoryId: v.category, priority: v.priority, subject: v.subject, description: v.description, attachmentFileIds: v.attachment ? [v.attachment] : [] }), {
    success: (t) => `Ticket ${t.code} created`,
    invalidate: [wpKeys.helpdesk],
    onSuccess: (t) => onCreated(t),
  });
  const slaHint = (p: string) => {
    const s = sla.find((x) => x.priority === p);
    return s ? ` — reply in ${formatBizMinutes(s.firstResponseMins)}, fix in ${formatBizMinutes(s.resolutionMins)}` : '';
  };
  const fields: FieldDef[] = [
    {
      name: 'category',
      label: 'Category',
      type: 'select',
      required: true,
      options: categories.map((c) => ({ value: c.value, label: `${c.label}${c.group ? ` · ${c.group}` : ''}${c.restricted ? ' (private)' : ''}` })),
      hint: 'Payroll and HR tickets are visible only to you and the desk.',
    },
    {
      name: 'priority',
      label: 'Priority',
      type: 'select',
      required: true,
      options: [
        { value: 'MEDIUM', label: `Medium${slaHint('MEDIUM')}` },
        { value: 'HIGH', label: `High${slaHint('HIGH')}` },
        { value: 'LOW', label: `Low${slaHint('LOW')}` },
      ],
    },
    { name: 'subject', label: 'Subject', type: 'text', required: true, span: 2, placeholder: 'One line, e.g. “Laptop won’t connect to the VPN”' },
    { name: 'description', label: 'Description', type: 'area', required: true, span: 2, placeholder: 'What happened, since when, and what you have tried' },
    { name: 'attachment', label: 'Attachment', type: 'file', span: 2, category: 'helpdesk', hint: 'Screenshot or document, up to 10 MB' },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="lifebuoy">Raise ticket</DialogTitle>}
      intro={
        <div className="wk-hint">
          <Icon name="clock" size={15} />
          <span>The desk is notified straight away. SLA timers run in business hours (Mon–Fri 09:30–18:30 IST) and pause while the desk waits on you.</span>
        </div>
      }
      fields={fields}
      initial={{ priority: 'MEDIUM', ...(preCategory ? { category: preCategory } : {}), ...(prefill.subject ? { subject: prefill.subject.slice(0, 150) } : {}) }}
      submitLabel="Raise ticket"
      onClose={onClose}
      onSubmit={(v) => raise.mutateAsync(v)}
    />
  );
}

// ── Ticket drawer ──────────────────────────────────────────────────────────

function TicketDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toastError } = useToast();
  const { data: t, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.ticket(id), queryFn: () => wpApi.ticket(id) });
  const [reply, setReply] = useState('');
  const [internal, setInternal] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [dialog, setDialog] = useState<'resolve' | 'cancel' | 'escalate' | null>(null);
  const [note, setNote] = useState('');
  const [hoverStar, setHoverStar] = useState(0);

  useEffect(() => onRealtime<{ id: string }>('ticket:updated', (e) => e.id === id && void refetch()), [id, refetch]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !dialog && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, dialog]);

  const done = (d: TicketDetail) => {
    qc.setQueryData(wpKeys.ticket(id), d);
    void qc.invalidateQueries({ queryKey: [...wpKeys.helpdesk, 'list'] });
  };
  const inv = [[...wpKeys.helpdesk, 'list'], wpKeys.dashboard];
  const update = useAction((b: Parameters<typeof wpApi.updateTicket>[1]) => wpApi.updateTicket(id, b), { success: 'Ticket updated', invalidate: inv, onSuccess: done });
  const resolve = useAction((n: string) => wpApi.resolveTicket(id, n), { success: 'Ticket resolved', invalidate: inv, onSuccess: (d) => (done(d), setDialog(null), setNote('')) });
  const reopen = useAction(() => wpApi.reopenTicket(id), { success: 'Ticket reopened', invalidate: inv, onSuccess: done });
  const cancel = useAction(() => wpApi.cancelTicket(id), { success: 'Ticket cancelled', invalidate: inv, onSuccess: (d) => (done(d), setDialog(null)) });
  const close = useAction(() => wpApi.closeTicket(id), { success: 'Ticket closed', invalidate: inv, onSuccess: done });
  const escalate = useAction((n: string) => wpApi.escalateTicket(id, n || null), { success: 'Ticket escalated', invalidate: inv, onSuccess: (d) => (done(d), setDialog(null), setNote('')) });
  const rate = useAction((s: number) => wpApi.rateTicket(id, s), { success: 'Thanks for the feedback', invalidate: inv, onSuccess: done });

  async function send() {
    if (!reply.trim()) return;
    setSending(true);
    try {
      const fileIds = file ? [(await uploadFile(file, 'helpdesk')).id] : [];
      const d = await wpApi.ticketComment(id, { body: reply.trim(), visibility: internal ? 'INTERNAL' : 'PUBLIC', fileIds });
      done(d);
      setReply('');
      setFile(null);
    } catch (e) {
      toastError(e);
    } finally {
      setSending(false);
    }
  }

  const slaPct = t ? Math.min(100, Math.round((t.elapsedMins / Math.max(1, t.resolutionMins)) * 100)) : 0;
  const sla = t ? detailSla(t) : 'ok';
  const hasActions = !!t && (t.can.resolve || t.can.escalate || t.can.reopen || t.can.close || t.can.cancel);
  const live = !!t && ['OPEN', 'IN_PROGRESS', 'WAITING'].includes(t.status);

  return (
    <div className="wp-drawer-backdrop">
      <aside className="wp-drawer nd hd2-drawer" role="dialog" aria-modal aria-label="Ticket" onMouseDown={(e) => e.stopPropagation()} data-screen-label="Ticket detail">
        {!t && (
          <div className="nd-close-only">
            <button className="nd-close" onClick={onClose} aria-label="Close">
              <Icon name="x" size={16} />
            </button>
          </div>
        )}
        {isLoading && <Loading />}
        {error && (
          <div className="nd-body">
            <ErrorBlock error={error} retry={() => void refetch()} />
          </div>
        )}
        {t && (
          <>
            <header className="nd-hero hd2-hero" style={tintVar('--sc', STATUS_COLOR[t.status] ?? '#64748b')}>
              <div className="nd-hero-top">
                <button type="button" className="hd2-back" onClick={onClose}>
                  <Icon name="arrowLeft" size={15} />
                  <span>Tickets</span>
                </button>
                <span className="nd-scope" aria-hidden="true">
                  <Icon name={catIcon(t.category)} size={22} />
                </span>
                <div className="nd-tags">
                  <span className="wk-key">{t.code}</span>
                  <StatusPill status={t.status} />
                  <PrioChip priority={t.priority} />
                  {t.restricted && (
                    <span className="hd2-tag">
                      <Icon name="lock" size={12} />
                      Restricted
                    </span>
                  )}
                  {t.escalationLevel > 0 && <HealthPill kind="bad">Escalated · L{t.escalationLevel}</HealthPill>}
                </div>
                <button className="nd-close" onClick={onClose} aria-label="Close">
                  <Icon name="x" size={16} />
                </button>
              </div>
              <h2 className="nd-title hd2-title">{t.subject}</h2>
              <div className="nd-meta">
                <span>
                  <Icon name="user" size={13} />
                  {t.requester.name}
                </span>
                <span>
                  <Icon name="tag" size={13} />
                  {t.category}
                </span>
                <span>
                  <Icon name="users" size={13} />
                  {t.group}
                </span>
                <span>
                  <Icon name="calendar" size={13} />
                  Raised {dayMonthTime(t.createdAt)}
                </span>
                {t.reopenCount > 0 && (
                  <span>
                    <Icon name="refresh" size={13} />
                    Reopened {t.reopenCount}×
                  </span>
                )}
              </div>
            </header>

            <div className="nd-body hd2-body">
              {t.can.work ? (
                <section className="hd2-card">
                  <div className="nd-sec-title">
                    <Icon name="settings" size={13} />
                    Triage
                    {update.isPending && <span className="hd2-saving">Saving…</span>}
                  </div>
                  <div className="hd2-triage">
                    <label className="hd2-field">
                      <span>
                        <Icon name="activity" size={13} />
                        Status
                      </span>
                      <select className="input" value={t.status} disabled={update.isPending || !live} onChange={(e) => update.mutate({ status: e.target.value as 'OPEN' | 'IN_PROGRESS' | 'WAITING' })}>
                        {(['OPEN', 'IN_PROGRESS', 'WAITING'] as const).map((s) => (
                          <option key={s} value={s}>
                            {HELPDESK_STATUS_LABEL[s]}
                          </option>
                        ))}
                        {!live && <option value={t.status}>{statusLabel(t.status)}</option>}
                      </select>
                    </label>
                    <label className="hd2-field">
                      <span>
                        <Icon name="flag" size={13} />
                        Priority
                      </span>
                      <select className="input" value={t.priority} disabled={update.isPending} onChange={(e) => update.mutate({ priority: e.target.value as 'HIGH' | 'MEDIUM' | 'LOW' })}>
                        <option value="HIGH">High</option>
                        <option value="MEDIUM">Medium</option>
                        <option value="LOW">Low</option>
                      </select>
                    </label>
                    <label className="hd2-field">
                      <span>
                        <Icon name="user" size={13} />
                        Assignee
                      </span>
                      <select className="input" value={t.assigneeEmployeeId ?? ''} disabled={update.isPending} onChange={(e) => update.mutate({ assigneeEmployeeId: e.target.value || null })}>
                        <option value="">{t.group} (unassigned)</option>
                        {t.assignees.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <CategoryPicker value={t.categoryId} disabled={update.isPending} onChange={(categoryId) => update.mutate({ categoryId })} />
                  </div>
                </section>
              ) : (
                <section className="hd2-card">
                  <Facts
                    rows={[
                      { icon: 'user', label: 'Assignee', value: t.assigneeEmployeeId ? <Person name={t.assignee} size={24} /> : <span className="faint">{t.assignee}</span> },
                      { icon: 'users', label: 'Support group', value: t.group },
                      { icon: 'flag', label: 'Priority', value: <PrioChip priority={t.priority} /> },
                    ]}
                  />
                </section>
              )}

              <section className={`hd2-slacard k-${sla}`}>
                <div className="hd2-slacard-h">
                  <span className="hd2-slacard-ic" aria-hidden="true">
                    <Icon name={SLA_ICON[sla]} size={18} />
                  </span>
                  <div className="hd2-slacard-t">
                    <span className="hd2-slacard-k">SLA · business hours</span>
                    <b>{t.slaLabel}</b>
                  </div>
                  <span className="hd2-slacard-pct tnum">{slaPct}%</span>
                </div>
                <div className="hd2-slabar" role="progressbar" aria-valuenow={slaPct} aria-valuemin={0} aria-valuemax={100} aria-label="SLA time used">
                  <span style={{ width: `${slaPct}%` }} />
                </div>
                <div className="hd2-slacells">
                  <div>
                    <span>First response due</span>
                    <b className="tnum">{dayMonthTime(t.firstResponseDueAt)}</b>
                    {t.firstRespondedAt && (
                      <em>
                        <Icon name="check" size={11} />
                        Responded {dayMonthTime(t.firstRespondedAt)}
                      </em>
                    )}
                  </div>
                  <div>
                    <span>Resolution due</span>
                    <b className="tnum">{dayMonthTime(t.resolutionDueAt)}</b>
                  </div>
                  <div>
                    <span>Elapsed</span>
                    <b className="tnum">
                      {formatBizMinutes(t.elapsedMins)} <small>of {formatBizMinutes(t.resolutionMins)}</small>
                    </b>
                    {(t.pausedMins > 0 || t.paused) && (
                      <em>
                        <Icon name="pause" size={11} />
                        {t.pausedMins ? `Paused ${formatBizMinutes(t.pausedMins)}` : ''}
                        {t.paused ? `${t.pausedMins ? ' · ' : ''}paused while waiting on the requester` : ''}
                      </em>
                    )}
                  </div>
                </div>
                {(t.escalatedTo.length > 0 || t.csat) && (
                  <div className="hd2-slafoot">
                    {t.escalatedTo.length > 0 && (
                      <span>
                        <Icon name="trendingUp" size={13} />
                        Escalated to {t.escalatedTo.join(', ')}
                      </span>
                    )}
                    {t.csat && (
                      <span className="hd2-rated" aria-label={`Rated ${t.csat} of 5`}>
                        Rating{' '}
                        <i>
                          {'★'.repeat(t.csat)}
                          <s>{'★'.repeat(5 - t.csat)}</s>
                        </i>
                      </span>
                    )}
                  </div>
                )}
              </section>

              {t.headerOnly ? (
                <div className="wk-banner">
                  <Icon name="lock" size={16} />
                  <span>
                    This is a restricted {t.category} ticket. As an escalation contact you can follow its status and SLA, but the conversation stays with the requester and the {t.group}.
                  </span>
                </div>
              ) : (
                <>
                  {t.resolutionNote && (
                    <div className="hd2-resolution">
                      <span className="hd2-resolution-ic" aria-hidden="true">
                        <Icon name="checkCircle" size={18} />
                      </span>
                      <div>
                        <b>Resolution{t.resolvedAt ? ` · ${dayMonthTime(t.resolvedAt)}` : ''}</b>
                        <p>{t.resolutionNote}</p>
                      </div>
                    </div>
                  )}

                  <section>
                    <div className="nd-sec-title">
                      <Icon name="fileText" size={13} />
                      Description
                    </div>
                    <div className="nd-message">
                      <div className="hd2-pre">{t.description}</div>
                    </div>
                    {t.attachments.length > 0 && (
                      <div className="nd-files" style={{ marginTop: 10 }}>
                        {t.attachments.map((f) => (
                          <FileCard key={f.fileId} fileId={f.fileId} name={f.name} size={f.size} />
                        ))}
                      </div>
                    )}
                  </section>

                  <section>
                    <div className="nd-sec-title">
                      <Icon name="chat" size={13} />
                      Activity
                      {(t.comments ?? []).length > 0 && <span className="wk-count">{(t.comments ?? []).length}</span>}
                    </div>
                    <div className="hd2-tl">
                      {(t.comments ?? []).map((c) =>
                        c.kind !== 'COMMENT' ? (
                          <div key={c.id} className="hd2-tl-sys">
                            <span className="hd2-tl-dot" aria-hidden="true" />
                            <span className="hd2-tl-sys-text">
                              <b>{c.authorName}</b> {c.body}
                            </span>
                            <span className="hd2-tl-time">{dayMonthTime(c.createdAt)}</span>
                          </div>
                        ) : (
                          <div key={c.id} className={`hd2-msg${c.visibility === 'INTERNAL' ? ' internal' : ''}${c.mine ? ' mine' : ''}`}>
                            <span className="hd2-msg-ava" aria-hidden="true">
                              {c.initials}
                            </span>
                            <div className="hd2-msg-bubble">
                              <div className="hd2-msg-h">
                                <b>{c.authorName}</b>
                                <span>{dayMonthTime(c.createdAt)}</span>
                                {c.visibility === 'INTERNAL' && (
                                  <span className="hd2-internal-tag">
                                    <Icon name="lock" size={11} />
                                    Internal note
                                  </span>
                                )}
                              </div>
                              <div className="hd2-pre">{c.body}</div>
                              {c.files.length > 0 && (
                                <div className="hd2-msg-files">
                                  {c.files.map((f) => (
                                    <a key={f.fileId} className="hd2-filechip" href={fileUrl(f.fileId)} target="_blank" rel="noreferrer">
                                      <Icon name="paperclip" size={12} />
                                      <span>{f.name}</span>
                                      <em>{fileSize(f.size)}</em>
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        ),
                      )}
                      {!(t.comments ?? []).length && (
                        <div className="hd2-tl-empty">
                          <Icon name="chat" size={16} />
                          No replies yet{t.can.comment ? ' — start the conversation below.' : '.'}
                        </div>
                      )}
                    </div>
                  </section>

                  {t.can.comment && (
                    <section className={`hd2-composer${internal ? ' internal' : ''}`}>
                      {t.can.internal && (
                        <div className="hd2-mode" role="group" aria-label="Reply type">
                          <button type="button" aria-pressed={!internal} className={!internal ? 'on' : ''} onClick={() => setInternal(false)}>
                            <Icon name="reply" size={14} />
                            Reply to requester
                          </button>
                          <button type="button" aria-pressed={internal} className={internal ? 'on' : ''} onClick={() => setInternal(true)}>
                            <Icon name="lock" size={14} />
                            Internal note
                          </button>
                        </div>
                      )}
                      <textarea
                        className="input"
                        rows={3}
                        placeholder={internal ? 'Internal note — only the support desk sees this' : 'Write a reply…'}
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                            e.preventDefault();
                            if (!sending) void send();
                          }
                        }}
                        maxLength={5000}
                        aria-label={internal ? 'Internal note' : 'Reply'}
                      />
                      <div className="hd2-composer-foot">
                        <div className="hd2-composer-left">
                          {file ? (
                            <span className="hd2-filechip is-picked">
                              <Icon name="paperclip" size={12} />
                              <span>{file.name}</span>
                              <em>{fileSize(file.size)}</em>
                              <button type="button" aria-label="Remove attachment" onClick={() => setFile(null)}>
                                <Icon name="x" size={12} />
                              </button>
                            </span>
                          ) : (
                            <label className="btn btn-ghost btn-sm hd2-attach">
                              <Icon name="paperclip" size={14} />
                              Attach file
                              <input type="file" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                            </label>
                          )}
                          <span className="hd2-kbd-hint">
                            <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to send
                          </span>
                        </div>
                        <button className="btn btn-primary" disabled={sending || !reply.trim()} onClick={() => void send()}>
                          <Icon name={internal ? 'lock' : 'send'} size={15} />
                          {sending ? 'Sending…' : internal ? 'Add note' : 'Send reply'}
                        </button>
                      </div>
                    </section>
                  )}
                </>
              )}

              {t.can.csat && (
                <section className="hd2-csat">
                  <span className="hd2-csat-ic" aria-hidden="true">
                    <Icon name="smile" size={20} />
                  </span>
                  <div className="hd2-csat-text">
                    <b>How did we do?</b>
                    <span>Rate the help you got on {t.code}.</span>
                  </div>
                  <div className="hd2-stars" onMouseLeave={() => setHoverStar(0)}>
                    {[1, 2, 3, 4, 5].map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={s <= hoverStar ? 'on' : ''}
                        disabled={rate.isPending}
                        aria-label={`${s} of 5`}
                        onMouseEnter={() => setHoverStar(s)}
                        onFocus={() => setHoverStar(s)}
                        onBlur={() => setHoverStar(0)}
                        onClick={() => rate.mutate(s)}
                      >
                        <Icon name="star" size={22} />
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>

            {hasActions && (
              <footer className="hd2-actions">
                {t.can.resolve && (
                  <button className="btn btn-primary" onClick={() => setDialog('resolve')}>
                    <Icon name="checkCircle" size={15} />
                    Resolve
                  </button>
                )}
                {t.can.escalate && (
                  <button className="btn btn-secondary" onClick={() => setDialog('escalate')}>
                    <Icon name="trendingUp" size={15} />
                    Escalate
                  </button>
                )}
                {t.can.reopen && (
                  <button className="btn btn-secondary" disabled={reopen.isPending} onClick={() => reopen.mutate(undefined)}>
                    <Icon name="refresh" size={15} />
                    Reopen
                  </button>
                )}
                {t.can.close && (
                  <button className="btn btn-secondary" disabled={close.isPending} onClick={() => close.mutate(undefined)}>
                    <Icon name="check" size={15} />
                    {t.can.work ? 'Close' : 'Confirm fixed · close'}
                  </button>
                )}
                {t.can.cancel && (
                  <button className="btn btn-ghost wk-danger-ghost hd2-actions-end" onClick={() => setDialog('cancel')}>
                    <Icon name="xCircle" size={15} />
                    Cancel ticket
                  </button>
                )}
              </footer>
            )}

            {dialog === 'resolve' && (
              <Modal
                title={<DialogTitle icon="checkCircle">Resolve {t.code}</DialogTitle>}
                onClose={() => setDialog(null)}
                actions={
                  <>
                    <button className="btn btn-secondary" onClick={() => setDialog(null)}>
                      Cancel
                    </button>
                    <button className="btn btn-primary" disabled={note.trim().length < 3 || resolve.isPending} onClick={() => resolve.mutate(note.trim())}>
                      <Icon name="checkCircle" size={15} />
                      Resolve
                    </button>
                  </>
                }
              >
                <div className="stack" style={{ gap: 12 }}>
                  <div className="wk-hint">
                    <Icon name="refresh" size={15} />
                    <span>The requester sees this note and can reopen the ticket within 7 days if it isn’t fixed.</span>
                  </div>
                  <div className="field">
                    <label htmlFor="hd-note">Resolution note</label>
                    <textarea id="hd-note" className="input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done to fix it" />
                  </div>
                </div>
              </Modal>
            )}
            {dialog === 'escalate' && (
              <Modal
                title={<DialogTitle icon="trendingUp">Escalate {t.code}</DialogTitle>}
                onClose={() => setDialog(null)}
                actions={
                  <>
                    <button className="btn btn-secondary" onClick={() => setDialog(null)}>
                      Cancel
                    </button>
                    <button className="btn btn-primary" disabled={escalate.isPending} onClick={() => escalate.mutate(note.trim())}>
                      <Icon name="trendingUp" size={15} />
                      Escalate to level {t.escalationLevel + 1}
                    </button>
                  </>
                }
              >
                <div className="stack" style={{ gap: 12 }}>
                  <div className="hd2-levels">
                    <div className={t.escalationLevel + 1 === 1 ? 'on' : ''}>
                      <b>Level 1</b>
                      <span>Alerts the group lead and the reporting manager</span>
                    </div>
                    <div className={t.escalationLevel + 1 >= 2 ? 'on' : ''}>
                      <b>Level 2</b>
                      <span>Adds HR and Admin</span>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="hd-esc">Note (optional)</label>
                    <textarea id="hd-esc" className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this needs attention now" />
                  </div>
                </div>
              </Modal>
            )}
            {dialog === 'cancel' && (
              <ConfirmDialog
                title={<DialogTitle icon="xCircle">Cancel {t.code}?</DialogTitle>}
                body="The desk stops working on it. You can raise a new ticket any time."
                confirmLabel="Cancel ticket"
                danger
                busy={cancel.isPending}
                onConfirm={() => cancel.mutate(undefined)}
                onClose={() => setDialog(null)}
              />
            )}
          </>
        )}
      </aside>
    </div>
  );
}

function FileCard({ fileId, name, size }: { fileId: string; name: string; size: number }) {
  return (
    <a className="nd-file hd2-file" href={fileUrl(fileId)} target="_blank" rel="noreferrer">
      <span className="hd2-file-ic" aria-hidden="true">
        <Icon name="paperclip" size={18} />
      </span>
      <span className="nd-file-main">
        <span className="nd-file-name">{name}</span>
        <span className="nd-file-size">{fileSize(size)}</span>
      </span>
      <Icon name="external" size={15} className="hd2-file-go" />
    </a>
  );
}

function CategoryPicker({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (v: string) => void }) {
  const meta = useQuery({ queryKey: wpKeys.helpdeskMeta, queryFn: wpApi.helpdeskMeta });
  return (
    <label className="hd2-field">
      <span>
        <Icon name="tag" size={13} />
        Category
      </span>
      <select className="input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {(meta.data?.categories ?? []).map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// ── Settings (helpdesk admin) ──────────────────────────────────────────────

function SettingsTab() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.helpdeskSettings, queryFn: wpApi.helpdeskSettings });
  const lk = useLookups(['employees']);
  const qc = useQueryClient();
  const [group, setGroup] = useState<HelpdeskSettings['groups'][number] | 'new' | null>(null);
  const [cat, setCat] = useState<HelpdeskSettings['categories'][number] | 'new' | null>(null);
  const [sla, setSla] = useState<Record<string, { f: string; r: string }>>({});
  const [days, setDays] = useState('');
  const after = (d: HelpdeskSettings) => {
    qc.setQueryData(wpKeys.helpdeskSettings, d);
    void qc.invalidateQueries({ queryKey: wpKeys.helpdeskMeta });
  };
  const saveSla = useAction((p: { priority: string; f: number; r: number }) => wpApi.saveSla(p.priority, { firstResponseMins: p.f, resolutionMins: p.r }), { success: 'SLA saved', onSuccess: after });
  const saveDays = useAction((n: number) => wpApi.saveAutoClose(n), { success: 'Auto-close saved', onSuccess: after });
  const saveGroup = useAction((v: { id: string | null; body: Parameters<typeof wpApi.saveGroup>[1] }) => wpApi.saveGroup(v.id, v.body), { success: 'Support group saved', onSuccess: after });
  const saveCat = useAction((v: { id: string | null; body: Parameters<typeof wpApi.saveCategory>[1] }) => wpApi.saveCategory(v.id, v.body), { success: 'Category saved', onSuccess: after });
  const people = opts(lk.data, 'employees').map((o) => ({ value: o.value, label: o.label.split(' · ')[0] ?? o.label }));

  if (isLoading) return <Loading />;
  if (error) return <ErrorBlock error={error} retry={() => void refetch()} />;
  if (!data) return null;

  const activeCats = data.categories.filter((c) => c.active).length;
  const activeGroups = data.groups.filter((g) => g.active).length;
  const openTotal = data.groups.reduce((s, g) => s + g.openTickets, 0);

  return (
    <div className="stack" style={{ gap: 20 }}>
      <StatTiles
        items={[
          { icon: 'tag', tone: 'blue', label: 'Categories', value: activeCats, sub: `${data.categories.length - activeCats} inactive · ${data.categories.filter((c) => c.restricted).length} restricted` },
          { icon: 'users', tone: 'violet', label: 'Support groups', value: activeGroups, sub: `${data.groups.filter((g) => g.roundRobin).length} auto-assigning` },
          { icon: 'lifebuoy', tone: openTotal ? 'amber' : 'green', label: 'Open tickets', value: openTotal, sub: 'Across all groups' },
          { icon: 'archive', tone: 'slate', label: 'Auto-close', value: `${data.autoCloseDays} d`, sub: 'After a ticket is resolved' },
        ]}
      />

      <section className="pcard wk-list-card">
        <SectionHead icon="clock" title="SLA by priority" />
        <div className="wk-hint">
          <Icon name="calendar" size={15} />
          <span>Business hours: Mon–Fri 09:30–18:30 IST, excluding mandatory holidays · 1 day = 9 h. Changes apply to new tickets.</span>
        </div>
        <div className="hd2-sla-grid">
          {data.sla.map((s) => {
            const e = sla[s.priority] ?? { f: String(s.firstResponseMins), r: String(s.resolutionMins) };
            const changed = e.f !== String(s.firstResponseMins) || e.r !== String(s.resolutionMins);
            return (
              <div key={s.priority} className={`hd2-sla-tile${changed ? ' is-dirty' : ''}`} style={tintVar('--pp', PRIO_COLOR[s.priority] ?? '#64748b')}>
                <div className="hd2-sla-tile-h">
                  <PrioChip priority={s.priority} />
                  <span className="faint">Resolves in {formatBizMinutes(Number(e.r) || 0)}</span>
                </div>
                <label className="hd2-sla-in">
                  <span>First response</span>
                  <span className="hd2-unit">
                    <input className="input" inputMode="numeric" value={e.f} onChange={(x) => setSla((m) => ({ ...m, [s.priority]: { ...e, f: x.target.value } }))} aria-label={`${prioLabel(s.priority)} first response minutes`} />
                    <em>min</em>
                  </span>
                </label>
                <label className="hd2-sla-in">
                  <span>Resolution</span>
                  <span className="hd2-unit">
                    <input className="input" inputMode="numeric" value={e.r} onChange={(x) => setSla((m) => ({ ...m, [s.priority]: { ...e, r: x.target.value } }))} aria-label={`${prioLabel(s.priority)} resolution minutes`} />
                    <em>min</em>
                  </span>
                </label>
                {changed && (
                  <button className="btn btn-primary btn-sm" disabled={saveSla.isPending} onClick={() => saveSla.mutate({ priority: s.priority, f: Number(e.f), r: Number(e.r) })}>
                    <Icon name="check" size={14} />
                    Save {prioLabel(s.priority).toLowerCase()}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className="hd2-autoclose">
          <span className="hd2-autoclose-ic" aria-hidden="true">
            <Icon name="archive" size={16} />
          </span>
          <span>Close resolved tickets automatically after</span>
          <span className="hd2-unit">
            <input className="input" inputMode="numeric" value={days || String(data.autoCloseDays)} onChange={(e) => setDays(e.target.value)} aria-label="Auto-close days" />
            <em>days</em>
          </span>
          {days && days !== String(data.autoCloseDays) && (
            <button className="btn btn-primary btn-sm" disabled={saveDays.isPending} onClick={() => saveDays.mutate(Number(days))}>
              <Icon name="check" size={14} />
              Save
            </button>
          )}
        </div>
      </section>

      <section className="pcard wk-list-card">
        <SectionHead
          icon="tag"
          title="Categories"
          count={data.categories.length}
          end={
            <button className="btn btn-secondary btn-sm" onClick={() => setCat('new')}>
              <Icon name="plus" size={14} />
              Add category
            </button>
          }
        />
        <div className="ptable wk-ptable">
          <DataTable
            mobileCards
            columns={[
              {
                key: 'n',
                header: 'Category',
                render: (c) => (
                  <span className="hd2-cat">
                    <span className="hd2-cat-ic" aria-hidden="true">
                      <Icon name={catIcon(c.name)} size={15} />
                    </span>
                    <b>{c.name}</b>
                  </span>
                ),
              },
              { key: 'g', header: 'Routes to', render: (c) => c.group },
              {
                key: 'r',
                header: 'Visibility',
                render: (c) =>
                  c.restricted ? (
                    <span className="hd2-tag">
                      <Icon name="lock" size={12} />
                      Restricted
                    </span>
                  ) : (
                    <span className="faint">Requester & desk</span>
                  ),
              },
              { key: 'o', header: 'Open tickets', num: true, render: (c) => <span className="tnum">{c.openTickets}</span> },
              { key: 's', header: 'Status', render: (c) => (c.active ? <HealthPill kind="good">Active</HealthPill> : <HealthPill kind="idle">Inactive</HealthPill>) },
              { key: 'go', header: '', render: () => <span className="wk-row-go"><Icon name="pen" size={14} /></span> },
            ]}
            rows={data.categories}
            rowKey={(c) => c.id}
            onRowClick={(c) => setCat(c)}
            empty="No categories yet — add one so employees can raise tickets."
          />
        </div>
      </section>

      <section className="pcard wk-list-card">
        <SectionHead
          icon="users"
          title="Support groups"
          count={data.groups.length}
          end={
            <button className="btn btn-secondary btn-sm" onClick={() => setGroup('new')}>
              <Icon name="plus" size={14} />
              Add group
            </button>
          }
        />
        <div className="ptable wk-ptable">
          <DataTable
            mobileCards
            columns={[
              { key: 'n', header: 'Group', render: (g) => <b>{g.name}</b> },
              { key: 'l', header: 'Lead', render: (g) => <Person name={g.lead} size={26} /> },
              {
                key: 'm',
                header: 'Members',
                render: (g) =>
                  g.members.length ? (
                    <span className="hd2-members" title={g.members.join(', ')}>
                      <AvatarStack names={g.members} max={4} />
                      <span className="faint">{g.members.length}</span>
                    </span>
                  ) : (
                    <span className="faint">—</span>
                  ),
              },
              {
                key: 'a',
                header: 'Assignment',
                render: (g) =>
                  g.roundRobin ? (
                    <span className="hd2-tag is-accent">
                      <Icon name="refresh" size={12} />
                      Auto · round robin
                    </span>
                  ) : (
                    <span className="hd2-tag">
                      <Icon name="user" size={12} />
                      Manual
                    </span>
                  ),
              },
              { key: 'o', header: 'Open tickets', num: true, render: (g) => <span className="tnum">{g.openTickets}</span> },
              { key: 's', header: 'Status', render: (g) => (g.active ? <HealthPill kind="good">Active</HealthPill> : <HealthPill kind="idle">Inactive</HealthPill>) },
              { key: 'go', header: '', render: () => <span className="wk-row-go"><Icon name="pen" size={14} /></span> },
            ]}
            rows={data.groups}
            rowKey={(g) => g.id}
            onRowClick={(g) => setGroup(g)}
            empty="No support groups yet — add one to route tickets."
          />
        </div>
      </section>

      {cat && (
        <FormModal
          title={<DialogTitle icon="tag">{cat === 'new' ? 'Add category' : `Edit ${cat.name}`}</DialogTitle>}
          intro={
            <div className="wk-hint">
              <Icon name="lock" size={15} />
              <span>New tickets in this category go to the chosen support group. Restricted categories are visible only to the requester and the desk.</span>
            </div>
          }
          fields={[
            { name: 'name', label: 'Name', type: 'text', required: true, span: 2 },
            { name: 'groupId', label: 'Routes to', type: 'select', required: true, options: data.groups.filter((g) => g.active).map((g) => ({ value: g.id, label: g.name })) },
            { name: 'restricted', label: 'Restricted (requester + desk only, e.g. Payroll, HR)', type: 'checkbox' },
            { name: 'active', label: 'Active', type: 'checkbox' },
          ]}
          initial={cat === 'new' ? { active: true } : { name: cat.name, groupId: cat.groupId, restricted: cat.restricted, active: cat.active }}
          submitLabel="Save"
          onClose={() => setCat(null)}
          onSubmit={(v) => saveCat.mutateAsync({ id: cat === 'new' ? null : cat.id, body: { name: v.name, groupId: v.groupId, restricted: !!v.restricted, active: !!v.active } })}
        />
      )}
      {group && lk.data && (
        <FormModal
          title={<DialogTitle icon="users">{group === 'new' ? 'Add support group' : `Edit ${group.name}`}</DialogTitle>}
          intro={
            <div className="wk-hint">
              <Icon name="refresh" size={15} />
              <span>The lead is alerted on level-1 escalations. With auto-assign on, each new ticket goes to the member with the fewest open tickets.</span>
            </div>
          }
          fields={[
            { name: 'name', label: 'Name', type: 'text', required: true, span: 2 },
            { name: 'leadEmployeeId', label: 'Lead', type: 'select', options: people },
            { name: 'memberEmployeeIds', label: 'Members', type: 'multiselect', options: people, span: 2 },
            { name: 'roundRobin', label: 'Auto-assign new tickets (member with the fewest open tickets)', type: 'checkbox', span: 2 },
            { name: 'active', label: 'Active', type: 'checkbox' },
          ]}
          initial={group === 'new' ? { active: true, roundRobin: false, memberEmployeeIds: [] } : { name: group.name, leadEmployeeId: group.leadEmployeeId ?? '', memberEmployeeIds: group.memberEmployeeIds, active: group.active, roundRobin: group.roundRobin }}
          submitLabel="Save"
          onClose={() => setGroup(null)}
          onSubmit={(v) =>
            saveGroup.mutateAsync({ id: group === 'new' ? null : group.id, body: { name: v.name, leadEmployeeId: v.leadEmployeeId || null, memberEmployeeIds: v.memberEmployeeIds ?? [], active: !!v.active, roundRobin: !!v.roundRobin } })
          }
        />
      )}
    </div>
  );
}
