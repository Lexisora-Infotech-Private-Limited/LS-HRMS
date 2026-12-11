import { activeTimezone } from '@lexisora/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReviewItem } from '@lexisora/shared';
import { ErrorBlock, Loading, Tag, toneFor } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { HealthPill, Person, SectionHead, type Health } from '@/components/premium';
import { RcFigure, RcHero, RcSeg, type RcTone } from '@/modules/people/recruit-ui';
import { Pager } from '@/components/table';
import { fileUrl, post } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { IdleClaimsInbox, ScreenshotIntervalEditor } from '@/modules/tracker/widgets';
import { trackerApi, trackerKeys } from '@/modules/tracker/api';
import { hmm, tk, useApproval, useApprovals, useRegs } from '../api';
import '../time.css';
import { CorrectionsPanel } from './CorrectionsPanel';

type Level = '1' | '2' | 'c' | 'i';
type Status = 'PENDING' | 'APPROVED' | 'RETURNED' | 'ALL';

export default function ApprovalsPage() {
  const can = useCan();
  const canTs = can(['timesheet.approve.l1', 'timesheet.approve.l2']);
  const canCorr = can(['attendance.regularize.approve', 'attendance.manage']);
  const [params, setParams] = useSearchParams();
  const [level, setLevelState] = useState<Level>(() =>
    params.get('tab') === 'idle' ? 'i' : params.get('tab') === 'corrections' && canCorr ? 'c' : canTs ? '1' : canCorr ? 'c' : 'i',
  );
  const [status, setStatus] = useState<Status>('PENDING');
  const [sel, setSel] = useState<string | null>(null);
  const q = useApprovals(level === 'c' || level === 'i' ? 1 : Number(level), status, canTs);
  const regs = useRegs('PENDING', canCorr && !canTs);
  // Idle claims waiting for me (same query as the tab's list, so the count and the list agree).
  const claims = useQuery({
    queryKey: [...trackerKeys.claims, 'inbox', 'PENDING'],
    queryFn: () => trackerApi.idleClaims({ toReview: true, status: 'PENDING' }),
  });
  const qc = useQueryClient();
  const data = q.data;
  const setLevel = (v: Level) => {
    setLevelState(v);
    setSel(null);
    setParams(v === 'c' ? { tab: 'corrections' } : v === 'i' ? { tab: 'idle' } : {}, { replace: true });
  };
  useEffect(() => {
    const t = params.get('tab');
    if (t === 'idle' && level !== 'i') setLevelState('i');
  }, [params, level]);

  useEffect(() => onRealtime('approvals.counts', () => void qc.invalidateQueries({ queryKey: ['time'] })), [qc]);
  useEffect(() => onRealtime('notification', () => void qc.invalidateQueries({ queryKey: trackerKeys.claims })), [qc]);
  // First load: open the level the viewer can act on.
  useEffect(() => {
    if (data && !data.canL1 && data.canL2 && level === '1') setLevelState('2');
  }, [data, level]);

  const corrections = data?.counts.corrections ?? regs.data?.length ?? 0;
  const tabs: { value: Level; label: string; icon: IconName; tone: RcTone; count: number }[] = [
    ...(canTs && data?.canL1 !== false ? [{ value: '1' as Level, label: 'Level 1 · Project Lead', icon: 'folder' as IconName, tone: 'blue' as RcTone, count: data?.counts.l1 ?? 0 }] : []),
    ...(canTs && data?.canL2 !== false ? [{ value: '2' as Level, label: 'Level 2 · Reporting Manager', icon: 'users' as IconName, tone: 'violet' as RcTone, count: data?.counts.l2 ?? 0 }] : []),
    ...(canCorr ? [{ value: 'c' as Level, label: 'Attendance corrections', icon: 'calendarCheck' as IconName, tone: 'green' as RcTone, count: corrections }] : []),
    { value: 'i' as Level, label: 'Idle reasons', icon: 'hourglass' as IconName, tone: 'amber' as RcTone, count: claims.data?.length ?? 0 },
  ];
  const items = data?.items ?? [];
  const flagged = items.reduce((s, r) => s + r.flags, 0);

  return (
    <div data-screen-label="Timesheet approvals" className="stack ta-page rc-page em-page hr-page" style={{ gap: 18 }}>
      <RcHero
        icon="checkCircle"
        title="Timesheet approvals"
        sub="Level 1: Project Lead reviews task hours and screenshots. Level 2: Reporting Manager signs off before payroll."
        aside={
          tabs.length > 0 && (
            <div className="rc-figs" aria-label="Approval level">
              {tabs.map((t) => (
                <RcFigure key={t.value} value={t.count} label={t.label} icon={t.icon} tone={t.tone} on={level === t.value} onClick={() => setLevel(t.value)} />
              ))}
              {canTs && data && <RcFigure value={flagged} label="Items to review" icon="alert" tone="amber" />}
            </div>
          )
        }
      />
      {level !== 'c' && level !== 'i' && (
        <div className="rc-toolbar">
          <RcSeg<Status>
            label="Status"
            options={STATUS_OPTS}
            value={status}
            onChange={(v) => { setStatus(v); setSel(null); }}
          />
          <span className="rc-count"><b className="tnum">{items.length}</b> {items.length === 1 ? 'timesheet' : 'timesheets'}</span>
        </div>
      )}
      {level === 'i' ? (
        <IdleClaimsInbox />
      ) : level === 'c' ? (
        <CorrectionsPanel />
      ) : (
        <div className="time-appr ta-split">
          <div className="pcard ta-list">
            <SectionHead icon="listChecks" title={level === '1' ? 'Project Lead queue' : 'Reporting Manager queue'} count={items.length} />
            {q.isLoading && <Loading />}
            {q.isError && <ErrorBlock error={q.error} retry={() => void q.refetch()} />}
            <div className="ta-rows">
              {items.map((r) => (
                <button key={r.stepId} className={`ta-row${sel === r.stepId ? ' sel' : ''}`} onClick={() => setSel(r.stepId)}>
                  <span className="ta-row-top">
                    <Person name={r.name} sub={<span className="ta-week"><Icon name="calendar" size={12} />{r.week}</span>} size={38} />
                    <HealthPill kind={healthOf(r.stepStatus)}>{r.statusLabel}</HealthPill>
                  </span>
                  <span className="ta-metrics">
                    <span className="ta-m"><Icon name="clock" size={13} /><b className="tnum">{r.hours}</b> worked</span>
                    <span className="ta-m"><Icon name="hourglass" size={13} /><b className="tnum">{r.idle}</b> idle</span>
                    <span className="ta-m"><Icon name="monitor" size={13} /><b className="tnum">{r.shots}</b> shots</span>
                    {r.projectName && level === '1' && <span className="ta-m"><Icon name="folder" size={13} />{r.projectName}</span>}
                  </span>
                  {(r.flags > 0 || r.pendingMinutes > 0) && (
                    <span className="ta-flags">
                      <Icon name="alert" size={13} />
                      {r.flags > 0 && `${r.flags} to review`}
                      {r.flags > 0 && r.pendingMinutes > 0 && ' · '}
                      {r.pendingMinutes > 0 && `+${hmm(r.pendingMinutes)} waiting`}
                    </span>
                  )}
                  <span className="ta-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
                </button>
              ))}
            </div>
            {data && items.length === 0 && (
              <div className="ta-empty">
                <span className="ta-empty-ic" aria-hidden="true"><Icon name="checkCircle" size={26} /></span>
                <b>All clear</b>
                <span>Nothing waiting at this level.</span>
              </div>
            )}
          </div>
          {sel ? (
            <Detail key={sel} stepId={sel} onDone={() => setSel(null)} />
          ) : (
            <div className="pcard ta-pick">
              <span className="ta-pick-art" aria-hidden="true">
                <Icon name="clock" size={30} />
              </span>
              <b>Pick a timesheet to review</b>
              <span>Hours by task, screenshots, idle claims and the approve or send-back actions open here.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const STATUS_OPTS: { value: Status; label: string; icon: IconName }[] = [
  { value: 'PENDING', label: 'Waiting', icon: 'hourglass' },
  { value: 'APPROVED', label: 'Approved', icon: 'checkCircle' },
  { value: 'RETURNED', label: 'Sent back', icon: 'reply' },
  { value: 'ALL', label: 'All', icon: 'layers' },
];
const healthOf = (s: string): Health => (s === 'APPROVED' ? 'good' : s === 'RETURNED' || s === 'REJECTED' ? 'bad' : s === 'PENDING' ? 'warn' : 'idle');

function Detail({ stepId, onDone }: { stepId: string; onDone: () => void }) {
  const [page, setPage] = useState(1);
  const [date, setDate] = useState('');
  const [taskKey, setTaskKey] = useState('');
  const q = useApproval(stepId, page, date, taskKey);
  const [comment, setComment] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const decideItem = useAction(
    (v: { type: ReviewItem['type']; id: string; decision: 'ACCEPT' | 'REJECT' }) =>
      post<{ ok: boolean; message: string }>(`/timesheet-approvals/${stepId}/items/${v.type}/${v.id}/decide`, { decision: v.decision }),
    { success: (r) => r.message, invalidate: [tk.all, ['approvals']] },
  );
  const approve = useAction(
    () => post<{ ok: boolean; message: string }>(`/timesheet-approvals/${stepId}/approve`, { comment: comment.trim() || null, decisions: [] }),
    { success: (r) => r.message, invalidate: [tk.all, ['approvals']], onSuccess: onDone },
  );
  const sendBack = useAction(() => post<{ ok: boolean; message: string }>(`/timesheet-approvals/${stepId}/return`, { comment: comment.trim() }), {
    success: (r) => r.message,
    invalidate: [tk.all, ['approvals']],
    onSuccess: onDone,
  });

  if (q.isLoading && !q.data) return <div className="pcard"><Loading /></div>;
  if (q.isError || !q.data) return <div className="pcard"><ErrorBlock error={q.error} retry={() => void q.refetch()} /></div>;
  const d = q.data;
  const t = d.timesheet;
  const pending = d.items.filter((i) => i.status === 'PENDING');
  const offDayWork = t.days.map((day, i) => ({ day, minutes: (t.dayTotals[i] ?? 0) + (t.pendingRow[i] ?? 0) })).filter((x) => (x.day.holiday || x.day.weeklyOff) && x.minutes > 0);
  // Time logged on a day attendance shows as absent with no punches (or on full-day leave).
  const mismatchDays = t.days.map((day, i) => ({ day, minutes: (t.dayTotals[i] ?? 0) + (t.pendingRow[i] ?? 0) })).filter((x) => x.day.mismatch);

  function doReturn() {
    if (comment.trim().length < 5) return setErr('Add a comment for the employee (at least 5 characters)');
    setErr(null);
    sendBack.mutate(undefined);
  }

  return (
    <div className="pcard ta-detail" style={{ gap: 14 }}>
      <div className="ta-detail-head">
        <Person
          name={t.employee.name}
          size={48}
          sub={
            <>
              {t.shortLabel}{d.step.projectName ? ` · ${d.step.projectName}` : ''}
              <br />
              Level {d.step.level} · {d.step.approverName ?? '—'} · {t.statusLabel}
            </>
          }
        />
        {d.canAct && (
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <button className="btn btn-secondary" onClick={doReturn} disabled={sendBack.isPending || approve.isPending}>
              <Icon name="reply" size={15} />
              Send back
            </button>
            <button className="btn btn-primary" onClick={() => approve.mutate(undefined)} disabled={approve.isPending || sendBack.isPending}>
              <Icon name="check" size={15} />
              Approve
            </button>
          </div>
        )}
      </div>
      {d.lateDataBanner && <div className="note">{d.lateDataBanner}</div>}
      {offDayWork.length > 0 && (
        <div className="note">
          Worked on {offDayWork.map((x) => `${x.day.holiday ?? 'weekly off'} (${x.day.dow} ${x.day.label}) ${hmm(x.minutes)}`).join(', ')}. Final approval credits comp-off for these days automatically — a full or half day depending on the hours.
        </div>
      )}
      {mismatchDays.length > 0 && (
        <div className="note" role="alert">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
            {mismatchDays.map((x) => (
              <Tag key={x.day.date} tone="danger" title={`Attendance: ${x.day.leave && x.day.leave.fraction >= 1 ? x.day.leave.label : 'absent, no punches'} · worked ${hmm(x.day.attendanceWorkedMinutes)}`}>
                <Icon name="alert" size={12} /> {x.day.dow} {x.day.label} · {x.day.leave && x.day.leave.fraction >= 1 ? 'on leave' : 'absent'} · {hmm(x.minutes)} logged
              </Tag>
            ))}
          </div>
          Hours are logged on {mismatchDays.length === 1 ? 'a day' : 'days'} attendance has no punches for. Check with {t.employee.name} before approving — you can still approve or send the week back.
        </div>
      )}
      <div className="time-kpi3 ta-kpis">
        <div className="k-blue"><span className="ta-kpi-ic" aria-hidden="true"><Icon name="clock" size={16} /></span><div className="n">{d.kpis.worked}</div>Worked{t.totals.pending > 0 ? ` · +${hmm(t.totals.pending)} to review` : ''}</div>
        <div className="k-amber"><span className="ta-kpi-ic" aria-hidden="true"><Icon name="hourglass" size={16} /></span><div className="n">{d.kpis.idle}</div>Auto-idle</div>
        <div className="k-violet"><span className="ta-kpi-ic" aria-hidden="true"><Icon name="monitor" size={16} /></span><div className="n">{d.kpis.shots}</div>Screenshots</div>
      </div>
      {t.totals.pending > 0 && (
        <div className="field-hint">Worked shows tracked and already-accepted time. The {hmm(t.totals.pending)} below waits for your decision and is added when you accept it.</div>
      )}

      <div className="stack" style={{ gap: 4 }}>
        <div className="time-label">Hours by task</div>
        {t.lines.filter((l) => !l.quiet).map((l) => (
          <div key={l.id} className="kv-row">
            <span>{l.label}<span className="faint" style={{ fontSize: 11.5 }}>{l.subLabel ? ` · ${l.subLabel}` : ''}{l.task ? ` · ${l.task.statusLabel}` : ''}</span></span>
            <span className="tnum">{hmm(l.total)}{l.pending > 0 && <span className="time-pending">+{hmm(l.pending)} to review</span>}</span>
          </div>
        ))}
        {d.otherProjectsMinutes > 0 && <div className="kv-row faint"><span>Other projects (reviewed by their leads)</span><span className="tnum">{hmm(d.otherProjectsMinutes)}</span></div>}
      </div>

      {d.items.length > 0 && (
        <div className="stack" style={{ gap: 0 }}>
          <div className="time-label">Waiting for review · outside hours, manual additions, idle claims</div>
          {d.items.map((i) => (
            <ItemRow
              key={`${i.type}:${i.id}`}
              item={i}
              canAct={d.canAct}
              busy={decideItem.isPending}
              onDecide={(decision) => decideItem.mutate({ type: i.type, id: i.id, decision })}
            />
          ))}
          {d.canAct && pending.length > 0 && <div className="field-hint" style={{ marginTop: 6 }}>Accept or reject each item · anything left undecided is accepted when you approve.</div>}
        </div>
      )}

      <ScreenshotIntervalEditor employeeId={t.employee.id} />
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="time-label">Screenshots mapped to tasks · every 10 min</div>
        <div className="row" style={{ gap: 6 }}>
          <select className="input" style={{ width: 'auto', padding: '4px 8px' }} value={date} onChange={(e) => { setDate(e.target.value); setPage(1); }}>
            <option value="">All days</option>
            {d.screenshots.days.map((x) => (
              <option key={x} value={x}>{new Date(`${x}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</option>
            ))}
          </select>
          <select className="input" style={{ width: 'auto', padding: '4px 8px' }} value={taskKey} onChange={(e) => { setTaskKey(e.target.value); setPage(1); }}>
            <option value="">All tasks</option>
            {d.screenshots.byTask.map((b) => (
              <option key={b.taskKey} value={b.taskKey}>{b.taskKey} · {b.count}</option>
            ))}
          </select>
        </div>
      </div>
      {d.screenshots.items.length === 0 ? (
        <div className="faint" style={{ fontSize: 13 }}>No screenshots for this selection.</div>
      ) : (
        <div className="time-shots">
          {d.screenshots.items.map((s) => {
            const url = s.fileId ? fileUrl(s.fileId) : undefined;
            return (
              <div className="time-shot" key={s.id}>
                <div className="img">
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer" style={{ display: 'contents' }}>
                      <img src={url} alt={`Screenshot ${s.time}`} className={s.blurred ? 'blur' : undefined} loading="lazy" />
                    </a>
                  ) : (
                    'screen'
                  )}
                </div>
                <span>{s.time} · {s.taskKey}</span>
              </div>
            );
          })}
        </div>
      )}
      {d.screenshots.total > d.screenshots.pageSize && <Pager page={d.screenshots.page} pageSize={d.screenshots.pageSize} total={d.screenshots.total} onPage={setPage} />}

      {d.canAct && (
        <div className="field">
          <label>Comment to employee</label>
          <textarea className="input" placeholder="Optional note" value={comment} onChange={(e) => setComment(e.target.value)} />
          {err && <div className="field-error">{err}</div>}
        </div>
      )}

      {d.history.length > 0 && (
        <div className="stack" style={{ gap: 2 }}>
          <div className="time-label">History</div>
          {d.history.map((h, i) => (
            <div key={i} style={{ fontSize: 12.5 }} className="muted">
              {new Date(h.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: activeTimezone() })} · {h.actor ?? 'System'} · {h.type}
              {h.level ? ` (L${h.level})` : ''}
              {h.comment ? ` — “${h.comment}”` : ''}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const TYPE_LABEL: Record<ReviewItem['type'], string> = { OUTSIDE_HOURS: 'Outside hours', IDLE_AS_WORK: 'Idle claimed as work', MANUAL_INCREASE: 'Manual increase' };

function ItemRow({ item, canAct, busy, onDecide }: { item: ReviewItem; canAct: boolean; busy: boolean; onDecide: (v: 'ACCEPT' | 'REJECT') => void }) {
  const open = item.status === 'PENDING';
  return (
    <div className="time-item">
      <span>
        <b>{TYPE_LABEL[item.type]}</b> · {item.dateLabel} · {hmm(item.minutes)} · {item.task}
        <span className="faint" style={{ display: 'block', fontSize: 12 }}>{item.reason}</span>
      </span>
      {open && canAct ? (
        <div className="row" style={{ gap: 6 }}>
          <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onDecide('REJECT')}>Reject</button>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onDecide('ACCEPT')}>Accept</button>
        </div>
      ) : (
        <Tag tone={toneFor(item.status)}>{item.status.charAt(0) + item.status.slice(1).toLowerCase()}</Tag>
      )}
    </div>
  );
}
