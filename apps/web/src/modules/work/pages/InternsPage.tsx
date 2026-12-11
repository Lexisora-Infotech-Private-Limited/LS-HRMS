import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { INTERN_TASK_STATUSES, type InternSheetRow, type InternTaskRow, type InternWeek } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ErrorBlock, Loading, Tabs, Tag, humanize, type Tone } from '@/components/ui';
import { RcEmpty } from '@/modules/people/recruit-ui';
import { Icon } from '@/components/icons';
import { HealthPill, Person, StatTiles, WorkHero, type Health } from '@/components/premium';
import { workApi, workKeys } from '../api';
import { Drawer } from '../components';
import '../work.css';

const STATUS_TONE: Record<string, Tone> = { DONE: 'accent', IN_PROGRESS: 'outline', ASSIGNED: 'outline', NOT_DONE: 'danger', NOT_ASSIGNED: 'neutral' };
const TASK_LABEL: Record<string, string> = { ASSIGNED: 'Not started', IN_PROGRESS: 'In progress', DONE: 'Done', NOT_DONE: 'Not done' };
const inv = [workKeys.interns];

type Tab = 'sheets' | 'mine';

export default function InternsPage() {
  const ctx = useQuery({ queryKey: [...workKeys.interns, 'ctx'], queryFn: workApi.internContext });
  const [tab, setTab] = useState<Tab | null>(null);
  if (ctx.isLoading) return <Loading />;
  if (ctx.error || !ctx.data) return <ErrorBlock error={ctx.error} retry={() => void ctx.refetch()} />;
  const c = ctx.data;
  const mentorView = c.isMentor || c.canViewAll || c.canAssign;
  const current: Tab = tab ?? (mentorView ? 'sheets' : 'mine');
  return (
    <div data-screen-label="Intern task sheets" className="stack" style={{ gap: 18 }}>
      {mentorView && c.isIntern && (
        <Tabs<Tab> value={current} onChange={setTab} tabs={[{ value: 'sheets', label: 'Intern task sheets' }, { value: 'mine', label: 'My task sheet' }]} />
      )}
      {current === 'sheets' && mentorView ? (
        <MentorView today={c.today} lastSheetDate={c.lastSheetDate} canAssign={c.canAssign} mentees={c.mentees} canViewAll={c.canViewAll} />
      ) : c.isIntern ? (
        <MySheet today={c.today} lastSheetDate={c.lastSheetDate} />
      ) : (
        <NotIntern />
      )}
    </div>
  );
}

function NotIntern() {
  return (
    <>
      <WorkHero icon="graduation" title="Intern task sheets" sub="Interns have a separate dashboard with daily task sheets, tracked apart from full-time staff." />
      <RcEmpty icon="graduation" title="Nothing to show here yet.">You have no interns to mentor and no intern task sheet.</RcEmpty>
    </>
  );
}

