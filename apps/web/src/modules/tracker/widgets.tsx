import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { onRealtime } from '@/lib/socket';
import { formatTime, type IdleClaimRow } from '@lexisora/shared';
import { fileUrl } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useCan } from '@/lib/auth';
import { Icon } from '@/components/icons';
import { ConfirmDialog, Empty, ErrorBlock, Loading, Pills, StatusTag, Tag } from '@/components/ui';
import { trackerApi, trackerKeys } from './api';
import './tracker.css';

/**
 * Reviewer widgets for other domains' screens (time → Timesheet approvals L1, attendance):
 *   <ScreenshotGrid employeeId week />          "Screenshots mapped to tasks · every 10 min"
 *   <IdleClaimsReview employeeId week />        "I was working" claims with Approve / Reject
 *   <ScreenshotIntervalEditor employeeId />      Per-employee screenshot cadence override (RM / lead / HR)
 * All call the tracker API, which applies relationship scope (self / RM / project lead / admin).
 */

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const addDays = (key: string, n: number) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export function ScreenshotGrid({ employeeId, week, limit = 200 }: { employeeId: string; week: string; limit?: number }) {
  const [day, setDay] = useState<string>('all');
  const [task, setTask] = useState<string>('');
  const [idleOnly, setIdleOnly] = useState(false);
  const q = useQuery({
    queryKey: [...trackerKeys.screenshots, employeeId, week],
    queryFn: () => trackerApi.screenshots({ employeeId, week, limit: 500 }),
  });
  const items = q.data?.items ?? [];
  const tasks = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of items) if (s.task) m.set(s.task.id, `${s.task.key} · ${s.task.title}`);
    return [...m.entries()];
  }, [items]);
  const shown = items
    .filter((s) => day === 'all' || s.workDate === day)
    .filter((s) => !task || s.task?.id === task)
    .filter((s) => !idleOnly || s.inIdle)
    .slice(0, limit);

  // Deleting monitoring screenshots is limited to Admin/CEO and HR (employees.manage).
  const canDelete = useCan()('employees.manage');
  const [confirm, setConfirm] = useState<{ kind: 'one'; id: string } | { kind: 'all' } | { kind: 'selected' } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const shownIds = shown.map((s) => s.id);
  const pickedCount = shownIds.filter((id) => selected.has(id)).length; // selected among currently shown
  const allShownPicked = shown.length > 0 && pickedCount === shown.length;
  const togglePick = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const exitSelect = () => {
    setSelectMode(false);
    setSelected(new Set());
  };
  const delOne = useAction((id: string) => trackerApi.deleteScreenshot(id), {
    success: 'Screenshot deleted',
    invalidate: [trackerKeys.screenshots],
    onSuccess: () => setConfirm(null),
  });
  const delAll = useAction((ids: string[]) => trackerApi.deleteScreenshots(ids), {
    success: (r) => `${r.count} screenshot${r.count === 1 ? '' : 's'} deleted`,
    invalidate: [trackerKeys.screenshots],
    onSuccess: () => {
      setConfirm(null);
      exitSelect();
    },
  });

  return (
    <div className="stack">
      <div style={{ fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--color-neutral-600)' }}>
        Screenshots mapped to tasks · every {q.data?.intervalMin ?? 10} min
      </div>
      <div className="row-between">
        <Pills
          options={[{ value: 'all', label: 'Week' }, ...DAY.map((d, i) => ({ value: addDays(week, i), label: d }))]}
          value={day}
          onChange={setDay}
        />
        <div className="row">
          <select className="input" style={{ width: 'auto', minWidth: 160 }} value={task} onChange={(e) => setTask(e.target.value)} aria-label="Filter by task">
            <option value="">All tasks</option>
            {tasks.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          <label className="row" style={{ fontSize: 12.5, gap: 6 }}>
            <input type="checkbox" checked={idleOnly} onChange={(e) => setIdleOnly(e.target.checked)} /> Only during idle
          </label>
          {canDelete && shown.length > 0 && !selectMode && (
            <>
              <button className="btn btn-secondary btn-sm" onClick={() => setSelectMode(true)}>
                <Icon name="check" size={14} /> Select
              </button>
              <button className="btn btn-danger btn-sm" onClick={() => setConfirm({ kind: 'all' })}>
                <Icon name="trash" size={14} /> Delete all shown ({shown.length})
              </button>
            </>
          )}
          {canDelete && selectMode && (
            <>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (allShownPicked) shownIds.forEach((id) => next.delete(id));
                    else shownIds.forEach((id) => next.add(id));
                    return next;
                  })
                }
              >
                {allShownPicked ? 'Clear all' : 'Select all shown'}
              </button>
              <button
                className="btn btn-danger btn-sm"
                disabled={pickedCount === 0}
                onClick={() => setConfirm({ kind: 'selected' })}
              >
                <Icon name="trash" size={14} /> Delete selected ({pickedCount})
              </button>
              <button className="btn btn-ghost btn-sm" onClick={exitSelect}>
                Cancel
              </button>
            </>
          )}
        </div>
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : shown.length === 0 ? (
        <Empty>No screenshots for this selection.</Empty>
      ) : (
        <div className="trk-shots">
          {shown.map((s) => (
            <div key={s.id} className={`trk-shot${s.inIdle ? ' idle' : ''}${selectMode && selected.has(s.id) ? ' picked' : ''}`}>
              <div className="trk-shot-thumb">
                {selectMode ? (
                  <button
                    type="button"
                    className="trk-shot-pick"
                    aria-pressed={selected.has(s.id)}
                    title={selected.has(s.id) ? 'Deselect' : 'Select screenshot'}
                    onClick={() => togglePick(s.id)}
                  >
                    <img src={fileUrl(s.thumbFileId ?? s.fileId)} alt={`Screenshot ${formatTime(s.capturedAt)}`} loading="lazy" />
                    <span className={`trk-shot-check${selected.has(s.id) ? ' on' : ''}`} aria-hidden>
                      {selected.has(s.id) ? <Icon name="check" size={14} /> : null}
                    </span>
                  </button>
                ) : (
                  <>
                    <a href={fileUrl(s.fileId)} target="_blank" rel="noreferrer" title={s.blurred ? 'Blurred by policy' : 'Open full size'}>
                      <img src={fileUrl(s.thumbFileId ?? s.fileId)} alt={`Screenshot ${formatTime(s.capturedAt)}`} loading="lazy" />
                    </a>
                    {canDelete && (
                      <button type="button" className="trk-shot-del" title="Delete screenshot" aria-label="Delete screenshot" onClick={() => setConfirm({ kind: 'one', id: s.id })}>
                        <Icon name="trash" size={14} />
                      </button>
                    )}
                  </>
                )}
              </div>
              <span>
                {formatTime(s.capturedAt)} · {s.task?.key ?? 'No task'}
                {s.blurred ? ' · blurred' : ''}
                {s.inIdle ? ' · idle' : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {q.data && q.data.total > shown.length && day === 'all' && !task && !idleOnly && (
        <div className="faint" style={{ fontSize: 12 }}>
          Showing {shown.length} of {q.data.total}. Pick a day to see all.
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          title={
            confirm.kind === 'all'
              ? `Delete ${shown.length} screenshot${shown.length === 1 ? '' : 's'}?`
              : confirm.kind === 'selected'
                ? `Delete ${pickedCount} selected screenshot${pickedCount === 1 ? '' : 's'}?`
                : 'Delete this screenshot?'
          }
          body={
            confirm.kind === 'one'
              ? 'This screenshot will be permanently removed for everyone. This cannot be undone.'
              : 'The selected screenshots will be permanently removed for everyone. This cannot be undone.'
          }
          confirmLabel="Delete"
          danger
          busy={delOne.isPending || delAll.isPending}
          onConfirm={() =>
            confirm.kind === 'all'
              ? delAll.mutate(shown.map((x) => x.id))
              : confirm.kind === 'selected'
                ? delAll.mutate(shownIds.filter((id) => selected.has(id)))
                : delOne.mutate(confirm.id)
          }
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

/** Lets an RM / project lead / HR set a different screenshot cadence for one employee (null = follow the tenant policy default). */
export function ScreenshotIntervalEditor({ employeeId }: { employeeId: string }) {
  const q = useQuery({ queryKey: [...trackerKeys.screenshotInterval, employeeId], queryFn: () => trackerApi.screenshotInterval(employeeId) });
  const [minutes, setMinutes] = useState<string>('');
  const save = useAction((m: number | null) => trackerApi.setScreenshotInterval(employeeId, m), {
    invalidate: [trackerKeys.screenshotInterval, trackerKeys.screenshots],
    success: (r) => (r.screenshotIntervalOverrideMin ? `Screenshot interval set to ${r.screenshotIntervalOverrideMin} min` : 'Screenshot interval reset to the policy default'),
  });
  if (q.isLoading || !q.data) return null;
  const current = minutes === '' ? q.data.overrideMin : Number(minutes);
  return (
    <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <span className="faint" style={{ fontSize: 12.5 }}>
        Screenshot interval: <b>{q.data.effectiveMin} min</b>{q.data.overrideMin == null ? ' · policy default' : ' · custom'}
      </span>
      <input
        className="input"
        type="number"
        min={1}
        max={60}
        placeholder={String(q.data.policyDefaultMin)}
        style={{ width: 72, padding: '4px 8px' }}
        value={minutes === '' ? (q.data.overrideMin ?? '') : minutes}
        onChange={(e) => setMinutes(e.target.value)}
        aria-label="Screenshot interval override (minutes)"
      />
      <button
        className="btn btn-secondary btn-sm"
        disabled={save.isPending || !current || current === q.data.overrideMin}
        onClick={() => save.mutate(Math.min(60, Math.max(1, Number(current))))}
      >
        Save
      </button>
      {q.data.overrideMin != null && (
        <button className="btn btn-ghost btn-sm" disabled={save.isPending} onClick={() => { setMinutes(''); save.mutate(null); }}>
          Reset to default
        </button>
      )}
    </div>
  );
}

const claimDay = (k: string) => new Date(`${k}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const CLAIM_WHAT: Record<IdleClaimRow['claimType'], string> = { WORKING: 'Was working / in a meeting', IDLE: 'Idle · reason given' };

/**
 * Status chip on an idle reason: counted as work on submit (no approval step); a lead may later mark it
 * "not work". Older claims sent before this change may still be waiting.
 */
export function ClaimStatusChip({ c }: { c: IdleClaimRow }) {
  if (c.status === 'PENDING') return <Tag tone="outline">Waiting for {c.reviewer ? c.reviewer.name.split(' ')[0] : 'HR'}</Tag>;
  if (c.status === 'APPROVED') return <Tag tone="accent">Counted as work</Tag>;
  return <Tag tone="danger">Not counted{c.decidedByName ? ` · ${c.decidedByName.split(' ')[0]}` : ''}</Tag>;
}

/**
 * "Idle reasons": what my team said about their idle time ("Working / meeting / call" or idle with a
 * reason). It already counts as work when submitted; I can read it and, if it is wrong, mark it "not work".
 * Older claims still waiting (sent before there was no approval step) can be accepted here.
 */
export function IdleClaimsInbox({ onCount }: { onCount?: (n: number) => void }) {
  const [status, setStatus] = useState<'PENDING' | 'ALL'>('ALL');
  const [rejecting, setRejecting] = useState<IdleClaimRow | null>(null);
  const [comment, setComment] = useState('');
  const q = useQuery({
    queryKey: [...trackerKeys.claims, 'inbox', status],
    queryFn: () => trackerApi.idleClaims({ toReview: true, ...(status === 'PENDING' ? { status: 'PENDING' as const } : {}) }),
  });
  const decide = useAction((a: { id: string; status: 'APPROVED' | 'REJECTED'; comment?: string }) => trackerApi.decideClaim(a.id, { status: a.status, comment: a.comment }), {
    invalidate: [trackerKeys.claims, trackerKeys.summaries, ['time'], ['approvals']],
    success: (r) => `${r.employee.name.split(' ')[0]}'s idle time ${r.status === 'APPROVED' ? 'counted as work' : 'marked not work'}`,
    onSuccess: () => {
      setRejecting(null);
      setComment('');
    },
  });
  const rows = q.data ?? [];
  const pending = rows.filter((r) => r.status === 'PENDING').length;
  useEffect(() => {
    if (status === 'PENDING' && q.data) onCount?.(pending);
  }, [status, q.data, pending, onCount]);

  return (
    <div className="pcard stack" style={{ gap: 10 }}>
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div>
          <b style={{ fontSize: 15 }}>Idle reasons from your team</b>
          <div className="faint" style={{ fontSize: 12.5 }}>
            “Working / meeting / call” or idle with a reason, sent from the tracker. It already counts as work · no approval needed. If one is wrong, mark it “not work”.
          </div>
        </div>
        <Pills
          options={[
            { value: 'ALL', label: 'All reasons' },
            { value: 'PENDING', label: `Older, still waiting${status === 'PENDING' && q.data ? ` · ${pending}` : ''}` },
          ]}
          value={status}
          onChange={setStatus}
        />
      </div>
      {q.isLoading && <Loading />}
      {q.error && <ErrorBlock error={q.error} retry={() => void q.refetch()} />}
      {q.data && !rows.length && <Empty>{status === 'PENDING' ? 'Nothing waiting.' : 'No idle reasons from your team yet.'}</Empty>}
      {rows.map((c) => (
        <div key={c.id} className="list-row" style={{ alignItems: 'center', gap: 12 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div>
              <b>{c.employee.name}</b> · {CLAIM_WHAT[c.claimType]}
            </div>
            <div className="faint" style={{ fontSize: 12.5 }}>
              {claimDay(c.workDate)} · {formatTime(c.startAt)}–{formatTime(c.endAt)} · {c.minutes} min{c.task ? ` · ${c.task.key} ${c.task.title}` : ' · no project task'}
            </div>
            {c.note && <div style={{ fontSize: 13 }}>“{c.note}”</div>}
            {c.status === 'REJECTED' && (
              <div className="faint" style={{ fontSize: 12 }}>
                Marked not work{c.decidedByName ? ` by ${c.decidedByName}` : ''}
                {c.comment ? ` · “${c.comment}”` : ''}
              </div>
            )}
          </div>
          <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
            <ClaimStatusChip c={c} />
            {c.canDecide && c.status !== 'REJECTED' && (
              <button className="btn btn-ghost btn-sm" disabled={decide.isPending} onClick={() => setRejecting(c)}>
                Not work
              </button>
            )}
            {c.canDecide && c.status !== 'APPROVED' && (
              <button className="btn btn-secondary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.id, status: 'APPROVED' })}>
                <Icon name="check" size={14} />
                Count as work
              </button>
            )}
          </div>
        </div>
      ))}
      {rejecting && (
        <ConfirmDialog
          title={`Mark ${rejecting.employee.name.split(' ')[0]}'s ${rejecting.minutes} min as not work?`}
          danger
          confirmLabel="Mark not work"
          busy={decide.isPending}
          onClose={() => { setRejecting(null); setComment(''); }}
          onConfirm={() => comment.trim().length >= 3 && decide.mutate({ id: rejecting.id, status: 'REJECTED', comment: comment.trim() })}
          body={
            <div className="field" style={{ marginTop: 6 }}>
              <label>Comment to the employee (required)</label>
              <textarea className="input" autoFocus value={comment} placeholder="Why is this not counted as work?" onChange={(e) => setComment(e.target.value)} />
              {comment.trim().length < 3 && <div className="field-hint">At least 3 characters.</div>}
            </div>
          }
        />
      )}
    </div>
  );
}

/** The employee's own idle claims with their status (waiting for X's approval → approved / rejected). */
export function MyIdleClaims({ week }: { week?: string }) {
  const q = useQuery({
    queryKey: [...trackerKeys.claims, 'mine', week ?? 'recent'],
    queryFn: () => trackerApi.idleClaims({ mine: true, ...(week ? { week } : {}) }),
  });
  const qc = useQueryClient();
  // A decision arrives as an alert: refresh the chips right away.
  useEffect(() => onRealtime('notification', () => void qc.invalidateQueries({ queryKey: trackerKeys.claims })), [qc]);
  const rows = (q.data ?? []).slice(0, 12);
  if (!rows.length) return null;
  return (
    <section className="pcard stack" style={{ gap: 8 }}>
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <b style={{ fontSize: 14.5 }}>
          <Icon name="hourglass" size={15} /> My idle reasons{week ? ' this week' : ''}
        </b>
        <span className="faint" style={{ fontSize: 12.5 }}>Counted as active time when you submit · your lead can see the reason</span>
      </div>
      {rows.map((c) => (
        <div key={c.id} className="list-row" style={{ alignItems: 'center', gap: 12 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div>
              {claimDay(c.workDate)} · {formatTime(c.startAt)}–{formatTime(c.endAt)} · {c.minutes} min · {CLAIM_WHAT[c.claimType]}
            </div>
            {(c.note || (c.status === 'REJECTED' && c.comment)) && (
              <div className="faint" style={{ fontSize: 12.5 }}>
                {c.note ? `“${c.note}”` : ''}
                {c.status !== 'PENDING' && c.comment ? ` · Reviewer: “${c.comment}”` : ''}
              </div>
            )}
          </div>
          <ClaimStatusChip c={c} />
        </div>
      ))}
    </section>
  );
}

export function IdleClaimsReview({ employeeId, week, onChanged }: { employeeId: string; week: string; onChanged?: () => void }) {
  const q = useQuery({
    queryKey: [...trackerKeys.claims, employeeId, week],
    queryFn: () => trackerApi.idleClaims({ employeeId, week }),
  });
  const decide = useAction((a: { id: string; status: 'APPROVED' | 'REJECTED'; comment?: string }) => trackerApi.decideClaim(a.id, { status: a.status, comment: a.comment }), {
    invalidate: [trackerKeys.claims, trackerKeys.summaries],
    success: (r) => `Idle claim ${r.status === 'APPROVED' ? 'approved' : 'rejected'}`,
    onSuccess: () => onChanged?.(),
  });
  const rows = q.data ?? [];
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  if (!rows.length) return <div className="faint" style={{ fontSize: 13 }}>No "I was working" idle claims this week.</div>;
  return (
    <div className="stack" style={{ '--gap': '0px' } as React.CSSProperties}>
      <div style={{ fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--color-neutral-600)', marginBottom: 6 }}>
        Idle claims (working / idle reason) · {rows.filter((r) => r.status === 'PENDING').length} pending
      </div>
      {rows.map((c: IdleClaimRow) => (
        <div key={c.id} className="list-row" style={{ alignItems: 'center' }}>
          <div style={{ minWidth: 0 }}>
            <div>
              {new Date(`${c.workDate}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })} · {formatTime(c.startAt)}–{formatTime(c.endAt)} · {c.minutes} min
              {c.task ? ` · ${c.task.key}` : ''}
            </div>
            {(c.note || c.claimType === 'IDLE') && (
              <div className="faint" style={{ fontSize: 12.5 }}>
                {c.claimType === 'IDLE' ? 'Idle · reason: ' : ''}
                {c.note ? `“${c.note}”` : '—'}
              </div>
            )}
            {c.comment && c.status !== 'PENDING' && <div className="faint" style={{ fontSize: 12 }}>Reviewer: {c.comment}</div>}
          </div>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            {c.status === 'PENDING' && c.canDecide ? (
              <>
                <button className="btn btn-secondary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.id, status: 'REJECTED' })}>
                  Reject
                </button>
                <button className="btn btn-primary btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: c.id, status: 'APPROVED' })}>
                  Approve
                </button>
              </>
            ) : (
              <StatusTag status={c.status} />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
