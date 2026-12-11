import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { dayPartFor, formatINRCompact, type AnalyticsDto, type HolidayGroup, type MonthPoint, type NoticeDetail, type TeamToday, type TeamTodayRow } from '@lexisora/shared';
import { get } from '@/lib/api';
import { useCan, useMe } from '@/lib/auth';
import { onRealtime } from '@/lib/socket';
import { ErrorBlock, Loading, Tag } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { ColumnChart, monthLabel } from '@/components/ColumnChart';
import { PunchCard } from '@/modules/time/punch';
import { queueLook } from '@/modules/home/queues';
import { wpApi, wpKeys } from '../api';
import { NoticeDrawer } from '../components/NoticeDrawer';
import { NoticeFormModal } from '../components/NoticeForm';
import '../workplace.css';

/** The company sections of GET /dashboard (personal to-dos live on My workspace). */
const SECTIONS = ['greeting', 'quote', 'approvals', 'announcements', 'events'];
const last = (s: MonthPoint[] | null | undefined) => s?.at(-1)?.value ?? 0;
const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/**
 * Dashboard: the company's command centre. "How is the organisation doing today?" Live attendance,
 * who's out, what needs a decision, headcount and department trends, people moments and announcements.
 * Leaders (team attendance / analytics access) get the numbers; everyone else gets their punch card,
 * anything waiting on them and the company feed. Personal items (to-dos, leave, pay) are on My workspace.
 */
