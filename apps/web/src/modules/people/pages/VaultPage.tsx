import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DOC_CATEGORIES, DOC_CATEGORY_LABELS, UK_VAULT_UPLOAD_TYPES, VAULT_UPLOAD_TYPES, formatDate, type VaultRow } from '@lexisora/shared';
import { uploadFile } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, HealthPill, PillTabs, SearchBox, SectionHead, StatTiles, WorkHero, type Health } from '@/components/premium';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Modal } from '@/components/ui';
import { peopleApi, peopleKeys } from '../api';
import { openDoc } from '../components';
import { DocBadge, docVisualKey } from '../docBadge';
import '../people.css';

type Cat = (typeof DOC_CATEGORIES)[number];
const CAT_ICON: Record<Cat, IconName> = {
  OFFER_COMPENSATION: 'wallet',
  GOVERNMENT_ID: 'idCard',
  EDUCATION: 'graduation',
  EMPLOYMENT: 'briefcase',
  LEGAL: 'shield',
  BANK_TAX: 'creditCard',
  CAREER: 'user',
  EXIT: 'logout',
  CERTIFICATE: 'award',
  OTHER: 'folder',
};

/** Document status as a coloured pill ("—" when no HR check applies). */
const STATUS_KIND: Record<string, Health> = { VERIFIED: 'good', SIGNED: 'good', CURRENT: 'good', PENDING: 'warn', REJECTED: 'bad', SUPERSEDED: 'idle' };
function VaultStatus({ status, label }: { status: string; label: string }) {
  const kind = STATUS_KIND[status];
  if (!kind) return <span className="faint">—</span>;
  return <HealthPill kind={kind}>{label}</HealthPill>;
}

/** Upload choices: value sent as docType (UK: the upload key), its badge key and the "Group · Name" label split in two. */
type UploadOption = { value: string; badge: string; group: string; name: string; label: string };
const splitLabel = (label: string) => {
  const i = label.indexOf(' · ');
  return i < 0 ? { group: 'Other', name: label } : { group: label.slice(0, i), name: label.slice(i + 3) };
};

/** Documents every employee is expected to keep in the vault (shown as a checklist). */
const ESSENTIALS_IN = [
  { key: 'AADHAAR', label: 'Aadhaar card' },
  { key: 'PAN', label: 'PAN card' },
  { key: 'DEGREE', label: 'Degree / marksheets' },
  { key: 'CANCELLED_CHEQUE', label: 'Cancelled cheque' },
];
const ESSENTIALS_UK = [
  { key: 'PASSPORT', label: 'Passport' },
  { key: 'RTW_PROOF', label: 'Right to work proof' },
  { key: 'P45', label: 'P45' },
  { key: 'ADDRESS', label: 'Proof of address' },
];
/** Versioned types: a new upload replaces the current one (mirrors the API). */
const SINGLE_INSTANCE = new Set(['PAN', 'AADHAAR', 'PAN_BACK', 'AADHAAR_BACK', 'PASSPORT', 'MARKSHEET_10', 'MARKSHEET_12', 'CANCELLED_CHEQUE', 'RESUME']);

const fmtSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
const MAX_BYTES = 10 * 1024 * 1024;

