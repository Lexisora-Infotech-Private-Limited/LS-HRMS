import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { DashboardTodo, PersonalTodoRow } from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { Loading, Modal } from '@/components/ui';
import { Icon, IconTile } from '@/components/icons';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { wpApi, wpKeys } from '../api';
import '../workplace.css';

type AddMode = 'todo' | 'task' | null;

// ── Pending to-do ──────────────────────────────────────────────────────────

export function TodoCard({ todos, more, failed = false, onRetry }: { todos: DashboardTodo[]; more: number; failed?: boolean; onRetry?: () => void }) {
  const can = useCan();
  const nav = useNavigate();
  const [menu, setMenu] = useState(false);
  const [add, setAdd] = useState<AddMode>(null);
  const [all, setAll] = useState(false);
  const complete = useAction((id: string) => wpApi.completeTodo(id), { success: 'Marked done', invalidate: [wpKeys.dashboard, wpKeys.todos] });

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu]);

  // The card shows the first three; the rest are counted in "+N more" (opens the full list).
  const shown = todos.slice(0, TODOS_ON_CARD);
  const extra = more + Math.max(0, todos.length - TODOS_ON_CARD);

  return (
    <section className="db-card db-glow band-teal">
      <div className="db-h">
        <IconTile name="listChecks" size={32} />
        <h3>Pending to-do</h3>
      </div>
      {!!shown.length && (
        <ul className="db-tasks">
          {shown.map((t) => (
            <DashTask key={t.id} t={t} onDone={() => complete.mutate(t.id)} busy={complete.isPending && complete.variables === t.id} onOpen={() => t.link && nav(t.link)} />
          ))}
        </ul>
      )}
      {!todos.length &&
        (failed ? (
          <div className="db-muted">
            Couldn’t load your to-dos right now.{' '}
            <button className="wp-link" onClick={onRetry}>Retry</button>
          </div>
        ) : (
          <div className="db-muted">You’re all caught up.</div>
        ))}
      <div className="db-foot">
        {extra > 0 ? (
          <button className="db-more" onClick={() => setAll(true)}>
            +{extra} more
            <Icon name="arrowRight" size={13} />
          </button>
        ) : (
          <span />
        )}
        <div className="wp-menu-anchor">
          <button
            className="btn btn-soft"
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={(e) => {
              e.stopPropagation();
              setMenu((m) => !m);
            }}
          >
            <Icon name="plus" size={16} />
            Add task
          </button>
          {menu && (
            <div className="menu pmenu" role="menu" style={{ left: 'auto', right: 0, top: 'auto', bottom: 'calc(100% + 8px)' }}>
              <button role="menuitem" onClick={() => setAdd('todo')}>
                <span className="pmenu-ic" aria-hidden="true">
                  <Icon name="user" size={16} />
                </span>
                Personal to-do
              </button>
              {can('tasks.manage') && (
                <button role="menuitem" onClick={() => setAdd('task')}>
                  <span className="pmenu-ic" aria-hidden="true">
                    <Icon name="kanban" size={16} />
                  </span>
                  Board task
                </button>
              )}
              <div className="pmenu-sep" aria-hidden="true" />
              <button role="menuitem" onClick={() => setAll(true)}>
                <span className="pmenu-ic" aria-hidden="true">
                  <Icon name="listChecks" size={16} />
                </span>
                View all to-dos
              </button>
            </div>
          )}
        </div>
      </div>
      {add === 'todo' && <PersonalTodoModal onClose={() => setAdd(null)} />}
      {add === 'task' && <BoardTaskModal onClose={() => setAdd(null)} />}
      {all && <AllTodosModal onClose={() => setAll(false)} onAdd={() => setAdd('todo')} />}
    </section>
  );
}

const TODOS_ON_CARD = 3;

