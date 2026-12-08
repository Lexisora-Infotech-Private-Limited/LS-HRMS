import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { taxYearLabel, type RegionCode, type RegionStatusDto } from '@lexisora/shared';
import { ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { RC_DLG, RcDlgTitle, RcHero } from '@/modules/people/recruit-ui';
import { get, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAction } from '@/lib/query';
import '../platform.css';
import '../region-premium.css';

const KEY = ['platform', 'region'];

/** What changes when a tenant runs in each region (shown before switching). */
const WHAT_CHANGES: Record<RegionCode, string[]> = {
  IN: [
    'Rupees (₹) and Indian digit grouping',
    'India time (IST) for attendance, leave and reminders',
    'Payroll with PF, ESI, professional tax and TDS (April–March year)',
    'GST invoices, input GST and the Indian filing calendar',
    'PAN, Aadhaar, UAN and IFSC on employee records',
  ],
  GB: [
    'Pounds (£) and UK time (Europe/London, with summer time)',
    'PAYE payroll: tax codes, National Insurance, student loans, workplace pension auto-enrolment and statutory pay (SSP, SMP, SPP)',
    'Tax year 6 April – 5 April and FPS data export for HMRC-recognised software (Lexisora does not submit to HMRC yet)',
    'UK bank holidays by nation and UK holiday & absence types (5.6 weeks annual leave)',
    'Right to work checks, NI number and sort code on employee records',
    'VAT invoices (20% / 5% / 0%) and the HMRC filing calendar',
    'UK wording: Clock in, Line manager, Holiday, Rota and more',
  ],
};

/** Short code shown on the flag band. */
const CODE_LABEL: Record<RegionCode, string> = { IN: 'IN', GB: 'UK' };

type Opt = RegionStatusDto['options'][number];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const startText = (o: Opt) => `${o.taxYearStart.day} ${MONTHS[o.taxYearStart.month - 1] ?? ''}`.trim();

/** Key facts of a region as label / value / icon. */
function facts(o: Opt, year: number): { icon: IconName; label: string; value: string }[] {
  return [
    { icon: 'wallet', label: 'Currency', value: `${o.currency} (${o.currencySymbol})` },
    { icon: 'clock', label: 'Time zone', value: o.timezone },
    { icon: 'calendar', label: 'Tax year', value: `${taxYearLabel(year, o.code)} · from ${startText(o)}` },
    { icon: 'receipt', label: 'Sales tax', value: o.salesTax },
  ];
}

/** Flag-like band built from CSS (stripes per country), with the country code. */
function FlagBand({ code }: { code: RegionCode }) {
  return (
    <div className={`rg-flag f-${code.toLowerCase()}`} aria-hidden="true">
      <span className="rg-flag-art" />
      <span className="rg-flag-code">{CODE_LABEL[code]}</span>
    </div>
  );
}

/** Admin → Region & compliance: which country the company runs in, and the UK setup checklist. */
export default function RegionPage() {
  const q = useQuery({ queryKey: KEY, queryFn: () => get<RegionStatusDto>('/region') });
  const { reload, user } = useAuth();
  const qc = useQueryClient();
  const [target, setTarget] = useState<RegionCode | null>(null);
  const [vat, setVat] = useState('');
  useEffect(() => setVat(q.data?.vatNumber ?? ''), [q.data?.vatNumber]);
  const saveVat = useAction((vatNumber: string) => put<RegionStatusDto>('/region/company-tax', { vatNumber }), {
    success: (r) => (r.vatNumber ? `VAT number ${r.vatNumber} saved` : 'Marked as not VAT registered'),
    invalidate: [KEY],
  });
  const save = useAction((region: RegionCode) => put<RegionStatusDto>('/region', { region, force: !!user?.isPlatformAdmin }), {
    success: (r) => `Region set to ${r.config.name}`,
    onSuccess: async () => {
      setTarget(null);
      await reload();
      await qc.invalidateQueries();
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const done = d.checklist.filter((c) => c.done).length;
  const year = new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1;
  const cur = d.options.find((o) => o.code === d.region);
  const locked = d.blockers.length > 0;
  const pct = d.checklist.length ? Math.round((done / d.checklist.length) * 100) : 0;

  return (
    <div data-screen-label="Region & compliance" className="stack rc-page rg-page" style={{ gap: 18 }}>
      <RcHero
        icon="globe"
        title="Region & compliance"
        sub="The country your company runs in. It sets the currency, time zone, payroll and tax rules, holidays and the words on screen for everyone in this workspace."
        aside={
          cur && (
            <div className="rg-glance">
              <div className="rg-glance-head">
                <FlagBand code={cur.code} />
                <div>
                  <span className="rg-glance-k">Running in</span>
                  <b>{cur.name}</b>
                </div>
                <span className={`rg-glance-lock${locked ? ' on' : ''}`}>
                  <Icon name={locked ? 'lock' : 'checkCircle'} size={13} />
                  {locked ? 'Switching locked' : 'Switch available'}
                </span>
              </div>
              <div className="rg-glance-grid">
                {facts(cur, year).map((f) => (
                  <div key={f.label} className="rg-glance-fact">
                    <span className="rg-glance-ic" aria-hidden="true"><Icon name={f.icon} size={15} /></span>
                    <span className="rg-glance-l">{f.label}</span>
                    <span className="rg-glance-v">{f.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )
        }
      />

      <div className="rg-cards">
        {d.options.map((o) => {
          const current = o.code === d.region;
          return (
            <section key={o.code} className={`rg-card${current ? ' current' : ''}`}>
              {current && <span className="rg-ribbon"><Icon name="check" size={12} />Current region</span>}
              <FlagBand code={o.code} />
              <div className="rg-card-body">
                <div className="rg-card-head">
                  <div>
                    <span className="rg-kicker">{current ? 'Current region' : 'Available'}</span>
                    <h3>{o.name}</h3>
                  </div>
                  <span className={`rg-pill${current ? ' on' : ''}`}><i aria-hidden="true" />{current ? 'In use' : 'Available'}</span>
                </div>
                <div className="rg-facts">
                  {facts(o, year).map((f) => (
                    <span key={f.label} className="rg-fact" title={f.label}>
                      <Icon name={f.icon} size={13} />
                      {f.value}
                    </span>
                  ))}
                </div>
                <ul className="rg-list">
                  {WHAT_CHANGES[o.code].map((t) => (
                    <li key={t}>
                      <span className="rg-check" aria-hidden="true"><Icon name="check" size={12} /></span>
                      {t}
                    </li>
                  ))}
                </ul>
                {!current && (
                  <button className="btn rg-switch" disabled={locked || save.isPending} onClick={() => setTarget(o.code)}>
                    <Icon name="refresh" size={16} />
                    Switch to {o.name}
                    <Icon name="arrowRight" size={16} />
                  </button>
                )}
                {!current && locked && <span className="rg-locked-hint"><Icon name="lock" size={13} />Switching is locked — see below</span>}
              </div>
            </section>
          );
        })}
      </div>

      {locked && (
        <section className="rg-panel rg-panel-warn">
          <header className="rg-panel-head">
            <span className="rg-panel-ic" aria-hidden="true"><Icon name="lock" size={17} /></span>
            <div>
              <span className="rg-kicker">Switching is locked</span>
              <h3>Why the region cannot be changed here</h3>
            </div>
          </header>
          <ul className="rg-blockers">
            {d.blockers.map((b) => (
              <li key={b}><Icon name="alert" size={14} />{b}</li>
            ))}
          </ul>
          <div className="rg-panel-note">
            Records already issued keep the rules they were made under. Contact Lexisora support to move an established company to another country.
          </div>
        </section>
      )}

      {d.region === 'GB' && (
        <section className="rg-panel">
          <header className="rg-panel-head">
            <span className="rg-panel-ic" aria-hidden="true"><Icon name="receipt" size={17} /></span>
            <div>
              <span className="rg-kicker">HMRC</span>
              <h3>VAT registration</h3>
            </div>
            <span className={`rg-pill${d.vatNumber ? ' on' : ''}`}><i aria-hidden="true" />{d.vatNumber ? 'VAT registered' : 'Not registered'}</span>
          </header>
          <div className="rg-vat">
            <div className="field" style={{ minWidth: 260, flex: 1 }}>
              <label htmlFor="rg-vat">VAT number</label>
              <input id="rg-vat" className="input" value={vat} onChange={(e) => setVat(e.target.value.toUpperCase())} placeholder="GB123456789 (empty if not VAT registered)" />
            </div>
            <button className="btn btn-primary rg-btn" disabled={saveVat.isPending} onClick={() => saveVat.mutate(vat)}>
              <Icon name="check" size={15} />
              Save
            </button>
          </div>
          <div className="rg-panel-note">Printed on VAT invoices. Leave it empty if the company is not VAT registered: invoices are then issued without VAT.</div>
        </section>
      )}

      {d.region === 'GB' && (
        <section className="rg-panel">
          <header className="rg-panel-head">
            <span className="rg-panel-ic" aria-hidden="true"><Icon name="listChecks" size={17} /></span>
            <div>
              <span className="rg-kicker">{done} of {d.checklist.length} done</span>
              <h3>UK setup checklist</h3>
            </div>
            <div className="rg-prog" aria-hidden="true">
              <b className="tnum">{pct}%</b>
              <span className="rg-bar"><i style={{ width: `${pct}%` }} /></span>
            </div>
          </header>
          <ol className="rg-steps">
            {d.checklist.map((c) => (
              <li key={c.key} className={`rg-step${c.done ? ' done' : ''}`}>
                <span className="rg-step-ic" aria-hidden="true"><Icon name={c.done ? 'check' : 'dot'} size={14} /></span>
                <span className="rg-step-text">
                  <b>{c.label}</b>
                  <span>{c.detail}</span>
                </span>
                <span className={`rg-pill sm${c.done ? ' on' : ' todo'}`}><i aria-hidden="true" />{c.done ? 'Done' : 'To do'}</span>
                <Link className="rg-open" to={c.link}>
                  Open
                  <Icon name="arrowRight" size={13} />
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}

      {target && cur && <SwitchDialog from={cur} to={d.options.find((o) => o.code === target)!} year={year} busy={save.isPending} onConfirm={() => save.mutate(target)} onClose={() => setTarget(null)} />}
    </div>
  );
}

/** Confirmation before switching region: current → target comparison and what changes for everyone. */
function SwitchDialog({ from, to, year, busy, onConfirm, onClose }: { from: Opt; to: Opt; year: number; busy: boolean; onConfirm: () => void; onClose: () => void }) {
  const rows: { icon: IconName; label: string; a: string; b: string }[] = [
    { icon: 'wallet', label: 'Currency', a: `${from.currency} (${from.currencySymbol})`, b: `${to.currency} (${to.currencySymbol})` },
    { icon: 'clock', label: 'Time zone', a: from.timezone, b: to.timezone },
    { icon: 'calendar', label: 'Tax year', a: `${taxYearLabel(year, from.code)} · ${startText(from)}`, b: `${taxYearLabel(year, to.code)} · ${startText(to)}` },
    { icon: 'receipt', label: 'Sales tax', a: from.salesTax, b: to.salesTax },
  ];
  return (
    <Modal
      title={<RcDlgTitle icon="globe" sub="Applies to everyone in this workspace straight away">Switch to {to.name}?</RcDlgTitle>}
      className={`${RC_DLG} rg-dlg`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary rg-btn" disabled={busy} onClick={onConfirm}>
            <Icon name="refresh" size={15} />
            {busy ? 'Switching…' : 'Switch region'}
          </button>
        </>
      }
    >
      <div className="rg-dlg-body">
        <div className="rg-route">
          <div className="rg-route-end">
            <FlagBand code={from.code} />
            <span><small>Now</small><b>{from.name}</b></span>
          </div>
          <span className="rg-route-arrow" aria-hidden="true"><Icon name="arrowRight" size={18} /></span>
          <div className="rg-route-end to">
            <FlagBand code={to.code} />
            <span><small>After switching</small><b>{to.name}</b></span>
          </div>
        </div>

        <div className="rg-cmp" role="table" aria-label="What changes">
          {rows.map((r) => (
            <div key={r.label} className="rg-cmp-row" role="row">
              <span className="rg-cmp-l" role="rowheader"><Icon name={r.icon} size={14} />{r.label}</span>
              <span className="rg-cmp-a" role="cell">{r.a}</span>
              <Icon name="arrowRight" size={13} />
              <span className={`rg-cmp-b${r.a !== r.b ? ' changed' : ''}`} role="cell">{r.b}</span>
            </div>
          ))}
        </div>

        <div className="rg-warn">
          <span className="rg-warn-ic" aria-hidden="true"><Icon name="alert" size={16} /></span>
          <div>
            <b>Everyone in this workspace will see the new currency, time zone, wording and rules straight away.</b>
            <span>Existing records are not converted.</span>
            {to.code === 'GB' && <span>After switching, finish the UK setup checklist before running the first UK pay run.</span>}
          </div>
        </div>
      </div>
    </Modal>
  );
}
