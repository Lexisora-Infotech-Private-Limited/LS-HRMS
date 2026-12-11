import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  IDLE_REASON_KIND_LABEL,
  IDLE_REASON_KINDS,
  IDLE_REASON_NOTE_LABEL,
  IDLE_REASON_NOTES,
  idleReasonTree,
  type IdleReasonInput,
  type IdleReasonKind,
  type IdleReasonNoteMode,
  type IdleReasonRow,
  type IdleReasonsAdmin,
} from '@lexisora/shared';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Tag } from '@/components/ui';
import { Icon } from '@/components/icons';
import { del, get, patch, post } from '@/lib/api';
import { useAction } from '@/lib/query';
import { RcHero } from '@/modules/people/recruit-ui';
import { IdleReasonPicker } from '../IdleReasonPicker';
import { HrSwitch } from './HrKit';
import '../time.css';

const KEY = ['idle-reasons', 'admin'] as const;
const KIND_TONE: Record<IdleReasonKind, 'accent' | 'outline' | 'neutral' | 'danger'> = { GROUP: 'neutral', WORK: 'accent', BREAK: 'outline', IDLE: 'danger' };

type Draft = IdleReasonInput & { id?: string };
const blank = (parentId: string | null): Draft => ({ parentId, label: '', kind: parentId ? 'WORK' : 'GROUP', note: 'NONE', pickCoworker: false, roleIds: [], sortOrder: 50, active: true });

/**
 * Admin › Idle reasons: the buttons of the "You've been idle" popup in the desktop tracker and the web.
 * Top-level buttons are groups (Meeting, Break, or a new one like "Activity") or options (Others); each
 * option says how the time counts, whether a note / coworker is asked, and which roles see it.
 */
