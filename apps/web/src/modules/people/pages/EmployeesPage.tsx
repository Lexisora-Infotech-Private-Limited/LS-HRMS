import { useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_DELETED_ERASE_DAYS, EMPLOYEE_TABS, formatDate, type EmployeeRow, type ImportPreview } from '@lexisora/shared';
import { download } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FileDrop } from '@/components/form';
import { DataTable, Pager, type Column } from '@/components/table';
import { Avatar, ConfirmDialog, ErrorBlock, Modal, Tag } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { hueOf, SearchBox } from '@/components/premium';
import { peopleApi, peopleKeys } from '../api';
import { EmployeeFormModal, WORK_MODE_SHORT } from '../components';
import { RcAvatar, RcEmpty, RcFigure, RcHero, type RcTone } from '../recruit-ui';
import '../people.css';

type Tab = (typeof EMPLOYEE_TABS)[number];
const TAB_LABELS: Record<Tab, string> = { all: 'All', full_time: 'Full-time', interns: 'Interns', notice: 'Notice period', exited: 'Exited', deleted: 'Deleted' };
const TAB_ICONS: Record<Tab, IconName> = { all: 'users', full_time: 'briefcase', interns: 'graduation', notice: 'hourglass', exited: 'logout', deleted: 'trash' };
const TAB_TONES: Record<Tab, RcTone> = { all: 'blue', full_time: 'teal', interns: 'violet', notice: 'amber', exited: 'slate', deleted: 'red' };
const MODE_ICON: Record<string, IconName> = { OFFICE: 'building', REMOTE: 'globe', HYBRID: 'laptop' };

/** Colour family for the status pill. */
function statusKind(r: EmployeeRow): 'active' | 'intern' | 'notice' | 'exited' | 'deleted' | 'other' {
  if (r.deletedAt) return 'deleted';
  if (r.status === 'EXITED') return 'exited';
  if (r.status === 'NOTICE_PERIOD') return 'notice';
  if (r.employmentType === 'INTERN' || r.status === 'INTERN') return 'intern';
  if (r.status === 'ACTIVE') return 'active';
  return 'other';
}

