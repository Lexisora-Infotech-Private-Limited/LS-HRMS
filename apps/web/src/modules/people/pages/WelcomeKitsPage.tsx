import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { TSHIRT_SIZES, formatDate, type KitItemDto, type KitRow } from '@lexisora/shared';
import { HttpError } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FormModal, type FieldDef } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon } from '@/components/icons';
import { lookupsFor, peopleApi, peopleKeys, type KitItemInput, type KitList } from '../api';
import { todayKey } from '../components';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '../recruit-ui';
import '../people.css';

type Filter = 'all' | 'PENDING' | 'PARTIAL' | 'ISSUED';
type Toggle = { row: KitRow; item: KitItemDto; issued: boolean; size?: string | null; force?: boolean };

type KitKind = 'shirt' | 'mug' | 'notebook' | 'bag' | 'pen' | 'bottle' | 'gift';
/** Which picture to draw for a kit item, by keyword in its name. */
function kitKind(name: string): KitKind {
  const n = name.toLowerCase();
  if (/shirt|tee\b|polo|hoodie|jacket|cap\b/.test(n)) return 'shirt';
  if (/bottle|flask|sipper/.test(n)) return 'bottle';
  if (/mug|cup|tumbler/.test(n)) return 'mug';
  if (/note|diary|journal|book|planner|pad\b/.test(n)) return 'notebook';
  if (/bag|backpack|tote|pouch|sling/.test(n)) return 'bag';
  if (/pen\b|pens\b|pencil|stylus/.test(n)) return 'pen';
  return 'gift';
}

/* Flat, colourful item illustrations (48x48). */
const KIT_ART: Record<KitKind, ReactNode> = {
  shirt: (
    <>
      <path d="M17 7 9.5 9.8 3 16.5l5.3 5.6 3.7-2.9V41a2 2 0 0 0 2 2h20a2 2 0 0 0 2-2V19.2l3.7 2.9 5.3-5.6-6.5-6.7L31 7c-1.1 3-3.8 5-7 5s-5.9-2-7-5Z" fill="#3b82f6" />
      <path d="M3 16.5 9.5 9.8 12 19.2l-3.7 2.9Zm42 0-6.5-6.7L36 19.2l3.7 2.9Z" fill="#2563eb" />
      <path d="M17 7c1.1 3 3.8 5 7 5s5.9-2 7-5" fill="none" stroke="#1e3a8a" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="30" cy="22" r="3.2" fill="#fbbf24" />
      <path d="M12 38h24" stroke="#1d4ed8" strokeWidth="1.6" opacity=".5" />
    </>
  ),
  mug: (
    <>
      <path d="M19 4c-1.5 2 1.5 3.5 0 5.5M25 3c-1.5 2 1.5 3.5 0 5.5" fill="none" stroke="#cbd5e1" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M34 18h3.5a6.5 6.5 0 0 1 0 13H34" fill="none" stroke="#d97706" strokeWidth="3.4" />
      <path d="M8 13h27v22a8 8 0 0 1-8 8H16a8 8 0 0 1-8-8Z" fill="#f59e0b" />
      <path d="M8 13h27v4H8z" fill="#b45309" opacity=".35" />
      <rect x="8" y="23" width="27" height="7" fill="#fff" opacity=".85" />
      <circle cx="21.5" cy="26.5" r="2" fill="#f59e0b" />
      <path d="M12 33v4" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".5" />
    </>
  ),
  notebook: (
    <>
      <rect x="11" y="4" width="28" height="40" rx="3.5" fill="#8b5cf6" />
      <rect x="11" y="4" width="7" height="40" rx="3" fill="#6d28d9" />
      <rect x="22" y="12" width="13" height="8" rx="1.6" fill="#fff" opacity=".92" />
      <path d="M24.5 15h8M24.5 17.5h5" stroke="#8b5cf6" strokeWidth="1.3" strokeLinecap="round" />
      <rect x="33" y="4" width="2.6" height="40" fill="#f472b6" />
      {[10, 18, 26, 34].map((y) => <rect key={y} x="8" y={y} width="6" height="2.6" rx="1.3" fill="#e2e8f0" />)}
    </>
  ),
  bag: (
    <>
      <path d="M18 11V8a6 6 0 0 1 12 0v3" fill="none" stroke="#0f766e" strokeWidth="2.8" />
      <rect x="9" y="11" width="30" height="33" rx="9" fill="#14b8a6" />
      <rect x="9" y="11" width="30" height="10" rx="7" fill="#0d9488" />
      <rect x="15" y="27" width="18" height="13" rx="4" fill="#5eead4" />
      <path d="M15 31.5h18" stroke="#0f766e" strokeWidth="1.6" />
      <rect x="22" y="29.5" width="4" height="4" rx="1" fill="#fbbf24" />
    </>
  ),
  pen: (
    <>
      <path d="m33.5 6 8.5 8.5-21 21L12.5 27Z" fill="#ef4444" />
      <path d="m36.5 3 8.5 8.5-3 3L33.5 6Z" fill="#1e293b" />
      <path d="M12.5 27 21 35.5 8.5 40.5Z" fill="#fde68a" />
      <path d="m8.5 40.5 1.6-4.6 3 3Z" fill="#1e293b" />
      <path d="m29 13 6 6" stroke="#fff" strokeWidth="1.6" opacity=".6" />
    </>
  ),
  bottle: (
    <>
      <rect x="19" y="3" width="10" height="6" rx="2" fill="#0f172a" />
      <path d="M17 13a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v1.5a6 6 0 0 1 3 5.2V41a3 3 0 0 1-3 3H17a3 3 0 0 1-3-3V19.7a6 6 0 0 1 3-5.2Z" fill="#06b6d4" />
      <rect x="14" y="24" width="20" height="9" fill="#fff" opacity=".85" />
      <path d="M18 37v3" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".55" />
    </>
  ),
  gift: (
    <>
      <path d="M24 13c-3-6-10-7-10-2.5S21 13 24 13Zm0 0c3-6 10-7 10-2.5S27 13 24 13Z" fill="none" stroke="#e11d48" strokeWidth="2.4" />
      <rect x="7" y="19" width="34" height="24" rx="3" fill="#f43f5e" />
      <rect x="5" y="13" width="38" height="8" rx="2.5" fill="#fb7185" />
      <rect x="21" y="13" width="6" height="30" fill="#fbbf24" />
    </>
  ),
};

