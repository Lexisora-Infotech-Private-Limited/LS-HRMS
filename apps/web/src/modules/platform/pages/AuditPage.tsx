import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { auditChangeRows, istDateKey, type AuditQuery, type AuditResult, type AuditRowDto, activeTimezone } from '@lexisora/shared';
import { ErrorBlock, Modal } from '@/components/ui';
import { DataTable, type Column } from '@/components/table';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { download } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { auditExportPath, useAudit, useAuditFacets } from '../api';
import '../platform.css';
import '../audit-premium.css';

type Tab = AuditQuery['tab'];
type Filters = { tab: Tab; from: string; to: string; actor: string; module: string; result: '' | AuditResult; action: string; entityId: string; page: number };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PAGE_SIZE = 25;

/** "29 Sep, 10:12:04" in IST. */
export function auditWhen(iso: string, withYear = false): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: activeTimezone(), year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${Number(parts.day)} ${MONTHS[Number(parts.month) - 1]}${withYear ? ` ${parts.year}` : ''}, ${hour}:${parts.minute}:${parts.second}`;
}

/** "attendance_policy" → "Attendance policy" (action prefixes are the module keys). */
const moduleLabel = (m: string) => {
  const s = m.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return s === 'rbac' ? 'Roles & access' : s.charAt(0).toUpperCase() + s.slice(1);
};

const RESULT_KIND: Record<AuditResult, string> = { success: 's-active', denied: 's-deleted', failure: 's-notice' };
const RESULT_LABEL: Record<AuditResult, string> = { success: 'Success', denied: 'Denied', failure: 'Failure' };
const RESULT_ICON: Record<AuditResult, IconName> = { success: 'checkCircle', denied: 'xCircle', failure: 'alert' };
const TAB_ICON: Record<Tab, IconName> = { all: 'layers', security: 'shield', access: 'key', platform: 'building' };

/** Icon per module key; matched by substring so "attendance_policy" still finds attendance. */
const MODULE_ICONS: [RegExp, IconName][] = [
  [/auth|login|session/, 'key'],
  [/cctv|camera/, 'video'],
  [/brand|theme/, 'palette'],
  [/rbac|role|permission/, 'shield'],
  [/invoice|purchase|gst|vat|ledger|finance|filing/, 'receipt'],
  [/payroll|salary|payslip/, 'wallet'],
  [/billing|subscription|checkout/, 'creditCard'],
  [/attendance|timesheet|shift/, 'calendarCheck'],
  [/leave|holiday/, 'sun'],
  [/recruit|candidate|interview|job/, 'userPlus'],
  [/employee|people|onboard|profile/, 'users'],
  [/asset/, 'laptop'],
  [/project|task|client/, 'folder'],
  [/tenant|platform|region/, 'building'],
  [/privacy|vault|document/, 'lock'],
  [/support|helpdesk/, 'lifebuoy'],
  [/notice|feed|comms|chat/, 'megaphone'],
  [/alert|notification/, 'bell'],
];
const moduleIcon = (m: string): IconName => MODULE_ICONS.find(([re]) => re.test(m.toLowerCase()))?.[1] ?? 'layers';

/** Verb family of an action ("rbac.permission.update" → change) for the chip colour. */
function verbKind(action: string): 'add' | 'del' | 'chg' | 'view' | 'other' {
  const v = action.toLowerCase();
  if (/(delete|remove|revoke|cancel|deny|disable|reverse|withdraw|end$|logout)/.test(v)) return 'del';
  if (/(create|add|publish|invite|issue|enable|approve|start$|upload|grant)/.test(v)) return 'add';
  if (/(update|edit|change|rename|set|reconnect|move|reset|switch)/.test(v)) return 'chg';
  if (/(login|view|read|export|download|open)/.test(v)) return 'view';
  return 'other';
}

/** Summary with long opaque ids (cuid / uuid / tokens) dimmed so the readable words stand out. */
function SummaryText({ text }: { text: string }) {
  const parts = text.split(/(\b[a-z0-9_-]{18,}\b)/gi);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <span key={i} className="au-id">{p}</span> : p))}
    </>
  );
}

const isSystem = (r: AuditRowDto) => !r.actorUserId && !r.platform;

/** Actor cell: avatar + name; System gets a server tile, Lexisora staff a brand tag. */
function Actor({ r, size = 30 }: { r: AuditRowDto; size?: number }) {
  return (
    <span className="au-actor">
      {isSystem(r) ? (
        <span className="au-sys" style={{ width: size, height: size }} aria-hidden="true"><Icon name="server" size={Math.round(size * 0.5)} /></span>
      ) : (
        <RcAvatar name={r.actorName} size={size} />
      )}
      <span className="au-actor-text">
        <b>{r.actorName}</b>
        {r.platform && <small className="au-plat"><Icon name="sparkle" size={11} />Lexisora</small>}
        {isSystem(r) && <small>Automated</small>}
      </span>
    </span>
  );
}

const ModulePill = ({ m }: { m: string }) => (
  <span className="au-mod" style={{ '--h': hueOf(m) } as CSSProperties}>
    <Icon name={moduleIcon(m)} size={13} />
    {moduleLabel(m)}
  </span>
);
const ActionChip = ({ a }: { a: string }) => <code className={`au-act v-${verbKind(a)}`}>{a}</code>;
const ResultPill = ({ r }: { r: AuditResult }) => (
  <span className={`em-status ${RESULT_KIND[r]}`}><Icon name={RESULT_ICON[r]} size={12} />{RESULT_LABEL[r]}</span>
);

/** Before → after table for entries whose producer recorded the change. */
function AuditChanges({ meta }: { meta: unknown }) {
  const rows = auditChangeRows(meta);
  if (!rows.length) return null;
  return (
    <section className="au-sec">
      <h4><Icon name="refresh" size={14} />Changes</h4>
      <div style={{ overflowX: 'auto' }}>
        <table className="table pf-changes au-changes">
          <thead>
            <tr>
              <th>Field</th>
              <th>Before</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.field}>
                <td><b>{r.field}</b></td>
                <td><span className="au-before">{r.before}</span></td>
                <td><span className="au-after">{r.after}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function defaults(): Filters {
  const now = new Date();
  return { tab: 'all', from: istDateKey(new Date(now.getTime() - 6 * 86_400_000)), to: istDateKey(now), actor: '', module: '', result: '', action: '', entityId: '', page: 1 };
}

/** Labelled compact filter field with an icon. */
function FilterField({ id, label, icon, children }: { id: string; label: string; icon: IconName; children: ReactNode }) {
  return (
    <div className="au-field">
      <label htmlFor={id}><Icon name={icon} size={12} />{label}</label>
      {children}
    </div>
  );
}

/** Audit log (spec M6): every sign-in, permission change and sensitive action in this workspace. */
export default function AuditPage() {
  const { toastError } = useToast();
  const [f, setF] = useState<Filters>(defaults);
  // Free-text filters apply 300 ms after typing stops.
  const [text, setText] = useState({ action: '', entityId: '' });
  useEffect(() => {
    const t = setTimeout(() => setF((s) => (s.action === text.action && s.entityId === text.entityId ? s : { ...s, ...text, page: 1 })), 300);
    return () => clearTimeout(t);
  }, [text]);
  const [open, setOpen] = useState<AuditRowDto | null>(null);
  const [exporting, setExporting] = useState(false);

  const query: Partial<AuditQuery> = {
    tab: f.tab,
    from: f.from || undefined,
    to: f.to || undefined,
    actor: f.actor || undefined,
    module: f.module || undefined,
    result: f.result || undefined,
    action: f.action.trim() || undefined,
    entityId: f.entityId.trim() || undefined,
    page: f.page,
    pageSize: PAGE_SIZE,
  };
  const list = useAudit(query);
  const facets = useAuditFacets();
  const set = (patch: Partial<Filters>) => setF((s) => ({ ...s, ...patch, page: patch.page ?? 1 }));
  const counts = list.data?.counts;

  async function exportCsv() {
    setExporting(true);
    try {
      await download(auditExportPath(query));
    } catch (e) {
      toastError(e);
    } finally {
      setExporting(false);
    }
  }

  const columns: Column<AuditRowDto>[] = [
    {
      key: 'when',
      header: 'When',
      render: (r) => {
        const [day, time] = auditWhen(r.createdAt).split(', ');
        return (
          <span className="au-when">
            <span className="au-date">{day}</span>
            <span className="au-time tnum">{time}</span>
          </span>
        );
      },
    },
    { key: 'actor', header: 'Actor', render: (r) => <Actor r={r} /> },
    { key: 'action', header: 'Action', render: (r) => <ActionChip a={r.action} /> },
    { key: 'module', header: 'Module', render: (r) => <ModulePill m={r.module} /> },
    {
      key: 'entity',
      header: 'Entity',
      render: (r) => (
        <span className="au-entity">
          <span>{r.entity}</span>
          {r.entityId && <code className="au-eid" title={r.entityId}>…{r.entityId.slice(-6)}</code>}
        </span>
      ),
    },
    { key: 'summary', header: 'Summary', render: (r) => <span className="au-sum"><SummaryText text={r.summary} /></span> },
    { key: 'ip', header: 'IP', render: (r) => (r.ip ? <code className="au-ip">{r.ip}</code> : <span className="faint">—</span>) },
    { key: 'result', header: 'Result', render: (r) => <ResultPill r={r.result} /> },
  ];

  const filtered = f.actor || f.module || f.result || f.action || f.entityId || f.from !== defaults().from || f.to !== defaults().to;
  const resetFilters = () => {
    setText({ action: '', entityId: '' });
    setF((s) => ({ ...defaults(), tab: s.tab }));
  };
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="stack rc-page au-page" style={{ gap: 18 }} data-screen-label="Audit log">
      <RcHero
        icon="shield"
        title="Audit log"
        sub="Every sign-in, permission change and sensitive action in your workspace."
        actions={
          <button className="btn rc-btn-glow" onClick={() => void exportCsv()} disabled={exporting}>
            <Icon name="download" size={16} />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        }
        aside={
          <div className="rc-pipe">
            <div className="au-hero-range">
              <Icon name="calendar" size={13} />
              {f.from || 'Start'} → {f.to || 'Today'}
              <span className="au-hero-tz">{activeTimezone()}</span>
            </div>
            <div className="rc-figs">
              <RcFigure value={counts ? counts.all : '—'} label="All events" icon="layers" tone="blue" on={f.tab === 'all'} onClick={() => set({ tab: 'all' })} />
              <RcFigure value={counts ? counts.security : '—'} label="Security" icon="shield" tone="amber" on={f.tab === 'security'} onClick={() => set({ tab: 'security' })} />
              <RcFigure value={counts ? counts.access : '—'} label="Access changes" icon="key" tone="violet" on={f.tab === 'access'} onClick={() => set({ tab: 'access' })} />
              <RcFigure value={counts ? counts.platform : '—'} label="Platform access" icon="building" tone="teal" on={f.tab === 'platform'} onClick={() => set({ tab: 'platform' })} />
            </div>
          </div>
        }
      />

      <div className="au-tabs">
        <RcSeg<Tab>
          label="Audit views"
          value={f.tab}
          onChange={(tab) => set({ tab })}
          options={[
            { value: 'all', label: 'All', icon: TAB_ICON.all, count: counts?.all },
            { value: 'security', label: 'Security', icon: TAB_ICON.security, count: counts?.security },
            { value: 'access', label: 'Access changes', icon: TAB_ICON.access, count: counts?.access },
            { value: 'platform', label: 'Platform access', icon: TAB_ICON.platform, count: counts?.platform },
          ]}
        />
      </div>

      {f.tab === 'platform' && (
        <div className="au-note">
          <span className="au-note-ic" aria-hidden="true"><Icon name="building" size={16} /></span>
          <span>Actions taken in your workspace by Lexisora staff (support sessions, billing and tenant changes). Lexisora staff never see chats, salaries or documents.</span>
        </div>
      )}

      <div className="au-filters">
        <div className="au-range">
          <FilterField id="au-from" label="From" icon="calendar">
            <input id="au-from" className="input" type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />
          </FilterField>
          <span className="au-range-arrow" aria-hidden="true"><Icon name="arrowRight" size={14} /></span>
          <FilterField id="au-to" label="To" icon="calendar">
            <input id="au-to" className="input" type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} />
          </FilterField>
        </div>
        <FilterField id="au-actor" label="Actor" icon="user">
          <select id="au-actor" className="input" value={f.actor} onChange={(e) => set({ actor: e.target.value })}>
            <option value="">Everyone</option>
            {(facets.data?.actors ?? []).map((a) => (
              <option key={a.value} value={a.value}>{a.label}</option>
            ))}
          </select>
        </FilterField>
        <FilterField id="au-module" label="Module" icon="grid">
          <select id="au-module" className="input" value={f.module} onChange={(e) => set({ module: e.target.value })}>
            <option value="">All modules</option>
            {(facets.data?.modules ?? []).map((m) => (
              <option key={m} value={m}>{moduleLabel(m)}</option>
            ))}
          </select>
        </FilterField>
        <FilterField id="au-result" label="Result" icon="checkCircle">
          <select id="au-result" className="input" value={f.result} onChange={(e) => set({ result: e.target.value as Filters['result'] })}>
            <option value="">Any result</option>
            <option value="success">Success</option>
            <option value="denied">Denied</option>
            <option value="failure">Failure</option>
          </select>
        </FilterField>
        <FilterField id="au-action" label="Action" icon="code">
          <input id="au-action" className="input" placeholder="e.g. rbac.permission" value={text.action} onChange={(e) => setText((t) => ({ ...t, action: e.target.value }))} />
        </FilterField>
        <FilterField id="au-entity" label="Entity id" icon="hash">
          <input id="au-entity" className="input" placeholder="Paste an id" value={text.entityId} onChange={(e) => setText((t) => ({ ...t, entityId: e.target.value }))} />
        </FilterField>
        <div className="au-filters-end">
          {data && <span className="rc-count"><b className="tnum">{data.total}</b> events</span>}
          {filtered && (
            <button className="au-reset" onClick={resetFilters}>
              <Icon name="x" size={13} />
              Reset filters
            </button>
          )}
        </div>
      </div>

      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : data && !data.items.length && !list.isLoading ? (
        <RcEmpty icon="search" title="No audit events match these filters">
          Widen the date range or clear a filter.
          {filtered && <button className="au-reset" style={{ marginTop: 10 }} onClick={resetFilters}><Icon name="x" size={13} />Reset filters</button>}
        </RcEmpty>
      ) : (
        <div className={`rc-table em-table au-table${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable
            columns={columns}
            rows={data?.items}
            rowKey={(r) => r.id}
            loading={list.isLoading}
            onRowClick={setOpen}
            empty="No audit events match these filters. Widen the date range or clear a filter."
          />
        </div>
      )}

      {data && pages > 1 && (
        <nav className="au-pager" aria-label="Pages">
          <span className="au-pager-info">
            Showing <b className="tnum">{(data.page - 1) * data.pageSize + 1}–{Math.min(data.total, data.page * data.pageSize)}</b> of <b className="tnum">{data.total}</b>
          </span>
          <span className="au-pager-page tnum">Page {data.page} / {pages}</span>
          <div className="au-pager-btns">
            <button className="au-pg" disabled={data.page <= 1} onClick={() => set({ page: data.page - 1 })}><Icon name="arrowLeft" size={14} />Previous</button>
            <button className="au-pg" disabled={data.page >= pages} onClick={() => set({ page: data.page + 1 })}>Next<Icon name="arrowRight" size={14} /></button>
          </div>
        </nav>
      )}

      {open && (
        <Modal
          title={<RcDlgTitle icon={moduleIcon(open.module)} sub={`${moduleLabel(open.module)} · ${auditWhen(open.createdAt, true)}`}>{open.summary}</RcDlgTitle>}
          className={`${RC_DLG} au-dlg`}
          onClose={() => setOpen(null)}
          wide
          actions={
            <>
              {open.actorUserId && (
                <button className="btn btn-secondary" onClick={() => { set({ actor: open.actorUserId! }); setOpen(null); }}>
                  <Icon name="user" size={15} />
                  More by {open.actorName}
                </button>
              )}
              {open.entityId && (
                <button className="btn btn-secondary" onClick={() => { setText((t) => ({ ...t, entityId: open.entityId! })); setOpen(null); }}>
                  <Icon name="history" size={15} />
                  History of this {open.entity}
                </button>
              )}
              <button className="btn btn-primary" onClick={() => setOpen(null)}>Close</button>
            </>
          }
        >
          <div className="dialog-body stack" style={{ gap: 16 }}>
            <div className="au-dlg-top">
              <Actor r={open} size={40} />
              <ResultPill r={open.result} />
            </div>
            <dl className="au-kv">
              <div><dt><Icon name="clock" size={13} />When</dt><dd className="tnum">{auditWhen(open.createdAt, true)} IST</dd></div>
              <div><dt><Icon name="code" size={13} />Action</dt><dd><ActionChip a={open.action} /></dd></div>
              <div><dt><Icon name="grid" size={13} />Module</dt><dd><ModulePill m={open.module} /></dd></div>
              <div><dt><Icon name="hash" size={13} />Entity</dt><dd>{open.entity}{open.entityId && <code className="au-eid full">{open.entityId}</code>}</dd></div>
              <div><dt><Icon name="globe" size={13} />IP address</dt><dd>{open.ip ? <code className="au-ip">{open.ip}</code> : '—'}</dd></div>
              <div><dt><Icon name="user" size={13} />Actor</dt><dd>{open.actorName}{open.platform ? ' (Lexisora platform)' : ''}</dd></div>
            </dl>
            <AuditChanges meta={open.meta} />
            {open.meta !== null && open.meta !== undefined && (
              <section className="au-sec">
                <h4><Icon name="fileText" size={14} />Details</h4>
                <pre className="pf-json au-json">{JSON.stringify(open.meta, null, 2)}</pre>
              </section>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
