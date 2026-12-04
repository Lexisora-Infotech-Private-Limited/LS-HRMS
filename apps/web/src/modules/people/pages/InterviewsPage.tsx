import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { INTERVIEW_RECOMMENDATION_LABELS, RECOMMENDATIONS, type InterviewDetail, type InterviewRow, type ScorecardInput, activeTimezone } from '@lexisora/shared';
import { fileUrl } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { ErrorBlock, Loading, Modal, StatusTag, Tag } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { peopleApi, peopleKeys, type InterviewTab } from '../api';
import { todayKey } from '../components';
import { PromptModal, ScheduleInterviewModal } from '../recruitment';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg, type RcTone } from '../recruit-ui';
import '../people.css';

const TAB_LABELS: Record<InterviewTab, string> = { upcoming: 'Upcoming', past: 'Past', all: 'All' };
const istDate = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: activeTimezone() }).format(new Date(iso));
const istTime = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: activeTimezone(), hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

/**
 * Interviews. Recruiters see everything in scope; leads, managers and any employee sitting on a
 * panel see their own interviews here even without the nav item (audit G2).
 */
export default function InterviewsPage() {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<InterviewTab>('all');
  const [mine, setMine] = useState<'all' | 'mine'>('all');
  const [scheduling, setScheduling] = useState(false);
  const openId = params.get('interview');
  const list = useQuery({ queryKey: [...peopleKeys.interviews, tab, mine], queryFn: () => peopleApi.interviews(tab, mine === 'mine'), placeholderData: (p) => p });
  const canManage = list.data?.canManage ?? false;
  const c = list.data?.counts;
  const setOpen = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('interview', id);
    else p.delete('interview');
    setParams(p, { replace: true });
  };
  // "All": upcoming first (soonest first), then past (latest first) — as the wireframe lists them.
  const rows = useMemo(() => {
    const items = list.data?.items ?? [];
    if (tab !== 'all') return items;
    const now = Date.now();
    const up = items.filter((i) => i.status === 'SCHEDULED' && new Date(i.startsAt).getTime() >= now - 2 * 3600_000).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    const past = items.filter((i) => !up.includes(i)).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
    return [...up, ...past];
  }, [list.data, tab]);

  const now = Date.now();
  const today = istDate(new Date(now).toISOString());
  const due =rows.filter((r) => scorecardDue(r, now)).length;
  const selected = rows.filter((r) => r.result === 'SELECTED').length;
  // Agenda: one block per calendar day (in the tenant's time zone), in the order the rows already have.
  const days = useMemo(() => {
    const out: { key: string; items: InterviewRow[] }[] = [];
    for (const r of rows) {
      const k = istDate(r.startsAt);
      const last = out[out.length - 1];
      if (last && last.key === k) last.items.push(r);
      else out.push({ key: k, items: [r] });
    }
    return out;
  }, [rows]);

  return (
    <div data-screen-label="Interviews" className="stack rc-page" style={{ gap: 18 }}>
      <RcHero
        icon="calendar"
        title="Interviews"
        sub="Scheduled interview appointments and scorecards."
        actions={
          canManage && (
            <button className="btn rc-btn-glow" onClick={() => setScheduling(true)}>
              <Icon name="calendarPlus" size={16} />
              Schedule interview
            </button>
          )
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={c ? c.upcoming : '—'} label="Upcoming" icon="clock" tone="blue" />
            <RcFigure value={list.data ? rows.filter((r) => istDate(r.startsAt) === today).length : '—'} label="Today" icon="sun" tone="teal" />
            <RcFigure value={list.data ? due : '—'} label="Scorecards due" icon="pen" tone="amber" />
            <RcFigure value={list.data ? selected : '—'} label="Selected" icon="checkCircle" tone="green" />
          </div>
        }
      />
      <div className="rc-toolbar">
        <RcSeg<InterviewTab>
          label="Interviews"
          value={tab}
          onChange={setTab}
          options={(['all', 'upcoming', 'past'] as InterviewTab[]).map((t) => ({ value: t, label: TAB_LABELS[t], count: c?.[t], icon: t === 'upcoming' ? 'clock' : t === 'past' ? 'history' : 'layers' }))}
        />
        {canManage && (
          <RcSeg<'all' | 'mine'>
            label="Whose interviews"
            value={mine}
            onChange={setMine}
            options={[{ value: 'all', label: 'All interviews', icon: 'users' }, { value: 'mine', label: 'Where I am a panelist', icon: 'user' }]}
          />
        )}
      </div>
      {!canManage && list.data && (
        <div className="rc-note">
          <Icon name="eye" size={15} />
          You see the interviews where you are on the panel. Open one to read the resume and submit your scorecard.
        </div>
      )}
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : list.isLoading && !list.data ? (
        <Loading />
      ) : !rows.length ? (
        <RcEmpty icon="calendar" title={canManage ? 'No interviews here' : 'You have no interviews to take'}>
          {canManage ? 'Schedule one from a candidate or with the button above.' : 'When you are added to a panel it shows up here.'}
        </RcEmpty>
      ) : (
        <div className={`rc-agenda${list.isFetching ? ' busy' : ''}`}>
          {days.map((d) => {
            const dt = new Date(`${d.key}T00:00:00Z`);
            const isToday = d.key === today;
            const isPast = d.key < today;
            return (
              <section key={d.key} className={`rc-day${isToday ? ' today' : isPast ? ' past' : ' next'}`}>
                <div className="rc-day-badge">
                  <span className="rc-day-dow">{isToday ? 'Today' : dt.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })}</span>
                  <span className="rc-day-n tnum">{dt.getUTCDate()}</span>
                  <span className="rc-day-mon">{dt.toLocaleDateString('en-GB', { month: 'short', year: dt.getUTCFullYear() === new Date().getFullYear() ? undefined : 'numeric', timeZone: 'UTC' })}</span>
                </div>
                <div className="rc-day-items">
                  {d.items.map((r) => (
                    <InterviewSlot key={r.id} r={r} due={scorecardDue(r, now)} onOpen={() => setOpen(r.id)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {scheduling && <ScheduleInterviewModal onClose={() => setScheduling(false)} />}
      {openId && <InterviewModal id={openId} onClose={() => setOpen(null)} />}
    </div>
  );
}

const scorecardDue = (r: InterviewRow, now: number) => r.isPanelist && r.scorecardStatus !== 'SUBMITTED' && r.status !== 'CANCELLED' && new Date(r.startsAt).getTime() < now;
const MODE_ICONS: Record<string, IconName> = { VIDEO: 'video', PHONE: 'phone', IN_OFFICE: 'building' };
const RESULT_TONE: Record<string, RcTone> = { PENDING: 'amber', SELECTED: 'green', REJECTED: 'red', ON_HOLD: 'violet', CANCELLED: 'slate', NO_SHOW: 'slate' };

/** One interview on the agenda: time, candidate, round, panel, mode and result. */
function InterviewSlot({ r, due, onOpen }: { r: InterviewRow; due: boolean; onOpen: () => void }) {
  const tone = r.status === 'CANCELLED' ? 'slate' : RESULT_TONE[r.result] ?? 'slate';
  return (
    <div
      className={`rc-slot t-${tone}${r.status === 'CANCELLED' ? ' cancelled' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
      aria-label={`${r.candidate}, ${r.round}, ${r.when}`}
    >
      <span className="rc-slot-time tnum">
        <Icon name="clock" size={13} />
        {istTime(r.startsAt)}
      </span>
      <span className="rc-cand-who">
        <RcAvatar name={r.candidate} size={40} />
        <span className="rc-cand-text">
          <span className="rc-cand-name">{r.candidate}</span>
          <span className="rc-cand-mail">{r.jobTitle}</span>
        </span>
      </span>
      <span className="rc-round">{r.round}</span>
      <span className="rc-slot-meta">
        <span className="rc-src"><span className="rc-src-ic" aria-hidden="true"><Icon name="user" size={13} /></span>{r.interviewer}</span>
        <span className="rc-src"><span className="rc-src-ic" aria-hidden="true"><Icon name={MODE_ICONS[r.mode] ?? 'calendar'} size={13} /></span>{r.modeLabel}</span>
      </span>
      <span className="rc-slot-end">
        <span className={`rc-result t-${tone}`}><span className="rc-result-dot" />{r.resultLabel}</span>
        {due && (
          <span className="rc-due">
            <Icon name="pen" size={12} />
            Scorecard due
          </span>
        )}
        <span className="rc-cand-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
      </span>
    </div>
  );
}

function InterviewModal({ id, onClose }: { id: string; onClose: () => void }) {
  const nav = useNavigate();
  const me = useMe();
  const q = useQuery({ queryKey: peopleKeys.interview(id), queryFn: () => peopleApi.interview(id) });
  const [dialog, setDialog] = useState<null | 'reschedule' | 'cancel'>(null);
  const [overrideFor, setOverrideFor] = useState<null | 'SELECTED' | 'REJECTED'>(null);
  const inv = [peopleKeys.interviews, peopleKeys.candidates];
  const result = useAction((a: { r: 'PENDING' | 'SELECTED' | 'REJECTED' | 'ON_HOLD'; reason?: string }) => peopleApi.interviewResult(id, a.r, a.reason), { success: (_x, a) => `Result: ${a.r === 'ON_HOLD' ? 'on hold' : a.r.toLowerCase()}`, invalidate: inv });
  const noShow = useAction(() => peopleApi.noShow(id), { success: 'Marked as no-show', invalidate: inv });
  const reschedule = useAction((b: { date: string; time: string; durationMin?: number }) => peopleApi.reschedule(id, b), { success: (r) => (r.emailed ? 'Updated invite emailed' : 'Interview moved'), invalidate: inv });
  const cancel = useAction((reason: string) => peopleApi.cancelInterview(id, reason), { success: 'Interview cancelled · candidate and panel informed', invalidate: inv });
  const i = q.data;
  useEffect(() => {
    if (q.error) onClose();
  }, [q.error, onClose]);
  const started = i ? new Date(i.startsAt).getTime() <= Date.now() : false;
  // Results open with the scorecards: 15 minutes before the start.
  const resultOpen = i ? new Date(i.startsAt).getTime() <= Date.now() + 15 * 60_000 : false;
  const isLead = !!i && i.panelists.some((p) => p.role === 'LEAD' && p.employeeId === me.employeeId);
  const canDecide = !!i && (i.canManage || isLead) && i.status !== 'CANCELLED' && i.status !== 'NO_SHOW';
  // A decision needs every panelist's submitted scorecard; HR can still record it with a reason.
  const waiting = i ? i.panelists.filter((p) => p.scorecard?.status !== 'SUBMITTED') : [];

  return (
    <Modal
      className={RC_DLG}
      title={<RcDlgTitle icon="calendar" sub={i ? `${i.round} · ${i.jobTitle}` : undefined}>{i ? i.candidate : 'Interview'}</RcDlgTitle>}
      wide
      onClose={onClose}
      actions={
        <>
          {i?.canManage && i.status === 'SCHEDULED' && (
            <>
              <button className="btn btn-ghost" onClick={() => setDialog('cancel')}>Cancel interview</button>
              {started && <button className="btn btn-ghost" disabled={noShow.isPending} onClick={() => noShow.mutate(undefined)}>Mark no-show</button>}
              <button className="btn btn-secondary" onClick={() => setDialog('reschedule')}>Reschedule</button>
            </>
          )}
          {i?.canManage && <button className="btn btn-ghost" onClick={() => nav(`/candidates?candidate=${i.candidateId}`)}>Candidate</button>}
          <button className="btn btn-primary" onClick={onClose}>Done</button>
        </>
      }
    >
      {!i ? (
        <Loading />
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          <div className="row-between" style={{ alignItems: 'flex-start' }}>
            <div className="stack" style={{ gap: 4 }}>
              <div style={{ fontSize: 13.5 }}>{i.jobTitle} · {i.when} IST · {i.durationMin} min · {i.modeLabel}</div>
              <div className="pp-sub">{i.candidateEmail}{i.icsSequence > 0 ? ` · invite updated ${i.icsSequence}×` : ''}</div>
              {i.notesToCandidate && <div className="pp-sub">Note to candidate: {i.notesToCandidate}</div>}
            </div>
            <div className="row" style={{ gap: 6 }}>
              <StatusTag status={i.result} label={i.resultLabel} />
              {i.resumeFileId && <a className="btn btn-secondary btn-sm" href={fileUrl(i.resumeFileId)} target="_blank" rel="noopener noreferrer">Resume</a>}
              {i.mode === 'VIDEO' && (
                <button className="btn btn-secondary btn-sm" disabled title="Video rooms open from the Comms hub (coming with Calls); the link is in the calendar invite">Join video</button>
              )}
            </div>
          </div>
          <div>
            <div className="kicker" style={{ marginBottom: 4 }}>Panel</div>
            {i.panelists.map((p) => (
              <div key={p.employeeId} className="list-row">
                <span>{p.name} <span className="faint">· {p.role === 'LEAD' ? 'Lead interviewer' : 'Panelist'}</span></span>
                <span className="row" style={{ gap: 6 }}>
                  {p.scorecard?.status === 'SUBMITTED' ? (
                    <>
                      <span className="tnum">{p.scorecard.overall != null ? `${p.scorecard.overall} / 10` : 'Scored'}</span>
                      {p.scorecard.recommendation && <Tag tone="neutral">{INTERVIEW_RECOMMENDATION_LABELS[p.scorecard.recommendation as keyof typeof INTERVIEW_RECOMMENDATION_LABELS] ?? p.scorecard.recommendation}</Tag>}
                    </>
                  ) : (
                    <Tag tone="outline">{p.scorecard?.status === 'DRAFT' ? 'Draft' : 'Scorecard pending'}</Tag>
                  )}
                </span>
              </div>
            ))}
          </div>
          {canDecide && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="row-between" style={{ gap: 8 }}>
                <span className="faint" style={{ fontSize: 13 }}>
                  Result{i.suggestedResult ? ` · panel suggests ${i.suggestedResult === 'ON_HOLD' ? 'on hold' : i.suggestedResult.toLowerCase()}` : ''}
                </span>
                <div className="row" style={{ gap: 6 }}>
                  {(['SELECTED', 'ON_HOLD', 'REJECTED'] as const).map((r) => {
                    const decision = r !== 'ON_HOLD';
                    const blockedByCards = decision && waiting.length > 0 && !i.canManage;
                    const title = !resultOpen ? 'Available from 15 minutes before the interview starts' : blockedByCards ? 'Waiting for the panel scorecards' : undefined;
                    return (
                      <button
                        key={r}
                        className={`btn btn-sm ${i.result === r ? 'btn-primary' : 'btn-secondary'}`}
                        disabled={result.isPending || !resultOpen || blockedByCards}
                        title={title}
                        onClick={() => (decision && waiting.length > 0 ? setOverrideFor(r as 'SELECTED' | 'REJECTED') : result.mutate({ r }))}
                      >
                        {r === 'SELECTED' ? 'Selected' : r === 'ON_HOLD' ? 'On hold' : 'Rejected'}
                      </button>
                    );
                  })}
                  {i.result !== 'PENDING' && <button className="btn btn-ghost btn-sm" onClick={() => result.mutate({ r: 'PENDING' })}>Reset</button>}
                </div>
              </div>
              {resultOpen && waiting.length > 0 && i.result === 'PENDING' && (
                <div className="pp-sub" style={{ fontSize: 12.5 }}>
                  Scorecard pending — {waiting.map((p) => p.name).join(', ')}.{' '}
                  {i.canManage ? 'You can still record a result, but you will be asked for a reason.' : 'You can decide once they have submitted.'}
                </div>
              )}
            </div>
          )}
          {i.isPanelist && i.status !== 'CANCELLED' && <Scorecard i={i} />}
        </div>
      )}
      {i && dialog === 'reschedule' && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="calendarPlus" sub="The candidate and the panel get the updated invite">Reschedule interview</RcDlgTitle>}
          fields={[
            { name: 'date', label: 'Date', type: 'date', required: true },
            { name: 'time', label: 'Time', type: 'time', required: true },
            { name: 'durationMin', label: 'Duration (minutes)', type: 'number', span: 2 },
          ]}
          initial={{ date: istDate(i.startsAt) < todayKey() ? todayKey() : istDate(i.startsAt), time: istTime(i.startsAt), durationMin: i.durationMin }}
          submitLabel="Move & email"
          onClose={() => setDialog(null)}
          onSubmit={(v) => reschedule.mutateAsync({ date: String(v.date), time: String(v.time), durationMin: v.durationMin ? Number(v.durationMin) : undefined })}
        />
      )}
      {i && overrideFor && (
        <PromptModal
          title={`Record “${overrideFor === 'SELECTED' ? 'Selected' : 'Rejected'}” without all scorecards`}
          label={`Reason (kept in the audit trail) — scorecard pending: ${waiting.map((p) => p.name).join(', ')}`}
          submitLabel="Record result"
          area
          onClose={() => setOverrideFor(null)}
          onSubmit={(reason) => result.mutateAsync({ r: overrideFor, reason })}
        />
      )}
      {i && dialog === 'cancel' && <PromptModal title="Cancel interview" label="Reason (internal)" submitLabel="Cancel & inform" initial="Rescheduling" onClose={() => setDialog(null)} onSubmit={(r) => cancel.mutateAsync(r)} />}
    </Modal>
  );
}

const RATING_HINT = ['', 'Poor', 'Below bar', 'At bar', 'Strong', 'Exceptional'];

/** The panelist's own scorecard: criteria 1–5 with comments, overall /10, recommendation. */
function Scorecard({ i }: { i: InterviewDetail }) {
  const mineDone = i.myScorecard?.status === 'SUBMITTED';
  const init = () =>
    i.criteria.map((c) => {
      const r = i.myScorecard?.ratings.find((x) => x.key === c.key);
      return { key: c.key, label: c.label, rating: r?.rating ?? null, comment: r?.comment ?? '' };
    });
  const [ratings, setRatings] = useState(init);
  const [overall, setOverall] = useState<string>(i.myScorecard?.overall != null ? String(i.myScorecard.overall) : '');
  const [rec, setRec] = useState<string>(i.myScorecard?.recommendation ?? '');
  const [notes, setNotes] = useState(i.myScorecard?.notes ?? '');
  const save = useAction((submit: boolean) => peopleApi.scorecard(i.id, {
    ratings: ratings.map((r) => ({ key: r.key, label: r.label, rating: r.rating, comment: r.comment || null })),
    overall: overall === '' ? null : Number(overall),
    recommendation: (rec || null) as ScorecardInput['recommendation'],
    notes: notes || null,
    submit,
  }), { success: (_r, submit) => (submit ? 'Scorecard submitted' : 'Draft saved'), invalidate: [peopleKeys.interviews, peopleKeys.candidates] });
  const rated = ratings.filter((r) => r.rating != null).map((r) => r.rating as number);
  const auto = rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 20) / 10 : null;

  if (mineDone) {
    return (
      <div className="pp-app">
        <div className="row-between">
          <div className="kicker">Your scorecard · submitted</div>
          <span className="tnum">{i.myScorecard?.overall ?? '—'} / 10 · {INTERVIEW_RECOMMENDATION_LABELS[i.myScorecard?.recommendation as keyof typeof INTERVIEW_RECOMMENDATION_LABELS] ?? '—'}</span>
        </div>
        {i.myScorecard?.ratings.map((r) => (
          <div key={r.key} className="list-row">
            <span>{r.label}{r.comment ? <span className="faint"> · {r.comment}</span> : null}</span>
            <span className="tnum">{r.rating ?? '—'} / 5</span>
          </div>
        ))}
        {i.myScorecard?.notes && <div className="pp-sub" style={{ marginTop: 6 }}>{i.myScorecard.notes}</div>}
        <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>Submitted scorecards are locked. Ask HR if something needs correcting.</div>
      </div>
    );
  }
  return (
    <div className="pp-app">
      <div className="kicker" style={{ marginBottom: 6 }}>Your scorecard{i.myScorecard?.status === 'DRAFT' ? ' · draft' : ''}</div>
      {ratings.map((r, n) => (
        <div key={r.key} className="pp-score-row">
          <span>{r.label}</span>
          <div className="row" style={{ gap: 4 }}>
            {[1, 2, 3, 4, 5].map((v) => (
              <button key={v} type="button" title={RATING_HINT[v]} className={`pp-rate${r.rating === v ? ' on' : ''}`} onClick={() => setRatings((s) => s.map((x, k) => (k === n ? { ...x, rating: v } : x)))}>
                {v}
              </button>
            ))}
          </div>
          <input className="input" placeholder="Comment" value={r.comment} onChange={(e) => setRatings((s) => s.map((x, k) => (k === n ? { ...x, comment: e.target.value } : x)))} />
        </div>
      ))}
      <div className="form-grid" style={{ marginTop: 10 }}>
        <div className="field">
          <label htmlFor="sc-overall">Overall (0–10)</label>
          <input id="sc-overall" className="input" inputMode="decimal" placeholder={auto != null ? `${auto} from ratings` : '—'} value={overall} onChange={(e) => setOverall(e.target.value.replace(/[^0-9.]/g, ''))} />
        </div>
        <div className="field">
          <label htmlFor="sc-rec">Recommendation</label>
          <select id="sc-rec" className="input" value={rec} onChange={(e) => setRec(e.target.value)}>
            <option value="">Select…</option>
            {RECOMMENDATIONS.map((x) => (
              <option key={x} value={x}>{INTERVIEW_RECOMMENDATION_LABELS[x]}</option>
            ))}
          </select>
        </div>
        <div className="field span-2">
          <label htmlFor="sc-notes">Notes</label>
          <textarea id="sc-notes" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Strengths, concerns, follow-ups for the next round" />
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
        <button className="btn btn-secondary" disabled={save.isPending} onClick={() => save.mutate(false)}>Save draft</button>
        <button className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate(true)}>Submit scorecard</button>
      </div>
    </div>
  );
}
