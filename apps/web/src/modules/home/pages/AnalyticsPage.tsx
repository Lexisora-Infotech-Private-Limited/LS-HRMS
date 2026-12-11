import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, formatINR, formatINRCompact, formatTime, type AnalyticsDto, type Insight, type MonthPoint } from '@lexisora/shared';
import { ColumnChart, monthLabel, type ChartTone } from '@/components/ColumnChart';
import { AreaChart, DivergingChart } from '@/components/TrendCharts';
import { ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { HealthPill, PillTabs, SectionHead, StatTiles, WorkHero, type Health } from '@/components/premium';
import { homeApi, homeKeys } from '../home-api';
import '../home.css';

const INSIGHT_LOOK: Record<Insight['tone'], { kind: Health; word: string; icon: IconName }> = {
  attention: { kind: 'warn', word: 'Worth a look', icon: 'alert' },
  info: { kind: 'done', word: 'Note', icon: 'sparkle' },
  good: { kind: 'good', word: 'Good', icon: 'check' },
};
const last = (s: MonthPoint[]) => s[s.length - 1]?.value ?? 0;
const prev = (s: MonthPoint[]) => s[s.length - 2]?.value ?? 0;
const pct = (v: number) => `${v}%`;
const pts = (v: number) => `${Math.round(v * 10) / 10} pts`;
const lastMonth = (s: MonthPoint[]) => s[s.length - 1]?.month ?? '';

type Delta = { text: string; kind: 'good' | 'bad' | 'flat' };
/** Change from the month before, coloured by which direction is better (`none`: neither). */
function trend(s: MonthPoint[], better: 'up' | 'down' | 'none', fmt: (v: number) => string = (v) => v.toLocaleString()): Delta {
  if (s.length < 2) return { text: 'first month shown', kind: 'flat' };
  const diff = Math.round((last(s) - prev(s)) * 10) / 10;
  const vs = `vs ${monthLabel(s[s.length - 2]!.month)}`;
  if (!diff) return { text: `no change ${vs}`, kind: 'flat' };
  const up = diff > 0;
  const kind = better === 'none' ? 'flat' : up === (better === 'up') ? 'good' : 'bad';
  return { text: `${up ? '▲' : '▼'} ${fmt(Math.abs(diff))} ${vs}`, kind };
}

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
  // Months at the end with no payroll cost haven't been run yet: leave them out rather than plot ₹0.
  const payCut = d.payrollCost ? d.payrollCost.length - [...d.payrollCost].reverse().findIndex((p) => p.value > 0) : 0;
  const payRan = d.payrollCost ? (payCut > d.payrollCost.length ? [] : d.payrollCost.slice(0, payCut)) : null;
  const payPending = d.payrollCost && payRan ? d.payrollCost.slice(payRan.length) : [];
  const range = `${monthLabel(d.months[0]!, true)} – ${monthLabel(d.months[d.months.length - 1]!, true)}`;

  return (
    <div data-screen-label="HR analytics" className="stack hm-page" style={{ gap: 18 }}>
      <WorkHero
        icon="trendingUp"
        kicker={<>Complete months {range}</>}
        title="HR analytics"
        sub="Company and department totals only; insights are suggestions for a conversation, not decisions."
        actions={
          <label className="hm-an-period">
            <Icon name="calendar" size={15} />
            <select className="input" value={months} onChange={(e) => setMonths(Number(e.target.value))} aria-label="Period">
              <option value={3}>Last 3 months</option>
              <option value={6}>Last 6 months</option>
              <option value={12}>Last 12 months</option>
            </select>
          </label>
        }
      />

      <StatTiles
        items={[
          { label: 'Headcount', icon: 'users', tone: 'blue', value: last(d.headcount).toLocaleString(), sub: delta(prev(d.headcount), last(d.headcount), 'vs month before') },
          { label: 'Annual turnover', icon: 'logout', tone: 'violet', value: pct(d.turnoverPct), sub: 'leavers in 12 months ÷ average headcount' },
          { label: 'Absence last month', icon: 'calendar', tone: 'amber', value: pct(last(d.absenceRatePct)), sub: 'of expected working days' },
          { label: 'Approved overtime', icon: 'clock', tone: 'slate', value: `${last(d.overtimeHours)} h`, sub: 'last month' },
          ...(d.payrollCost ? [{ label: 'Payroll cost', icon: 'wallet' as const, tone: 'green' as const, value: formatINRCompact(last(d.payrollCost)), sub: 'gross + employer contributions, last month' }] : []),
        ]}
      />

      <section className="pcard">
        <SectionHead icon="sparkle" title="Insights" count={d.insights.length} end={<span className="hm-an-tag">Decision support</span>} />
        {d.insights.length === 0 ? (
          <div className="hm-empty is-good">
            <span className="hm-empty-ic"><Icon name="check" size={24} /></span>
            <div className="hm-empty-title">Nothing stands out</div>
            <div className="hm-empty-sub">No rule flagged anything in these months.</div>
          </div>
        ) : (
          <div className="hm-an-insights">
            {d.insights.map((i) => {
              const look = INSIGHT_LOOK[i.tone];
              return (
                <div key={i.key} className={`hm-an-insight k-${look.kind}`}>
                  <span className="hm-an-insight-ic" aria-hidden="true"><Icon name={look.icon} size={17} /></span>
                  <div className="hm-an-insight-text">
                    <div className="hm-an-insight-title">{i.title}</div>
                    <div className="hm-an-insight-sub">
                      {i.detail}{' '}
                      {i.link && (
                        <Link className="hm-an-open" to={i.link}>
                          Open <Icon name="arrowRight" size={13} />
                        </Link>
                      )}
                    </div>
                  </div>
                  <HealthPill kind={look.kind}>{look.word}</HealthPill>
                </div>
              );
            })}
          </div>
        )}
        <div className="wk-hint">
          <Icon name="shield" size={15} />
          <span>Built from simple rules over the totals below. Departments with fewer than three people are left out so no one can be singled out.</span>
        </div>
      </section>

      <PillTabs
        label="View"
        value={view}
        onChange={setView}
        tabs={[
          { value: 'charts', label: 'Charts', icon: 'activity' },
          { value: 'table', label: 'Table', icon: 'layers' },
        ]}
      />

      {view === 'charts' ? (
        <div className="hm-an-charts">
          <ChartCard wide tone="blue" icon="users" tag="People" title="Headcount at month end" value={String(last(d.headcount))} delta={trend(d.headcount, 'up')} estimate>
            <AreaChart tone="blue" label="Headcount" points={d.headcount} estimates={d.forecast.headcount} height={190} />
          </ChartCard>
          <ChartCard tone="blue" icon="userPlus" tag="People" title="Joiners and leavers" value={`${last(d.joiners) - last(d.leavers) >= 0 ? '+' : ''}${last(d.joiners) - last(d.leavers)}`} delta={{ text: `net change in ${monthLabel(lastMonth(d.joiners))}`, kind: 'flat' }}>
            <DivergingChart label="Joiners and leavers" up={d.joiners} down={d.leavers} upLabel="Joined" downLabel="Left" height={168} />
          </ChartCard>
          <ChartCard tone="teal" icon="calendar" tag="Attendance" title="Absence rate" value={pct(last(d.absenceRatePct))} delta={trend(d.absenceRatePct, 'down', pts)}>
            <AreaChart tone="teal" label="Absence rate" points={d.absenceRatePct} format={pct} />
          </ChartCard>
          <ChartCard tone="teal" icon="clock" tag="Attendance" title="Late arrivals" value={String(last(d.lateArrivals))} delta={trend(d.lateArrivals, 'down')}>
            <ColumnChart tone="teal" label="Late arrivals" points={d.lateArrivals} />
          </ChartCard>
          <ChartCard tone="violet" icon="sun" tag="Time off" title="Approved leave days" value={String(last(d.leaveDays))} delta={trend(d.leaveDays, 'none')}>
            <ColumnChart tone="violet" label="Approved leave days" points={d.leaveDays} />
          </ChartCard>
          <ChartCard wide={!payRan} full={!payRan} tone="amber" icon="hourglass" tag="Workforce" title="Approved overtime hours" value={`${last(d.overtimeHours)} h`} delta={trend(d.overtimeHours, 'none', (v) => `${v} h`)}>
            <ColumnChart tone="amber" label="Approved overtime hours" points={d.overtimeHours} format={(v) => `${v} h`} />
          </ChartCard>
          {payRan && (
            <ChartCard wide tone="green" icon="wallet" tag="Finance" title="Payroll cost" value={payRan.length ? formatINRCompact(last(payRan)) : '—'} delta={payRan.length ? trend(payRan, 'none', (v) => formatINRCompact(v)) : { text: 'no payroll run yet', kind: 'flat' }} estimate={!payPending.length}>
              <AreaChart tone="green" label="Payroll cost" points={payRan} estimates={payPending.length ? [] : d.forecast.payrollCost ?? []} format={(v) => formatINRCompact(v)} />
              {!!payPending.length && (
                <div className="hm-an-note">
                  <Icon name="clock" size={14} />
                  Payroll not run yet for {payPending.map((p) => monthLabel(p.month)).join(', ')}, so those months are left out.
                </div>
              )}
            </ChartCard>
          )}
        </div>
      ) : (
        <MonthTable d={d} />
      )}

      <section className="pcard">
        <SectionHead icon="layers" title="By department" count={d.departments.length || undefined} end={<span className="hm-an-tag">Last complete month</span>} />
        {d.departments.length === 0 ? (
          <div className="hm-empty">
            <span className="hm-empty-ic"><Icon name="users" size={24} /></span>
            <div className="hm-empty-title">No departments to show</div>
            <div className="hm-empty-sub">No active employees yet.</div>
          </div>
        ) : (
          <div className="ptable">
            <table className="table hm-an-table">
              <thead>
                <tr>
                  <th>Department</th>
                  <th className="num">Headcount</th>
                  <th className="num">Absence</th>
                  <th className="num">Late arrivals</th>
                  <th className="num">Avg tenure</th>
                  <th className="num">Left in 12 months</th>
                </tr>
              </thead>
              <tbody>
                {d.departments.map((x) => (
                  <tr key={x.id ?? 'none'}>
                    <td className="hm-an-name">{x.name}</td>
                    <td className="num">{x.headcount}</td>
                    <td className="num">{pct(x.absenceRatePct)}</td>
                    <td className="num">{x.lateArrivals}</td>
                    <td className="num">{tenure(x.avgTenureMonths)}</td>
                    <td className="num">{x.leaversLast12}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <div className="hm-an-updated">
        <Icon name="refresh" size={13} />
        Updated {formatDate(d.generatedAt)} {formatTime(d.generatedAt)}
      </div>
    </div>
  );
}

function ChartCard({ icon, tag, title, value, delta, tone, wide, full, estimate, children }: { icon: IconName; tag: string; title: string; value: string; delta: Delta; tone: ChartTone; wide?: boolean; full?: boolean; estimate?: boolean; children: ReactNode }) {
  return (
    <section className={`pcard hm-an-chart tone-${tone}${wide ? ' is-wide' : ''}${full ? ' is-full' : ''}`}>
      <div className="hm-an-chead">
        <span className="hm-an-cic" aria-hidden="true"><Icon name={icon} size={17} /></span>
        <div className="hm-an-ctitle">
          <h3>{title}</h3>
          <span className="hm-an-tag">{tag}</span>
        </div>
        <div className="hm-an-cval">
          <b className="tnum">{value}</b>
          <span className={`hm-an-delta is-${delta.kind}`}>{delta.text}</span>
        </div>
      </div>
      {children}
      {estimate && <EstimateNote />}
    </section>
  );
}

function EstimateNote() {
  return (
    <div className="hm-an-note">
      <span className="hm-an-swatch" aria-hidden="true" />
      Dashed line: a straight-line estimate from the months shown, not a plan.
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
    <section className="pcard">
      <SectionHead icon="layers" title="Month by month" count={d.months.length} end={<span className="hm-an-tag">Measures</span>} />
      <div className="ptable">
        <table className="table hm-an-table">
          <thead>
            <tr>
              <th>Measure</th>
              {d.months.map((m) => (
                <th key={m} className="num">{monthLabel(m, true)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="hm-an-name">{r.label}</td>
                {r.s.map((p) => (
                  <td key={p.month} className="num">{(r.f ?? ((v: number) => v.toLocaleString()))(p.value)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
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
