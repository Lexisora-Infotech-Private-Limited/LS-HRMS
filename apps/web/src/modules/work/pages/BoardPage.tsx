import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type SyntheticEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BOARD_COLUMNS,
  DONE_WINDOW_DAYS,
  TASK_STATUS_LABELS,
  adjacentColumns,
  formatEstimate,
  formatSpent,
  liveSpentSeconds,
  showsProgress,
  sortBoardCards,
  spentProgress,
  timerStateLabel,
  type BoardView,
  type TaskCard,
  type TaskMoveResult,
  type TaskStatusKey,
} from '@lexisora/shared';
import { HttpError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { useLookups, opts } from '@/components/lookups';
import { Empty, ErrorBlock, Loading, Modal, Tag } from '@/components/ui';
import { workApi, workKeys } from '../api';
import { AddTaskModal, AvatarStack, DialogTitle, INTERNAL_PROJECT_LABEL, Person, STATUS_COLOR, WorkHero } from '../components';
import { TaskDrawer } from './TaskDrawer';
import '../work.css';

/** The four rules above the board (static copy). */
const RULES: { title: string; body: string; icon: IconName }[] = [
  { title: 'Allotted → In progress', body: 'Timer starts on your desktop tracker', icon: 'play' },
  { title: 'In progress → Dev completed', body: 'Timer stops and the time is saved', icon: 'checkCircle' },
  { title: 'Break or punch out', body: 'Timer pauses, resumes on the same task', icon: 'pause' },
  { title: 'Every minute tracked', body: 'Lands in your timesheet automatically', icon: 'clock' },
];

const INTERNAL_LABEL = INTERNAL_PROJECT_LABEL;

/** Board views are refetched on realtime events; this is only a safety net (e.g. timesheet edits). */
const REFRESH_MS = 60_000;

export default function BoardPage() {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [params, setParams] = useSearchParams();
  const lk = useLookups(['projects']);
  // The Internal project (listed last) holds tasks outside any client project: one board per department.
  const projects = opts(lk.data, 'projects').map((p) => (/· INT$/.test(p.label) ? { ...p, label: INTERNAL_LABEL } : p));
  const projectId = params.get('project') || projects[0]?.value || '';
  const taskId = params.get('task');
  const [showDone, setShowDone] = useState(false);
  const me = useMe();
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);

  const boardsQ = useQuery({ queryKey: workKeys.boards(projectId), queryFn: () => workApi.projectBoards(projectId), enabled: !!projectId });
  const boards = boardsQ.data ?? [];
  const boardId = params.get('board') || boards.find((b) => !b.locked)?.departmentId || boards[0]?.departmentId || '';
  const board = boards.find((b) => b.departmentId === boardId);

  const setParam = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  const boardKey = [...workKeys.board(projectId, boardId), showDone] as const;
  const viewQ = useQuery({
    queryKey: boardKey,
    queryFn: () => workApi.board(projectId, boardId, showDone),
    enabled: !!projectId && !!boardId && !board?.locked,
    retry: (n, e) => !(e instanceof HttpError && e.status === 403) && n < 1,
    refetchInterval: REFRESH_MS,
  });

  // Realtime: any move / new task / assignee change / tracker start-stop on this project refreshes the view.
  useEffect(() => {
    const off1 = onRealtime<{ projectId: string; departmentId: string | null }>('work.board', (p) => {
      if (p.projectId !== projectId) return;
      void qc.invalidateQueries({ queryKey: ['work', 'board', projectId] });
      // An open task drawer follows too, so its Move uses the card's current version (L30: no VERSION_CONFLICT).
      if (taskId) void qc.invalidateQueries({ queryKey: workKeys.task(taskId) });
    });
    const off2 = onRealtime<{ projectId: string }>('work.boardAccess', (p) => {
      void qc.invalidateQueries({ queryKey: workKeys.boards(p.projectId) });
      void qc.invalidateQueries({ queryKey: ['work', 'board', p.projectId] });
    });
    return () => {
      off1();
      off2();
    };
  }, [projectId, taskId, qc]);

  // One backend action for drag and drop and the ← / → links; the card moves at once and goes back on failure.
  const move = useMutation({
    mutationFn: (a: { card: TaskCard; to: TaskStatusKey }) => workApi.moveTask(a.card.id, { toStatus: a.to, version: a.card.version }),
    onMutate: async (a) => {
      await qc.cancelQueries({ queryKey: boardKey });
      const before = qc.getQueryData<BoardView>(boardKey);
      qc.setQueryData<BoardView>(boardKey, (old) => (old ? placeCard(old, { ...a.card, status: a.to, allowedMoves: [] }) : old));
      return { before };
    },
    onError: (e, _a, ctx) => {
      if (ctx?.before) qc.setQueryData(boardKey, ctx.before);
      toastError(e);
    },
    onSuccess: (r: TaskMoveResult) => {
      qc.setQueryData<BoardView>(boardKey, (old) => (old ? placeCard(old, r.task) : old));
      if (r.message) toast(r.message);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['work', 'board', projectId] });
      void qc.invalidateQueries({ queryKey: workKeys.projects });
    },
  });
  const doMove = (card: TaskCard, to: TaskStatusKey) => {
    if (card.status !== to) move.mutate({ card, to });
  };

  const lockedError = viewQ.error instanceof HttpError && viewQ.error.status === 403;
  const isLocked = !!board?.locked || lockedError;
  const view = viewQ.data;
  const projectName = view?.project.name ?? projects.find((p) => p.value === projectId)?.label.replace(/ · [A-Z]+$/, '') ?? '';
  // Server clock at render time, so running timers tick from the server's start time whatever the PC clock says.
  const skewMs = view ? Date.parse(view.serverNow) - viewQ.dataUpdatedAt : 0;

  return (
    <div data-screen-label="Task board" className="stack tb-page wk-page" style={{ gap: 20 }}>
      <WorkHero
        icon="kanban"
        title={<>Task board <span className="tb-title-sep">·</span> <span className="tb-title-proj">{projectName || '—'}</span></>}
        sub="Drag cards between columns, or use the move links. Your timer follows the card."
        actions={
          <>
            {board?.canManage && !isLocked && (
              <button className="btn btn-secondary" onClick={() => setManaging(true)}>
                <Icon name="users" size={15} />Manage members
              </button>
            )}
            {/* Everyone gets Add task: on a board they can't add to (or with no project at all) the popup picks the board. */}
            <button className="btn btn-primary tb-add" onClick={() => setAdding(true)}>
              <Icon name="plus" size={15} />Add task
            </button>
          </>
        }
      />

      <ol className="tb-rules">
        {RULES.map((r, i) => (
          <li key={r.title} className="tb-rule">
            <span className="tb-rule-ic" aria-hidden="true">
              <Icon name={r.icon} size={18} />
              <b>{i + 1}</b>
            </span>
            <div>
              <div className="tb-rule-title">{r.title}</div>
              <div className="tb-rule-body">{r.body}</div>
            </div>
          </li>
        ))}
      </ol>

      <div className="tb-toolbar">
        <label className="tb-select">
          <Icon name="folder" size={16} />
          <select className="input" value={projectId} onChange={(e) => setParam({ project: e.target.value, board: null, task: null })} aria-label="Project">
            {/* A completed / on-hold project opened from its page isn't in the live list: show it, labelled (L29). */}
            {view && view.project.id === projectId && !projects.some((p) => p.value === projectId) && (
              <option value={projectId}>{`${view.project.name} · ${view.project.key} (${view.project.status.toLowerCase().replace('_', ' ')})`}</option>
            )}
            {projects.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </label>
        <span className="tb-toolbar-label">Team board:</span>
        {boards.length ? (
          <div className="tb-boards" role="tablist" aria-label="Team board">
            {boards.map((b) => (
              <button
                key={b.departmentId}
                type="button"
                role="tab"
                aria-selected={b.departmentId === boardId}
                className={`tb-board-btn${b.departmentId === boardId ? ' on' : ''}${b.locked ? ' is-locked' : ''}`}
                onClick={() => setParam({ board: b.departmentId, task: null })}
                title={b.locked ? `${b.name} · private` : b.name}
              >
                <Icon name={b.locked ? 'lock' : 'kanban'} size={14} />
                {b.name}
              </button>
            ))}
          </div>
        ) : (
          <span className="faint">{boardsQ.isLoading ? 'Loading…' : 'No team boards on this project'}</span>
        )}
        <span className="spacer" />
        {!isLocked && (
          <label className="switch tb-done-toggle">
            <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
            <span className="switch-track"><span className="switch-thumb" /></span>
            <span>Show done (last {DONE_WINDOW_DAYS} days)</span>
          </label>
        )}
      </div>

      {lk.isLoading ? (
        <Loading />
      ) : !projectId ? (
        <div className="pcard"><Empty>No active projects yet.</Empty></div>
      ) : isLocked ? (
        <div className="wk-locked">
          <span className="wk-locked-ic" aria-hidden="true"><Icon name="lock" size={26} /></span>
          <div className="serif">This board is private to the {board?.name ?? 'team'} team</div>
          <div className="muted" style={{ fontSize: 13.5, maxWidth: 520 }}>
            Team-level access control: only members allocated by the {board?.name ?? 'team'} lead{board?.leadName ? ` (${board.leadName})` : ''} can view or edit these tasks.
          </div>
        </div>
      ) : viewQ.error ? (
        <ErrorBlock error={viewQ.error} retry={() => void viewQ.refetch()} />
      ) : !view ? (
        <SkeletonColumns showDone={showDone} />
      ) : (
        <>
          {view.project.locked && (
            <div className="wk-banner is-warn"><Icon name="lock" size={16} /><span>This project is {view.project.status.toLowerCase()} — the board is read-only.</span></div>
          )}
          {showDone && view.olderDoneCount > 0 && (
            <div className="wk-hint">
              <Icon name="history" size={14} />
              <span>
                Done shows the last {DONE_WINDOW_DAYS} days · {view.olderDoneCount} older done {view.olderDoneCount === 1 ? 'task is' : 'tasks are'} not shown here (search finds any task by its key; totals are on the{' '}
                <Link to={`/projects/${view.project.id}`}>project page</Link>)
              </span>
            </div>
          )}
          <Columns view={view} skewMs={skewMs} onMove={doMove} onOpen={(id) => setParam({ task: id })} />
          <div className="tb-footer">
            <AvatarStack names={view.members.map((m) => m.name)} />
            <span>
              Board members: {view.members.map((m) => `${m.name}${m.isLead ? ' (lead)' : ''}`).join(', ') || '—'} · you are signed in as <b>{view.viewer.name}</b>
            </span>
          </div>
        </>
      )}

      {adding &&
        (view?.canCreate && !isLocked ? (
          <AddTaskModal
            projectId={projectId}
            departmentId={boardId}
            members={view.members}
            me={view.viewer.employeeId}
            canAssignOthers={view.viewer.canManage}
            onClose={() => setAdding(false)}
          />
        ) : (
          <AddTaskModal pickBoard projectId="" departmentId="" members={[]} me={me.employeeId ?? null} canAssignOthers={false} onClose={() => setAdding(false)} />
        ))}
      {managing && board && <MembersDialog projectId={projectId} departmentId={boardId} onClose={() => setManaging(false)} />}
      {taskId && <TaskDrawer taskId={taskId} onClose={() => setParam({ task: null })} />}
    </div>
  );
}

