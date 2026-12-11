import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FREE_SEATS,
  GST_STATE_NAMES,
  PLAN_CARDS,
  formatDate,
  formatRupees,
  planCtas,
  seatUsageCopy,
  type BillingCycleKey,
  type BillingOverview,
  type PlanCardCode,
  type QuoteDto,
  type SaasInvoiceDto,
} from '@lexisora/shared';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { DataTable, type Column } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { RC_DLG, RcDlgTitle, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { download } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { onRealtime } from '@/lib/socket';
import { billingApi, saasKeys, useBillingOverview, useSaasInvoices } from '../api';
import '../platform.css';
import '../billing-premium.css';

const cycleWord = (c: BillingCycleKey) => (c === 'YEARLY' ? 'yearly' : 'monthly');

/** Invoice status pill colour family (premium kit: .em-status s-*). */
const INVOICE_TONE: Record<string, string> = { PAID: 's-active', ISSUED: 's-other', OVERDUE: 's-deleted', VOID: 's-exited' };
const INVOICE_LABEL: Record<string, string> = { PAID: 'Paid', ISSUED: 'Due', OVERDUE: 'Overdue', VOID: 'Void' };

const PLAN_ICON: Record<PlanCardCode, IconName> = { FREE: 'leaf', GROWTH: 'rocket', ENTERPRISE: 'building' };

/** White panel with an icon tile, kicker and title (replaces the plain Card on this page). */
export function Panel({ icon, kicker, title, actions, children, className }: { icon: IconName; kicker: ReactNode; title: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <section className={`sb-panel${className ? ` ${className}` : ''}`}>
      <header className="sb-panel-head">
        <span className="sb-panel-ic" aria-hidden="true"><Icon name={icon} size={18} /></span>
        <div className="sb-panel-titles">
          <span className="sb-kicker">{kicker}</span>
          <h3>{title}</h3>
        </div>
        {actions && <div className="sb-panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

/** Seat usage bar: green under 75 %, amber to 95 %, red above. */
function SeatBar({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const band = pct >= 95 ? 'hi' : pct >= 75 ? 'mid' : 'lo';
  return (
    <div className={`sb-seatbar b-${band}`}>
      <div className="sb-seatbar-top">
        <span><b className="tnum">{used}</b> of <b className="tnum">{total}</b> seats in use</span>
        <span className="sb-seatbar-pct tnum">{pct}%</span>
      </div>
      <div className="sb-seatbar-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Seat usage">
        <span style={{ '--p': `${pct}%` } as CSSProperties} />
      </div>
    </div>
  );
}

/** Key / value row with a small icon. */
function Kv({ icon, k, children, mono }: { icon: IconName; k: ReactNode; children: ReactNode; mono?: boolean }) {
  return (
    <div className="sb-kv">
      <span className="sb-kv-k"><Icon name={icon} size={14} />{k}</span>
      <span className={`sb-kv-v${mono ? ' pf-mono' : ''}`}>{children}</span>
    </div>
  );
}

/** Quote / invoice lines with GST split and round-off. */
export function QuoteTable({ q }: { q: QuoteDto }) {
  return (
    <table className="pf-quote">
      <tbody>
        {q.lines.map((l, i) => (
          <tr key={i}>
            <td>{l.description}</td>
            <td>{formatRupees(l.amountPaise, { decimals: true })}</td>
          </tr>
        ))}
        <tr>
          <td>Taxable value</td>
          <td>{formatRupees(q.taxablePaise, { decimals: true })}</td>
        </tr>
        {q.cgstPaise > 0 && (
          <>
            <tr>
              <td>CGST 9%</td>
              <td>{formatRupees(q.cgstPaise, { decimals: true })}</td>
            </tr>
            <tr>
              <td>SGST 9%</td>
              <td>{formatRupees(q.sgstPaise, { decimals: true })}</td>
            </tr>
          </>
        )}
        {q.igstPaise > 0 && (
          <tr>
            <td>IGST 18%</td>
            <td>{formatRupees(q.igstPaise, { decimals: true })}</td>
          </tr>
        )}
        {q.roundOffPaise !== 0 && (
          <tr>
            <td>Round off</td>
            <td>{formatRupees(q.roundOffPaise, { decimals: true })}</td>
          </tr>
        )}
        <tr className="total">
          <td>Total</td>
          <td>{formatRupees(q.totalPaise, { decimals: true })}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** Upgrade / renew: pick seats, see the GST quote, go to the payment gateway. */
function CheckoutModal({ ov, cycle, onClose }: { ov: BillingOverview; cycle: BillingCycleKey; onClose: () => void }) {
  const nav = useNavigate();
  const minSeats = Math.max(FREE_SEATS + 1, ov.seatsUsed);
  const [qty, setQty] = useState(() => Math.max(ov.planCode === 'GROWTH' ? ov.quantity : minSeats, minSeats));
  const [debounced, setDebounced] = useState(qty);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(qty), 300);
    return () => clearTimeout(t);
  }, [qty]);
  const valid = Number.isInteger(debounced) && debounced >= minSeats;
  const quote = useQuery({ queryKey: ['platform', 'billing', 'quote', cycle, debounced], queryFn: () => billingApi.quote(cycle, debounced), enabled: valid, retry: false });
  const pay = useAction(() => billingApi.checkout(cycle, qty), {
    success: 'Redirecting to payment gateway…',
    onSuccess: (r) => nav(r.checkoutPath),
  });
  const renewing = ov.planCode === 'GROWTH';
  return (
    <Modal
      title={
        <RcDlgTitle icon="rocket" sub={`${formatRupees(ov.prices[cycle])} per extra seat / month · first ${FREE_SEATS} seats free`}>
          {renewing ? `Renew Growth · ${cycleWord(cycle)}` : `Upgrade to Growth · ${cycleWord(cycle)}`}
        </RcDlgTitle>
      }
      className={`${RC_DLG} sb-dlg`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!quote.data || pay.isPending || qty !== debounced} onClick={() => pay.mutate(undefined)}>
            <Icon name="creditCard" size={15} />
            {quote.data ? `Pay ${formatRupees(quote.data.totalPaise)}` : 'Pay'}
          </button>
        </>
      }
    >
      <div className="sb-dlg-body stack" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="pf-seats">Seats</label>
          <div className="pf-stepper">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQty((q) => Math.max(minSeats, q - 1))} aria-label="Fewer seats">−</button>
            <input id="pf-seats" className="input" type="number" min={minSeats} value={qty} onChange={(e) => setQty(Math.floor(Number(e.target.value) || 0))} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQty((q) => q + 1)} aria-label="More seats">+</button>
          </div>
          <div className="field-hint">
            {ov.seatsUsed} users today · first {FREE_SEATS} seats are free · {formatRupees(ov.prices[cycle])} per extra seat / month{cycle === 'YEARLY' ? ', billed yearly' : ''}
          </div>
          {qty < minSeats && <div className="field-error">Buy at least {minSeats} seats</div>}
        </div>
        {quote.isLoading && valid && <Loading label="Calculating…" />}
        {quote.error && <ErrorBlock error={quote.error} />}
        {quote.data && (
          <>
            <QuoteTable q={quote.data} />
            <div className="muted" style={{ fontSize: 12.5 }}>
              Service period {formatDate(quote.data.periodStart)} – {formatDate(quote.data.periodEnd)}
              {renewing ? ' · starts when your current period ends' : ''}
              {quote.data.promo ? ` · promo ${quote.data.promo} applied` : ''}. Place of supply {GST_STATE_NAMES[quote.data.placeOfSupply] ?? quote.data.placeOfSupply}.
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Seats stepper with a prorated price preview (Growth). */
function SeatsCard({ ov }: { ov: BillingOverview }) {
  const nav = useNavigate();
  const [qty, setQty] = useState(ov.quantity);
  const [debounced, setDebounced] = useState(ov.quantity);
  useEffect(() => setQty(ov.quantity), [ov.quantity]);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(qty), 300);
    return () => clearTimeout(t);
  }, [qty]);
  const adding = debounced > ov.quantity;
  const preview = useQuery({ queryKey: ['platform', 'billing', 'seat-quote', debounced], queryFn: () => billingApi.seatQuote(debounced), enabled: adding, retry: false });
  const update = useAction(() => billingApi.seats(qty), {
    success: (r) => (r.checkout ? 'Redirecting to payment gateway…' : r.message),
    invalidate: [saasKeys.billing],
    onSuccess: (r) => {
      if (r.checkout) nav(r.checkout.checkoutPath);
    },
  });
  const min = Math.max(FREE_SEATS + 1, ov.seatsUsed);
  let line: string;
  if (qty === ov.quantity) line = `${ov.seatsUsed} of ${ov.quantity} seats in use.`;
  else if (qty < ov.quantity) line = qty < min ? `You have ${ov.seatsUsed} users — seats can’t go below ${min}.` : `Seats will drop to ${qty} at renewal on ${formatDate(ov.currentPeriodEnd)}.`;
  else if (preview.data && debounced === qty) line = `Adding ${preview.data.addedSeats} seats: ${formatRupees(preview.data.amountPaise, { decimals: true })} prorated + GST (${preview.data.remainingDays} of ${preview.data.totalDays} days left).`;
  else line = 'Calculating…';
  return (
    <Panel icon="users" kicker="Seats" title="Purchased seats">
      <SeatBar used={ov.seatsUsed} total={ov.quantity} />
      <div className="sb-seats-row">
        <div className="pf-stepper sb-stepper">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Fewer seats">−</button>
          <input className="input" type="number" aria-label="Purchased seats" value={qty} onChange={(e) => setQty(Math.floor(Number(e.target.value) || 0))} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQty((q) => q + 1)} aria-label="More seats">+</button>
        </div>
        <button className="btn btn-primary sb-cta" disabled={qty === ov.quantity || qty < min || update.isPending} onClick={() => update.mutate(undefined)}>
          <Icon name="check" size={15} />
          Update seats
        </button>
      </div>
      <div className="sb-line">{line}</div>
      {ov.pendingChange?.quantity && (
        <div className="sb-note"><Icon name="calendar" size={14} />Scheduled: {ov.pendingChange.quantity} seats from {formatDate(ov.currentPeriodEnd)}.</div>
      )}
    </Panel>
  );
}

const profileFields: FieldDef[] = [
  { name: 'legalName', label: 'Legal name', type: 'text', span: 2, required: true },
  { name: 'gstin', label: 'GSTIN (optional)', type: 'text', placeholder: '24AAECL1234F1Z5' },
  { name: 'stateCode', label: 'State', type: 'select', required: true, options: Object.entries(GST_STATE_NAMES).map(([value, label]) => ({ value, label })) },
  { name: 'address', label: 'Billing address', type: 'area' },
];

const salesFields: FieldDef[] = [
  { name: 'name', label: 'Your name', type: 'text', required: true },
  { name: 'phone', label: 'Phone', type: 'text', placeholder: '+91 98xxx xxxxx' },
  { name: 'email', label: 'Work email', type: 'email', required: true },
  { name: 'seats', label: 'Seats needed', type: 'number', placeholder: '250' },
  { name: 'message', label: 'What do you need?', type: 'area', placeholder: 'Dedicated database, CCTV and biometric integrations, SSO…' },
];

/** Subscription & billing (wireframe "Subscription"): plans, seats, promo codes, GST invoices. */
export default function BillingPage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { toast } = useToast();
  const ov = useBillingOverview();
  const invoices = useSaasInvoices();
  const [cycle, setCycle] = useState<BillingCycleKey | null>(null);
  const [modal, setModal] = useState<'checkout' | 'downgrade' | 'sales' | 'profile' | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => onRealtime('billing.updated', () => void qc.invalidateQueries({ queryKey: saasKeys.billing })), [qc]);
  useEffect(() => {
    if (ov.data && cycle === null) setCycle(ov.data.cycle ?? 'YEARLY');
  }, [ov.data, cycle]);

  const promo = useAction((c: string) => billingApi.promo(c), { success: (r) => r.message, invalidate: [saasKeys.billing], onSuccess: () => setCode('') });
  const downgrade = useAction(() => billingApi.downgrade(), { success: (r) => r.message, invalidate: [saasKeys.billing], onSuccess: () => setModal(null) });
  const cancelDowngrade = useAction(() => billingApi.cancelDowngrade(), { success: (r) => r.message, invalidate: [saasKeys.billing] });
  const payNow = useAction((id: string) => billingApi.pay(id), { success: 'Redirecting to payment gateway…', onSuccess: (r) => nav(r.checkoutPath) });

  const ctas = useMemo(() => (ov.data ? planCtas(ov.data.planCode, ov.data.cancelAtPeriodEnd) : null), [ov.data]);

  if (ov.isLoading) return <Loading />;
  if (ov.error || !ov.data) return <ErrorBlock error={ov.error} retry={() => void ov.refetch()} />;
  const o = ov.data;
  const c = cycle ?? o.cycle ?? 'YEARLY';
  const isGrowth = o.planCode === 'GROWTH';
  /** The operator's own workspace (a fresh install): never billed, no seat limit. */
  const isInternal = o.planCode === 'INTERNAL';

  function choose(card: PlanCardCode) {
    const a = ctas![card].action;
    if (a === 'checkout') setModal('checkout');
    else if (a === 'downgrade') setModal('downgrade');
    else if (a === 'cancel-downgrade') cancelDowngrade.mutate(undefined);
    else if (a === 'contact') setModal('sales');
  }

  const price = (card: PlanCardCode) => (card === 'FREE' ? '₹ 0' : card === 'GROWTH' ? formatRupees(o.prices[c]) : 'Custom');
  const unit = (card: PlanCardCode, fallback: string) => (card === 'GROWTH' ? `per user / month, billed ${cycleWord(c)}` : fallback);

  const columns: Column<SaasInvoiceDto>[] = [
    { key: 'no', header: 'Invoice no.', render: (i) => <span className="em-code pf-mono">{i.number ?? '—'}</span> },
    { key: 'date', header: 'Date', render: (i) => <span className="pf-nowrap">{formatDate(i.issueDate)}</span> },
    {
      key: 'period',
      header: 'Period',
      render: (i) => (
        <span className="sb-inv-period">
          <b>{i.description}</b>
          <span><Icon name="calendar" size={12} />{formatDate(i.periodStart)} – {formatDate(i.periodEnd)}</span>
        </span>
      ),
    },
    { key: 'amount', header: 'Amount', num: true, render: (i) => <span className="tnum pf-nowrap">{formatRupees(i.amountPaise, { decimals: true })}</span> },
    { key: 'gst', header: 'GST', num: true, render: (i) => <span className="tnum pf-nowrap sb-muted">{formatRupees(i.gstPaise, { decimals: true })}</span> },
    { key: 'total', header: 'Total', num: true, render: (i) => <b className="tnum pf-nowrap">{formatRupees(i.totalPaise)}</b> },
    { key: 'status', header: 'Status', render: (i) => <span className={`em-status ${INVOICE_TONE[i.status] ?? 's-exited'}`}><i />{INVOICE_LABEL[i.status] ?? i.status}</span> },
    {
      key: 'pdf',
      header: '',
      render: (i) => (
        <span className="sb-inv-actions">
          {(i.status === 'ISSUED' || i.status === 'OVERDUE') && (
            <button className="btn btn-primary btn-sm" disabled={payNow.isPending} onClick={() => payNow.mutate(i.id)}>
              <Icon name="creditCard" size={13} />Pay now
            </button>
          )}
          <button className="sb-pdf" onClick={() => void download(`/billing/invoices/${i.id}/pdf`, `${(i.number ?? i.id).replace(/\//g, '-')}.pdf`)} title="Download PDF">
            <Icon name="download" size={13} />PDF
          </button>
        </span>
      ),
    },
  ];

  const paidTotal = (invoices.data ?? []).filter((i) => i.status === 'PAID').reduce((s, i) => s + i.totalPaise, 0);
  const seatCap = o.planCode === 'FREE' ? FREE_SEATS : o.quantity;
  const statusLabel = o.status === 'ACTIVE' ? 'Active' : o.status === 'PAST_DUE' ? 'Payment due' : o.status === 'READ_ONLY' ? 'Read-only' : o.status === 'FREE' ? 'Free' : o.status.charAt(0) + o.status.slice(1).toLowerCase();
  const statusTone = o.status === 'ACTIVE' || o.status === 'FREE' ? 's-active' : o.status === 'PAST_DUE' ? 's-notice' : o.status === 'READ_ONLY' || o.status === 'SUSPENDED' ? 's-deleted' : 's-other';

  return (
    <div data-screen-label="Subscription" className="stack rc-page em-page sb-page" style={{ gap: 20 }}>
      <RcHero
        icon="creditCard"
        title="Subscription & billing"
        sub={isInternal ? `${o.seatsUsed} users · operator workspace — not billed, no seat limit.` : seatUsageCopy(o.seatsUsed, o.quantity)}
        actions={
          <>
            <button className="btn rc-btn-glow" onClick={() => setModal('profile')}>
              <Icon name="pen" size={15} />
              Billing details
            </button>
            {o.dueInvoice && (
              <button className="btn rc-btn-ghost" disabled={payNow.isPending} onClick={() => payNow.mutate(o.dueInvoice!.id)}>
                <Icon name="creditCard" size={15} />
                Pay {formatRupees(o.dueInvoice.totalPaise)}
              </button>
            )}
          </>
        }
        aside={
          <div className="rc-pipe">
            <div className="rc-figs">
              <RcFigure value={isInternal ? o.seatsUsed : `${o.seatsUsed}/${seatCap}`} label="Seats used" icon="users" tone="blue" />
              <RcFigure value={o.planName.split(' ')[0]} label={isGrowth ? `Plan · ${cycleWord(o.cycle ?? 'YEARLY')}` : 'Plan'} icon={o.planCode in PLAN_ICON ? PLAN_ICON[o.planCode as PlanCardCode] : 'shield'} tone="violet" />
              <RcFigure value={o.currentPeriodEnd ? formatDate(o.currentPeriodEnd) : '—'} label={o.cancelAtPeriodEnd ? 'Ends' : 'Renews'} icon="calendar" tone="amber" />
              <RcFigure value={formatRupees(paidTotal)} label="Paid to date" icon="wallet" tone="green" />
            </div>
            {!isInternal && seatCap > 0 && (
              <div className="sb-hero-seats">
                <div className="sb-hero-seats-track"><span style={{ '--p': `${Math.min(100, Math.round((o.seatsUsed / seatCap) * 100))}%` } as CSSProperties} /></div>
                <span className="tnum">{Math.max(0, seatCap - o.seatsUsed)} seats free</span>
              </div>
            )}
          </div>
        }
      />

      {o.billingState && (
        <div className={`sb-banner${o.status === 'PAST_DUE' || o.status === 'READ_ONLY' || o.status === 'SUSPENDED' ? ' danger' : ''}`} role="status">
          <span className="sb-banner-ic" aria-hidden="true"><Icon name="alert" size={17} /></span>
          <span className="sb-banner-text">{o.billingState}</span>
          {o.dueInvoice && (
            <button className="btn btn-primary btn-sm" disabled={payNow.isPending} onClick={() => payNow.mutate(o.dueInvoice!.id)}>
              Pay now · {formatRupees(o.dueInvoice.totalPaise)}
            </button>
          )}
        </div>
      )}

      <div className="sb-cycle-row">
        <div>
          <span className="sb-kicker">Plans</span>
          <h3 className="sb-h3">Choose how you're billed</h3>
        </div>
        <RcSeg<BillingCycleKey>
          label="Billing cycle"
          options={[
            { value: 'MONTHLY', label: 'Monthly', icon: 'calendar' },
            { value: 'YEARLY', label: <>Yearly <span className="sb-save">save {o.savingsPct}%</span></>, icon: 'sparkle' },
          ]}
          value={c}
          onChange={setCycle}
        />
      </div>

      <div className="sb-plans">
        {PLAN_CARDS.map((p) => {
          const cta = ctas![p.code];
          const featured = p.code === 'GROWTH';
          return (
            <div key={p.code} className={`sb-plan p-${p.code.toLowerCase()}${cta.current ? ' current' : ''}${featured ? ' featured' : ''}`}>
              {cta.current && (
                <span className="sb-ribbon"><Icon name="checkCircle" size={13} />Current{o.planCode === 'GROWTH' ? ` · ${o.cycle === 'MONTHLY' ? 'monthly' : 'yearly'}` : ''}</span>
              )}
              {!cta.current && featured && <span className="sb-ribbon alt"><Icon name="star" size={13} />Most popular</span>}
              <div className="sb-plan-head">
                <span className="sb-plan-ic" aria-hidden="true"><Icon name={PLAN_ICON[p.code]} size={20} /></span>
                <span className="sb-plan-name">{p.name}</span>
              </div>
              <div className="sb-plan-price tnum">{price(p.code)}</div>
              <div className="sb-plan-unit">{unit(p.code, p.unit)}</div>
              <ul className="sb-feats">
                {p.feats.map((f) => (
                  <li key={f}><span className="sb-tick" aria-hidden="true"><Icon name="check" size={12} /></span>{f}</li>
                ))}
              </ul>
              <button
                className={`sb-plan-cta${cta.current || featured ? ' primary' : ''}`}
                disabled={cta.disabled || cancelDowngrade.isPending}
                onClick={() => choose(p.code)}
              >
                {cta.label}
                {!cta.disabled && <Icon name="arrowRight" size={15} />}
              </button>
            </div>
          );
        })}
      </div>

      <form
        className="sb-promo"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) promo.mutate(code.trim());
        }}
      >
        <span className="sb-promo-ic" aria-hidden="true"><Icon name="tag" size={18} /></span>
        <div className="sb-promo-text">
          <b>Have a promo code?</b>
          <span>Discounts apply to your next invoice.</span>
        </div>
        <div className="sb-promo-field">
          <input className="input" placeholder="Promo code" aria-label="Promo code" value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="btn btn-primary" type="submit" disabled={!code.trim() || promo.isPending}>Apply</button>
        </div>
        {o.promo && (
          <span className="sb-promo-on">
            <span className="em-status s-active"><i />{o.promo.code}</span> {o.promo.description} · applies to your next invoice
          </span>
        )}
      </form>

      <div className="sb-grid">
        <div className="stack" style={{ gap: 18 }}>
          {isGrowth ? (
            <SeatsCard ov={o} />
          ) : (
            <Panel icon="users" kicker="Seats" title={o.planCode === 'FREE' ? `${o.seatsUsed} of ${FREE_SEATS} free seats in use` : isInternal ? `${o.seatsUsed} users` : `${o.seatsUsed} of ${o.quantity} seats in use`}>
              {!isInternal && <SeatBar used={o.seatsUsed} total={seatCap} />}
              <div className="sb-line">
                {o.planCode === 'FREE' ? 'Upgrade to Growth to add more than 10 users.' : isInternal ? 'As the platform operator, your own workspace has no seat limit and is never invoiced.' : 'Seats on your contract are managed by Lexisora sales.'}
              </div>
            </Panel>
          )}
          <Panel icon="receipt" kicker="Invoices" title="Lexisora tax invoices" actions={invoices.data ? <span className="sb-count tnum">{invoices.data.length}</span> : undefined}>
            <div className="rc-table em-table sb-table">
              <DataTable columns={columns} rows={invoices.data} rowKey={(i) => i.id} loading={invoices.isLoading} empty="No invoices yet." />
            </div>
          </Panel>
        </div>
        <div className="stack" style={{ gap: 18 }}>
          <Panel icon={o.planCode in PLAN_ICON ? PLAN_ICON[o.planCode as PlanCardCode] : 'shield'} kicker="Current plan" title={o.planName} className="sb-plan-panel">
            <Kv icon="activity" k="Status"><span className={`em-status ${statusTone}`}><i />{statusLabel}</span></Kv>
            {o.currentPeriodEnd && <Kv icon="calendar" k={o.cancelAtPeriodEnd ? 'Ends' : 'Renews'}>{formatDate(o.currentPeriodEnd)}</Kv>}
            <Kv icon="users" k="Seats">{isInternal ? 'No limit · not billed' : `${o.quantity} (${Math.max(0, o.quantity - FREE_SEATS)} billed)`}</Kv>
            <Kv icon="creditCard" k="Payment method">{isInternal ? 'Not billed' : o.gateway === 'MOCK' ? 'Test gateway · no real charge' : 'Razorpay checkout'}</Kv>
          </Panel>
          <Panel
            icon="building"
            kicker="Billing details"
            title={o.profile.legalName ?? o.tenantName}
            actions={
              <button className="sb-edit" onClick={() => setModal('profile')}>
                <Icon name="pen" size={13} />Edit
              </button>
            }
          >
            <Kv icon="hash" k="GSTIN" mono>{o.profile.gstin ?? 'Unregistered'}</Kv>
            <Kv icon="mapPin" k="Place of supply">{o.profile.stateName ?? '—'}{o.profile.stateCode ? ` (${o.profile.stateCode})` : ''}</Kv>
            {o.profile.address && <div className="sb-address"><Icon name="pin" size={14} />{o.profile.address}</div>}
          </Panel>
        </div>
      </div>

      {modal === 'checkout' && <CheckoutModal ov={o} cycle={c} onClose={() => setModal(null)} />}
      {modal === 'downgrade' && (
        <Modal
          title={<RcDlgTitle icon="leaf" sub={`Takes effect on ${formatDate(o.currentPeriodEnd)}`}>Downgrade to Free?</RcDlgTitle>}
          className={`${RC_DLG} sb-dlg`}
          onClose={() => setModal(null)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-danger" disabled={downgrade.isPending} onClick={() => downgrade.mutate(undefined)}>Schedule downgrade</button>
            </>
          }
        >
          <div className="dialog-body">
            Your workspace stays on Growth until {formatDate(o.currentPeriodEnd)}, then moves to Free (up to {FREE_SEATS} users; payroll, ledger, desktop tracker and white-label switch off).
            {o.seatsUsed > FREE_SEATS ? ` You have ${o.seatsUsed} users — deactivate ${o.seatsUsed - FREE_SEATS} before then.` : ''} No refund is issued for the current period.
          </div>
        </Modal>
      )}
      {modal === 'sales' && (
        <FormModal
          className={`${RC_DLG} sb-dlg`}
          title={<RcDlgTitle icon="building" sub="Enterprise · 200+ users">Contact Lexisora sales</RcDlgTitle>}
          intro="Enterprise is priced per contract for 200+ users, with a dedicated database, CCTV & biometric integrations and 24/7 priority support."
          fields={salesFields}
          submitLabel="Send"
          onSubmit={async (v) => {
            await billingApi.contactSales(v as any);
            toast('Request noted');
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'profile' && (
        <FormModal
          className={`${RC_DLG} sb-dlg`}
          title={<RcDlgTitle icon="receipt" sub="Printed on every Lexisora tax invoice">Billing details</RcDlgTitle>}
          fields={profileFields}
          initial={{ legalName: o.profile.legalName, gstin: o.profile.gstin, stateCode: o.profile.stateCode ?? '24', address: o.profile.address }}
          onSubmit={async (v) => {
            await billingApi.profile(v as any);
            await qc.invalidateQueries({ queryKey: saasKeys.billing });
            toast('Saved');
          }}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}
