import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { DAY_STATUS_LABEL, LEAVE_ATTACHMENT_ACCEPT, REGULARIZATION_TYPES, REGULARIZATION_TYPE_LABEL, type AttendanceDayRow, type AttendanceMonthSummary, type AttendanceTimeline, type TeamTodayRow, type TimelineSegment, regionText } from '@lexisora/shared';
import { FormModal, type FieldDef } from '@/components/form';
import { DataTable } from '@/components/table';
import { Avatar, ErrorBlock, Loading, Tag } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { StatTiles } from '@/components/premium';
import { post, put } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { addDaysKey, dayKeyLabel, dur, istToday, monthLabel, shiftMonth, timeOf, tk, useMonth, useMyIdCheck, useTeam, useTimeline } from '../api';
import { useIdlePending, type PendingIdle } from '../idle';
import { PunchCard, useLiveWorkedMinutes, usePunch } from '../punch';
import '../time.css';
import { BiometricPanel } from './BiometricPanel';
import { CorrectionsPanel, MyCorrections } from './CorrectionsPanel';
import { PeriodLocksPanel } from './PeriodLocksPanel';

type View = 'mine' | 'team' | 'corrections' | 'locks' | 'devices';

export default function AttendancePage() {
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [who, setWho] = useState<{ id: string; name: string; date: string } | null>(null);
  const options: { value: View; label: string; icon: IconName }[] = [
    { value: 'mine', label: 'My attendance', icon: 'user' },
    ...(can(['attendance.team', 'attendance.manage']) ? [{ value: 'team' as View, label: 'Team', icon: 'users' as IconName }] : []),
    ...(can(['attendance.regularize.approve', 'attendance.manage']) ? [{ value: 'corrections' as View, label: 'Corrections', icon: 'pen' as IconName }] : []),
    ...(can('attendance.lock') ? [{ value: 'locks' as View, label: 'Period locks', icon: 'lock' as IconName }] : []),
    ...(can('attendance.manage') ? [{ value: 'devices' as View, label: 'Biometric devices', icon: 'idCard' as IconName }] : []),
  ];
  const asked = params.get('view') as View | null;
  const view: View = asked && options.some((o) => o.value === asked) ? asked : 'mine';
  const setView = (v: View) => {
    setWho(null);
    setParams(v === 'mine' ? {} : { view: v }, { replace: true });
  };

  return (
    <div data-screen-label="Attendance" className="stack" style={{ gap: 20 }}>
      <section className="phero">
        <svg className="phero-art" viewBox="0 0 220 180" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="150" cy="70" r="38" />
            <circle cx="150" cy="70" r="66" />
            <circle cx="150" cy="70" r="94" strokeDasharray="3 6" />
          </g>
        </svg>
        <div className="phero-main">
          <span className="phero-ic" aria-hidden="true">
            <Icon name="calendarCheck" size={26} />
          </span>
          <div className="phero-text">
            <h2>{regionText('Attendance')}</h2>
            <p>{regionText('Punch rules follow HR policy and your shift: late after shift start + grace, half day when very late.')}</p>
          </div>
        </div>
      </section>
      {options.length > 1 && (
        <div className="ptabs" role="tablist" aria-label="Attendance views">
          {options.map((o) => (
            <button key={o.value} type="button" role="tab" aria-selected={view === o.value} className={`ptab${view === o.value ? ' on' : ''}`} onClick={() => setView(o.value)}>
              <Icon name={o.icon} size={15} />
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      )}
      {view === 'mine' && <MyAttendance />}
      {view === 'team' && !who && <TeamView onOpen={(r, date) => setWho({ id: r.employeeId, name: r.name, date })} />}
      {view === 'team' && who && <EmployeeAttendance id={who.id} name={who.name} date={who.date} onBack={() => setWho(null)} />}
      {view === 'corrections' && <CorrectionsPanel />}
      {view === 'locks' && <PeriodLocksPanel />}
      {view === 'devices' && <BiometricPanel focusDevice={params.get('device')} />}
    </div>
  );
}

function MyAttendance() {
  const p = usePunch();
  const t = p.today;
  const [month, setMonth] = useState(() => istToday().slice(0, 7));
  const [reg, setReg] = useState<AttendanceDayRow | null>(null);
  const [why, setWhy] = useState<AttendanceDayRow | null>(null);
  const idc = useMyIdCheck();

  return (
    <>
      {t && (
        <div className="att-mode">
          <span className="att-mode-label">Work mode</span>
          <span className="att-chip strong">
            <Icon name="mapPin" size={13} />
            {t.modeChip}
          </span>
          {t.modeNote
            .split(' · ')
            .filter(Boolean)
            .map((x) => (
              <span key={x} className="att-chip">
                <Icon name={/punch/i.test(x) ? 'globe' : 'mapPin'} size={13} />
                {x}
              </span>
            ))}
          <span className="att-chip">
            <Icon name="clock" size={13} />
            Shift {t.shift.name} {t.shift.start} – {t.shift.end}
          </span>
          {t.late.workingDay && (
            <span className="att-chip warn">
              <Icon name="alert" size={13} />
              grace {t.late.graceMinutes} min (late after {t.late.lateAfter})
            </span>
          )}
        </div>
      )}
      <div className="att-cards">
        {t || p.error ? <PunchCard compact /> : <section className="db-today compact"><Loading /></section>}
        <MonthCard employeeId={null} month={month} />
        <IdCheckCard q={idc} />
      </div>
      <TimelineBlock employeeId={null} date={istToday()} live={p.punchedIn} />
      <DaysTable employeeId={null} month={month} setMonth={setMonth} onRegularize={setReg} onLateReason={setWhy} />
      <MyCorrections />
      {reg && <RegularizeForm day={reg} onClose={() => setReg(null)} />}
      {why && <LateReasonForm day={why} onClose={() => setWhy(null)} />}
    </>
  );
}

/** ID card check: badge illustration, today's state, and this month's compliance as a bar. */
function IdCheckCard({ q }: { q: ReturnType<typeof useMyIdCheck> }) {
  const d = q.data;
  const pending = !!d && /not/i.test(d.title);
  // "Compliance this month: 3 / 20 days" → 3 of 20 for the bar (text is shown as-is either way).
  const m = d?.meta.match(/(\d+)\s*\/\s*(\d+)/);
  const done = m ? Number(m[1]) : 0;
  const of = m ? Number(m[2]) : 0;
  const pct = of ? Math.round((done / of) * 100) : 0;
  return (
    <section className="att-card c-teal">
      <header className="att-band">
        <span className="att-band-ic" aria-hidden="true"><Icon name="idCard" size={18} /></span>
        <h3>ID card check</h3>
      </header>
      <div className="att-body">
        {d ? (
          <>
            <div className="att-idc-hero">
              <IdBadgeArt pending={pending} />
              <div className="att-idc-text">
                <span className={`att-idc-state${pending ? ' pending' : ' done'}`}>
                  <Icon name={pending ? 'clock' : 'checkCircle'} size={16} />
                  {d.title}
                </span>
                <div className="att-idc-body">{d.body}</div>
              </div>
            </div>
            <div className="att-prog">
              <div className="att-prog-top">
                <span><Icon name="shield" size={13} />{d.meta}</span>
                {of > 0 && <b>{pct}%</b>}
              </div>
              <div className="att-prog-bar"><i style={{ width: `${pct}%` }} /></div>
            </div>
          </>
        ) : q.isError ? (
          <div className="db-muted">Not available</div>
        ) : (
          <Loading />
        )}
      </div>
    </section>
  );
}

/** A small ID badge on a lanyard, ticked when checked today. */
function IdBadgeArt({ pending }: { pending: boolean }) {
  return (
    <svg className="att-badge-art" viewBox="0 0 80 96" aria-hidden="true">
      <path d="M32 0h16v18H32z" fill="#94a3b8" />
      <rect x="30" y="14" width="20" height="8" rx="3" fill="#475569" />
      <rect x="10" y="20" width="60" height="72" rx="10" fill="#fff" stroke="#cbd5e1" strokeWidth="2" />
      <rect x="10" y="20" width="60" height="18" rx="10" fill="#0d9488" />
      <rect x="10" y="30" width="60" height="8" fill="#0d9488" />
      <circle cx="40" cy="52" r="10" fill="#ccfbf1" stroke="#14b8a6" strokeWidth="2" />
      <circle cx="40" cy="49" r="3.5" fill="#0f766e" />
      <path d="M33.5 58c1.5-3 4-4 6.5-4s5 1 6.5 4" fill="#0f766e" />
      <rect x="22" y="68" width="36" height="4" rx="2" fill="#cbd5e1" />
      <rect x="27" y="76" width="26" height="4" rx="2" fill="#e2e8f0" />
      <circle cx="64" cy="84" r="11" fill={pending ? '#f59e0b' : '#16a34a'} stroke="#fff" strokeWidth="3" />
      {pending ? <path d="M64 78v6l3.5 2" stroke="#fff" strokeWidth="2.2" fill="none" strokeLinecap="round" /> : <path d="m59 84 3.5 3.5L69.5 80" stroke="#fff" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}

/** The late rules behind the figures, in words (hover text on "Late marks"). */
function penaltyRule(s: AttendanceMonthSummary): string {
  const r = s.lateRules;
  const half = r.halfDayAsLeave ? 'booked as half-day leave' : 'a half day';
  const parts: string[] = [`Late after shift start + ${r.graceMinutes} min grace.`];
  if (r.allowedMarks > 0) {
    parts.push(`${r.allowedMarks} late ${r.allowedMarks === 1 ? 'arrival is' : 'arrivals are'} allowed a month (no leave cut). From late ${r.allowedMarks + 1}, the first half of that day is ${half}.`);
  } else if (r.source === 'NONE') parts.push('Late marks cost no leave.');
  else {
    const every = r.marksPerPenalty === 1 ? 'Every late mark costs' : `Every ${r.marksPerPenalty} late marks cost`;
    parts.push(`${every} ${r.penaltyDays} day ${r.source === 'LOP' ? 'as loss of pay' : 'from your leave (loss of pay when it runs out)'}, settled when payroll is finalized.`);
  }
  if (r.halfDayAfterMinutes) parts.push(`Late by ${dur(r.halfDayAfterMinutes)} or more: the first half is ${half}.`);
  return parts.join(' ');
}

function MonthCard({ employeeId, month }: { employeeId: string | null; month: string }) {
  const q = useMonth(employeeId, month);
  const today = istToday();
  const isCurrent = month === today.slice(0, 7);
  // My own month: today's worked time comes from the live clock (the header timer), not the saved row.
  const live = useLiveWorkedMinutes(today);
  const savedToday = q.data?.days.find((d) => d.date === today)?.workedMinutes ?? 0;
  const s = q.data?.summary && !employeeId && isCurrent && live != null ? { ...q.data.summary, activeMinutes: q.data.summary.activeMinutes - savedToday + live } : q.data?.summary;
  // The tiles add up every day of the month so far (not today, not this week): say so on the card.
  const monthShort = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
  const range = isCurrent ? `1–${Number(today.slice(8, 10))} ${monthShort}` : 'whole month';
  return (
    <section className="att-card c-blue att-month">
      <header className="att-band">
        <span className="att-band-ic" aria-hidden="true"><Icon name="calendar" size={18} /></span>
        <h3>{isCurrent ? 'This month' : monthLabel(month)}</h3>
        <span className="att-band-sub" title="These figures add up every day of the month, not just today">Totals · {range}</span>
      </header>
      <div className="att-body">
      {!s ? (
        q.isError ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <Loading />
      ) : (
        <>
          <div className="att-stats">
            <div className="att-stat s-present" title="Days present this month (a half day counts 0.5)">
              <span className="att-stat-ic" aria-hidden="true"><Icon name="checkCircle" size={16} /></span>
              <div className="n">{s.presentDays}</div>
              <div className="l">Present days</div>
            </div>
            <div className="att-stat s-late" title={penaltyRule(s)}>
              <span className="att-stat-ic" aria-hidden="true"><Icon name="alert" size={16} /></span>
              <div className="n">{s.lateMarks}</div>
              <div className="l">Late marks</div>
              {s.lateRules.allowedMarks > 0 && (
                <div>
                  <Tag tone={s.lateMarks > s.lateRules.allowedMarks ? 'danger' : 'outline'} title={penaltyRule(s)}>
                    {s.lateMarks > s.lateRules.allowedMarks
                      ? `${s.lateRules.allowedMarks} allowed · ${s.lateMarks - s.lateRules.allowedMarks} over`
                      : `${s.lateMarks} of ${s.lateRules.allowedMarks} allowed`}
                  </Tag>
                </div>
              )}
              {s.latePenaltyDays > 0 && (
                <div>
                  <Tag tone="danger" title={penaltyRule(s)}>
                    {s.latePenaltyDays} {s.latePenaltyDays > 1 ? 'days' : 'day'} penalty
                  </Tag>
                </div>
              )}
              {s.lateHalfDays > 0 && (
                <div>
                  <Tag tone="danger" title="Late days whose first half counted as a half day (very late, or more lates than allowed this month)">
                    {s.lateHalfDays} late half {s.lateHalfDays > 1 ? 'days' : 'day'}
                  </Tag>
                </div>
              )}
            </div>
            <div className="att-stat s-active" title="Worked time added up over every day this month (see the Worked column below)">
              <span className="att-stat-ic" aria-hidden="true"><Icon name="clock" size={16} /></span>
              <div className="n">{dur(s.activeMinutes)}</div>
              <div className="l">Active hours</div>
            </div>
            <div className="att-stat s-idle" title="Idle time added up over every day this month">
              <span className="att-stat-ic" aria-hidden="true"><Icon name="hourglass" size={16} /></span>
              <div className="n">{dur(s.idleMinutes)}</div>
              <div className="l">Idle (auto)</div>
            </div>
          </div>
        </>
      )}
      </div>
    </section>
  );
}

function TimelineBlock({ employeeId, date, live = false }: { employeeId: string | null; date: string; live?: boolean }) {
  const isToday = date === istToday();
  const q = useTimeline(employeeId, date, isToday && (live || !!employeeId));
  const pending = useIdlePending();
  const punch = usePunch();
  // My own day today: "Active today" is the punch clock's worked time, so both always show the same.
  const mine = !employeeId && isToday && punch.enabled && !!punch.today;
  return (
    <section className="pcard att-tl">
      <div className="pcard-h">
        <IconTile name="clock" size={32} />
        <h3>{isToday ? "Today's timeline" : `Timeline · ${dayKeyLabel(date)}`}</h3>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        q.data && <TimelineStrip tl={q.data} live={employeeId || !isToday ? null : pending} workedSec={mine ? punch.elapsedSec : undefined} />
      )}
    </section>
  );
}

type StripPart = { start: number; end: number; kind: TimelineSegment['kind'] | 'gap' | 'late'; label: string };
const KIND_RANK: Record<TimelineSegment['kind'], number> = { active: 1, break: 2, idle: 3, missing: 4 };
const hmOf = (ms: number) => timeOf(new Date(ms).toISOString());

/**
 * Lay segments on the axis; where they overlap the higher kind wins (missing > idle > break > active).
 * Gaps before the first punch-in on a working day are "not punched in" (late once past the grace).
 */
function paint(tl: AttendanceTimeline, segments: TimelineSegment[], now: number): StripPart[] {
  const a0 = Date.parse(tl.axisStart);
  const a1 = Date.parse(tl.axisEnd);
  const spans = segments.map((s) => ({ ...s, s: Math.max(a0, Date.parse(s.start)), e: Math.min(a1, Date.parse(s.end)) })).filter((s) => s.e > s.s);
  const points = [...new Set([a0, a1, ...spans.flatMap((s) => [s.s, s.e])])].sort((x, y) => x - y);
  const lastEnd = Math.max(a0, ...spans.map((s) => s.e));
  const out: (StripPart & { src: object | null })[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const x = points[i]!;
    const y = points[i + 1]!;
    let top: (typeof spans)[number] | null = null;
    for (const s of spans) if (s.s <= x && s.e >= y && (!top || KIND_RANK[s.kind] >= KIND_RANK[top.kind])) top = s;
    const prev = out.at(-1);
    if (prev && prev.src === top) prev.end = y;
    else out.push({ start: x, end: y, kind: top?.kind ?? 'gap', label: top?.label ?? '', src: top });
  }
  const firstIn = tl.firstIn ? Date.parse(tl.firstIn) : null;
  const lateAfter = Date.parse(tl.lateAfter);
  for (const p of out) {
    if (p.kind !== 'gap') continue;
    const beforeIn = tl.workingDay && (firstIn ? p.end <= firstIn : p.start < now);
    if (beforeIn) {
      p.label = firstIn
        ? `${hmOf(p.start)} – ${hmOf(p.end)} · not punched in yet${tl.lateByMinutes ? ` · late by ${dur(tl.lateByMinutes)}` : ''}`
        : `Not punched in · shift started ${hmOf(Date.parse(tl.expectedStart))}`;
      if ((firstIn ?? now) > lateAfter) p.kind = 'late';
    } else if (p.end <= lastEnd) p.label = `${hmOf(p.start)} – ${hmOf(p.end)} · no activity`;
  }
  return out;
}

/** `live`: your open idle span (not saved yet), drawn on top in the idle colour. Hover or tap a part for its label. */
export function TimelineStrip({ tl, live, workedSec }: { tl: AttendanceTimeline; live?: PendingIdle | null; workedSec?: number }) {
  const [hover, setHover] = useState<{ i: number; x: number; pct: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const parts = useMemo(() => {
    const segs = [...tl.segments];
    if (live) {
      const label = `Idle since ${hmOf(live.since)} · ${live.back === null ? 'no input' : 'waiting for your reason'}`;
      segs.push({ kind: 'idle', start: new Date(live.since).toISOString(), end: new Date(live.back ?? now).toISOString(), label });
    }
    return paint(tl, segs, now);
  }, [tl, live, now]);
  const pick = (i: number, el: HTMLElement) => {
    const x = el.offsetLeft + el.offsetWidth / 2;
    setHover({ i, x, pct: (x / Math.max(1, el.parentElement?.offsetWidth ?? 1)) * 100 });
  };
  const tip = hover ? parts[hover.i]?.label : null;
  const has = (k: StripPart['kind']) => parts.some((p) => p.kind === k);
  // Hover (or tap, on touch screens) "Active" in the legend: the day's active time, as drawn in blue.
  const [showActive, setShowActive] = useState(false);
  // Whole minutes, rounded down like the punch clock (05:38:56 is 5h 38m, never 5h 39m). `workedSec`: my
  // own day today — the punch clock's worked time itself, so the two can't disagree.
  const activeSec = workedSec ?? parts.filter((p) => p.kind === 'active').reduce((m, p) => m + (p.end - p.start), 0) / 1000;
  const activeMin = Math.floor(activeSec / 60);
  const activeText = `${tl.date === istToday() ? 'Active today' : 'Active'} · ${dur(activeMin)}`;
  return (
    <>
      <div className="time-strip" onMouseLeave={() => setHover(null)}>
        <div className="timeline" style={{ height: 28 }}>
          {parts.map((p, i) => (
            <div
              key={i}
              className={`${p.kind === 'gap' ? 'time-gap' : p.kind === 'late' ? 'time-gap late' : `seg-${p.kind}`}${hover?.i === i && p.label ? ' is-hover' : ''}`}
              style={{ flex: p.end - p.start }}
              aria-label={p.label || undefined}
              onMouseEnter={(e) => pick(i, e.currentTarget)}
              onClick={(e) => pick(i, e.currentTarget)}
            />
          ))}
        </div>
        {tip && hover && (
          <div className="time-tip" role="tooltip" style={{ left: hover.x, transform: `translateX(-${hover.pct}%)` }}>
            {tip}
          </div>
        )}
      </div>
      <div className="time-axis">
        {tl.ticks.map((t, i) => (
          <span key={`${t}-${i}`}>{t}</span>
        ))}
      </div>
      <div className="time-legend">
        {/* The chip always reads "Active"; the day's active time shows only in a pop-up while hovered / focused / tapped. */}
        <span
          className="time-legend-act"
          role="button"
          tabIndex={0}
          aria-label={activeText}
          aria-describedby={showActive ? 'time-legend-act-tip' : undefined}
          onMouseEnter={() => setShowActive(true)}
          onMouseLeave={() => setShowActive(false)}
          onFocus={() => setShowActive(true)}
          onBlur={() => setShowActive(false)}
          onClick={() => setShowActive(true)}
        >
          <i className="a" />
          Active
          {showActive && (
            <span id="time-legend-act-tip" className="time-legend-tip" role="tooltip">
              {activeText}
            </span>
          )}
        </span>
        <span><i className="b" />Break</span>
        <span><i className="i" />Idle (no input &gt; {tl.idleThresholdMinutes} min)</span>
        {has('late') && <span><i className="l" />{regionText('Not punched in (late)')}</span>}
        {has('missing') && <span><i className="m" />No punch-out</span>}
        {tl.source === 'none' ? (
          <span className="time-legend-note"><Icon name="clock" size={12} />No activity recorded yet</span>
        ) : (
          <span className="time-legend-note"><Icon name="sparkle" size={12} />Hover a bar to see details</span>
        )}
      </div>
    </>
  );
}

function statusText(r: AttendanceDayRow): string {
  if (r.status === 'PRESENT' && r.isLate) return 'Late';
  if (r.status === 'HOLIDAY' && r.holidayName) return r.holidayName;
  if (r.status === 'LEAVE' && r.leaveTypeCode) return `Leave · ${r.leaveTypeCode}`;
  return r.statusLabel || DAY_STATUS_LABEL[r.status];
}

function DaysTable({
  employeeId,
  month,
  setMonth,
  onRegularize,
  onLateReason,
}: {
  employeeId: string | null;
  month: string;
  setMonth: (m: string) => void;
  onRegularize?: (r: AttendanceDayRow) => void;
  onLateReason?: (r: AttendanceDayRow) => void;
}) {
  const q = useMonth(employeeId, month);
  const today = istToday();
  // My own today row: worked time from the live clock, as the header timer shows it (the saved row lags).
  const live = useLiveWorkedMinutes(today);
  const rows = (q.data?.days ?? [])
    .filter((d) => d.date <= today)
    .map((d) => (!employeeId && d.isToday && live != null ? { ...d, workedMinutes: live } : d))
    .sort((a, b) => b.date.localeCompare(a.date));
  const isCurrent = month >= today.slice(0, 7);
  const left = q.data?.summary.correctionsLeft;
  // A month locked only part of the way ("Locked up to 15 Nov"); `locked` alone is the whole month.
  const lockedUpTo = (q.data as { lockedUpTo?: string | null } | undefined)?.lockedUpTo ?? null;
  const lockLabel = q.data?.locked ? 'locked' : lockedUpTo ? `locked up to ${new Date(`${lockedUpTo}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : '';
  return (
    <section className="pcard att-days">
      <div className="pcard-h att-days-h">
        <IconTile name="calendarCheck" size={32} />
        <h3>{monthLabel(month)}</h3>
        {lockLabel && (
          <span className="att-chip">
            <Icon name="lock" size={12} />
            {lockLabel}
          </span>
        )}
        {onRegularize && left !== undefined && (
          <span className="att-chip accent">
            <Icon name="pen" size={12} />
            {left} {left === 1 ? 'correction' : 'corrections'} left
          </span>
        )}
        <div className="att-pager">
          <button className="att-pg" onClick={() => setMonth(shiftMonth(month, -1))}>
            <Icon name="arrowRight" size={13} className="flip" />
            Previous
          </button>
          <button className="att-pg" disabled={isCurrent} onClick={() => setMonth(shiftMonth(month, 1))}>
            Next
            <Icon name="arrowRight" size={13} />
          </button>
        </div>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        <div className="time-grid att">
          <div className="hd"><span>Date</span><span>In</span><span>Out</span><span>Worked</span><span>Source</span><span>Breaks</span><span>Idle</span><span>Status</span></div>
          {rows.length === 0 && (
            <div className="empty">
              <Icon name="calendar" size={22} />
              No attendance recorded for this month yet.
            </div>
          )}
          {rows.map((r) => {
            const label = statusText(r);
            const off = r.status === 'WEEKLY_OFF' || r.status === 'HOLIDAY';
            const [dow, ...rest] = r.dateLabel.split(' ');
            return (
              <div className={`rw ${statusClass(r)}`} key={r.date}>
                <span className={`att-date${off ? ' off' : ''}${r.isToday ? ' today' : ''}`}>
                  <b>{rest[0] ?? r.dateLabel}</b>
                  <span>{dow}{rest[1] ? ` · ${rest.slice(1).join(' ')}` : ''}</span>
                </span>
                <span className="att-time in" title={r.isLate ? (r.lateByMinutes > 0 ? `Late by ${dur(r.lateByMinutes)}` : 'Left early · counts as a late mark') : undefined}>
                  {r.in ? <><Icon name="login" size={13} />{r.in}</> : '—'}
                </span>
                <span className="att-time out" title={r.openSince ? `Punched in at ${r.openSince} and never punched out` : undefined}>
                  {r.status === 'MISSED_PUNCH' && r.openSince ? <span className="time-late-note">No punch-out</span> : r.out ? <><Icon name="logout" size={13} />{r.out}</> : '—'}
                </span>
                <span title="Worked = time punched in − breaks − idle">{r.workedMinutes ? dur(r.workedMinutes) : '—'}</span>
                <span>{r.source ? <span className="att-src">{r.source}</span> : '—'}</span>
                <span>{r.breakMinutes ? dur(r.breakMinutes) : '—'}</span>
                <span>{r.idleMinutes ? dur(r.idleMinutes) : '—'}</span>
                <span className="row" style={{ gap: 6 }}>
                  <span className={`att-st ${statusClass(r)}`}>
                    <i aria-hidden="true" />
                    {label}
                  </span>
                  {r.pendingRegularization && <Tag tone="outline" title="Correction request pending">Correction pending</Tag>}
                  {onLateReason && r.canAddLateReason && (
                    <button
                      className="att-act"
                      onClick={() => onLateReason(r)}
                      title={r.lateReason ? `Your reason: ${r.lateReason}` : 'Tell your manager why you were late'}
                    >
                      <Icon name="chat" size={12} />
                      {r.lateReason ? 'Edit reason' : 'Add reason'}
                    </button>
                  )}
                  {onRegularize && r.canRegularize && !r.pendingRegularization && (
                    <button className="att-act" onClick={() => onRegularize(r)} title="Request a correction for this day">
                      <Icon name="pen" size={12} />
                      Fix
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Colour family for a day's status: present, late, absent/missed, leave, off (weekly off / holiday), pending. */
function statusClass(r: AttendanceDayRow): string {
  if (r.status === 'PRESENT') return r.isLate ? 'st-late' : 'st-present';
  if (r.status === 'ABSENT' || r.status === 'MISSED_PUNCH') return 'st-absent';
  if (r.status === 'LEAVE') return 'st-leave';
  if (r.status === 'WEEKLY_OFF' || r.status === 'HOLIDAY') return 'st-off';
  if (/half/i.test(r.status)) return 'st-late';
  return 'st-pending';
}

function RegularizeForm({ day, onClose }: { day: AttendanceDayRow; onClose: () => void }) {
  const act = useAction((v: Record<string, unknown>) => post('/regularizations', v), {
    success: 'Correction request sent for approval',
    invalidate: [tk.all],
  });
  const missed = day.status === 'MISSED_PUNCH' || (!!day.in && !day.out && !day.isToday);
  // "Excuse late mark" whenever the day has a late mark not excused yet (row isLate = late and not
  // excused) — also an early leave counted as late (late by 0), same rule as the server (canExcuseLate).
  const types = REGULARIZATION_TYPES.filter((t) => t !== 'LATE_EXCUSE' || day.isLate);
  const fields: FieldDef[] = [
    { name: 'type', label: 'Type', type: 'select', span: 2, required: true, options: types.map((t) => ({ value: t, label: REGULARIZATION_TYPE_LABEL[t] })) },
    { name: 'correctedIn', label: 'Punch-in time', type: 'time', showIf: (v) => v.type !== 'LATE_EXCUSE' },
    { name: 'correctedOut', label: 'Punch-out time', type: 'time', showIf: (v) => v.type !== 'LATE_EXCUSE', hint: missed ? 'When you actually left' : undefined },
    { name: 'reason', label: 'Reason', type: 'area', span: 2, required: true, placeholder: 'What happened? (at least 10 characters)' },
    { name: 'attachmentFileId', label: 'Attachment (optional)', type: 'file', span: 2, category: 'regularization', accept: LEAVE_ATTACHMENT_ACCEPT, hint: 'PDF or image, up to 10 MB' },
  ];
  const defaultType = missed ? 'MISSED_PUNCH' : day.isLate && day.lateByMinutes > 0 ? 'LATE_EXCUSE' : day.in ? 'WRONG_TIME' : 'MISSED_PUNCH';
  return (
    <FormModal
      title={`Request correction · ${day.dateLabel}`}
      fields={fields}
      submitLabel="Send request"
      // Never pre-fill a missed day's out time: it is the wrong one.
      initial={{ type: defaultType, correctedIn: day.in ?? '', correctedOut: missed ? '' : (day.out ?? '') }}
      intro={
        <div className="note">
          Recorded: in {day.in ?? '—'} · out {missed ? 'missing' : (day.out ?? '—')} · {day.statusLabel}
          {day.isLate && day.lateByMinutes > 0 ? ` · late by ${dur(day.lateByMinutes)}` : day.isLate && day.isEarlyOut ? ' · left early (counts as a late mark)' : ''}
        </div>
      }
      onSubmit={(v) => {
        if (String(v.reason ?? '').trim().length < 10) throw new Error('Reason must be at least 10 characters');
        return act.mutateAsync({ ...v, date: day.date });
      }}
      onClose={onClose}
    />
  );
}

function LateReasonForm({ day, onClose }: { day: AttendanceDayRow; onClose: () => void }) {
  const act = useAction((reason: string) => put(`/attendance/me/days/${day.date}/late-reason`, { reason }), { success: 'Late reason saved', invalidate: [tk.all] });
  return (
    <FormModal
      title={`Why were you late · ${day.dateLabel}`}
      intro={<div className="note">In at {day.in ?? '—'} · late by {dur(day.lateByMinutes)}. Your manager sees this reason. To have the late mark removed, use Fix → “Excuse late mark”.</div>}
      fields={[{ name: 'reason', label: 'Reason', type: 'area', span: 2, required: true, placeholder: 'e.g. Train delayed by an hour' }]}
      initial={{ reason: day.lateReason ?? '' }}
      submitLabel="Save"
      onSubmit={(v) => {
        const r = String(v.reason ?? '').trim();
        if (r.length < 5) throw new Error('Write at least 5 characters');
        return act.mutateAsync(r);
      }}
      onClose={onClose}
    />
  );
}

function TeamView({ onOpen }: { onOpen: (r: TeamTodayRow, date: string) => void }) {
  const can = useCan();
  const [date, setDate] = useState(istToday());
  const q = useTeam(date, true);
  const c = q.data?.counts;
  const today = istToday();
  const isToday = date >= today;
  return (
    <div className="stack" style={{ gap: 18 }}>
      {c && (
        <StatTiles
          items={[
            { label: 'Present', value: c.present, sub: `of ${c.total} ${c.total === 1 ? 'person' : 'people'}`, icon: 'checkCircle', tone: 'green' },
            { label: 'Late', value: c.late, icon: 'clock', tone: 'amber' },
            { label: 'On leave', value: c.onLeave, icon: 'calendar', tone: 'violet' },
            { label: isToday ? 'Not yet in' : 'Not in', value: c.notYetIn, icon: 'hourglass', tone: 'slate' },
            { label: 'Absent', value: c.absent, icon: 'alert', tone: 'red' },
          ]}
        />
      )}
      <section className="pcard att-days att-team">
        <div className="pcard-h att-days-h">
          <IconTile name="users" size={32} />
          <h3>{isToday ? 'Today' : dayKeyLabel(date)}</h3>
          {q.data && <span className="att-chip"><Icon name="users" size={12} />{q.data.rows.length} {q.data.rows.length === 1 ? 'person' : 'people'}</span>}
          <div className="att-pager">
            <button className="att-pg" onClick={() => setDate(addDaysKey(date, -1))}>
              <Icon name="arrowRight" size={13} className="flip" />
              Previous day
            </button>
            <label className="att-date-pick">
              <Icon name="calendar" size={13} />
              <input type="date" aria-label="Date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </label>
            {!isToday && <button className="att-pg accent" onClick={() => setDate(today)}>Today</button>}
            <button className="att-pg" disabled={isToday} onClick={() => setDate(addDaysKey(date, 1))}>
              Next day
              <Icon name="arrowRight" size={13} />
            </button>
          </div>
        </div>
      {q.isError ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        <div className="ptable">
        <DataTable
          loading={q.isLoading}
          rows={q.data?.rows}
          rowKey={(r) => r.employeeId}
          onRowClick={(r) => onOpen(r, date)}
          empty={can('attendance.manage') ? 'No active employees.' : 'No one reports to you yet.'}
          columns={[
            {
              key: 'n',
              header: 'Employee',
              render: (r) => (
                <span className="att-person">
                  <Avatar name={r.name} employeeId={r.employeeId} size={32} />
                  <span>
                    <b>{r.name}</b>
                    <small>{r.empCode}{r.department ? ` · ${r.department}` : ''}</small>
                  </span>
                </span>
              ),
            },
            { key: 'm', header: 'Mode', render: (r) => <span className="att-src"><Icon name={MODE_ICON[r.workMode] ?? 'building'} size={12} />{r.workMode.charAt(0) + r.workMode.slice(1).toLowerCase()}</span> },
            { key: 'i', header: 'In', render: (r) => (r.in ? <span className="att-time in"><Icon name="login" size={13} />{r.in}</span> : '—') },
            { key: 'o', header: 'Out', render: (r) => (r.out ? <span className="att-time out"><Icon name="logout" size={13} />{r.out}</span> : '—') },
            { key: 's', header: 'Source', render: (r) => (r.source ? <span className="att-src">{r.source}</span> : '—') },
            {
              key: 'st',
              header: 'Status',
              render: (r) => (
                <span className="row" style={{ gap: 6 }}>
                  <Tag tone={/absent|missed/i.test(r.status) ? 'danger' : /leave|holiday|weekly/i.test(r.status) ? 'neutral' : 'accent'}>{r.status}</Tag>
                  {r.isLate && (
                    <Tag tone={r.lateHalfDay ? 'danger' : 'outline'} title={r.lateReason ? `Reason: ${r.lateReason}` : 'No reason given'}>
                      Late {dur(r.lateByMinutes)}
                    </Tag>
                  )}
                  {r.lateReason && <span className="time-row-note">“{r.lateReason}”</span>}
                </span>
              ),
            },
          ]}
        />
        </div>
      )}
      </section>
    </div>
  );
}

const MODE_ICON: Record<string, IconName> = { OFFICE: 'building', REMOTE: 'globe', HYBRID: 'laptop' };

function EmployeeAttendance({ id, name, date, onBack }: { id: string; name: string; date: string; onBack: () => void }) {
  const [month, setMonth] = useState(() => date.slice(0, 7));
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="att-who">
        <button className="att-pg" onClick={onBack}>
          <Icon name="arrowRight" size={13} className="flip" />
          Team
        </button>
        <span className="att-person">
          <Avatar name={name} employeeId={id} size={40} />
          <span>
            <b>{name}</b>
            <small>Attendance · {dayKeyLabel(date)}</small>
          </span>
        </span>
      </div>
      <div className="att-cards one">
        <MonthCard employeeId={id} month={month} />
      </div>
      <TimelineBlock employeeId={id} date={date} />
      <DaysTable employeeId={id} month={month} setMonth={setMonth} />
    </div>
  );
}