/** A to-do on the dashboard card: round check, text, due pill, arrow when it links somewhere. */
function DashTask({ t, onDone, onOpen, busy }: { t: DashboardTodo; onDone: () => void; onOpen: () => void; busy?: boolean }) {
  return (
    <li className={`db-task${t.link ? ' link' : ''}`} onClick={t.link ? onOpen : undefined}>
      <button
        type="button"
        className="db-check"
        role="checkbox"
        aria-checked={false}
        aria-label={t.checkable ? `Mark “${t.text}” done` : 'Clears automatically when done'}
        title={t.checkable ? 'Mark done' : 'Clears automatically when done'}
        disabled={!t.checkable || busy}
        onClick={(e) => {
          e.stopPropagation();
          onDone();
        }}
      />
      <div className="db-task-main">
        <div className="db-task-text">{t.text}</div>
        <span className={`db-due${t.overdue ? ' overdue' : ''}`}>
          <i aria-hidden="true" />
          {t.due}
        </span>
      </div>
      {t.link && (
        <span className="db-go" aria-hidden="true">
          <Icon name="arrowRight" size={14} />
        </span>
      )}
    </li>
  );
}

const TODO_FIELDS: FieldDef[] = [
  { name: 'title', label: 'Title', type: 'text', span: 2, required: true, placeholder: 'e.g. Prepare sprint demo notes' },
  { name: 'dueDate', label: 'Due date', type: 'date' },
  { name: 'note', label: 'Note', type: 'area', placeholder: 'Only you can see personal to-dos.' },
];

function PersonalTodoModal({ onClose, todo }: { onClose: () => void; todo?: PersonalTodoRow }) {
  const save = useAction(
    (v: { title: string; dueDate: string | null; note: string | null }) => (todo ? wpApi.updateTodo(todo.id, v) : wpApi.createTodo(v)),
    { success: todo ? 'To-do updated' : 'To-do added', invalidate: [wpKeys.dashboard, wpKeys.todos] },
  );
  return (
    <FormModal
      title={
        <>
          <IconTile name={todo ? 'pen' : 'user'} size={34} />
          <span>{todo ? 'Edit to-do' : 'Add personal to-do'}</span>
        </>
      }
      fields={TODO_FIELDS}
      initial={todo ? { title: todo.title, dueDate: todo.dueDate ?? '', note: todo.note ?? '' } : undefined}
      submitLabel={todo ? 'Save' : 'Add to-do'}
      onSubmit={(v) => save.mutateAsync({ title: String(v.title ?? ''), dueDate: v.dueDate || null, note: v.note || null })}
      onClose={onClose}
    />
  );
}

