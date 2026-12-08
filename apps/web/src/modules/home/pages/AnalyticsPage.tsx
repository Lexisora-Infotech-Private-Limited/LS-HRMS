import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, formatINR, formatINRCompact, formatTime, type AnalyticsDto, type Insight, type MonthPoint } from '@lexisora/shared';
import { ColumnChart, monthLabel } from '@/components/ColumnChart';
import { Card, ErrorBlock, Kpis, Loading, PageHeader, Tabs, Tag, type Tone } from '@/components/ui';
import { homeApi, homeKeys } from '../home-api';

const INSIGHT_TONE: Record<Insight['tone'], Tone> = { attention: 'danger', info: 'accent', good: 'outline' };
const INSIGHT_WORD: Record<Insight['tone'], string> = { attention: 'Worth a look', info: 'Note', good: 'Good' };
const last = (s: MonthPoint[]) => s[s.length - 1]?.value ?? 0;
const prev = (s: MonthPoint[]) => s[s.length - 2]?.value ?? 0;
const pct = (v: number) => `${v}%`;

/**
 * HR analytics: headcount, joiners and leavers, turnover, absence, lateness, leave, overtime and
 * payroll cost over complete months, by department, with rule-based insights. Everything is
 * aggregate and decision support only; nothing here acts on a person.
 */
