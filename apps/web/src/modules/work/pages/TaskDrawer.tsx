import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { TASK_STATUS_LABELS, formatDate, type TaskDetail, type TaskStatusKey, activeTimezone } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { Icon } from '@/components/icons';
import { ConfirmDialog, ErrorBlock, Loading, StatusTag, Tag } from '@/components/ui';
import { hours, workApi, workKeys } from '../api';
import { CloseButton, DialogTitle, Drawer, Person, STATUS_COLOR } from '../components';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: activeTimezone(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const estText = (minutes: number | null) => (minutes != null ? String(Math.round((minutes / 60) * 100) / 100) : '');

/**
 * A save-on-blur field that follows live refreshes (M2). While it is not being edited it shows the
 * server's current value. Editing starts on focus, remembering the value at that moment; on blur it
 * hands back the new text only if the user actually changed it — so a copy that went stale while the
 * drawer was open (someone else renamed the task) is never written back over their change.
 */
function useLiveField(server: string) {
  const [value, setValue] = useState(server);
  const startedRef = useRef<string | null>(null); // value when editing started; null = not editing
  useEffect(() => {
    if (startedRef.current === null) setValue(server);
  }, [server]);
  return {
    value,
    onFocus: () => {
      startedRef.current = value;
    },
    onChange: (next: string) => setValue(next),
    /** On blur: the edited text when the user changed it, otherwise null (and the field shows the server value again). */
    finish: (same: (a: string, b: string) => boolean = (a, b) => a === b): string | null => {
      const started = startedRef.current;
      startedRef.current = null;
      if (started === null || same(value, started)) {
        setValue(server);
        return null;
      }
      return value;
    },
  };
}

/** Task drawer: details, assignee/estimate/due, git branch + MR, comments, history. */
export function TaskDrawer({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: workKeys.task(taskId), queryFn: () => workApi.task(taskId) });
  return (
    <Drawer onClose={onClose} label="Task">
      {q.isLoading ? <Loading /> : q.error || !q.data ? <ErrorBlock error={q.error} retry={() => void q.refetch()} /> : <Body key={q.data.id} t={q.data} onClose={onClose} />}
    </Drawer>
  );
}

