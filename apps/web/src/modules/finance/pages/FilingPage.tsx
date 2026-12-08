import { useMemo, useState, type CSSProperties } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { formatDate, formatINR, type FilingDocumentRow, type FilingFolderTile, type FinComplianceItem, type FinGstReturnRow, type FinGstReturnStatus, type FinVatReturnRow } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { DataTable, Pager, type Column } from '@/components/table';
import { FormModal } from '@/components/form';
import { uploadFile } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { RC_DLG, RcDlgTitle, RcEmpty, RcHero } from '@/modules/people/recruit-ui';
import { FIN_ALL, finApi, finKeys, fmtBytes, todayKey } from '../api';
import { ChipsInput, DocFrame, errorText, Field, MultiFileDrop, Section, useParamState } from '../components';
import '../finance.css';
import '../filing-premium.css';

const PAGE_SIZE = 25;
/** Status → em-status pill family (green filed, red overdue, amber due soon, blue upcoming / open). */
const COMPLIANCE_PILL: Record<FinComplianceItem['status'], string> = { FILED: 's-active', OVERDUE: 's-deleted', DUE_SOON: 's-notice', UPCOMING: 's-other' };
const COMPLIANCE_LABEL: Record<FinComplianceItem['status'], string> = { FILED: 'Filed', OVERDUE: 'Overdue', DUE_SOON: 'Due soon', UPCOMING: 'Upcoming' };
const RETURN_PILL: Record<FinGstReturnStatus['status'], string> = { FILED: 's-active', OVERDUE: 's-deleted', DUE: 's-notice', OPEN: 's-exited' };
const RETURN_LABEL: Record<FinGstReturnStatus['status'], string> = { FILED: 'Filed', OVERDUE: 'Overdue', DUE: 'Due', OPEN: 'Open' };
const LINK_LABEL: Record<string, string> = { PURCHASE: 'Purchase', INVOICE: 'Invoice', GST_RETURN: 'GST return', VAT_RETURN: 'VAT return' };
const LINK_ICON: Record<string, IconName> = { PURCHASE: 'cart', INVOICE: 'receipt', GST_RETURN: 'scroll', VAT_RETURN: 'scroll' };
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Day and short month of a YYYY-MM-DD key, for the calendar date tiles. */
function dateParts(key: string): { day: string; mon: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(key);
  if (m) return { day: String(Number(m[3])), mon: (MONTH_NAMES[Number(m[2]) - 1] ?? '').slice(0, 3) };
  const d = new Date(key);
  return Number.isNaN(d.getTime()) ? { day: '—', mon: '' } : { day: String(d.getDate()), mon: MONTH_NAMES[d.getMonth()]!.slice(0, 3) };
}

/** Icon for a folder from its system key (or a plain folder). */
function folderIcon(f: FilingFolderTile): IconName {
  const k = `${f.systemKey ?? ''} ${f.name}`.toUpperCase();
  if (/RETURN|GST|VAT|TAX/.test(k)) return 'scroll';
  if (/BILL|PURCHASE/.test(k)) return 'receipt';
  if (/INVOICE|SALES/.test(k)) return 'fileText';
  if (/VENDOR|RECEIPT/.test(k)) return 'cart';
  if (/CORPORATE|COMPANY|LEGAL|ROC/.test(k)) return 'building';
  if (/BANK/.test(k)) return 'creditCard';
  return 'folder';
}

/** File type family for the icon tile in the document list. */
function fileKind(d: FilingDocumentRow): { cls: string; icon: IconName; ext: string } {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(d.title)?.[1] ?? d.mime.split('/')[1] ?? '').slice(0, 4).toUpperCase();
  if (d.mime === 'application/pdf') return { cls: 'k-pdf', icon: 'fileText', ext: 'PDF' };
  if (d.mime.startsWith('image/')) return { cls: 'k-img', icon: 'camera', ext: ext || 'IMG' };
  if (/sheet|excel|csv/.test(d.mime) || /^(CSV|XLS|XLSX)$/.test(ext)) return { cls: 'k-xls', icon: 'layers', ext: ext || 'XLS' };
  if (/zip|compressed/.test(d.mime)) return { cls: 'k-zip', icon: 'archive', ext: 'ZIP' };
  if (/word|document/.test(d.mime)) return { cls: 'k-doc', icon: 'book', ext: ext || 'DOC' };
  return { cls: 'k-oth', icon: 'paperclip', ext: ext || 'FILE' };
}

