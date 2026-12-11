import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CompanyProfile, VCardAccessDto } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef } from '@/components/form';
import { ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { peopleApi, peopleKeys } from '../api';
import { RC_DLG, RcDlgTitle } from '../recruit-ui';
import '../people.css';
import '../designer-premium.css';

const MODE_LABELS = { EVERYONE: 'Everyone', ROLES: 'Selected roles', EMPLOYEES: 'Selected employees' } as const;

/** Who gets a digital visiting card. People outside the setting lose the menu entry and their public link stops working. Lives in the visiting card designer. */
export function VisitingCardAccessPanel() {
  const q = useQuery({ queryKey: peopleKeys.vcardAccess, queryFn: () => peopleApi.vcardAccess() });
  const emps = useQuery({ queryKey: [...peopleKeys.employees, 'vcard-picker'], queryFn: () => peopleApi.employees({ pageSize: 200, tab: 'all' }) });
  const [editing, setEditing] = useState(false);

  if (q.error) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Loading />;
  const a = q.data;
  const roleName = (k: string) => a.roleOptions.find((r) => r.key === k)?.name ?? k;
  const empName = (id: string) => emps.data?.items.find((e) => e.id === id)?.fullName ?? 'Employee';

  return (
    <>
      <section className="hrd-access">
        <div className="hrd-access-h">
          <span className="hrd-access-ic" aria-hidden="true"><Icon name={a.mode === 'EVERYONE' ? 'users' : a.mode === 'ROLES' ? 'key' : 'user'} size={20} /></span>
          <div className="hrd-access-t">
            <small>Visiting card access</small>
            <b>{MODE_LABELS[a.mode]}</b>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>Change</button>
        </div>
        <div className="hrd-access-body">
          {a.mode === 'EVERYONE' && <div className="hrd-access-all"><Icon name="checkCircle" size={16} />Every employee has a visiting card.</div>}
          {a.mode === 'ROLES' && (
            <div className="hrd-chips">
              {a.roles.map((r) => <span key={r} className="hrd-chip"><Icon name="key" size={13} />{roleName(r)}</span>)}
            </div>
          )}
          {a.mode === 'EMPLOYEES' && (
            <div className="hrd-chips">
              {a.employeeIds.map((id) => <span key={id} className="hrd-chip"><Icon name="user" size={13} />{empName(id)}</span>)}
            </div>
          )}
          <div className="hrd-access-note">
            <Icon name="alert" size={15} />
            <span>People who are not covered no longer see the Visiting card menu entry, and the public link on any card they already made stops working. Their card settings are kept, so it all returns if you add them back. The menu updates for them within a few minutes, or when they sign in again.</span>
          </div>
        </div>
      </section>
      {editing && <AccessModal access={a} employees={emps.data?.items.map((e) => ({ value: e.id, label: `${e.fullName} (${e.empCode})` })) ?? []} onClose={() => setEditing(false)} />}
    </>
  );
}

/** Slide-in panel opened from the ID card designer header: a phone preview of the page a scan opens, with its company details beside it. */
export function QrScanPageDrawer({ onClose }: { onClose: () => void }) {
  const company = useQuery({ queryKey: peopleKeys.companyProfile, queryFn: () => peopleApi.companyProfile() });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const c = company.data;
  const line = (label: string, v: string | undefined) => (v ? <div key={label} style={{ fontSize: 10.5, lineHeight: 1.5, overflowWrap: 'anywhere' }}><b>{label}</b> {v}</div> : null);
  return (
    <div className="dialog-backdrop" style={{ placeItems: 'stretch end', padding: 0 }}>
      <aside
        role="dialog"
        aria-modal
        aria-label="QR scan page"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ width: 'min(460px, 100%)', height: '100%', overflow: 'auto', background: 'var(--color-surface)', borderLeft: '1px solid var(--color-divider)', boxShadow: 'var(--shadow-lg)', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
      >
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div className="faint" style={{ fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase' }}>When an ID card is scanned</div>
            <div className="dialog-title">QR scan page</div>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={onClose} aria-label="Close">Close</button>
        </div>
        {c && (
          <div style={{ alignSelf: 'center', width: 230, border: '6px solid #1c1c1e', borderRadius: 26, overflow: 'hidden', background: '#fff', color: '#201f1d', boxShadow: 'var(--shadow-lg)' }} aria-label="Preview of the scan page">
            <div style={{ height: 84, background: `linear-gradient(135deg, ${c.primaryColor}, ${c.secondaryColor})`, color: '#fff', padding: '12px 14px', display: 'flex', alignItems: 'flex-end', fontWeight: 700, fontSize: 13 }}>{c.slogan || 'Your company'}</div>
            <div style={{ padding: '0 14px 14px', marginTop: -22 }}>
              <div style={{ width: 44, height: 44, borderRadius: '50%', background: '#e5e5e5', border: '3px solid #fff' }} />
              <div style={{ fontWeight: 700, fontSize: 13, marginTop: 6 }}>Employee name</div>
              <div style={{ fontSize: 10.5, opacity: 0.7 }}>Designation · Department</div>
              <div style={{ margin: '8px 0', padding: '6px 0', borderRadius: 6, textAlign: 'center', fontSize: 11, fontWeight: 700, color: '#fff', background: c.primaryColor }}>Save Contact</div>
              <div style={{ borderTop: '1px solid #e5e5e5', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {c.tagline && <div style={{ fontSize: 10.5, fontWeight: 700, color: c.secondaryColor }}>{c.tagline}</div>}
                {line('Web', c.website)}
                {line('Email', c.officeEmail)}
                {line('Phone', c.officePhone)}
                {line('Address', c.address)}
                {line('LinkedIn', c.linkedin)}
                {line('Instagram', c.instagram)}
              </div>
            </div>
          </div>
        )}
        <QrCompanyDetailsPanel />
        <div className="faint" style={{ fontSize: 12 }}>The preview is a sketch of the layout. The real page also fills in each employee’s photo and contact details.</div>
      </aside>
    </div>
  );
}

/** The company details shown on the page an ID card QR opens. Lives in the ID card designer. */
export function QrCompanyDetailsPanel() {
  const company = useQuery({ queryKey: peopleKeys.companyProfile, queryFn: () => peopleApi.companyProfile() });
  const [editingCompany, setEditingCompany] = useState(false);

  const c = company.data;
  // Phone and address fall back to the company record, so they are never "not set".
  const rows: [string, IconName, string, boolean][] = c
    ? [
        ['Website', 'globe', c.website, false],
        ['Office email', 'send', c.officeEmail, false],
        ['Office phone', 'phone', c.officePhone || 'The company phone number', !c.officePhone],
        ['Address', 'mapPin', c.address || 'The company record’s address', !c.address],
        ['LinkedIn', 'link', c.linkedin, false],
        ['Instagram', 'link', c.instagram, false],
        ['Tagline', 'sparkle', c.tagline, false],
      ]
    : [];

  return (
    <>
      <section className="hrd-access hrd-company">
        <div className="hrd-access-h">
          <span className="hrd-access-ic" aria-hidden="true"><Icon name="building" size={20} /></span>
          <div className="hrd-access-t">
            <small>ID card QR page</small>
            <b>Company details</b>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => setEditingCompany(true)} disabled={!c}>
            <Icon name="pen" size={14} />
            Change
          </button>
        </div>
        <div className="hrd-access-body">
          {c ? (
            <>
              <div className="hrd-access-note">
                <Icon name="idCard" size={15} />
                <span>Scanning an employee’s ID card opens a profile page with their photo, contact details and a Save Contact button, followed by these company details. Anything left blank is not shown.</span>
              </div>
              <dl className="hrd-co-fields">
                {rows.map(([k, icon, v, fallback]) => (
                  <div key={k} className={`hrd-co-field${v ? '' : ' empty'}${fallback ? ' fallback' : ''}`}>
                    <span className="hrd-co-ic" aria-hidden="true"><Icon name={icon} size={15} /></span>
                    <dt>{k}</dt>
                    <dd>{v || 'Not set'}</dd>
                  </div>
                ))}
                <div className="hrd-co-field">
                  <span className="hrd-co-ic" aria-hidden="true"><Icon name="sparkle" size={15} /></span>
                  <dt>Page colours</dt>
                  <dd className="hrd-co-swatches">
                    <span style={{ background: c.primaryColor }} aria-label={`Main colour ${c.primaryColor}`} />
                    <span style={{ background: c.secondaryColor }} aria-label={`Second colour ${c.secondaryColor}`} />
                    <code>{c.primaryColor} · {c.secondaryColor}</code>
                  </dd>
                </div>
              </dl>
            </>
          ) : company.error ? (
            <ErrorBlock error={company.error} retry={() => void company.refetch()} />
          ) : (
            <Loading />
          )}
        </div>
      </section>
      {editingCompany && company.data && <CompanyModal value={company.data} onClose={() => setEditingCompany(false)} />}
    </>
  );
}

function AccessModal({ access, employees, onClose }: { access: VCardAccessDto; employees: { value: string; label: string }[]; onClose: () => void }) {
  const save = useAction((b: { mode: VCardAccessDto['mode']; roles: string[]; employeeIds: string[] }) => peopleApi.saveVcardAccess(b), { success: 'Visiting card access saved', invalidate: [peopleKeys.vcardAccess] });
  // Keep people already chosen in the list even when they fall outside the first 200 shown.
  const known = new Set(employees.map((e) => e.value));
  const options = [...employees, ...access.employeeIds.filter((id) => !known.has(id)).map((id) => ({ value: id, label: 'Employee' }))];
  const fields: FieldDef[] = [
    { name: 'mode', label: 'Who gets a visiting card', type: 'select', required: true, span: 2, options: [{ value: 'EVERYONE', label: 'Everyone' }, { value: 'ROLES', label: 'Selected roles' }, { value: 'EMPLOYEES', label: 'Selected employees' }] },
    { name: 'roles', label: 'Roles', type: 'multiselect', span: 2, options: access.roleOptions.map((r) => ({ value: r.key, label: r.name })), showIf: (v) => v.mode === 'ROLES' },
    { name: 'employeeIds', label: 'Employees', type: 'multiselect', span: 2, options, showIf: (v) => v.mode === 'EMPLOYEES' },
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="key" sub="Choose who gets a digital visiting card">Visiting card access</RcDlgTitle>}
      fields={fields}
      initial={{ mode: access.mode, roles: access.roles, employeeIds: access.employeeIds }}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) =>
        save.mutateAsync({
          mode: v.mode,
          roles: v.mode === 'ROLES' ? v.roles : [],
          employeeIds: v.mode === 'EMPLOYEES' ? v.employeeIds : [],
        })
      }
    />
  );
}

function CompanyModal({ value, onClose }: { value: CompanyProfile; onClose: () => void }) {
  const save = useAction((b: CompanyProfile) => peopleApi.saveCompanyProfile(b), { success: 'Company details saved', invalidate: [peopleKeys.companyProfile] });
  const fields: FieldDef[] = [
    { name: 'website', label: 'Website', type: 'text', placeholder: 'www.yourcompany.com' },
    { name: 'officeEmail', label: 'Office email', type: 'email', placeholder: 'hr@yourcompany.com' },
    { name: 'officePhone', label: 'Office phone (blank = the company phone number)', type: 'text', placeholder: '+91 44 1234 5678' },
    { name: 'address', label: 'Address (blank = the company record’s address)', type: 'text', span: 2, placeholder: '5, Vinayagar Koil Street, Villianur, Puducherry - 605110' },
    { name: 'tagline', label: 'Tagline (words separated by |)', type: 'text', placeholder: 'People | Technology | Growth' },
    { name: 'slogan', label: 'Slogan under the company name', type: 'text', span: 2, placeholder: 'Code with Passion' },
    { name: 'linkedin', label: 'Company LinkedIn', type: 'text', placeholder: 'linkedin.com/company/…' },
    { name: 'instagram', label: 'Instagram', type: 'text', placeholder: 'instagram.com/…' },
    { name: 'primaryColor', label: 'Main colour of the page', type: 'color' },
    { name: 'secondaryColor', label: 'Second colour of the page', type: 'color' },
  ];
  return (
    <FormModal
      title="Company details for the ID card page"
      fields={fields}
      initial={value}
      submitLabel="Save"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Shown under the employee’s details when an ID card is scanned. Leave a box empty to hide it. If you leave out https://, it is added for you.</span>}
      onClose={onClose}
      onSubmit={(v) =>
        save.mutateAsync({
          website: String(v.website ?? '').trim(),
          officeEmail: String(v.officeEmail ?? '').trim(),
          officePhone: String(v.officePhone ?? '').trim(),
          address: String(v.address ?? '').trim(),
          tagline: String(v.tagline ?? '').trim(),
          slogan: String(v.slogan ?? '').trim(),
          linkedin: String(v.linkedin ?? '').trim(),
          instagram: String(v.instagram ?? '').trim(),
          primaryColor: String(v.primaryColor || value.primaryColor),
          secondaryColor: String(v.secondaryColor || value.secondaryColor),
        })
      }
    />
  );
}