export default function EmployeesPage() {
  const nav = useNavigate();
  const can = useCan();
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const list = useQuery({ queryKey: [...peopleKeys.employees, tab, q, page], queryFn: () => peopleApi.employees({ tab, q: q || undefined, page, pageSize: 25 }), placeholderData: (p) => p });
  const c = list.data?.counts;
  const manage = can('employees.manage');
  const visibleTabs = EMPLOYEE_TABS.filter((t) => t !== 'deleted' || manage);

  const restore = useAction((r: EmployeeRow) => peopleApi.restoreEmployee(r.id), {
    success: (_res, r) => `${r.fullName} restored`,
    invalidate: [peopleKeys.employees, ['lookups']],
  });
  const [erasing, setErasing] = useState<EmployeeRow | null>(null);
  const erase = useAction((r: EmployeeRow) => peopleApi.eraseEmployee(r.id), {
    success: (res, r) => (res.mode === 'REMOVED' ? `${r.fullName} erased for good` : `${r.fullName} erased · personal data wiped, payslip and attendance history kept`),
    invalidate: [peopleKeys.employees, ['lookups']],
    onSuccess: () => setErasing(null),
  });
  const columns: Column<EmployeeRow>[] = [
    {
      key: 'n',
      header: 'Employee',
      render: (r) => (
        <span className="em-person">
          {r.photoFileId ? <Avatar name={r.fullName} photoFileId={r.photoFileId} size={38} employeeId={r.id} /> : <RcAvatar name={r.fullName} size={38} />}
          <span className="em-person-text">
            <b>{r.fullName}</b>
            <small>{r.officialEmail}</small>
          </span>
        </span>
      ),
    },
    { key: 'c', header: 'Emp ID', render: (r) => <span className="em-code tnum">{r.empCode}</span> },
    {
      key: 'd',
      header: 'Department',
      render: (r) => (r.department ? <span className="em-dept" style={{ '--h': hueOf(r.department) } as CSSProperties}><i aria-hidden="true" />{r.department}</span> : <span className="faint">—</span>),
    },
    { key: 'g', header: 'Designation', render: (r) => (r.designation ? <span className="em-desig">{r.designation}</span> : <span className="faint">—</span>) },
    {
      key: 'w',
      header: 'Work mode',
      render: (r) => (
        <span className={`em-mode m-${r.workMode.toLowerCase()}`}>
          <Icon name={MODE_ICON[r.workMode] ?? 'building'} size={13} />
          {WORK_MODE_SHORT[r.workMode] ?? r.workMode}
        </span>
      ),
    },
    {
      key: 'm',
      header: 'Manager',
      render: (r) => (r.manager ? <span className="em-mgr"><RcAvatar name={r.manager} size={26} />{r.manager}</span> : <span className="faint">—</span>),
    },
    { key: 's', header: 'Status', render: (r) => <span className={`em-status s-${statusKind(r)}`}><i aria-hidden="true" />{r.statusLabel}</span> },
    ...(tab === 'deleted'
      ? [
          {
            key: 'why',
            header: 'Deleted',
            render: (r: EmployeeRow) => (
              <span style={{ fontSize: 12.5 }}>
                {r.deletedAt ? formatDate(r.deletedAt) : ''}{r.deletedByName ? ` · ${r.deletedByName}` : ''}
                {r.deleteReason ? <div className="faint">{r.deleteReason}</div> : null}
                {r.eraseOn ? <div style={{ color: 'var(--color-danger)' }}>Auto-erase on {formatDate(r.eraseOn)}</div> : null}
              </span>
            ),
          },
          {
            key: 'restore',
            header: '',
            render: (r: EmployeeRow) => (
              <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                <button className="btn btn-secondary btn-sm" disabled={restore.isPending} onClick={(e) => { e.stopPropagation(); restore.mutate(r); }}>
                  Restore
                </button>
                <button className="btn btn-danger btn-sm" disabled={erase.isPending} onClick={(e) => { e.stopPropagation(); setErasing(r); }}>
                  Erase
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <div data-screen-label="Employees" className="stack rc-page em-page" style={{ gap: 18 }}>
      <RcHero
        icon="users"
        title="Employees"
        sub="Directory of all staff and interns. Open a row for profile, documents, assets and compensation."
        actions={
          <>
            {can('masters.manage') && (
              <button className="btn rc-btn-ghost" onClick={() => nav('/masters')}>
                <Icon name="settings" size={16} />
                Masters
              </button>
            )}
            <button className="btn rc-btn-ghost" onClick={() => void download(`/employees/export?tab=${tab}${q ? `&q=${encodeURIComponent(q)}` : ''}`, 'employees.csv')}>
              <Icon name="download" size={16} />
              Export
            </button>
            {manage && (
              <button className="btn rc-btn-ghost" onClick={() => setImporting(true)}>
                <Icon name="upload" size={16} />
                Bulk import (Excel)
              </button>
            )}
            {manage && (
              <button className="btn rc-btn-glow" onClick={() => setAdding(true)}>
                <Icon name="userPlus" size={16} />
                Add employee
              </button>
            )}
          </>
        }
        aside={
          <div className="rc-figs">
            {visibleTabs.map((t) => (
              <RcFigure
                key={t}
                value={c ? c[t] : '—'}
                label={TAB_LABELS[t]}
                icon={TAB_ICONS[t]}
                tone={TAB_TONES[t]}
                on={tab === t}
                onClick={() => {
                  setTab(t);
                  setPage(1);
                }}
              />
            ))}
          </div>
        }
      />
      <div className="rc-toolbar">
        <SearchBox
          value={q}
          onChange={(v) => {
            setQ(v);
            setPage(1);
          }}
          placeholder="Search name, Emp ID or email"
        />
        {list.data && (
          <span className="rc-count">
            <b className="tnum">{list.data.total}</b> {tab === 'all' ? '' : `${TAB_LABELS[tab].toLowerCase()} `}
            {list.data.total === 1 ? 'person' : 'people'}
          </span>
        )}
      </div>
      {tab === 'deleted' && manage && <AutoEraseBar />}
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : !list.isLoading && list.data && list.data.items.length === 0 ? (
        <RcEmpty icon={q ? 'search' : 'users'} title={q ? `No one matches “${q}”` : 'No employees in this tab'}>
          {q ? 'Try a different name, Emp ID or email.' : 'People in this group will appear here.'}
        </RcEmpty>
      ) : (
        <div className={`rc-table em-table${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={list.data?.items} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={(r) => nav(`/employees/${r.id}`)} mobileCards />
        </div>
      )}
      {list.data && <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}
      {adding && <EmployeeFormModal onClose={() => setAdding(false)} />}
      {importing && <ImportModal onClose={() => setImporting(false)} />}
      {erasing && (
        <ConfirmDialog
          title={`Erase ${erasing.fullName} for good?`}
          body={
            <div className="stack" style={{ gap: 8 }}>
              <div>This can't be undone. The record leaves the Deleted tab and can't be restored. Emp ID {erasing.empCode} and {erasing.officialEmail} become free to use again.</div>
              <div className="faint">If payslips, attendance or other history point at this person, that history is kept under "Erased employee" and only the personal data (name, contact, ID numbers, bank details, documents) is wiped.</div>
            </div>
          }
          confirmLabel={erase.isPending ? 'Erasing…' : 'Erase for good'}
          danger
          busy={erase.isPending}
          onConfirm={() => erase.mutate(erasing)}
          onClose={() => setErasing(null)}
        />
      )}
    </div>
  );
}

/** Deleted tab: deleted records are erased automatically N days after delete (N set here, or off). */
function AutoEraseBar() {
  const q = useQuery({ queryKey: [...peopleKeys.employees, 'erase-retention'], queryFn: peopleApi.deletedRetention });
  const saved = q.data?.autoEraseDays ?? null;
  const [on, setOn] = useState<boolean | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const curOn = on ?? saved !== null;
  const curDays = days ?? String(saved ?? DEFAULT_DELETED_ERASE_DAYS);
  const n = Number(curDays);
  const valid = !curOn || (Number.isInteger(n) && n >= 1 && n <= 3650);
  const next = curOn ? n : null;
  const dirty = q.data !== undefined && next !== saved;
  const save = useAction(() => peopleApi.setDeletedRetention({ autoEraseDays: next }), {
    success: next ? `Deleted records are now erased ${next} day${next === 1 ? '' : 's'} after delete` : 'Auto-erase turned off',
    invalidate: [peopleKeys.employees],
    onSuccess: () => {
      setOn(null);
      setDays(null);
    },
  });
  if (!q.data) return null;
  return (
    <div className="note row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
      <label className="radio" style={{ margin: 0 }}>
        <input type="checkbox" checked={curOn} onChange={(e) => setOn(e.target.checked)} />
        <span className="dot" style={{ borderRadius: 3 }} />
        Erase deleted records automatically
      </label>
      {curOn && (
        <span className="row" style={{ gap: 6, alignItems: 'center' }}>
          after
          <input className="input" type="number" min={1} max={3650} style={{ width: 80 }} value={curDays} onChange={(e) => setDays(e.target.value)} />
          days
        </span>
      )}
      <span className="faint" style={{ fontSize: 12.5 }}>{curOn ? 'Checked every night at 02:45. Restore a record before then to keep it.' : 'Records stay here until someone restores or erases them.'}</span>
      {dirty && (
        <button className="btn btn-primary btn-sm" disabled={!valid || save.isPending} onClick={() => save.mutate(undefined)}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
      )}
      {!valid && <span style={{ color: 'var(--color-danger)', fontSize: 12.5 }}>Enter 1 to 3650 days</span>}
    </div>
  );
}

/** Bulk import: upload the filled Excel template → check every row (S.No shown beside any problem) → import the valid rows. */
function ImportModal({ onClose }: { onClose: () => void }) {
  const { toastError } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [sendInvites, setSendInvites] = useState(true);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const commit = useAction(() => peopleApi.commitImport(preview!.id, { sendInvites, createMissingMasters: createMissing }), {
    success: (r) => `${r.importedRows} row${r.importedRows === 1 ? '' : 's'} imported`,
    invalidate: [peopleKeys.employees, ['lookups']],
    onSuccess: (r) => (r.errors.length ? setPreview(r) : onClose()),
  });

  async function validate() {
    if (!file) return;
    setBusy(true);
    try {
      setPreview(await peopleApi.validateImport(file, createMissing));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  const done = preview?.status === 'DONE';
  return (
    <Modal
      title="Import employees in bulk"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-ghost" onClick={() => void download('/employees/import/template.xlsx', 'employee-import-template.xlsx')}>Download Excel template</button>
          {preview && preview.errors.length > 0 && <button className="btn btn-ghost" onClick={() => void download(`/employees/import/${preview.id}/errors.csv`, 'import-errors.csv')}>Error report</button>}
          <button className="btn btn-secondary" onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
          {!preview ? (
            <button className="btn btn-primary" disabled={!file || busy} onClick={() => void validate()}>{busy ? 'Checking…' : 'Import'}</button>
          ) : !done ? (
            <button className="btn btn-primary" disabled={!preview.validRows || commit.isPending} onClick={() => commit.mutate(undefined)}>
              {commit.isPending ? 'Importing…' : `Import ${preview.validRows} valid row${preview.validRows === 1 ? '' : 's'}`}
            </button>
          ) : null}
        </>
      }
    >
      {!preview ? (
        <div className="stack" style={{ gap: 12 }}>
          <div className="field">
            <label>Excel file</label>
            <FileDrop file={file} onFile={setFile} accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
            <div className="field-hint">Download the <b>Excel template</b> and fill it in. In it, <b style={{ color: '#d00000' }}>red column headings are required</b> and black ones are optional. Department, designation and branch have drop-down lists. Upload the saved .xlsx here.</div>
          </div>
          <label className="radio"><input type="checkbox" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />Create departments, designations and branches that don't exist yet</label>
        </div>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8 }}>
            <Tag tone="neutral">{preview.filename}</Tag>
            <Tag tone="accent">{preview.validRows} valid</Tag>
            {preview.errors.length > 0 && <Tag tone="danger">{preview.errors.length} error{preview.errors.length === 1 ? '' : 's'}</Tag>}
            {done && <Tag tone="accent">{preview.importedRows} imported</Tag>}
          </div>
          {!done && <label className="radio"><input type="checkbox" checked={sendInvites} onChange={(e) => setSendInvites(e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />Send onboarding invites to imported employees</label>}
          <div style={{ maxHeight: 260, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>S.No</th><th>Name</th><th>Official email</th><th>Department</th><th>Type</th><th></th></tr></thead>
              <tbody>
                {preview.preview.map((r) => (
                  <tr key={r.row}>
                    <td className="tnum">{r.sNo ?? r.row}</td><td>{r.fullName}</td><td>{r.officialEmail}</td><td>{r.department}</td><td>{r.employmentType}</td>
                    <td>{r.ok ? <Tag tone="accent">OK</Tag> : <Tag tone="danger">Error</Tag>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.errors.length > 0 && (
            <div className="note" style={{ maxHeight: 160, overflow: 'auto', fontSize: 12.5 }}>
              {preview.errors.map((e, i) => (
                <div key={i}><b>S.No {e.sNo ?? e.row}</b>{e.field ? ` · ${e.field.replace(/_/g, ' ')}` : ''}: {e.message}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
