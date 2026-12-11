import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDate, formatINR, type GratuityReportRow, type GratuitySettings } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { Check, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon } from '@/components/icons';
import { DataTable, type Column } from '@/components/table';
import { RC_DLG, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { lpApi, lpKeys } from '../api';
import '../leavepay.css';
import '../hr-finance.css';
import '../gratuity.css';

type Filter = 'all' | 'eligible' | 'accruing';

const svc = (s: GratuityReportRow['service']) => `${s.years}y ${s.months}m`;

/** CSV of the liability (one row per employee), for Finance's provision entry. */
function exportCsv(rows: GratuityReportRow[], asOf: string) {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const head = ['Emp code', 'Name', 'Department', 'Joined', 'Service', 'Years counted', 'Basic + DA / month', 'Gratuity', 'Eligible', 'Eligible from'];
  const lines = rows.map((r) => [r.empCode, r.name, r.department ?? '', r.joiningDate, svc(r.service), r.countedYears, r.basicDaMonthlyPaise / 100, r.amountPaise / 100, r.eligible ? 'Yes' : 'No', r.eligibleOn ?? ''].map(esc).join(','));
  const url = URL.createObjectURL(new Blob([[head.map(esc).join(','), ...lines].join('\r\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `gratuity-liability-${asOf}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Finance → Gratuity (India): what the company owes each employee today, and how it is worked out. */
export default function GratuityPage() {
  const q = useQuery({ queryKey: lpKeys.gratuity, queryFn: lpApi.gratuityReport });
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(false);
  const data = q.data;
  const all = data?.rows ?? [];

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter((r) => (filter === 'all' || (filter === 'eligible') === r.eligible) && (!s || `${r.name} ${r.empCode} ${r.department ?? ''}`.toLowerCase().includes(s)));
  }, [all, filter, search]);

  const cols: Column<GratuityReportRow>[] = [
    {
      key: 'e',
      header: 'Employee',
      render: (r) => (
        <span className="gr-emp">
          <b>{r.name}</b>
          <small>{r.empCode}{r.department ? ` · ${r.department}` : ''}</small>
        </span>
      ),
    },
    { key: 'j', header: 'Joined', render: (r) => formatDate(r.joiningDate) },
    { key: 's', header: 'Service', render: (r) => <span className="gr-svc">{svc(r.service)}</span> },
    { key: 'y', header: 'Years counted', num: true, render: (r) => r.countedYears },
    { key: 'b', header: 'Basic + DA / month', num: true, render: (r) => formatINR(r.basicDaMonthlyPaise) },
    {
      key: 'g',
      header: 'Gratuity',
      num: true,
      render: (r) => (
        <b className="gr-amt">
          {formatINR(r.amountPaise)}
          {r.capped && <span className="gr-cap" title="Limited to the cap">cap</span>}
        </b>
      ),
    },
    {
      key: 'st',
      header: 'Status',
      render: (r) =>
        r.eligible ? (
          <span className="gr-chip ok"><Icon name="checkCircle" size={12} />Eligible</span>
        ) : (
          <span className="gr-chip wait" title="Before 5 years of service this is a provision, not payable"><Icon name="hourglass" size={12} />From {formatDate(r.eligibleOn)}</span>
        ),
    },
  ];

  const dash = data ? undefined : '—';
  return (
    <div data-screen-label="Gratuity" className="stack rc-page em-page hrf-page gr-page" style={{ gap: 18 }}>
      <RcHero
        icon="gift"
        title="Gratuity"
        sub="What the company owes each employee under the Payment of Gratuity Act, worked out from today's Basic + DA."
        actions={
          <>
            <button className="btn rc-btn-glow" onClick={() => setEditing(true)} disabled={!data}>
              <Icon name="settings" size={16} />
              Settings
            </button>
            <button className="btn rc-btn-glow" onClick={() => data && exportCsv(data.rows, data.asOf)} disabled={!data?.rows.length}>
              <Icon name="download" size={16} />
              Export CSV
            </button>
          </>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={<span className="hrf-fig-text">{dash ?? formatINR(data!.totals.liabilityPaise)}</span>} label="Total liability" icon="wallet" tone="violet" />
            <RcFigure value={<span className="hrf-fig-text">{dash ?? formatINR(data!.totals.eligibleLiabilityPaise)}</span>} label="Payable if all left today" icon="checkCircle" tone="green" />
            <RcFigure value={dash ?? `${data!.totals.eligible} / ${data!.totals.employees}`} label="Eligible (5+ years)" icon="users" tone="blue" />
            <RcFigure value={<span className="hrf-fig-text">{dash ?? formatINR(data!.settings.capRupees * 100)}</span>} label="Cap" icon="shield" tone="amber" />
          </div>
        }
      />

      {data && <FormulaNote settings={data.settings} />}

      {q.error ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Loading />
      ) : (
        <section className="pcard gr-card">
          <div className="pcard-h gr-head">
            <RcSeg
              label="Filter employees"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: 'All', count: all.length, icon: 'users' },
                { value: 'eligible', label: 'Eligible', count: data!.totals.eligible, icon: 'checkCircle' },
                { value: 'accruing', label: 'Under 5 years', count: all.length - data!.totals.eligible, icon: 'hourglass' },
              ]}
            />
            <label className="gr-search end">
              <Icon name="search" size={14} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, code or department" aria-label="Search employees" />
            </label>
          </div>
          {all.length ? (
            <div className="ptable">
              <DataTable columns={cols} rows={rows} rowKey={(r) => r.employeeId} empty="No employee matches." />
            </div>
          ) : (
            <RcEmpty icon="gift" title="No one to show yet.">Employees appear here once they have a joining date and a salary with Basic pay.</RcEmpty>
          )}
          {!!data!.skipped.length && (
            <details className="gr-skipped">
              <summary><Icon name="alert" size={14} />{data!.skipped.length} employee{data!.skipped.length === 1 ? '' : 's'} left out</summary>
              <ul>
                {data!.skipped.map((s) => (
                  <li key={s.employeeId}><b>{s.name}</b> · {s.reason}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {editing && data && <SettingsDialog initial={data.settings} onClose={() => setEditing(false)} />}
    </div>
  );
}

function FormulaNote({ settings }: { settings: GratuitySettings }) {
  return (
    <div className="hrf-note gr-note">
      <Icon name="book" size={16} />
      <span>
        <b>Basic + DA × 15 / {settings.covered ? 26 : 30} × years of service</b>
        {settings.covered ? ' (a part year over six months counts as a full year)' : ' (completed years only: not covered by the Act)'}, up to {formatINR(settings.capRupees * 100)}.
        Payable after {settings.count240Days ? '4 years and 240 days' : '5 years'} of continuous service, or on death or disablement at any time. Before that, the figure is a provision only.
      </span>
    </div>
  );
}

function SettingsDialog({ initial, onClose }: { initial: GratuitySettings; onClose: () => void }) {
  const [s, setS] = useState(initial);
  const [cap, setCap] = useState(String(initial.capRupees));
  const capNum = Number(cap);
  const capError = cap === '' || !Number.isInteger(capNum) || capNum < 0 ? 'Enter the cap in whole rupees' : null;
  const save = useAction((body: GratuitySettings) => lpApi.saveGratuitySettings(body), { success: 'Gratuity settings saved', invalidate: [lpKeys.gratuity], onSuccess: onClose });
  return (
    <Modal
      title={<RcDlgTitle icon="settings" sub="How gratuity is worked out for everyone in the company.">Gratuity settings</RcDlgTitle>}
      onClose={onClose}
      className={RC_DLG}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!!capError || save.isPending} onClick={() => save.mutate({ ...s, capRupees: capNum })}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="stack gr-settings" style={{ gap: 14 }}>
        <div className="gr-opt">
          <Check checked={s.covered} onChange={(v) => setS({ ...s, covered: v })} label="Covered by the Payment of Gratuity Act" />
          <p>On for companies with 10 or more employees: 15/26 of monthly Basic + DA, and a part year over six months counts as a year. Off: 15/30 and completed years only.</p>
        </div>
        <div className="gr-opt">
          <Check checked={s.count240Days} onChange={(v) => setS({ ...s, count240Days: v })} label="Count 4 years and 240 days as 5 years" />
          <p>Some courts read continuous service this way. Leave off to pay only after a full 5 years.</p>
        </div>
        <div className="field">
          <label htmlFor="gr-cap">Upper limit (₹)</label>
          <input id="gr-cap" className="input" inputMode="numeric" aria-invalid={!!capError} value={cap} onChange={(e) => setCap(e.target.value.replace(/\D/g, ''))} />
          {capError ? <div className="field-error">{capError}</div> : <div className="field-hint">The statutory limit is ₹20,00,000.</div>}
        </div>
      </div>
    </Modal>
  );
}
