import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EMP_CODE_HINT, EMP_CODE_PATTERN, PEOPLE_BLOOD_GROUPS, PEOPLE_EMPLOYMENT_TYPE_LABELS, PEOPLE_EMPLOYMENT_TYPES, aadhaarError, formatAadhaarInput, formatDate, formatPanInput, isUk, panError, type ProfileDocumentRow, type ProfileDto, type ProfileIdentity, type VaultRow, activeTimezone } from '@lexisora/shared';
import { HttpError, authUrl } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useMe } from '@/lib/auth';
import { FormModal, type FieldDef, type FormValues } from '@/components/form';
import { Icon } from '@/components/icons';
import { opts, useLookups } from '@/components/lookups';
import { DialogTitle } from '@/components/premium';
import { DataTable, type Column } from '@/components/table';
import { Modal, Tag, type Tone } from '@/components/ui';
import { peopleApi, peopleKeys } from './api';

export const WORK_MODE_OPTIONS = [
  { value: 'OFFICE', label: 'Office (biometric)' },
  { value: 'REMOTE', label: 'Remote (web + desktop)' },
  { value: 'HYBRID', label: 'Hybrid' },
];
export const WORK_MODE_SHORT: Record<string, string> = { OFFICE: 'Office', REMOTE: 'Remote', HYBRID: 'Hybrid' };
const EMP_TYPE_OPTIONS = PEOPLE_EMPLOYMENT_TYPES.map((t) => ({ value: t, label: PEOPLE_EMPLOYMENT_TYPE_LABELS[t] }));

/** Wireframe tone for a document / employee status. */
export function statusTone(status: string): Tone {
  if (['REJECTED', 'EXITED', 'DECLINED', 'NEEDS_ATTENTION'].includes(status)) return 'danger';
  if (['PENDING', 'NOTICE_PERIOD', 'ONBOARDING', 'SUBMITTED', 'IN_PROGRESS', 'PARTIAL'].includes(status)) return 'outline';
  if (['NA', 'INTERN', 'SUPERSEDED', 'NOT_STARTED'].includes(status)) return 'neutral';
  return 'accent';
}

export function DocStatus({ status, label }: { status: string; label: string }) {
  if (status === 'NA') return <span className="faint">—</span>;
  return <Tag tone={statusTone(status)}>{label}</Tag>;
}

export const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: activeTimezone() }).format(new Date());

/**
 * PAN / Aadhaar numbers (India) on Add / Edit employee. Optional; a number left blank keeps the one on file.
 * Card images are not taken here: they go through the Documents vault.
 */
function identityFields(onFile: ProfileIdentity | null): FieldDef[] {
  return [
    {
      name: 'aadhaarNumber',
      label: 'Aadhaar number',
      type: 'text',
      placeholder: '1234 5678 9012',
      inputMode: 'numeric',
      maxLength: 14,
      format: formatAadhaarInput,
      validate: (v) => (v ? aadhaarError(v) : null),
      hint: onFile?.aadhaarMasked ? `On file: ${onFile.aadhaarMasked} · leave blank to keep` : '12 digits, as printed on the card',
    },
    {
      name: 'panNumber',
      label: 'PAN number',
      type: 'text',
      placeholder: 'ABCPE1234F',
      maxLength: 10,
      format: formatPanInput,
      validate: (v) => (v ? panError(v) : null),
      hint: onFile?.panMasked ? `On file: ${onFile.panMasked} · leave blank to keep` : '5 letters, 4 digits, 1 letter (4th letter P)',
    },
  ];
}

const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const digitsOnly = (max: number) => (raw: string) => raw.replace(/\D/g, '').slice(0, max);

/**
 * Bank & statutory details (India) on HR's Edit employee: what is on file shows masked in the hint; a value typed here
 * replaces it, a blank field keeps it. Employees cannot change these themselves.
 */