function MentorView({ today, lastSheetDate, canAssign, mentees, canViewAll }: { today: string; lastSheetDate: string | null; canAssign: boolean; mentees: { value: string; label: string }[]; canViewAll: boolean }) {
  const [date, setDate] = useState(today);
  const [assigning, setAssigning] = useState(false);
  const [openIntern, setOpenIntern] = useState<string | null>(null);
  const sheet = useQuery({ queryKey: [...workKeys.interns, 'sheet', date], queryFn: () => workApi.internSheet({ date }) });
  const assign = useAction((b: unknown) => workApi.assignIntern(b), { success: 'Task assigned · intern notified', invalidate: inv });
  const columns: Column<InternSheetRow>[] = [
    { key: 'i', header: 'Intern', render: (r) => <Person name={r.internName} size={34} sub={`${r.empCode}${r.department ? ` · ${r.department}` : ''}`} /> },
    { key: 'm', header: 'Mentor', render: (r) => <Person name={r.mentorName} size={26} /> },
    {
      key: 't',
      header: "Today's task",
      render: (r) =>
        r.todayTask ? (
          <span className="in-task">
            <Icon name="listChecks" size={14} />
            <span>{r.todayTask}</span>
            {r.todayMore ? <span className="in-more">+{r.todayMore} more</span> : null}
          </span>
        ) : (
          <span className="in-none">Not assigned</span>
        ),
    },
    { key: 'h', header: 'Hours', num: true, render: (r) => <span className="in-hours tnum">{r.hours ? `${r.hours}h` : r.tasks.length ? '0h' : '—'}</span> },
    { key: 's', header: 'Status', render: (r) => <HealthPill kind={HEALTH[r.status] ?? 'idle'}>{r.statusLabel}</HealthPill> },
    {
      key: 'w',
      header: 'Week score',
      num: true,
      render: (r) => (r.weekScore != null ? <span className={`in-score s-${scoreBand(r.weekScore)} tnum`}>{r.weekScore.toFixed(1)}<small>/10</small></span> : <span className="faint">—</span>),
    },
  ];
  const rows = sheet.data ?? [];
  const assigned = rows.filter((r) => r.tasks.length > 0).length;
  const hours = rows.reduce((s, r) => s + (r.hours || 0), 0);
  const scored = rows.filter((r) => r.weekScore != null);
  const avg = scored.length ? scored.reduce((s, r) => s + (r.weekScore ?? 0), 0) / scored.length : null;
  const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return (
    <div className="stack wk-page" style={{ gap: 18 }}>
      <WorkHero
        icon="graduation"
        title="Intern task sheets"
        sub="Interns have a separate dashboard with daily task sheets, tracked apart from full-time staff."
        actions={
          canAssign ? (
            <button className="btn btn-primary" onClick={() => setAssigning(true)}>
              <Icon name="plus" size={16} />
              Assign task
            </button>
          ) : undefined
        }
      />
      <StatTiles
        items={[
          { label: canViewAll ? 'Interns' : 'Your mentees', value: rows.length, icon: 'users', tone: 'blue', sub: sheet.isLoading ? 'Loading…' : `${assigned} with tasks on this day` },
          { label: 'Tasks for the day', value: rows.reduce((s, r) => s + r.tasks.length, 0), icon: 'listChecks', tone: 'violet', sub: fmtDay(date) },
          { label: 'Hours logged', value: `${Math.round(hours * 10) / 10}h`, icon: 'clock', tone: 'green', sub: 'Reported by interns' },
          { label: 'Avg week score', value: avg != null ? avg.toFixed(1) : '—', icon: 'star', tone: 'amber', sub: scored.length ? `${scored.length} scored this week` : 'Not scored yet' },
        ]}
      />
      <div className="pcard wk-list-card">
        <div className="in-daybar">
          <div className="in-daypick">
            <button className="in-day-nav" aria-label="Previous day" onClick={() => setDate(shiftDay(date, -1))}><Icon name="arrowLeft" size={15} /></button>
            <label className="in-day">
              <Icon name="calendar" size={15} />
              <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Day" />
            </label>
            <button className="in-day-nav" aria-label="Next day" onClick={() => setDate(shiftDay(date, 1))}><Icon name="arrowRight" size={15} /></button>
          </div>
          {date !== today && (
            <button className="in-chip" onClick={() => setDate(today)}>
              <Icon name="sun" size={13} />
              Today
            </button>
          )}
          {date === today && lastSheetDate && (
            <button className="in-chip" onClick={() => setDate(lastSheetDate)} title="No tasks assigned for today yet">
              <Icon name="history" size={13} />
              Last sheet · {fmtDay(lastSheetDate)}
            </button>
          )}
          <span className="in-hint">
            <Icon name="eye" size={14} />
            {canViewAll ? 'All interns' : 'Your mentees'} · open a row for the week sheet and scoring
          </span>
        </div>
        {sheet.error ? (
          <ErrorBlock error={sheet.error} retry={() => void sheet.refetch()} />
        ) : (
          <div className="ptable wk-ptable">
            <DataTable columns={columns} rows={sheet.data} loading={sheet.isLoading} rowKey={(r) => r.internEmployeeId} onRowClick={(r) => setOpenIntern(r.internEmployeeId)} empty="No interns assigned to you." />
          </div>
        )}
      </div>
      {assigning && (
        <FormModal
          title="Assign intern task"
          submitLabel="Assign"
          fields={[
            { name: 'internEmployeeId', label: 'Intern', type: 'select', options: mentees, required: true },
            { name: 'date', label: 'Date', type: 'date', required: true },
            { name: 'title', label: 'Task', type: 'area', span: 2, required: true },
            { name: 'estimatedHours', label: 'Estimated hours', type: 'number' },
          ]}
          initial={{ date: date < today ? today : date }}
          onSubmit={(v) => assign.mutateAsync({ internEmployeeId: v.internEmployeeId, date: v.date, title: v.title, estimatedHours: v.estimatedHours ?? null })}
          onClose={() => setAssigning(false)}
        />
      )}
      {openIntern && <WeekDrawer internId={openIntern} startDate={date} onClose={() => setOpenIntern(null)} />}
    </div>
  );
}

