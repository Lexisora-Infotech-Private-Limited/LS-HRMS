import { useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { OPEN_TASK_STATUSES, PROJECT_CANCEL_REASON_MIN, PROJECT_MEMBER_ROLES, PROJECT_STATUS_LABELS, TASK_STATUS_LABELS, formatDate, formatINR, type ProjectDetail, type TaskStatusKey } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { useLookups, opts } from '@/components/lookups';
import { DataTable } from '@/components/table';
import { ConfirmDialog, Empty, ErrorBlock, Loading, Modal, Tag, humanize } from '@/components/ui';
import { hours, workApi, workKeys } from '../api';
import { DialogTitle, DocumentsList, Facts, HealthPill, Monogram, Person, PillTabs, Progress, STATUS_COLOR, SectionHead, StatTiles, TechChips, WorkHero, projectHealth } from '../components';
import { GitIntegrationCard } from './GitIntegrationCard';
import '../work.css';

type Tab = 'overview' | 'modules' | 'members' | 'documents' | 'boards' | 'git';

const STATUS_ICON: Record<string, IconName> = { 'Start project': 'play', 'Put on hold': 'pause', Resume: 'play', 'Mark completed': 'checkCircle', Reopen: 'rotate' };

export default function ProjectDetailPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>('overview');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<null | { status: string; title: string; body: string }>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const q = useQuery({ queryKey: workKeys.project(id), queryFn: () => workApi.project(id), enabled: !!id });
  const inv = [workKeys.project(id), workKeys.projects];
  const setStatus = useAction((b: { status: string; cancelRemaining?: boolean; reason?: string }) => workApi.setProjectStatus(id, b), {
    success: (_r, b) => `Project ${PROJECT_STATUS_LABELS[b.status as keyof typeof PROJECT_STATUS_LABELS]?.toLowerCase() ?? 'updated'}`,
    invalidate: inv,
    onSuccess: () => setConfirm(null),
  });
  const archive = useAction(() => workApi.archiveProject(id), { success: 'Project archived · moved to the archive & client vault', invalidate: [...inv, workKeys.archive], onSuccess: () => nav('/archive') });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const p = q.data;
  const openTasks = OPEN_TASK_STATUSES.reduce((s, st) => s + (p.tasksByStatus[st] ?? 0), 0);
  const firstBoard = p.boards.find((b) => !b.locked) ?? p.boards[0];
  const statusActions: { status: string; label: string; body: string }[] = [];
  if (p.canManage) {
    if (p.status === 'PLANNING') statusActions.push({ status: 'ACTIVE', label: 'Start project', body: 'The project becomes active and appears in the tracker task picker.' });
    if (p.status === 'ACTIVE') statusActions.push({ status: 'ON_HOLD', label: 'Put on hold', body: 'Tasks stay on the board; time can still be logged.' });
    if (p.status === 'ON_HOLD') statusActions.push({ status: 'ACTIVE', label: 'Resume', body: 'The project becomes active again.' });
    if (p.status === 'ACTIVE' || p.status === 'ON_HOLD') statusActions.push({ status: 'COMPLETED', label: 'Mark completed', body: 'Open tasks are cancelled. The project can then be archived to the client vault.' });
    if (p.canReopen) statusActions.push({ status: 'ACTIVE', label: 'Reopen', body: 'The project becomes active again.' });
  }
  return (
    <div data-screen-label="Project detail" className="stack wk-page" style={{ gap: 20 }}>
      <button className="wk-back" onClick={() => nav('/projects')}>
        <Icon name="arrowLeft" size={15} />Projects
      </button>
      <WorkHero
        icon="folder"
        lead={<Monogram text={p.key} seed={p.key} size={56} />}
        kicker={<><span className="wk-key">{p.key}</span><span className="wk-dotsep" />{p.clientName}</>}
        title={p.name}
        sub={
          <span className="wk-hero-status">
            <HealthPill kind={projectHealth(p.status, p.health)}>{p.statusLabel}</HealthPill>
            {p.healthReason && <span className="faint">{p.healthReason}</span>}
          </span>
        }
        actions={
          <>
            {firstBoard && (
              <button className="btn btn-soft" onClick={() => nav(`/board?project=${p.id}&board=${firstBoard.departmentId}`)}>
                <Icon name="kanban" size={15} />Open board
              </button>
            )}
            {statusActions.map((a) => (
              <button key={a.label} className="btn btn-secondary" onClick={() => setConfirm({ status: a.status, title: `${a.label} · ${p.name}?`, body: a.body })}>
                <Icon name={STATUS_ICON[a.label] ?? 'activity'} size={15} />{a.label}
              </button>
            ))}
            {p.canArchive && (
              <button className="btn btn-secondary" disabled={archive.isPending} onClick={() => setConfirmArchive(true)}>
                <Icon name="archive" size={15} />Archive project
              </button>
            )}
            {p.canManage && (
              <button className="btn btn-primary" onClick={() => setEditing(true)}>
                <Icon name="pen" size={15} />Edit
              </button>
            )}
          </>
        }
      />
      {p.status === 'ARCHIVED' && (
        <div className="wk-banner">
          <Icon name="lock" size={16} />
          <span>This project is archived · read-only. Restore it from <Link to="/archive">Project archive</Link> to change it.</span>
        </div>
      )}
      <StatTiles
        items={[
          { icon: 'trendingUp', tone: 'blue', label: 'Progress', value: `${p.progressPct}%`, sub: `${Object.entries(p.tasksByStatus).reduce((s, [, n]) => s + n, 0)} tasks` },
          { icon: 'clock', tone: 'violet', label: 'Estimated vs logged', value: `${hours(p.estimatedMinutes, '0h')} / ${hours(p.loggedMinutes, '0h')}`, sub: `${hours(p.taskEstimateMinutes, '0h')} broken down into tasks` },
          { icon: 'calendar', tone: 'amber', label: 'Deadline', value: p.deadline ? formatDate(p.deadline) : '—', sub: p.startDate ? `Started ${formatDate(p.startDate)}` : '' },
          !p.canSeeBilling
            ? { icon: 'wallet', tone: 'green', label: 'Billing', value: p.billable ? 'Billable' : 'Non-billable', sub: p.billable ? 'Client project' : 'Internal' }
            : { icon: 'wallet', tone: 'green', label: 'Billing', value: p.billable ? (p.effectiveRatePaise != null ? `${formatINR(p.effectiveRatePaise)}/h` : 'Rate missing') : 'Non-billable', sub: p.billable ? (p.ratePerHourPaise == null && p.effectiveRatePaise != null ? 'Client default rate' : 'Project rate') : 'Internal' },
        ]}
      />
      <PillTabs<Tab>
        label="Project sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'overview', label: 'Overview', icon: 'grid' },
          { value: 'modules', label: 'Modules', icon: 'layers', count: p.modules.filter((m) => !m.isArchived).length },
          { value: 'members', label: 'Members', icon: 'users', count: p.members.length },
          { value: 'documents', label: 'Documents', icon: 'fileText', count: p.documents.length },
          { value: 'boards', label: 'Boards', icon: 'kanban' },
          { value: 'git', label: 'Git', icon: 'gitBranch' },
        ]}
      />
      {tab === 'overview' && <Overview p={p} />}
      {tab === 'modules' && <Modules p={p} />}
      {tab === 'members' && <Members p={p} />}
      {tab === 'documents' && <Documents p={p} />}
      {tab === 'boards' && <Boards p={p} />}
      {tab === 'git' && <GitTab p={p} />}
      {editing && <EditProject p={p} onClose={() => setEditing(false)} />}
      {confirmArchive && (
        <ConfirmDialog
          title={`Archive ${p.name}?`}
          body="The project moves to the archive & client vault and becomes read-only. A manager can restore it from Project archive."
          confirmLabel="Archive project"
          busy={archive.isPending}
          onClose={() => setConfirmArchive(false)}
          onConfirm={() => { if (!archive.isPending) archive.mutate(undefined); }}
        />
      )}
      {confirm && confirm.status === 'COMPLETED' && openTasks > 0 ? (
        <CancelTasksDialog
          title={confirm.title}
          openTasks={openTasks}
          busy={setStatus.isPending}
          onClose={() => setConfirm(null)}
          onConfirm={(reason) => setStatus.mutate({ status: 'COMPLETED', cancelRemaining: true, reason })}
        />
      ) : (
        confirm && (
          <ConfirmDialog
            title={<DialogTitle icon={confirm.status === 'COMPLETED' ? 'checkCircle' : confirm.status === 'ON_HOLD' ? 'pause' : 'play'}>{confirm.title}</DialogTitle>}
            body={confirm.status === 'COMPLETED' ? 'All tasks are closed. The project can then be archived to the client vault.' : confirm.body}
            confirmLabel="Confirm"
            busy={setStatus.isPending}
            onClose={() => setConfirm(null)}
            onConfirm={() => setStatus.mutate({ status: confirm.status })}
          />
        )
      )}
    </div>
  );
}