function Body({ t, onClose }: { t: TaskDetail; onClose: () => void }) {
  const inv = [workKeys.task(t.id), ['work', 'board', t.projectId]];
  // Live-refreshed: these follow the server until the user starts editing, and only save real edits (M2).
  const title = useLiveField(t.title);
  const desc = useLiveField(t.description ?? '');
  const est = useLiveField(estText(t.estimatedMinutes));
  const [comment, setComment] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const update = useAction((b: Record<string, unknown>) => workApi.updateTask(t.id, b), { success: 'Task updated', invalidate: inv });
  const move = useAction((to: TaskStatusKey) => workApi.moveTask(t.id, { toStatus: to, version: t.version }), { success: (r) => r.message, invalidate: [...inv, ['work', 'projects']] });
  const addComment = useAction(() => workApi.comment(t.id, comment.trim()), { success: 'Comment added', invalidate: inv, onSuccess: () => setComment('') });
  const retry = useAction(() => workApi.retryGit(t.id), { success: (r) => r.message ?? 'GitLab sync retried', invalidate: inv });
  // Cancelling changes the project's progress too: refresh the project list / page (L30).
  const cancel = useAction(() => workApi.cancelTask(t.id), { success: `${t.key} cancelled`, invalidate: [...inv, workKeys.projects, workKeys.project(t.projectId)], onSuccess: onClose });
  const ro = !t.canEdit;
  return (
    <>
      <div className="wk-drawer-head" style={{ '--sc': STATUS_COLOR[t.status] } as CSSProperties}>
        <div className="wk-drawer-head-main">
          <div className="wk-drawer-kicker">
            <span className="wk-key">{t.key}</span>
            <span>{t.projectName}</span>
            {t.departmentName && <><span className="wk-dotsep" /><span>{t.departmentName}</span></>}
          </div>
          {ro ? (
            <h3 className="wk-drawer-title">{t.title}</h3>
          ) : (
            <input
              className="input wk-drawer-title-input"
              value={title.value}
              onFocus={title.onFocus}
              onChange={(e) => title.onChange(e.target.value)}
              onBlur={() => {
                const next = title.finish((a, b) => a.trim() === b.trim())?.trim();
                if (next && next !== t.title) update.mutate({ title: next });
              }}
              aria-label="Title"
            />
          )}
        </div>
        <CloseButton onClose={onClose} />
      </div>

      <div className="wk-drawer-status">
        <StatusTag status={t.status} label={TASK_STATUS_LABELS[t.status]} />
        {t.overdue && <Tag tone="danger">Overdue</Tag>}
        {t.isStanding && <Tag>Standing task</Tag>}
        {/* Same steps as the board's ← / → links: one column at a time, and only the QA team passes QA. */}
        {!t.isStanding && t.allowedMoves.length > 0 && (
          <label className="wk-move-select">
            <Icon name="move" size={14} />
            <select className="input" value="" onChange={(e) => e.target.value && move.mutate(e.target.value as TaskStatusKey)} aria-label="Move to">
              <option value="">Move to…</option>
              {t.allowedMoves.map((s) => <option key={s} value={s}>{TASK_STATUS_LABELS[s]}</option>)}
            </select>
          </label>
        )}
        {t.status === 'QA' && t.canMove && !t.allowedMoves.includes('DONE') && <span className="tb-waiting"><Icon name="hourglass" size={12} />Waiting for the QA team to pass it</span>}
      </div>

      <div className="wk-kv wk-kv-premium">
        <span><Icon name="user" size={14} />Assignee</span>
        {ro ? (
          <span><Person name={t.assigneeName} size={24} /></span>
        ) : (
          <span className="stack" style={{ gap: 3 }}>
            <select className="input" value={t.assigneeEmployeeId ?? ''} onChange={(e) => update.mutate({ assigneeEmployeeId: e.target.value || null })}>
              <option value="">Unassigned</option>
              {t.assigneeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {!t.canReassign && <span className="faint" style={{ fontSize: 12 }}>Only the board lead can give this task to someone else</span>}
          </span>
        )}
        <span><Icon name="layers" size={14} />Module</span>
        {ro ? (
          <span>{t.moduleName ?? '—'}</span>
        ) : (
          <select className="input" value={t.moduleName ?? ''} onChange={(e) => update.mutate({ moduleName: e.target.value || null })}>
            <option value="">No module</option>
            {t.moduleOptions.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        )}
        <span><Icon name="hourglass" size={14} />Estimate</span>
        {ro ? (
          <span>{hours(t.estimatedMinutes)}</span>
        ) : (
          <input
            className="input"
            inputMode="decimal"
            placeholder="hours"
            value={est.value}
            onFocus={est.onFocus}
            onChange={(e) => est.onChange(e.target.value)}
            onBlur={() => {
              const next = est.finish((a, b) => a.trim() === b.trim());
              if (next === null) return;
              const n = next.trim() ? Number(next) : null;
              const cur = t.estimatedMinutes != null ? t.estimatedMinutes / 60 : null;
              if (n !== cur && (n === null || !Number.isNaN(n))) update.mutate({ estimatedHours: n });
            }}
          />
        )}
        <span><Icon name="clock" size={14} />Logged</span><span className="tnum">{hours(t.loggedMinutes, '0h')}</span>
        <span><Icon name="calendar" size={14} />Due date</span>
        {ro ? <span>{t.dueDate ? formatDate(t.dueDate) : '—'}</span> : <input className="input" type="date" value={t.dueDate ?? ''} onChange={(e) => update.mutate({ dueDate: e.target.value || null })} />}
        <span><Icon name="flag" size={14} />Reporter</span><span><Person name={t.reporterName} size={24} /></span>
        <span><Icon name="calendarPlus" size={14} />Created</span><span>{formatDate(t.createdAt)}</span>
      </div>

      <div className="wk-dsec">
        <div className="wk-section-title"><Icon name="fileText" size={14} />Description</div>
        {ro ? (
          <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 13.5 }}>{t.description || <span className="faint">No description.</span>}</p>
        ) : (
          <textarea
            className="input"
            rows={4}
            value={desc.value}
            onFocus={desc.onFocus}
            onChange={(e) => desc.onChange(e.target.value)}
            onBlur={() => {
              const next = desc.finish();
              if (next !== null && next !== (t.description ?? '')) update.mutate({ description: next || null });
            }}
          />
        )}
      </div>

      <div className="wk-dsec">
        <div className="wk-section-title"><Icon name="gitBranch" size={14} />GitLab</div>
        <div className="wk-kv wk-kv-premium">
          <span><Icon name="gitBranch" size={14} />Branch</span>
          <span>{t.gitBranch ? (t.gitBranchUrl ? <a className="wk-code" href={t.gitBranchUrl} target="_blank" rel="noreferrer">{t.gitBranch}</a> : <code className="wk-code">{t.gitBranch}</code>) : <span className="faint">Created when the card moves to WIP</span>}</span>
          <span><Icon name="gitMerge" size={14} />Merge request</span>
          <span>{t.gitMrUrl ? <a className="wk-mr" href={t.gitMrUrl} target="_blank" rel="noreferrer"><Icon name="gitMerge" size={12} />!{t.gitMrIid ?? ''} · {t.gitMrState ?? 'opened'}</a> : <span className="faint">Opened at Dev Completed</span>}</span>
          {t.pipelineStatus && (<><span><Icon name="activity" size={14} />Pipeline</span><span><StatusTag status={t.pipelineStatus} /></span></>)}
          <span><Icon name="refresh" size={14} />Sync</span>
          <span className="row" style={{ gap: 6 }}>
            <StatusTag status={t.gitSyncStatus === 'NONE' ? 'Not synced' : t.gitSyncStatus} />
            {t.gitSyncStatus === 'FAILED' && <button className="btn btn-soft btn-sm" disabled={retry.isPending} onClick={() => retry.mutate(undefined)}><Icon name="refresh" size={13} />Retry</button>}
          </span>
          {t.gitSyncError && (<><span><Icon name="alert" size={14} />Error</span><span className="field-error">{t.gitSyncError}</span></>)}
        </div>
        {t.commits.length > 0 && (
          <div className="wk-commits">
            {t.commits.map((c) => (
              <div key={c.sha} className="wk-commit">
                {c.url ? <a className="wk-sha" href={c.url} target="_blank" rel="noreferrer">{c.sha.slice(0, 8)}</a> : <code className="wk-sha">{c.sha.slice(0, 8)}</code>}
                <span className="wk-commit-msg">{c.message}</span>
                <span className="faint wk-commit-by">{c.authorName ?? ''} · {when(c.committedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="wk-dsec">
        <div className="wk-section-title"><Icon name="chat" size={14} />Comments · {t.comments.length}</div>
        <div className="stack" style={{ gap: 10 }}>
          {t.comments.map((c) => (
            <div key={c.id} className="wk-comment">
              <Person name={c.authorName} size={28} sub={when(c.createdAt)} />
              <div className="wk-comment-body">{c.body}</div>
            </div>
          ))}
          <div className="wk-composer">
            <textarea className="input" rows={2} placeholder="Write a comment" value={comment} onChange={(e) => setComment(e.target.value)} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-primary btn-sm" disabled={!comment.trim() || addComment.isPending} onClick={() => addComment.mutate(undefined)}>
                <Icon name="send" size={13} />Comment
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="wk-dsec">
        <div className="wk-section-title"><Icon name="history" size={14} />History</div>
        <div className="wk-history">
          {t.history.map((h) => (
            <div key={h.id}>
              <span className="wk-history-by">{h.byName}</span>{' '}
              <span className="muted">
                {h.fromStatus || h.toStatus ? `${h.fromStatus ? TASK_STATUS_LABELS[h.fromStatus as TaskStatusKey] ?? h.fromStatus : '—'} → ${h.toStatus ? TASK_STATUS_LABELS[h.toStatus as TaskStatusKey] ?? h.toStatus : '—'}` : ''}
                {h.note ? `${h.fromStatus || h.toStatus ? ' · ' : ''}${h.note}` : ''}
              </span>
              <div className="faint" style={{ fontSize: 11.5 }}>{when(h.at)}</div>
            </div>
          ))}
          {!t.history.length && <span className="faint">No activity yet.</span>}
        </div>
      </div>

      {t.canCancel ? (
        <div className="wk-drawer-foot">
          <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setCancelling(true)}><Icon name="xCircle" size={14} />Cancel task</button>
        </div>
      ) : (
        t.canEdit && !t.isStanding && t.status !== 'CANCELLED' && <div className="wk-hint"><Icon name="shield" size={14} />Only the board lead can cancel this task. Ask them if it is no longer needed.</div>
      )}
      {cancelling && (
        <ConfirmDialog
          title={<DialogTitle icon="xCircle">{`Cancel ${t.key}?`}</DialogTitle>}
          body="The card leaves the board. Logged time stays on the project."
          confirmLabel="Cancel task"
          danger
          busy={cancel.isPending}
          onConfirm={() => cancel.mutate(undefined)}
          onClose={() => setCancelling(false)}
        />
      )}
    </>
  );
}
