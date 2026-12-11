import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { WORK_DOC_KINDS, formatDate, istDateKey, type ProjectDocumentRow, type TaskStatusKey } from '@lexisora/shared';
import { download, uploadFile } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FieldInput, FileDrop, FormModal, type FieldDef } from '@/components/form';
import { Icon } from '@/components/icons';
import { useLookups, opts } from '@/components/lookups';
import { DialogTitle, type Health } from '@/components/premium';
import { Empty, Modal, Tag, humanize } from '@/components/ui';
import { workApi, workKeys, type DocInput } from './api';

// The generic premium kit lives in components/premium; re-exported so work pages keep one import.
export { AvatarStack, DialogTitle, Facts, HealthPill, Monogram, Person, PillTabs, Progress, SearchBox, SectionHead, StatTiles, TechChips, WorkHero, hueOf } from '@/components/premium';
export type { Health, StatItem, StatTone } from '@/components/premium';

/** Colour per task status (overview dots and bars, board column accents). */
export const STATUS_COLOR: Record<TaskStatusKey, string> = {
  OPEN: '#64748b',
  ALLOTTED: '#7c3aed',
  WIP: '#2563eb',
  DEV_COMPLETED: '#0891b2',
  QA: '#d97706',
  DONE: '#16a34a',
  CANCELLED: '#b42318',
};

/** Project status + health → pill colour. */
export function projectHealth(status: string, health?: string | null): Health {
  if (status === 'ACTIVE') return health === 'OFF_TRACK' ? 'bad' : health === 'AT_RISK' ? 'warn' : 'good';
  if (status === 'COMPLETED' || status === 'ARCHIVED') return 'done';
  if (status === 'CANCELLED') return 'bad';
  return 'idle';
}


/** Round icon close button for drawers. */
export function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="wk-close" onClick={onClose} aria-label="Close">
      <Icon name="x" size={16} />
    </button>
  );
}

/** Right-side drawer (task detail, archive item, client detail). Closes from its ✕ or Escape, not an outside click (see Modal). */
export function Drawer({ onClose, children, label }: { onClose: () => void; children: ReactNode; label?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="wk-drawer-backdrop">
      <aside className="wk-drawer" role="dialog" aria-modal aria-label={label} onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </aside>
    </div>
  );
}

/** File-type tile for a document row. */
export function FileTile({ name }: { name: string }) {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  const kind = /^(pdf)$/.test(ext) ? 'pdf' : /^(png|jpe?g|gif|webp|svg)$/.test(ext) ? 'img' : /^(xlsx?|csv)$/.test(ext) ? 'xls' : /^(docx?|txt|md|rtf)$/.test(ext) ? 'doc' : /^(zip|rar|7z)$/.test(ext) ? 'zip' : 'file';
  return (
    <span className={`wk-file f-${kind}`} aria-hidden="true">
      <Icon name="fileText" size={17} />
      {ext && ext.length <= 4 && <b>{ext}</b>}
    </span>
  );
}

