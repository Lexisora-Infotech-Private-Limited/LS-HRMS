import { useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { APPLICATION_STAGE_LABELS, APPLICATION_STAGES, JOB_TYPE_LABELS, JOB_TYPES, type JobInput, type JobRow } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef, type FormValues } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal, StatusTag, Tag } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { lookupsFor, peopleApi, peopleKeys, type JobDetail, type RoundRow } from '../api';
import { PromptModal } from '../recruitment';
import { RC_DLG, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '../recruit-ui';
import '../people.css';

type Tab = 'open' | 'closed' | 'masters';

const STATUS_KIND: Record<string, string> = { OPEN: 'open', ON_HOLD: 'hold', DRAFT: 'draft', CLOSED: 'closed' };

export default function JobsPage() {
  const [tab, setTab] = useState<Tab>('open');
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({ queryKey: [...peopleKeys.jobs, tab], queryFn: () => peopleApi.jobs(tab === 'closed' ? 'closed' : 'open'), enabled: tab !== 'masters', placeholderData: (p) => p });
  const c = list.data?.counts;
  const rows = tab !== 'masters' ? list.data?.items : undefined;
  const openings = rows ? rows.reduce((n, r) => n + r.openings, 0) : null;
  const applicants = rows ? rows.reduce((n, r) => n + r.applicants, 0) : null;

  const columns: Column<JobRow>[] = [
    {
      key: 'p',
      header: 'Position',
      render: (r) => (
        <span className="em-person">
          <span className="hra-job-ic" style={{ '--h': hueOf(r.department) } as CSSProperties} aria-hidden="true"><Icon name={r.jobType === 'INTERNSHIP' ? 'graduation' : 'briefcase'} size={18} /></span>
          <span className="em-person-text">
            <b>{r.title}{r.status === 'DRAFT' && <span className="faint hra-draft"> · draft</span>}</b>
            <small>{r.code}</small>
          </span>
        </span>
      ),
    },
    { key: 'd', header: 'Department', render: (r) => <span className="em-dept" style={{ '--h': hueOf(r.department) } as CSSProperties}><i aria-hidden="true" />{r.department}</span> },
    { key: 't', header: 'Type', render: (r) => <span className={`hra-type ${r.jobType === 'INTERNSHIP' ? 't-int' : 't-ft'}`}><Icon name={r.jobType === 'INTERNSHIP' ? 'graduation' : 'briefcase'} size={13} />{r.typeLabel}</span> },
    { key: 'o', header: 'Openings', render: (r) => <span className="hra-num n-open tnum">{r.openings}</span> },
    { key: 'b', header: 'Branch', render: (r) => (r.branch ? <span className="hra-branch"><Icon name="mapPin" size={13} />{r.branch}</span> : <span className="faint">—</span>) },
    { key: 'a', header: 'Applicants', render: (r) => <span className={`hra-num n-app tnum${r.applicants ? '' : ' zero'}`}><Icon name="users" size={13} />{r.applicants}</span> },
    { key: 's', header: 'Status', render: (r) => <span className={`hra-pill k-${STATUS_KIND[r.status] ?? 'other'}`}><i aria-hidden="true" />{r.statusLabel}</span> },
  ];

  return (
    <div data-screen-label="Jobs" className="stack rc-page em-page hra-page" style={{ gap: 18 }}>
      <RcHero
        icon="briefcase"
        title="Jobs"
        sub="Open positions with department, designation, job type and branch masters."
        actions={
          <button className="btn rc-btn-glow" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} />
            Add job
          </button>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={c ? c.open : '—'} label="Open" icon="briefcase" tone="green" on={tab === 'open'} onClick={() => setTab('open')} />
            <RcFigure value={c ? c.closed : '—'} label="Closed" icon="archive" tone="slate" on={tab === 'closed'} onClick={() => setTab('closed')} />
            <RcFigure value={openings ?? '—'} label="Openings in view" icon="userPlus" tone="blue" />
            <RcFigure value={applicants ?? '—'} label="Applicants in view" icon="users" tone="violet" />
          </div>
        }
      />
      <div className="rc-toolbar">
        <RcSeg<Tab>
          label="Jobs view"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'open', label: 'Open', icon: 'briefcase', count: c?.open },
            { value: 'closed', label: 'Closed', icon: 'archive', count: c && c.closed ? c.closed : undefined },
            { value: 'masters', label: 'Masters', icon: 'settings' },
          ]}
        />
        {rows && (
          <span className="rc-count">
            <b className="tnum">{rows.length}</b> {tab} position{rows.length === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {tab === 'masters' ? (
        <JobMasters />
      ) : list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : !list.isLoading && rows && rows.length === 0 ? (
        <RcEmpty icon="briefcase" title={tab === 'closed' ? 'No closed positions yet.' : 'No open positions.'}>
          {tab === 'closed' ? 'Closed jobs will appear here.' : 'Add a job to start hiring.'}
        </RcEmpty>
      ) : (
        <div className={`rc-table em-table hra-table${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={rows} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={(r) => setOpenId(r.id)} mobileCards empty={tab === 'closed' ? 'No closed positions yet.' : 'No open positions. Add a job to start hiring.'} />
        </div>
      )}
      {adding && <JobFormModal onClose={() => setAdding(false)} />}
      {openId && <JobDetailModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** FORMS.job — "Publish job" (or save as draft). */
function JobFormModal({ job, onClose }: { job?: JobDetail; onClose: () => void }) {
  const lk = useQuery({ queryKey: ['lookups', 'people', 'job-form'], queryFn: () => lookupsFor(['departments', 'designations', 'branches', 'managers', 'interviewRounds']) });
  const save = useAction((b: JobInput) => peopleApi.saveJob(job?.id ?? null, b), {
    success: (r) => (job ? 'Job updated' : r.status === 'DRAFT' ? 'Job saved as draft' : `${r.title} published`),
    invalidate: [peopleKeys.jobs, ['lookups']],
  });
  if (lk.isLoading) return null;
  const d = lk.data ?? {};
  const fields: FieldDef[] = [
    { name: 'title', label: 'Position', type: 'text', span: 2, required: true, placeholder: 'React Developer' },
    { name: 'departmentId', label: 'Department', type: 'select', required: true, options: d.departments ?? [] },
    { name: 'jobType', label: 'Job type', type: 'select', required: true, options: JOB_TYPES.map((t) => ({ value: t, label: JOB_TYPE_LABELS[t] })) },
    { name: 'openings', label: 'Openings', type: 'number', required: true },
    { name: 'branchId', label: 'Branch', type: 'select', required: true, options: d.branches ?? [] },
    { name: 'designationId', label: 'Designation', type: 'select', options: d.designations ?? [] },
    { name: 'hiringManagerId', label: 'Hiring manager', type: 'select', options: d.managers ?? [] },
    { name: 'experienceMinYrs', label: 'Experience from (years)', type: 'number' },
    { name: 'experienceMaxYrs', label: 'Experience to (years)', type: 'number' },
    { name: 'roundNames', label: 'Interview rounds (in order)', type: 'multiselect', span: 2, options: d.interviewRounds ?? [] },
    { name: 'description', label: 'Description', type: 'area', placeholder: 'Responsibilities, skills, perks' },
    ...(job ? [] : [{ name: 'draft', label: 'Save as draft (publish later)', type: 'checkbox', span: 2 } as FieldDef]),
  ];
  const initial: FormValues = job
    ? { title: job.title, departmentId: job.departmentId, jobType: job.jobType, openings: job.openings, branchId: job.branchId ?? '', designationId: job.designationId ?? '', hiringManagerId: job.hiringManagerId ?? '', experienceMinYrs: job.experienceMinYrs ?? '', experienceMaxYrs: job.experienceMaxYrs ?? '', roundNames: job.roundNames, description: job.description ?? '' }
    : { jobType: 'FULL_TIME', openings: 1, roundNames: (d.interviewRounds ?? []).filter((r) => /technical 1|hr/i.test(r.label)).map((r) => r.value) };
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="briefcase" sub={job ? job.code : 'Publish a position or save it as a draft'}>{job ? `Edit ${job.title}` : 'Add job'}</RcDlgTitle>}
      fields={fields}
      initial={initial}
      wide
      submitLabel={job ? 'Save changes' : 'Publish job'}
      onClose={onClose}
      onSubmit={async (v) => {
        const { draft, ...rest } = v;
        await save.mutateAsync({ ...(rest as JobInput), openings: Number(rest.openings ?? 1), roundNames: rest.roundNames ?? [], status: job ? (job.status === 'DRAFT' ? 'DRAFT' : 'OPEN') : draft ? 'DRAFT' : 'OPEN' });
      }}
    />
  );
}

function JobDetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: [...peopleKeys.jobs, 'detail', id], queryFn: () => peopleApi.job(id) });
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState(false);
  const status = useAction(({ to, reason }: { to: 'DRAFT' | 'OPEN' | 'ON_HOLD' | 'CLOSED'; reason?: string }) => peopleApi.jobStatus(id, to, reason ?? null), {
    success: (r) => `${r.title} · ${r.statusLabel.toLowerCase()}`,
    invalidate: [peopleKeys.jobs, ['lookups']],
  });
  const j = q.data;
  return (
    <Modal
      className={RC_DLG}
      title={<RcDlgTitle icon={j?.jobType === 'INTERNSHIP' ? 'graduation' : 'briefcase'} sub={j ? `${j.department} · ${j.typeLabel}` : undefined}>{j ? j.title : 'Job'}</RcDlgTitle>}
      wide
      onClose={onClose}
      actions={
        j && (
          <>
            <button className="btn btn-ghost" onClick={() => nav(`/candidates?job=${j.id}`)}>View candidates</button>
            <button className="btn btn-secondary" onClick={() => setEditing(true)}>Edit</button>
            {j.status === 'DRAFT' && <button className="btn btn-primary" onClick={() => status.mutate({ to: 'OPEN' })}>Publish</button>}
            {j.status === 'OPEN' && <button className="btn btn-secondary" onClick={() => status.mutate({ to: 'ON_HOLD' })}>Put on hold</button>}
            {j.status === 'ON_HOLD' && <button className="btn btn-primary" onClick={() => status.mutate({ to: 'OPEN' })}>Reopen</button>}
            {j.status === 'CLOSED' && <button className="btn btn-primary" onClick={() => status.mutate({ to: 'OPEN' })}>Reopen</button>}
            {j.status !== 'CLOSED' && <button className="btn btn-danger" onClick={() => setClosing(true)}>Close job</button>}
          </>
        )
      }
    >
      {q.isLoading || !j ? (
        <Loading />
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="em-code tnum">{j.code}</span>
            <StatusTag status={j.status === 'ON_HOLD' ? 'hold' : j.statusLabel} label={j.statusLabel} />
            <span className="faint" style={{ fontSize: 13 }}>{j.department} · {j.typeLabel} · {j.branch} · {j.openings} opening{j.openings === 1 ? '' : 's'}{j.experienceMinYrs != null ? ` · ${j.experienceMinYrs}–${j.experienceMaxYrs ?? j.experienceMinYrs + 3} yrs` : ''}</span>
          </div>
          <div>
            <div className="kicker" style={{ marginBottom: 6 }}>Pipeline</div>
            <div className="pp-pipeline hra-pipeline">
              {APPLICATION_STAGES.filter((s) => s !== 'WITHDRAWN' || j.pipeline[s]).map((s) => (
                <div key={s} className="pp-pipe-cell">
                  <div className="pp-pipe-n tnum">{j.pipeline[s] ?? 0}</div>
                  <div className="pp-sub">{APPLICATION_STAGE_LABELS[s]}</div>
                </div>
              ))}
            </div>
          </div>
          {j.roundNames.length > 0 && (
            <div className="row" style={{ gap: 6 }}>
              <span className="faint" style={{ fontSize: 13 }}>Interview rounds:</span>
              {j.roundNames.map((r, i) => (
                <Tag key={r} tone="outline">{i + 1}. {r}</Tag>
              ))}
            </div>
          )}
          {j.description ? <div style={{ fontSize: 13.5, whiteSpace: 'pre-wrap' }}>{j.description}</div> : <div className="faint" style={{ fontSize: 13 }}>No description.</div>}
        </div>
      )}
      {editing && j && <JobFormModal job={j} onClose={() => setEditing(false)} />}
      {closing && j && (
        <PromptModal
          title={`Close ${j.title}`}
          label="Reason"
          submitLabel="Close job"
          initial="Position filled"
          onClose={() => setClosing(false)}
          onSubmit={(reason) => status.mutateAsync({ to: 'CLOSED', reason })}
        />
      )}
    </Modal>
  );
}

/** Masters tab: org masters live on /masters (audit G8); interview rounds are managed here. */
function JobMasters() {
  const nav = useNavigate();
  const can = useCan();
  const masters = useQuery({ queryKey: peopleKeys.masters, queryFn: () => peopleApi.masters(), enabled: can('masters.manage') || can('jobs.manage') });
  const rounds = useQuery({ queryKey: peopleKeys.rounds, queryFn: () => peopleApi.rounds() });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<RoundRow | null>(null);
  const create = useAction((b: FormValues) => peopleApi.createRound({ name: String(b.name), defaultDurationMin: Number(b.defaultDurationMin || 60), criteria: String(b.criteria ?? '').split(',').map((s) => s.trim()).filter((s) => s.length > 1) }), {
    success: 'Interview round added',
    invalidate: [peopleKeys.rounds, ['lookups']],
  });
  const deactivate = useAction((id: string) => peopleApi.deactivateRound(id), { success: 'Round removed', invalidate: [peopleKeys.rounds, ['lookups']], onSuccess: () => setRemoving(null) });
  const m = masters.data;
  const block = (title: string, icon: IconName, tone: string, rows: { id: string; name: string; meta?: string }[] | undefined) => (
    <section className={`hra-master t-${tone}`}>
      <header className="hra-master-head">
        <span className="hra-master-ic" aria-hidden="true"><Icon name={icon} size={18} /></span>
        <span className="hra-master-k">{title}</span>
        <b className="hra-master-n tnum">{rows ? `${rows.length}` : '—'}</b>
      </header>
      {/* The scrollbar gets its own space on the right, so it never sits on top of the numbers. */}
      <div className="hra-master-list" style={{ maxHeight: 180, overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable', paddingRight: 8 }}>
        {(rows ?? []).map((r) => (
          <div key={r.id} className="list-row hra-master-row">
            <span className="em-dept" style={{ '--h': hueOf(r.name) } as CSSProperties}><i aria-hidden="true" />{r.name}</span>
            {r.meta && <span className="hra-master-meta tnum" title="Employees">{r.meta}</span>}
          </div>
        ))}
      </div>
    </section>
  );
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="row-between hra-note">
        <span className="faint" style={{ fontSize: 13 }}><Icon name="link" size={14} /> Departments, designations and branches are shared with the employee directory.</span>
        {can('masters.manage') && <button className="btn btn-secondary" onClick={() => nav('/masters')}><Icon name="settings" size={15} /> Manage masters</button>}
      </div>
      <div className="grid-auto hra-masters" style={{ ['--min' as string]: '220px' }}>
        {block('Departments', 'building', 'blue', m?.departments.map((d) => ({ id: d.id, name: d.name, meta: `${d.employees}` })))}
        {block('Designations', 'idCard', 'violet', m?.designations.map((d) => ({ id: d.id, name: d.name, meta: `${d.employees}` })))}
        {block('Branches', 'mapPin', 'teal', m?.branches.map((d) => ({ id: d.id, name: d.name, meta: `${d.employees}` })))}
      </div>
      <div className="row-between hra-sec">
        <div>
          <div className="kicker">Interview rounds</div>
          <div className="faint" style={{ fontSize: 13 }}>Round types used when scheduling interviews, with the scorecard criteria for each.</div>
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> Add round</button>
      </div>
      <div className="rc-table em-table hra-table">
      <DataTable
        mobileCards
        columns={[
          { key: 'n', header: 'Round', render: (r: RoundRow) => <span className="hra-round"><span className="hra-round-ic" aria-hidden="true"><Icon name="calendarCheck" size={15} /></span><b>{r.name}</b></span> },
          { key: 'd', header: 'Duration', render: (r: RoundRow) => <span className="hra-num n-open tnum"><Icon name="clock" size={13} />{r.defaultDurationMin} min</span> },
          { key: 'c', header: 'Scorecard criteria', render: (r: RoundRow) => (r.criteria.length ? <span className="hra-crit">{r.criteria.map((c, i) => <span key={i}>{c.label}</span>)}</span> : <span className="faint">—</span>) },
          { key: 'a', header: '', render: (r: RoundRow) => <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); setRemoving(r); }}>Remove</button> },
        ]}
        rows={rounds.data}
        loading={rounds.isLoading}
        rowKey={(r) => r.id}
        empty="No interview rounds yet."
      />
      </div>
      {adding && (
        <FormModal
          className={RC_DLG}
          title={<RcDlgTitle icon="calendarCheck" sub="Used when scheduling interviews">Add interview round</RcDlgTitle>}
          fields={[
            { name: 'name', label: 'Round name', type: 'text', span: 2, required: true, placeholder: 'System design' },
            { name: 'defaultDurationMin', label: 'Default duration (minutes)', type: 'number' },
            { name: 'criteria', label: 'Scorecard criteria (comma separated)', type: 'text', span: 2, placeholder: 'Problem solving, Architecture, Communication' },
          ]}
          initial={{ defaultDurationMin: 60 }}
          onClose={() => setAdding(false)}
          onSubmit={(v) => create.mutateAsync(v)}
        />
      )}
      {removing && <ConfirmDialog title={`Remove ${removing.name}?`} body="Existing interviews keep their round; it just won't be offered for new ones." confirmLabel="Remove" danger onConfirm={() => deactivate.mutate(removing.id)} onClose={() => setRemoving(null)} busy={deactivate.isPending} />}
    </div>
  );
}
