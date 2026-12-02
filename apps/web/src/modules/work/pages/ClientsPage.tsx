import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CLIENT_GST_REG_TYPES, CLIENT_GST_STATES, PROJECT_STATUS_LABELS, UK_CLIENT_COUNTRIES, formatINR, formatUkVatNumber, ukCountryName, type ClientDetail, type ClientRow } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef } from '@/components/form';
import { Icon } from '@/components/icons';
import { DataTable, Pager, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, StatusTag, Tag, humanize } from '@/components/ui';
import { workApi, workKeys } from '../api';
import { CloseButton, DialogTitle, Drawer, DocumentsList, HealthPill, Monogram, PillTabs, SearchBox, WorkHero } from '../components';
import '../work.css';

type Status = 'ALL' | 'ACTIVE' | 'INACTIVE';

export default function ClientsPage() {
  const gb = useMe().region === 'GB';
  const [status, setStatus] = useState<Status>('ALL');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ClientRow | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({ queryKey: [...workKeys.clients, status, q, page], queryFn: () => workApi.clients({ status, q: q || undefined, page, pageSize: 25 }) });
  const c = list.data?.counts;
  const columns: Column<ClientRow>[] = [
    {
      key: 'n',
      header: 'Client',
      render: (r) => (
        <div className="wk-proj">
          <Monogram text={r.code} seed={r.code} />
          <div className="wk-proj-text">
            <div className="wk-proj-name">{r.name}</div>
            <div className="wk-proj-meta"><span className="wk-key">{r.code}</span>{r.legalName && <span>{r.legalName}</span>}</div>
          </div>
        </div>
      ),
    },
    gb
      ? { key: 'g', header: 'VAT number', render: (r) => (r.isInternal ? <Tag>Internal</Tag> : r.gstin ? (r.countryCode === 'GB' ? formatUkVatNumber(r.gstin) : r.gstin) : <span className="faint">Not VAT registered</span>) }
      : { key: 'g', header: 'GSTIN', render: (r) => (r.isInternal ? <Tag>Internal</Tag> : r.gstin ?? <span className="faint">{humanize(r.gstRegType)}</span>) },
    gb ? { key: 's', header: 'Country', render: (r) => ukCountryName(r.countryCode) } : { key: 's', header: 'State', render: (r) => r.stateName ?? (r.countryCode !== 'IN' ? r.countryCode : '—') },
    { key: 'e', header: 'Billing emails', render: (r) => (r.billingEmails.length ? r.billingEmails.join(', ') : '—') },
    { key: 'r', header: 'Rate / hour', num: true, render: (r) => (r.defaultRatePerHourPaise != null ? formatINR(r.defaultRatePerHourPaise) : '—') },
    { key: 'p', header: 'Projects', num: true, render: (r) => <span className="wk-hours tnum"><b>{r.activeProjects}</b><span className="wk-hours-sep">/</span><span>{r.totalProjects}</span></span> },
    { key: 'st', header: 'Status', render: (r) => <HealthPill kind={r.status === 'ACTIVE' ? 'good' : 'idle'}>{humanize(r.status)}</HealthPill> },
    { key: 'go', header: '', width: '40px', render: () => <span className="wk-row-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span> },
  ];
  return (
    <div data-screen-label="Clients" className="stack wk-page" style={{ gap: 20 }}>
      <WorkHero
        icon="building"
        title="Clients"
        sub={gb ? 'Client master for projects and VAT invoices: legal name, VAT number, country, billing emails and default hourly rate.' : 'Client master for projects and GST invoices: legal name, GSTIN, place of supply, billing emails and default hourly rate.'}
        actions={<button className="btn btn-primary" onClick={() => setEditing('new')}><Icon name="plus" size={15} />Add client</button>}
      />
      <div className="pcard wk-list-card">
        <div className="wk-filterbar">
          <PillTabs<Status>
            label="Client status"
            value={status}
            onChange={(s) => { setStatus(s); setPage(1); }}
            tabs={[
              { value: 'ALL', label: 'All', icon: 'grid', count: c?.ALL },
              { value: 'ACTIVE', label: 'Active', icon: 'checkCircle', count: c?.ACTIVE },
              { value: 'INACTIVE', label: 'Inactive', icon: 'pause', count: c?.INACTIVE },
            ]}
          />
          <SearchBox placeholder={gb ? 'Search name, code or VAT number' : 'Search name, code or GSTIN'} value={q} onChange={(v) => { setQ(v); setPage(1); }} />
        </div>
        {list.error ? (
          <ErrorBlock error={list.error} retry={() => void list.refetch()} />
        ) : (
          <div className={`ptable wk-ptable${list.isFetching && !list.isLoading ? ' busy' : ''}`}>
            <DataTable columns={columns} rows={list.data?.items} loading={list.isLoading} rowKey={(r) => r.id} onRowClick={(r) => setOpenId(r.id)} empty="No clients yet." />
          </div>
        )}
        {list.data && <div className="wk-list-foot"><Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} /></div>}
      </div>
      {editing && <ClientForm client={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {openId && <ClientDrawer id={openId} onClose={() => setOpenId(null)} onEdit={(r) => setEditing(r)} />}
    </div>
  );
}

function ClientForm({ client, onClose }: { client: ClientRow | null; onClose: () => void }) {
  const gb = useMe().region === 'GB';
  const save = useAction(
    (b: Record<string, unknown>) => (client ? workApi.updateClient(client.id, b) : workApi.createClient(b)),
    { success: (r) => (client ? 'Client updated' : 'Client added') + (r.warning ? ` · ${r.warning}` : ''), invalidate: [workKeys.clients, ['work', 'client'], ['lookups']] },
  );
  // UK (GB): VAT number + country instead of GST registration / state / PAN.
  const ukFields: FieldDef[] = [
    { name: 'name', label: 'Client name', type: 'text', required: true },
    { name: 'legalName', label: 'Legal name', type: 'text' },
    { name: 'isInternal', label: 'Internal (non-billable, no VAT)', type: 'checkbox', span: 2 },
    { name: 'countryCode', label: 'Country', type: 'select', options: UK_CLIENT_COUNTRIES.map((c) => ({ value: c.code, label: c.name })), required: true, showIf: (v) => !v.isInternal },
    {
      name: 'gstin',
      label: 'VAT number',
      type: 'text',
      placeholder: 'Optional, e.g. GB123456789',
      showIf: (v) => !v.isInternal,
    },
    { name: 'address', label: 'Billing address', type: 'area', span: 2 },
    { name: 'city', label: 'Town / city', type: 'text' },
    { name: 'pincode', label: 'Postcode', type: 'text' },
    { name: 'billingEmails', label: 'Billing emails', type: 'text', span: 2, placeholder: 'accounts@client.co.uk, finance@client.co.uk', showIf: (v) => !v.isInternal },
    { name: 'rate', label: 'Default rate per hour (£)', type: 'money', showIf: (v) => !v.isInternal },
    { name: 'paymentTermsDays', label: 'Payment terms (days)', type: 'number' },
    { name: 'contactName', label: 'Contact person', type: 'text' },
    { name: 'contactPhone', label: 'Contact phone', type: 'text' },
  ];
  const fields: FieldDef[] = gb ? ukFields : [
    { name: 'name', label: 'Client name', type: 'text', required: true },
    { name: 'legalName', label: 'Legal name', type: 'text' },
    { name: 'isInternal', label: 'Internal (non-billable, no GST)', type: 'checkbox', span: 2 },
    { name: 'gstRegType', label: 'GST registration', type: 'select', options: CLIENT_GST_REG_TYPES.map((t) => ({ value: t, label: humanize(t) })), required: true, showIf: (v) => !v.isInternal },
    { name: 'gstin', label: 'GSTIN', type: 'text', placeholder: '24ABCDE1234F1Z5', showIf: (v) => !v.isInternal && v.gstRegType !== 'UNREGISTERED' && v.gstRegType !== 'OVERSEAS' },
    { name: 'stateCode', label: 'State (place of supply)', type: 'select', options: CLIENT_GST_STATES.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` })), showIf: (v) => !v.isInternal && v.gstRegType !== 'OVERSEAS' },
    { name: 'pan', label: 'PAN', type: 'text', showIf: (v) => !v.isInternal },
    { name: 'address', label: 'Billing address', type: 'area', span: 2 },
    { name: 'city', label: 'City', type: 'text' },
    { name: 'pincode', label: 'PIN code', type: 'text' },
    { name: 'billingEmails', label: 'Billing emails', type: 'text', span: 2, placeholder: 'accounts@client.com, cfo@client.com', showIf: (v) => !v.isInternal },
    { name: 'rate', label: 'Default rate per hour (₹)', type: 'money', showIf: (v) => !v.isInternal },
    { name: 'paymentTermsDays', label: 'Payment terms (days)', type: 'number' },
    { name: 'contactName', label: 'Contact person', type: 'text' },
    { name: 'contactPhone', label: 'Contact phone', type: 'text' },
  ];
  return (
    <FormModal
      title={<DialogTitle icon={client ? 'pen' : 'building'}>{client ? `Edit ${client.name}` : 'Add client'}</DialogTitle>}
      submitLabel={client ? 'Save' : 'Add client'}
      wide
      fields={fields}
      initial={
        client
          ? {
              ...client,
              billingEmails: client.billingEmails.join(', '),
              rate: client.defaultRatePerHourPaise != null ? String(client.defaultRatePerHourPaise / 100) : '',
              paymentTermsDays: String(client.paymentTermsDays),
            }
          : gb
            ? { countryCode: 'GB', paymentTermsDays: '30' }
            : { gstRegType: 'REGULAR', paymentTermsDays: '15' }
      }
      onSubmit={(v) =>
        gb
          ? save.mutateAsync({
              name: v.name,
              legalName: v.legalName,
              isInternal: !!v.isInternal,
              gstin: v.isInternal ? null : v.gstin || null,
              countryCode: v.isInternal ? 'GB' : (v.countryCode ?? 'GB'),
              address: v.address,
              city: v.city,
              pincode: v.pincode,
              billingEmails: v.isInternal ? [] : String(v.billingEmails ?? '').split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean),
              defaultRatePerHourPaise: v.isInternal ? null : (v.rate ?? null),
              paymentTermsDays: v.paymentTermsDays ?? 30,
              contactName: v.contactName,
              contactPhone: v.contactPhone,
            })
          : save.mutateAsync({
          name: v.name,
          legalName: v.legalName,
          isInternal: !!v.isInternal,
          gstRegType: v.isInternal ? 'UNREGISTERED' : v.gstRegType,
          gstin: v.isInternal ? null : v.gstin,
          stateCode: v.isInternal ? null : v.stateCode,
          countryCode: client?.countryCode ?? 'IN',
          pan: v.pan,
          address: v.address,
          city: v.city,
          pincode: v.pincode,
          billingEmails: v.isInternal ? [] : String(v.billingEmails ?? '').split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean),
          defaultRatePerHourPaise: v.isInternal ? null : (v.rate ?? null),
          paymentTermsDays: v.paymentTermsDays ?? 15,
          contactName: v.contactName,
          contactPhone: v.contactPhone,
        })
      }
      onClose={onClose}
    />
  );
}

function ClientDrawer({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (r: ClientRow) => void }) {
  const gb = useMe().region === 'GB';
  const q = useQuery({ queryKey: workKeys.client(id), queryFn: () => workApi.client(id) });
  const inv = [workKeys.client(id), workKeys.clients];
  const [confirmDelete, setConfirmDelete] = useState(false);
  const setStatus = useAction((s: 'ACTIVE' | 'INACTIVE') => workApi.setClientStatus(id, s), { success: (_r, s) => (s === 'ACTIVE' ? 'Client reactivated' : 'Client deactivated'), invalidate: inv });
  const remove = useAction(() => workApi.removeClient(id), { success: 'Client deleted', invalidate: [workKeys.clients], onSuccess: onClose });
  const addDoc = useAction((d: { fileId: string; title?: string; kind: string }) => workApi.addClientDoc(id, d), { success: 'Added to client vault', invalidate: inv });
  const removeDoc = useAction((docId: string) => workApi.removeClientDoc(id, docId), { success: 'Document removed', invalidate: inv });
  const c: ClientDetail | undefined = q.data;
  return (
    <Drawer onClose={onClose} label="Client">
      {q.isLoading ? (
        <Loading />
      ) : q.error || !c ? (
        <ErrorBlock error={q.error} />
      ) : (
        <>
          <div className="wk-drawer-head">
            <Monogram text={c.code} seed={c.code} size={46} />
            <div className="wk-drawer-head-main">
              <div className="wk-drawer-kicker"><span className="wk-key">{c.code}</span>{c.isInternal && <span>Internal</span>}</div>
              <h3 className="wk-drawer-title">{c.name}</h3>
              {c.legalName && <div className="faint" style={{ fontSize: 13, marginTop: 2 }}>{c.legalName}</div>}
            </div>
            <CloseButton onClose={onClose} />
          </div>
          <div className="wk-kv wk-kv-premium">
            <span><Icon name="activity" size={14} />Status</span><span><HealthPill kind={c.status === 'ACTIVE' ? 'good' : 'idle'}>{humanize(c.status)}</HealthPill></span>
            {gb ? (
              <>
                <span><Icon name="receipt" size={14} />VAT number</span><span>{c.isInternal ? 'Not applicable' : c.gstin ? (c.countryCode === 'GB' ? formatUkVatNumber(c.gstin) : c.gstin) : 'Not VAT registered'}</span>
                <span><Icon name="globe" size={14} />Country</span><span>{ukCountryName(c.countryCode)}{!c.isInternal && c.countryCode !== 'GB' ? ' · outside the scope of UK VAT (reverse charge)' : ''}</span>
              </>
            ) : (
              <>
                <span><Icon name="receipt" size={14} />GST</span><span>{c.isInternal ? 'Not applicable' : `${humanize(c.gstRegType)}${c.gstin ? ` · ${c.gstin}` : ''}`}</span>
                <span><Icon name="mapPin" size={14} />Place of supply</span><span>{c.stateName ? `${c.stateCode} · ${c.stateName}` : '—'}</span>
                <span><Icon name="idCard" size={14} />PAN</span><span>{c.pan ?? '—'}</span>
              </>
            )}
            <span><Icon name="building" size={14} />Address</span><span>{[c.address, c.city, c.pincode].filter(Boolean).join(', ') || '—'}</span>
            <span><Icon name="send" size={14} />Billing emails</span><span>{c.billingEmails.join(', ') || '—'}</span>
            <span><Icon name="wallet" size={14} />Default rate</span><span>{c.defaultRatePerHourPaise != null ? `${formatINR(c.defaultRatePerHourPaise)} / hour` : '—'}</span>
            <span><Icon name="calendar" size={14} />Payment terms</span><span>{c.paymentTermsDays} days</span>
            <span><Icon name="phone" size={14} />Contact</span><span>{[c.contactName, c.contactPhone].filter(Boolean).join(' · ') || '—'}</span>
          </div>
          <div className="wk-dsec">
            <div className="wk-section-title"><Icon name="folder" size={14} />Projects · {c.projects.length}</div>
            <div className="wk-git-list">
              {c.projects.map((p) => (
                <div key={p.id} className="wk-git-row">
                  <Monogram text={p.key} seed={p.key} size={28} />
                  <Link className="wk-git-title" to={p.status === 'ARCHIVED' ? '/archive' : `/projects/${p.id}`}>{p.name} · {p.key}</Link>
                  <StatusTag status={p.status} label={PROJECT_STATUS_LABELS[p.status]} />
                </div>
              ))}
            </div>
            {!c.projects.length && <div className="wk-docs-empty"><Icon name="folder" size={16} />No projects yet.</div>}
          </div>
          <div className="wk-dsec">
            <div className="wk-section-title"><Icon name="lock" size={14} />Client vault (MSA, NDA, SOW)</div>
            <DocumentsList docs={c.vault} uploadCategory="client-vault" onUpload={(d) => addDoc.mutateAsync({ ...d, kind: d.kind === 'REQUIREMENT' ? 'CONTRACT' : d.kind })} onRemove={(d) => removeDoc.mutate(d.id)} removeClientDocs emptyText="No vault documents yet." />
          </div>
          <div className="wk-drawer-foot" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={() => onEdit(c)}><Icon name="pen" size={15} />Edit</button>
            <button className="btn btn-secondary" onClick={() => setStatus.mutate(c.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE')}>
              <Icon name={c.status === 'ACTIVE' ? 'pause' : 'play'} size={15} />{c.status === 'ACTIVE' ? 'Deactivate' : 'Reactivate'}
            </button>
            {c.totalProjects === 0 && <button className="btn btn-ghost wk-danger-ghost" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} />Delete</button>}
          </div>
          {confirmDelete && <ConfirmDialog title={<DialogTitle icon="trash">{`Delete ${c.name}?`}</DialogTitle>} body="Only clients without projects or invoices can be deleted." danger confirmLabel="Delete" onClose={() => setConfirmDelete(false)} onConfirm={() => remove.mutate(undefined)} />}
        </>
      )}
    </Drawer>
  );
}