/** Filing cabinet (GEN.filing): compliance calendar, folder tiles, folder view, search, upload. */
export default function FilingPage() {
  const gb = useMe().region === 'GB';
  const [folderId, setFolderId] = useParamState('folder');
  const [q, setQ] = useParamState('q');
  const [upload, setUpload] = useState(false);
  const [newFolder, setNewFolder] = useState(false);
  const tiles = useQuery({ queryKey: finKeys.folders, queryFn: finApi.folders });
  const compliance = useQuery({ queryKey: finKeys.compliance, queryFn: finApi.compliance });
  const all = tiles.data?.all ?? [];
  const qc = useQueryClient();
  const { toast } = useToast();
  const top = tiles.data?.folders ?? [];
  const docCount = top.reduce((s, f) => s + f.files, 0);
  const pending = (compliance.data ?? []).filter((i) => i.status !== 'FILED');
  const overdue = pending.filter((i) => i.status === 'OVERDUE').length;
  const next = pending.find((i) => i.status !== 'OVERDUE') ?? pending[0];

  return (
    <div data-screen-label="Filing cabinet" className="stack rc-page em-page hrf-page ff-page" style={{ gap: 18 }}>
      <RcHero
        icon="archive"
        title="Filing cabinet"
        sub="Folders for bills, tax documents, vendor receipts and corporate files."
        actions={
          <>
            <button className="btn rc-btn-ghost" onClick={() => setNewFolder(true)}><Icon name="plus" size={16} />New folder</button>
            <button className="btn rc-btn-glow" onClick={() => setUpload(true)}><Icon name="upload" size={16} />Upload</button>
          </>
        }
        aside={
          <div className="hrf-kpis">
            <div className="hrf-kpi t-bal">
              <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="folder" size={15} /></span>
              <span className="hrf-kpi-l">Folders</span>
              <span className="hrf-kpi-v tnum">{tiles.data ? top.length : '—'}</span>
              <span className="hrf-kpi-s">{tiles.data ? `${all.length} incl. subfolders` : ' '}</span>
            </div>
            <div className="hrf-kpi t-in">
              <span className="hrf-kpi-ic" aria-hidden="true"><Icon name="fileText" size={15} /></span>
              <span className="hrf-kpi-l">Documents</span>
              <span className="hrf-kpi-v tnum">{tiles.data ? docCount : '—'}</span>
              <span className="hrf-kpi-s">Across all folders</span>
            </div>
            <div className={`hrf-kpi ${overdue ? 't-out' : 'ff-kpi-due'}`}>
              <span className="hrf-kpi-ic" aria-hidden="true"><Icon name={overdue ? 'alert' : 'calendarCheck'} size={15} /></span>
              <span className="hrf-kpi-l">{overdue ? 'Overdue filings' : 'Next due'}</span>
              <span className="hrf-kpi-v tnum">{!compliance.data ? '—' : overdue ? overdue : next ? formatDate(next.dueDate) : 'All clear'}</span>
              <span className="hrf-kpi-s">{!compliance.data ? ' ' : overdue ? 'Mark them filed below' : next ? `${next.label} · ${next.periodLabel}` : 'Nothing due soon'}</span>
            </div>
          </div>
        }
      />
      <div className="fin-toolbar hrf-toolbar ff-toolbar">
        <label className="ff-search">
          <Icon name="search" size={16} />
          <input className="input grow" aria-label="Search documents" placeholder={gb ? 'Search all documents by name, tag or reference (e.g. INV-0412, vat, hmrc)' : 'Search all documents by name, tag or reference (e.g. INV-0412, gst, amazon)'} value={q ?? ''} onChange={(e) => setQ(e.target.value || null)} />
          {q && <button type="button" className="ff-search-x" aria-label="Clear search" onClick={() => setQ(null)}><Icon name="x" size={14} /></button>}
        </label>
      </div>
      {q && !folderId ? (
        <SearchResults q={q} onOpenFolder={(id) => (setQ(null), setFolderId(id))} />
      ) : folderId ? (
        <FolderView id={folderId} q={q ?? ''} onOpenFolder={setFolderId} onBack={() => setFolderId(null)} />
      ) : (
        <>
          <ComplianceCard />
          <div className="ff-sec-head">
            <h3><Icon name="folder" size={17} />Folders</h3>
            {tiles.data && <span className="rc-count"><b className="tnum">{top.length}</b> folders</span>}
          </div>
          {tiles.error ? (
            <ErrorBlock error={tiles.error} retry={() => void tiles.refetch()} />
          ) : !tiles.data ? (
            <Loading />
          ) : (
            <FolderTiles folders={tiles.data.folders} onOpen={setFolderId} onNew={() => setNewFolder(true)} />
          )}
        </>
      )}
      {upload && <UploadDialog folders={all} defaultFolderId={folderId} onClose={() => setUpload(false)} />}
      {newFolder && (
        <FormModal
          title={<RcDlgTitle icon="folder" sub="Create a folder at the top level or inside another one.">New folder</RcDlgTitle>}
          className={RC_DLG}
          fields={[
            { name: 'name', label: 'Folder name', type: 'text', required: true },
            { name: 'parentId', label: 'Inside', type: 'select', options: all.map((f) => ({ value: f.id, label: folderPath(f, all) })), placeholder: 'Filing cabinet (top level)' },
          ]}
          submitLabel="Create"
          initial={{ parentId: folderId ?? '' }}
          onSubmit={async (v) => {
            const r = await finApi.createFolder(v.name, v.parentId || null);
            void qc.invalidateQueries({ queryKey: ['finance', 'filing'] });
            toast('Folder created');
            setFolderId(r.id);
          }}
          onClose={() => setNewFolder(false)}
        />
      )}
    </div>
  );
}

function folderPath(f: FilingFolderTile, all: FilingFolderTile[]): string {
  const names = [f.name];
  let p = f.parentId ? all.find((x) => x.id === f.parentId) : undefined;
  for (let i = 0; p && i < 8; i++) {
    names.unshift(p.name);
    p = p.parentId ? all.find((x) => x.id === p!.parentId) : undefined;
  }
  return names.join(' › ');
}