const sizeLabel = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Documents table with download + optional upload/remove. */
export function DocumentsList({
  docs,
  onUpload,
  onRemove,
  uploadCategory = 'project-docs',
  emptyText = 'No documents yet.',
  removeClientDocs,
}: {
  docs: ProjectDocumentRow[];
  onUpload?: (doc: DocInput) => Promise<unknown>;
  onRemove?: (doc: ProjectDocumentRow) => void;
  uploadCategory?: string;
  emptyText?: string;
  removeClientDocs?: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<string>('REQUIREMENT');
  const [busy, setBusy] = useState(false);
  const { toastError } = useToast();
  async function upload() {
    if (!file || !onUpload) return;
    setBusy(true);
    try {
      const f = await uploadFile(file, uploadCategory);
      await onUpload({ fileId: f.id, title: file.name, kind });
      setFile(null);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      {docs.length === 0 ? (
        emptyText ? <Empty>{emptyText}</Empty> : null
      ) : (
        <div className="wk-docs">
          {docs.map((d) => (
            <div key={d.id} className="wk-doc">
              <FileTile name={d.title} />
              <div className="wk-doc-text">
                <div className="wk-doc-title" title={d.title}>{d.title}</div>
                <div className="wk-doc-meta">
                  <span className="wk-doc-kind">{humanize(d.kind)}</span>
                  <span>{sizeLabel(d.sizeBytes)}</span>
                  <span>{d.uploadedBy ?? 'System'}</span>
                  <span>{formatDate(d.createdAt)}</span>
                  {d.scope === 'CLIENT' && <Tag tone="outline">Client vault</Tag>}
                </div>
              </div>
              <div className="wk-doc-actions">
                <button className="btn btn-soft btn-sm" onClick={() => void download(`/files/${d.fileId}`, d.title).catch(() => undefined)}>
                  <Icon name="download" size={14} />Download
                </button>
                {onRemove && (d.scope !== 'CLIENT' || removeClientDocs) && (
                  <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => onRemove(d)}>
                    <Icon name="trash" size={14} />Remove
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {onUpload && (
        <div className="wk-upload">
          <div className="wk-upload-drop"><FileDrop file={file} onFile={setFile} /></div>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Document type">
            {WORK_DOC_KINDS.map((k) => <option key={k} value={k}>{humanize(k)}</option>)}
          </select>
          <button className="btn btn-primary" disabled={!file || busy} onClick={upload}>
            <Icon name="upload" size={15} />{busy ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      )}
    </div>
  );
}

/** FORMS.project — "Create project" (+ optional extras used by the detail page). */
export function CreateProjectModal({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const lk = useLookups(['clients', 'employees', 'departments']);
  const create = useAction(workApi.createProject, {
    success: (r) => `Project created · ${r.key}`,
    invalidate: [workKeys.projects, ['lookups']],
    onSuccess: (r) => nav(`/projects/${r.id}`),
  });
  const depts = opts(lk.data, 'departments');
  const defaultBoards = depts.filter((d) => ['Development', 'QA', 'Design'].includes(d.label)).map((d) => d.value);
  const fields: FieldDef[] = [
    { name: 'name', label: 'Project name', type: 'text', span: 2, required: true },
    { name: 'clientId', label: 'Client', type: 'select', options: opts(lk.data, 'clients'), required: true },
    { name: 'leadEmployeeId', label: 'Project lead', type: 'select', options: opts(lk.data, 'employees'), required: true },
    { name: 'startDate', label: 'Start', type: 'date', required: true },
    { name: 'deadline', label: 'Deadline', type: 'date', required: true },
    { name: 'billable', label: 'Billable', type: 'select', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], required: true },
    { name: 'gitRepoUrl', label: 'Git repository', type: 'text', placeholder: 'https://gitlab.com/lexisora/project' },
    { name: 'documentFileId', label: 'Requirement documents', type: 'file', span: 2, category: 'project-docs' },
    { name: 'key', label: 'Task key', type: 'text', placeholder: 'e.g. AT', hint: 'Prefix for task ids (AT-101). Leave blank to use the suggestion.' },
    { name: 'category', label: 'Category', type: 'select', options: [{ value: 'WEB', label: 'Web' }, { value: 'MOBILE', label: 'Mobile' }, { value: 'INTERNAL', label: 'Internal' }, { value: 'OTHER', label: 'Other' }], required: true },
    { name: 'estimatedHours', label: 'Estimated hours', type: 'number' },
    { name: 'ratePerHour', label: 'Rate per hour (₹)', type: 'money', hint: 'Blank uses the client default rate', showIf: (v) => v.billable === 'yes' },
    { name: 'boardDepartmentIds', label: 'Team boards', type: 'multiselect', span: 2, options: depts },
    { name: 'techStack', label: 'Tech stack', type: 'text', placeholder: 'React, Node', span: 2 },
    { name: 'modules', label: 'Modules', type: 'text', placeholder: 'Billing, Auth, Reports', span: 2 },
  ];
  if (lk.isLoading) return null;
  const split = (s: unknown) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return (
    <FormModal
      title={<DialogTitle icon="folder">Create project</DialogTitle>}
      submitLabel="Create"
      wide
      fields={fields}
      initial={{ billable: 'yes', category: 'WEB', boardDepartmentIds: defaultBoards }}
      onSubmit={(v) => {
        return create.mutateAsync({
          name: v.name,
          key: v.key || undefined,
          clientId: v.clientId,
          leadEmployeeId: v.leadEmployeeId,
          startDate: v.startDate,
          deadline: v.deadline,
          billable: v.billable === 'yes',
          gitRepoUrl: v.gitRepoUrl || null,
          documentFileIds: v.documentFileId ? [v.documentFileId] : [],
          category: v.category,
          estimatedHours: v.estimatedHours ?? null,
          ratePerHourPaise: v.billable === 'yes' ? (v.ratePerHour ?? null) : null,
          boardDepartmentIds: v.boardDepartmentIds ?? [],
          techStack: split(v.techStack),
          modules: split(v.modules),
          status: 'ACTIVE',
        });
      }}
      onClose={onClose}
    />
  );
}

/** The Internal project (tasks outside any client project) comes in the projects lookup as "… · INT". */
export const INTERNAL_PROJECT_LABEL = 'Internal · general tasks (no project)';
export const isInternalProjectOption = (label: string) => /· INT$/.test(label);

type NewTask = { title: string; projectId: string; departmentId: string; moduleName: string | null; assigneeEmployeeId: string | null; estimatedHours: number; dueDate: string | null };

/** Create, then (optionally) move to In progress — the board move that starts the desktop tracker on it. */
async function createAndStart(a: NewTask & { start: boolean }) {
  const { start, ...body } = a;
  const r = await workApi.createTask(body);
  if (!start) return { ...r, started: false, startError: null as string | null };
  try {
    await workApi.moveTask(r.id, { toStatus: 'WIP' });
    return { ...r, started: true, startError: null };
  } catch (e) {
    return { ...r, started: false, startError: (e as Error).message || 'could not start it' };
  }
}

/**
 * FORMS.task — "Add task": title, module, assignee (blank = Open), estimate, due date.
 * On a board the project and board come from the board being viewed; the key (AT-112) comes from the API.
 * With `pickBoard` (the button everyone gets, even someone on no project yet) the popup picks the project
 * and team board itself — the Internal project's own-department board by default — and the task is theirs.
 * Only board members can be assigned (the lead may pick anyone on the board; others only themselves).
 * "Start working on it now" moves the new task to In progress, which starts the desktop tracker on it.
 */
export function AddTaskModal({
  projectId: boardProjectId,
  departmentId: boardDepartmentId,
  members,
  me,
  canAssignOthers,
  pickBoard = false,
  onClose,
}: {
  projectId: string;
  departmentId: string;
  members: { employeeId: string; name: string; isLead: boolean }[];
  me: string | null;
  canAssignOthers: boolean;
  /** Choose the project + team board inside the popup (default: Internal, own department); assignee = me. */
  pickBoard?: boolean;
  onClose: () => void;
}) {
  const lk = useLookups(['projects']);
  const projectOpts = pickBoard ? opts(lk.data, 'projects').map((p) => (isInternalProjectOption(p.label) ? { ...p, label: INTERNAL_PROJECT_LABEL } : p)) : [];
  const [pickedProject, setPickedProject] = useState(boardProjectId);
  const projectId = pickBoard ? pickedProject || projectOpts.find((p) => isInternalProjectOption(p.label))?.value || projectOpts[0]?.value || '' : boardProjectId;
  const boardsQ = useQuery({ queryKey: workKeys.boards(projectId), queryFn: () => workApi.projectBoards(projectId), enabled: pickBoard && !!projectId });
  const openBoards = (boardsQ.data ?? []).filter((b) => !b.locked);
  const [pickedBoard, setPickedBoard] = useState(boardDepartmentId);
  const departmentId = pickBoard ? (openBoards.some((b) => b.departmentId === pickedBoard) ? pickedBoard : (openBoards[0]?.departmentId ?? '')) : boardDepartmentId;

  const projectQ = useQuery({ queryKey: workKeys.project(projectId), queryFn: () => workApi.project(projectId), enabled: !!projectId });
  const modules = (projectQ.data?.modules ?? []).filter((m) => !m.isArchived).map((m) => ({ value: m.name, label: m.name }));
  const assignees = pickBoard
    ? me ? [{ value: me, label: 'Me' }] : []
    : (canAssignOthers ? members : members.filter((m) => m.employeeId === me)).map((m) => ({ value: m.employeeId, label: m.name }));
  // A member adding a task for themselves gets it pre-assigned, so it lands on their tracker straight away.
  const selfOnly = (pickBoard || !canAssignOthers) && assignees.length === 1 ? assignees[0]!.value : '';
  const [v, setV] = useState<Record<string, string>>({ title: '', moduleName: '', assigneeEmployeeId: selfOnly, estimatedHours: '', dueDate: '' });
  const [start, setStart] = useState(pickBoard);
  const [err, setErr] = useState<string | null>(null);
  const mine = !!me && v.assigneeEmployeeId === me;
  const add = useAction(createAndStart, {
    success: (r) =>
      [`Task added · ${r.key}`, r.warning, r.started ? 'started · your desktop tracker is timing it' : r.startError ? `not started: ${r.startError}` : null].filter(Boolean).join(' · '),
    invalidate: [['work'], workKeys.projects],
    onSuccess: () => onClose(),
  });
  const set = (k: string) => (x: string) => setV((s) => ({ ...s, [k]: x }));
  // Enter submits the form directly (the button's disabled state doesn't cover it): one save at a time,
  // so a double Enter can't create the task twice. A ref, as two key presses can land before a re-render.
  const saving = useRef(false);
  function submit() {
    if (saving.current || add.isPending) return;
    if (!projectId || !departmentId) return setErr(pickBoard && projectId && !boardsQ.isLoading ? 'You can’t add tasks on this project’s boards · pick another project' : 'Pick a project and team board');
    if (v.title.trim().length < 2) return setErr('Title is required');
    const raw = (v.estimatedHours ?? '').trim().replace(/h$/i, '');
    const est = Number(raw);
    if (!raw || !Number.isFinite(est) || est <= 0) return setErr('Estimate is required and must be more than 0 hours');
    if (est > 16) return setErr('Estimate cannot be more than 16 hours — split the task');
    if (v.dueDate && v.dueDate < istDateKey(new Date())) return setErr('Due date cannot be in the past');
    setErr(null);
    saving.current = true;
    add.mutate(
      {
        title: v.title.trim(),
        projectId,
        departmentId,
        moduleName: v.moduleName || null,
        assigneeEmployeeId: v.assigneeEmployeeId || null,
        estimatedHours: est,
        dueDate: v.dueDate || null,
        start: start && mine,
      },
      { onSettled: () => { saving.current = false; } },
    );
  }
  const f = (name: string, label: string, type: FieldDef['type'], extra: Partial<FieldDef> = {}) => (
    <div className={`field${extra.span === 2 ? ' span-2' : ''}`}>
      <label htmlFor={`f-${name}`}>{label}</label>
      <FieldInput f={{ name, label, type, ...extra }} value={v[name]} onChange={set(name)} />
    </div>
  );
  return (
    <Modal
      title={<DialogTitle icon="kanban">Add task</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={add.isPending} onClick={submit}><Icon name="plus" size={15} />{add.isPending ? 'Saving…' : 'Add task'}</button>
        </>
      }
    >
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {f('title', 'Title', 'text', { span: 2, required: true })}
        {pickBoard && (
          <>
            <div className="field">
              <label htmlFor="f-pick-project">Project</label>
              <FieldInput
                f={{ name: 'pick-project', label: 'Project', type: 'select', options: projectOpts, placeholder: lk.isLoading ? 'Loading…' : 'Pick a project' }}
                value={projectId}
                onChange={(x) => { setPickedProject(x); setPickedBoard(''); setV((s) => ({ ...s, moduleName: '' })); }}
              />
            </div>
            <div className="field">
              <label htmlFor="f-pick-board">Team board</label>
              <FieldInput
                f={{ name: 'pick-board', label: 'Team board', type: 'select', options: openBoards.map((b) => ({ value: b.departmentId, label: b.name })), placeholder: boardsQ.isLoading ? 'Loading…' : openBoards.length ? 'Pick a board' : 'No board you can add to' }}
                value={departmentId}
                onChange={setPickedBoard}
              />
            </div>
          </>
        )}
        {f('moduleName', 'Module', 'select', { options: modules, placeholder: 'No module' })}
        {f('assigneeEmployeeId', 'Assignee', 'select', { options: assignees, placeholder: 'Unassigned (Open)' })}
        {f('estimatedHours', 'Estimate (hours)', 'text', { placeholder: 'e.g. 8 or 1.5 (max 16)', required: true })}
        {f('dueDate', 'Due date', 'date', { min: istDateKey(new Date()) })}
        {mine && (
          <label className="span-2 row" style={{ gap: 8, alignItems: 'center', fontSize: 13.5 }}>
            <input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} />
            <span>Start working on it now <span className="faint">· moves it to In progress and your desktop tracker starts timing it</span></span>
          </label>
        )}
        <button type="submit" hidden />
      </form>
      {err && <div className="field-error" role="alert">{err}</div>}
    </Modal>
  );
}