/** "Mark completed" with open tasks: they get cancelled, so ask why (the reason goes on each task's history). */
function CancelTasksDialog({ title, openTasks, busy, onClose, onConfirm }: { title: string; openTasks: number; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= PROJECT_CANCEL_REASON_MIN;
  const label = `${openTasks} open task${openTasks === 1 ? '' : 's'}`;
  return (
    <Modal
      title={<DialogTitle icon="alert">{title}</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}><Icon name="arrowLeft" size={15} />Back</button>
          <button className="btn btn-danger" disabled={!ok || busy} onClick={() => onConfirm(reason.trim())}><Icon name="xCircle" size={15} />Cancel {label} &amp; complete</button>
        </>
      }
    >
      <div className="dialog-body stack" style={{ gap: 10 }}>
        <div className="wk-banner is-warn"><Icon name="alert" size={16} /><span>This project still has <strong>{label}</strong>. Completing it cancels them; this can't be undone.</span></div>
        <label className="stack" style={{ gap: 4 }}>
          <span className="faint">Reason for cancelling the open tasks</span>
          <textarea className="input" rows={3} maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Client closed the engagement" />
        </label>
        {!ok && <div className="field-hint">At least {PROJECT_CANCEL_REASON_MIN} characters.</div>}
      </div>
    </Modal>
  );
}