function FolderTiles({ folders, onOpen, onNew }: { folders: FilingFolderTile[]; onOpen: (id: string) => void; onNew?: () => void }) {
  if (!folders.length && !onNew) return null;
  if (!folders.length && onNew)
    return (
      <RcEmpty icon="folder" title="No folders yet">
        <button className="btn btn-primary btn-sm" onClick={onNew}><Icon name="plus" size={14} />Create the first folder</button>
      </RcEmpty>
    );
  return (
    <div className="ff-tiles">
      {folders.map((f) => (
        <button key={f.id} className="ff-tile" style={{ '--h': hueOf(f.name) } as CSSProperties} onClick={() => onOpen(f.id)}>
          <span className="ff-tile-ic" aria-hidden="true"><Icon name={folderIcon(f)} size={20} /></span>
          <span className="ff-tile-text">
            <b>{f.name}</b>
            <small className="tnum">{f.files} {f.files === 1 ? 'file' : 'files'}</small>
          </span>
          {f.isSystem && <span className="ff-tile-sys" title="System folder"><Icon name="lock" size={11} />System</span>}
          <span className="ff-tile-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
        </button>
      ))}
      {onNew && (
        <button className="ff-tile ff-tile-new" onClick={onNew}>
          <span className="ff-tile-ic" aria-hidden="true"><Icon name="plus" size={20} /></span>
          <span className="ff-tile-text">
            <b>New folder</b>
            <small>Organise your files</small>
          </span>
        </button>
      )}
    </div>
  );
}

// ── Compliance calendar ──────────────────────────────────────────────────────