function bankFields(onFile: ProfileIdentity | null): FieldDef[] {
  const keep = (v: string | null | undefined, fallback: string) => (v ? `On file: ${v} · leave blank to keep` : fallback);
  return [
    {
      name: 'bankAccountNumber',
      label: 'Bank account number',
      type: 'text',
      inputMode: 'numeric',
      maxLength: 18,
      format: digitsOnly(18),
      validate: (v) => (v && !/^\d{9,18}$/.test(v) ? 'Account number must be 9 to 18 digits' : null),
      hint: keep(onFile?.bankAccountMasked, '9 to 18 digits · saved encrypted, marked verified for payroll'),
    },
    {
      name: 'bankAccountConfirm',
      label: 'Confirm account number',
      type: 'text',
      inputMode: 'numeric',
      maxLength: 18,
      format: digitsOnly(18),
      showIf: (v) => !!v.bankAccountNumber,
      validate: (v, { values }) => (values.bankAccountNumber && v !== values.bankAccountNumber ? 'Account numbers do not match' : null),
    },
    {
      name: 'bankIfsc',
      label: 'IFSC',
      type: 'text',
      placeholder: 'HDFC0001234',
      maxLength: 11,
      format: (raw) => raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11),
      validate: (v, { values }) => (v && !IFSC_RE.test(v) ? 'Enter a valid IFSC (e.g. HDFC0001234)' : !v && values.bankAccountNumber && !onFile?.bankIfsc ? 'Enter the IFSC for this account' : null),
      hint: keep(onFile?.bankIfsc, '11 characters, e.g. HDFC0001234'),
    },
    { name: 'bankName', label: 'Bank name', type: 'text', maxLength: 80, hint: keep(onFile?.bankName, 'Filled from the IFSC if left blank') },
    { name: 'uan', label: 'UAN (PF)', type: 'text', inputMode: 'numeric', maxLength: 12, format: digitsOnly(12), validate: (v) => (v && !/^\d{12}$/.test(v) ? 'UAN must be exactly 12 digits' : null), hint: keep(onFile?.uan, '12 digits') },
    { name: 'esicNumber', label: 'ESIC IP number', type: 'text', inputMode: 'numeric', maxLength: 17, format: digitsOnly(17), validate: (v) => (v && !/^(\d{10}|\d{17})$/.test(v) ? 'ESIC IP number is 10 (or 17) digits' : null), hint: keep(onFile?.esicNumber, '10 digits') },
  ];
}

