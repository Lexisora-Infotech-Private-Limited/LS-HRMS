import { useEffect, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { finComputeInvoiceTax, finDeriveSupplyType, finGstLabel, finHoursLabel, finMonthLabel, finPlaceOfSupply, formatDate, formatINR, formatINRKpi, type FinInvoiceDetail, type FinInvoiceFormOptions, type FinInvoiceRow, type FinSupplyKind, currencySymbol, ukComputeInvoiceVat, ukDeriveVatTreatment, ukVatLabel, UK_VAT_PICKABLE, UK_VAT_TREATMENT_LABELS, formatUkVatNumber, type UkVatTreatment } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { DataTable, Pager, type Column } from '@/components/table';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FIN_ALL, finApi, finKeys, monthKeyNow, paiseToRupeesText, rupeesToPaise, todayKey } from '../api';
import { amt, ChipsInput, DocFrame, errorText, Field, fieldErrors, inr2, ReasonDialog, Section, useParamState } from '../components';
import '../finance.css';
import '../invoices-premium.css';

type Tab = 'all' | 'draft' | 'emailed' | 'paid' | 'overdue';
const TABS: Tab[] = ['all', 'draft', 'emailed', 'paid', 'overdue'];
const TAB_LABEL: Record<Tab, string> = { all: 'All', draft: 'Draft', emailed: 'Emailed', paid: 'Paid', overdue: 'Overdue' };
const TAB_ICON: Record<Tab, IconName> = { all: 'receipt', draft: 'pen', emailed: 'send', paid: 'checkCircle', overdue: 'alert' };
const EMPTY: Record<Tab, { title: string; body: string }> = {
  all: { title: 'No invoices yet', body: 'Generate one from approved billable hours.' },
  draft: { title: 'No drafts', body: 'Saved drafts show up here until they are issued.' },
  emailed: { title: 'Nothing awaiting payment', body: 'No issued invoices are awaiting payment.' },
  paid: { title: 'No paid invoices yet', body: 'Invoices move here once the full amount is received.' },
  overdue: { title: 'Nothing overdue', body: 'Every issued invoice is within its due date.' },
};
const PAGE_SIZE = 20;
const DLG = `${RC_DLG} hrf-dlg fi-dlg`;

/** Invoice display status → coloured pill family. */
const STATUS_KIND: Record<string, string> = { Draft: 's-draft', Issued: 's-other', Emailed: 's-other', 'Partially paid': 's-notice', Paid: 's-active', Cancelled: 's-exited', Overdue: 's-deleted' };
const STATUS_ICON: Record<string, IconName> = { Draft: 'pen', Issued: 'receipt', Emailed: 'send', 'Partially paid': 'hourglass', Paid: 'checkCircle', Cancelled: 'xCircle', Overdue: 'alert' };
function StatusPill({ status, title }: { status: string; title?: string }) {
  return (
    <span className={`em-status fi-st ${STATUS_KIND[status] ?? 's-exited'}`} title={title}>
      <Icon name={STATUS_ICON[status] ?? 'dot'} size={12} />
      {status}
    </span>
  );
}
/** Inline link styled as a small chip button (ledger voucher, filing cabinet). */
function LinkChip({ icon, children, onClick }: { icon: IconName; children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="fi-linkchip" onClick={onClick}>
      <Icon name={icon} size={13} />
      {children}
      <Icon name="arrowRight" size={12} />
    </button>
  );
}

const gstSplit = (r: { supplyType: FinSupplyKind; cgstPaise: number; sgstPaise: number; igstPaise: number }) =>
  r.supplyType === 'INTRA' ? `CGST ${formatINR(r.cgstPaise, { decimals: true })} + SGST ${formatINR(r.sgstPaise, { decimals: true })}` : `IGST ${formatINR(r.igstPaise, { decimals: true })}`;