function Overview({ p }: { p: ProjectDetail }) {
  const statuses: TaskStatusKey[] = ['OPEN', 'ALLOTTED', 'WIP', 'DEV_COMPLETED', 'QA', 'DONE', 'CANCELLED'];
  const max = Math.max(1, ...statuses.map((s) => p.tasksByStatus[s] ?? 0));
  return (
    <div className="wk-detail-grid">
      <div className="pcard">
        <SectionHead icon="book" title="About" />
        <p className="wk-desc">{p.description || <span className="faint">No description.</span>}</p>
        <Facts
          rows={[
            { icon: 'briefcase', label: 'Client', value: p.clientName },
            { icon: 'user', label: 'Project lead', value: <Person name={p.leadName} size={24} /> },
            { icon: 'tag', label: 'Category', value: humanize(p.category) },
            { icon: 'code', label: 'Tech stack', value: p.techStack.length ? <TechChips items={p.techStack} /> : '—' },
            { icon: 'gitBranch', label: 'Repository', value: p.gitRepoUrl ? <a className="wk-extlink" href={p.gitRepoUrl} target="_blank" rel="noreferrer">{p.gitRepoUrl}<Icon name="external" size={12} /></a> : '—' },
            { icon: 'lock', label: 'Archive access', value: p.archiveAccess === 'ALL_DEVELOPERS' ? 'All developers' : 'Leads only' },
          ]}
        />
      </div>
      <div className="pcard">
        <SectionHead icon="listChecks" title="Tasks by status" />
        <Progress pct={p.progressPct} />
        <div className="wk-status-list">
          {statuses.map((s) => {
            const n = p.tasksByStatus[s] ?? 0;
            return (
              <div key={s} className="wk-status-row" style={{ '--sc': STATUS_COLOR[s] } as CSSProperties}>
                <span className="wk-status-dot" />
                <span className="wk-status-name">{TASK_STATUS_LABELS[s]}</span>
                <span className="wk-status-bar"><span style={{ width: `${(n / max) * 100}%` }} /></span>
                <span className="tnum wk-status-n">{n}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Modules({ p }: { p: ProjectDetail }) {
  const [name, setName] = useState('');
  const [est, setEst] = useState('');
  const inv = [workKeys.project(p.id)];
  const add = useAction(() => workApi.addModule(p.id, { name: name.trim(), estimatedHours: est ? Number(est) : null }), { success: 'Module added', invalidate: inv, onSuccess: () => { setName(''); setEst(''); } });
  const toggle = useAction((m: { id: string; isArchived: boolean }) => workApi.updateModule(p.id, m.id, { isArchived: !m.isArchived }), { success: 'Module updated', invalidate: inv });
  const remove = useAction((mid: string) => workApi.removeModule(p.id, mid), { success: 'Module removed', invalidate: inv });
  return (
    <div className="pcard">
      <SectionHead icon="layers" title="Modules" count={p.modules.filter((m) => !m.isArchived).length} />
      <div className="ptable">
        <DataTable
          rowKey={(m) => m.id}
          rows={p.modules}
          empty="No modules yet."
          columns={[
            {
              key: 'n',
              header: 'Module',
              render: (m) => (
                <span className={`wk-module${m.isArchived ? ' is-archived' : ''}`}>
                  <span className="wk-module-ic"><Icon name="layers" size={14} /></span>
                  {m.name} {m.isArchived && <Tag>Archived</Tag>}
                </span>
              ),
            },
            { key: 't', header: 'Tasks', num: true, render: (m) => m.tasks },
            { key: 'e', header: 'Estimate', num: true, render: (m) => hours(m.estimatedMinutes) },
            { key: 'l', header: 'Logged', num: true, render: (m) => hours(m.loggedMinutes, '0h') },
            {
              key: 'a',
              header: '',
              render: (m) =>
                p.canManage && (
                  <span className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                    <button className="btn btn-ghost btn-sm" onClick={() => toggle.mutate(m)}>
                      <Icon name={m.isArchived ? 'rotate' : 'archive'} size={14} />{m.isArchived ? 'Restore' : 'Archive'}
                    </button>
                    {m.tasks === 0 && (
                      <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => remove.mutate(m.id)}>
                        <Icon name="trash" size={14} />Remove
                      </button>
                    )}
                  </span>
                ),
            },
          ]}
        />
      </div>
      {p.canManage && (
        <div className="wk-addbar">
          <span className="wk-addbar-ic" aria-hidden="true"><Icon name="plus" size={16} /></span>
          <input className="input" placeholder="Module name" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input wk-addbar-narrow" placeholder="Estimate (h)" inputMode="decimal" value={est} onChange={(e) => setEst(e.target.value)} />
          <button className="btn btn-primary" disabled={!name.trim() || add.isPending} onClick={() => add.mutate(undefined)}>
            <Icon name="plus" size={15} />Add module
          </button>
        </div>
      )}
    </div>
  );
}

const roleLabel = (r: string) => (r === 'MEMBER' ? 'Development' : humanize(r));

function Members({ p }: { p: ProjectDetail }) {
  const lk = useLookups(['employees']);
  const [emp, setEmp] = useState('');
  const [role, setRole] = useState<string>('MEMBER');
  const inv = [workKeys.project(p.id)];
  const add = useAction(() => workApi.addMember(p.id, { employeeId: emp, role }), { success: 'Member added', invalidate: inv, onSuccess: () => setEmp('') });
  const upd = useAction((a: { id: string; role: string }) => workApi.updateMember(p.id, a.id, { role: a.role }), { success: 'Role updated', invalidate: inv });
  const remove = useAction((mid: string) => workApi.removeMember(p.id, mid), { success: 'Member removed', invalidate: inv });
  const existing = new Set(p.members.map((m) => m.employeeId));
  return (
    <div className="pcard">
      <SectionHead icon="users" title="Members" count={p.members.length} />
      <div className="ptable">
      <DataTable
        rowKey={(m) => m.id}
        rows={p.members}
        empty="No members yet."
        columns={[
          { key: 'n', header: 'Member', render: (m) => <Person name={m.name} /> },
          { key: 'd', header: 'Department', render: (m) => m.department ?? '—' },
          { key: 'g', header: 'Designation', render: (m) => m.designation ?? '—' },
          {
            key: 'r',
            header: 'Role',
            render: (m) =>
              // One lead per project, changed from Edit → Project lead; the role list never offers "Lead" (L24).
              m.employeeId === p.leadEmployeeId ? (
                <span title={p.canManage ? 'Change the lead from Edit → Project lead' : undefined} className="wk-lead">
                  <span className="wk-lead-badge"><Icon name="star" size={12} />Lead</span>
                  {p.canManage && <span className="faint" style={{ fontSize: 12 }}> · change from Edit</span>}
                </span>
              ) : p.canManage ? (
                <select className="input wk-inline-select" value={m.role} onChange={(e) => upd.mutate({ id: m.id, role: e.target.value })}>
                  {PROJECT_MEMBER_ROLES.filter((r) => r !== 'LEAD' || m.role === 'LEAD').map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </select>
              ) : (
                roleLabel(m.role)
              ),
          },
          { key: 'j', header: 'Joined', render: (m) => formatDate(m.joinedAt) },
          {
            key: 'a',
            header: '',
            render: (m) =>
              p.canManage && m.employeeId !== p.leadEmployeeId && (
                <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => remove.mutate(m.id)}>
                  <Icon name="trash" size={14} />Remove
                </button>
              ),
          },
        ]}
      />
      </div>
      <div className="wk-hint"><Icon name="kanban" size={14} />Board access is separate: each department lead allocates people to their team board (Boards tab).</div>
      {p.canManage && (
        <div className="wk-addbar">
          <span className="wk-addbar-ic" aria-hidden="true"><Icon name="userPlus" size={16} /></span>
          <select className="input" value={emp} onChange={(e) => setEmp(e.target.value)}>
            <option value="">Add a member…</option>
            {opts(lk.data, 'employees').filter((o) => !existing.has(o.value)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className="input wk-addbar-narrow" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
            {PROJECT_MEMBER_ROLES.filter((r) => r !== 'LEAD').map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select>
          <button className="btn btn-primary" disabled={!emp || add.isPending} onClick={() => add.mutate(undefined)}>
            <Icon name="userPlus" size={15} />Add member
          </button>
        </div>
      )}
    </div>
  );
}

function Documents({ p }: { p: ProjectDetail }) {
  const inv = [workKeys.project(p.id)];
  const add = useAction((d: { fileId: string; title?: string; kind: string }) => workApi.addDocs(p.id, [d]), { success: 'Document uploaded', invalidate: inv });
  const remove = useAction((docId: string) => workApi.removeDoc(p.id, docId), { success: 'Document removed', invalidate: inv });
  return (
    <div className="pcard">
      <SectionHead icon="fileText" title="Requirement, scope and design documents" count={p.documents.length} />
      <DocumentsList docs={p.documents} onUpload={p.canManage ? (d) => add.mutateAsync(d) : undefined} onRemove={p.canManage ? (d) => remove.mutate(d.id) : undefined} />
    </div>
  );
}

function Boards({ p }: { p: ProjectDetail }) {
  const nav = useNavigate();
  if (!p.boards.length) return <div className="pcard"><Empty>No team boards on this project. Add team boards from Edit.</Empty></div>;
  return (
    <div className="wk-board-grid">
      {p.boards.map((b) => (
        <div
          key={b.departmentId}
          className={`wk-board-tile${b.locked ? ' is-locked' : ''}`}
          role="link"
          tabIndex={0}
          onClick={() => nav(`/board?project=${p.id}&board=${b.departmentId}`)}
          onKeyDown={(e) => e.key === 'Enter' && nav(`/board?project=${p.id}&board=${b.departmentId}`)}
        >
          <div className="wk-board-tile-h">
            <span className="wk-board-ic" aria-hidden="true"><Icon name={b.locked ? 'lock' : 'kanban'} size={18} /></span>
            <span className="wk-board-name">{b.name}</span>
            {b.locked ? <Tag>Private</Tag> : b.canManage ? <Tag tone="accent">You allocate</Tag> : <Tag tone="outline">Member</Tag>}
          </div>
          <Facts
            rows={[
              { icon: 'user', label: 'Board lead', value: <Person name={b.leadName} size={22} /> },
              { icon: 'users', label: 'Allocated members', value: <span className="tnum">{b.memberCount == null ? '—' : b.memberCount}</span> },
            ]}
          />
          <Link className="wk-board-open" to={`/board?project=${p.id}&board=${b.departmentId}`} onClick={(e) => e.stopPropagation()}>
            Open board <Icon name="arrowRight" size={14} />
          </Link>
        </div>
      ))}
    </div>
  );
}

function GitTab({ p }: { p: ProjectDetail }) {
  const can = useCan();
  const link = useAction(() => workApi.linkGit(p.id), {
    success: (r) => (r.status === 'LINKED' ? 'Repository linked' : r.status === 'ERROR' ? `Link failed · ${r.error ?? ''}` : 'Repository not set'),
    invalidate: [workKeys.project(p.id)],
  });
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="wk-detail-grid">
        <div className="pcard">
          <SectionHead icon="server" title="Repository" />
          <Facts
            rows={[
              { icon: 'link', label: 'Repository', value: p.gitRepoUrl ? <a className="wk-extlink" href={p.gitRepoUrl} target="_blank" rel="noreferrer">{p.gitRepoUrl}<Icon name="external" size={12} /></a> : 'Not set' },
              { icon: 'gitBranch', label: 'Target branch', value: <code className="wk-code">{p.gitTargetBranch}</code> },
              {
                icon: 'activity',
                label: 'Status',
                value: <HealthPill kind={p.gitLinkStatus === 'LINKED' ? 'good' : p.gitLinkStatus === 'ERROR' ? 'bad' : 'idle'}>{humanize(p.gitLinkStatus)}</HealthPill>,
              },
              { icon: 'alert', label: 'Error', value: <span className="field-error">{p.gitLinkError}</span>, hide: !p.gitLinkError },
            ]}
          />
          <div className="wk-hint"><Icon name="gitMerge" size={14} /><span>Moving a card to WIP creates <code>feature/&lt;key&gt;</code> from {p.gitTargetBranch}; Dev Completed opens a merge request.</span></div>
          {p.canManage && p.gitRepoUrl && (
            <div className="row">
              <button className="btn btn-secondary" disabled={link.isPending} onClick={() => link.mutate(undefined)}>
                <Icon name={p.gitLinkStatus === 'LINKED' ? 'refresh' : 'link'} size={15} />{p.gitLinkStatus === 'LINKED' ? 'Re-check link' : 'Link repository'}
              </button>
            </div>
          )}
        </div>
        <div className="pcard">
          <SectionHead icon="gitMerge" title="Recent branches & merge requests" count={p.recentGit.length} />
          {p.recentGit.length === 0 ? (
            <Empty>No branches yet.</Empty>
          ) : (
            <div className="wk-git-list">
              {p.recentGit.map((g) => (
                <div key={g.taskId} className="wk-git-row">
                  <span className="wk-git-ic" aria-hidden="true"><Icon name="gitBranch" size={15} /></span>
                  <span className="wk-git-title"><span className="wk-key">{g.key}</span> {g.title}</span>
                  <span className="wk-git-links">
                    {g.branchUrl ? <a className="wk-code" href={g.branchUrl} target="_blank" rel="noreferrer">{g.branch}</a> : <span className="wk-code faint">{g.branch}</span>}
                    {g.mrUrl && <a className="wk-mr" href={g.mrUrl} target="_blank" rel="noreferrer"><Icon name="gitMerge" size={12} />MR {g.mrState ?? ''}</a>}
                    {g.syncStatus === 'FAILED' && <Tag tone="danger">Sync failed</Tag>}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {(can('git.manage') || can('projects.manage')) && <GitIntegrationCard />}
    </div>
  );
}

function EditProject({ p, onClose }: { p: ProjectDetail; onClose: () => void }) {
  const lk = useLookups(['clients', 'employees', 'departments']);
  const save = useAction((b: unknown) => workApi.updateProject(p.id, b), { success: 'Project updated', invalidate: [workKeys.project(p.id), workKeys.projects] });
  if (lk.isLoading) return null;
  const fields: FieldDef[] = [
    { name: 'name', label: 'Project name', type: 'text', span: 2, required: true },
    { name: 'key', label: 'Task key', type: 'text', required: true, hint: 'Locked once tasks exist' },
    {
      name: 'clientId',
      label: 'Client',
      type: 'select',
      // The client list holds active clients only; keep this project's own client even if it was made
      // inactive since, so the form can still be saved (L25).
      options: [
        ...(p.clientId && !opts(lk.data, 'clients').some((o) => o.value === p.clientId) ? [{ value: p.clientId, label: `${p.clientName} (inactive)` }] : []),
        ...opts(lk.data, 'clients'),
      ],
      required: true,
    },
    { name: 'leadEmployeeId', label: 'Project lead', type: 'select', options: opts(lk.data, 'employees'), required: true },
    { name: 'category', label: 'Category', type: 'select', options: [{ value: 'WEB', label: 'Web' }, { value: 'MOBILE', label: 'Mobile' }, { value: 'INTERNAL', label: 'Internal' }, { value: 'OTHER', label: 'Other' }], required: true },
    { name: 'startDate', label: 'Start', type: 'date', required: true },
    { name: 'deadline', label: 'Deadline', type: 'date', required: true },
    { name: 'billable', label: 'Billable', type: 'select', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], required: true },
    { name: 'ratePerHour', label: 'Rate per hour (₹)', type: 'money', hint: 'Blank uses the client default rate' },
    { name: 'estimatedHours', label: 'Estimated hours', type: 'number' },
    { name: 'gitRepoUrl', label: 'Git repository', type: 'text' },
    { name: 'gitTargetBranch', label: 'Target branch', type: 'text', required: true },
    { name: 'boardDepartmentIds', label: 'Team boards', type: 'multiselect', span: 2, options: opts(lk.data, 'departments') },
    { name: 'techStack', label: 'Tech stack', type: 'text', span: 2 },
    { name: 'description', label: 'Description', type: 'area', span: 2 },
  ];
  return (
    <FormModal
      title={<DialogTitle icon="pen">{`Edit ${p.name}`}</DialogTitle>}
      wide
      fields={fields}
      initial={{
        name: p.name,
        key: p.key,
        clientId: p.clientId ?? '',
        leadEmployeeId: p.leadEmployeeId ?? '',
        category: p.category,
        startDate: p.startDate ?? '',
        deadline: p.deadline ?? '',
        billable: p.billable ? 'yes' : 'no',
        ratePerHour: p.ratePerHourPaise != null ? String(p.ratePerHourPaise / 100) : '',
        estimatedHours: String(Math.round((p.estimatedMinutes / 60) * 100) / 100),
        gitRepoUrl: p.gitRepoUrl ?? '',
        gitTargetBranch: p.gitTargetBranch,
        boardDepartmentIds: p.boards.map((b) => b.departmentId),
        techStack: p.techStack.join(', '),
        description: p.description ?? '',
      }}
      onSubmit={(v) =>
        save.mutateAsync({
          name: v.name,
          key: v.key && v.key !== p.key ? v.key : undefined,
          clientId: v.clientId,
          leadEmployeeId: v.leadEmployeeId,
          category: v.category,
          startDate: v.startDate,
          deadline: v.deadline,
          billable: v.billable === 'yes',
          // A rate hidden from this viewer comes back null; never send that back as "clear the rate".
          ratePerHourPaise: p.canSeeBilling ? (v.ratePerHour ?? null) : undefined,
          estimatedHours: v.estimatedHours ?? null,
          gitRepoUrl: v.gitRepoUrl || null,
          gitTargetBranch: v.gitTargetBranch,
          boardDepartmentIds: v.boardDepartmentIds ?? [],
          techStack: String(v.techStack ?? '').split(',').map((s: string) => s.trim()).filter(Boolean),
          description: v.description || null,
        })
      }
      onClose={onClose}
    />
  );
}
