import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ASSET_CONDITION_LABELS, ASSET_CONDITIONS, ASSET_TABS, formatDate, formatINR, formatMonthYear, type AssetDetail, type AssetInput, type AssetRow } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef, type FormValues } from '@/components/form';
import { DataTable, Pager, type Column } from '@/components/table';
import { ErrorBlock, Loading, Modal, Tag, type Tone } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { SearchBox } from '@/components/premium';
import { lookupsFor, peopleApi, peopleKeys, type AssetTab } from '../api';
import { todayKey } from '../components';
import { PromptModal } from '../recruitment';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '../recruit-ui';
import '../people.css';

const TAB_LABELS: Record<AssetTab, string> = { all: 'All', assigned: 'Assigned', in_stock: 'In stock', under_repair: 'Under repair', returned: 'Returned' };
const TAB_ICONS: Record<AssetTab, IconName> = { all: 'layers', assigned: 'user', in_stock: 'archive', under_repair: 'settings', returned: 'refresh' };
const CONDITIONS = ASSET_CONDITIONS.map((c) => ({ value: c, label: ASSET_CONDITION_LABELS[c] }));

/** Wireframe tones: Assigned "~" accent, In stock "-" neutral, repair/returned/expired "!" outline. */
export function assetTone(r: Pick<AssetRow, 'status' | 'warrantyExpired'>): Tone {
  if (r.warrantyExpired) return 'outline';
  if (r.status === 'ASSIGNED') return 'accent';
  if (r.status === 'UNDER_REPAIR' || r.status === 'RETURNED') return 'outline';
  return 'neutral';
}

/** Colour family for the status pill. */
function assetKind(r: Pick<AssetRow, 'status' | 'warrantyExpired'>): 'assigned' | 'stock' | 'expired' | 'repair' | 'returned' | 'other' {
  if (r.warrantyExpired) return 'expired';
  if (r.status === 'ASSIGNED') return 'assigned';
  if (r.status === 'IN_STOCK') return 'stock';
  if (r.status === 'UNDER_REPAIR') return 'repair';
  if (r.status === 'RETURNED') return 'returned';
  return 'other';
}

/* Small line glyphs (24x24, same stroke as <Icon>) for gear the shared icon set doesn't draw. */
const GLYPHS: Record<string, ReactNode> = {
  mouse: <><rect x="6" y="3" width="12" height="18" rx="6" /><path d="M12 3v6M6 10h12" /></>,
  keyboard: <><rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></>,
  headset: <><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" /></>,
  tablet: <><rect x="5" y="2" width="14" height="20" rx="2.5" /><path d="M11 18h2" /></>,
  printer: <><path d="M7 9V3h10v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M7 14h10v7H7z" /></>,
  chair: <><path d="M7 3h10v8H7zM5 11h14v3H5zM8 14v7M16 14v7" /></>,
  cable: <><path d="M9 2v4M15 2v4M7 6h10v4a5 5 0 0 1-10 0zM12 15v3a3 3 0 0 0 3 3h3" /></>,
};

