import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { taxYearLabel, type RegionCode, type RegionStatusDto } from '@lexisora/shared';
import { ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { RcHero } from '@/modules/people/recruit-ui';
import { get, put } from '@/lib/api';
import { useAction } from '@/lib/query';
import '../platform.css';
import '../region-premium.css';

const KEY = ['platform', 'region'];

/** What each region means for a company (reference only — the region is set by Lexisora when the tenant is provisioned). */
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

/** Admin → Region & compliance: which country the company runs in (reference view), and the UK setup checklist. */
export default function RegionPage() {
  const q = useQuery({ queryKey: KEY, queryFn: () => get<RegionStatusDto>('/region') });
  const [vat, setVat] = useState('');
  useEffect(() => setVat(q.data?.vatNumber ?? ''), [q.data?.vatNumber]);
  const saveVat = useAction((vatNumber: string) => put<RegionStatusDto>('/region/company-tax', { vatNumber }), {
    success: (r) => (r.vatNumber ? `VAT number ${r.vatNumber} saved` : 'Marked as not VAT registered'),
    invalidate: [KEY],
  });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const done = d.checklist.filter((c) => c.done).length;
  const year = new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1;
  const cur = d.options.find((o) => o.code === d.region);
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
                <span className="rg-glance-lock">
                  <Icon name="lock" size={13} />
                  Set by Lexisora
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
                    <span className="rg-kicker">{current ? 'Current region' : 'Other region'}</span>
                    <h3>{o.name}</h3>
                  </div>
                  <span className={`rg-pill${current ? ' on' : ''}`}><i aria-hidden="true" />{current ? 'In use' : 'Reference'}</span>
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
              </div>
            </section>
          );
        })}
      </div>

      <section className="rg-panel">
        <header className="rg-panel-head">
          <span className="rg-panel-ic" aria-hidden="true"><Icon name="lock" size={17} /></span>
          <div>
            <span className="rg-kicker">Managed by Lexisora</span>
            <h3>How the company region is set</h3>
          </div>
        </header>
        <div className="rg-panel-note">
          A company's country is set by Lexisora when the workspace is created, and every record is kept under that region's
          currency and tax rules. To move an established company to another country, contact Lexisora support.
        </div>
      </section>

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
    </div>
  );
}