export default function IdleReasonsPage() {
  const q = useQuery({ queryKey: KEY, queryFn: () => get<IdleReasonsAdmin>('/idle-reasons') });
  const [edit, setEdit] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<IdleReasonRow | null>(null);
  const [previewRole, setPreviewRole] = useState('');
  const inv = { invalidate: [KEY, ['idle-reasons', 'me']] };
  const save = useAction((d: Draft) => (d.id ? patch<IdleReasonRow>(`/idle-reasons/${d.id}`, strip(d)) : post<IdleReasonRow>('/idle-reasons', strip(d))), {
    ...inv,
    success: (r) => `“${r.label}” saved · trackers and web popups update now`,
    onSuccess: () => setEdit(null),
  });
  const toggle = useAction((r: IdleReasonRow) => patch<IdleReasonRow>(`/idle-reasons/${r.id}`, { active: !r.active }), { ...inv, success: (r) => `“${r.label}” ${r.active ? 'shown' : 'hidden'}` });
  const remove = useAction((r: IdleReasonRow) => del(`/idle-reasons/${r.id}`), { ...inv, success: 'Removed', onSuccess: () => setRemoving(null) });

  const data = q.data;
  const rows = data?.reasons ?? [];
  const roleName = useMemo(() => new Map((data?.roles ?? []).map((r) => [r.id, r.name])), [data]);
  const tops = rows.filter((r) => !r.parentId);
  const groups = tops.filter((r) => r.kind === 'GROUP');
  const childrenOf = (id: string) => rows.filter((r) => r.parentId === id);
  const preview = idleReasonTree(rows, previewRole || null);

  if (q.isLoading) return <Loading />;
  if (q.isError || !data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;

  const row = (r: IdleReasonRow, child = false) => (
    <div key={r.id} className="list-row" style={{ alignItems: 'center', gap: 10, paddingLeft: child ? 28 : undefined, opacity: r.active ? 1 : 0.55 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <b>{r.label}</b>
        {r.kind === 'GROUP' ? ' ›' : ''}
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
          <Tag tone={KIND_TONE[r.kind]}>{IDLE_REASON_KIND_LABEL[r.kind]}</Tag>
          {r.kind !== 'GROUP' && r.note !== 'NONE' && <Tag>{IDLE_REASON_NOTE_LABEL[r.note]}</Tag>}
          {r.pickCoworker && <Tag>Pick a coworker</Tag>}
          <Tag>{r.roleIds.length ? r.roleIds.map((id) => roleName.get(id) ?? 'Removed role').join(', ') : 'Everyone'}</Tag>
          {r.isSystem && <Tag>Built-in</Tag>}
        </div>
      </div>
      <HrSwitch checked={r.active} label={`Show “${r.label}”`} disabled={toggle.isPending} onChange={() => toggle.mutate(r)} />
      {r.kind === 'GROUP' && (
        <button className="btn btn-ghost btn-sm" onClick={() => setEdit(blank(r.id))}>
          <Icon name="plus" size={14} /> Option
        </button>
      )}
      <button className="btn btn-secondary btn-sm" onClick={() => setEdit({ ...r })}>Edit</button>
      {!r.isSystem && (
        <button className="btn btn-ghost btn-sm" aria-label={`Remove ${r.label}`} onClick={() => setRemoving(r)}>
          <Icon name="trash" size={14} />
        </button>
      )}
    </div>
  );

  return (
    <div data-screen-label="Idle reasons" className="stack rc-page em-page hr-page" style={{ gap: 18 }}>
      <RcHero
        icon="hourglass"
        title="Idle reasons"
        sub="The buttons people see in the “You've been idle” popup, in the desktop tracker and on the web. Add a group (e.g. Activity) with options (e.g. Fun Friday), choose how the time counts and which roles see it."
        actions={
          <button className="btn btn-primary" onClick={() => setEdit(blank(null))}>
            <Icon name="plus" size={15} /> Add button
          </button>
        }
      />
      <div className="time-appr ta-split">
        <div className="pcard stack" style={{ gap: 0 }}>
          {tops.map((t) => (
            <div key={t.id}>
              {row(t)}
              {t.kind === 'GROUP' && childrenOf(t.id).map((c) => row(c, true))}
            </div>
          ))}
        </div>
        <div className="pcard stack" style={{ gap: 10, alignSelf: 'start' }}>
          <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <b>Preview</b>
            <select className="input" style={{ width: 'auto' }} value={previewRole} onChange={(e) => setPreviewRole(e.target.value)} aria-label="Preview as role">
              <option value="">Role: everyone-only buttons</option>
              {data.roles.map((r) => (
                <option key={r.id} value={r.id}>As {r.name}</option>
              ))}
            </select>
          </div>
          <div className="faint" style={{ fontSize: 13 }}>You've been idle for 5 minutes · what were you doing?</div>
          {preview.length ? <IdleReasonPicker key={previewRole} reasons={preview} busy={false} onPick={() => undefined} /> : <div className="faint">No buttons for this role.</div>}
        </div>
      </div>

      {edit && (
        <EditDialog
          draft={edit}
          groups={groups.filter((g) => g.id !== edit.id)}
          roles={data.roles}
          hasOptions={!!edit.id && childrenOf(edit.id).length > 0}
          busy={save.isPending}
          onClose={() => setEdit(null)}
          onSave={(d) => save.mutate(d)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove “${removing.label}”?`}
          body="It disappears from everyone's idle popup. Time already answered with it stays as it was."
          danger
          confirmLabel="Remove"
          busy={remove.isPending}
          onClose={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing)}
        />
      )}
    </div>
  );
}

function strip(d: Draft) {
  const { id: _id, ...rest } = d as Draft & { isSystem?: boolean };
  delete (rest as { isSystem?: boolean }).isSystem;
  return rest;
}

function EditDialog({
  draft,
  groups,
  roles,
  hasOptions,
  busy,
  onClose,
  onSave,
}: {
  draft: Draft;
  groups: IdleReasonRow[];
  roles: { id: string; name: string }[];
  hasOptions: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (d: Draft) => void;
}) {
  const [d, setD] = useState<Draft>(draft);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const isGroup = d.kind === 'GROUP';
  const err = !d.label.trim() ? 'Give it a name' : isGroup && d.parentId ? 'A group can only be a top-level button' : null;
  const toggleRole = (id: string) => set('roleIds', d.roleIds.includes(id) ? d.roleIds.filter((x) => x !== id) : [...d.roleIds, id]);

  return (
    <Modal
      title={d.id ? `Edit “${draft.label}”` : d.parentId ? 'Add option' : 'Add button'}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !!err} onClick={() => onSave({ ...d, label: d.label.trim() })}>Save</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="field">
          <label htmlFor="ir-label">Name on the button</label>
          <input id="ir-label" className="input" maxLength={40} autoFocus value={d.label} placeholder="e.g. Fun Friday" onChange={(e) => set('label', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="ir-parent">Where</label>
          <select id="ir-parent" className="input" value={d.parentId ?? ''} disabled={isGroup} onChange={(e) => set('parentId', e.target.value || null)}>
            <option value="">Top-level button</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>Inside “{g.label}”</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="ir-kind">What it does</label>
          <select id="ir-kind" className="input" value={d.kind} disabled={hasOptions} onChange={(e) => set('kind', e.target.value as IdleReasonKind)}>
            {IDLE_REASON_KINDS.filter((k) => k !== 'GROUP' || !d.parentId).map((k) => (
              <option key={k} value={k}>{IDLE_REASON_KIND_LABEL[k]}</option>
            ))}
          </select>
          {hasOptions && <div className="field-hint">This group has options inside, so it stays a group.</div>}
        </div>
        {!isGroup && (
          <>
            <div className="field">
              <label htmlFor="ir-note">Ask for a note</label>
              <select id="ir-note" className="input" value={d.note} onChange={(e) => set('note', e.target.value as IdleReasonNoteMode)}>
                {IDLE_REASON_NOTES.map((n) => (
                  <option key={n} value={n}>{IDLE_REASON_NOTE_LABEL[n]}</option>
                ))}
              </select>
            </div>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={d.pickCoworker} onChange={(e) => set('pickCoworker', e.target.checked)} />
              Pick a coworker (saved as “{d.label || 'Name'} with …”)
            </label>
          </>
        )}
        <div className="field">
          <label>Who sees it</label>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {roles.map((r) => (
              <label key={r.id} className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={d.roleIds.includes(r.id)} onChange={() => toggleRole(r.id)} />
                {r.name}
              </label>
            ))}
          </div>
          <div className="field-hint">{d.roleIds.length ? 'Only these roles see it.' : 'No role ticked = everyone sees it.'}</div>
        </div>
        <div className="field">
          <label htmlFor="ir-order">Order (smaller comes first)</label>
          <input id="ir-order" className="input" type="number" min={0} max={999} style={{ width: 120 }} value={d.sortOrder} onChange={(e) => set('sortOrder', Number(e.target.value) || 0)} />
        </div>
        {err && <div className="field-error">{err}</div>}
      </div>
    </Modal>
  );
}