/** Add employee (FORMS.employee) or HR edit of an employee. */
export function EmployeeFormModal({ profile, onClose, onCreated }: { profile?: ProfileDto | null; onClose: () => void; onCreated?: (id: string) => void }) {
  const lk = useLookups(['departments', 'designations', 'managers', 'shifts', 'branches', 'locations']);
  const editing = !!profile;
  // Add employee: the next free Emp ID per employment type, fetched fresh each time the form opens.
  const nextCodes = useQuery({ queryKey: ['people', 'next-emp-code'], queryFn: peopleApi.nextEmpCodes, enabled: !editing, gcTime: 0, staleTime: 0 });
  const suggested = nextCodes.data as Record<string, string> | undefined;
  const invalidate = [peopleKeys.employees, ['people', 'profile'], ['lookups'], ['people', 'next-emp-code']];
  const create = useAction((b: FormValues) => peopleApi.createEmployee(b as never), {
    success: (r) => (r.inviteSent ? `${r.employee.empCode} added · invite sent · ID card queued` : `${r.employee.empCode} added · invite email could not be sent, use Resend invite`),
    invalidate,
    onSuccess: (r) => onCreated?.(r.employee.id),
  });
  // The official email is also the login email: it goes through its own endpoint (HR / Admin only), before the other fields.
  const update = useAction(
    async ({ officialEmail, ...b }: FormValues) => {
      const email = typeof officialEmail === 'string' ? officialEmail.trim().toLowerCase() : '';
      const changed = !!profile?.canChangeEmail && !!email && email !== profile.officialEmail.toLowerCase();
      // EMAIL_UNCHANGED: an earlier Save already changed it before the other fields failed; carry on.
      const r = changed ? await peopleApi.changeOfficialEmail(profile!.id, email).catch((e) => { if (e instanceof HttpError && e.code === 'EMAIL_UNCHANGED') return null; throw e; }) : null;
      await peopleApi.updateEmployee(profile!.id, b as never);
      return r;
    },
    {
      success: (r) => (!r ? 'Employee updated' : r.inviteSent ? `Employee updated · invite re-sent to ${r.officialEmail}` : r.loginChanged ? `Employee updated · now signs in with ${r.officialEmail}` : 'Employee updated'),
      invalidate,
    },
  );
  const emailEditable = !editing || !!profile?.canChangeEmail;
  // Placeholders in the company's own terms: its email domain (from the signed-in admin), not Lexisora's.
  const me = useMe();
  const emailDomain = me.email.split('@')[1] || 'company.com';
  const d = (lk.data ?? {}) as Record<string, { value: string; label: string }[]>;
  const fields: FieldDef[] = [
    { name: 'fullName', label: 'Full name', type: 'text', required: true },
    {
      name: 'empCode',
      label: 'Emp ID',
      type: 'text',
      // Editing: an ID is always kept. Adding: blank means "generate the next one".
      required: editing,
      maxLength: 20,
      placeholder: suggested?.FULL_TIME ?? 'EMP-0001',
      format: (s) => s.toUpperCase().replace(/[^A-Z0-9-]/g, ''),
      validate: (v) => (v && !EMP_CODE_PATTERN.test(v) ? EMP_CODE_HINT : null),
      hint: editing ? 'Changing it updates the ID everywhere (lists, ID card, payslips). It must not belong to anyone else.' : 'Next free ID, filled in for you. Change it if needed; it must not belong to anyone else.',
    },
    ...(emailEditable
      ? [{ name: 'officialEmail', label: 'Official email', type: 'email', required: true, placeholder: `name@${emailDomain}`, hint: editing ? 'Also the sign-in email. Changing it moves sign-in and all HRMS emails to the new address.' : undefined } as FieldDef]
      : []),
    { name: 'phone', label: 'Phone', type: 'phone', required: !editing, placeholder: isUk() ? '+44 7700 900123' : '+91 98250 12345' },
    { name: 'personalEmail', label: 'Personal email', type: 'email', hint: editing ? undefined : 'The onboarding invite goes here if given' },
    { name: 'departmentId', label: 'Department', type: 'select', required: true, options: opts(d, 'departments') },
    { name: 'designationId', label: 'Designation', type: 'select', required: true, options: opts(d, 'designations') },
    { name: 'managerId', label: 'Reporting manager', type: 'select', options: opts(d, 'managers').filter((o) => o.value !== profile?.id) },
    { name: 'employmentType', label: 'Employment type', type: 'select', required: true, options: EMP_TYPE_OPTIONS },
    { name: 'workMode', label: 'Work mode', type: 'select', required: true, options: WORK_MODE_OPTIONS },
    { name: 'joiningDate', label: 'Joining date', type: 'date', required: true },
    { name: 'shiftId', label: 'Shift', type: 'select', options: d.shifts ?? [], placeholder: 'Default shift' },
    { name: 'branchId', label: 'Branch', type: 'select', options: d.branches ?? [], placeholder: 'Head office' },
    { name: 'workLocationId', label: 'Work location', type: 'select', options: d.locations ?? [], placeholder: 'By work mode', showIf: (v) => v.workMode !== 'REMOTE' },
    { name: 'gender', label: 'Gender', type: 'select', required: true, options: ['Female', 'Male', 'Non-binary', 'Prefer not to say'].map((g) => ({ value: g, label: g })) },
    ...(editing
      ? ([
          { name: 'bloodGroup', label: 'Blood group', type: 'select', options: PEOPLE_BLOOD_GROUPS.map((b) => ({ value: b, label: b })) },
          { name: 'dateOfBirth', label: 'Date of birth', type: 'date' },
          { name: 'probationEndDate', label: 'Probation ends', type: 'date', hint: 'Blank = no probation. Confirm or extend it on the Career tab.' },
          { name: 'contractEndDate', label: 'Contract ends', type: 'date', hint: 'Fixed-term and contract staff. Blank = open-ended.' },
          // HR only (the server sends punchExempt in `editable` only to HR).
          ...(profile && 'punchExempt' in (profile.editable ?? {})
            ? [
                {
                  name: 'punchExempt',
                  label: 'Punch-in not required',
                  type: 'toggle',
                  span: 2,
                  hint: 'Off (normal): punches in like everyone else. On (e.g. the CEO): no punch button or reminders, never marked late or absent, a working day counts as present.',
                } as FieldDef,
              ]
            : []),
          { name: 'maritalStatus', label: 'Marital status', type: 'select', options: ['Single', 'Married', 'Other'].map((g) => ({ value: g, label: g })) },
          { name: 'emergencyContactName', label: 'Emergency contact name', type: 'text' },
          { name: 'emergencyContactPhone', label: 'Emergency contact phone', type: 'phone' },
          { name: 'address', label: 'Address', type: 'area' },
        ] as FieldDef[])
      : []),
    ...(isUk() ? [] : identityFields(profile?.identity ?? null)),
    ...(editing && !isUk() && profile?.identity ? bankFields(profile.identity) : []),
    { name: 'photoFileId', label: 'Photo', type: 'file', category: 'avatar', accept: 'image/*', span: 2, crop: true, hint: 'Shown on the ID card and as the profile picture. You can move, zoom and rotate it after choosing.' },
  ];
  const initial: FormValues = editing
    ? {
        ...(profile!.editable as FormValues),
        ...(profile!.canChangeEmail ? { officialEmail: profile!.officialEmail } : {}),
      }
    : { employmentType: 'FULL_TIME', empCode: suggested?.FULL_TIME ?? '', workMode: 'OFFICE', joiningDate: todayKey(), departmentId: opts(d, 'departments')[0]?.value, designationId: opts(d, 'designations')[0]?.value };
  if (lk.isLoading || (!editing && nextCodes.isLoading)) return null;
  return (
    <FormModal
      key={editing ? profile!.id : 'new'}
      title={editing ? `Edit ${profile!.fullName}` : 'Add employee'}
      fields={fields}
      initial={initial}
      wide
      submitLabel={editing ? 'Save changes' : 'Add & send onboarding invite'}
      intro={editing ? undefined : <span className="faint" style={{ fontSize: 12.5 }}>The next free Emp ID is filled in (full-time and interns have their own series); you can change it. The joiner gets an email to set a password and start paperless onboarding.</span>}
      onClose={onClose}
      // Switching full-time ⇄ intern swaps in that series' next ID, unless HR typed their own.
      onFieldChange={(name, value, values) => {
        if (editing || name !== 'employmentType' || !suggested) return;
        const untouched = !values.empCode || Object.values(suggested).includes(values.empCode);
        if (untouched && suggested[value]) return { empCode: suggested[value] };
      }}
      onSubmit={async (v) => {
        const body: FormValues = { ...v };
        delete body.bankAccountConfirm; // checked in the form only
        for (const k of Object.keys(body)) if (body[k] === null && !editing) delete body[k];
        if (editing) await update.mutateAsync(body);
        else {
          // The suggested ID is left to the server (it allocates it safely); only a typed ID is sent as an override.
          const { empCode, ...rest } = body;
          const typed = typeof empCode === 'string' && empCode && empCode !== suggested?.[rest.employmentType as string];
          await create.mutateAsync(typed ? { ...rest, empCodeOverride: empCode } : rest);
        }
      }}
    />
  );
}

