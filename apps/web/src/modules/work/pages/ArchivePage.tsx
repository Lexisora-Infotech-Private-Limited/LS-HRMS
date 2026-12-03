import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ARCHIVE_ACCESS, ARCHIVE_ACCESS_LABELS, TASK_STATUS_LABELS, formatDate, type ArchiveRow, type ProjectDocumentRow, type TaskStatusKey } from '@lexisora/shared';
import { download } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { Icon } from '@/components/icons';
import { DataTable, Pager, type Column } from '@/components/table';
import { ConfirmDialog, Empty, ErrorBlock, Loading, Modal, humanize } from '@/components/ui';
import { hours, workApi, workKeys } from '../api';
import { CloseButton, DialogTitle, DocumentsList, Drawer, FileTile, Monogram, Person, PillTabs, SearchBox, TechChips, WorkHero } from '../components';
import '../work.css';

type Tab = 'all' | 'web' | 'mobile' | 'internal';

export default function ArchivePage() {
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const setOpenId = (id: string | null) => setParams(id ? { open: id } : {}, { replace: true });
  const [archiving, setArchiving] = useState(false);
  const list = useQuery({ queryKey: [...workKeys.archive, tab, q, page], queryFn: () => workApi.archive({ tab, q: q || undefined, page, pageSize: 25 }) });
  const c = list.data?.counts;
  const columns: Column<ArchiveRow>[] = [
    {
      key: 'p',
      header: 'Project',
      render: (r) => (
        <div className="wk-proj">
          <Monogram text={r.key} seed={r.key} />
          <div className="wk-proj-text">
            <div className="wk-proj-name">{r.name}</div>
            <div className="wk-proj-meta"><span className="wk-key">{r.key}</span></div>
          </div>
        </div>
      ),
    },
    { key: 'c', header: 'Client', render: (r) => <span className="wk-client"><Icon name="briefcase" size={14} />{r.clientName}</span> },
    { key: 'cl', header: 'Closed', render: (r) => <span className="wk-client"><Icon name="calendarCheck" size={14} />{r.closedLabel}</span> },
    { key: 'd', header: 'Documents', render: (r) => <span className="wk-docs-count"><Icon name="fileText" size={14} />{`${r.documents} file${r.documents === 1 ? '' : 's'}`}</span> },
    { key: 't', header: 'Tech', render: (r) => (r.techStack.length ? <TechChips items={r.techStack} /> : '—') },
    {
      key: 'a',
      header: 'Access',
      render: (r) => (
        <span className={`wk-access${r.archiveAccess === 'ALL_DEVELOPERS' ? ' is-open' : ''}`}>
          <Icon name={r.archiveAccess === 'ALL_DEVELOPERS' ? 'users' : 'lock'} size={13} />
          {ARCHIVE_ACCESS_LABELS[r.archiveAccess as keyof typeof ARCHIVE_ACCESS_LABELS] ?? humanize(r.archiveAccess)}
        </span>
      ),
    },
    { key: 'go', header: '', width: '40px', render: () => <span className="wk-row-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span> },
  ];
  return (
    <div data-screen-label="Project archive & client vault" className="stack wk-page" style={{ gap: 20 }}>
      <WorkHero
        icon="archive"
        title="Project archive & client vault"
        sub="Completed projects with original requirements, assets and scope documents, searchable for future reference."
        actions={
          list.data?.canManage ? (
            <button className="btn btn-primary" onClick={() => setArchiving(true)}>
              <Icon name="archive" size={15} />Archive project
            </button>
          ) : undefined
        }
      />
      <div className="pcard wk-list-card">
        <div className="wk-filterbar">
          <PillTabs<Tab>
            label="Archive category"
            value={tab}
            onChange={(t) => { setTab(t); setPage(1); }}
            tabs={[
              { value: 'all', label: 'All', icon: 'grid', count: c?.all },
              { value: 'web', label: 'Web', icon: 'globe', count: c?.web },
              { value: 'mobile', label: 'Mobile', icon: 'phone', count: c?.mobile },
              { value: 'internal', label: 'Internal', icon: 'building', count: c?.internal },
            ]}
          />
          <SearchBox placeholder="Search project, client, tech or document" value={q} onChange={(v) => { setQ(v); setPage(1); }} />
        </div>
        {list.error ? (
          <ErrorBlock error={list.error} retry={() => void list.refetch()} />
        ) : (
          <div className={`ptable wk-ptable${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
            <DataTable columns={columns} rows={list.data?.items} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={(r) => setOpenId(r.id)} empty="No archived projects match." />
          </div>
        )}
        {list.data && <div className="wk-list-foot"><Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /></div>}
      </div>
      {openId && <ArchiveDrawer id={openId} onClose={() => setOpenId(null)} />}
      {archiving && list.data && <ArchiveDialog options={list.data.archivable} onClose={() => setArchiving(false)} />}
    </div>
  );
}

function ArchiveDialog({ options, onClose }: { options: { value: string; label: string }[]; onClose: () => void }) {
  const [id, setId] = useState(options[0]?.value ?? '');
  const archive = useAction(() => workApi.archiveProject(id), { success: (r) => (r as { message?: string }).message ?? 'Project archived', invalidate: [workKeys.archive, workKeys.projects], onSuccess: onClose });
  return (
    <Modal
      title={<DialogTitle icon="archive">Archive project</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!id || archive.isPending} onClick={() => archive.mutate(undefined)}><Icon name="archive" size={15} />Archive</button>
        </>
      }
    >
      {options.length ? (
        <div className="stack" style={{ gap: 12 }}>
          <div className="field">
            <label htmlFor="arch-p">Completed project</label>
            <select id="arch-p" className="input" value={id} onChange={(e) => setId(e.target.value)}>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div className="wk-hint"><Icon name="lock" size={14} /><span>The project becomes read-only. Its documents keep the project’s current vault access (Leads only unless someone changed it); you can change it on the archive page any time.</span></div>
        </div>
      ) : (
        <Empty>No completed projects to archive. Mark a project completed from its detail page first.</Empty>
      )}
    </Modal>
  );
}

function ArchiveDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: workKeys.archiveItem(id), queryFn: () => workApi.archiveItem(id) });
  const { toastError } = useToast();
  const [restore, setRestore] = useState(false);
  const inv = [workKeys.archiveItem(id), workKeys.archive];
  const access = useAction((a: string) => workApi.setArchiveAccess(id, a), { success: 'Archive access updated', invalidate: inv });
  const addDoc = useAction((d: { fileId: string; title?: string; kind: string }) => workApi.addArchiveDoc(id, d), { success: 'Document added to the archive', invalidate: inv });
  const unarchive = useAction(() => workApi.unarchiveProject(id), { success: 'Project restored to Completed', invalidate: [...inv, workKeys.projects], onSuccess: onClose });
  const d = q.data;
  const dl = (doc: ProjectDocumentRow) => void download(`/archive/${id}/documents/${doc.id}/download`, doc.title).catch(toastError);
  return (
    <Drawer onClose={onClose} label="Archived project">
      {q.isLoading ? (
        <Loading />
      ) : q.error || !d ? (
        <ErrorBlock error={q.error} />
      ) : (
        <>
          <div className="wk-drawer-head">
            <Monogram text={d.key} seed={d.key} size={46} />
            <div className="wk-drawer-head-main">
              <div className="wk-drawer-kicker">
                <span className="wk-key">{d.key}</span>
                <span>{d.clientName}</span>
                <span className="wk-dotsep" />
                <span>closed {d.closedLabel}</span>
              </div>
              <h3 className="wk-drawer-title">{d.name}</h3>
            </div>
            <CloseButton onClose={onClose} />
          </div>
          {d.description && <p className="wk-desc">{d.description}</p>}
          <div className="wk-kv wk-kv-premium">
            <span><Icon name="user" size={14} />Project lead</span><span><Person name={d.leadName} size={24} /></span>
            <span><Icon name="tag" size={14} />Category</span><span>{humanize(d.category)}</span>
            <span><Icon name="code" size={14} />Tech</span><span>{d.techStack.length ? <TechChips items={d.techStack} /> : '—'}</span>
            <span><Icon name="clock" size={14} />Estimated vs logged</span><span className="tnum">{hours(d.estimatedMinutes, '0h')} / {hours(d.loggedMinutes, '0h')}</span>
            <span><Icon name="calendarCheck" size={14} />Closed</span><span>{d.closedAt ? formatDate(d.closedAt) : d.closedLabel}</span>
            <span><Icon name="layers" size={14} />Modules</span><span>{d.modules.length ? <TechChips items={d.modules} /> : '—'}</span>
            <span><Icon name="users" size={14} />Team</span><span>{d.members.map((m) => `${m.name} (${m.role === 'MEMBER' ? 'Development' : humanize(m.role)})`).join(', ') || '—'}</span>
            <span><Icon name="listChecks" size={14} />Tasks</span><span>{Object.entries(d.tasksByStatus).map(([s, n]) => `${TASK_STATUS_LABELS[s as TaskStatusKey] ?? s} ${n}`).join(' · ') || '—'}</span>
            <span><Icon name="lock" size={14} />Access</span>
            {d.canManage ? (
              <select className="input" value={d.archiveAccess} onChange={(e) => access.mutate(e.target.value)}>
                {ARCHIVE_ACCESS.map((a) => <option key={a} value={a}>{ARCHIVE_ACCESS_LABELS[a]}</option>)}
              </select>
            ) : (
              <span>{ARCHIVE_ACCESS_LABELS[d.archiveAccess as keyof typeof ARCHIVE_ACCESS_LABELS]}</span>
            )}
          </div>
          <div className="wk-dsec">
            <div className="wk-section-title"><Icon name="fileText" size={14} />Project documents · {d.projectDocuments.length}</div>
            <DocList docs={d.projectDocuments} onDownload={dl} />
            {d.canManage && (
              <div className="wk-dsec-upload">
                <DocumentsList docs={[]} emptyText="" onUpload={(x) => addDoc.mutateAsync(x)} />
              </div>
            )}
          </div>
          {/* Client vault files only come back for people who may open them (CLIENT_VAULT_PERMS); hide the empty section. */}
          {d.clientDocuments.length > 0 && (
            <div className="wk-dsec">
              <div className="wk-section-title"><Icon name="lock" size={14} />Client vault · {d.clientDocuments.length}</div>
              <DocList docs={d.clientDocuments} onDownload={dl} />
            </div>
          )}
          {d.canManage && (
            <div className="wk-drawer-foot">
              <button className="btn btn-secondary" onClick={() => setRestore(true)}><Icon name="rotate" size={15} />Restore to Completed</button>
            </div>
          )}
          {restore && <ConfirmDialog title={<DialogTitle icon="rotate">{`Restore ${d.name}?`}</DialogTitle>} body="The project leaves the archive and becomes editable again." onClose={() => setRestore(false)} onConfirm={() => unarchive.mutate(undefined)} />}
        </>
      )}
    </Drawer>
  );
}

function DocList({ docs, onDownload }: { docs: ProjectDocumentRow[]; onDownload: (d: ProjectDocumentRow) => void }) {
  if (!docs.length) return <div className="wk-docs-empty"><Icon name="fileText" size={16} />No documents.</div>;
  return (
    <div className="wk-docs">
      {docs.map((doc) => (
        <div key={doc.id} className="wk-doc">
          <FileTile name={doc.title} />
          <div className="wk-doc-text">
            <div className="wk-doc-title" title={doc.title}>{doc.title}</div>
            <div className="wk-doc-meta"><span className="wk-doc-kind">{humanize(doc.kind)}</span><span>{formatDate(doc.createdAt)}</span></div>
          </div>
          <div className="wk-doc-actions">
            <button className="btn btn-soft btn-sm" onClick={() => onDownload(doc)}><Icon name="download" size={14} />Download</button>
          </div>
        </div>
      ))}
    </div>
  );
}