/** Flat illustration of a kit item (T-shirt, mug, notebook, bag...; a gift box for anything else). */
function KitArt({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <svg className={`hra-kit-art k-${kitKind(name)}`} width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      {KIT_ART[kitKind(name)]}
    </svg>
  );
}

/** One kit cell: the item's picture as a toggle tile. Same checkbox semantics as the old <Check>. */
function KitTile({ name, who, issued, size, onChange }: { name: string; who: string; issued: boolean; size: string | null; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={issued}
      aria-label={`${name} for ${who}`}
      title={`${issued ? 'Issued' : 'Not issued'}${size ? ` · size ${size}` : ''}`}
      className={`hra-kit-tile${issued ? ' on' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!issued);
      }}
    >
      <KitArt name={name} size={30} />
      <span className="hra-kit-badge" aria-hidden="true"><Icon name={issued ? 'check' : 'plus'} size={10} /></span>
      {size && <span className="hra-kit-size">{size}</span>}
    </button>
  );
}

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'PARTIAL', label: 'Partially issued' },
  { value: 'ISSUED', label: 'Issued' },
];

export default function WelcomeKitsPage() {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [filter, setFilter] = useState<Filter>('all');
  const [issuing, setIssuing] = useState(false);
  const [stock, setStock] = useState(false);
  const [needSize, setNeedSize] = useState<Toggle | null>(null);
  const [outOfStock, setOutOfStock] = useState<Toggle | null>(null);
  const key = [...peopleKeys.kits, filter] as const;
  const list = useQuery({ queryKey: key, queryFn: () => peopleApi.kits(filter === 'all' ? undefined : filter) });

  async function toggle(t: Toggle) {
    // Optimistic tick: flip the cell now, reconcile with the server after.
    const prev = qc.getQueryData<KitList>(key);
    qc.setQueryData<KitList>(key, (old) =>
      old ? { ...old, rows: old.rows.map((r) => (r.id === t.row.id ? { ...r, lines: r.lines.map((l) => (l.itemId === t.item.id ? { ...l, issued: t.issued } : l)) } : r)) } : old,
    );
    try {
      await peopleApi.toggleKitLine(t.row.id, t.item.id, { issued: t.issued, size: t.size ?? null, force: t.force });
      toast(t.issued ? `${t.item.name} issued to ${t.row.name}` : `${t.item.name} marked as not issued`);
    } catch (e) {
      qc.setQueryData(key, prev);
      if (e instanceof HttpError && e.code === 'SIZE_REQUIRED') setNeedSize(t);
      else if (e instanceof HttpError && e.code === 'OUT_OF_STOCK') setOutOfStock(t);
      else toastError(e);
    } finally {
      void qc.invalidateQueries({ queryKey: peopleKeys.kits });
      void qc.invalidateQueries({ queryKey: ['people', 'profile'] });
    }
  }

  const items = list.data?.items ?? [];
  const rows = list.data?.rows;
  const done = (r: KitRow) => items.filter((it) => r.lines.find((x) => x.itemId === it.id)?.issued).length;
  const totalLines = rows ? rows.length * items.length : 0;
  const issuedLines = rows ? rows.reduce((n, r) => n + done(r), 0) : 0;
  const complete = rows ? rows.filter((r) => items.length > 0 && done(r) === items.length).length : 0;
  const columns: Column<KitRow>[] = [
    {
      key: 'n',
      header: 'New joiner',
      render: (r) => {
        const d = done(r);
        const pct = items.length ? Math.round((d / items.length) * 100) : 0;
        return (
          <span className="em-person">
            <RcAvatar name={r.name} size={38} />
            <span className="em-person-text hra-joiner">
              <b>{r.name}</b>
              <span className={`hra-prog${d === items.length && d > 0 ? ' full' : d === 0 ? ' none' : ''}`} title={`${d} of ${items.length} items issued`}>
                <span className="hra-prog-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
                <small className="tnum">{d}/{items.length} issued</small>
              </span>
            </span>
          </span>
        );
      },
    },
    { key: 'j', header: 'Joined', render: (r) => (r.joined ? <span className="hra-date tnum"><Icon name="calendar" size={13} />{formatDate(r.joined)}</span> : <span className="faint">—</span>) },
    ...items.map(
      (it): Column<KitRow> => ({
        key: it.id,
        header: (
          <span className="hra-kit-head">
            <span className="hra-kit-head-art"><KitArt name={it.name} size={26} /></span>
            <span>{it.name}</span>
          </span>
        ),
        width: '92px',
        render: (r) => {
          const l = r.lines.find((x) => x.itemId === it.id);
          const size = it.sizes.length ? (l?.size ?? r.tshirtSize) : null;
          return (
            <span className="hra-kit-cell">
              <KitTile name={it.name} who={r.name} issued={!!l?.issued} size={size} onChange={(v) => void toggle({ row: r, item: it, issued: v })} />
            </span>
          );
        },
      }),
    ),
    { key: 'b', header: 'Issued by', render: (r) => (r.issuedBy ? <span className="em-mgr"><RcAvatar name={r.issuedBy} size={26} />{r.issuedBy}</span> : <span className="faint">—</span>) },
  ];

  return (
    <div data-screen-label="Welcome kits" className="stack rc-page em-page hra-page" style={{ gap: 18 }}>
      <RcHero
        icon="gift"
        title="Welcome kits"
        sub="Items handed to new joiners on day one."
        actions={
          <>
            <button className="btn rc-btn-ghost" onClick={() => setStock(true)}>
              <Icon name="layers" size={16} />
              Kit items & stock
            </button>
            <button className="btn rc-btn-glow" onClick={() => setIssuing(true)}>
              <Icon name="gift" size={16} />
              Issue kit
            </button>
          </>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={rows ? rows.length : '—'} label="New joiners" icon="userPlus" tone="blue" />
            <RcFigure value={rows ? complete : '—'} label="Complete kits" icon="checkCircle" tone="green" />
            <RcFigure value={rows ? issuedLines : '—'} label="Items issued" icon="gift" tone="violet" />
            <RcFigure value={rows ? totalLines - issuedLines : '—'} label="Items pending" icon="hourglass" tone="amber" />
          </div>
        }
      />
      {items.length > 0 && (
        <div className="hra-shelf" aria-label="Kit items">
          {items.map((it) => {
            const total = Object.values(it.stock).reduce((n, v) => n + (v ?? 0), 0);
            const low = (it.sizes.length ? it.sizes.map((sz) => it.stock[sz] ?? 0) : [it.stock._ ?? 0]).some((v) => v < it.lowStockThreshold);
            return (
              <div key={it.id} className={`hra-shelf-item k-${kitKind(it.name)}`}>
                <span className="hra-shelf-art"><KitArt name={it.name} size={44} /></span>
                <span className="hra-shelf-text">
                  <b>{it.name}</b>
                  <small className={low ? 'low' : undefined}>
                    <span className="tnum">{total}</span> in stock{it.sizes.length ? ` · ${it.sizes.length} sizes` : ''}{low ? ' · low' : ''}
                  </small>
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className="rc-toolbar">
        <RcSeg<Filter> label="Kit status" value={filter} onChange={setFilter} options={FILTERS} />
        {rows && (
          <span className="rc-count">
            <b className="tnum">{rows.length}</b> joiner{rows.length === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : !list.isLoading && rows && rows.length === 0 ? (
        <RcEmpty icon="gift" title="No welcome kits in this view.">Kits are created when an employee is added.</RcEmpty>
      ) : (
        <div className="rc-table em-table hra-table hra-kits">
          <DataTable columns={columns} rows={rows} loading={list.isLoading} rowKey={(r) => r.id} mobileCards empty="No welcome kits in this view. Kits are created when an employee is added." />
        </div>
      )}
      {issuing && <IssueKitModal items={items} onClose={() => setIssuing(false)} />}
      {stock && <StockModal onClose={() => setStock(false)} />}
      {needSize && (
        <SizeModal
          t={needSize}
          onClose={() => setNeedSize(null)}
          onPick={(size) => {
            const t = needSize;
            setNeedSize(null);
            void toggle({ ...t, size });
          }}
        />
      )}
      {outOfStock && (
        <ConfirmDialog
          title={`${outOfStock.item.name} is out of stock`}
          body="Issue it anyway (for example from a box not yet counted)? Stock goes negative until you restock in Kit items & stock."
          confirmLabel="Issue anyway"
          onConfirm={() => {
            const t = outOfStock;
            setOutOfStock(null);
            void toggle({ ...t, force: true });
          }}
          onClose={() => setOutOfStock(null)}
        />
      )}
    </div>
  );
}

function SizeModal({ t, onPick, onClose }: { t: Toggle; onPick: (s: string) => void; onClose: () => void }) {
  const sizes = t.item.sizes.length ? t.item.sizes : [...TSHIRT_SIZES];
  const [size, setSize] = useState(sizes[1] ?? sizes[0]!);
  return (
    <Modal className={RC_DLG} title={<RcDlgTitle icon="shirt" sub="Pick a size to issue">{`${t.item.name} size for ${t.row.name}`}</RcDlgTitle>} onClose={onClose} actions={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => onPick(size)}>Issue {size}</button></>}>
      <div className="dialog-body">The joiner has not picked a size during onboarding. Choose one:</div>
      <div className="pp-sizes hra-sizes">
        {sizes.map((s) => (
          <button key={s} type="button" className={`btn ${s === size ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSize(s)}>{s}{t.item.stock[s] != null ? <span className="faint"> · {t.item.stock[s]}</span> : null}</button>
        ))}
      </div>
    </Modal>
  );
}