/** Fields an employee may change on their own profile. */
export function SelfEditModal({ profile, onClose }: { profile: ProfileDto; onClose: () => void }) {
  const save = useAction((b: FormValues) => peopleApi.updateSelf(b as never), { success: 'Profile updated', invalidate: [['people', 'profile']] });
  const fields: FieldDef[] = [
    { name: 'phone', label: 'Phone', type: 'phone' },
    { name: 'personalEmail', label: 'Personal email', type: 'email' },
    { name: 'bloodGroup', label: 'Blood group', type: 'select', options: PEOPLE_BLOOD_GROUPS.map((b) => ({ value: b, label: b })) },
    { name: 'maritalStatus', label: 'Marital status', type: 'select', options: ['Single', 'Married', 'Other'].map((g) => ({ value: g, label: g })) },
    { name: 'emergencyContactName', label: 'Emergency contact name', type: 'text' },
    { name: 'emergencyContactPhone', label: 'Emergency contact phone', type: 'phone' },
    { name: 'address', label: 'Address', type: 'area' },
    { name: 'photoFileId', label: 'Photo', type: 'file', category: 'avatar', accept: 'image/*', crop: true, hint: 'Shown on your ID card and as your profile picture. You can move, zoom and rotate it after choosing.' },
  ];
  return (
    <FormModal
      title="Edit my profile"
      fields={fields}
      initial={profile.editable as FormValues}
      submitLabel="Save changes"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Name, department, designation and manager are changed by HR.</span>}
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync(v)}
    />
  );
}