type AssetLook = { glyph: string; label: string; tone: string };
/** Picks an icon + colour for an asset by keyword in its category, then its name. */
const LOOKS: [RegExp, AssetLook][] = [
  [/laptop|notebook|macbook|thinkpad|latitude|ideapad|elitebook|chromebook/, { glyph: 'laptop', label: 'Laptop', tone: 'blue' }],
  [/monitor|display|screen|\btv\b|projector/, { glyph: 'monitor', label: 'Monitor', tone: 'violet' }],
  [/mouse|trackpad/, { glyph: 'mouse', label: 'Mouse', tone: 'amber' }],
  [/keyboard/, { glyph: 'keyboard', label: 'Keyboard', tone: 'amber' }],
  [/head(set|phone)|earphone|earbud|speaker|\bmic/, { glyph: 'headset', label: 'Audio', tone: 'pink' }],
  [/tablet|ipad/, { glyph: 'tablet', label: 'Tablet', tone: 'teal' }],
  [/phone|mobile|iphone|android|pixel|galaxy|\bsim\b/, { glyph: 'phone', label: 'Phone', tone: 'green' }],
  [/server|desktop|\bcpu\b|\bpc\b|tower|workstation|\bnas\b/, { glyph: 'server', label: 'Desktop', tone: 'indigo' }],
  [/printer|scanner/, { glyph: 'printer', label: 'Printer', tone: 'slate' }],
  [/camera|webcam/, { glyph: 'camera', label: 'Camera', tone: 'pink' }],
  [/access|\bid\b|card|badge/, { glyph: 'idCard', label: 'Card', tone: 'teal' }],
  [/\bkey\b|locker/, { glyph: 'key', label: 'Key', tone: 'amber' }],
  [/charger|cable|adapter|dongle|\bhub\b|dock|router|modem|wifi|network|peripheral|accessor/, { glyph: 'cable', label: 'Accessory', tone: 'cyan' }],
  [/chair|desk|furniture|table/, { glyph: 'chair', label: 'Furniture', tone: 'brown' }],
  [/bag|backpack/, { glyph: 'backpack', label: 'Bag', tone: 'teal' }],
  [/vehicle|\bcar\b|bike/, { glyph: 'rocket', label: 'Vehicle', tone: 'red' }],
];
function assetLook(r: Pick<AssetRow, 'item' | 'category'>): AssetLook {
  for (const src of [(r.category ?? '').toLowerCase(), r.item.toLowerCase()]) {
    if (!src) continue;
    const hit = LOOKS.find(([re]) => re.test(src));
    if (hit) return hit[1];
  }
  return { glyph: 'archive', label: 'Asset', tone: 'slate' };
}

/** Coloured tile with the asset's glyph (laptop, monitor, mouse, phone...). */
function AssetTile({ r, size = 40 }: { r: Pick<AssetRow, 'item' | 'category'>; size?: number }) {
  const look = assetLook(r);
  const g = GLYPHS[look.glyph];
  const px = Math.round(size * 0.5);
  return (
    <span className={`hra-asset-ic a-${look.tone}`} style={{ width: size, height: size }} title={r.category ?? look.label} aria-hidden="true">
      {g ? (
        <svg width={px} height={px} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{g}</svg>
      ) : (
        <Icon name={look.glyph} size={px} />
      )}
    </span>
  );
}

const fig = (label: string, sub: string) => (
  <>
    {label}
    <small className="hra-fig-sub">{sub}</small>
  </>
);

