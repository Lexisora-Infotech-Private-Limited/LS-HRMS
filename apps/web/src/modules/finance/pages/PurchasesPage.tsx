import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { FIN_GST_STATES, finDeriveSupplyType, finEstimateInputGst, finMonthLabel, finSplitInputGst, formatDate, formatDayMonth, formatINR, formatINRKpi, type BillExtraction, type FinVendorRow, type PurchaseCategoryRow, type PurchaseRow, currencySymbol, isValidUkVatNumber, normalizeUkVatNumber, formatUkVatNumber, ukEstimateInputVat, UK_VAT_BOX_LABELS, type UkVatBoxes } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { DataTable, Pager, type Column } from '@/components/table';
import { FileDrop, FormModal, type FieldDef } from '@/components/form';
import { fileUrl, uploadFile } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { RC_DLG, RcDlgTitle, RcEmpty, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { FIN_ALL, finApi, finKeys, monthKeyNow, paiseToRupeesText, rupeesToPaise, todayKey } from '../api';
import { Badge, DocFrame, errorText, Field, fieldErrors, inr2, MonthSelect, ReasonDialog, useFallbackMonth, useParamState, useReportEmpty } from '../components';
import '../finance.css';
import '../purchases-premium.css';

type Tab = 'purchases' | 'gstr3b' | 'vendors';
const PAGE_SIZE = 25;
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const stateOf = (gstin: string | null | undefined) => (gstin && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null);
const TAB_ICON: Record<Tab, IconName> = { purchases: 'cart', gstr3b: 'receipt', vendors: 'building' };
const DLG = `${RC_DLG} fp-dlg`;

/** Vendor / category name with a coloured initial tile (hue fixed per name). */
function NameTile({ name, sub, strike }: { name: string; sub?: ReactNode; strike?: boolean }) {
  return (
    <span className="fp-who">
      <span className="fp-who-ic" style={{ '--h': hueOf(name) } as CSSProperties} aria-hidden="true">{name.trim().charAt(0).toUpperCase() || '?'}</span>
      <span className="fp-who-text">
        <b className={strike ? 'fin-strike' : undefined}>{name}</b>
        {sub && <small>{sub}</small>}
      </span>
    </span>
  );
}
/** Category as a soft colour chip. */
const CatChip = ({ name }: { name: string }) => <span className="fp-cat" style={{ '--h': hueOf(name) } as CSSProperties}><i aria-hidden="true" />{name}</span>;
/** Light KPI tile used inside tabs (GSTR-3B / VAT return). */
function StatCard({ icon, label, value, sub, tone }: { icon: IconName; label: ReactNode; value: ReactNode; sub?: ReactNode; tone: 'blue' | 'green' | 'amber' | 'red' | 'violet' }) {
  return (
    <div className={`fp-stat k-${tone}`}>
      <span className="fp-stat-ic" aria-hidden="true"><Icon name={icon} size={17} /></span>
      <span className="fp-stat-l">{label}</span>
      <span className="fp-stat-v tnum">{value}</span>
      {sub && <span className="fp-stat-s">{sub}</span>}
    </div>
  );
}
/** Card with an icon header, used for masters and return notes. */
function Panel({ icon, title, count, actions, children }: { icon: IconName; title: ReactNode; count?: number; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="fp-panel">
      <header className="fp-panel-head">
        <span className="fp-panel-ic" aria-hidden="true"><Icon name={icon} size={17} /></span>
        <h3>{title}</h3>
        {count != null && <span className="fp-panel-n tnum">{count}</span>}
        <span className="spacer" />
        {actions}
      </header>
      {children}
    </section>
  );
}

/** Purchases & input GST (GEN.purchases): KPIs, bills, GSTR-3B summary and vendor / category masters. */
export default function PurchasesPage() {
  const gb = useMe().region === 'GB';
  const [tab, setTab] = useState<Tab>('purchases');
  const [openId, setOpenId] = useParamState('open');
  const [record, setRecord] = useState(false);
  // Month filter of the purchases list; the hero KPIs follow it ("All months" shows the current month).
  const [month, setMonth, reportEmpty] = useFallbackMonth();
  const kpiMonth = month || monthKeyNow();
  const kpis = useQuery({ queryKey: finKeys.purchaseKpis(kpiMonth), queryFn: () => finApi.purchaseKpis(kpiMonth) });
  const k = kpis.data;
  useReportEmpty(reportEmpty, k ? k.bills === 0 : undefined);
  const short = finMonthLabel(kpiMonth).slice(0, 3);
  const tabs: { value: Tab; label: string }[] = [
    { value: 'purchases', label: 'Purchases' },
    { value: 'gstr3b', label: gb ? 'VAT return' : 'GSTR-3B summary' },
    { value: 'vendors', label: gb ? 'Suppliers & categories' : 'Vendors & categories' },
  ];
  return (
    <div data-screen-label={gb ? 'Purchases & input VAT' : 'Purchases & input GST'} className="stack rc-page em-page hrf-page fp-page" style={{ gap: 18 }}>
      <RcHero
        icon="cart"
        title={gb ? 'Purchases & input VAT' : 'Purchases & input GST'}
        sub={gb ? 'Company purchases with input VAT captured automatically from uploaded invoices.' : 'Company purchases with Input GST captured automatically from uploaded invoices.'}
        actions={
          <>
            <button className="btn rc-btn-ghost" onClick={() => setTab('vendors')}><Icon name="building" size={16} />{gb ? 'Suppliers' : 'Vendors'}</button>
            <button className="btn rc-btn-ghost" onClick={() => setTab('gstr3b')}><Icon name="receipt" size={16} />{gb ? 'VAT return' : 'GSTR-3B'}</button>
            <button className="btn rc-btn-glow" onClick={() => setRecord(true)}><Icon name="upload" size={16} />Record purchase</button>
          </>
        }
        aside={
          <div className="hrf-kpi-wrap">
            <div className="hrf-kpi-bar">
              <span className="fp-period"><Icon name="calendar" size={13} />{finMonthLabel(kpiMonth)}{!month && ' · current month'}</span>
            </div>
            <div className="hrf-kpis">
              <div className="hrf-kpi t-out">
                <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="cart" size={15} /></span>
                <span className="hrf-kpi-l">Purchases ({short})</span>
                <span className="hrf-kpi-v tnum">{k ? formatINRKpi(k.purchasesPaise) : '—'}</span>
                <span className="hrf-kpi-s">{k ? `${k.bills} ${k.bills === 1 ? 'bill' : 'bills'}` : ' '}</span>
              </div>
              <div className="hrf-kpi t-in">
                <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="checkCircle" size={15} /></span>
                <span className="hrf-kpi-l">{gb ? 'Input VAT reclaimable' : 'Input GST claimable'}</span>
                <span className="hrf-kpi-v tnum">{k ? formatINRKpi(k.itcClaimablePaise) : '—'}</span>
                <span className="hrf-kpi-s">{gb ? 'box 4 of the VAT return' : 'for GSTR-3B'}</span>
              </div>
              <div className="hrf-kpi t-bal">
                <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="receipt" size={15} /></span>
                <span className="hrf-kpi-l">Average bill</span>
                <span className="hrf-kpi-v tnum">{k ? (k.bills ? formatINRKpi(Math.round(k.purchasesPaise / k.bills)) : '—') : '—'}</span>
                <span className="hrf-kpi-s">{k ? k.monthLabel : ' '}</span>
              </div>
            </div>
          </div>
        }
      />
      <div className="hrf-tabs">
        <RcSeg<Tab> label="Purchases views" value={tab} onChange={setTab} options={tabs.map((t) => ({ ...t, icon: TAB_ICON[t.value] }))} />
      </div>
      {tab === 'purchases' && <PurchasesTab month={month} setMonth={setMonth} onOpen={setOpenId} onRecord={() => setRecord(true)} />}
      {tab === 'gstr3b' && (gb ? <VatReturnTab /> : <Gstr3bTab />)}
      {tab === 'vendors' && <MastersTab />}
      {record && <RecordPurchaseForm onClose={() => setRecord(false)} onSaved={(id) => setOpenId(id)} />}
      {openId && !record && <PurchaseDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

// ── Purchases list ───────────────────────────────────────────────────────────

function PurchasesTab({ month, setMonth, onOpen, onRecord }: { month: string; setMonth: (m: string) => void; onOpen: (id: string) => void; onRecord: () => void }) {
  const gb = useMe().region === 'GB';
  const [categoryId, setCategoryId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [itc, setItc] = useState<'all' | 'eligible' | 'ineligible'>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<PurchaseRow | null>(null);
  const opts = useQuery({ queryKey: finKeys.purchaseOptions, queryFn: finApi.purchaseOptions });
  const query = { month: month || undefined, categoryId: categoryId || undefined, vendorId: vendorId || undefined, itc, q: q.trim() || undefined, page, pageSize: PAGE_SIZE };
  const list = useQuery({ queryKey: finKeys.purchases(query), queryFn: () => finApi.purchases(query), placeholderData: keepPreviousData });
  const reset = <T,>(fn: (v: T) => void) => (v: T) => {
    fn(v);
    setPage(1);
  };
  const filtered = !!(month || categoryId || vendorId || itc !== 'all' || q.trim());

  const columns: Column<PurchaseRow>[] = [
    { key: 'date', header: 'Date', width: '84px', render: (r) => <span className="hrf-date">{formatDayMonth(r.billDate)}</span> },
    { key: 'vendor', header: gb ? 'Supplier' : 'Vendor', render: (r) => <NameTile name={r.vendorName} strike={r.status === 'CANCELLED'} sub={<CatChip name={r.category} />} /> },
    { key: 'no', header: 'Invoice no.', render: (r) => <span className={`em-code${r.status === 'CANCELLED' ? ' fin-strike' : ''}`}>{r.vendorInvoiceNo}</span> },
    { key: 'amount', header: 'Amount', num: true, render: (r) => <span className="hrf-money fp-amt">{formatINR(r.amountPaise)}</span> },
    {
      key: 'gst',
      header: gb ? 'Input VAT' : 'Input GST',
      num: true,
      render: (r) => gb ? (
        <span className="fp-tax">
          <span className="hrf-money">{formatINR(r.inputGstPaise)}</span>
          {r.gstSource === 'ESTIMATED' && <Badge title="Estimated as amount × rate / (100% + rate) — no VAT amount was found on the bill">est.</Badge>}
        </span>
      ) : (
        <span className="fp-tax" title={r.igstPaise ? `IGST ${inr2(r.igstPaise)}` : `CGST ${inr2(r.cgstPaise)} + SGST ${inr2(r.sgstPaise)}`}>
          <span className="hrf-money">{formatINR(r.inputGstPaise)}</span>
          {r.gstSource === 'ESTIMATED' && <Badge title="Estimated as amount × 18/118 — no GST amount was found on the bill">est.</Badge>}
        </span>
      ),
    },
    {
      key: 'itc',
      header: gb ? 'Reclaim' : 'ITC',
      render: (r) =>
        r.status === 'CANCELLED' ? (
          <span className="em-status s-exited"><i aria-hidden="true" />Cancelled</span>
        ) : r.itcEligible ? (
          <span className="em-status s-active"><i aria-hidden="true" />{gb ? 'Reclaimable' : 'Claimable'}</span>
        ) : gb ? (
          <span className="em-status s-deleted" title="VAT not reclaimable (business entertainment, zero-rated, or no supplier VAT number)"><i aria-hidden="true" />Not reclaimable</span>
        ) : (
          <span className="em-status s-deleted" title="Input tax credit is not claimable (blocked category or no vendor GSTIN)"><i aria-hidden="true" />No ITC</span>
        ),
    },
    {
      key: 'bill',
      header: 'Bill',
      render: (r) =>
        r.billFileId ? (
          <button
            className="fp-pdf"
            title="Preview the bill"
            onClick={(e) => {
              e.stopPropagation();
              setPreview(r);
            }}
          >
            <Icon name="fileText" size={13} />
            PDF
          </button>
        ) : (
          <span className="fin-muted">—</span>
        ),
    },
  ];

  return (
    <>
      <div className="fin-toolbar hrf-toolbar">
        <MonthSelect value={month} onChange={reset(setMonth)} allowAll label="Month" />
        <select className="input" aria-label="Category" value={categoryId} onChange={(e) => reset(setCategoryId)(e.target.value)}>
          <option value="">All categories</option>
          {opts.data?.categories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <select className="input" aria-label="Vendor" value={vendorId} onChange={(e) => reset(setVendorId)(e.target.value)}>
          <option value="">All vendors</option>
          {opts.data?.vendors.map((v) => (
            <option key={v.id} value={v.id}>{v.name}</option>
          ))}
        </select>
        <select className="input" aria-label={gb ? 'VAT reclaim' : 'Input tax credit'} value={itc} onChange={(e) => reset(setItc)(e.target.value as typeof itc)}>
          <option value="all">{gb ? 'VAT: all' : 'ITC: all'}</option>
          <option value="eligible">{gb ? 'VAT reclaimable' : 'ITC eligible'}</option>
          <option value="ineligible">{gb ? 'VAT not reclaimable' : 'ITC not claimable'}</option>
        </select>
        <input className="input grow" aria-label="Search purchases" placeholder="Search vendor or invoice no." value={q} onChange={(e) => reset(setQ)(e.target.value)} />
        {list.data && <span className="rc-count"><b className="tnum">{list.data.total}</b> {list.data.total === 1 ? 'bill' : 'bills'}</span>}
      </div>
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : list.data && list.data.items.length === 0 ? (
        <RcEmpty icon="cart" title={filtered ? 'No purchases match these filters' : 'No purchases yet'}>
          <span className="fp-empty-body">
            Record a purchase by uploading the bill — {gb ? 'supplier, amount and VAT' : 'vendor, amount and GST'} are read from it.
            <button className="btn btn-primary btn-sm" onClick={onRecord}><Icon name="upload" size={14} />Record purchase</button>
          </span>
        </RcEmpty>
      ) : (
        <div className={`rc-table em-table hrf-table fp-table${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={list.data?.items} rowKey={(r) => r.id} onRowClick={(r) => onOpen(r.id)} loading={list.isLoading} mobileCards empty="No purchases match these filters. Record a purchase by uploading the bill." />
        </div>
      )}
      {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />}
      {preview && (
        <Modal wide className={DLG} title={<RcDlgTitle icon="fileText" sub={`${preview.category} · ${formatDate(preview.billDate)}`}>{`${preview.vendorName} · ${preview.vendorInvoiceNo}`}</RcDlgTitle>} onClose={() => setPreview(null)} actions={<button className="btn btn-secondary" onClick={() => setPreview(null)}>Close</button>}>
          <DocFrame src={fileUrl(preview.billFileId) ?? ''} title="Bill" />
        </Modal>
      )}
    </>
  );
}

// ── Purchase detail ──────────────────────────────────────────────────────────

function PurchaseDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const gb = useMe().region === 'GB';
  const navigate = useNavigate();
  const q = useQuery({ queryKey: finKeys.purchase(id), queryFn: () => finApi.purchase(id) });
  const p = q.data;
  const [cancelling, setCancelling] = useState(false);
  const cancel = useAction((reason: string) => finApi.cancelPurchase(id, reason), { success: 'Purchase cancelled · voucher reversed', invalidate: FIN_ALL });
  return (
    <>
      <Modal wide className={`${DLG} hrf-dlg`} title={<RcDlgTitle icon="receipt" sub={p ? `${p.category} · ${formatDate(p.billDate)}` : undefined}>{p ? `${p.vendorName} · ${p.vendorInvoiceNo}` : 'Purchase'}</RcDlgTitle>} onClose={onClose} actions={<button className="btn btn-secondary" onClick={onClose}>Close</button>}>
        {!p ? (
          q.error ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <Loading />
        ) : (
          <div className="fin-split" data-screen-label="Purchase detail">
            <div className="fp-doc">{p.billFileId ? <DocFrame src={fileUrl(p.billFileId) ?? ''} title="Bill" /> : <div className="fp-nodoc"><Icon name="fileText" size={26} />No bill attached</div>}</div>
            <div className="stack" style={{ gap: 14 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className={`em-status ${p.status === 'CANCELLED' ? 's-exited' : 's-active'}`}><i aria-hidden="true" />{p.status === 'CANCELLED' ? 'Cancelled' : 'Recorded'}</span>
                {gb ? (
                  <span className={`em-status ${p.itcEligible ? 's-other' : 's-deleted'}`}><i aria-hidden="true" />{p.itcEligible ? 'VAT reclaimable' : 'VAT not reclaimable'}</span>
                ) : (
                  <span className={`em-status ${p.itcEligible ? 's-other' : 's-deleted'}`}><i aria-hidden="true" />{p.itcEligible ? `ITC in GSTR-3B ${finMonthLabel(p.itcPeriod)}` : 'ITC not claimable'}</span>
                )}
              </div>
              <div className="fp-sum">
                <div className="fp-sum-cell">
                  <small>{gb ? 'Amount (incl. VAT)' : 'Amount (incl. GST)'}</small>
                  <b className="tnum">{inr2(p.amountPaise)}</b>
                </div>
                <div className="fp-sum-cell">
                  <small>{gb ? 'Net amount' : 'Taxable value'}</small>
                  <b className="tnum">{inr2(p.taxablePaise)}</b>
                </div>
                <div className="fp-sum-cell hi">
                  <small>{gb ? 'Input VAT' : 'Input GST'}</small>
                  <b className="tnum">{inr2(p.inputGstPaise)}</b>
                </div>
              </div>
              <div className="fin-kv hrf-kv">
                <span>Vendor</span>
                <span>
                  {p.vendorName}
                  <div className="fin-muted fin-small">{gb ? (p.vendorGstin ? `VAT no. ${formatUkVatNumber(p.vendorGstin)}` : 'No VAT number') : p.vendorGstin ? `GSTIN ${p.vendorGstin}` : 'Unregistered (no GSTIN)'}</div>
                </span>
                <span>Bill date</span>
                <span>{formatDate(p.billDate)} · FY {p.fy}</span>
                <span>Category</span>
                <span>{p.category}</span>
                <span>{gb ? 'Amount (incl. VAT)' : 'Amount (incl. GST)'}</span>
                <span className="tnum">{inr2(p.amountPaise)}</span>
                <span>{gb ? 'Net amount' : 'Taxable value'}</span>
                <span className="tnum">{inr2(p.taxablePaise)}</span>
                <span>{gb ? 'Input VAT' : 'Input GST'}</span>
                <span className="tnum">
                  {gb ? `${inr2(p.inputGstPaise)} · ${p.gstRateBp / 100}% VAT` : <>{inr2(p.inputGstPaise)} · {p.supplyType === 'INTRA' ? `CGST ${inr2(p.cgstPaise)} + SGST ${inr2(p.sgstPaise)}` : `IGST ${inr2(p.igstPaise)}`}</>}
                </span>
                <span>{gb ? 'VAT captured' : 'GST captured'}</span>
                <span>{p.gstSource === 'OCR' ? `From the bill${p.ocrConfidence !== null ? ` (${Math.round(p.ocrConfidence * 100)}% confidence)` : ''}` : p.gstSource === 'MANUAL' ? 'Entered manually' : gb ? `Estimated (amount × ${p.gstRateBp / 100}/${100 + p.gstRateBp / 100})` : 'Estimated (amount × 18/118)'}</span>
                <span>Paid via</span>
                <span>{p.paidVia === 'UNPAID' ? 'Unpaid — payable to vendor' : p.paidVia === 'CASH' ? 'Cash' : 'Bank'}</span>
                {p.voucherNumber && (
                  <>
                    <span>Ledger</span>
                    <span className="fp-links">
                      <button className="fp-linkbtn" onClick={() => navigate(`/ledger?voucher=${p.voucherId}`)}><Icon name="book" size={13} />{p.voucherNumber}<Icon name="arrowRight" size={12} /></button>
                      {p.filingDocumentId && (
                        <button className="fp-linkbtn" onClick={() => navigate(`/filing?q=${encodeURIComponent(p.vendorInvoiceNo)}`)}><Icon name="archive" size={13} />Filing cabinet<Icon name="arrowRight" size={12} /></button>
                      )}
                    </span>
                  </>
                )}
                {p.notes && (
                  <>
                    <span>Notes</span>
                    <span>{p.notes}</span>
                  </>
                )}
              </div>
              {p.status !== 'CANCELLED' && (
                <div className="fin-actions">
                  <button className="btn btn-ghost btn-sm hrf-danger" onClick={() => setCancelling(true)}><Icon name="xCircle" size={14} />Cancel purchase</button>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
      {p && cancelling && (
        <ReasonDialog
          title={<RcDlgTitle icon="xCircle" sub="The voucher is reversed — this cannot be undone">{`Cancel ${p.vendorName} ${p.vendorInvoiceNo}?`}</RcDlgTitle>}
          body={gb ? 'The purchase voucher is reversed in the ledger and the input VAT drops out of the VAT return.' : 'The purchase voucher is reversed in the ledger and the input GST drops out of GSTR-3B.'}
          confirmLabel="Cancel purchase"
          danger
          onConfirm={(reason) => cancel.mutateAsync(reason)}
          onClose={() => setCancelling(false)}
        />
      )}
    </>
  );
}

// ── Record purchase (FORMS.purchase) ─────────────────────────────────────────

function RecordPurchaseForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const gb = useMe().region === 'GB';
  const tax = gb ? 'VAT' : 'GST';
  const qc = useQueryClient();
  const { toast } = useToast();
  const opts = useQuery({ queryKey: finKeys.purchaseOptions, queryFn: finApi.purchaseOptions });
  const o = opts.data;
  const [file, setFile] = useState<File | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [ex, setEx] = useState<BillExtraction | null>(null);
  const [fromBill, setFromBill] = useState<Set<string>>(new Set());
  const [vendorName, setVendorName] = useState('');
  const [vendorGstin, setVendorGstin] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [billDate, setBillDate] = useState(todayKey());
  const [amount, setAmount] = useState('');
  const [gst, setGst] = useState('');
  const [gstSource, setGstSource] = useState<'OCR' | 'ESTIMATED' | 'MANUAL'>('ESTIMATED');
  const [categoryId, setCategoryId] = useState('');
  const [paidVia, setPaidVia] = useState<'BANK' | 'CASH' | 'UNPAID'>('BANK');
  const [notes, setNotes] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cat = o?.categories.find((c) => c.id === categoryId) ?? o?.categories[0];
  const amountPaise = rupeesToPaise(amount);
  const estimated = Number.isFinite(amountPaise) && amountPaise > 0 ? (gb ? ukEstimateInputVat(amountPaise, cat?.defaultGstRateBp ?? 2000) : finEstimateInputGst(amountPaise, cat?.defaultGstRateBp ?? 1800)) : 0;
  const gstPaise = gstSource === 'ESTIMATED' ? estimated : rupeesToPaise(gst);
  const knownVendor = o?.vendors.find((v) => v.name.toLowerCase() === vendorName.trim().toLowerCase());
  const gstinValue = (gb ? normalizeUkVatNumber(vendorGstin) : vendorGstin.trim().toUpperCase()) || knownVendor?.gstin || '';
  const vendorState = knownVendor?.stateCode || stateOf(gstinValue);
  const supply = finDeriveSupplyType(o?.tenantStateCode, vendorState);
  const split = finSplitInputGst(Number.isFinite(gstPaise) ? gstPaise : 0, supply);
  const itcOk = !!cat?.itcEligibleDefault && !!gstinValue;
  const lowConfidence = !!ex && ex.textFound && ex.confidence < 0.8 && fromBill.size > 0;
  const low = (k: string) => lowConfidence && fromBill.has(k);
  const fromBadge = (k: string) => (fromBill.has(k) ? <Badge low={lowConfidence}>from bill{ex ? ` ${Math.round(ex.confidence * 100)}%` : ''}</Badge> : null);

  async function onFile(f: File | null) {
    setFile(f);
    setFileId(null);
    setEx(null);
    setFromBill(new Set());
    setConfirmed(false);
    setFormError(null);
    if (!f) return;
    setReading(true);
    try {
      const up = await uploadFile(f, 'bill');
      setFileId(up.id);
      const r = await finApi.extractBill(up.id, cat?.id ?? null);
      setEx(r);
      const filled = new Set<string>();
      if (r.vendorName) {
        setVendorName(r.vendorName);
        filled.add('vendor');
      }
      if (r.vendorGstin) {
        setVendorGstin(r.vendorGstin);
        filled.add('gstin');
      }
      if (r.invoiceNo) {
        setInvoiceNo(r.invoiceNo);
        filled.add('invoiceNo');
      }
      if (r.billDate) {
        setBillDate(r.billDate);
        filled.add('billDate');
      }
      if (r.amountPaise) {
        setAmount(paiseToRupeesText(r.amountPaise));
        filled.add('amount');
      }
      if (r.source === 'OCR' && r.inputGstPaise !== null) {
        setGst(paiseToRupeesText(r.inputGstPaise));
        setGstSource('OCR');
        filled.add('gst');
      } else setGstSource('ESTIMATED');
      setFromBill(filled);
    } catch (e) {
      setFormError(errorText(e));
    } finally {
      setReading(false);
    }
  }

  async function submit() {
    const errs: Record<string, string> = {};
    if (!fileId) errs.billFileId = file ? 'The bill is still uploading' : 'Upload the bill';
    if (vendorName.trim().length < 2) errs.vendorName = 'Vendor is required';
    if (gb) {
      if (vendorGstin.trim() && !isValidUkVatNumber(vendorGstin)) errs.vendorGstin = 'Enter a valid UK VAT number, e.g. GB123456789';
    } else if (vendorGstin.trim() && !GSTIN_RE.test(vendorGstin.trim().toUpperCase())) errs.vendorGstin = 'Enter a valid 15-character GSTIN';
    if (!invoiceNo.trim()) errs.vendorInvoiceNo = 'Invoice no. is required';
    if (!billDate) errs.billDate = 'Bill date is required';
    else if (billDate > todayKey()) errs.billDate = 'Bill date cannot be in the future';
    if (!(amountPaise > 0)) errs.amountPaise = 'Amount must be more than zero';
    if (gstSource !== 'ESTIMATED' && !(gstPaise >= 0)) errs.inputGstPaise = `Enter the ${tax} amount`;
    if (!cat) errs.categoryId = 'Category is required';
    if (lowConfidence && !confirmed) errs.confirm = 'Check the highlighted values and confirm';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setFormError(null);
    try {
      const r = await finApi.createPurchase({
        vendorName: vendorName.trim(),
        vendorGstin: (gb ? normalizeUkVatNumber(vendorGstin) : vendorGstin.trim().toUpperCase()) || null,
        vendorInvoiceNo: invoiceNo.trim(),
        billDate,
        amountPaise,
        inputGstPaise: gstSource === 'ESTIMATED' ? null : gstPaise,
        gstSource,
        ocrConfidence: ex?.textFound ? ex.confidence : null,
        categoryId: cat!.id,
        billFileId: fileId!,
        paidVia,
        notes: notes.trim() || null,
      });
      void qc.invalidateQueries({ queryKey: finKeys.all });
      toast(`Saved · input ${tax} ${formatINR(r.inputGstPaise)} captured`);
      onSaved(r.id);
      onClose();
    } catch (e) {
      setErrors(fieldErrors(e));
      setFormError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      wide
      className={`${DLG} fp-record`}
      title={<RcDlgTitle icon="upload" sub={`Upload the bill — vendor, invoice no., amount and ${tax} are read from it`}>Record purchase</RcDlgTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || reading || !o} onClick={() => void submit()}>{busy ? 'Saving…' : <><Icon name="check" size={15} />Save purchase</>}</button>
        </>
      }
    >
      {!o ? (
        opts.error ? <ErrorBlock error={opts.error} retry={() => void opts.refetch()} /> : <Loading />
      ) : (
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field span2 label="Bill" error={errors.billFileId} hint={reading ? 'Reading the bill…' : ex ? (ex.textFound ? `Read from the bill · ${Math.round(ex.confidence * 100)}% of fields found` : gb ? 'No text layer found (scanned bill) — VAT is estimated from the category rate' : 'No text layer found (scanned bill) — GST is estimated as amount × 18/118') : `Upload the PDF first — vendor, invoice no., amount and ${tax} are read from it`}>
            <FileDrop file={file} onFile={(f) => void onFile(f)} accept="application/pdf,image/png,image/jpeg,image/webp" label="Drop the bill (PDF or photo) or browse" />
          </Field>
          {(reading || ex) && (
            <div className={`fp-scan span-2${reading ? ' busy' : ex && ex.textFound ? (lowConfidence ? ' warn' : ' ok') : ' est'}`} role="status">
              <span className="fp-scan-ic" aria-hidden="true"><Icon name={reading ? 'refresh' : ex && ex.textFound ? (lowConfidence ? 'alert' : 'sparkle') : 'hourglass'} size={16} /></span>
              <span>
                {reading
                  ? 'Reading the bill…'
                  : ex && ex.textFound
                    ? `Read from the bill · ${Math.round(ex.confidence * 100)}% of fields found${lowConfidence ? ' — check the highlighted values' : ''}`
                    : `No text layer found (scanned bill) — ${tax} is estimated`}
              </span>
              {!reading && ex?.textFound && <span className="fp-scan-bar" aria-hidden="true"><i style={{ width: `${Math.round(ex.confidence * 100)}%` }} /></span>}
            </div>
          )}
          {ex?.duplicateOf && <div className="fin-warn span-2"><Icon name="alert" size={15} />Possible duplicate:{ex.vendorName} bill {ex.duplicateOf.vendorInvoiceNo} is already recorded this financial year.</div>}
          <Field label="Vendor" htmlFor="pur-vendor" error={errors.vendorName} badge={fromBadge('vendor')} low={low('vendor')}>
            <input id="pur-vendor" className="input" list="pur-vendors" value={vendorName} onChange={(e) => setVendorName(e.target.value)} placeholder="Pick or type a new vendor" />
            <datalist id="pur-vendors">
              {o.vendors.map((v) => (
                <option key={v.id} value={v.name} />
              ))}
            </datalist>
          </Field>
          <Field label="Invoice no." htmlFor="pur-no" error={errors.vendorInvoiceNo} badge={fromBadge('invoiceNo')} low={low('invoiceNo')}>
            <input id="pur-no" className="input" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
          </Field>
          <Field label={`Amount (incl. ${tax})`} htmlFor="pur-amt" error={errors.amountPaise} badge={fromBadge('amount')} low={low('amount')}>
            <input id="pur-amt" className="input" inputMode="decimal" placeholder={currencySymbol()} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field
            label={`Input ${tax} (auto)`}
            htmlFor="pur-gst"
            error={errors.inputGstPaise}
            badge={gstSource === 'ESTIMATED' ? <Badge title="amount × rate / (100 + rate)">estimated</Badge> : gstSource === 'OCR' ? fromBadge('gst') : <Badge>edited</Badge>}
            low={low('gst')}
            hint={
              gstSource !== 'ESTIMATED' ? (
                <button type="button" className="fin-link fp-mini-link" onClick={() => setGstSource('ESTIMATED')}><Icon name="rotate" size={12} />Use estimate ({formatINR(estimated, { decimals: true })})</button>
              ) : (
                `${(cat?.defaultGstRateBp ?? (gb ? 2000 : 1800)) / 100}% ${tax} included in the amount`
              )
            }
          >
            <input
              id="pur-gst"
              className="input"
              inputMode="decimal"
              value={gstSource === 'ESTIMATED' ? (estimated ? paiseToRupeesText(estimated) : '') : gst}
              onChange={(e) => {
                setGst(e.target.value);
                setGstSource('MANUAL');
              }}
            />
          </Field>
          <Field label="Category" htmlFor="pur-cat" error={errors.categoryId}>
            <select id="pur-cat" className="input" value={cat?.id ?? ''} onChange={(e) => setCategoryId(e.target.value)}>
              {o.categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Bill date" htmlFor="pur-date" error={errors.billDate} badge={fromBadge('billDate')} low={low('billDate')}>
            <input id="pur-date" type="date" className="input" max={todayKey()} value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </Field>
          {gb ? (
            <Field label="Supplier VAT number" htmlFor="pur-gstin" error={errors.vendorGstin} badge={fromBadge('gstin')} low={low('gstin')} hint={knownVendor?.gstin && !vendorGstin ? `From supplier list: ${formatUkVatNumber(knownVendor.gstin)}` : undefined}>
              <input id="pur-gstin" className="input" value={vendorGstin} onChange={(e) => setVendorGstin(e.target.value.toUpperCase())} placeholder="Optional — needed to reclaim VAT, e.g. GB123456789" maxLength={20} />
            </Field>
          ) : (
          <Field label="Vendor GSTIN" htmlFor="pur-gstin" error={errors.vendorGstin} badge={fromBadge('gstin')} low={low('gstin')} hint={knownVendor?.gstin && !vendorGstin ? `From vendor master: ${knownVendor.gstin}` : undefined}>
            <input id="pur-gstin" className="input" value={vendorGstin} onChange={(e) => setVendorGstin(e.target.value.toUpperCase())} placeholder="Optional — needed to claim ITC" maxLength={15} />
          </Field>
          )}
          <Field label="Paid via" htmlFor="pur-paid">
            <select id="pur-paid" className="input" value={paidVia} onChange={(e) => setPaidVia(e.target.value as typeof paidVia)}>
              <option value="BANK">Bank</option>
              <option value="CASH">Cash</option>
              <option value="UNPAID">Unpaid (payable to vendor)</option>
            </select>
          </Field>
          {gb ? (
            <div className="fin-preview fp-preview span-2">
              <span className="fp-preview-h"><Icon name="layers" size={14} />VAT breakdown</span>
              <span>Net amount</span>
              <span>{inr2(Math.max(0, (amountPaise || 0) - (gstPaise || 0)))}</span>
              <span>VAT</span>
              <span>{inr2(Number.isFinite(gstPaise) ? gstPaise : 0)}</span>
              <span>VAT reclaim</span>
              <span>{itcOk && gstPaise > 0 ? 'Reclaimable on the VAT return (box 4)' : !cat?.itcEligibleDefault ? 'Not reclaimable for this category (e.g. business entertainment)' : gstPaise > 0 ? 'Not reclaimable without the supplier VAT number' : 'No VAT on this bill'}</span>
            </div>
          ) : (
          <div className="fin-preview fp-preview span-2">
            <span className="fp-preview-h"><Icon name="layers" size={14} />GST breakdown · {supply === 'INTRA' ? 'intra-state' : 'inter-state'}</span>
            <span>Taxable value</span>
            <span>{inr2(Math.max(0, (amountPaise || 0) - (gstPaise || 0)))}</span>
            {supply === 'INTRA' ? (
              <>
                <span>CGST · SGST</span>
                <span>{inr2(split.cgstPaise)} · {inr2(split.sgstPaise)}</span>
              </>
            ) : (
              <>
                <span>IGST</span>
                <span>{inr2(split.igstPaise)}</span>
              </>
            )}
            <span>Input tax credit</span>
            <span>{itcOk ? `Claimable in GSTR-3B ${finMonthLabel((billDate || todayKey()).slice(0, 7))}` : !cat?.itcEligibleDefault ? 'Blocked for this category (Sec 17(5))' : 'Not claimable without the vendor GSTIN'}</span>
          </div>
          )}
          <Field span2 label="Notes" htmlFor="pur-notes">
            <input id="pur-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional — shown as the voucher narration" />
          </Field>
          {lowConfidence && (
            <div className="span-2 fp-confirm">
              <label className="radio">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                <span className="dot" style={{ borderRadius: 3 }} />
                I've checked the highlighted values read from the bill
              </label>
              {errors.confirm && <div className="field-error">{errors.confirm}</div>}
            </div>
          )}
          <button type="submit" hidden />
        </form>
      )}
      {formError && <div className="field-error" role="alert">{formError}</div>}
    </Modal>
  );
}

// ── GSTR-3B summary ──────────────────────────────────────────────────────────

function Gstr3bTab() {
  const [month, setMonth, reportEmpty] = useFallbackMonth();
  const q = useQuery({ queryKey: finKeys.gstr3b(month), queryFn: () => finApi.gstr3b(month) });
  const csv = useAction(() => finApi.gstr3bCsv(month), {});
  const file = useAction(() => finApi.fileGstr3b(month), { success: (r) => `Saved to Filing cabinet › GST returns · ${r.title}`, invalidate: FIN_ALL });
  const s = q.data;
  useReportEmpty(reportEmpty, s ? s.outward.invoices === 0 && s.itc.bills === 0 : undefined);
  const r = (p: number) => inr2(p);
  return (
    <div className="stack" style={{ gap: 14 }} data-screen-label="GSTR-3B summary">
      <div className="fin-toolbar hrf-toolbar">
        <MonthSelect value={month} onChange={setMonth} label="Return period" />
        <span className="spacer" />
        <button className="btn btn-secondary fp-tbtn" onClick={() => csv.mutate(undefined)}><Icon name="download" size={15} />Download CSV</button>
        <button className="btn btn-primary fp-tbtn" disabled={file.isPending} onClick={() => file.mutate(undefined)}><Icon name="archive" size={15} />{file.isPending ? 'Saving…' : 'Save to Filing cabinet'}</button>
      </div>
      {!s ? (
        q.error ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <Loading />
      ) : (
        <>
          <div className="fp-stats">
            <StatCard tone="blue" icon="trendingUp" label="Output tax" value={formatINRKpi(s.outward.igstPaise + s.outward.cgstPaise + s.outward.sgstPaise)} sub={`${s.outward.invoices} invoices${s.outward.creditNotes ? ` · ${s.outward.creditNotes} credit notes` : ''}`} />
            <StatCard tone="green" icon="checkCircle" label="Input tax credit" value={formatINRKpi(s.itc.totalPaise)} sub={`${s.itc.bills} bills`} />
            <StatCard tone={s.payable.totalPaise > 0 ? 'amber' : 'green'} icon="wallet" label="Net GST payable" value={formatINRKpi(s.payable.totalPaise)} sub={`in cash · ${s.monthLabel}`} />
          </div>
          <div className="rc-table em-table hrf-table fp-return">
            <table className="table">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Description</th>
                  <th className="num">Taxable value</th>
                  <th className="num">IGST</th>
                  <th className="num">CGST</th>
                  <th className="num">SGST</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><span className="em-code">3.1(a)</span></td>
                  <td className="fp-desc">Outward taxable supplies</td>
                  <td className="num hrf-money">{r(s.outward.taxablePaise)}</td>
                  <td className="num hrf-money">{r(s.outward.igstPaise)}</td>
                  <td className="num hrf-money">{r(s.outward.cgstPaise)}</td>
                  <td className="num hrf-money">{r(s.outward.sgstPaise)}</td>
                </tr>
                <tr>
                  <td><span className="em-code">4(A)(5)</span></td>
                  <td className="fp-desc">All other ITC</td>
                  <td className="num fin-muted">—</td>
                  <td className="num hrf-money hrf-cr">{r(s.itc.igstPaise)}</td>
                  <td className="num hrf-money hrf-cr">{r(s.itc.cgstPaise)}</td>
                  <td className="num hrf-money hrf-cr">{r(s.itc.sgstPaise)}</td>
                </tr>
                <tr className="fin-dim">
                  <td><span className="em-code">4(D)(2)</span></td>
                  <td className="fp-desc">Ineligible ITC — Sec 17(5) (not claimed)</td>
                  <td className="num">—</td>
                  <td className="num hrf-money" colSpan={3}>{r(s.ineligibleItcPaise)}</td>
                </tr>
                <tr className="hrf-total">
                  <td>6.1</td>
                  <td>Net tax payable in cash</td>
                  <td className="num">—</td>
                  <td className="num">{r(s.payable.igstPaise)}</td>
                  <td className="num">{r(s.payable.cgstPaise)}</td>
                  <td className="num">{r(s.payable.sgstPaise)}</td>
                </tr>
                <tr className="fin-dim">
                  <td><span className="em-code">—</span></td>
                  <td className="fp-desc">ITC carried forward</td>
                  <td className="num">—</td>
                  <td className="num hrf-money">{r(s.carryForward.igstPaise)}</td>
                  <td className="num hrf-money">{r(s.carryForward.cgstPaise)}</td>
                  <td className="num hrf-money">{r(s.carryForward.sgstPaise)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <Panel icon="gitBranch" title="ITC utilisation" count={s.utilisation.length}>
            {s.utilisation.length ? (
              <div className="fp-flow">
                {s.utilisation.map((u, i) => (
                  <div key={i} className="fp-flow-row">
                    <span className="fp-tax-chip">{u.from}</span>
                    <span className="fp-flow-arrow" aria-hidden="true"><Icon name="arrowRight" size={14} /></span>
                    <span className="fp-tax-chip to">{u.to}</span>
                    <span className="fp-flow-amt hrf-money">{inr2(u.amountPaise)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="fp-none">No credit used this period.</div>
            )}
            <div className="rc-note fp-note"><Icon name="listChecks" size={15} />Order: IGST credit → IGST, CGST, SGST; CGST credit → CGST, IGST; SGST credit → SGST, IGST. CGST and SGST credits never cross.</div>
          </Panel>
        </>
      )}
    </div>
  );
}

// ── UK VAT return (region GB) ────────────────────────────────────────────────

/** "2026-12" minus n months. */
const shiftMonth = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 - n, 1));
  return d.toISOString().slice(0, 7);
};

function VatReturnTab() {
  const [period, setPeriod] = useState<string | undefined>(undefined);
  const [anchor, setAnchor] = useState<string | null>(null);
  const q = useQuery({ queryKey: finKeys.vatReturn(period), queryFn: () => finApi.vatReturn(period) });
  const s = q.data;
  if (s && !anchor) setAnchor(s.period);
  const current = period ?? s?.period ?? '';
  const csv = useAction(() => finApi.vatReturnCsv(current), {});
  const file = useAction(() => finApi.fileVatReturn(current), { success: (r) => `Saved to Filing cabinet › VAT returns · ${r.title}`, invalidate: FIN_ALL });
  const options = anchor ? [0, 3, 6, 9, 12, 15].map((n) => shiftMonth(anchor, n)) : [];
  const wholeBoxes = new Set(['box6', 'box7', 'box8', 'box9']);
  return (
    <div className="stack" style={{ gap: 14 }} data-screen-label="VAT return">
      <div className="fin-toolbar hrf-toolbar">
        <select className="input" aria-label="VAT quarter" value={current} onChange={(e) => setPeriod(e.target.value)} style={{ width: 'auto' }}>
          {options.map((m) => (
            <option key={m} value={m}>Quarter ending {finMonthLabel(m)}</option>
          ))}
        </select>
        <span className="spacer" />
        <button className="btn btn-secondary fp-tbtn" disabled={!current} onClick={() => csv.mutate(undefined)}><Icon name="download" size={15} />Download CSV</button>
        <button className="btn btn-primary fp-tbtn" disabled={file.isPending || !current} onClick={() => file.mutate(undefined)}><Icon name="archive" size={15} />{file.isPending ? 'Saving…' : 'Save to Filing cabinet'}</button>
      </div>
      {!s ? (
        q.error ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <Loading />
      ) : (
        <>
          <div className="fp-stats">
            <StatCard tone="blue" icon="trendingUp" label="VAT on sales (box 1)" value={formatINRKpi(s.boxes.box1)} sub={`${s.invoices} invoices${s.creditNotes ? ` · ${s.creditNotes} credit notes` : ''}`} />
            <StatCard tone="green" icon="checkCircle" label="VAT reclaimed (box 4)" value={formatINRKpi(s.boxes.box4)} sub={`${s.bills} bills`} />
            <StatCard tone={s.netPence >= 0 ? 'amber' : 'violet'} icon="wallet" label={s.netPence >= 0 ? 'Net VAT to pay (box 5)' : 'VAT repayment due (box 5)'} value={formatINRKpi(s.boxes.box5)} sub={`${s.periodLabel} · due ${formatDate(s.dueDate)}`} />
          </div>
          <div className="rc-table em-table hrf-table fp-return">
            <table className="table">
              <thead>
                <tr>
                  <th>Box</th>
                  <th>Description</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(UK_VAT_BOX_LABELS) as (keyof UkVatBoxes)[]).map((k) => (
                  <tr key={k} className={k === 'box5' ? 'hrf-total' : ['box2', 'box8', 'box9'].includes(k) ? 'fin-dim' : undefined}>
                    <td>{k === 'box5' ? k.slice(3) : <span className="fp-box tnum">{k.slice(3)}</span>}</td>
                    <td className="fp-desc">{UK_VAT_BOX_LABELS[k]}</td>
                    <td className="num hrf-money">{wholeBoxes.has(k) ? formatINR(s.boxes[k]) : inr2(s.boxes[k])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {s.nonReclaimablePence > 0 && <div className="rc-note fp-note warn"><Icon name="alert" size={15} />VAT not reclaimed (business entertainment or no supplier VAT number): <b className="tnum">{inr2(s.nonReclaimablePence)}</b></div>}
          <div className="rc-note fp-note"><Icon name="listChecks" size={15} />Boxes 6–9 are whole pounds. Boxes 2, 8 and 9 apply only to Northern Ireland goods movements with the EU. Submit the return through Making Tax Digital compatible software.</div>
        </>
      )}
    </div>
  );
}

// ── Masters: vendors & purchase categories ───────────────────────────────────

const STATE_OPTIONS = Object.entries(FIN_GST_STATES).map(([code, name]) => ({ value: code, label: `${code} · ${name}` }));
const RATE_OPTIONS = [0, 500, 1200, 1800, 2800].map((bp) => ({ value: String(bp), label: `${bp / 100}%` }));
const UK_RATE_OPTIONS = [2000, 500, 0].map((bp) => ({ value: String(bp), label: `${bp / 100}%` }));

function MastersTab() {
  const gb = useMe().region === 'GB';
  const vendors = useQuery({ queryKey: finKeys.vendors, queryFn: finApi.vendors });
  const categories = useQuery({ queryKey: finKeys.categories, queryFn: finApi.categories });
  const accounts = useQuery({ queryKey: finKeys.accounts, queryFn: finApi.accounts });
  const qc = useQueryClient();
  const { toast } = useToast();
  const [vendor, setVendor] = useState<FinVendorRow | 'new' | null>(null);
  const [category, setCategory] = useState<PurchaseCategoryRow | 'new' | null>(null);
  const ledgerOptions = useMemo(() => (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive && (a.type === 'EXPENSE' || a.type === 'ASSET') && !a.partyType).map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` })), [accounts.data]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['finance', 'purchases'] });

  const vendorFields: FieldDef[] = gb
    ? [
        { name: 'name', label: 'Supplier name', type: 'text', required: true, span: 2 },
        { name: 'gstin', label: 'VAT number', type: 'text', placeholder: 'e.g. GB123456789' },
        { name: 'email', label: 'Email', type: 'email' },
      ]
    : [
    { name: 'name', label: 'Vendor name', type: 'text', required: true, span: 2 },
    { name: 'gstin', label: 'GSTIN', type: 'text', placeholder: '15 characters' },
    { name: 'pan', label: 'PAN', type: 'text', placeholder: 'Taken from the GSTIN if blank' },
    { name: 'stateCode', label: 'State', type: 'select', options: STATE_OPTIONS, placeholder: 'From GSTIN' },
    { name: 'email', label: 'Email', type: 'email' },
  ];
  const categoryFields: FieldDef[] = [
    { name: 'name', label: 'Category name', type: 'text', required: true },
    { name: 'accountId', label: 'Expense ledger', type: 'select', required: true, options: ledgerOptions },
    { name: 'defaultGstRateBp', label: gb ? 'Default VAT rate' : 'Default GST rate', type: 'select', required: true, options: gb ? UK_RATE_OPTIONS : RATE_OPTIONS },
    { name: 'itcEligibleDefault', label: gb ? 'VAT reclaimable' : 'Input tax credit eligible', type: 'checkbox' },
    { name: 'createsAsset', label: 'Creates an asset record', type: 'checkbox' },
    ...(category && category !== 'new' ? [{ name: 'isActive', label: 'Active', type: 'checkbox' as const }] : []),
  ];
  const vCols: Column<FinVendorRow>[] = gb
    ? [
        { key: 'name', header: 'Supplier', render: (v) => <NameTile name={v.name} sub={v.email ?? undefined} /> },
        { key: 'gstin', header: 'VAT number', render: (v) => (v.gstin ? <span className="em-code">{formatUkVatNumber(v.gstin)}</span> : <span className="em-status s-exited"><i aria-hidden="true" />Not VAT registered</span>) },
        { key: 'email', header: 'Email', render: (v) => (v.email ? <span className="fp-mail">{v.email}</span> : <span className="fin-muted">—</span>) },
        { key: 'bills', header: 'Bills', num: true, render: (v) => <span className="fp-count tnum">{v.bills}</span> },
        { key: 'spend', header: 'Spend', num: true, render: (v) => <span className="hrf-money fp-amt">{formatINR(v.spendPaise)}</span> },
      ]
    : [
    { key: 'name', header: 'Vendor', render: (v) => <NameTile name={v.name} sub={v.pan ? `PAN ${v.pan}` : undefined} /> },
    { key: 'gstin', header: 'GSTIN', render: (v) => (v.gstin ? <span className="em-code">{v.gstin}</span> : <span className="em-status s-exited"><i aria-hidden="true" />Unregistered</span>) },
    { key: 'state', header: 'State', render: (v) => (v.stateCode ? <span className="fp-state"><Icon name="mapPin" size={13} />{FIN_GST_STATES[v.stateCode] ?? v.stateCode}</span> : <span className="fin-muted">—</span>) },
    { key: 'email', header: 'Email', render: (v) => (v.email ? <span className="fp-mail">{v.email}</span> : <span className="fin-muted">—</span>) },
    { key: 'bills', header: 'Bills', num: true, render: (v) => <span className="fp-count tnum">{v.bills}</span> },
    { key: 'spend', header: 'Spend', num: true, render: (v) => <span className="hrf-money fp-amt">{formatINR(v.spendPaise)}</span> },
  ];
  const cCols: Column<PurchaseCategoryRow>[] = [
    { key: 'name', header: 'Category', render: (c) => <span className={`fp-catname${c.isActive ? '' : ' off'}`}><CatChip name={c.name} />{!c.isActive && <span className="em-status s-exited"><i aria-hidden="true" />Inactive</span>}</span> },
    { key: 'ledger', header: 'Ledger', render: (c) => <span className="hrf-acct">{c.accountName}</span> },
    { key: 'rate', header: gb ? 'VAT' : 'GST', num: true, render: (c) => <span className="fp-rate tnum">{c.defaultGstRateBp / 100}%</span> },
    { key: 'itc', header: gb ? 'Reclaim' : 'ITC', render: (c) => (c.itcEligibleDefault ? <span className="em-status s-active"><i aria-hidden="true" />{gb ? 'Reclaimable' : 'Eligible'}</span> : <span className="em-status s-deleted"><i aria-hidden="true" />{gb ? 'Not reclaimable' : 'Blocked'}</span>) },
    { key: 'asset', header: 'Asset', render: (c) => (c.createsAsset ? <span className="em-status s-intern"><i aria-hidden="true" />Creates asset</span> : <span className="fin-muted">—</span>) },
    { key: 'bills', header: 'Bills', num: true, render: (c) => <span className="fp-count tnum">{c.bills}</span> },
  ];
  return (
    <div className="stack" style={{ gap: 18 }}>
      <Panel icon="building" title={gb ? 'Suppliers' : 'Vendors'} count={vendors.data?.length} actions={<button className="btn btn-primary btn-sm fp-tbtn" onClick={() => setVendor('new')}><Icon name="plus" size={14} />{gb ? 'Add supplier' : 'Add vendor'}</button>}>
        {vendors.error ? (
          <ErrorBlock error={vendors.error} />
        ) : vendors.data && vendors.data.length === 0 ? (
          <RcEmpty icon="building" title={gb ? 'No suppliers yet' : 'No vendors yet'}>They are added when you record a purchase.</RcEmpty>
        ) : (
          <div className="rc-table em-table hrf-table fp-table">
            <DataTable columns={vCols} rows={vendors.data} rowKey={(v) => v.id} onRowClick={setVendor} loading={vendors.isLoading} mobileCards empty="No vendors yet — they are added when you record a purchase." />
          </div>
        )}
      </Panel>
      <Panel icon="tag" title="Purchase categories" count={categories.data?.length} actions={<button className="btn btn-primary btn-sm fp-tbtn" onClick={() => setCategory('new')}><Icon name="plus" size={14} />Add category</button>}>
        {categories.error ? (
          <ErrorBlock error={categories.error} />
        ) : (
          <div className="rc-table em-table hrf-table fp-table">
            <DataTable columns={cCols} rows={categories.data} rowKey={(c) => c.id} onRowClick={setCategory} loading={categories.isLoading} mobileCards />
          </div>
        )}
      </Panel>
      {vendor && (
        <FormModal
          className={DLG}
          title={<RcDlgTitle icon="building" sub={gb ? 'VAT number is needed to reclaim input VAT' : 'GSTIN is needed to claim input tax credit'}>{vendor === 'new' ? 'Add vendor' : `Edit ${vendor.name}`}</RcDlgTitle>}
          fields={vendorFields}
          submitLabel="Save"
          initial={vendor === 'new' ? {} : { name: vendor.name, gstin: vendor.gstin ?? '', pan: vendor.pan ?? '', stateCode: vendor.stateCode ?? '', email: vendor.email ?? '' }}
          onSubmit={async (v) => {
            const body = gb
              ? { name: v.name, gstin: v.gstin ? normalizeUkVatNumber(String(v.gstin)) : null, email: v.email || null }
              : { name: v.name, gstin: v.gstin ? String(v.gstin).toUpperCase() : null, pan: v.pan || null, stateCode: v.stateCode || null, email: v.email || null };
            if (vendor === 'new') await finApi.createVendor(body);
            else await finApi.updateVendor(vendor.id, body);
            refresh();
            toast('Saved');
          }}
          onClose={() => setVendor(null)}
        />
      )}
      {category && (
        <FormModal
          className={DLG}
          title={<RcDlgTitle icon="tag" sub="Expense ledger, default tax rate and credit rules for bills in this category">{category === 'new' ? 'Add purchase category' : `Edit ${category.name}`}</RcDlgTitle>}
          fields={categoryFields}
          submitLabel="Save"
          initial={
            category === 'new'
              ? { defaultGstRateBp: gb ? '2000' : '1800', itcEligibleDefault: true, accountId: ledgerOptions[0]?.value }
              : { name: category.name, accountId: category.accountId, defaultGstRateBp: String(category.defaultGstRateBp), itcEligibleDefault: category.itcEligibleDefault, createsAsset: category.createsAsset, isActive: category.isActive }
          }
          onSubmit={async (v) => {
            const body = { name: v.name, accountId: v.accountId, defaultGstRateBp: Number(v.defaultGstRateBp), itcEligibleDefault: !!v.itcEligibleDefault, createsAsset: !!v.createsAsset, ...(category === 'new' ? {} : { isActive: !!v.isActive }) };
            if (category === 'new') await finApi.createCategory(body);
            else await finApi.updateCategory(category.id, body);
            refresh();
            toast('Saved');
          }}
          onClose={() => setCategory(null)}
        />
      )}
    </div>
  );
}