const HEALTH: Record<string, Health> = { DONE: 'good', IN_PROGRESS: 'done', ASSIGNED: 'warn', NOT_DONE: 'bad', NOT_ASSIGNED: 'idle' };
const scoreBand = (s: number) => (s >= 8 ? 'hi' : s >= 5 ? 'mid' : 'lo');
const shiftDay = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

/** The intern's own dashboard section: today's tasks + this week. */
function MySheet({ today, lastSheetDate }: { today: string; lastSheetDate: string | null }) {
  const myId = useMe().employeeId;
  const sheet = useQuery({ queryKey: [...workKeys.interns, 'mine', today], queryFn: () => workApi.internSheet({ date: today }) });
  // The sheet lists every intern the viewer can see (an HR intern sees all, alphabetically): pick their own row.
  const me = myId ? sheet.data?.find((r) => r.internEmployeeId === myId) : undefined;
  return (
    <>
      <WorkHero
        icon="listChecks"
        title="My task sheet"
        sub="Your daily tasks from your mentor. Update status and hours as you go; your mentor scores the week."
        kicker={<><Icon name="graduation" size={13} />Internship</>}
      />
      {sheet.isLoading ? (
        <Loading />
      ) : sheet.error ? (
        <ErrorBlock error={sheet.error} />
      ) : !me ? (
        <RcEmpty icon="listChecks" title="No task sheet found.">Your mentor hasn't assigned tasks yet. They appear here as soon as they do.</RcEmpty>
      ) : (
        <WeekView internId={me.internEmployeeId} startDate={lastSheetDate ?? today} />
      )}
    </>
  );
}

function WeekDrawer({ internId, startDate, onClose }: { internId: string; startDate: string; onClose: () => void }) {
  return (
    <Drawer onClose={onClose} label="Intern week">
      <div className="wk-drawer-head">
        <span className="kicker">Week sheet</span>
        <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <WeekView internId={internId} startDate={startDate} />
    </Drawer>
  );
}

function mondayOf(dateKey: string) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
}
const shiftWeek = (wk: string, n: number) => new Date(new Date(`${wk}T00:00:00Z`).getTime() + n * 7 * 86400000).toISOString().slice(0, 10);