/** My digital vault — own documents by category with HR verification status. */
export default function VaultPage() {
  // UK tenants: passport, right to work proof, P45, proof of address (existing document types, UK titles).
  const uk = useMe().region === 'GB';
  const uploadOptions: UploadOption[] = uk
    ? UK_VAULT_UPLOAD_TYPES.map((t) => ({ value: t.key, badge: t.docType === 'OTHER' ? docVisualKey('OTHER', t.title) : t.docType, label: t.label, ...splitLabel(t.label) }))
    : VAULT_UPLOAD_TYPES.map((t) => ({ value: t.value, badge: t.value, label: t.label, ...splitLabel(t.label) }));
  const toUpload = (v: Record<string, unknown>): Record<string, unknown> => {
    if (!uk) return v;
    const t = UK_VAULT_UPLOAD_TYPES.find((x) => x.key === v.docType);
    return { ...v, docType: t?.docType ?? 'OTHER', title: (v.title as string | undefined)?.trim() || t?.title || undefined };
  };
  const [cat, setCat] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem('vault.view') === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const setViewKept = (v: 'grid' | 'list') => {
    setView(v);
    try {
      localStorage.setItem('vault.view', v);
    } catch {
      /* private mode: keep it for this visit only */
    }
  };
  const [uploading, setUploading] = useState<null | { docType?: string }>(null);
  const [removing, setRemoving] = useState<VaultRow | null>(null);
  const q = useQuery({ queryKey: peopleKeys.vault, queryFn: () => peopleApi.vault() });
  const inv = [peopleKeys.vault, ['people', 'profile']];
  const up = useAction((b: Record<string, unknown>) => peopleApi.uploadVault(b as never), { success: 'Uploaded', invalidate: inv });
  const rm = useAction((r: VaultRow) => peopleApi.removeDoc(r.id), { success: (_x, r) => `${r.title} deleted`, invalidate: inv, onSuccess: () => setRemoving(null) });

  const all = q.data ?? [];
  const present = new Set(all.map((d) => d.category));
  const cats = DOC_CATEGORIES.filter((c) => present.has(c));
  const needle = search.trim().toLowerCase();
  const rows = all.filter((d) => (cat === 'ALL' || d.category === cat) && (!needle || `${d.title} ${d.categoryLabel}`.toLowerCase().includes(needle)));

  const verified = all.filter((d) => STATUS_KIND[d.status] === 'good').length;
  const pending = all.filter((d) => d.status === 'PENDING').length;
  const rejected = all.filter((d) => d.status === 'REJECTED').length;
  const lastUpload = all.reduce<string | null>((m, d) => (!m || d.uploadedAt > m ? d.uploadedAt : m), null);

  const essentials = (uk ? ESSENTIALS_UK : ESSENTIALS_IN).map((e) => {
    const match = all.filter((d) => docVisualKey(d.docType, d.title) === e.key || (e.key === 'DEGREE' && /^MARKSHEET_/.test(d.docType)));
    const doc = match.find((d) => d.status === 'VERIFIED') ?? match.find((d) => d.status === 'PENDING') ?? match[0] ?? null;
    return { ...e, doc };
  });
  const essentialsDone = essentials.filter((e) => e.doc && e.doc.status !== 'REJECTED').length;

  const actions = (r: VaultRow, compact = false) => (
    <span className="vt-actions" onClick={(e) => e.stopPropagation()}>
      <button className="btn btn-ghost btn-sm" onClick={() => openDoc(r.id)}><Icon name="eye" size={14} />View</button>
      {r.status === 'REJECTED' && <button className="btn btn-secondary btn-sm" onClick={() => setUploading({ docType: r.docType })}><Icon name="refresh" size={14} />Re-upload</button>}
      {r.canDelete && (
        <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setRemoving(r)} aria-label={compact ? `Delete ${r.title}` : undefined} title={compact ? 'Delete' : undefined}>
          <Icon name="trash" size={14} />{!compact && 'Delete'}
        </button>
      )}
    </span>
  );

  const cols: Column<VaultRow>[] = [
    {
      key: 'd',
      header: 'Document',
      render: (r) => (
        <div className="vt-doc">
          <DocBadge type={r.docType} title={r.title} size={32} />
          <div className="vt-doc-text">
            <div className="vt-doc-title">{r.title}{r.version > 1 && <span className="vt-ver">v{r.version}</span>}</div>
            {r.status === 'REJECTED' && r.rejectionReason && <div className="pp-err">{r.rejectionReason}</div>}
          </div>
        </div>
      ),
    },
    { key: 'c', header: 'Category', render: (r) => <span className="vt-cat"><Icon name={CAT_ICON[r.category as Cat] ?? 'folder'} size={14} />{r.categoryLabel}</span> },
    { key: 'u', header: 'Uploaded', render: (r) => formatDate(r.uploadedAt) },
    { key: 's', header: 'Verified by HR', render: (r) => <VaultStatus status={r.status} label={r.statusLabel} /> },
    { key: 'a', header: '', render: (r) => actions(r) },
  ];

  return (
    <div data-screen-label="My digital vault" className="stack" style={{ gap: 20 }}>
      <WorkHero
        icon="lock"
        title="My digital vault"
        sub="Your personal documents, offer letter and compensation. Visible only to you and HR."
        kicker={<><Icon name="lock" size={13} />Private · encrypted storage</>}
        actions={<button className="btn btn-primary" onClick={() => setUploading({})}><Icon name="upload" size={16} />Upload document</button>}
      />

      {!!all.length && (
        <StatTiles
          items={[
            { icon: 'folder', tone: 'blue', label: 'Documents', value: all.length, sub: lastUpload ? `Last upload ${formatDate(lastUpload)}` : `${cats.length} categories` },
            { icon: 'checkCircle', tone: 'green', label: 'Verified / signed', value: verified, sub: `${Math.round((verified / Math.max(1, all.length)) * 100)}% of your vault` },
            { icon: 'hourglass', tone: pending ? 'amber' : 'slate', label: 'Awaiting HR', value: pending, sub: pending ? 'HR reviews these shortly' : 'Nothing waiting' },
            { icon: 'alert', tone: rejected ? 'amber' : 'green', label: 'Needs re-upload', value: rejected, sub: rejected ? 'See the reason on the document' : 'All good' },
          ]}
        />
      )}

      {q.data && (
        <div className="pcard vt-ess">
          <SectionHead icon="listChecks" title="Essential documents" end={<span className="vt-ess-count">{essentialsDone} of {essentials.length} in your vault</span>} />
          <div className="vt-ess-bar" aria-hidden="true"><span style={{ width: `${(essentialsDone / essentials.length) * 100}%` }} /></div>
          <div className="vt-ess-grid">
            {essentials.map((e) => {
              const missing = !e.doc || e.doc.status === 'REJECTED';
              return (
                <div key={e.key} className={`vt-ess-item${missing ? ' is-missing' : ''}`}>
                  <DocBadge type={e.key} size={34} />
                  <div className="vt-ess-text">
                    <b>{e.label}</b>
                    {e.doc ? <VaultStatus status={e.doc.status} label={e.doc.statusLabel} /> : <span className="faint">Not uploaded</span>}
                  </div>
                  {missing ? (
                    <button className="btn btn-soft btn-sm" onClick={() => setUploading({ docType: uploadOptions.find((o) => o.badge === e.key)?.value })}><Icon name="upload" size={14} />Upload</button>
                  ) : (
                    <button className="btn btn-ghost btn-sm" onClick={() => openDoc(e.doc!.id)} aria-label={`View ${e.label}`}><Icon name="eye" size={14} /></button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="pcard wk-list-card">
        <SectionHead
          icon="folder"
          title="Documents"
          count={q.data ? rows.length : undefined}
          end={
            <span className="vt-view" role="group" aria-label="View">
              <button type="button" className={view === 'grid' ? 'on' : ''} onClick={() => setViewKept('grid')} aria-pressed={view === 'grid'} title="Cards"><Icon name="grid" size={15} /></button>
              <button type="button" className={view === 'list' ? 'on' : ''} onClick={() => setViewKept('list')} aria-pressed={view === 'list'} title="List"><Icon name="listChecks" size={15} /></button>
            </span>
          }
        />
        <div className="wk-filterbar">
          {cats.length > 1 ? (
            <PillTabs<string>
              label="Category"
              value={cat}
              onChange={setCat}
              tabs={[{ value: 'ALL', label: 'All', icon: 'layers', count: all.length }, ...cats.map((c) => ({ value: c, label: DOC_CATEGORY_LABELS[c], icon: CAT_ICON[c], count: all.filter((d) => d.category === c).length }))]}
            />
          ) : <span />}
          {all.length > 3 && <SearchBox value={search} onChange={setSearch} placeholder="Search documents" />}
        </div>
        {q.error ? (
          <ErrorBlock error={q.error} retry={() => void q.refetch()} />
        ) : view === 'list' || q.isLoading || !rows.length ? (
          <div className="ptable wk-ptable">
            <DataTable
              mobileCards
              columns={cols}
              rows={q.data ? rows : undefined}
              loading={q.isLoading}
              rowKey={(r) => r.id}
              onRowClick={(r) => openDoc(r.id)}
              empty={needle ? 'No documents match your search.' : uk ? 'No documents yet. Upload your passport, right to work proof (eVisa / BRP / share code), P45 and proof of address.' : 'No documents yet. Upload your PAN, Aadhaar and education documents.'}
            />
          </div>
        ) : (
          <div className="vt-grid">
            {rows.map((r) => (
              <div key={r.id} className={`vt-card s-${(STATUS_KIND[r.status] ?? 'none')}`} role="button" tabIndex={0} onClick={() => openDoc(r.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openDoc(r.id))}>
                <div className="vt-card-top">
                  <DocBadge type={r.docType} title={r.title} size={46} />
                  <VaultStatus status={r.status} label={r.statusLabel} />
                </div>
                <div className="vt-card-title">{r.title}{r.version > 1 && <span className="vt-ver">v{r.version}</span>}</div>
                <div className="vt-card-meta">
                  <span><Icon name={CAT_ICON[r.category as Cat] ?? 'folder'} size={13} />{r.categoryLabel}</span>
                  <span><Icon name="calendar" size={13} />{formatDate(r.uploadedAt)}</span>
                </div>
                {r.status === 'REJECTED' && r.rejectionReason && <div className="pp-err vt-card-err"><Icon name="alert" size={13} />{r.rejectionReason}</div>}
                <div className="vt-card-foot">{actions(r, true)}</div>
              </div>
            ))}
            <button type="button" className="vt-card vt-card-add" onClick={() => setUploading({})}>
              <span className="vt-add-ic"><Icon name="plus" size={20} /></span>
              <b>Upload document</b>
              <span className="faint">PDF, JPG or PNG up to 10 MB</span>
            </button>
          </div>
        )}
      </div>

      <div className="wk-hint">
        <Icon name="shield" size={14} />
        <span>Only you and HR can open these files. Government ID and bank documents are checked by HR; you can delete your own uploads until they are verified.</span>
      </div>

      {uploading && (
        <UploadModal
          uk={uk}
          options={uploadOptions}
          existing={all}
          initialType={uploading.docType}
          onClose={() => setUploading(null)}
          onSubmit={(v) => up.mutateAsync(toUpload(v))}
        />
      )}
      {removing && (
        <ConfirmDialog title={`Delete ${removing.title}?`} body="The file is removed from your vault. HR keeps an audit record." danger confirmLabel="Delete" busy={rm.isPending} onClose={() => setRemoving(null)} onConfirm={() => rm.mutate(removing)} />
      )}
    </div>
  );
}

/** Upload document: pick the type as badge tiles, drop / browse the file (with preview), then title and tags. */
function UploadModal({ uk, options, existing, initialType, onClose, onSubmit }: { uk: boolean; options: UploadOption[]; existing: VaultRow[]; initialType?: string; onClose: () => void; onSubmit: (v: Record<string, unknown>) => Promise<unknown> }) {
  const { toastError } = useToast();
  const [docType, setDocType] = useState<string>(() => (initialType && options.some((o) => o.value === initialType) ? initialType : ''));
  const [file, setFile] = useState<File | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (file && file.type.startsWith('image/') ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const groups = useMemo(() => {
    const m = new Map<string, UploadOption[]>();
    for (const o of options) m.set(o.group, [...(m.get(o.group) ?? []), o]);
    return [...m.entries()];
  }, [options]);
  const chosen = options.find((o) => o.value === docType);
  const replaces = chosen && !uk && SINGLE_INSTANCE.has(chosen.value) ? existing.find((d) => d.docType === chosen.value && d.status !== 'SUPERSEDED') : undefined;

  const pick = (f: File | null | undefined) => {
    if (!f) return;
    if (!(f.type === 'application/pdf' || f.type.startsWith('image/'))) return setFileErr('Choose a PDF or an image (JPG, PNG).');
    if (f.size > MAX_BYTES) return setFileErr(`That file is ${fmtSize(f.size)}. The limit is 10 MB.`);
    setFileErr(null);
    setFile(f);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    pick(e.dataTransfer.files?.[0]);
  };

  const submit = async () => {
    setTried(true);
    if (!docType || !file) return;
    setBusy(true);
    try {
      const f = await uploadFile(file, 'vault');
      await onSubmit({ docType, fileId: f.id, title: title.trim() || undefined, tags: tags.trim() || undefined, expiresOn: expiresOn || undefined });
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={<DialogTitle icon="upload">Upload document</DialogTitle>}
      onClose={onClose}
      wide
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            <Icon name={busy ? 'hourglass' : 'upload'} size={15} />{busy ? 'Uploading…' : 'Upload'}
          </button>
        </>
      }
    >
      <div className="dialog-body vt-up">
        <div className="vt-up-step">
          <div className="vt-up-h"><span className="vt-up-n">1</span>Folder / category<span className="vt-req">*</span></div>
          <div className="vt-types">
            {groups.map(([g, list]) => (
              <div key={g} className="vt-type-group">
                <div className="vt-type-g">{g}</div>
                <div className="vt-type-row">
                  {list.map((o) => (
                    <button key={o.value} type="button" className={`vt-type${o.value === docType ? ' on' : ''}`} onClick={() => setDocType(o.value)} aria-pressed={o.value === docType} title={o.label}>
                      <DocBadge type={o.badge} size={26} />
                      <span>{o.name}</span>
                      {o.value === docType && <Icon name="check" size={13} />}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {tried && !docType && <div className="pp-err">Choose what you are uploading.</div>}
          {replaces && (
            <div className="wk-banner is-warn vt-up-note">
              <Icon name="history" size={15} />
              <span>You already have a {chosen!.name}{replaces.version > 1 ? ` (v${replaces.version})` : ''}. This upload becomes the new version and HR verifies it again.</span>
            </div>
          )}
        </div>

        <div className="vt-up-step">
          <div className="vt-up-h"><span className="vt-up-n">2</span>File<span className="vt-req">*</span></div>
          <input ref={input} type="file" accept=".pdf,image/*" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          {file ? (
            <div className="vt-file">
              {preview ? <img src={preview} alt="" className="vt-file-thumb" /> : <span className="vt-file-pdf"><Icon name="fileText" size={22} /><b>PDF</b></span>}
              <div className="vt-file-text">
                <b title={file.name}>{file.name}</b>
                <span className="faint">{fmtSize(file.size)} · ready to upload</span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => input.current?.click()} disabled={busy}><Icon name="refresh" size={14} />Replace</button>
              <button type="button" className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setFile(null)} disabled={busy} aria-label="Remove file"><Icon name="x" size={14} /></button>
            </div>
          ) : (
            <div
              className={`vt-drop${drag ? ' on' : ''}${tried && !file ? ' err' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => input.current?.click()}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.current?.click())}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={onDrop}
            >
              <span className="vt-drop-ic"><Icon name="upload" size={22} /></span>
              <b>Drag & drop your file here, or <u>browse</u></b>
              <span className="faint">{uk ? 'PDF, JPG or PNG up to 10 MB. Passports and qualifications are verified by HR.' : 'PDF, JPG or PNG up to 10 MB. Government ID and education documents are verified by HR.'}</span>
            </div>
          )}
          {fileErr && <div className="pp-err">{fileErr}</div>}
          {tried && !file && !fileErr && <div className="pp-err">Add the file to upload.</div>}
        </div>

        <div className="vt-up-step">
          <div className="vt-up-h"><span className="vt-up-n">3</span>Details <span className="faint vt-opt">optional</span></div>
          <div className="vt-up-fields">
            <div className="field">
              <label htmlFor="vt-title">Title</label>
              <input id="vt-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={chosen ? `Defaults to "${chosen.name}"` : 'Defaults to the document type'} maxLength={120} />
            </div>
            <div className="field">
              <label htmlFor="vt-tags">Tags</label>
              <input id="vt-tags" className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. 2024, original" />
            </div>
            <div className="field">
              <label htmlFor="vt-expires">Valid until</label>
              <input id="vt-expires" type="date" className="input" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
              <span className="faint" style={{ fontSize: 12 }}>Passport, visa, licence: you are reminded before it expires</span>
            </div>
          </div>
        </div>

        <div className="wk-hint">
          <Icon name="lock" size={14} />
          <span>Visible only to you and HR.</span>
        </div>
      </div>
    </Modal>
  );
}