/** HR decision on a pending document: verify, or reject with a reason. */
export function VerifyButtons({ doc, invalidate }: { doc: { id: string; title: string }; invalidate: readonly (readonly unknown[])[] }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const inv = invalidate.map((k) => [...k]);
  const verify = useAction(() => peopleApi.verifyDoc(doc.id, 'VERIFIED'), { success: `${doc.title} verified`, invalidate: inv });
  const reject = useAction(() => peopleApi.verifyDoc(doc.id, 'REJECTED', reason), { success: `${doc.title} rejected · employee notified`, invalidate: inv, onSuccess: () => setRejecting(false) });
  return (
    <span className="row" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()}>
      <button className="btn btn-secondary btn-sm" disabled={verify.isPending} onClick={() => verify.mutate(undefined)}><Icon name="check" size={14} />Verify</button>
      <button className="btn btn-ghost btn-sm" onClick={() => setRejecting(true)}><Icon name="x" size={14} />Reject</button>
      {rejecting && (
        <Modal
          title={<DialogTitle icon="xCircle">{`Reject ${doc.title}`}</DialogTitle>}
          onClose={() => setRejecting(false)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setRejecting(false)}>Cancel</button>
              <button className="btn btn-danger" disabled={reason.trim().length < 2 || reject.isPending} onClick={() => reject.mutate(undefined)}>Reject & ask to re-upload</button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="rej-reason">Reason (shown to the employee)</label>
            <textarea id="rej-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Image is blurred; upload a clear scan of both sides" />
          </div>
        </Modal>
      )}
    </span>
  );
}

export const openDoc = (id: string) => window.open(authUrl(`/documents/${id}/file`), '_blank', 'noopener');

/** Documents table used on the profile (HR can verify). */
export function DocumentsTable({ rows, loading, employeeId }: { rows: (ProfileDocumentRow | VaultRow)[] | undefined; loading?: boolean; employeeId: string }) {
  const cols: Column<ProfileDocumentRow | VaultRow>[] = [
    {
      key: 'd',
      header: 'Document',
      render: (r) => (
        <span className="ep-cell">
          <span className="ep-cell-ic" aria-hidden="true"><Icon name="fileText" size={15} /></span>
          <span className="ep-cell-text">
            <b>{r.title}</b>
            <small>{r.categoryLabel}</small>
            {r.rejectionReason && r.status === 'REJECTED' && <span className="pp-err">{r.rejectionReason}</span>}
          </span>
        </span>
      ),
    },
    { key: 'u', header: 'Uploaded', render: (r) => formatDate(r.uploadedAt) },
    {
      key: 'x',
      header: 'Valid until',
      render: (r) =>
        r.expiresOn ? (
          r.expiresOn < todayKey() ? <span className="ep-expired"><Icon name="alert" size={12} />{formatDate(r.expiresOn)} · expired</span> : formatDate(r.expiresOn)
        ) : (
          <span className="faint">No expiry</span>
        ),
    },
    { key: 's', header: 'Status', render: (r) => <DocStatus status={r.status} label={r.statusLabel} /> },
    {
      key: 'a',
      header: '',
      render: (r) => (
        <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => openDoc(r.id)}><Icon name="eye" size={14} />View</button>
          {'canVerify' in r && r.canVerify && <VerifyButtons doc={r} invalidate={[['people', 'profile', employeeId, 'documents'], peopleKeys.queue, peopleKeys.onboardingList]} />}
        </span>
      ),
    },
  ];
  return <DataTable columns={cols} rows={rows} loading={loading} rowKey={(r) => r.id} empty="No documents yet." />;
}