export default function AnalyticsPage() {
  const [months, setMonths] = useState(6);
  const [view, setView] = useState<'charts' | 'table'>('charts');
  const q = useQuery({ queryKey: [...homeKeys.analytics, months], queryFn: () => homeApi.analytics(months) });

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const d = q.data;
  const range = `${monthLabel(d.months[0]!, true)} – ${monthLabel(d.months[d.months.length - 1]!, true)}`;

  return (
    <div data-screen-label="HR analytics" className="stack" style={{ gap: 18 }}>
      <PageHeader
        title="HR analytics"
        sub={`Complete months ${range}. Company and department totals only; insights are suggestions for a conversation, not decisions.`}
        actions={
          <div className="row" style={{ gap: 8 }}>
            <select className="input" value={months} onChange={(e) => setMonths(Number(e.target.value))} aria-label="Period">
              <option value={3}>Last 3 months</option>
              <option value={6}>Last 6 months</option>
              <option value={12}>Last 12 months</option>
            </select>
          </div>
        }
      />

      <Kpis
        items={[
          { label: 'Headcount', value: last(d.headcount).toLocaleString(), sub: delta(prev(d.headcount), last(d.headcount), 'vs month before') },
          { label: 'Annual turnover', value: pct(d.turnoverPct), sub: 'leavers in 12 months ÷ average headcount' },
          { label: 'Absence last month', value: pct(last(d.absenceRatePct)), sub: 'of expected working days' },
          { label: 'Approved overtime', value: `${last(d.overtimeHours)} h`, sub: 'last month' },
          ...(d.payrollCost ? [{ label: 'Payroll cost', value: formatINRCompact(last(d.payrollCost)), sub: 'gross + employer contributions, last month' }] : []),
        ]}
      />

      <Card kicker="Decision support" title="Insights">
        <div className="stack" style={{ gap: 10 }}>
          {d.insights.map((i) => (
            <div key={i.key} className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
              <Tag tone={INSIGHT_TONE[i.tone]}>{INSIGHT_WORD[i.tone]}</Tag>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{i.title}</div>
                <div className="faint" style={{ fontSize: 13 }}>
                  {i.detail} {i.link && <Link to={i.link}>Open</Link>}
                </div>
              </div>
            </div>
          ))}
          <div className="faint" style={{ fontSize: 12 }}>
            Built from simple rules over the totals below. Departments with fewer than three people are left out so no one can be singled out.
          </div>
        </div>
      </Card>

      <Tabs
        value={view}
        onChange={setView}
        tabs={[
          { value: 'charts', label: 'Charts' },
          { value: 'table', label: 'Table' },
        ]}
      />

      {view === 'charts' ? (
        <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
          <Card kicker="People" title="Headcount at month end">
            <ColumnChart label="Headcount" points={d.headcount} estimates={d.forecast.headcount} />
            <EstimateNote />
          </Card>
          <Card kicker="People" title="Joiners">
            <ColumnChart label="Joiners" points={d.joiners} />
          </Card>
          <Card kicker="People" title="Leavers">
            <ColumnChart label="Leavers" points={d.leavers} />
          </Card>
          <Card kicker="Attendance" title="Absence rate">
            <ColumnChart label="Absence rate" points={d.absenceRatePct} format={pct} />
          </Card>
          <Card kicker="Attendance" title="Late arrivals">
            <ColumnChart label="Late arrivals" points={d.lateArrivals} />
          </Card>
          <Card kicker="Time off" title="Approved leave days">
            <ColumnChart label="Approved leave days" points={d.leaveDays} />
          </Card>
          <Card kicker="Workforce" title="Approved overtime hours">
            <ColumnChart label="Approved overtime hours" points={d.overtimeHours} format={(v) => `${v} h`} />
          </Card>
          {d.payrollCost && (
            <Card kicker="Finance" title="Payroll cost">
              <ColumnChart label="Payroll cost" points={d.payrollCost} estimates={d.forecast.payrollCost ?? []} format={(v) => formatINRCompact(v)} />
              <EstimateNote />
            </Card>
          )}
        </div>
      ) : (
        <MonthTable d={d} />
      )}

      <Card kicker="Last complete month" title="By department">
        {d.departments.length === 0 ? (
          <div className="faint" style={{ fontSize: 13 }}>No active employees yet.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Department</th>
                  <th style={{ textAlign: 'right' }}>Headcount</th>
                  <th style={{ textAlign: 'right' }}>Absence</th>
                  <th style={{ textAlign: 'right' }}>Late arrivals</th>
                  <th style={{ textAlign: 'right' }}>Avg tenure</th>
                  <th style={{ textAlign: 'right' }}>Left in 12 months</th>
                </tr>
              </thead>
              <tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
                {d.departments.map((x) => (
                  <tr key={x.id ?? 'none'}>
                    <td>{x.name}</td>
                    <td style={{ textAlign: 'right' }}>{x.headcount}</td>
                    <td style={{ textAlign: 'right' }}>{pct(x.absenceRatePct)}</td>
                    <td style={{ textAlign: 'right' }}>{x.lateArrivals}</td>
                    <td style={{ textAlign: 'right' }}>{tenure(x.avgTenureMonths)}</td>
                    <td style={{ textAlign: 'right' }}>{x.leaversLast12}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <div className="faint" style={{ fontSize: 12 }}>Updated {formatDate(d.generatedAt)} {formatTime(d.generatedAt)}</div>
    </div>
  );
}

function EstimateNote() {
  return (
    <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>
      Lighter columns are a straight-line estimate from the months shown, not a plan.
    </div>
  );
}

function MonthTable({ d }: { d: AnalyticsDto }) {
  const rows: { label: string; s: MonthPoint[]; f?: (v: number) => string }[] = [
    { label: 'Headcount', s: d.headcount },
    { label: 'Joiners', s: d.joiners },
    { label: 'Leavers', s: d.leavers },
    { label: 'Absence rate', s: d.absenceRatePct, f: pct },
    { label: 'Late arrivals', s: d.lateArrivals },
    { label: 'Leave days', s: d.leaveDays },
    { label: 'Overtime hours', s: d.overtimeHours },
    ...(d.payrollCost ? [{ label: 'Payroll cost', s: d.payrollCost, f: (v: number) => formatINR(v) }] : []),
  ];
  return (
    <div className="card" style={{ overflowX: 'auto' }}>
      <table className="table">
        <thead>
          <tr>
            <th>Measure</th>
            {d.months.map((m) => (
              <th key={m} style={{ textAlign: 'right' }}>{monthLabel(m, true)}</th>
            ))}
          </tr>
        </thead>
        <tbody style={{ fontVariantNumeric: 'tabular-nums' }}>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              {r.s.map((p) => (
                <td key={p.month} style={{ textAlign: 'right' }}>{(r.f ?? ((v: number) => v.toLocaleString()))(p.value)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function delta(a: number, b: number, what: string): string {
  const n = b - a;
  if (!n) return `no change ${what}`;
  return `${n > 0 ? '+' : '−'}${Math.abs(n)} ${what}`;
}

function tenure(m: number): string {
  if (m < 12) return `${m} mo`;
  const y = Math.floor(m / 12);
  const r = m % 12;
  return r ? `${y} y ${r} mo` : `${y} y`;
}