/** The view with `card` in its (new) column, columns re-sorted and re-counted. */
function placeCard(view: BoardView, card: TaskCard): BoardView {
  const columns = view.columns.map((c) => {
    const others = c.cards.filter((x) => x.id !== card.id);
    const cards = c.status === card.status ? sortBoardCards([...others, card]) : others;
    return { ...c, cards, count: cards.length };
  });
  return { ...view, columns };
}

/** Loading: the same columns, no cards yet. */
function SkeletonColumns({ showDone }: { showDone: boolean }) {
  const cols: TaskStatusKey[] = [...BOARD_COLUMNS, ...(showDone ? (['DONE'] as const) : [])];
  return (
    <div className="tb-board" aria-busy="true">
      {cols.map((s) => (
        <div key={s} className="tb-col" style={colStyle(s)}>
          <ColumnHead status={s} label={TASK_STATUS_LABELS[s]} count={null} />
          <div className="tb-skel" />
          <div className="tb-skel short" />
        </div>
      ))}
    </div>
  );
}

const colStyle = (s: TaskStatusKey) => ({ '--sc': STATUS_COLOR[s] }) as CSSProperties;

function ColumnHead({ status, label, count }: { status: TaskStatusKey; label: string; count: number | null }) {
  const timerCol = status === 'WIP';
  return (
    <div className={`tb-col-head${timerCol ? ' has-note' : ''}`}>
      <span className="tb-col-dot" aria-hidden="true" />
      <span className="tb-col-label">{label}</span>
      <span className="tb-count">{count ?? '–'}</span>
      {timerCol && <span className="tb-note"><Icon name="clock" size={12} />timer runs here</span>}
    </div>
  );
}

