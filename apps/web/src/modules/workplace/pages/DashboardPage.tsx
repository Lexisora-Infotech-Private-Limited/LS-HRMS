import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { dayPartFor, type DashboardTodo, type NoticeDetail, type PersonalTodoRow } from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { ErrorBlock, Loading, Modal, Tag } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { PunchCard } from '@/modules/time/punch';
import { LeaveBalanceCard, LeaveHistoryList } from '@/modules/leavepay/widgets';
import { wpApi, wpKeys } from '../api';
import { NoticeDrawer } from '../components/NoticeDrawer';
import { NoticeFormModal } from '../components/NoticeForm';
import '../workplace.css';

type AddMode = 'todo' | 'task' | null;

/** Dashboard — wireframe lines 383–434. */
export default function DashboardPage() {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.dashboard, queryFn: () => wpApi.dashboard(), refetchInterval: 60_000, refetchOnWindowFocus: true });
  const [openNotice, setOpenNotice] = useState<string | null>(null);
  const [editNotice, setEditNotice] = useState<NoticeDetail | null>(null);
  const [now, setNow] = useState(() => new Date());

  // Live refresh: server pushes dashboard:invalidate (approvals, to-dos, new notices).
  useEffect(() => {
    const refresh = () => void qc.invalidateQueries({ queryKey: wpKeys.dashboard });
    const offs = [onRealtime('dashboard:invalidate', refresh), onRealtime('notice:new', refresh)];
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => {
      offs.forEach((off) => off());
      window.clearInterval(t);
    };
  }, [qc]);

  if (isLoading && !data) return <Loading label="Loading your day…" />;
  if (error && !data) return <ErrorBlock error={error} retry={() => void refetch()} />;
  const g = data?.greeting;
  const dayPart = dayPartFor(now);
  // A section the server couldn't load in time: say so (with Retry) instead of "empty" (L2).
  const failed = new Set(data?.failed ?? []);
  const couldNotLoad = (what: string) => (
    <div className="db-muted">
      Couldn’t load {what} right now.{' '}
      <button className="wp-link" onClick={() => void refetch()}>Retry</button>
    </div>
  );
  const role = g?.title || me.title;

  return (
    <div data-screen-label="Dashboard" className="db">
      <section className="db-hero">
        <HeroArt />
        <div className="db-hero-main">
          <div>
            <span className="db-date">
              <Icon name="calendar" size={13} />
              {g?.kicker}
            </span>
            <h2>
              Good {dayPart}, {g?.firstName || me.firstName}
            </h2>
          </div>
          {role && (
            <span className="db-role">
              <span className="db-role-ic">
                <Icon name="briefcase" size={14} />
              </span>
              {role}
            </span>
          )}
        </div>
        {data?.quote && (
          <div className="db-quote">
            <span className="db-quote-label">
              <Icon name="sparkle" size={13} />
              Thought of the day
            </span>
            <blockquote>
              <span className="db-qm" aria-hidden="true">“</span>
              <span className="db-quote-text">{data.quote.text}</span>
              {data.quote.author && <span className="db-quote-author">— {data.quote.author}</span>}
            </blockquote>
          </div>
        )}
      </section>

      <div className="db-top">
        <PunchCard />
        <LeaveBalanceCard />
        <TodoCard todos={data?.todos ?? []} more={data?.todosMore ?? 0} failed={failed.has('todos')} onRetry={() => void refetch()} />
        {data?.approvals && <ApprovalsCard rows={data.approvals} />}
      </div>

      <div className="db-low">
        <div className="db-col">
          <section className="db-card db-party band-teal">
            <div className="db-h">
              <IconTile name="cake" size={32} />
              <h3>Birthdays &amp; events</h3>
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
                  <span>Nothing coming up this week.</span>
                </div>
              ))}
          </section>
          <LeaveHistoryList />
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

// ── Pending to-do ──────────────────────────────────────────────────────────

function TodoCard({ todos, more, failed = false, onRetry }: { todos: DashboardTodo[]; more: number; failed?: boolean; onRetry?: () => void }) {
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

// ── Awaiting your approval ─────────────────────────────────────────────────

/** Icon + colour per approval queue (unknown keys fall back to a check). */
const APPROVAL_LOOK: Record<string, { icon: IconName; tone: string }> = {
  scorecards: { icon: 'star', tone: 'violet' },
  appraisals: { icon: 'award', tone: 'amber' },
  timesheets: { icon: 'clock', tone: 'blue' },
  regularizations: { icon: 'calendarCheck', tone: 'teal' },
  'idle-claims': { icon: 'hourglass', tone: 'rose' },
  helpdesk: { icon: 'lifebuoy', tone: 'slate' },
  leave: { icon: 'sun', tone: 'green' },
  documents: { icon: 'fileText', tone: 'blue' },
};

/** Full-width band: one tile per queue, the busiest lit up; the total and "Review now" sit in the header. */
function ApprovalsCard({ rows }: { rows: { key: string; label: string; count: number; link: string }[] }) {
  const nav = useNavigate();
  const target = rows.find((r) => r.count > 0) ?? rows[0];
  const total = rows.reduce((s, r) => s + r.count, 0);
  return (
    <section className="db-card db-appr-card">
      <div className="db-h">
        <IconTile name="checkCircle" size={32} />
        <h3>Awaiting your approval</h3>
        <div className="db-h-end">
          <span className="db-appr-total tnum">{total} pending</span>
          <button className="db-pill-link" disabled={!target} onClick={() => target && nav(target.link)}>
            Review now
            <Icon name="arrowRight" size={13} />
          </button>
        </div>
      </div>
      <div className="db-appr-grid">
        {rows.map((r) => {
          const look = APPROVAL_LOOK[r.key] ?? { icon: 'checkCircle' as IconName, tone: 'blue' };
          return (
            <button key={r.key} type="button" className={`db-appr-tile t-${look.tone}${r.count ? '' : ' is-clear'}`} onClick={() => nav(r.link)}>
              <span className="db-appr-ic" aria-hidden="true">
                <Icon name={look.icon} size={18} />
              </span>
              <span className="db-appr-n tnum">{r.count}</span>
              <span className="db-appr-label">{r.label}</span>
              <span className="db-appr-go" aria-hidden="true">
                {r.count ? 'Review' : 'All clear'}
                <Icon name="arrowRight" size={13} />
              </span>
            </button>
          );
        })}
      </div>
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