export default function DashboardPage() {
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const nav = useNavigate();
  const seesTeam = can(['attendance.team', 'attendance.manage']);
  const seesAnalytics = can('analytics.view');
  const leader = seesTeam || seesAnalytics;
  const punches = !!me.employeeId && can('attendance.self') && !me.punchExempt;
  const { data, isLoading, error, refetch } = useQuery({ queryKey: [...wpKeys.dashboard, 'company'], queryFn: () => wpApi.dashboard(SECTIONS), refetchInterval: 60_000, refetchOnWindowFocus: true });
  const team = useQuery({ queryKey: ['dashboard', 'team-today'], queryFn: () => get<TeamToday>('/attendance/team'), enabled: seesTeam, refetchInterval: 120_000 });
  const analytics = useQuery({ queryKey: ['dashboard', 'analytics', 6], queryFn: () => get<AnalyticsDto>('/analytics/overview', { months: 6 }), enabled: seesAnalytics, staleTime: 10 * 60_000 });
  const holidays = useQuery({ queryKey: ['time', 'holidays-upcoming'], queryFn: () => get<HolidayGroup[]>('/holidays/upcoming'), staleTime: 60 * 60_000 });
  const [openNotice, setOpenNotice] = useState<string | null>(null);
  const [editNotice, setEditNotice] = useState<NoticeDetail | null>(null);
  const [now, setNow] = useState(() => new Date());

  // Live refresh: server pushes dashboard:invalidate (approvals, notices); attendance follows punches.
  useEffect(() => {
    const refresh = () => void qc.invalidateQueries({ queryKey: wpKeys.dashboard });
    const offs = [onRealtime('dashboard:invalidate', refresh), onRealtime('notice:new', refresh)];
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => {
      offs.forEach((off) => off());
      window.clearInterval(t);
    };
  }, [qc]);

  if (isLoading && !data) return <Loading label="Loading the dashboard…" />;
  if (error && !data) return <ErrorBlock error={error} retry={() => void refetch()} />;
  const g = data?.greeting;
  const failed = new Set(data?.failed ?? []);
  const couldNotLoad = (what: string) => (
    <div className="db-muted">
      Couldn’t load {what} right now.{' '}
      <button className="wp-link" onClick={() => void refetch()}>Retry</button>
    </div>
  );
  const role = g?.title || me.title;
  const approvals = data?.approvals ?? null;
  const approvalsTotal = (approvals ?? []).reduce((s, r) => s + r.count, 0);

  return (
    <div data-screen-label="Dashboard" className="db">
      <section className="db-hero is-slim">
        <HeroArt />
        <div className="db-hero-main">
          <div className="db-hero-id">
            <span className="db-hero-ava" aria-hidden="true">{me.initials}</span>
            <div className="db-hero-text">
              <div className="db-hero-meta">
                <span className="db-date">
                  <Icon name="calendar" size={13} />
                  {g?.kicker}
                </span>
                <span className="db-clock-chip">
                  <Icon name="clock" size={13} />
                  {now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </span>
              </div>
              <h2>
                Good {dayPartFor(now)}, {g?.firstName || me.firstName}
              </h2>
              <div className="db-hero-sub">
                {role && (
                  <span className="db-role">
                    <Icon name="briefcase" size={13} />
                    {role}
                  </span>
                )}
                <span>{leader ? `${me.tenantName} · company overview` : `${me.tenantName} · what’s happening today`}</span>
              </div>
            </div>
          </div>
          {data?.quote && (
            <figure className="db-hero-quote">
              <span className="db-quote-label">
                <Icon name="sparkle" size={13} />
                Thought of the day
              </span>
              <blockquote className="db-quote-text">“{data.quote.text}”</blockquote>
              {data.quote.author && <figcaption className="db-quote-author">— {data.quote.author}</figcaption>}
            </figure>
          )}
        </div>
      </section>

      {leader && (
        <div className="dbx-kpi-row">
          <PunchCard />
          <KpiStrip team={seesTeam ? team.data : undefined} teamLoading={seesTeam && team.isLoading} a={seesAnalytics ? analytics.data : undefined} aLoading={seesAnalytics && analytics.isLoading} approvalsTotal={approvals ? approvalsTotal : null} />
        </div>
      )}

      <div className="dbx-row">
        {/* Today's punch for everyone who punches (managers / HR / CEO too), unless HR marked them "Punch-in not required". */}
        {punches && <PunchCard />}
        {!leader && <HolidaysCard rows={holidays.data} loading={holidays.isLoading} />}
        {seesTeam && <AttendanceToday t={team.data} loading={team.isLoading} failed={team.isError} />}
        {seesTeam && <WhosOut t={team.data} loading={team.isLoading} />}
        {(approvals || leader) && <NeedsAttention approvals={approvals} insights={analytics.data?.insights ?? []} failed={failed.has('approvals')} />}
      </div>

      {seesAnalytics && analytics.data && (
        <div className="dbx-row dbx-trends">
          <HeadcountTrend a={analytics.data} />
          <Departments a={analytics.data} />
        </div>
      )}

      <div className="db-low">
        <div className="db-col">
          <section className="db-card db-party band-teal">
            <div className="db-h">
              <IconTile name="cake" size={32} />
              <h3>People moments</h3>
              <div className="db-h-end">
                <button className="db-pill-link" onClick={() => nav('/notices?tab=events')}>
                  See all
                  <Icon name="arrowRight" size={13} />
                </button>
              </div>
            </div>
            {!!data?.events?.length && (
              <ul className="db-events">
                {data.events.map((e) => (
                  <li key={e.id} className="db-event">
                    <span className={`db-event-ic k-${e.kind.toLowerCase()}`}>
                      <Icon name={e.kind === 'BIRTHDAY' ? 'cake' : e.kind === 'ANNIVERSARY' ? 'award' : 'calendar'} size={17} />
                    </span>
                    <span className="db-event-what">{e.what}</span>
                    <span className="db-event-when">{e.when}</span>
                  </li>
                ))}
              </ul>
            )}
            {data && !data.events?.length &&
              (failed.has('events') ? (
                couldNotLoad('events')
              ) : (
                <div className="db-empty-party">
                  <PartyCake />
                  <span>No birthdays or anniversaries this week.</span>
                </div>
              ))}
          </section>
          {leader && <HolidaysCard rows={holidays.data} loading={holidays.isLoading} />}
        </div>

        <section className="db-card db-ann-card">
          <div className="db-h">
            <IconTile name="megaphone" size={32} />
            <h3>Announcements</h3>
            <div className="db-h-end">
              <button className="db-pill-link" onClick={() => nav('/notices')}>
                Notice board
                <Icon name="arrowRight" size={13} />
              </button>
            </div>
          </div>
          {!!data?.announcements?.length && (
            <div className="db-anns">
              {data.announcements.map((a) => (
                <article
                  key={a.id}
                  className={`db-ann${a.read ? '' : ' unread'}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setOpenNotice(a.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setOpenNotice(a.id)}
                >
                  <span className="db-ann-av" aria-hidden="true">
                    <Icon name={a.scope === 'Team' ? 'users' : 'globe'} size={21} />
                  </span>
                  <div className="db-ann-main">
                    <div className="db-ann-meta">
                      <Tag tone={a.scope === 'Global' ? 'accent' : 'outline'}>{a.scope}</Tag>
                      <span className="db-ann-date">
                        <Icon name="calendar" size={13} />
                        {a.date}
                      </span>
                    </div>
                    <h4 className="db-ann-title">
                      {a.title}
                      {!a.read && <span className="wp-dot" title="New" />}
                    </h4>
                    <p className="db-ann-body">{a.body}</p>
                  </div>
                  <span className="db-go" aria-hidden="true">
                    <Icon name="arrowRight" size={14} />
                  </span>
                </article>
              ))}
            </div>
          )}
          {data && !data.announcements?.length && (failed.has('announcements') ? couldNotLoad('announcements') : <div className="db-muted">No announcements right now.</div>)}
        </section>
      </div>

      {openNotice && (
        <NoticeDrawer
          id={openNotice}
          onClose={() => setOpenNotice(null)}
          onEdit={(n) => {
            setOpenNotice(null);
            setEditNotice(n);
          }}
        />
      )}
      {editNotice && <NoticeFormModal notice={editNotice} onClose={() => setEditNotice(null)} />}
    </div>
  );
}

// ── KPI strip ──────────────────────────────────────────────────────────────

type Kpi = { key: string; label: string; icon: IconName; tone: string; value: ReactNode; sub: string; to: string; spark?: number[] };

/** The headline numbers, each opening the page behind it. Only what the viewer is allowed to see. */
function KpiStrip({ team, teamLoading, a, aLoading, approvalsTotal }: { team?: TeamToday; teamLoading: boolean; a?: AnalyticsDto; aLoading: boolean; approvalsTotal: number | null }) {
  const nav = useNavigate();
  const tiles: Kpi[] = [];
  const wait = '…';
  if (a || aLoading) {
    const joined = last(a?.joiners);
    const left = last(a?.leavers);
    tiles.push({ key: 'head', label: 'Headcount', icon: 'users', tone: 'blue', value: a ? last(a.headcount) : wait, sub: !a ? 'Loading…' : joined || left ? `${joined} joined · ${left} left this month` : 'no change this month', to: '/analytics', spark: a?.headcount.map((p) => p.value) });
  }
  if (team || teamLoading) {
    const c = team?.counts;
    const working = c ? c.present + c.absent + c.notYetIn : 0;
    tiles.push({ key: 'in', label: 'Present today', icon: 'checkCircle', tone: 'green', value: c ? `${pct(c.present, working)}%` : wait, sub: c ? `${c.present} of ${working} working today · ${c.late} late` : 'Loading…', to: '/attendance?view=team' });
    tiles.push({ key: 'out', label: 'On leave today', icon: 'sun', tone: 'violet', value: c ? c.onLeave : wait, sub: c ? `${c.absent} absent · ${c.notYetIn} not in yet` : 'Loading…', to: '/attendance?view=team' });
  }
  if (approvalsTotal !== null) tiles.push({ key: 'appr', label: 'Approvals', icon: 'hourglass', tone: approvalsTotal ? 'amber' : 'green', value: approvalsTotal, sub: approvalsTotal ? 'waiting for a decision' : 'all caught up', to: '/inbox' });
  if (a || aLoading) {
    tiles.push({ key: 'turn', label: 'Attrition', icon: 'logout', tone: 'rose', value: a ? `${Math.round(a.turnoverPct * 10) / 10}%` : wait, sub: 'leavers in the last 12 months', to: '/analytics' });
    // The latest month that has run payroll (the current month reads ₹0 until it does).
    const ran = a?.payrollCost?.filter((p) => p.value > 0) ?? [];
    const latest = ran.at(-1);
    if (latest) tiles.push({ key: 'pay', label: 'Payroll cost', icon: 'wallet', tone: 'teal', value: formatINRCompact(latest.value), sub: `${monthLabel(latest.month, true)} · gross + employer`, to: '/analytics', spark: ran.map((p) => p.value) });
  }
  return (
    <div className="dbx-kpis" aria-label="Key numbers">
      {tiles.map((t) => (
        <button key={t.key} type="button" className={`dbx-kpi t-${t.tone}`} onClick={() => nav(t.to)}>
          <span className="dbx-kpi-top">
            <span className="dbx-kpi-ic" aria-hidden="true"><Icon name={t.icon} size={16} /></span>
            <span className="dbx-kpi-label">{t.label}</span>
          </span>
          <span className="dbx-kpi-value tnum">{t.value}</span>
          <span className="dbx-kpi-sub">{t.sub}</span>
          {t.spark && t.spark.length > 1 && <Spark values={t.spark} />}
        </button>
      ))}
    </div>
  );
}

/** Tiny single-series trend line for a KPI tile (decorative: the tile's own number is the value). */
function Spark({ values }: { values: number[] }) {
  const w = 96;
  const h = 30;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (w - 4) + 2, h - 3 - ((v - min) / span) * (h - 6)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const [lx, ly] = pts.at(-1)!;
  return (
    <svg className="dbx-spark" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={`${d}L${lx.toFixed(1)},${h}L2,${h}Z`} className="dbx-spark-area" />
      <path d={d} className="dbx-spark-line" />
      <circle cx={lx} cy={ly} r="2.6" className="dbx-spark-dot" />
    </svg>
  );
}

// ── Today's attendance ─────────────────────────────────────────────────────

const SEGMENTS = [
  { key: 'ontime', label: 'On time', cls: 's-ontime' },
  { key: 'late', label: 'Late', cls: 's-late' },
  { key: 'leave', label: 'On leave', cls: 's-leave' },
  { key: 'absent', label: 'Absent', cls: 's-absent' },
  { key: 'notin', label: 'Not in yet', cls: 's-notin' },
  { key: 'off', label: 'Off today', cls: 's-off' },
] as const;

/** Part-to-whole bar of today's statuses (labelled legend with counts). */
function AttendanceToday({ t, loading, failed }: { t?: TeamToday; loading: boolean; failed: boolean }) {
  const nav = useNavigate();
  const c = t?.counts;
  const values: Record<string, number> = c
    ? { ontime: c.present - c.late, late: c.late, leave: c.onLeave, absent: c.absent, notin: c.notYetIn, off: Math.max(0, c.total - c.present - c.onLeave - c.absent - c.notYetIn) }
    : {};
  return (
    <section className="db-card dbx-card">
      <div className="db-h">
        <IconTile name="clock" size={32} />
        <h3>Today’s attendance</h3>
        <div className="db-h-end">
          <span className="dbx-live"><i aria-hidden="true" />Live</span>
        </div>
      </div>
      {loading && <div className="db-muted">Loading…</div>}
      {failed && !c && <div className="db-muted">Couldn’t load today’s attendance.</div>}
      {c && (
        <>
          <div className="dbx-att-head">
            <span className="dbx-att-big tnum">{c.present}</span>
            <span className="dbx-att-of">of {c.total} in today</span>
          </div>
          <div className="dbx-seg" role="img" aria-label={SEGMENTS.map((s) => `${s.label} ${values[s.key]}`).join(', ')}>
            {SEGMENTS.filter((s) => values[s.key]! > 0).map((s) => (
              <span key={s.key} className={s.cls} style={{ flexGrow: values[s.key] }} title={`${s.label}: ${values[s.key]}`} />
            ))}
          </div>
          <ul className="dbx-legend">
            {SEGMENTS.filter((s) => s.key !== 'off' || values.off! > 0).map((s) => (
              <li key={s.key}>
                <i className={s.cls} aria-hidden="true" />
                <span>{s.label}</span>
                <b className="tnum">{values[s.key]}</b>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="db-foot">
        <span />
        <button className="db-pill-link soft" onClick={() => nav('/attendance?view=team')}>
          Team attendance
          <Icon name="arrowRight" size={13} />
        </button>
      </div>
    </section>
  );
}

function PersonRow({ r, end }: { r: TeamTodayRow; end: ReactNode }) {
  return (
    <li className="dbx-person">
      <span className="dbx-ava" aria-hidden="true">{initials(r.name)}</span>
      <span className="dbx-person-text">
        <span className="dbx-person-name">{r.name}</span>
        <span className="dbx-person-sub">{r.department ?? r.empCode}</span>
      </span>
      {end}
    </li>
  );
}

/** People on leave or absent today, so a leader knows who isn't available. */
function WhosOut({ t, loading }: { t?: TeamToday; loading: boolean }) {
  const nav = useNavigate();
  const rows = (t?.rows ?? []).filter((r) => /leave|absent|missed/i.test(r.status));
  const kind = (s: string) => (/leave/i.test(s) ? 'leave' : 'absent');
  return (
    <section className="db-card dbx-card">
      <div className="db-h">
        <IconTile name="users" size={32} />
        <h3>Who’s out today</h3>
        {!!rows.length && <span className="db-count-pill tnum">{rows.length}</span>}
      </div>
      {loading && <div className="db-muted">Loading…</div>}
      {t && !rows.length && (
        <div className="dbx-empty">
          <span className="dbx-empty-ic"><Icon name="check" size={22} /></span>
          <b>Everyone’s available</b>
          <span>No one is on leave or absent today.</span>
        </div>
      )}
      {!!rows.length && (
        <ul className="dbx-people">
          {rows.slice(0, 6).map((r) => (
            <PersonRow key={r.employeeId} r={r} end={<span className={`dbx-chip ${kind(r.status)}`}>{r.status}</span>} />
          ))}
        </ul>
      )}
      {rows.length > 6 && (
        <div className="db-foot">
          <button className="db-more" onClick={() => nav('/attendance?view=team')}>
            +{rows.length - 6} more
            <Icon name="arrowRight" size={13} />
          </button>
        </div>
      )}
    </section>
  );
}

// ── Needs attention ────────────────────────────────────────────────────────

/** Approvals still waiting (busiest first) and the analytics insights flagged for attention. */
function NeedsAttention({ approvals, insights, failed }: { approvals: { key: string; label: string; count: number; link: string }[] | null; insights: AnalyticsDto['insights']; failed: boolean }) {
  const nav = useNavigate();
  const open = (approvals ?? []).filter((r) => r.count > 0).sort((x, y) => y.count - x.count);
  const flags = insights.filter((i) => i.tone !== 'good').slice(0, 3);
  const total = open.reduce((s, r) => s + r.count, 0);
  return (
    <section className="db-card dbx-card">
      <div className="db-h">
        <IconTile name="bell" size={32} />
        <h3>Needs attention</h3>
        <div className="db-h-end">
          {approvals && (
            <button className="db-pill-link soft" onClick={() => nav('/inbox')}>
              Inbox{total ? ` · ${total}` : ''}
              <Icon name="arrowRight" size={13} />
            </button>
          )}
        </div>
      </div>
      {failed && <div className="db-muted">Couldn’t load approvals right now.</div>}
      {!open.length && !flags.length && !failed && (
        <div className="dbx-empty">
          <span className="dbx-empty-ic"><Icon name="check" size={22} /></span>
          <b>All clear</b>
          <span>Nothing is waiting for a decision.</span>
        </div>
      )}
      {!!open.length && (
        <ul className="dbx-attn">
          {open.slice(0, 5).map((r) => {
            const look = queueLook(r.key);
            return (
              <li key={r.key}>
                <button type="button" className={`dbx-attn-row t-${look.tone}`} onClick={() => nav(r.link)}>
                  <span className="dbx-attn-ic" aria-hidden="true"><Icon name={look.icon} size={15} /></span>
                  <span className="dbx-attn-label">{r.label}</span>
                  <b className="tnum">{r.count}</b>
                  <Icon name="chevronRight" size={15} className="dbx-attn-go" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!!flags.length && (
        <>
          <div className="dbx-sub-h">Insights</div>
          <ul className="dbx-insights">
            {flags.map((i) => (
              <li key={i.key} className={`is-${i.tone}${i.link ? ' is-link' : ''}`} onClick={i.link ? () => nav(i.link!) : undefined}>
                <Icon name={i.tone === 'attention' ? 'alert' : 'sparkle'} size={15} />
                <span>
                  <b>{i.title}</b>
                  <span>{i.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// ── Trends ─────────────────────────────────────────────────────────────────

/** Headcount over six months with the trend estimate, joiners/leavers totals underneath. */
function HeadcountTrend({ a }: { a: AnalyticsDto }) {
  const nav = useNavigate();
  const joined = a.joiners.reduce((s, p) => s + p.value, 0);
  const left = a.leavers.reduce((s, p) => s + p.value, 0);
  const first = a.headcount[0]?.value ?? 0;
  const now = last(a.headcount);
  const growth = first ? Math.round(((now - first) / first) * 1000) / 10 : 0;
  return (
    <section className="db-card dbx-card">
      <div className="db-h">
        <IconTile name="trendingUp" size={32} />
        <h3>Headcount trend</h3>
        <div className="db-h-end">
          <button className="db-pill-link soft" onClick={() => nav('/analytics')}>
            HR analytics
            <Icon name="arrowRight" size={13} />
          </button>
        </div>
      </div>
      <ColumnChart label="Headcount by month" points={a.headcount} estimates={a.forecast.headcount.slice(0, 2)} height={190} />
      <div className="dbx-facts">
        <div><span>Joined</span><b className="tnum">{joined}</b><small>last 6 months</small></div>
        <div><span>Left</span><b className="tnum">{left}</b><small>last 6 months</small></div>
        <div><span>Growth</span><b className="tnum">{growth > 0 ? '+' : ''}{growth}%</b><small>since {monthLabel(a.headcount[0]?.month ?? '')}</small></div>
      </div>
    </section>
  );
}

/** People per department (single hue, sorted), with each department's absence rate. */
function Departments({ a }: { a: AnalyticsDto }) {
  const rows = [...a.departments].sort((x, y) => y.headcount - x.headcount).slice(0, 7);
  const max = Math.max(1, ...rows.map((r) => r.headcount));
  return (
    <section className="db-card dbx-card">
      <div className="db-h">
        <IconTile name="layers" size={32} />
        <h3>Departments</h3>
        <span className="db-count-pill tnum">{a.departments.length}</span>
      </div>
      {!rows.length && <div className="db-muted">No departments yet.</div>}
      <ul className="dbx-dept">
        {rows.map((r) => (
          <li key={r.id ?? r.name} title={`${r.name}: ${r.headcount} people · ${r.absenceRatePct}% absence`}>
            <span className="dbx-dept-name">{r.name}</span>
            <span className="dbx-dept-bar"><i style={{ width: `${(r.headcount / max) * 100}%` }} /></span>
            <b className="tnum">{r.headcount}</b>
            <small className="tnum">{r.headcount ? `Absence rate ${Math.round(r.absenceRatePct * 10) / 10}%` : 'No one assigned yet'}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Holidays ───────────────────────────────────────────────────────────────

function HolidaysCard({ rows, loading }: { rows?: HolidayGroup[]; loading: boolean }) {
  return (
    <section className="db-card dbx-card">
      <div className="db-h">
        <IconTile name="sun" size={32} />
        <h3>Upcoming holidays</h3>
      </div>
      {loading && <div className="db-muted">Loading…</div>}
      {rows && !rows.length && <div className="db-muted">No holidays coming up.</div>}
      {!!rows?.length && (
        <ul className="dbx-hol">
          {rows.slice(0, 3).map((h) => {
            const d = new Date(`${h.from}T00:00:00`);
            return (
              <li key={`${h.from}${h.name}`}>
                <span className="dbx-hol-date" aria-hidden="true">
                  <small>{d.toLocaleDateString(undefined, { month: 'short' })}</small>
                  <b>{d.getDate()}</b>
                </span>
                <span className="dbx-person-text">
                  <span className="dbx-person-name">{h.name}</span>
                  <span className="dbx-person-sub">{d.toLocaleDateString(undefined, { weekday: 'long' })}{h.days > 1 ? ` · ${h.days} days` : ''}{h.type === 'OPTIONAL' ? ' · optional' : ''}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ── Decoration ─────────────────────────────────────────────────────────────

/** Faint rings and dots in the hero's corner (accent tint via currentColor). */
function HeroArt() {
  return (
    <svg className="db-hero-art" viewBox="0 0 300 240" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.2">
        <circle cx="210" cy="90" r="46" />
        <circle cx="210" cy="90" r="80" />
        <circle cx="210" cy="90" r="114" strokeDasharray="3 6" />
      </g>
      <g fill="currentColor">
        {Array.from({ length: 30 }, (_, k) => (
          <circle key={k} cx={80 + (k % 6) * 16} cy={150 + Math.floor(k / 6) * 14} r="1.4" />
        ))}
      </g>
    </svg>
  );
}

/** Empty "Birthdays & events": a layered cake with small floating balloons. */
function PartyCake() {
  return (
    <svg viewBox="0 0 150 120" aria-hidden="true">
      <g className="db-balloon">
        <path d="M22 46q4 18-2 40" stroke="#f9a8d4" strokeWidth="1.3" fill="none" />
        <ellipse cx="22" cy="30" rx="11" ry="13.5" fill="#f472b6" />
        <path d="M19.5 43h5l-2.5 3.5z" fill="#f472b6" />
        <ellipse cx="18" cy="25" rx="3" ry="4.5" fill="#fff" opacity=".5" />
      </g>
      <g className="db-balloon b2">
        <path d="M128 40q-5 18 0 44" stroke="#fcd34d" strokeWidth="1.3" fill="none" />
        <ellipse cx="128" cy="25" rx="10" ry="12.5" fill="#fbbf24" />
        <path d="M125.5 37h5l-2.5 3.5z" fill="#fbbf24" />
        <ellipse cx="124.5" cy="20" rx="2.8" ry="4" fill="#fff" opacity=".55" />
      </g>
      <g className="db-balloon b3">
        <path d="M112 56q3 14-3 30" stroke="#c4b5fd" strokeWidth="1.2" fill="none" />
        <ellipse cx="112" cy="45" rx="7.5" ry="9.5" fill="#a78bfa" />
        <path d="M110 54h4l-2 3z" fill="#a78bfa" />
        <ellipse cx="109.5" cy="41.5" rx="2" ry="3" fill="#fff" opacity=".5" />
      </g>
      <g className="db-balloon b2">
        <path d="M38 62q-3 12 2 26" stroke="#93c5fd" strokeWidth="1.1" fill="none" />
        <ellipse cx="38" cy="53" rx="6.5" ry="8" fill="#60a5fa" />
        <path d="M36.3 60.5h3.4l-1.7 2.6z" fill="#60a5fa" />
      </g>
      <ellipse cx="75" cy="111" rx="42" ry="5" fill="#e2e8f0" />
      <rect x="45" y="82" width="60" height="28" rx="7" fill="#f9a8d4" />
      <path d="M45 89c0-4 3-7 7-7h46c4 0 7 3 7 7v2c-3 0-3 5-6 5s-3-4-6-4-3 6-6 6-3-6-6-6-3 4-6 4-3-5-6-5-3 6-6 6-3-5-6-5-3 3-6 3z" fill="#fff" />
      <rect x="54" y="100" width="4" height="1.8" rx=".9" fill="#60a5fa" transform="rotate(-25 56 101)" />
      <rect x="68" y="103" width="4" height="1.8" rx=".9" fill="#fbbf24" transform="rotate(20 70 104)" />
      <rect x="82" y="99" width="4" height="1.8" rx=".9" fill="#34d399" transform="rotate(-15 84 100)" />
      <rect x="94" y="104" width="4" height="1.8" rx=".9" fill="#a78bfa" transform="rotate(30 96 105)" />
      <rect x="55" y="62" width="40" height="20" rx="5" fill="#a78bfa" />
      <rect x="55" y="70" width="40" height="3.5" fill="#fde68a" />
      <circle cx="63" cy="66" r="1.3" fill="#fff" />
      <circle cx="75" cy="66.5" r="1.3" fill="#fff" />
      <circle cx="87" cy="66" r="1.3" fill="#fff" />
      <rect x="72.5" y="46" width="5" height="16" rx="1.5" fill="#60a5fa" />
      <path d="M72.5 50l5-2.5M72.5 55l5-2.5M72.5 60l5-2.5" stroke="#fff" strokeWidth="1.2" />
      <path d="M75 34c3.6 4.6 3.6 8.2 0 10.6-3.6-2.4-3.6-6 0-10.6z" fill="#f59e0b" />
      <path d="M75 38.5c1.5 2.2 1.5 3.8 0 5-1.5-1.2-1.5-2.8 0-5z" fill="#fde68a" />
    </svg>
  );
}