function Columns({ view, skewMs, onMove, onOpen }: { view: BoardView; skewMs: number; onMove: (c: TaskCard, to: TaskStatusKey) => void; onOpen: (id: string) => void }) {
  const dragRef = useRef<TaskCard | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<TaskCard | null>(null);
  const cardsById = useMemo(() => new Map(view.columns.flatMap((c) => c.cards).map((c) => [c.id, c])), [view]);
  return (
    <div className="tb-board">
      {view.columns.map((col) => {
        const canDrop = !!dragging && dragging.allowedMoves.includes(col.status);
        return (
          <div
            key={col.status}
            style={colStyle(col.status)}
            className={`tb-col${canDrop ? ' can-drop' : ''}${canDrop && over === col.status ? ' over' : ''}`}
            onDragOver={(e) => {
              if (!canDrop) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (over !== col.status) setOver(col.status);
            }}
            onDragLeave={(e) => {
              if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const card = dragRef.current ?? cardsById.get(e.dataTransfer.getData('text/plain'));
              setOver(null);
              setDragging(null);
              dragRef.current = null;
              if (card && card.allowedMoves.includes(col.status)) onMove(card, col.status);
            }}
          >
            <ColumnHead status={col.status} label={col.label} count={col.count} />
            {col.cards.map((k) => (
              <Card
                key={k.id}
                card={k}
                skewMs={skewMs}
                dragging={dragging?.id === k.id}
                onDragStart={(e) => {
                  dragRef.current = k;
                  setDragging(k);
                  try {
                    e.dataTransfer.setData('text/plain', k.id);
                    e.dataTransfer.effectAllowed = 'move';
                  } catch {
                    /* ignore */
                  }
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setOver(null);
                }}
                onMove={onMove}
                onOpen={onOpen}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

function Card({
  card: k,
  skewMs,
  dragging,
  onDragStart,
  onDragEnd,
  onMove,
  onOpen,
}: {
  card: TaskCard;
  skewMs: number;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onMove: (c: TaskCard, to: TaskStatusKey) => void;
  onOpen: (id: string) => void;
}) {
  const { back, forward } = adjacentColumns(k.status);
  const canBack = !!back && k.allowedMoves.includes(back);
  const canForward = !!forward && k.allowedMoves.includes(forward);
  const draggable = k.allowedMoves.length > 0;
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <div
      className={`tb-card${k.timer ? ' is-running' : ''}${dragging ? ' dragging' : ''}${draggable ? '' : ' readonly'}`}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={() => onOpen(k.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && onOpen(k.id)}
    >
      <div className="tb-card-meta">
        <span className="tb-card-key">
          <span className="wk-key">{k.key}</span>
          {k.moduleName && <span className="tb-module"><Icon name="layers" size={12} />{k.moduleName}</span>}
        </span>
        {k.timer?.mine ? (
          <span className="tb-rec" title="Your desktop tracker is timing this task"><span className="tb-rec-dot" />REC</span>
        ) : k.gitMrUrl ? (
          <span className="tb-mr" title={`Merge request${k.gitMrState ? ` · ${k.gitMrState}` : ''}`}><Icon name="gitMerge" size={12} />MR</span>
        ) : k.gitSyncStatus === 'FAILED' ? (
          <Tag tone="danger">Git</Tag>
        ) : null}
      </div>
      <div className="tb-card-title">{k.title}</div>
      <div className="tb-card-row">
        <span className="tb-assignee">
          {k.assigneeShort && k.assigneeShort !== 'Unassigned' ? <Person name={k.assigneeShort} size={24} /> : <span className="tb-unassigned"><Icon name="user" size={13} />{k.assigneeShort}</span>}
        </span>
        {k.overdue ? (
          <span className="tb-chip is-overdue"><Icon name="alert" size={12} />Overdue</span>
        ) : k.dueDate ? (
          <span className="tb-chip"><Icon name="calendar" size={12} />Due {dueLabel(k.dueDate)}</span>
        ) : null}
        {k.estimatedMinutes ? <span className="tb-chip"><Icon name="hourglass" size={12} />{formatEstimate(k.estimatedMinutes)}</span> : null}
      </div>
      {showsProgress(k) && <CardProgress card={k} skewMs={skewMs} />}
      {(canBack || canForward) && (
        <div className="tb-moves" onClick={stop} onKeyDown={stop}>
          {canBack && (
            <button className="tb-move tb-move-back" aria-label={`Move back to ${TASK_STATUS_LABELS[back!]}`} title={`Back to ${TASK_STATUS_LABELS[back!]}`} onClick={() => onMove(k, back!)}>
              <Icon name="arrowLeft" size={14} />
            </button>
          )}
          {canForward ? (
            <button className="tb-move tb-move-fwd" onClick={() => onMove(k, forward!)}>
              {k.status === 'QA' ? 'Pass QA · move to Done' : `Move to ${TASK_STATUS_LABELS[forward!]}`}
              <Icon name={k.status === 'QA' ? 'check' : 'arrowRight'} size={14} />
            </button>
          ) : k.status === 'QA' ? (
            <span className="tb-waiting"><Icon name="hourglass" size={12} />Waiting for QA</span>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** "9:45 / 8h · Running" + bar; a running timer ticks every second from the server-sent start. */
function CardProgress({ card, skewMs }: { card: TaskCard; skewMs: number }) {
  const now = useNow(card.timer ? 1000 : null) + skewMs;
  const spent = liveSpentSeconds(card, now);
  const { pct, over } = spentProgress(spent, card.estimatedMinutes);
  return (
    <div className="tb-progress">
      <div className="tb-progress-line">
        <span className="tnum">
          {formatSpent(spent)} / {card.estimatedMinutes ? formatEstimate(card.estimatedMinutes) : 'no estimate'}
        </span>
        <span className={`tb-state${card.timer ? ' tb-running' : ''}`}>
          <Icon name={card.timer ? 'play' : 'pause'} size={11} />
          {timerStateLabel(card)}
        </span>
      </div>
      <div className={`tb-bar${over ? ' is-over' : ''}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Date.now(), re-rendering every `ms` (null = no ticking). */
function useNow(ms: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ms) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return ms ? now : Date.now();
}

/** "2026-10-21" → "21 Oct". */
function dueLabel(key: string): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function MembersDialog({ projectId, departmentId, onClose }: { projectId: string; departmentId: string; onClose: () => void }) {
  const q = useQuery({ queryKey: workKeys.boardMembers(projectId, departmentId), queryFn: () => workApi.boardMembers(projectId, departmentId) });
  const [emp, setEmp] = useState('');
  const inv = [workKeys.boardMembers(projectId, departmentId), workKeys.boards(projectId), ['work', 'board', projectId]];
  const allocate = useAction(() => workApi.allocate(projectId, departmentId, emp), { success: (r) => r.message, invalidate: inv, onSuccess: () => setEmp('') });
  const revoke = useAction((employeeId: string) => workApi.revoke(projectId, departmentId, employeeId), { success: (r) => r.message, invalidate: inv });
  const d = q.data;
  return (
    <Modal
      title={<DialogTitle icon="users">{d ? `${d.department} board members` : 'Board members'}</DialogTitle>}
      onClose={onClose}
      actions={<button className="btn btn-secondary" onClick={onClose}><Icon name="check" size={15} />Done</button>}
    >
      {q.isLoading ? (
        <Loading />
      ) : q.error || !d ? (
        <ErrorBlock error={q.error} />
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <div className="wk-hint">
            <Icon name="shield" size={14} />
            <span>Only people allocated by the {d.department} lead{d.leadName ? ` (${d.leadName})` : ''} can view or edit this board. Managers see every board.</span>
          </div>
          <div className="wk-people">
            {d.leadName && (
              <div className="wk-people-row">
                <Person name={d.leadName} size={32} />
                <span className="wk-lead-badge"><Icon name="star" size={12} />Lead</span>
              </div>
            )}
            {d.members.map((m) => (
              <div key={m.employeeId} className="wk-people-row">
                <Person
                  name={m.name}
                  size={32}
                  sub={(m.designation || m.allocatedBy) && <>{m.designation ?? ''}{m.designation && m.allocatedBy ? ' · ' : ''}{m.allocatedBy ? `added by ${m.allocatedBy}` : ''}</>}
                />
                {d.canAllocate && (
                  <button className="btn btn-ghost btn-sm wk-danger-ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(m.employeeId)}>
                    <Icon name="trash" size={14} />Remove
                  </button>
                )}
              </div>
            ))}
            {!d.members.length && <Empty>No one allocated yet.</Empty>}
          </div>
          {d.canAllocate && (
            <div className="wk-addbar">
              <span className="wk-addbar-ic" aria-hidden="true"><Icon name="userPlus" size={16} /></span>
              <select className="input" value={emp} onChange={(e) => setEmp(e.target.value)}>
                <option value="">Allocate a person…</option>
                {d.candidates.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
              <button className="btn btn-primary" disabled={!emp || allocate.isPending} onClick={() => allocate.mutate(undefined)}>
                <Icon name="plus" size={15} />Allocate
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