/** FORMS.task — creates a real board task through the Work domain's POST /tasks. */
function BoardTaskModal({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const lk = useLookups(['projects', 'employees', 'teams']);
  const save = useAction((v: Record<string, any>) => wpApi.createTask(v as Parameters<typeof wpApi.createTask>[0]), { success: 'Task added', invalidate: [wpKeys.dashboard, ['work']] });
  const fields = useMemo<FieldDef[]>(
    () => [
      { name: 'title', label: 'Title', type: 'text', span: 2, required: true },
      { name: 'projectId', label: 'Project', type: 'select', required: true, options: opts(lk.data, 'projects') },
      { name: 'moduleName', label: 'Module', type: 'text', placeholder: 'e.g. Billing' },
      { name: 'assigneeEmployeeId', label: 'Assignee', type: 'select', options: opts(lk.data, 'employees'), placeholder: 'Unassigned' },
      { name: 'estimatedHours', label: 'Estimated hours', type: 'number', placeholder: 'e.g. 6', required: true },
      { name: 'dueDate', label: 'Due date', type: 'date' },
      { name: 'departmentId', label: 'Team board', type: 'select', required: true, options: opts(lk.data, 'teams') },
      { name: 'description', label: 'Description', type: 'area' },
    ],
    [lk.data],
  );
  if (lk.isLoading) return null;
  return (
    <FormModal
      title={
        <>
          <IconTile name="kanban" size={34} />
          <span>Add task</span>
        </>
      }
      wide
      fields={fields}
      submitLabel="Add task"
      initial={{ assigneeEmployeeId: me.employeeId ?? '' }}
      onSubmit={(v) => save.mutateAsync({ ...v, estimatedHours: v.estimatedHours ?? null })}
      onClose={onClose}
    />
  );
}

function AllTodosModal({ onClose, onAdd }: { onClose: () => void; onAdd: () => void }) {
  const nav = useNavigate();
  const { data, isLoading } = useQuery({ queryKey: wpKeys.todos, queryFn: wpApi.todos });
  const [edit, setEdit] = useState<PersonalTodoRow | null>(null);
  const inv = [wpKeys.dashboard, wpKeys.todos];
  const complete = useAction((id: string) => wpApi.completeTodo(id), { success: 'Marked done', invalidate: inv });
  const reopen = useAction((id: string) => wpApi.reopenTodo(id), { success: 'Moved back to your list', invalidate: inv });
  const remove = useAction((id: string) => wpApi.deleteTodo(id), { success: 'To-do deleted', invalidate: inv });
  const others = (data?.items ?? []).filter((t) => t.source !== 'PERSONAL');
  const personal = data?.personal ?? [];
  return (
    <Modal
      title={
        <>
          <IconTile name="listChecks" size={34} />
          <span>Pending to-do</span>
        </>
      }
      onClose={onClose}
      wide
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
          <button
            className="btn btn-primary"
            onClick={() => {
              onClose();
              onAdd();
            }}
          >
            <Icon name="plus" size={16} />
            Add personal to-do
          </button>
        </>
      }
    >
      {isLoading && <Loading />}
      {data && (
        <div className="db-all">
          <section className="db-all-sec">
            <div className="db-all-h">
              <span className="db-all-ic" aria-hidden="true">
                <Icon name="briefcase" size={16} />
              </span>
              <span>From your work · clears automatically</span>
              <span className="db-all-n">{others.length}</span>
            </div>
            {!!others.length && (
              <ul className="db-tasks">
                {others.map((t) => (
                  <DashTask
                    key={t.id}
                    t={t}
                    onDone={() => undefined}
                    onOpen={() => {
                      onClose();
                      if (t.link) nav(t.link);
                    }}
                  />
                ))}
              </ul>
            )}
            {!others.length && <div className="db-muted">Nothing waiting on you.</div>}
          </section>
          <section className="db-all-sec personal">
            <div className="db-all-h">
              <span className="db-all-ic" aria-hidden="true">
                <Icon name="lock" size={16} />
              </span>
              <span>Personal · only you can see these</span>
              <span className="db-all-n">{personal.length}</span>
            </div>
            {!!personal.length && (
              <ul className="db-tasks">
                {personal.map((p) => (
                  <li key={p.id} className={`db-task${p.completedAt ? ' is-done' : ''}`}>
                    <button
                      type="button"
                      className={`db-check${p.completedAt ? ' done' : ''}`}
                      role="checkbox"
                      aria-checked={!!p.completedAt}
                      aria-label={p.completedAt ? 'Reopen' : 'Mark done'}
                      onClick={() => (p.completedAt ? reopen.mutate(p.id) : complete.mutate(p.id))}
                    />
                    <div className="db-task-main">
                      <div className={`db-task-text${p.completedAt ? ' wp-strike' : ''}`}>
                        {p.title}
                        {p.note && <span className="faint"> · {p.note}</span>}
                      </div>
                      <span className={`db-due${p.completedAt ? ' done' : p.overdue ? ' overdue' : ''}`}>
                        <i aria-hidden="true" />
                        {p.completedAt ? 'Done' : p.due}
                      </span>
                    </div>
                    <span className="db-task-acts">
                      {!p.completedAt && (
                        <button className="db-icon-btn" onClick={() => setEdit(p)} aria-label={`Edit ${p.title}`} title="Edit">
                          <Icon name="pen" size={14} />
                        </button>
                      )}
                      <button className="db-icon-btn danger" onClick={() => remove.mutate(p.id)} aria-label={`Delete ${p.title}`} title="Delete">
                        <Icon name="xCircle" size={15} />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {!personal.length && <div className="db-muted">No personal to-dos. Add one for anything you want to remember.</div>}
          </section>
        </div>
      )}
      {edit && <PersonalTodoModal todo={edit} onClose={() => setEdit(null)} />}
    </Modal>
  );
}