export default function AssetsPage() {
  const [tab, setTab] = useState<AssetTab>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [categories, setCategories] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({ queryKey: [...peopleKeys.assets, tab, q, page], queryFn: () => peopleApi.assets({ tab, q: q || undefined, page, pageSize: 50 }), placeholderData: (p) => p });
  const c = list.data?.counts;
  const k = list.data?.kpis;

  const columns: Column<AssetRow>[] = [
    {
      key: 'i',
      header: 'Item',
      render: (r) => (
        <span className="em-person">
          <AssetTile r={r} />
          <span className="em-person-text">
            <b className="hra-asset-name">{r.item}</b>
            <small>
              <span className="hra-tag tnum">{r.assetTag}</span>
              {r.category ? ` · ${r.category}` : ''}
            </small>
          </span>
        </span>
      ),
    },
    { key: 's', header: 'Serial no.', render: (r) => (r.serialNo ? <span className="em-code tnum hra-serial">{r.serialNo}</span> : <span className="faint">—</span>) },
    {
      key: 'a',
      header: 'Assigned to',
      render: (r) => (r.assignedTo ? <span className="em-mgr hra-who"><RcAvatar name={r.assignedTo} size={28} /><span>{r.assignedTo}</span></span> : <span className="faint">—</span>),
    },
    { key: 'o', header: 'Assigned on', render: (r) => (r.assignedOn ? <span className="hra-date tnum"><Icon name="calendar" size={13} />{formatDate(r.assignedOn)}</span> : <span className="faint">—</span>) },
    {
      key: 'w',
      header: 'Warranty till',
      render: (r) =>
        r.warrantyTill ? (
          <span className={`hra-warranty${r.warrantyExpired ? ' w-exp' : r.warrantyExpiringSoon ? ' w-soon' : ''}`}>
            <Icon name={r.warrantyExpired ? 'alert' : r.warrantyExpiringSoon ? 'hourglass' : 'shield'} size={13} />
            <span className="tnum">{formatMonthYear(r.warrantyTill)}</span>
            {r.warrantyExpiringSoon && <small> · expiring in 30d</small>}
          </span>
        ) : (
          <span className="faint">—</span>
        ),
    },
    { key: 'st', header: 'Status', render: (r) => <span className={`hra-pill k-${assetKind(r)}`}><i aria-hidden="true" />{r.displayStatus}</span> },
  ];

  return (
    <div data-screen-label="Assets & inventory" className="stack rc-page em-page hra-page" style={{ gap: 18 }}>
      <RcHero
        icon="laptop"
        title="Assets & inventory"
        sub="Every item issued to employees with serial numbers, warranty and return status."
        actions={
          <>
            <button className="btn rc-btn-ghost" onClick={() => setCategories(true)}>
              <Icon name="layers" size={16} />
              Categories
            </button>
            <button className="btn rc-btn-glow" onClick={() => setAdding(true)}>
              <Icon name="plus" size={16} />
              Add asset
            </button>
          </>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={k ? k.total : '—'} label={fig('Total', 'Excluding disposed')} icon="layers" tone="blue" />
            <RcFigure value={k ? k.assigned : '—'} label={fig('Assigned', 'With employees')} icon="user" tone="green" />
            <RcFigure value={k ? k.inStock : '—'} label={fig('In stock', 'Ready to issue')} icon="archive" tone="teal" />
            <RcFigure value={k ? k.expiring30 : '—'} label={fig('Warranty ≤ 30 days', 'Renew or plan replacement')} icon="hourglass" tone={(k?.expiring30 ?? 0) > 0 ? 'amber' : 'slate'} />
          </div>
        }
      />
      <div className="rc-toolbar">
        <RcSeg<AssetTab>
          label="Asset status"
          value={tab}
          onChange={(t) => {
            setTab(t);
            setPage(1);
          }}
          options={ASSET_TABS.map((t) => ({ value: t, label: TAB_LABELS[t], icon: TAB_ICONS[t], count: c && (t === 'all' || c[t]) ? c[t] : undefined }))}
        />
        <SearchBox
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search item, serial, tag or person"
        />
        {list.data && (
          <span className="rc-count">
            <b className="tnum">{list.data.total}</b> item{list.data.total === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : !list.isLoading && list.data && list.data.items.length === 0 ? (
        <RcEmpty icon={q ? 'search' : 'laptop'} title={q ? `Nothing matches “${q}”.` : 'No assets in this tab.'}>
          {q ? 'Try a different item, serial, tag or person.' : 'Items in this group will appear here.'}
        </RcEmpty>
      ) : (
        <div className={`rc-table em-table hra-table hra-assets${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={list.data?.items} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={(r) => setOpenId(r.id)} mobileCards empty={q ? `Nothing matches “${q}”.` : 'No assets in this tab.'} />
        </div>
      )}
      {list.data && <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      {adding && <AssetFormModal onClose={() => setAdding(false)} />}
      {categories && <CategoriesModal onClose={() => setCategories(false)} />}
      {openId && <AssetDrawer id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** FORMS.asset (+ category, make/model, purchase, vendor, condition). */
function AssetFormModal({ asset, onClose }: { asset?: AssetDetail; onClose: () => void }) {
  const lk = useQuery({ queryKey: ['lookups', 'people', 'asset-form'], queryFn: () => lookupsFor(['assetCategories', 'employees', 'branches']) });
  const save = useAction((b: AssetInput) => peopleApi.saveAsset(asset?.id ?? null, b), {
    success: (r) => (asset ? 'Asset updated' : r.assignedTo ? `${r.item} added · assigned to ${r.assignedTo}` : `${r.item} added to stock`),
    invalidate: [peopleKeys.assets, ['people', 'profile']],
  });
  if (lk.isLoading) return null;
  const d = lk.data ?? {};
  const fields: FieldDef[] = [
    { name: 'name', label: 'Item', type: 'text', span: 2, required: true, placeholder: 'Dell Latitude 5440' },
    { name: 'serialNo', label: 'Serial no.', type: 'text' },
    { name: 'warrantyTill', label: 'Warranty till', type: 'date' },
    ...(asset
      ? []
      : ([
          { name: 'assignToId', label: 'Assign to', type: 'select', options: d.employees ?? [], placeholder: 'Keep in stock' },
          { name: 'assignedOn', label: 'Assigned on', type: 'date', showIf: (v) => !!v.assignToId },
        ] as FieldDef[])),
    { name: 'categoryId', label: 'Category', type: 'select', options: d.assetCategories ?? [] },
    { name: 'condition', label: 'Condition', type: 'select', required: true, options: CONDITIONS },
    { name: 'make', label: 'Make', type: 'text', placeholder: 'Dell' },
    { name: 'model', label: 'Model', type: 'text', placeholder: 'Latitude 5440' },
    { name: 'purchaseDate', label: 'Purchase date', type: 'date' },
    { name: 'purchaseCostPaise', label: 'Purchase cost (₹)', type: 'money' },
    { name: 'vendor', label: 'Vendor', type: 'text' },
    { name: 'branchId', label: 'Branch', type: 'select', options: d.branches ?? [] },
    { name: 'notes', label: 'Notes', type: 'area' },
  ];
  const initial: FormValues = asset
    ? {
        name: asset.item,
        serialNo: asset.serialNo ?? '',
        warrantyTill: asset.warrantyTill ?? '',
        categoryId: (d.assetCategories ?? []).find((o) => o.label === asset.category)?.value ?? '',
        condition: asset.condition,
        make: asset.make ?? '',
        model: asset.model ?? '',
        purchaseDate: asset.purchaseDate ?? '',
        purchaseCostPaise: asset.purchaseCostPaise != null ? String(asset.purchaseCostPaise / 100) : '',
        vendor: asset.vendor ?? '',
        notes: asset.notes ?? '',
      }
    : { condition: 'NEW', assignedOn: todayKey(), categoryId: d.assetCategories?.[0]?.value ?? '' };
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="laptop" sub={asset ? asset.assetTag : 'Add to stock or assign it straight away'}>{asset ? `Edit ${asset.item}` : 'Add asset'}</RcDlgTitle>}
      fields={fields}
      initial={initial}
      wide
      onClose={onClose}
      onSubmit={(v) => {
        const b = { ...v } as AssetInput & Record<string, unknown>;
        if (!b.assignToId) b.assignedOn = null;
        return save.mutateAsync(b);
      }}
    />
  );
}

function AssetDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: [...peopleKeys.assets, 'detail', id], queryFn: () => peopleApi.asset(id) });
  const [dialog, setDialog] = useState<null | 'edit' | 'assign' | 'return' | 'repair' | 'repairDone' | 'lost'>(null);
  const inv = [peopleKeys.assets, ['people', 'profile']];
  const assign = useAction((b: { employeeId: string; assignedOn: string }) => peopleApi.assignAsset(id, b.employeeId, b.assignedOn), { success: (r) => `Assigned to ${r.assignedTo ?? 'employee'} · acknowledgement requested`, invalidate: inv });
  const ret = useAction((b: { condition: string; notes?: string | null; returnedOn?: string | null }) => peopleApi.returnAsset(id, b), {
    success: (r) => (r.suggestRepair ? 'Returned damaged · send it to repair from here' : 'Asset returned'),
    invalidate: inv,
  });
  const inspect = useAction((to: 'IN_STOCK' | 'UNDER_REPAIR' | 'RETIRED') => peopleApi.inspectAsset(id, to), { success: (_r, to) => (to === 'RETIRED' ? 'Asset retired' : to === 'IN_STOCK' ? 'Back in stock' : 'Sent to repair'), invalidate: inv });
  const repair = useAction((b: { issue: string; vendor?: string | null; expectedBack?: string | null }) => peopleApi.repairAsset(id, b), { success: 'Sent to repair', invalidate: inv });
  const repairDone = useAction((cost: number | null) => peopleApi.repairDone(id, cost), { success: 'Repair completed', invalidate: inv });
  const lost = useAction((note: string) => peopleApi.lostAsset(id, note), { success: 'Marked as lost', invalidate: inv });
  const lk = useQuery({ queryKey: ['lookups', 'people', 'employees'], queryFn: () => lookupsFor(['employees']), enabled: dialog === 'assign' });
  const a = q.data;
  const st = a?.status;
  return (
    <Modal
      className={RC_DLG}
      title={a ? <span className="rc-dlg-title"><AssetTile r={a} size={44} /><span className="rc-dlg-text"><span className="rc-dlg-name">{a.item}</span><span className="rc-dlg-sub">{a.assetTag}{a.category ? ` · ${a.category}` : ''}</span></span></span> : 'Asset'}
      wide
      onClose={onClose}
      actions={
        a && (
          <>
            <button className="btn btn-ghost" onClick={() => setDialog('edit')}>Edit</button>
            {(st === 'IN_STOCK' || st === 'ASSIGNED' || st === 'RETURNED' || st === 'RETIRED') && <button className="btn btn-ghost" onClick={() => setDialog('lost')}>Mark lost</button>}
            {st === 'RETURNED' && <button className="btn btn-secondary" onClick={() => inspect.mutate('IN_STOCK')}>Inspected · back to stock</button>}
            {(st === 'RETURNED' || st === 'IN_STOCK') && <button className="btn btn-secondary" onClick={() => inspect.mutate('RETIRED')}>Retire</button>}
            {(st === 'IN_STOCK' || st === 'ASSIGNED' || st === 'RETURNED') && <button className="btn btn-secondary" onClick={() => setDialog('repair')}>Send to repair</button>}
            {st === 'UNDER_REPAIR' && <button className="btn btn-primary" onClick={() => setDialog('repairDone')}>Repair complete</button>}
            {st === 'ASSIGNED' && <button className="btn btn-primary" onClick={() => setDialog('return')}>Return</button>}
            {st === 'IN_STOCK' && <button className="btn btn-primary" onClick={() => setDialog('assign')}>Assign</button>}
          </>
        )
      }
    >
      {!a ? (
        <Loading />
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className={`hra-pill k-${assetKind(a)}`}><i aria-hidden="true" />{a.displayStatus}</span>
            {a.warrantyExpired && <Tag tone="neutral">{a.statusLabel}</Tag>}
            <span className="faint" style={{ fontSize: 13 }}>{a.assetTag}{a.category ? ` · ${a.category}` : ''} · condition {ASSET_CONDITION_LABELS[a.condition as keyof typeof ASSET_CONDITION_LABELS] ?? a.condition}</span>
          </div>
          <div className="pp-kv hra-kv">
            <div>Serial no.</div><div className="tnum">{a.serialNo ?? '—'}</div>
            <div>Make / model</div><div>{[a.make, a.model].filter(Boolean).join(' ') || '—'}</div>
            <div>Assigned to</div><div>{a.assignedTo ? <span className="em-mgr"><RcAvatar name={a.assignedTo} size={24} />{`${a.assignedTo} · since ${formatDate(a.assignedOn)}`}</span> : '—'}</div>
            <div>Warranty till</div><div className={a.warrantyExpired ? 'hra-w-exp' : a.warrantyExpiringSoon ? 'hra-w-soon' : undefined}>{a.warrantyTill ? formatDate(a.warrantyTill) : '—'}{a.warrantyExpired ? ' · expired' : a.warrantyExpiringSoon ? ' · expiring within 30 days' : ''}</div>
            <div>Purchased</div><div>{a.purchaseDate ? `${formatDate(a.purchaseDate)}${a.vendor ? ` · ${a.vendor}` : ''}${a.purchaseCostPaise != null ? ` · ${formatINR(a.purchaseCostPaise)}` : ''}` : '—'}</div>
            {a.notes && (<><div>Notes</div><div>{a.notes}</div></>)}
          </div>
          <div>
            <div className="kicker" style={{ marginBottom: 4 }}>History</div>
            {a.history.length ? (
              <div className="pp-history hra-history">
                {a.history.map((h, i) => (
                  <div key={i} className="pp-history-row">
                    <span className="faint tnum">{formatDate(h.at)}</span>
                    <span>{h.text}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="faint" style={{ fontSize: 13 }}>No history yet.</div>
            )}
          </div>
        </div>
      )}
      {a && dialog === 'edit' && <AssetFormModal asset={a} onClose={() => setDialog(null)} />}
      {a && dialog === 'assign' && !lk.isLoading && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="user">{`Assign ${a.item}`}</RcDlgTitle>}
          fields={[
            { name: 'employeeId', label: 'Employee', type: 'select', span: 2, required: true, options: lk.data?.employees ?? [] },
            { name: 'assignedOn', label: 'Assigned on', type: 'date', span: 2, required: true },
          ]}
          initial={{ assignedOn: todayKey() }}
          submitLabel="Assign"
          onClose={() => setDialog(null)}
          onSubmit={(v) => assign.mutateAsync({ employeeId: String(v.employeeId), assignedOn: String(v.assignedOn) })}
        />
      )}
      {a && dialog === 'return' && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="refresh">{`Return ${a.item} from ${a.assignedTo ?? 'employee'}`}</RcDlgTitle>}
          fields={[
            { name: 'condition', label: 'Condition', type: 'select', required: true, options: CONDITIONS },
            { name: 'returnedOn', label: 'Returned on', type: 'date', required: true },
            { name: 'notes', label: 'Notes', type: 'area' },
          ]}
          initial={{ condition: 'GOOD', returnedOn: todayKey() }}
          submitLabel="Record return"
          onClose={() => setDialog(null)}
          onSubmit={(v) => ret.mutateAsync({ condition: String(v.condition), notes: (v.notes as string) || null, returnedOn: (v.returnedOn as string) || null })}
        />
      )}
      {a && dialog === 'repair' && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="settings">{`Send ${a.item} to repair`}</RcDlgTitle>}
          fields={[
            { name: 'issue', label: 'Issue', type: 'text', span: 2, required: true, placeholder: 'Keyboard keys not responding' },
            { name: 'vendor', label: 'Repair vendor', type: 'text' },
            { name: 'expectedBack', label: 'Expected back', type: 'date' },
          ]}
          submitLabel="Send to repair"
          onClose={() => setDialog(null)}
          onSubmit={(v) => repair.mutateAsync({ issue: String(v.issue), vendor: (v.vendor as string) || null, expectedBack: (v.expectedBack as string) || null })}
        />
      )}
      {a && dialog === 'repairDone' && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="checkCircle">{`Repair complete · ${a.item}`}</RcDlgTitle>}
          fields={[{ name: 'cost', label: 'Repair cost (₹, optional)', type: 'money', span: 2 }]}
          submitLabel="Complete repair"
          onClose={() => setDialog(null)}
          onSubmit={(v) => repairDone.mutateAsync(v.cost == null ? null : Number(v.cost))}
        />
      )}
      {a && dialog === 'lost' && <PromptModal title={`Mark ${a.item} as lost`} label="What happened?" area submitLabel="Mark lost" onClose={() => setDialog(null)} onSubmit={(note) => lost.mutateAsync(note)} />}
    </Modal>
  );
}

function CategoriesModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: [...peopleKeys.assets, 'categories'], queryFn: () => peopleApi.assetCategories() });
  const [adding, setAdding] = useState(false);
  const create = useAction((b: FormValues) => peopleApi.createAssetCategory({ name: String(b.name), requiresSerial: !!b.requiresSerial }), { success: 'Category added', invalidate: [[...peopleKeys.assets, 'categories'], ['lookups']] });
  return (
    <Modal className={RC_DLG} title={<RcDlgTitle icon="layers" sub="Group assets; some need a serial number">Asset categories</RcDlgTitle>} onClose={onClose} actions={<><button className="btn btn-secondary" onClick={() => setAdding(true)}>Add category</button><button className="btn btn-primary" onClick={onClose}>Done</button></>}>
      {q.isLoading ? (
        <Loading />
      ) : (
        <div>
          {(q.data ?? []).map((c) => (
            <div key={c.id} className="list-row hra-cat-row">
              <span className="em-person">
                <AssetTile r={{ item: c.name, category: c.name }} size={34} />
                <span>{c.name}{c.requiresSerial ? <span className="faint"> · serial required</span> : null}</span>
              </span>
              <span className="hra-num n-open tnum">{c.assets}</span>
            </div>
          ))}
          {!q.data?.length && <div className="empty">No categories yet.</div>}
        </div>
      )}
      {adding && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="layers">Add asset category</RcDlgTitle>}
          fields={[
            { name: 'name', label: 'Name', type: 'text', span: 2, required: true },
            { name: 'requiresSerial', label: 'Serial number required', type: 'checkbox', span: 2 },
          ]}
          initial={{ requiresSerial: true }}
          onClose={() => setAdding(false)}
          onSubmit={(v) => create.mutateAsync(v)}
        />
      )}
    </Modal>
  );
}