function WeekView({ internId, startDate }: { internId: string; startDate: string }) {
  const [week, setWeek] = useState(mondayOf(startDate));
  const q = useQuery({ queryKey: [...workKeys.interns, 'week', internId, week], queryFn: () => workApi.internWeek(internId, week) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const w = q.data;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="in-week-head">
        <Person name={w.intern.name} size={46} sub={`${w.intern.empCode}${w.intern.department ? ` · ${w.intern.department}` : ''} · Mentor ${w.intern.mentorName ?? '—'}`} />
        <div className="in-daypick">
          <button className="in-day-nav" aria-label="Previous week" onClick={() => setWeek(shiftWeek(week, -1))}><Icon name="arrowLeft" size={15} /></button>
          <span className="in-day in-week-label">
            <Icon name="calendar" size={15} />
            Week of {new Date(`${w.weekStart}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
          </span>
          <button className="in-day-nav" aria-label="Next week" onClick={() => setWeek(shiftWeek(week, 1))}><Icon name="arrowRight" size={15} /></button>
        </div>
      </div>
      <StatTiles
        items={[
          { label: 'Hours', value: `${w.totals.hours}h`, icon: 'clock', tone: 'blue' },
          { label: 'Tasks done', value: `${w.totals.done} / ${w.totals.total}`, icon: 'checkCircle', tone: 'green' },
          { label: 'Week score', value: w.effectiveScore != null ? w.effectiveScore.toFixed(1) : '—', icon: 'star', tone: 'amber', sub: w.weekScore ? `Scored by ${w.weekScore.scoredBy ?? 'mentor'}` : w.totals.avgTaskScore != null ? 'Average of task scores' : 'Not scored yet' },
        ]}
      />
      {w.days.map((d) => (
        <div key={d.date} className="in-dayblock">
          <div className="in-day-title">
            <Icon name="calendar" size={13} />
            {d.label}
            <span className="wk-count">{d.tasks.length}</span>
          </div>
          {d.tasks.length ? d.tasks.map((t) => <TaskRow key={t.id} t={t} w={w} />) : <div className="faint" style={{ fontSize: 13 }}>No tasks.</div>}
        </div>
      ))}
      {w.canScore && <WeekScoreForm key={w.weekStart} w={w} internId={internId} />}
      {w.weekScore?.feedback && !w.canScore && (
        <div className="in-feedback">
          <span className="in-feedback-ic" aria-hidden="true"><Icon name="star" size={15} /></span>
          <div>
            <div className="in-feedback-k">Mentor feedback{w.weekScore.scoredBy ? ` · ${w.weekScore.scoredBy}` : ''}</div>
            <p>“{w.weekScore.feedback}”</p>
          </div>
        </div>
      )}
      {w.trend.length > 1 && (
        <div className="in-trend">
          <div className="in-trend-k"><Icon name="trendingUp" size={13} />Score trend</div>
          <div className="in-trend-bars">
            {w.trend.map((x) => (
              <div key={x.weekStart} className={`in-trend-col${x.weekStart === w.weekStart ? ' on' : ''}`} title={x.score != null ? `${x.score.toFixed(1)} / 10` : 'Not scored'}>
                <span className="in-trend-v tnum">{x.score != null ? x.score.toFixed(1) : '—'}</span>
                <span className="in-trend-track"><i className={x.score != null ? `s-${scoreBand(x.score)}` : ''} style={{ height: `${x.score != null ? Math.max(6, x.score * 10) : 0}%` }} /></span>
                <span className="in-trend-d">{new Date(`${x.weekStart}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TaskRow({ t, w }: { t: InternTaskRow; w: InternWeek }) {
  const [hours, setHours] = useState(t.hours != null ? String(t.hours) : '');
  const [note, setNote] = useState(t.internNote ?? '');
  const [score, setScore] = useState(t.mentorScore != null ? String(t.mentorScore) : '');
  const [feedback, setFeedback] = useState(t.mentorFeedback ?? '');
  const upd = useAction((b: Record<string, unknown>) => workApi.updateInternTask(t.id, b), { success: 'Task sheet updated', invalidate: inv });
  const remove = useAction(() => workApi.removeInternTask(t.id), { success: 'Task removed', invalidate: inv });
  const carry = useAction(() => workApi.carryOver(t.id), { success: 'Carried over to the next working day', invalidate: inv });
  const scoreable = t.status === 'DONE' || t.status === 'NOT_DONE';
  return (
    <div className="list-row in-taskrow" style={{ flexDirection: 'column', gap: 6 }}>
      <div className="row-between" style={{ gap: 8 }}>
        <span>{t.title}{t.linkedTaskKey && <span className="faint"> · {t.linkedTaskKey}</span>}{t.carriedFromId && <span className="faint"> · carried over</span>}</span>
        <Tag tone={STATUS_TONE[t.status] ?? 'neutral'}>{TASK_LABEL[t.status] ?? humanize(t.status)}</Tag>
      </div>
      {w.canEditOwn && (
        <div className="wk-inline-form">
          <select className="input" style={{ width: 150, minWidth: 0 }} value={t.status} onChange={(e) => upd.mutate({ status: e.target.value })}>
            {INTERN_TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_LABEL[s]}</option>)}
          </select>
          <input className="input" style={{ width: 90, minWidth: 0 }} inputMode="decimal" placeholder="Hours" value={hours} onChange={(e) => setHours(e.target.value)} onBlur={() => hours !== (t.hours != null ? String(t.hours) : '') && upd.mutate({ hours: hours ? Number(hours) : null })} />
          <input className="input" style={{ flex: 1 }} placeholder="Note for your mentor" value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== (t.internNote ?? '') && upd.mutate({ internNote: note || null })} />
        </div>
      )}
      {!w.canEditOwn && (
        <div className="faint" style={{ fontSize: 12.5 }}>
          {t.hours != null ? `${t.hours}h` : 'No hours'}{t.estimatedHours != null ? ` of ${t.estimatedHours}h est.` : ''}{t.internNote ? ` · “${t.internNote}”` : ''}
        </div>
      )}
      {w.canScore ? (
        <div className="wk-inline-form">
          <input className="input" style={{ width: 90, minWidth: 0 }} inputMode="decimal" placeholder="Score /10" disabled={!scoreable} value={score} onChange={(e) => setScore(e.target.value)} />
          <input className="input" style={{ flex: 1 }} placeholder={scoreable ? 'Feedback' : 'Score once the task is done or not done'} disabled={!scoreable} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <button className="btn btn-secondary btn-sm" disabled={!scoreable || upd.isPending} onClick={() => upd.mutate({ mentorScore: score ? Number(score) : null, mentorFeedback: feedback || null })}>Save score</button>
          {t.status === 'NOT_DONE' && <button className="btn btn-ghost btn-sm" onClick={() => carry.mutate(undefined)}>Carry over</button>}
          {t.mentorScore == null && <button className="btn btn-ghost btn-sm" onClick={() => remove.mutate(undefined)}>Remove</button>}
        </div>
      ) : (
        t.mentorScore != null && <div style={{ fontSize: 12.5 }}>Score {t.mentorScore}/10{t.mentorFeedback ? ` · ${t.mentorFeedback}` : ''}</div>
      )}
    </div>
  );
}

function WeekScoreForm({ w, internId }: { w: InternWeek; internId: string }) {
  const [score, setScore] = useState(w.weekScore ? String(w.weekScore.score) : w.totals.avgTaskScore != null ? String(w.totals.avgTaskScore) : '');
  const [feedback, setFeedback] = useState(w.weekScore?.feedback ?? '');
  const save = useAction(() => workApi.scoreWeek(internId, { weekStart: w.weekStart, score: Number(score), feedback: feedback || null }), { success: 'Week score saved · intern notified', invalidate: inv });
  const valid = score !== '' && !Number.isNaN(Number(score)) && Number(score) >= 0 && Number(score) <= 10;
  const n = Number(score);
  return (
    <section className="in-wscore">
      <header className="in-wscore-head">
        <span className="in-wscore-ic" aria-hidden="true"><Icon name="star" size={17} /></span>
        <div className="in-wscore-title">
          <h4>Weekly score</h4>
          <span>Half-point steps. Overrides the average of task scores{w.totals.avgTaskScore != null ? ` (${w.totals.avgTaskScore.toFixed(1)})` : ''}.</span>
        </div>
        {valid && <span className={`in-score s-${scoreBand(n)} tnum`}>{n.toFixed(1)}<small>/10</small></span>}
      </header>
      <div className="in-wscore-body">
        <label className={`in-wscore-num${score !== '' && !valid ? ' bad' : ''}`}>
          <input inputMode="decimal" placeholder="0–10" aria-label="Week score out of 10" value={score} onChange={(e) => setScore(e.target.value)} />
          <small>/10</small>
        </label>
        <input className="input in-wscore-fb" placeholder="Feedback for the week (the intern sees this)" aria-label="Feedback for the week" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
        <button className="btn btn-primary" disabled={!valid || save.isPending} onClick={() => save.mutate(undefined)}>
          <Icon name="check" size={15} />
          Save week score
        </button>
      </div>
      {score !== '' && !valid && <div className="in-wscore-err">Enter a score between 0 and 10.</div>}
    </section>
  );
}