function ComplianceCard() {
  const gb = useMe().region === 'GB';
  const q = useQuery({ queryKey: finKeys.compliance, queryFn: finApi.compliance });
  const [filing, setFiling] = useState<FinComplianceItem | null>(null);
  const [ukSettings, setUkSettings] = useState(false);
  const unfile = useAction((i: FinComplianceItem) => finApi.unmarkFiled(i.form, i.period), { success: 'Marked as not filed', invalidate: FIN_ALL });
  const items = (q.data ?? []).slice(0, 8);
  return (
    <section className="ff-panel">
      <header className="ff-panel-head">
        <span className="ff-panel-ic" aria-hidden="true"><Icon name="calendarCheck" size={18} /></span>
        <div>
          <span className="ff-kicker">Compliance calendar</span>
          <h3>Upcoming statutory due dates</h3>
        </div>
        {gb && <button className="btn btn-secondary btn-sm ff-panel-act" onClick={() => setUkSettings(true)}><Icon name="settings" size={14} />Year end & VAT quarters</button>}
      </header>
      {q.error ? (
        <ErrorBlock error={q.error} />
      ) : !q.data ? (
        <Loading />
      ) : !items.length ? (
        <div className="ff-allclear"><Icon name="checkCircle" size={18} />Nothing due in the next weeks.</div>
      ) : (
        <ol className="ff-cal">
          {items.map((i) => {
            const dp = dateParts(i.dueDate);
            return (
              <li key={i.key} className={`ff-cal-row st-${i.status.toLowerCase()}`}>
                <span className="ff-cal-date" title={formatDate(i.dueDate)}>
                  <b className="tnum">{dp.day}</b>
                  <small>{dp.mon}</small>
                </span>
                <span className="ff-cal-text">
                  <b>{i.label}</b>
                  <small>
                    {i.periodLabel}
                    {i.ref && <> · <span className="ff-ref">{i.ref}</span></>}
                  </small>
                </span>
                <span className="ff-cal-side">
                  <span className={`em-status ${COMPLIANCE_PILL[i.status]}`}>
                    <i aria-hidden="true" />
                    {i.status === 'FILED' ? `Filed ${i.filedOn ? formatDate(i.filedOn) : ''}` : i.status === 'OVERDUE' ? `${COMPLIANCE_LABEL[i.status]} · ${-i.daysLeft}d` : i.daysLeft === 0 ? 'Due today' : `${COMPLIANCE_LABEL[i.status]} · ${i.daysLeft}d`}
                  </span>
                  {i.status === 'FILED' ? (
                    <button className="btn btn-ghost btn-sm" onClick={() => unfile.mutate(i)}><Icon name="rotate" size={14} />Undo</button>
                  ) : (
                    <button className="btn btn-secondary btn-sm ff-mark" onClick={() => setFiling(i)}><Icon name="check" size={14} />Mark filed</button>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {filing && <MarkFiledDialog form={filing.form} period={filing.period} label={`${filing.label} · ${filing.periodLabel}`} onClose={() => setFiling(null)} />}
      {ukSettings && <UkComplianceSettingsDialog onClose={() => setUkSettings(false)} />}
    </section>
  );
}

/** UK (GB): company year end, VAT quarter stagger and confirmation statement review date. */
function UkComplianceSettingsDialog({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: finKeys.ukCompliance, queryFn: finApi.ukComplianceSettings });
  const qc = useQueryClient();
  const { toast } = useToast();
  if (!q.data) return <Modal title={<RcDlgTitle icon="settings">Year end & VAT quarters</RcDlgTitle>} className={RC_DLG} onClose={onClose}>{q.error ? <ErrorBlock error={q.error} /> : <Loading />}</Modal>;
  const d = q.data;
  const monthOptions = MONTH_NAMES.map((m, i) => ({ value: String(i + 1), label: m }));
  return (
    <FormModal
      title={<RcDlgTitle icon="settings" sub="Drives the VAT, accounts and confirmation statement due dates.">Year end & VAT quarters</RcDlgTitle>}
      className={RC_DLG}
      fields={[
        { name: 'vatStaggerEndMonth', label: 'VAT quarters end in', type: 'select', required: true, options: [{ value: '3', label: 'Mar, Jun, Sep, Dec' }, { value: '1', label: 'Jan, Apr, Jul, Oct' }, { value: '2', label: 'Feb, May, Aug, Nov' }] },
        { name: 'yearEndMonth', label: 'Company year end — month', type: 'select', required: true, options: monthOptions },
        { name: 'yearEndDay', label: 'Company year end — day', type: 'number', required: true },
        { name: 'confirmationMonth', label: 'Confirmation statement review date — month', type: 'select', options: monthOptions, placeholder: 'Same as the year end' },
        { name: 'confirmationDay', label: 'Confirmation statement review date — day', type: 'number' },
      ]}
      submitLabel="Save"
      initial={{ vatStaggerEndMonth: String(d.vatStaggerEndMonth), yearEndMonth: String(d.yearEndMonth), yearEndDay: d.yearEndDay, confirmationMonth: d.confirmationMonth ? String(d.confirmationMonth) : '', confirmationDay: d.confirmationDay ?? '' }}
      onSubmit={async (v) => {
        const day = (x: unknown) => (x === '' || x === null || x === undefined ? null : Math.min(31, Math.max(1, Math.round(Number(x)))));
        await finApi.saveUkComplianceSettings({
          vatStaggerEndMonth: Number(v.vatStaggerEndMonth),
          yearEndMonth: Number(v.yearEndMonth),
          yearEndDay: day(v.yearEndDay) ?? 31,
          confirmationMonth: v.confirmationMonth ? Number(v.confirmationMonth) : null,
          confirmationDay: v.confirmationMonth ? day(v.confirmationDay) : null,
        });
        void qc.invalidateQueries({ queryKey: ['finance', 'filing'] });
        void qc.invalidateQueries({ queryKey: ['finance', 'purchases'] });
        toast('Saved');
      }}
      onClose={onClose}
    />
  );
}

function MarkFiledDialog({ form, period, label, onClose }: { form: FinComplianceItem['form']; period: string; label: string; onClose: () => void }) {
  const gb = useMe().region === 'GB';
  const [ref, setRef] = useState('');
  const [filedOn, setFiledOn] = useState(todayKey());
  const save = useAction(() => finApi.markFiled({ form, period, ref: ref.trim() || null, filedOn }), { success: `${label} marked filed`, invalidate: FIN_ALL, onSuccess: onClose });
  return (
    <Modal
      title={<RcDlgTitle icon="checkCircle" sub={label}>Mark filed</RcDlgTitle>}
      className={RC_DLG}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!filedOn || save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending ? 'Saving…' : 'Mark filed'}</button>
        </>
      }
    >
      <p className="faint" style={{ fontSize: 13, marginTop: 0 }}>
        Records a return you filed yourself. Lexisora does not submit returns to {useMe().region === 'GB' ? 'HMRC or Companies House' : 'the GST or income-tax portals'}.
      </p>
      <div className="form-grid">
        <Field label={gb ? 'HMRC / Companies House reference' : 'ARN / challan / acknowledgement no.'} htmlFor="mf-ref">
          <input id="mf-ref" className="input" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={gb ? 'e.g. submission receipt no.' : 'e.g. AA2409260012345'} />
        </Field>
        <Field label="Filed on" htmlFor="mf-date">
          <input id="mf-date" type="date" className="input" max={todayKey()} value={filedOn} onChange={(e) => setFiledOn(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

// ── Documents ────────────────────────────────────────────────────────────────

function useDocColumns(onPreview: (d: FilingDocumentRow) => void, onEdit: (d: FilingDocumentRow) => void, onDelete: (d: FilingDocumentRow) => void, showFolder: boolean): Column<FilingDocumentRow>[] {
  const navigate = useNavigate();
  const gb = useMe().region === 'GB';
  const link = (d: FilingDocumentRow) => {
    if (d.linkedEntityType === 'INVOICE' && d.linkedEntityId) return () => navigate(`/invoices?open=${d.linkedEntityId}`);
    if (d.linkedEntityType === 'PURCHASE' && d.linkedEntityId) return () => navigate(`/purchases?open=${d.linkedEntityId}`);
    return null;
  };
  return [
    {
      key: 'name',
      header: 'Name',
      render: (d) => {
        const k = fileKind(d);
        return (
          <span className="ff-doc">
            <span className={`ff-ft ${k.cls}`} aria-hidden="true">
              <Icon name={k.icon} size={15} />
              <small>{k.ext}</small>
            </span>
            <span className="ff-doc-text">
              <button
                className="ff-doc-name"
                onClick={(e) => {
                  e.stopPropagation();
                  onPreview(d);
                }}
              >
                {d.title}
              </button>
              {showFolder && <small><Icon name="folder" size={11} />{d.folderName}</small>}
            </span>
          </span>
        );
      },
    },
    { key: 'tags', header: 'Tags', render: (d) => (d.tags.length ? <span className="ff-tags">{d.tags.slice(0, 4).map((t) => <span key={t} className="ff-tag">#{t}</span>)}</span> : <span className="fin-muted">—</span>) },
    { key: 'fy', header: 'FY', render: (d) => (d.fy ? <span className="em-code">{d.fy}</span> : <span className="fin-muted">—</span>) },
    { key: 'date', header: 'Date', render: (d) => <span className="hrf-date">{formatDate(d.docDate ?? d.uploadedAt)}</span> },
    { key: 'by', header: 'Uploaded by', render: (d) => d.uploadedByName ?? <span className="fin-muted">—</span> },
    { key: 'size', header: 'Size', num: true, render: (d) => <span className="tnum fin-muted">{fmtBytes(d.sizeBytes)}</span> },
    {
      key: 'linked',
      header: 'Linked to',
      render: (d) => {
        if (!d.linkedEntityType) return <span className="fin-muted">—</span>;
        const go = link(d);
        const text = `${LINK_LABEL[d.linkedEntityType] ?? d.linkedEntityType} ${d.linkedRef ?? ''}`.trim();
        const body = (
          <>
            <Icon name={LINK_ICON[d.linkedEntityType] ?? 'link'} size={13} />
            {text}
            {d.locked && <Icon name="lock" size={11} />}
          </>
        );
        return go ? (
          <button
            className="ff-link-chip"
            onClick={(e) => {
              e.stopPropagation();
              go();
            }}
          >
            {body}
          </button>
        ) : (
          <span className="ff-link-chip static">{body}</span>
        );
      },
    },
    {
      key: 'actions',
      header: '',
      render: (d) => (
        <span className="ff-row-acts" onClick={(e) => e.stopPropagation()}>
          <button className="ff-ibtn" title="Download" aria-label={`Download ${d.title}`} onClick={() => void finApi.downloadDoc(d.id)}><Icon name="download" size={15} /></button>
          <button className="ff-ibtn" title="Edit" aria-label={`Edit ${d.title}`} onClick={() => onEdit(d)}><Icon name="pen" size={15} /></button>
          <button
            className="ff-ibtn danger"
            disabled={d.locked}
            aria-label={`Delete ${d.title}`}
            title={d.locked ? (gb ? 'Linked to a posted record — kept for 6 years (HMRC record keeping)' : 'Linked to a posted record — kept for 8 years (GST record retention)') : 'Delete'}
            onClick={() => onDelete(d)}
          >
            <Icon name="trash" size={15} />
          </button>
        </span>
      ),
    },
  ];
}

function useDocActions() {
  const [preview, setPreview] = useState<FilingDocumentRow | null>(null);
  const [edit, setEdit] = useState<FilingDocumentRow | null>(null);
  const [del, setDel] = useState<FilingDocumentRow | null>(null);
  const remove = useAction((id: string) => finApi.deleteDoc(id), { success: 'Document deleted', invalidate: FIN_ALL, onSuccess: () => setDel(null) });
  const dialogs = (folders: FilingFolderTile[]) => (
    <>
      {preview && (
        <Modal
          wide
          title={<RcDlgTitle icon={fileKind(preview).icon} sub={`${preview.folderName} · ${fmtBytes(preview.sizeBytes)}`}>{preview.title}</RcDlgTitle>}
          className={`${RC_DLG} ff-dlg`}
          onClose={() => setPreview(null)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setPreview(null)}>Close</button>
              <button className="btn btn-primary" onClick={() => void finApi.downloadDoc(preview.id)}><Icon name="download" size={15} />Download</button>
            </>
          }
        >
          {/^(application\/pdf|image\/)/.test(preview.mime) ? (
            <DocFrame src={finApi.docUrl(preview.id)} title={preview.title} />
          ) : (
            <RcEmpty icon="paperclip" title="No preview for this file type">Download it to open.</RcEmpty>
          )}
        </Modal>
      )}
      {edit && <EditDocDialog doc={edit} folders={folders} onClose={() => setEdit(null)} />}
      {del && (
        <ConfirmDialog
          title={`Delete ${del.title}?`}
          body="The document is removed from the filing cabinet (kept in the audit trail)."
          confirmLabel="Delete"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate(del.id)}
          onClose={() => setDel(null)}
        />
      )}
    </>
  );
  return { setPreview, setEdit, setDel, dialogs };
}

function FolderView({ id, q, onOpenFolder, onBack }: { id: string; q: string; onOpenFolder: (id: string) => void; onBack: () => void }) {
  const [tag, setTag] = useState('');
  const [fy, setFy] = useState('');
  const [page, setPage] = useState(1);
  const qc = useQueryClient();
  const { toast } = useToast();
  const query = { q: q.trim() || undefined, tag: tag || undefined, fy: fy || undefined, page, pageSize: PAGE_SIZE };
  const f = useQuery({ queryKey: finKeys.folder(id, query), queryFn: () => finApi.folder(id, query), placeholderData: keepPreviousData });
  const tiles = useQuery({ queryKey: finKeys.folders, queryFn: finApi.folders });
  const actions = useDocActions();
  const columns = useDocColumns(actions.setPreview, actions.setEdit, actions.setDel, false);
  const [deleting, setDeleting] = useState(false);
  const d = f.data;
  if (f.error) return <ErrorBlock error={f.error} retry={() => void f.refetch()} />;
  if (!d) return <Loading />;
  const canDelete = !d.folder.isSystem && d.folder.files === 0 && d.subfolders.length === 0;
  return (
    <div className="stack" style={{ gap: 14 }} data-screen-label="Filing folder">
      <div className="ff-crumbbar">
        <nav className="ff-crumbs" aria-label="Folder path">
          <button className="ff-crumb home" onClick={onBack}><Icon name="archive" size={14} />Filing cabinet</button>
          {d.breadcrumb.map((b, i) => (
            <span key={b.id} className="ff-crumb-wrap">
              <Icon name="chevronRight" size={14} />
              {i === d.breadcrumb.length - 1 ? <span className="ff-crumb cur" aria-current="page">{b.name}</span> : <button className="ff-crumb" onClick={() => onOpenFolder(b.id)}>{b.name}</button>}
            </span>
          ))}
        </nav>
        {canDelete && <button className="btn btn-ghost btn-sm hrf-danger" onClick={() => setDeleting(true)}><Icon name="trash" size={14} />Delete folder</button>}
      </div>
      <div className="ff-folder-head" style={{ '--h': hueOf(d.folder.name) } as CSSProperties}>
        <span className="ff-tile-ic" aria-hidden="true"><Icon name={folderIcon(d.folder)} size={22} /></span>
        <div>
          <h3>{d.folder.name}</h3>
          <span className="fin-muted fin-small">
            {d.total} {d.total === 1 ? 'document' : 'documents'} here{d.folder.files !== d.total && !q && !tag && !fy ? ` · ${d.folder.files} incl. subfolders` : ''}
            {d.subfolders.length > 0 && ` · ${d.subfolders.length} ${d.subfolders.length === 1 ? 'subfolder' : 'subfolders'}`}
          </span>
        </div>
        {d.folder.isSystem && <span className="ff-tile-sys"><Icon name="lock" size={11} />System folder</span>}
      </div>
      {d.folder.systemKey === 'GST_RETURNS' && <GstReturnsCard />}
      {d.folder.systemKey === 'VAT_RETURNS' && <VatReturnsCard />}
      {d.subfolders.length > 0 && <FolderTiles folders={d.subfolders} onOpen={onOpenFolder} />}
      <div className="fin-toolbar hrf-toolbar">
        <select className="input" aria-label="Tag" value={tag} onChange={(e) => (setTag(e.target.value), setPage(1))}>
          <option value="">All tags</option>
          {d.tags.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <select className="input" aria-label="Financial year" value={fy} onChange={(e) => (setFy(e.target.value), setPage(1))}>
          <option value="">All years</option>
          {d.fys.map((y) => (
            <option key={y} value={y}>FY {y}</option>
          ))}
        </select>
        <span className="rc-count"><b className="tnum">{d.total}</b> {d.total === 1 ? 'document' : 'documents'}</span>
      </div>
      {d.documents.length === 0 && !(q || tag || fy) ? (
        <RcEmpty icon="upload" title="This folder is empty">Upload documents into it.</RcEmpty>
      ) : (
        <div className={`rc-table em-table hrf-table ff-table${f.isFetching ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={d.documents} rowKey={(r) => r.id} onRowClick={actions.setPreview} empty={q || tag || fy ? 'No documents match.' : 'This folder is empty. Upload documents into it.'} />
        </div>
      )}
      <Pager page={page} pageSize={PAGE_SIZE} total={d.total} onPage={setPage} />
      {actions.dialogs(tiles.data?.all ?? [])}
      {deleting && (
        <ConfirmDialog
          title={`Delete the ${d.folder.name} folder?`}
          confirmLabel="Delete folder"
          danger
          onConfirm={async () => {
            try {
              await finApi.deleteFolder(id);
              void qc.invalidateQueries({ queryKey: ['finance', 'filing'] });
              toast('Folder deleted');
              setDeleting(false);
              onBack();
            } catch (e) {
              toast(errorText(e));
            }
          }}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  );
}

function SearchResults({ q, onOpenFolder }: { q: string; onOpenFolder: (id: string) => void }) {
  const [page, setPage] = useState(1);
  const query = { q, page, pageSize: PAGE_SIZE };
  const r = useQuery({ queryKey: finKeys.docSearch(query), queryFn: () => finApi.searchDocs(query), placeholderData: keepPreviousData });
  const tiles = useQuery({ queryKey: finKeys.folders, queryFn: finApi.folders });
  const actions = useDocActions();
  const columns = useDocColumns(actions.setPreview, actions.setEdit, actions.setDel, true);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="ff-sec-head">
        <h3><Icon name="search" size={17} />Results for “{q}”</h3>
        {r.data && <span className="rc-count"><b className="tnum">{r.data.total}</b> {r.data.total === 1 ? 'document' : 'documents'}</span>}
      </div>
      {r.error ? (
        <ErrorBlock error={r.error} retry={() => void r.refetch()} />
      ) : r.data && r.data.items.length === 0 ? (
        <RcEmpty icon="search" title="No documents match">Nothing matches “{q}”. Try a tag, a reference or part of the name.</RcEmpty>
      ) : (
        <div className={`rc-table em-table hrf-table ff-table${r.isFetching && !r.isLoading ? ' busy' : ''}`}>
          <DataTable columns={columns} rows={r.data?.items} rowKey={(d) => d.id} onRowClick={(d) => onOpenFolder(d.folderId)} loading={r.isLoading} empty={`No documents match “${q}”.`} />
        </div>
      )}
      {r.data && <Pager page={page} pageSize={PAGE_SIZE} total={r.data.total} onPage={setPage} />}
      {actions.dialogs(tiles.data?.all ?? [])}
    </div>
  );
}

function EditDocDialog({ doc, folders, onClose }: { doc: FilingDocumentRow; folders: FilingFolderTile[]; onClose: () => void }) {
  const [title, setTitle] = useState(doc.title);
  const [tags, setTags] = useState<string[]>(doc.tags);
  const [folderId, setFolderId] = useState(doc.folderId);
  const save = useAction(() => finApi.updateDoc(doc.id, { title: title.trim(), tags, folderId }), { success: 'Saved', invalidate: FIN_ALL, onSuccess: onClose });
  return (
    <Modal
      title={<RcDlgTitle icon="pen" sub="Rename, re-tag or move to another folder.">Edit document</RcDlgTitle>}
      className={`${RC_DLG} ff-dlg`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!title.trim() || save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <div className="form-grid">
        <Field span2 label="Name" htmlFor="doc-title">
          <input id="doc-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field span2 label="Tags" htmlFor="doc-tags">
          <ChipsInput id="doc-tags" value={tags} onChange={setTags} lower placeholder="Add tags" />
        </Field>
        <Field span2 label="Folder" htmlFor="doc-folder" hint={doc.locked ? 'Linked documents can be moved but not deleted' : undefined}>
          <select id="doc-folder" className="input" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>{folderPath(f, folders)}</option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

// ── Upload (FORMS.upload) ────────────────────────────────────────────────────

function UploadDialog({ folders, defaultFolderId, onClose }: { folders: FilingFolderTile[]; defaultFolderId: string | null; onClose: () => void }) {
  const gb = useMe().region === 'GB';
  const qc = useQueryClient();
  const { toast } = useToast();
  const ordered = useMemo(() => [...folders].sort((a, b) => folderPath(a, folders).localeCompare(folderPath(b, folders))), [folders]);
  const [folderId, setFolderId] = useState(defaultFolderId ?? ordered.find((f) => f.systemKey === 'BILLS')?.id ?? ordered[0]?.id ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [docDate, setDocDate] = useState(todayKey());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!folderId) return setErr('Pick a folder');
    if (!files.length) return setErr('Add at least one file');
    setBusy(true);
    setErr(null);
    try {
      const ids: string[] = [];
      for (const f of files) ids.push((await uploadFile(f, 'filing')).id);
      await finApi.uploadDocs({ folderId, fileIds: ids, tags, docDate: docDate || null });
      void qc.invalidateQueries({ queryKey: ['finance', 'filing'] });
      toast('Uploaded');
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={<RcDlgTitle icon="upload" sub="PDF, images, spreadsheets or ZIP · up to 20 files at once.">Upload documents</RcDlgTitle>}
      className={`${RC_DLG} ff-dlg`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}><Icon name="upload" size={15} />{busy ? 'Uploading…' : files.length > 1 ? `Upload ${files.length} files` : 'Upload'}</button>
        </>
      }
    >
      <div className="form-grid">
        <Field span2 label="Folder / category" htmlFor="up-folder">
          <select id="up-folder" className="input" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
            {ordered.map((f) => (
              <option key={f.id} value={f.id}>{folderPath(f, folders)}</option>
            ))}
          </select>
        </Field>
        <Field span2 label="File">
          <MultiFileDrop files={files} onFiles={setFiles} accept="application/pdf,image/*,.csv,.txt,.zip,.doc,.docx,.xls,.xlsx" />
        </Field>
        <Field span2 label="Tags" htmlFor="up-tags" hint="Press Enter or comma after each tag">
          <ChipsInput id="up-tags" value={tags} onChange={setTags} lower placeholder={gb ? 'e.g. vat, 2026-27, hmrc' : 'e.g. gst, fy 2026-27, amazon'} />
        </Field>
        <Field label="Document date" htmlFor="up-date" hint="Sets the financial year">
          <input id="up-date" type="date" className="input" max={todayKey()} value={docDate} onChange={(e) => setDocDate(e.target.value)} />
        </Field>
      </div>
      {err && <div className="field-error" role="alert">{err}</div>}
    </Modal>
  );
}

// ── GST returns register (inside the GST returns folder) ─────────────────────

function ReturnPill({ s, refLabel }: { s: FinGstReturnStatus; refLabel: string }) {
  return (
    <span className={`em-status ${RETURN_PILL[s.status]}`} title={s.ref ? `${refLabel} ${s.ref}` : `Due ${formatDate(s.dueDate)}`}>
      <i aria-hidden="true" />
      {s.status === 'FILED' ? `Filed ${s.filedOn ? formatDate(s.filedOn) : ''}` : `${RETURN_LABEL[s.status]} · ${formatDate(s.dueDate)}`}
    </span>
  );
}

function GstReturnsCard() {
  const q = useQuery({ queryKey: finKeys.gstReturns, queryFn: finApi.gstReturns });
  const prepare = useAction((period: string) => finApi.fileGstr3b(period), { success: (r) => `GSTR-3B working saved · ${r.title}`, invalidate: FIN_ALL });
  const [mark, setMark] = useState<{ form: 'GSTR1' | 'GSTR3B'; row: FinGstReturnRow } | null>(null);
  return (
    <section className="ff-panel">
      <header className="ff-panel-head">
        <span className="ff-panel-ic t-amber" aria-hidden="true"><Icon name="scroll" size={18} /></span>
        <div>
          <span className="ff-kicker">Returns</span>
          <h3>GST returns</h3>
        </div>
      </header>
      <Section title="GSTR-1 and GSTR-3B by period">
        {q.error ? (
          <ErrorBlock error={q.error} />
        ) : !q.data ? (
          <Loading />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="fin-lines hrf-lines ff-returns">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>GSTR-1</th>
                  <th>GSTR-3B</th>
                  <th className="num">Output tax</th>
                  <th className="num">ITC</th>
                  <th className="num">Net payable</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {q.data.map((r) => (
                  <tr key={r.period}>
                    <td>
                      <b>{r.periodLabel}</b>
                      <div className="fin-muted fin-small">{r.invoices} invoices · {r.bills} bills</div>
                    </td>
                    <td><ReturnPill s={r.gstr1} refLabel="ARN" /></td>
                    <td><ReturnPill s={r.gstr3b} refLabel="ARN" /></td>
                    <td className="num hrf-money">{formatINR(r.outputTaxPaise)}</td>
                    <td className="num hrf-money hrf-cr">{formatINR(r.itcPaise)}</td>
                    <td className="num hrf-money"><b>{formatINR(r.netPayablePaise)}</b></td>
                    <td className="num">
                      <span className="ff-ret-acts">
                        <button className="btn btn-secondary btn-sm" disabled={prepare.isPending} onClick={() => prepare.mutate(r.period)}><Icon name="refresh" size={13} />{r.workingDocumentId ? 'Re-prepare' : 'Prepare'}</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => void finApi.gstr3bCsv(r.period)}><Icon name="download" size={13} />CSV</button>
                        {r.gstr1.status !== 'FILED' && <button className="btn btn-ghost btn-sm ff-mark" onClick={() => setMark({ form: 'GSTR1', row: r })}><Icon name="check" size={13} />GSTR-1 filed</button>}
                        {r.gstr3b.status !== 'FILED' && <button className="btn btn-ghost btn-sm ff-mark" onClick={() => setMark({ form: 'GSTR3B', row: r })}><Icon name="check" size={13} />3B filed</button>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {mark && <MarkFiledDialog form={mark.form} period={mark.row.period} label={`${mark.form === 'GSTR1' ? 'GSTR-1' : 'GSTR-3B'} · ${mark.row.periodLabel}`} onClose={() => setMark(null)} />}
    </section>
  );
}

// ── UK VAT returns register (inside the VAT returns folder) ─────────────────

function VatReturnsCard() {
  const q = useQuery({ queryKey: finKeys.vatReturns, queryFn: finApi.vatReturns });
  const prepare = useAction((period: string) => finApi.fileVatReturn(period), { success: (r) => `VAT return working saved · ${r.title}`, invalidate: FIN_ALL });
  const [mark, setMark] = useState<FinVatReturnRow | null>(null);
  return (
    <section className="ff-panel">
      <header className="ff-panel-head">
        <span className="ff-panel-ic t-amber" aria-hidden="true"><Icon name="scroll" size={18} /></span>
        <div>
          <span className="ff-kicker">Returns</span>
          <h3>VAT returns</h3>
        </div>
      </header>
      <Section title="VAT return by quarter (due 1 month and 7 days after the quarter)">
        {q.error ? (
          <ErrorBlock error={q.error} />
        ) : !q.data ? (
          <Loading />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="fin-lines hrf-lines ff-returns">
              <thead>
                <tr>
                  <th>Quarter</th>
                  <th>Return & payment</th>
                  <th className="num">VAT on sales (1)</th>
                  <th className="num">VAT reclaimed (4)</th>
                  <th className="num">Net (5)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {q.data.map((r) => (
                  <tr key={r.period}>
                    <td>
                      <b>{r.periodLabel}</b>
                      <div className="fin-muted fin-small">{r.invoices} invoices · {r.bills} bills</div>
                    </td>
                    <td><ReturnPill s={r.status} refLabel="Ref" /></td>
                    <td className="num hrf-money">{formatINR(r.box1)}</td>
                    <td className="num hrf-money hrf-cr">{formatINR(r.box4)}</td>
                    <td className="num hrf-money"><b>{r.netPence < 0 ? `${formatINR(r.box5)} repayment` : formatINR(r.box5)}</b></td>
                    <td className="num">
                      <span className="ff-ret-acts">
                        <button className="btn btn-secondary btn-sm" disabled={prepare.isPending} onClick={() => prepare.mutate(r.period)}><Icon name="refresh" size={13} />{r.workingDocumentId ? 'Re-prepare' : 'Prepare'}</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => void finApi.vatReturnCsv(r.period)}><Icon name="download" size={13} />CSV</button>
                        {r.status.status !== 'FILED' && <button className="btn btn-ghost btn-sm ff-mark" onClick={() => setMark(r)}><Icon name="check" size={13} />Filed</button>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {mark && <MarkFiledDialog form="VAT_RETURN" period={mark.period} label={`VAT return · ${mark.periodLabel}`} onClose={() => setMark(null)} />}
    </section>
  );
}