/** FORMS.kit — "Issue". */
function IssueKitModal({ items, onClose }: { items: KitItemDto[]; onClose: () => void }) {
  const lk = useQuery({ queryKey: ['lookups', 'people', 'newJoiners'], queryFn: () => lookupsFor(['newJoiners', 'employees']) });
  const save = useAction((b: { employeeId: string; itemIds: string[]; issuedOn: string }) => peopleApi.issueKit(b), {
    success: (r) => (r.warnings.length ? `Kit issued · ${r.warnings.length} item${r.warnings.length === 1 ? '' : 's'} skipped: ${r.warnings[0]}` : 'Welcome kit issued'),
    invalidate: [peopleKeys.kits, ['lookups'], ['people', 'profile']],
  });
  if (lk.isLoading) return null;
  const joiners = lk.data?.newJoiners?.length ? lk.data.newJoiners : (lk.data?.employees ?? []);
  const fields: FieldDef[] = [
    { name: 'employeeId', label: 'New joiner', type: 'select', span: 2, required: true, options: joiners },
    { name: 'itemIds', label: 'Items', type: 'multiselect', span: 2, required: true, options: items.map((i) => ({ value: i.id, label: i.name })) },
    { name: 'issuedOn', label: 'Issued on', type: 'date', span: 2, required: true },
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="gift" sub="Hand a new joiner their day-one items">Issue welcome kit</RcDlgTitle>}
      fields={fields}
      submitLabel="Issue"
      initial={{ itemIds: items.map((i) => i.id), issuedOn: todayKey() }}
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync({ employeeId: String(v.employeeId), itemIds: v.itemIds as string[], issuedOn: String(v.issuedOn) })}
    />
  );
}