/** GST invoices (GEN.invoices): KPIs, status tabs, invoice list, generate form and invoice detail. */
export default function InvoicesPage() {
  const gb = useMe().region === 'GB';
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useParamState('open');
  const [form, setForm] = useState<{ edit?: FinInvoiceDetail } | null>(null);
  const kpis = useQuery({ queryKey: finKeys.invoiceKpis, queryFn: finApi.invoiceKpis });
  const query = { tab, q: q.trim() || undefined, page, pageSize: PAGE_SIZE };
  const list = useQuery({ queryKey: finKeys.invoices(query), queryFn: () => finApi.invoices(query), placeholderData: keepPreviousData });
  const counts = list.data?.counts;

  const columns: Column<FinInvoiceRow>[] = [
    {
      key: 'no',
      header: 'Invoice',
      render: (r) => (
        <span className="fi-no">
          <span className={`em-code${r.number ? '' : ' fi-code-draft'}`}>{r.label}</span>
          {r.dueDate && <small className="fi-due">Due {formatDate(r.dueDate)}</small>}
        </span>
      ),
    },
    {
      key: 'client',
      header: 'Client',
      render: (r) => (
        <span className="em-person fi-client">
          <RcAvatar name={r.clientName} size={34} />
          <span className="em-person-text">
            <b>{r.clientName}</b>
            <small>{[r.projectName, r.periodLabel].filter(Boolean).join(' · ') || '—'}</small>
          </span>
        </span>
      ),
    },
    { key: 'hours', header: 'Billable hours', num: true, render: (r) => <span className="fi-hours tnum"><Icon name="clock" size={13} />{r.hours}</span> },
    { key: 'taxable', header: gb ? 'Net' : 'Taxable', num: true, render: (r) => <span className="hrf-money">{formatINR(r.taxablePaise)}</span> },
    gb
      ? { key: 'gst', header: 'VAT', num: true, render: (r) => <span className="hrf-money fi-tax">{formatINR(r.gstPaise)}</span> }
      : { key: 'gst', header: 'GST 18%', num: true, render: (r) => <span className="hrf-money fi-tax" title={gstSplit(r)}>{formatINR(r.gstPaise)}</span> },
    { key: 'total', header: 'Total', num: true, render: (r) => <span className="hrf-money fi-total">{formatINR(r.totalPaise)}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.displayStatus} title={r.dueDate ? `Due ${formatDate(r.dueDate)}` : undefined} /> },
  ];

  const k = kpis.data;
  return (
    <div data-screen-label={gb ? 'VAT invoices' : 'GST invoices'} className="stack rc-page em-page hrf-page fi-page" style={{ gap: 18 }}>
      <RcHero
        icon="receipt"
        title={gb ? 'VAT invoices' : 'GST invoices'}
        sub={gb ? 'Invoices generated from client billable hours with UK VAT applied, emailed from here.' : 'Invoices generated from client billable hours with GST applied, emailed from here.'}
        actions={
          <button className="btn rc-btn-glow" onClick={() => setForm({})}>
            <Icon name="plus" size={16} />
            Generate invoice
          </button>
        }
        aside={
          <div className="hrf-kpi-wrap">
            <div className="hrf-kpis">
              <div className="hrf-kpi t-bal">
                <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="hourglass" size={15} /></span>
                <span className="hrf-kpi-l">Outstanding</span>
                <span className="hrf-kpi-v tnum">{k ? formatINRKpi(k.outstandingPaise) : '—'}</span>
                <span className="hrf-kpi-s">issued, awaiting payment</span>
              </div>
              <div className="hrf-kpi t-out">
                <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="alert" size={15} /></span>
                <span className="hrf-kpi-l">Overdue</span>
                <span className="hrf-kpi-v tnum">{k ? formatINRKpi(k.overduePaise) : '—'}</span>
                <span className="hrf-kpi-s">{k ? `${k.overdueCount} ${k.overdueCount === 1 ? 'invoice' : 'invoices'} past due` : ' '}</span>
              </div>
              <div className="hrf-kpi t-in">
                <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="trendingUp" size={15} /></span>
                <span className="hrf-kpi-l">Invoiced ({k ? k.monthLabel.slice(0, 3) : '—'})</span>
                <span className="hrf-kpi-v tnum">{k ? formatINRKpi(k.invoicedMonthPaise) : '—'}</span>
                <span className="hrf-kpi-s">{k ? `${k.invoicedMonthCount} ${k.invoicedMonthCount === 1 ? 'invoice' : 'invoices'} incl. ${gb ? 'VAT' : 'GST'}` : ' '}</span>
              </div>
            </div>
          </div>
        }
      />
      <div className="hrf-tabs">
        <RcSeg<Tab>
          label="Invoice status"
          value={tab}
          onChange={(t) => {
            setTab(t);
            setPage(1);
          }}
          options={TABS.map((t) => ({ value: t, label: TAB_LABEL[t], icon: TAB_ICON[t], count: counts?.[t] }))}
        />
      </div>
      <div className="fin-toolbar hrf-toolbar">
        <label className="fi-search">
          <Icon name="search" size={16} />
          <input
            className="input grow"
            aria-label="Search invoices"
            placeholder="Search invoice no., client or project"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </label>
        {list.data && <span className="rc-count"><b className="tnum">{list.data.total}</b> {list.data.total === 1 ? 'invoice' : 'invoices'}</span>}
      </div>
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : (
        <div className={`rc-table em-table hrf-table fi-table${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable
            columns={columns}
            rows={list.data?.items}
            rowKey={(r) => r.id}
            onRowClick={(r) => setOpenId(r.id)}
            loading={list.isLoading}
            empty={<RcEmpty icon={TAB_ICON[tab]} title={EMPTY[tab].title}>{EMPTY[tab].body}</RcEmpty>}
          />
        </div>
      )}
      {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />}
      {form && <InvoiceForm edit={form.edit} onClose={() => setForm(null)} onSaved={(d) => setOpenId(d.id)} />}
      {openId && !form && (
        <InvoiceDetailModal
          id={openId}
          onClose={() => setOpenId(null)}
          onEdit={(d) => {
            setOpenId(null);
            setForm({ edit: d });
          }}
        />
      )}
    </div>
  );
}

// ── Generate / edit form (FORMS.invoice) ─────────────────────────────────────

type Client = FinInvoiceFormOptions['clients'][number];

function InvoiceForm({ edit, onClose, onSaved }: { edit?: FinInvoiceDetail; onClose: () => void; onSaved: (d: FinInvoiceDetail) => void }) {
  const gb = useMe().region === 'GB';
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const opts = useQuery({ queryKey: finKeys.invoiceOptions, queryFn: finApi.invoiceOptions });
  const o = opts.data;
  const [clientId, setClientId] = useState(edit?.clientId ?? '');
  const [projectId, setProjectId] = useState(edit?.projectId ?? '');
  const [period, setPeriod] = useState(edit?.period ?? monthKeyNow());
  const [hours, setHours] = useState(edit ? edit.hours : '');
  const [rate, setRate] = useState(edit ? paiseToRupeesText(edit.ratePaise) : '');
  const [touched, setTouched] = useState({ hours: !!edit, rate: !!edit });
  const [override, setOverride] = useState<FinSupplyKind | null>(edit?.taxOverrideReason ? edit.supplyType : null);
  const [overrideReason, setOverrideReason] = useState(edit?.taxOverrideReason ?? '');
  const [note, setNote] = useState(edit?.adjustmentNote ?? '');
  const [emailTo, setEmailTo] = useState<string[]>(edit?.emailTo ?? []);
  const [emailCc, setEmailCc] = useState<string[]>(edit?.emailCc ?? []);
  const [notes, setNotes] = useState(edit?.notes ?? '');
  /** UK: VAT rate picked for a UK customer (overseas customers are always outside the scope). */
  const [vatPick, setVatPick] = useState<UkVatTreatment>((UK_VAT_PICKABLE as readonly string[]).includes(edit?.vatTreatment ?? '') ? (edit!.vatTreatment as UkVatTreatment) : 'STANDARD');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'draft' | 'issue_and_email' | null>(null);
  const [periodTouched, setPeriodTouched] = useState(!!edit);

  const projectsOf = (cid: string) => o?.projects.filter((p) => p.clientId === cid) ?? [];
  /** Default period = the newest month with approved, unbilled hours (spec: "months that have unbilled approved hours"). */
  const pickProject = (pid: string) => {
    setProjectId(pid);
    if (!periodTouched) setPeriod(o?.projects.find((p) => p.id === pid)?.unbilled[0]?.period ?? monthKeyNow());
  };
  const pickClient = (c: Client | undefined) => {
    if (!c) return;
    setClientId(c.id);
    const withHours = projectsOf(c.id).find((p) => p.unbilled.length) ?? projectsOf(c.id)[0];
    pickProject(withHours?.id ?? '');
    setEmailTo(c.billingEmails);
    setTouched({ hours: false, rate: false });
    setOverride(null);
    setOverrideReason('');
  };
  // First open: default to the first client with unbilled hours (else with a billable project).
  useEffect(() => {
    if (!o || clientId) return;
    pickClient(o.clients.find((c) => o.projects.some((p) => p.clientId === c.id && p.unbilled.length)) ?? o.clients.find((c) => o.projects.some((p) => p.clientId === c.id)) ?? o.clients[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o]);

  const client = o?.clients.find((c) => c.id === clientId);
  const projects = projectsOf(clientId);
  const unbilledOf = (period: string) => projects.find((p) => p.id === projectId)?.unbilled.find((u) => u.period === period)?.minutes ?? 0;
  const previewQuery = { clientId, projectId, period, ...(edit ? { excludeInvoiceId: edit.id } : {}) };
  const preview = useQuery({
    queryKey: finKeys.invoicePreview(previewQuery),
    queryFn: () => finApi.invoicePreview(previewQuery),
    enabled: !!clientId && !!projectId && !!period,
  });
  const pv = projectId ? preview.data : undefined;

  // Auto-fill hours and rate from approved, unbilled timesheet hours (until the user edits them).
  useEffect(() => {
    if (!pv) return;
    if (!touched.hours) setHours(pv.approvedHours);
    if (!touched.rate) setRate(paiseToRupeesText(pv.ratePaise));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pv]);
  useEffect(() => {
    if (projectId || !client) return;
    if (!touched.hours) setHours('');
    if (!touched.rate) setRate(paiseToRupeesText(client.defaultRatePaise ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, clientId, o]);

  const derived: FinSupplyKind = finDeriveSupplyType(o?.sellerStateCode, client?.stateCode);
  const supply = override ?? derived;
  const gstMode: 'AUTO' | 'INTRA' | 'INTER' = override && override !== derived ? override : 'AUTO';
  const minutes = Math.round((Number(hours) || 0) * 60);
  const ratePaise = rupeesToPaise(rate);
  const ukVat = ukDeriveVatTreatment({ vatRegistered: !!o?.vatRegistered, clientCountryCode: client?.countryCode, requested: vatPick });
  const tax = gb
    ? ukComputeInvoiceVat({ minutes, ratePaise: Number.isFinite(ratePaise) ? ratePaise : 0, treatment: ukVat.treatment })
    : finComputeInvoiceTax({ minutes, ratePaise: Number.isFinite(ratePaise) ? ratePaise : 0, supply });
  const approvedMinutes = pv?.approvedMinutes ?? 0;
  const adjusted = minutes !== approvedMinutes;

  async function submit(action: 'draft' | 'issue_and_email') {
    const errs: Record<string, string> = {};
    if (!clientId) errs.clientId = 'Client is required';
    if (!(minutes > 0)) errs.billableHours = 'Billable hours must be more than zero';
    if (!(ratePaise > 0)) errs.ratePaise = 'Rate must be more than zero';
    if (adjusted && !note.trim()) errs.adjustmentNote = `Approved hours are ${finHoursLabel(approvedMinutes)} — explain the difference`;
    if (gstMode !== 'AUTO' && !overrideReason.trim()) errs.overrideReason = 'A reason is required';
    if (action === 'issue_and_email' && !emailTo.length) errs.emailTo = 'Add at least one recipient';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(action);
    setFormError(null);
    const body = {
      clientId,
      projectId: projectId || null,
      period,
      billableHours: minutes / 60,
      ratePaise,
      gstMode,
      overrideReason: gstMode !== 'AUTO' ? overrideReason.trim() : null,
      adjustmentNote: adjusted ? note.trim() : null,
      emailTo,
      emailCc,
      notes: notes.trim() || null,
      ...(gb ? { gstMode: 'AUTO' as const, overrideReason: null, vatTreatment: (UK_VAT_PICKABLE as readonly string[]).includes(vatPick) ? (vatPick as (typeof UK_VAT_PICKABLE)[number]) : null } : {}),
    };
    try {
      let d: FinInvoiceDetail;
      if (edit) {
        d = await finApi.updateInvoice(edit.id, body);
        if (action === 'issue_and_email') {
          d = await finApi.issueInvoice(edit.id);
          try {
            d = await finApi.emailInvoice(edit.id, { to: emailTo, cc: emailCc });
          } catch (e) {
            toastError(e);
          }
        }
      } else {
        d = await finApi.createInvoice({ ...body, action });
      }
      void qc.invalidateQueries({ queryKey: finKeys.all });
      if (action === 'draft') toast('Draft saved');
      else if (!d.emailedAt || d.lastEmailError) toast(`${d.label} issued · the email was not sent — resend it from the invoice`);
      else toast('Invoice emailed to client');
      onSaved(d);
      onClose();
    } catch (e) {
      setErrors(fieldErrors(e));
      setFormError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal
      wide
      className={DLG}
      title={
        <RcDlgTitle icon={edit ? 'pen' : 'receipt'} sub={edit ? `${edit.label} · ${edit.clientName}` : 'Hours and rate are read from approved, unbilled timesheets.'}>
          {edit ? 'Edit draft invoice' : gb ? (o && !o.vatRegistered ? 'Generate invoice' : 'Generate VAT invoice') : 'Generate GST invoice'}
        </RcDlgTitle>
      }
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-secondary fi-btn-ic" disabled={!!busy || !o} onClick={() => void submit('draft')}><Icon name="pen" size={15} />{busy === 'draft' ? 'Saving…' : 'Save draft'}</button>
          <button className="btn btn-primary fi-btn-ic" disabled={!!busy || !o} onClick={() => void submit('issue_and_email')}><Icon name="send" size={15} />{busy === 'issue_and_email' ? 'Generating…' : 'Generate & email'}</button>
        </>
      }
    >
      {!o ? (
        opts.error ? <ErrorBlock error={opts.error} retry={() => void opts.refetch()} /> : <Loading />
      ) : !o.clients.length ? (
        <RcEmpty icon="building" title="No active clients">Add an active client in Clients before generating invoices.</RcEmpty>
      ) : (
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void submit('issue_and_email');
          }}
        >
          <Field label="Client" htmlFor="inv-client" error={errors.clientId}>
            <select id="inv-client" className="input" value={clientId} onChange={(e) => pickClient(o.clients.find((c) => c.id === e.target.value))} disabled={!!edit}>
              {o.clients.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Project" htmlFor="inv-project" error={errors.projectId}>
            <select
              id="inv-project"
              className="input"
              value={projectId}
              onChange={(e) => {
                pickProject(e.target.value);
                setTouched({ hours: false, rate: false });
              }}
            >
              {!projects.length && <option value="">No billable project — enter hours manually</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.status !== 'ACTIVE' ? ` (${p.status.toLowerCase()})` : ''}</option>
              ))}
            </select>
          </Field>
          <Field label="Period" htmlFor="inv-period">
            <select
              id="inv-period"
              className="input"
              value={period}
              onChange={(e) => {
                setPeriod(e.target.value);
                setPeriodTouched(true);
                setTouched((t) => ({ ...t, hours: false }));
              }}
            >
              {(o.periods.some((p) => p.value === period) ? o.periods : [{ value: period, label: finMonthLabel(period) }, ...o.periods]).map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                  {projectId && unbilledOf(p.value) ? ` · ${finHoursLabel(unbilledOf(p.value))} h unbilled` : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Billable hours"
            htmlFor="inv-hours"
            error={errors.billableHours}
            hint={projectId ? (preview.isFetching ? 'Reading approved timesheets…' : `${pv?.approvedHours ?? '0'} approved, unbilled hours`) : 'Manual hours (no billable project)'}
          >
            <input
              id="inv-hours"
              className="input"
              inputMode="decimal"
              value={hours}
              aria-invalid={!!errors.billableHours || undefined}
              onChange={(e) => {
                setHours(e.target.value);
                setTouched((t) => ({ ...t, hours: true }));
              }}
            />
          </Field>
          <Field label="Rate / hour" htmlFor="inv-rate" error={errors.ratePaise} hint="Defaults from the project or client rate">
            <input
              id="inv-rate"
              className="input"
              inputMode="decimal"
              placeholder={currencySymbol()}
              value={rate}
              aria-invalid={!!errors.ratePaise || undefined}
              onChange={(e) => {
                setRate(e.target.value);
                setTouched((t) => ({ ...t, rate: true }));
              }}
            />
          </Field>
          {gb ? (
            <Field
              label="VAT"
              htmlFor="inv-vat"
              hint={!o.vatRegistered ? 'The company has no VAT number (Branding) — no VAT is charged' : ukVat.treatment === 'OUTSIDE_SCOPE' ? 'Overseas business customer — reverse charge, no UK VAT' : 'Pick the VAT rate for this supply'}
            >
              {ukVat.treatment === 'OUTSIDE_SCOPE' || ukVat.treatment === 'NOT_REGISTERED' ? (
                <input id="inv-vat" className="input" readOnly value={ukVatLabel(ukVat.treatment)} />
              ) : (
                <select id="inv-vat" className="input" value={vatPick} onChange={(e) => setVatPick(e.target.value as UkVatTreatment)}>
                  {UK_VAT_PICKABLE.map((t) => (
                    <option key={t} value={t}>{UK_VAT_TREATMENT_LABELS[t]}</option>
                  ))}
                </select>
              )}
            </Field>
          ) : (
          <Field
            label="GST"
            htmlFor="inv-gst"
            hint={
              override ? undefined : (
                <>
                  {derived === 'INTRA' ? 'Intra-state' : 'Inter-state'} · place of supply {finPlaceOfSupply(client?.stateCode)} ·{' '}
                  <button type="button" className="fin-link" onClick={() => setOverride(derived === 'INTRA' ? 'INTER' : 'INTRA')}>Override</button>
                </>
              )
            }
          >
            {override ? (
              <select id="inv-gst" className="input" value={override} onChange={(e) => setOverride(e.target.value as FinSupplyKind)}>
                <option value="INTER">{finGstLabel('INTER')}</option>
                <option value="INTRA">{finGstLabel('INTRA')}</option>
              </select>
            ) : (
              <input id="inv-gst" className="input" readOnly value={finGstLabel(derived)} />
            )}
          </Field>
          )}
          {!gb && override && (
            <Field
              span2
              label="Reason for overriding the derived GST"
              htmlFor="inv-override"
              error={errors.overrideReason}
              hint={
                <>
                  Derived: {finGstLabel(derived)} ·{' '}
                  <button
                    type="button"
                    className="fin-link"
                    onClick={() => {
                      setOverride(null);
                      setOverrideReason('');
                    }}
                  >
                    Use derived GST
                  </button>
                </>
              }
            >
              <input id="inv-override" className="input" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
            </Field>
          )}
          {adjusted && minutes > 0 && (
            <Field span2 label="Adjustment note" htmlFor="inv-note" error={errors.adjustmentNote} hint={`Approved hours are ${finHoursLabel(approvedMinutes)}; you are billing ${finHoursLabel(minutes)}.`}>
              <input id="inv-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Fixed-scope milestone agreed with the client" />
            </Field>
          )}
          <Field span2 label="Email to" htmlFor="inv-to" error={errors.emailTo}>
            <ChipsInput id="inv-to" value={emailTo} onChange={setEmailTo} placeholder="accounts@client.com" />
          </Field>
          <Field span2 label="Cc" htmlFor="inv-cc">
            <ChipsInput id="inv-cc" value={emailCc} onChange={setEmailCc} placeholder="Optional" />
          </Field>
          <Field span2 label="Notes on invoice" htmlFor="inv-notes">
            <input id="inv-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional — printed on the PDF" />
          </Field>
          {projectId && pv?.guidance && <div className="fin-guidance span-2"><Icon name="sparkle" size={15} /><span>{pv.guidance}</span></div>}
          {gb && ukVat.note && <div className="fin-guidance span-2"><Icon name="sparkle" size={15} /><span>{ukVat.note}</span></div>}
          <div className="fin-preview span-2" aria-live="polite">
            <span className="fi-preview-head">
              <Icon name="receipt" size={14} />
              Invoice preview
            </span>
            <span>{gb ? 'Net amount' : 'Taxable value'}</span>
            <span>{inr2(tax.taxablePaise)}</span>
            {gb ? (
              <>
                <span>{ukVatLabel(ukVat.treatment)}</span>
                <span>{inr2(tax.igstPaise)}</span>
              </>
            ) : supply === 'INTRA' ? (
              <>
                <span>CGST 9%</span>
                <span>{inr2(tax.cgstPaise)}</span>
                <span>SGST 9%</span>
                <span>{inr2(tax.sgstPaise)}</span>
              </>
            ) : (
              <>
                <span>IGST 18%</span>
                <span>{inr2(tax.igstPaise)}</span>
              </>
            )}
            {tax.roundOffPaise !== 0 && (
              <>
                <span>Round-off</span>
                <span>{inr2(tax.roundOffPaise)}</span>
              </>
            )}
            <span className="total">Total</span>
            <span className="total">{formatINR(tax.totalPaise)}</span>
          </div>
          <button type="submit" hidden />
        </form>
      )}
      {formError && <div className="field-error fi-form-error" role="alert"><Icon name="alert" size={14} />{formError}</div>}
    </Modal>
  );
}

// ── Invoice detail ───────────────────────────────────────────────────────────

type Dialog = 'issue' | 'email' | 'pay' | 'cancel' | 'delete' | null;

function InvoiceDetailModal({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (d: FinInvoiceDetail) => void }) {
  const gb = useMe().region === 'GB';
  const tax = gb ? 'VAT' : 'GST';
  const navigate = useNavigate();
  const q = useQuery({ queryKey: finKeys.invoice(id), queryFn: () => finApi.invoice(id) });
  const d = q.data;
  const [dialog, setDialog] = useState<Dialog>(null);
  const issue = useAction(() => finApi.issueInvoice(id), { success: (r) => `${r.number} issued`, invalidate: FIN_ALL, onSuccess: () => setDialog(null) });
  const remove = useAction(() => finApi.deleteInvoice(id), { success: 'Draft deleted', invalidate: FIN_ALL, onSuccess: onClose });
  const reversePay = useAction((pid: string) => finApi.reversePayment(id, pid), { success: 'Payment reversed', invalidate: FIN_ALL });
  const cancel = useAction((reason: string) => finApi.cancelInvoice(id, reason), {
    success: (r) => `Credit note ${r.creditNotes[r.creditNotes.length - 1]?.number ?? ''} issued`,
    invalidate: FIN_ALL,
  });
  const pdf = useAction(() => finApi.downloadInvoicePdf(id), {});
  const open = d && ['ISSUED', 'EMAILED', 'PARTIALLY_PAID'].includes(d.status);

  return (
    <>
      <Modal
        wide
        className={DLG}
        title={
          <RcDlgTitle icon="receipt" sub={d ? [d.projectName, d.periodLabel].filter(Boolean).join(' · ') || undefined : undefined}>
            {d ? `${d.label} · ${d.clientName}` : 'Invoice'}
          </RcDlgTitle>
        }
        onClose={onClose}
        actions={<button className="btn btn-secondary" onClick={onClose}>Close</button>}
      >
        {!d ? (
          q.error ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <Loading />
        ) : (
          <div className="fin-split fi-detail" data-screen-label="Invoice detail">
            <div className="stack fi-doc">
              <div className="fi-doc-frame">
                <DocFrame src={`${finApi.invoicePdfUrl(id)}&v=${d.status}-${d.number ?? 'draft'}-${d.totalPaise}`} title={`${d.label} PDF`} />
              </div>
              <div className="fin-actions">
                <button className="btn btn-secondary btn-sm fi-btn-ic" onClick={() => pdf.mutate(undefined)}><Icon name="download" size={14} />Download PDF</button>
                {d.creditNotes.map((c) => (
                  <button key={c.id} className="btn btn-ghost btn-sm fi-btn-ic" onClick={() => void finApi.downloadCreditNote(id, c.id)}><Icon name="fileText" size={14} />{c.number} PDF</button>
                ))}
              </div>
            </div>
            <div className="stack" style={{ gap: 14 }}>
              <div className="fi-sum">
                <div className="fi-sum-top">
                  <StatusPill status={d.displayStatus} />
                  {d.taxOverrideReason && <span className="fi-flag" title={d.taxOverrideReason}><Icon name="flag" size={12} />GST overridden</span>}
                  {d.adjustmentNote && <span className="fi-flag" title={d.adjustmentNote}><Icon name="clock" size={12} />Hours adjusted</span>}
                </div>
                <div className="fi-sum-figs">
                  <div>
                    <small>Invoice total</small>
                    <b className="tnum">{inr2(d.totalPaise)}</b>
                  </div>
                  {d.status !== 'DRAFT' && (
                    <div className={d.balancePaise > 0 ? 'due' : 'clear'}>
                      <small>Balance due</small>
                      <b className="tnum">{inr2(d.balancePaise)}</b>
                    </div>
                  )}
                </div>
                {d.status !== 'DRAFT' && d.totalPaise > 0 && (
                  <div className="fi-sum-bar" title={`Received ${inr2(d.receivedPaise)}`} aria-hidden="true">
                    <i style={{ width: `${Math.min(100, Math.round(((d.totalPaise - d.balancePaise) / d.totalPaise) * 100))}%` }} />
                  </div>
                )}
              </div>
              <div className="fin-actions fi-actions">
                {d.status === 'DRAFT' && (
                  <>
                    <button className="btn btn-primary btn-sm fi-btn-ic" onClick={() => setDialog('issue')}><Icon name="checkCircle" size={14} />Issue</button>
                    <button className="btn btn-secondary btn-sm fi-btn-ic" onClick={() => onEdit(d)}><Icon name="pen" size={14} />Edit</button>
                    <button className="btn btn-ghost btn-sm fi-btn-ic hrf-danger" onClick={() => setDialog('delete')}><Icon name="trash" size={14} />Delete draft</button>
                  </>
                )}
                {(open || d.status === 'PAID') && <button className={`btn btn-sm fi-btn-ic ${d.status === 'ISSUED' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setDialog('email')}><Icon name="send" size={14} />{d.emailedAt ? 'Resend email' : 'Email'}</button>}
                {open && <button className="btn btn-primary btn-sm fi-btn-ic" onClick={() => setDialog('pay')}><Icon name="wallet" size={14} />Record payment</button>}
                {open && !d.payments.length && <button className="btn btn-ghost btn-sm fi-btn-ic hrf-danger" onClick={() => setDialog('cancel')}><Icon name="xCircle" size={14} />Cancel (credit note)</button>}
              </div>
              {d.lastEmailError && <div className="fin-warn"><Icon name="alert" size={15} /><span>Last email failed: {d.lastEmailError}</span></div>}
              <div className="fin-kv hrf-kv">
                <span>Bill to</span>
                <span>
                  {d.buyer.name}
                  {d.buyer.gstin && <div className="fin-muted fin-small">{gb ? `VAT no. ${formatUkVatNumber(d.buyer.gstin)}` : `GSTIN ${d.buyer.gstin}`}</div>}
                </span>
                {gb ? (
                  <>
                    <span>VAT</span>
                    <span>
                      {d.gstLabel}
                      {d.vatNote && <div className="fin-muted fin-small">{d.vatNote}</div>}
                    </span>
                  </>
                ) : (
                  <>
                    <span>Place of supply</span>
                    <span>{d.placeOfSupply ?? '—'} · {d.gstLabel}</span>
                  </>
                )}
                <span>Project · period</span>
                <span>{[d.projectName, d.periodLabel].filter(Boolean).join(' · ')}</span>
                <span>Hours × rate</span>
                <span>{d.hours} h × {formatINR(d.ratePaise)}</span>
                <span>{gb ? 'Net' : 'Taxable'}</span>
                <span className="tnum">{inr2(d.taxablePaise)}</span>
                {gb ? (
                  <>
                    <span>VAT</span>
                    <span className="tnum">{inr2(d.gstPaise)}</span>
                  </>
                ) : d.supplyType === 'INTRA' ? (
                  <>
                    <span>CGST + SGST</span>
                    <span className="tnum">{inr2(d.cgstPaise)} + {inr2(d.sgstPaise)}</span>
                  </>
                ) : (
                  <>
                    <span>IGST</span>
                    <span className="tnum">{inr2(d.igstPaise)}</span>
                  </>
                )}
                {d.roundOffPaise !== 0 && (
                  <>
                    <span>Round-off</span>
                    <span className="tnum">{inr2(d.roundOffPaise)}</span>
                  </>
                )}
                <span>Total</span>
                <span className="tnum fi-kv-total">{inr2(d.totalPaise)}</span>
                {d.status !== 'DRAFT' && (
                  <>
                    <span>{gb ? 'Received' : 'Received · TDS'}</span>
                    <span className="tnum">{gb ? inr2(d.receivedPaise) : `${inr2(d.receivedPaise)} · ${inr2(d.tdsPaise)}`}</span>
                    <span>Balance due</span>
                    <span className="tnum">{inr2(d.balancePaise)}</span>
                    <span>Invoice · due date</span>
                    <span>{formatDate(d.invoiceDate)} · {formatDate(d.dueDate)}</span>
                  </>
                )}
                <span>Email to</span>
                <span>{d.emailTo.join(', ') || '—'}{d.emailCc.length ? ` · cc ${d.emailCc.join(', ')}` : ''}</span>
                {d.salesVoucher && (
                  <>
                    <span>Ledger</span>
                    <span className="fi-links">
                      <LinkChip icon="book" onClick={() => navigate(`/ledger?voucher=${d.salesVoucher!.id}`)}>{d.salesVoucher.number}</LinkChip>
                      {d.filingDocumentId && <LinkChip icon="archive" onClick={() => navigate(`/filing?q=${encodeURIComponent(d.number ?? '')}`)}>Filing cabinet</LinkChip>}
                    </span>
                  </>
                )}
                {d.adjustmentNote && (
                  <>
                    <span>Adjustment note</span>
                    <span>{d.adjustmentNote} <span className="fin-muted fin-small">(approved {finHoursLabel(d.sourceMinutes)} h)</span></span>
                  </>
                )}
                {d.cancelReason && (
                  <>
                    <span>Cancelled</span>
                    <span>{d.cancelReason}</span>
                  </>
                )}
              </div>
              <Section title={<><Icon name="clock" size={13} />Linked time entries</>}>
                {d.timeEntries.length ? (
                  <table className="fin-lines hrf-lines">
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th>Task</th>
                        <th className="num">Hours</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.timeEntries.map((t, i) => (
                        <tr key={i}>
                          <td><span className="fi-emp"><RcAvatar name={t.employeeName} size={24} />{t.employeeName}</span></td>
                          <td>{t.taskLabel}</td>
                          <td className="num tnum">{t.hours}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="fi-soft-note"><Icon name="pen" size={14} />No timesheet entries are linked — the hours were entered manually.</div>
                )}
              </Section>
              {d.payments.length > 0 && (
                <Section title={<><Icon name="wallet" size={13} />Payments</>}>
                  <table className="fin-lines hrf-lines">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Mode</th>
                        <th className="num">Received</th>
                        {!gb && <th className="num">TDS</th>}
                        <th>Voucher</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {d.payments.map((p) => (
                        <tr key={p.id}>
                          <td><span className="hrf-date">{formatDate(p.date)}</span></td>
                          <td><span className="fi-mode">{p.mode}</span>{p.reference ? <span className="fin-muted fin-small"> · {p.reference}</span> : ''}</td>
                          <td className="num"><span className="hrf-money hrf-cr">{formatINR(p.amountPaise)}</span></td>
                          {!gb && <td className="num tnum">{amt(p.tdsPaise)}</td>}
                          <td>{p.voucherNumber ? <span className="em-code">{p.voucherNumber}</span> : '—'}</td>
                          <td className="num">
                            {d.status !== 'CANCELLED' && (
                              <button className="btn btn-ghost btn-sm fi-btn-ic hrf-danger" disabled={reversePay.isPending} onClick={() => reversePay.mutate(p.id)}><Icon name="rotate" size={13} />Reverse</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Section>
              )}
              {d.creditNotes.length > 0 && (
                <Section title={<><Icon name="fileText" size={13} />Credit notes</>}>
                  <div className="fi-cns">
                    {d.creditNotes.map((c) => (
                      <div key={c.id} className="fi-cn">
                        <span className="em-code">{c.number}</span>
                        <span className="fin-muted fin-small">{formatDate(c.date)}</span>
                        <span className="hrf-money fi-cn-amt">{formatINR(c.totalPaise)}</span>
                        <span className="fi-cn-reason">{c.reason}</span>
                      </div>
                    ))}
                  </div>
                </Section>
              )}
              <Section title={<><Icon name="history" size={13} />Timeline</>}>
                <ol className="fi-timeline">
                  {d.timeline.map((t, i) => (
                    <li key={i}>
                      <i aria-hidden="true" />
                      <span className="fi-tl-date">{formatDate(t.at)}</span>
                      <span className="fi-tl-label">{t.label}</span>
                    </li>
                  ))}
                </ol>
              </Section>
            </div>
          </div>
        )}
      </Modal>
      {d && dialog === 'issue' && (
        <ConfirmDialog
          title={`Issue the ${d.clientName} invoice?`}
          body={`It gets the next invoice number, posts the sale and output ${tax} to the ledger, and the PDF is filed under Bills & receipts › Sales invoices. Issued invoices can't be edited.`}
          confirmLabel={issue.isPending ? 'Issuing…' : 'Issue invoice'}
          busy={issue.isPending}
          onConfirm={() => issue.mutate(undefined)}
          onClose={() => setDialog(null)}
        />
      )}
      {d && dialog === 'delete' && (
        <ConfirmDialog
          title="Delete this draft?"
          body="The reserved timesheet hours become available for another invoice."
          confirmLabel="Delete draft"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate(undefined)}
          onClose={() => setDialog(null)}
        />
      )}
      {d && dialog === 'email' && <EmailDialog d={d} onClose={() => setDialog(null)} />}
      {d && dialog === 'pay' && <PaymentDialog d={d} onClose={() => setDialog(null)} />}
      {d && dialog === 'cancel' && (
        <ReasonDialog
          title={`Cancel ${d.label} with a credit note`}
          body={`A credit note reverses the sale and the output ${tax} in the ledger. The billed hours become available for a new invoice.`}
          confirmLabel="Issue credit note"
          danger
          onConfirm={(reason) => cancel.mutateAsync(reason)}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function EmailDialog({ d, onClose }: { d: FinInvoiceDetail; onClose: () => void }) {
  const [to, setTo] = useState<string[]>(d.emailTo);
  const [cc, setCc] = useState<string[]>(d.emailCc);
  const [message, setMessage] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const send = useAction(() => finApi.emailInvoice(d.id, { to, cc, message: message.trim() || null }), { success: 'Invoice emailed to client', invalidate: FIN_ALL, onSuccess: onClose });
  return (
    <Modal
      className={DLG}
      title={<RcDlgTitle icon="send" sub={d.clientName}>{`Email ${d.label}`}</RcDlgTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary fi-btn-ic"
            disabled={send.isPending}
            onClick={() => {
              if (!to.length) return setErr('Add at least one recipient');
              setErr(null);
              send.mutate(undefined);
            }}
          >
            <Icon name="send" size={15} />
            {send.isPending ? 'Sending…' : 'Send'}
          </button>
        </>
      }
    >
      <div className="dialog-body fi-dlg-note"><Icon name="paperclip" size={15} />{useMe().region === 'GB' ? 'The invoice PDF is attached. Bank details (sort code and account number) are included in the message.' : 'The tax invoice PDF is attached. Bank and UPI details are included in the message.'}</div>
      <div className="form-grid">
        <Field span2 label="To" htmlFor="em-to" error={err ?? undefined}>
          <ChipsInput id="em-to" value={to} onChange={setTo} placeholder="accounts@client.com" />
        </Field>
        <Field span2 label="Cc" htmlFor="em-cc">
          <ChipsInput id="em-cc" value={cc} onChange={setCc} placeholder="Optional" />
        </Field>
        <Field span2 label="Message" htmlFor="em-msg">
          <textarea id="em-msg" className="input" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional note added to the email" />
        </Field>
      </div>
    </Modal>
  );
}

function PaymentDialog({ d, onClose }: { d: FinInvoiceDetail; onClose: () => void }) {
  const gb = useMe().region === 'GB';
  const [date, setDate] = useState(todayKey());
  const [amount, setAmount] = useState(paiseToRupeesText(d.balancePaise));
  const [tds, setTds] = useState('');
  const [mode, setMode] = useState('BANK');
  const [reference, setReference] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const pay = useAction(
    () => finApi.recordPayment(d.id, { date, amountPaise: rupeesToPaise(amount), tdsPaise: tds ? rupeesToPaise(tds) : 0, mode, reference: reference.trim() || null }),
    {
      success: (r) => `${r.status === 'PAID' ? 'Paid in full' : 'Payment recorded'} · ${r.payments[r.payments.length - 1]?.voucherNumber ?? ''}`.replace(/ · $/, ''),
      invalidate: FIN_ALL,
      onSuccess: onClose,
    },
  );
  const submit = () => {
    const errs: Record<string, string> = {};
    const a = rupeesToPaise(amount);
    const t = tds ? rupeesToPaise(tds) : 0;
    if (!(a > 0)) errs.amountPaise = 'Enter the amount received';
    if (!Number.isFinite(t) || t < 0) errs.tdsPaise = 'Enter a valid TDS amount';
    if (a + t > d.balancePaise) errs.amountPaise = `Received + TDS can't exceed the balance due (${formatINR(d.balancePaise, { decimals: true })})`;
    if (!date) errs.date = 'Pick the payment date';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setFormError(null);
    pay.mutate(undefined, { onError: (e) => (setErrors(fieldErrors(e)), setFormError(errorText(e))) });
  };
  return (
    <Modal
      className={DLG}
      title={<RcDlgTitle icon="wallet" sub={d.clientName}>{`Record payment · ${d.label}`}</RcDlgTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary fi-btn-ic" disabled={pay.isPending} onClick={submit}><Icon name="check" size={15} />{pay.isPending ? 'Saving…' : 'Record payment'}</button>
        </>
      }
    >
      <div className="dialog-body fi-dlg-note fi-due-note">
        <span className="fi-due-fig"><small>Balance due</small><b className="tnum">{formatINR(d.balancePaise, { decimals: true })}</b></span>
        <span>A receipt voucher is posted to the bank and the client's ledger.</span>
      </div>
      <div className="form-grid">
        <Field label="Date received" htmlFor="pay-date" error={errors.date}>
          <input id="pay-date" type="date" className="input" value={date} max={todayKey()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Mode" htmlFor="pay-mode">
          <select id="pay-mode" className="input" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="BANK">Bank transfer</option>
            {!gb && <option value="UPI">UPI</option>}
            <option value="CHEQUE">Cheque</option>
            <option value="CASH">Cash</option>
          </select>
        </Field>
        <Field label="Amount received (₹)" htmlFor="pay-amt" error={errors.amountPaise}>
          <input id="pay-amt" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        {!gb && (
          <Field label="TDS deducted by client (₹)" htmlFor="pay-tds" error={errors.tdsPaise} hint="Sec 194J — claimable against tax">
            <input id="pay-tds" className="input" inputMode="decimal" value={tds} placeholder="0" onChange={(e) => setTds(e.target.value)} />
          </Field>
        )}
        <Field span2 label="Reference" htmlFor="pay-ref">
          <input id="pay-ref" className="input" value={reference} placeholder={gb ? 'Bank reference / cheque no.' : 'UTR / cheque no.'} onChange={(e) => setReference(e.target.value)} />
        </Field>
      </div>
      {formError && <div className="field-error fi-form-error" role="alert"><Icon name="alert" size={14} />{formError}</div>}
    </Modal>
  );
}