/** Kit items master: sizes, stock per size, low-stock threshold. */
function StockModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: [...peopleKeys.kits, 'items'], queryFn: () => peopleApi.kitItems() });
  const [editing, setEditing] = useState<KitItemDto | 'new' | null>(null);
  const toggleActive = useAction(
    (it: KitItemDto) => peopleApi.saveKitItem(it.id, { name: it.name, sizes: it.sizes, stock: it.stock, lowStockThreshold: it.lowStockThreshold, isActive: !it.isActive }),
    { success: (_r, it) => (it.isActive ? `${it.name} deactivated` : `${it.name} activated`), invalidate: [peopleKeys.kits, ['lookups']] },
  );
  return (
    <Modal className={RC_DLG} title={<RcDlgTitle icon="layers" sub="Sizes, stock per size and low-stock alerts">Kit items & stock</RcDlgTitle>} wide onClose={onClose} actions={<><button className="btn btn-secondary" onClick={() => setEditing('new')}>Add item</button><button className="btn btn-primary" onClick={onClose}>Done</button></>}>
      {q.isLoading ? (
        <Loading />
      ) : (
        <div className="rc-table em-table hra-table hra-stock">
        <table className="table">
          <thead>
            <tr><th>Item</th><th>Stock</th><th>Low-stock alert below</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((it) => (
              <tr key={it.id}>
                <td><span className="em-person"><span className="hra-kit-head-art"><KitArt name={it.name} size={30} /></span><b>{it.name}</b></span></td>
                <td className="tnum">
                  {it.sizes.length
                    ? <span className="hra-stock-sizes">{it.sizes.map((s) => <span key={s} className={`hra-stock-chip${(it.stock[s] ?? 0) < it.lowStockThreshold ? ' pp-err low' : ''}`}><b>{s}</b> {it.stock[s] ?? 0}</span>)}</span>
                    : <span className={`hra-stock-chip${(it.stock._ ?? 0) < it.lowStockThreshold ? ' pp-err low' : ''}`}>{it.stock._ ?? 0}</span>}
                </td>
                <td className="tnum">{it.lowStockThreshold}</td>
                <td>
                  <label className="switch" style={{ opacity: toggleActive.isPending ? 0.6 : undefined }}>
                    <input type="checkbox" role="switch" checked={it.isActive} disabled={toggleActive.isPending} onChange={() => toggleActive.mutate(it)} />
                    <span className="switch-track"><span className="switch-thumb" /></span>
                    {it.isActive ? 'Active' : <span className="faint">Inactive</span>}
                  </label>
                </td>
                <td><button className="btn btn-ghost btn-sm" onClick={() => setEditing(it)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {editing && <KitItemForm item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Modal>
  );
}

function KitItemForm({ item, onClose }: { item: KitItemDto | null; onClose: () => void }) {
  const save = useAction((b: KitItemInput) => peopleApi.saveKitItem(item?.id ?? null, b), { success: item ? 'Stock updated' : 'Kit item added', invalidate: [peopleKeys.kits, ['lookups']] });
  const sized = item ? item.sizes.length > 0 : false;
  const sizes = item?.sizes ?? [];
  const fields: FieldDef[] = [
    { name: 'name', label: 'Item', type: 'text', span: 2, required: true },
    ...(item ? [] : [{ name: 'sized', label: 'Comes in T-shirt sizes (S–XXL)', type: 'checkbox', span: 2 } as FieldDef]),
    ...(sized ? sizes.map((s): FieldDef => ({ name: `s_${s}`, label: `Stock · ${s}`, type: 'number', min: 0 })) : [{ name: 'qty', label: 'Stock', type: 'number', min: 0, showIf: (v: Record<string, unknown>) => !v.sized } as FieldDef]),
    { name: 'lowStockThreshold', label: 'Alert when stock falls below', type: 'number', min: 0 },
    { name: 'isActive', label: 'Active (shown as a column)', type: 'toggle' },
  ];
  const initial: Record<string, unknown> = { name: item?.name ?? '', lowStockThreshold: item?.lowStockThreshold ?? 5, isActive: item?.isActive ?? true, qty: item?.stock._ ?? 0 };
  for (const s of sizes) initial[`s_${s}`] = item?.stock[s] ?? 0;
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="gift">{item ? `Edit ${item.name}` : 'Add kit item'}</RcDlgTitle>}
      fields={fields}
      initial={initial}
      onClose={onClose}
      onSubmit={(v) => {
        const isSized = item ? sized : !!v.sized;
        const sz = item ? sizes : isSized ? [...TSHIRT_SIZES] : [];
        const nonNeg = (n: unknown) => Math.max(0, Number(n ?? 0) || 0);
        const stock: Record<string, number> = isSized ? Object.fromEntries(sz.map((s) => [s, nonNeg(v[`s_${s}`])])) : { _: nonNeg(v.qty) };
        return save.mutateAsync({ name: String(v.name), sizes: sz, stock, lowStockThreshold: nonNeg(v.lowStockThreshold), isActive: !!v.isActive });
      }}
    />
  );
}
