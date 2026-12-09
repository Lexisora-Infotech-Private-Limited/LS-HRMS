import { useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  EMPLOYMENT_TYPE_LABEL,
  LEAVE_STATUS_LABEL,
  LEAVE_STATUS_TONE,
  UK_HOLIDAY_CALENDARS,
  UK_MAX_CARRY_FORWARD_DAYS,
  UK_STATUTORY_HOLIDAY_DAYS,
  holidayLocationsOverlap,
  isUk,
  regionText,
  type CreditRuleRow,
  type HolidayRow,
  type LeaveRequestRow,
  type LeaveTypeRow,
  type ManualCreditRow,
} from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal, MultiSelect, type FieldDef } from '@/components/form';
import { useLookups, opts } from '@/components/lookups';
import { DataTable, Pager, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { SearchBox, hueOf } from '@/components/premium';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { dur } from '@/modules/time/api';
import { HOLIDAY_CALENDARS, HOLIDAY_DEPENDENTS, LEAVE_ALL, currentPeriod, fmtDays, lpApi, lpKeys, useCompOffRules, type HolidayCalendar } from '../api';
import { LeaveDocument, RejectModal } from '../components';
import '../leavepay.css';
import '../hr-leavepay.css';

type Tab = 'types' | 'basic' | 'manual' | 'requests' | 'holidays';
const TAB_ICONS: Record<Tab, IconName> = { types: 'layers', basic: 'history', manual: 'gift', requests: 'listChecks', holidays: 'sun' };

/* ── Small presentational helpers (Leave setup look, hr-leavepay.css) ── */

/** Coloured leave-type code badge (EL, CL, SL…), hue fixed per code. */
function CodeBadge({ code, size = 'md' }: { code: string; size?: 'md' | 'sm' }) {
  return (
    <span className={`hrl-code${size === 'sm' ? ' sm' : ''}`} style={{ '--h': hueOf(code || '?') } as CSSProperties}>
      {code || '—'}
    </span>
  );
}

function YesNo({ yes, children }: { yes: boolean; children?: ReactNode }) {
  return (
    <span className={`hrl-yn ${yes ? 'yes' : 'no'}`}>
      <Icon name={yes ? 'check' : 'x'} size={12} />
      {children ?? (yes ? 'Yes' : 'No')}
    </span>
  );
}

function ActBtn({ icon, label, onClick, danger, disabled, primary }: { icon: IconName; label: string; onClick: () => void; danger?: boolean; disabled?: boolean; primary?: boolean }) {
  return (
    <button type="button" className={`hrl-act${danger ? ' danger' : ''}${primary ? ' primary' : ''}`} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={13} />
      {label}
    </button>
  );
}

/** Leave request status → shared directory pill colour. */
const reqKind = (s: LeaveRequestRow['status']) => (s === 'APPROVED' ? 'active' : LEAVE_STATUS_TONE[s] === 'outline' ? 'notice' : s === 'REJECTED' ? 'deleted' : 'exited');

export default function LeaveSetupPage() {
  const can = useCan();
  // Roles & access can grant "Add & edit holidays" without the rest of leave setup.
  const leaveAdmin = can('leave.manage');
  const [tab, setTab] = useState<Tab>(leaveAdmin ? 'types' : 'holidays');
  const [form, setForm] = useState<'credit' | 'type' | 'ukPack' | LeaveTypeRow | null>(null);
  const uk = isUk(useMe().region);
  if (!leaveAdmin) {
    return (
      <div data-screen-label="Holidays" className="stack rc-page em-page hrl-page" style={{ gap: 18 }}>
        <RcHero icon="sun" title="Holidays" sub="The company holiday calendar used by attendance, timesheets, leave and payroll." />
        <HolidaysTab />
      </div>
    );
  }
  return (
    <div data-screen-label="Leave setup" className="stack rc-page em-page hrl-page" style={{ gap: 18 }}>
      <RcHero
        icon="calendarCheck"
        title={regionText('Leave setup')}
        sub={uk ? 'Holiday and absence types, annual leave credits, manual credits and bank holidays.' : 'Leave types, annual credit rules, manual credits and holidays.'}
        actions={
          <>
            {uk && (
              <button className="btn rc-btn-ghost" onClick={() => setForm('ukPack')}>
                <Icon name="flag" size={16} />
                Add UK holiday & absence pack
              </button>
            )}
            <button className="btn rc-btn-ghost" onClick={() => setForm('type')}>
              <Icon name="plus" size={16} />
              Add leave type
            </button>
            <button className="btn rc-btn-glow" onClick={() => setForm('credit')}>
              <Icon name="gift" size={16} />
              Credit leave
            </button>
          </>
        }
        aside={<TypeFigures />}
      />
      <div className="rc-toolbar">
        <RcSeg<Tab>
          label="Leave setup sections"
          options={[
            { value: 'types', label: 'Leave types', icon: TAB_ICONS.types },
            { value: 'basic', label: 'Basic credit', icon: TAB_ICONS.basic },
            { value: 'manual', label: 'Manual credit', icon: TAB_ICONS.manual },
            { value: 'requests', label: 'Requests', icon: TAB_ICONS.requests },
            { value: 'holidays', label: 'Holidays', icon: TAB_ICONS.holidays },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      {tab === 'types' && uk && <UkAnnualLeaveWarning />}
      {tab === 'types' && <TypesTab onEdit={(t) => setForm(t)} />}
      {tab === 'basic' && <BasicTab />}
      {tab === 'manual' && <ManualTab />}
      {tab === 'requests' && <RequestsTab />}
      {tab === 'holidays' && <HolidaysTab />}
      {form === 'credit' && <CreditForm onClose={() => setForm(null)} />}
      {form === 'ukPack' && <UkPackForm onClose={() => setForm(null)} />}
      {(form === 'type' || (form && typeof form === 'object')) && <TypeForm row={typeof form === 'object' ? form : null} onClose={() => setForm(null)} />}
    </div>
  );
}

/** Hero figures: a quick read of the leave type catalogue (same query as the Leave types tab). */
function TypeFigures() {
  const q = useQuery({ queryKey: lpKeys.types, queryFn: lpApi.types });
  const rows = q.data;
  const n = (f: (t: LeaveTypeRow) => boolean) => (rows ? rows.filter(f).length : '—');
  return (
    <div className="rc-figs">
      <RcFigure value={rows ? rows.length : '—'} label="Leave types" icon="layers" tone="blue" />
      <RcFigure value={n((t) => t.active)} label="Active" icon="checkCircle" tone="green" />
      <RcFigure value={n((t) => t.isPaid)} label="Paid" icon="wallet" tone="teal" />
      <RcFigure value={n((t) => t.encashable)} label="Encashable" icon="creditCard" tone="violet" />
    </div>
  );
}

function TypesTab({ onEdit }: { onEdit: (t: LeaveTypeRow) => void }) {
  const q = useQuery({ queryKey: lpKeys.types, queryFn: lpApi.types });
  const [removing, setRemoving] = useState<LeaveTypeRow | null>(null);
  const toggle = useAction((t: LeaveTypeRow) => lpApi.updateType(t.id, { active: !t.active }), { success: (r) => `${r.name} ${r.active ? 'activated' : 'deactivated'}`, invalidate: [LEAVE_ALL, ['lookups']] });
  const remove = useAction((t: LeaveTypeRow) => lpApi.deleteType(t.id), { success: 'Leave type deleted', invalidate: [LEAVE_ALL, ['lookups']], onSuccess: () => setRemoving(null) });
  const uk = isUk(useMe().region);
  const cols: Column<LeaveTypeRow>[] = [
    {
      key: 'n',
      header: 'Leave type',
      render: (t) => (
        <span className={`hrl-type${t.active ? '' : ' off'}`}>
          <CodeBadge code={t.code} />
          <span className="hrl-type-text">
            <b>
              {t.name}
              {!t.active && <span className="hrl-flag">Inactive</span>}
              {t.hidden && <span className="hrl-flag hr">HR only</span>}
            </b>
            <small>
              {t.code}
              {t.isPaid ? '' : ' · unpaid'}
              {t.allowHalfDay ? ' · half day' : ''}
              {t.sandwichWeeklyOffs ? ' · sandwich' : ''}
              {t.minNoticeDays ? ` · ${t.minNoticeDays}d notice` : ''}
              {uk && t.maxConsecutiveDays ? ` · max ${fmtDays(t.maxConsecutiveDays)} days` : ''}
            </small>
          </span>
        </span>
      ),
    },
    // UK unpaid absence types (sickness, maternity…) have no quota: their days are unpaid and never blocked.
    {
      key: 'q',
      header: 'Annual quota',
      render: (t) => {
        const label = uk && !t.isPaid && t.accrualFrequency === 'NONE' && !t.annualQuota ? 'No limit' : t.quotaLabel;
        return /^\d+(\.\d+)?$/.test(label) ? (
          <span className="hrl-quota">
            <b className="tnum">{label}</b>
            <small>days</small>
          </span>
        ) : (
          <span className="hrl-quota txt">{label}</span>
        );
      },
    },
    { key: 'c', header: 'Carry forward', render: (t) => (t.carryForwardLabel && t.carryForwardLabel !== 'No' ? <YesNo yes>{t.carryForwardLabel}</YesNo> : <YesNo yes={false} />) },
    { key: 'e', header: 'Encashable', render: (t) => <YesNo yes={t.encashable} /> },
    {
      key: 'a',
      header: 'Applies to',
      render: (t) =>
        t.appliesTo?.length ? (
          <span className="hrl-chips" title={t.appliesToLabel}>
            {t.appliesTo.map((a) => (
              <span key={a} className="hrl-chip">{EMPLOYMENT_TYPE_LABEL[a] ?? a}</span>
            ))}
          </span>
        ) : (
          <span className="hrl-chip">{t.appliesToLabel}</span>
        ),
    },
    {
      key: 'x',
      header: '',
      render: (t) => (
        <div className="hrl-acts" onClick={(e) => e.stopPropagation()}>
          <ActBtn icon="pen" label="Edit" onClick={() => onEdit(t)} />
          <ActBtn icon="power" label={t.active ? 'Deactivate' : 'Activate'} onClick={() => toggle.mutate(t)} />
          {!t.hasLedger && <ActBtn icon="trash" label="Delete" danger onClick={() => setRemoving(t)} />}
        </div>
      ),
    },
  ];
  if (q.error) return <ErrorBlock error={q.error} retry={() => q.refetch()} />;
  return (
    <>
      <div className="rc-table em-table hrl-table">
        <DataTable columns={cols} rows={q.data} loading={q.isLoading} rowKey={(t) => t.id} onRowClick={onEdit} empty="No leave types yet — add one." mobileCards />
      </div>
      {removing && <ConfirmDialog title={`Delete ${removing.name}?`} body="It has no balances or requests yet, so it can be removed completely." confirmLabel="Delete" danger busy={remove.isPending} onConfirm={() => remove.mutate(removing)} onClose={() => setRemoving(null)} />}
    </>
  );
}

/** UK: annual leave + bank holidays must reach 5.6 weeks (28 days) for full-time staff. */
function UkAnnualLeaveWarning() {
  const year = Number(currentPeriod().slice(0, 4));
  const q = useQuery({ queryKey: lpKeys.ukCheck(year), queryFn: () => lpApi.ukAnnualLeaveCheck(year), retry: false });
  if (!q.data || q.data.ok || !q.data.message) return null;
  return (
    <div className="hrl-note danger" role="alert">
      <Icon name="alert" size={16} />
      <span>
        <strong>5.6-week rule ({year}):</strong> {q.data.message}
      </span>
    </div>
  );
}

function UkPackForm({ onClose }: { onClose: () => void }) {
  const save = useAction((v: Record<string, any>) => lpApi.addUkPack({ annualLeaveDays: Number(v.annualLeaveDays), carryForwardDays: Number(v.carryForwardDays ?? 0) }), {
    success: (r) => r.message + (r.check.message ? ` ${r.check.message}` : ''),
    invalidate: [LEAVE_ALL, ['lookups']],
  });
  const fields: FieldDef[] = [
    { name: 'annualLeaveDays', label: 'Annual leave days (full-time)', type: 'number', required: true, min: 20, max: 60, hint: `On top of bank holidays. 20 + 8 bank holidays = ${UK_STATUTORY_HOLIDAY_DAYS} days, the legal minimum (5.6 weeks).` },
    { name: 'carryForwardDays', label: 'Carry forward to next year (days)', type: 'number', min: 0, max: UK_MAX_CARRY_FORWARD_DAYS, hint: `0 = use it or lose it. At most ${UK_MAX_CARRY_FORWARD_DAYS} days (the extra 1.6 weeks).` },
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="flag" sub="Annual leave and statutory absence types">Add UK holiday & absence pack</RcDlgTitle>}
      intro={
        <div className="stack" style={{ gap: 6 }}>
          <div>Adds annual leave (AL) and the UK absence types: sickness, maternity, paternity, shared parental, adoption, neonatal care, parental bereavement, carer&apos;s leave, unpaid parental leave, time off for dependants, jury service and time off in lieu.</div>
          <div className="faint">Statutory pay (SSP, SMP, SPP, ShPP, SAP, SPBP, SNCP) is added by payroll, so those absences are unpaid as salary. Types that already exist are skipped, so adding the pack twice is safe.</div>
        </div>
      }
      fields={fields}
      initial={{ annualLeaveDays: 20, carryForwardDays: 0 }}
      submitLabel="Add pack"
      onSubmit={(v) => {
        const al = Number(v.annualLeaveDays);
        const cf = Number(v.carryForwardDays ?? 0);
        if (!(al >= 20 && al <= 60)) throw new Error('Annual leave must be 20–60 days');
        if (!(cf >= 0 && cf <= UK_MAX_CARRY_FORWARD_DAYS)) throw new Error(`Carry forward must be 0–${UK_MAX_CARRY_FORWARD_DAYS} days`);
        return save.mutateAsync(v);
      }}
      onClose={onClose}
    />
  );
}

function TypeForm({ row, onClose }: { row: LeaveTypeRow | null; onClose: () => void }) {
  const save = useAction((v: Record<string, any>) => {
    const body = {
      name: v.name,
      code: v.code || undefined,
      annualQuota: Number(v.annualQuota || 0),
      carryForward: v.carryForward || 'No',
      accrualFrequency: v.accrualFrequency,
      appliesTo: v.appliesTo?.length ? v.appliesTo : ['FULL_TIME'],
      encashable: !!v.encashable,
      isPaid: v.isPaid !== false,
      allowHalfDay: !!v.allowHalfDay,
      sandwichWeeklyOffs: !!v.sandwichWeeklyOffs,
      sandwichHolidays: !!v.sandwichHolidays,
      minNoticeDays: Number(v.minNoticeDays || 0),
      maxConsecutiveDays: v.maxConsecutiveDays ? Number(v.maxConsecutiveDays) : null,
      expiryDays: v.expiryDays ? Number(v.expiryDays) : null,
    };
    return row ? lpApi.updateType(row.id, body as any) : lpApi.createType(body as any);
  }, { success: row ? 'Leave type updated' : 'Leave type added', invalidate: [LEAVE_ALL, ['lookups']] });
  const fields: FieldDef[] = [
    { name: 'name', label: 'Name', type: 'text', span: 2, required: true },
    { name: 'annualQuota', label: 'Annual quota', type: 'number', placeholder: '12' },
    { name: 'carryForward', label: 'Carry forward', type: 'text', placeholder: 'No / Up to 30' },
    { name: 'code', label: 'Code', type: 'text', placeholder: 'EL', hint: '2–6 letters; generated when blank', disabled: !!row },
    { name: 'accrualFrequency', label: 'Credit', type: 'select', required: true, options: [{ value: 'YEARLY', label: 'Yearly (1 Jan)' }, { value: 'MONTHLY', label: 'Monthly accrual' }, { value: 'QUARTERLY', label: 'Quarterly' }, { value: 'ON_APPROVAL', label: 'On approval (comp-off)' }, { value: 'NONE', label: 'Manual only' }] },
    { name: 'appliesTo', label: 'Applies to', type: 'multiselect', span: 2, options: Object.entries(EMPLOYMENT_TYPE_LABEL).map(([value, label]) => ({ value, label })) },
    { name: 'minNoticeDays', label: 'Notice (days)', type: 'number' },
    { name: 'maxConsecutiveDays', label: 'Max consecutive days', type: 'number' },
    { name: 'expiryDays', label: 'Expires after (days)', type: 'number', hint: 'Comp-off: 60' },
    { name: 'encashable', label: 'Encashable', type: 'checkbox' },
    { name: 'isPaid', label: 'Paid leave', type: 'checkbox' },
    { name: 'allowHalfDay', label: 'Allow half day', type: 'checkbox' },
    { name: 'sandwichWeeklyOffs', label: 'Sandwich weekly offs', type: 'checkbox' },
    { name: 'sandwichHolidays', label: 'Sandwich holidays', type: 'checkbox' },
  ];
  const initial = row
    ? { name: row.name, annualQuota: row.annualQuota, carryForward: row.carryForwardLabel, code: row.code, accrualFrequency: row.accrualFrequency, appliesTo: row.appliesTo, minNoticeDays: row.minNoticeDays, maxConsecutiveDays: row.maxConsecutiveDays ?? '', expiryDays: row.expiryDays ?? '', encashable: row.encashable, isPaid: row.isPaid, allowHalfDay: row.allowHalfDay, sandwichWeeklyOffs: row.sandwichWeeklyOffs, sandwichHolidays: row.sandwichHolidays }
    : { accrualFrequency: 'YEARLY', appliesTo: ['FULL_TIME'], isPaid: true, allowHalfDay: true, carryForward: 'No' };
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon={row ? 'pen' : 'layers'} sub={row ? `Code ${row.code}` : 'Quota, credit cycle and rules'}>{row ? `Edit ${row.name}` : 'Add leave type'}</RcDlgTitle>}
      fields={fields}
      initial={initial}
      submitLabel="Save"
      onSubmit={(v) => save.mutateAsync(v)}
      onClose={onClose}
      wide
    />
  );
}

function CreditForm({ onClose }: { onClose: () => void }) {
  const look = useLookups(['leaveTypes', 'employees']);
  const save = useAction((v: Record<string, any>) => lpApi.credit({ creditType: v.creditType, leaveTypeId: v.leaveTypeId, days: v.creditType === 'BASIC' ? undefined : Number(v.days), employeeIds: v.employeeIds ?? [], note: v.note ?? '' }), {
    success: (r: any) => r?.message ?? 'Leave credited',
    invalidate: [LEAVE_ALL],
  });
  const fields: FieldDef[] = [
    { name: 'creditType', label: 'Credit type', type: 'select', span: 2, required: true, options: [{ value: 'MANUAL', label: 'Manual credit' }, { value: 'BASIC', label: 'Basic (annual)' }] },
    { name: 'leaveTypeId', label: 'Leave type', type: 'select', required: true, options: opts(look.data, 'leaveTypes') },
    { name: 'days', label: 'Days', type: 'text', placeholder: '1 or -0.5', showIf: (v) => v.creditType !== 'BASIC', required: true },
    { name: 'employeeIds', label: 'Employees', type: 'multiselect', span: 2, required: true, options: opts(look.data, 'employees') },
    { name: 'note', label: 'Note', type: 'area', required: true, placeholder: 'Why this credit is given (visible in the employee ledger)' },
  ];
  if (look.isLoading) return null;
  return <FormModal className={RC_DLG} title={<RcDlgTitle icon="gift" sub="Add or deduct days in the employee ledger">Credit leave</RcDlgTitle>} fields={fields} submitLabel="Credit" onSubmit={(v) => save.mutateAsync(v as any)} onClose={onClose} />;
}

function BasicTab() {
  const rules = useQuery({ queryKey: lpKeys.rules, queryFn: lpApi.rules });
  const batches = useQuery({ queryKey: lpKeys.batches, queryFn: lpApi.batches });
  const run = useAction((r: CreditRuleRow) => lpApi.runRule(r.id), { success: (x: any) => (x?.employees !== undefined ? `Credited ${fmtDays(x.totalDays ?? 0)} days to ${x.employees} employees` : 'Credit run completed'), invalidate: [LEAVE_ALL] });
  const cols: Column<CreditRuleRow>[] = [
    { key: 't', header: 'Leave type', render: (r) => <span className="em-dept" style={{ '--h': hueOf(r.leaveType) } as CSSProperties}><i aria-hidden="true" />{r.leaveType}</span> },
    { key: 'a', header: 'Applies to', render: (r) => <span className="hrl-chip">{r.appliesTo}</span> },
    { key: 'f', header: 'Frequency', render: (r) => <span className="hrl-freq"><Icon name="refresh" size={12} />{r.frequencyLabel}</span> },
    { key: 'd', header: 'Days / period', num: true, render: (r) => <span className="hrl-quota sm"><b className="tnum">{fmtDays(r.daysPerPeriod)}</b></span> },
    {
      key: 'l',
      header: 'Last run',
      render: (r) =>
        r.lastRun ? (
          <span className="hrl-last">
            <span className="tnum">{r.lastRun}</span>
            {r.lastRunStatus && (
              <span className={`em-status ${r.lastRunStatus === 'COMPLETED' ? 's-active' : 's-deleted'}`}><i aria-hidden="true" />{r.lastRunStatus === 'COMPLETED' ? 'Done' : 'Failed'}</span>
            )}
          </span>
        ) : (
          <span className="faint">Never</span>
        ),
    },
    { key: 'n', header: 'Next due', render: (r) => <span className="tnum hrl-due">{r.nextRun}</span> },
    {
      key: 'x',
      header: '',
      render: (r) => (
        <div className="hrl-acts">
          <ActBtn icon="play" label={`Run ${r.nextPeriodKey}`} primary disabled={!r.active || run.isPending} onClick={() => run.mutate(r)} />
        </div>
      ),
    },
  ];
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hrl-note">
        <Icon name="sparkle" size={16} />
        <span>Credits run automatically on the credit day (Earned leave 1.5 days on the 1st of every month; Casual and Sick leave once a year on 1 Jan, pro-rated for joiners). Running a period twice never double-credits.</span>
      </div>
      {rules.error ? (
        <ErrorBlock error={rules.error} />
      ) : (
        <div className="rc-table em-table hrl-table">
          <DataTable columns={cols} rows={rules.data} loading={rules.isLoading} rowKey={(r) => r.id} empty="No credit rules." mobileCards />
        </div>
      )}
      <h4 className="hrl-sec">
        <span className="hrl-sec-ic" aria-hidden="true"><Icon name="history" size={15} /></span>
        Credit runs
        {batches.data && <span className="hrl-sec-n tnum">{batches.data.length}</span>}
      </h4>
      <div className="rc-table em-table hrl-table">
        <DataTable
          columns={[
            { key: 'd', header: 'Started', render: (b) => <span className="tnum">{new Date(b.startedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span> },
            { key: 't', header: 'Run', render: (b) => <span><b>{b.leaveType ?? '—'}</b> <span className="em-code tnum">{b.periodKey}</span></span> },
            { key: 'k', header: 'Type', render: (b) => <span className="hrl-chip">{b.type.replace(/_/g, ' ').toLowerCase()}</span> },
            { key: 'e', header: 'Employees', num: true, render: (b) => <span className="tnum">{b.employeeCount}</span> },
            { key: 's', header: 'Days', num: true, render: (b) => <b className="tnum">{fmtDays(b.totalDays)}</b> },
            {
              key: 'st',
              header: 'Status',
              render: (b) => (
                <span className={`em-status ${b.status === 'COMPLETED' ? 's-active' : b.status === 'FAILED' ? 's-deleted' : 's-other'}`}>
                  <i aria-hidden="true" />
                  {b.status === 'COMPLETED' ? 'Completed' : b.status === 'FAILED' ? 'Failed' : 'Running'}
                </span>
              ),
            },
          ]}
          rows={batches.data}
          loading={batches.isLoading}
          rowKey={(b) => b.id}
          empty="No credit runs yet."
          mobileCards
        />
      </div>
    </div>
  );
}

function ManualTab() {
  const q = useQuery({ queryKey: lpKeys.credits, queryFn: lpApi.credits });
  const cols: Column<ManualCreditRow>[] = [
    {
      key: 'e',
      header: 'Employee',
      render: (r) => (
        <span className="em-person">
          <RcAvatar name={r.employeeName} size={34} />
          <span className="em-person-text">
            <b className="hrl-name">{r.employeeName}</b>
            <small>{r.employeeCode}</small>
          </span>
        </span>
      ),
    },
    { key: 'd', header: 'Date', render: (r) => <span className="tnum">{r.date}</span> },
    { key: 't', header: 'Leave type', render: (r) => <span className="em-dept" style={{ '--h': hueOf(r.leaveType) } as CSSProperties}><i aria-hidden="true" />{r.leaveType}</span> },
    { key: 'n', header: 'Days', num: true, render: (r) => <span className={`hrl-delta tnum ${r.days > 0 ? 'up' : 'down'}`}>{r.days > 0 ? `+${fmtDays(r.days)}` : fmtDays(r.days)}</span> },
    { key: 'x', header: 'Note', render: (r) => <span className="hrl-wrap">{r.note ?? '—'}</span> },
    { key: 'b', header: 'By', render: (r) => r.creditedBy ?? '—' },
  ];
  if (q.error) return <ErrorBlock error={q.error} retry={() => q.refetch()} />;
  return (
    <div className="rc-table em-table hrl-table">
      <DataTable columns={cols} rows={q.data} loading={q.isLoading} rowKey={(r) => r.id} empty="No manual credits yet. Use “Credit leave” to add days." mobileCards />
    </div>
  );
}

const REQ_TABS = ['ALL', 'PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;

/** Leave settings → "Require HR approval after the manager" (two-level approval). */
function ApprovalFlowCard() {
  const s = useQuery({ queryKey: lpKeys.settings, queryFn: lpApi.settings });
  const save = useAction((on: boolean) => lpApi.saveSettings({ ...s.data!, hrApprovalRequired: on }), {
    success: (_x, on) => (on ? 'Time off now needs the Reporting Manager, then HR' : 'Time off now needs one approval'),
    invalidate: [LEAVE_ALL, ['approvals']],
  });
  const lk = useLookups(['designations']);
  const saveAuto = useAction((ids: string[]) => lpApi.saveSettings({ ...s.data!, autoApproveDesignationIds: ids }), {
    success: 'Auto-approval updated',
    invalidate: [LEAVE_ALL, ['approvals']],
  });
  const on = !!s.data?.hrApprovalRequired;
  const autoIds = s.data?.autoApproveDesignationIds ?? [];
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', padding: '14px 16px', border: '1px solid var(--color-divider)', borderRadius: 12, background: 'var(--color-bg)' }}>
      <div style={{ flexBasis: '100%', order: 2, borderTop: '1px solid var(--color-divider)', paddingTop: 12 }}>
        <b>Auto-approve for senior designations</b>
        <div className="faint" style={{ fontSize: 13, margin: '4px 0 8px' }}>
          Time off applied by people with these designations (e.g. CEO, MD) is approved straight away, with no approver and no alert to anyone below them.
        </div>
        <MultiSelect
          options={opts(lk.data, 'designations')}
          value={autoIds}
          onChange={(ids) => s.data && !saveAuto.isPending && saveAuto.mutate(ids)}
        />
      </div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <b>Approval flow</b>
        <div className="faint" style={{ fontSize: 13, marginTop: 4 }}>
          {on
            ? 'Reporting Manager approves first, then HR. Admin can approve at either step, which approves it fully. With no manager step (no approver, or the approver is HR), one HR approval is enough.'
            : 'One approval: the Reporting Manager (or the next manager up who can approve). HR and Admin can approve any request.'}
        </div>
      </div>
      <label className="switch">
        <input type="checkbox" role="switch" checked={on} disabled={!s.data || save.isPending} onChange={(e) => save.mutate(e.target.checked)} />
        <span className="switch-track"><span className="switch-thumb" /></span>
        Require HR approval after the manager
      </label>
    </div>
  );
}

function RequestsTab() {
  const [status, setStatus] = useState<(typeof REQ_TABS)[number]>('ALL');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const look = useLookups(['leaveTypes', 'departments']);
  const [typeId, setTypeId] = useState('');
  const [deptId, setDeptId] = useState('');
  const list = useQuery({
    queryKey: [...lpKeys.admin, status, q, page, typeId, deptId],
    queryFn: () => lpApi.adminRequests({ status: status === 'ALL' ? undefined : status === 'CANCELLED' ? 'CANCELLED,WITHDRAWN,CANCELLATION_PENDING' : status, q: q || undefined, page, pageSize: 25, leaveTypeId: typeId || undefined, departmentId: deptId || undefined }),
  });
  const approve = useAction((r: LeaveRequestRow) => lpApi.approve(r.id), { success: (_x, r) => `${r.typeName} for ${r.employeeName} approved`, invalidate: [LEAVE_ALL, ['approvals']] });
  const [rejecting, setRejecting] = useState<LeaveRequestRow | null>(null);
  const c = list.data?.counts ?? {};
  const cols: Column<LeaveRequestRow>[] = [
    {
      key: 'e',
      header: 'Employee',
      render: (r) => (
        <span className="em-person">
          <RcAvatar name={r.employeeName} size={34} />
          <span className="em-person-text">
            <b className="hrl-name">{r.employeeName}</b>
            <small>{r.employeeCode}{r.department ? ` · ${r.department}` : ''}</small>
          </span>
        </span>
      ),
    },
    {
      key: 't',
      header: 'Type',
      render: (r) => (
        <span className="hrl-reqtype">
          <span className="em-dept" style={{ '--h': hueOf(r.typeName) } as CSSProperties}><i aria-hidden="true" />{r.typeName}</span>
          {r.hasAttachment && <LeaveDocument row={r} />}
        </span>
      ),
    },
    { key: 'd', header: 'Dates', render: (r) => <span className="tnum hrl-dates">{r.dates}</span> },
    { key: 'n', header: 'Days', num: true, render: (r) => <b className="tnum">{fmtDays(r.days)}</b> },
    { key: 'r', header: 'Reason', render: (r) => <span className="hrl-wrap">{r.reason ?? '—'}</span> },
    { key: 'a', header: 'Approver', render: (r) => r.approverName ?? '—' },
    { key: 's', header: 'Status', render: (r) => <span className={`em-status s-${reqKind(r.status)}`} title={r.managerApprovedByName ? `Approved by ${r.managerApprovedByName} (Reporting Manager)` : undefined}><i aria-hidden="true" />{r.statusLabel}</span> },
    {
      key: 'x',
      header: '',
      render: (r) =>
        r.can.approve ? (
          <div className="hrl-acts" onClick={(e) => e.stopPropagation()}>
            <ActBtn icon="x" label="Reject" danger onClick={() => setRejecting(r)} />
            <ActBtn icon="check" label="Approve" primary disabled={approve.isPending} onClick={() => approve.mutate(r)} />
          </div>
        ) : null,
    },
  ];
  const count = (k: string) => (k === 'CANCELLED' ? (c.CANCELLED ?? 0) + (c.WITHDRAWN ?? 0) + (c.CANCELLATION_PENDING ?? 0) : (c[k] ?? 0));
  const REQ_ICON: Record<(typeof REQ_TABS)[number], IconName> = { ALL: 'listChecks', PENDING: 'hourglass', APPROVED: 'checkCircle', REJECTED: 'xCircle', CANCELLED: 'arrowLeft' };
  return (
    <div className="stack" style={{ gap: 12 }}>
      <ApprovalFlowCard />
      <RcSeg
        label="Request status"
        options={REQ_TABS.map((s) => ({ value: s, icon: REQ_ICON[s], label: s === 'ALL' ? 'All' : s === 'CANCELLED' ? 'Withdrawn / cancelled' : LEAVE_STATUS_LABEL[s], count: list.data ? count(s) : undefined }))}
        value={status}
        onChange={(s) => { setStatus(s); setPage(1); }}
      />
      <div className="rc-toolbar hrl-filters">
        <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search name or request no." />
        <select className="input" value={typeId} onChange={(e) => { setTypeId(e.target.value); setPage(1); }} aria-label="Leave type">
          <option value="">All leave types</option>
          {opts(look.data, 'leaveTypes').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <select className="input" value={deptId} onChange={(e) => { setDeptId(e.target.value); setPage(1); }} aria-label="Department">
          <option value="">All departments</option>
          {opts(look.data, 'departments').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {list.data && (
          <span className="rc-count">
            <b className="tnum">{list.data.total}</b> {list.data.total === 1 ? 'request' : 'requests'}
          </span>
        )}
      </div>
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => list.refetch()} />
      ) : (
        <div className="rc-table em-table hrl-table">
          <DataTable columns={cols} rows={list.data?.items} loading={list.isLoading} rowKey={(r) => r.id} empty="No requests match." mobileCards />
        </div>
      )}
      {list.data && <Pager page={page} pageSize={25} total={list.data.total} onPage={setPage} />}
      {rejecting && <RejectModal row={{ id: rejecting.id, employeeName: rejecting.employeeName, typeName: rejecting.typeName, status: rejecting.status }} onClose={() => setRejecting(null)} />}
    </div>
  );
}

const HOLIDAY_TYPES = [
  { value: 'MANDATORY', label: 'Mandatory (office closed)' },
  { value: 'OPTIONAL', label: 'Optional (restricted)' },
];

/** "2026-11-08" → parts for the date tile (parsed as a local calendar date). */
function dateParts(key: string) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y!, (m ?? 1) - 1, d ?? 1);
  return { day: d ?? '', mon: dt.toLocaleDateString('en-GB', { month: 'short' }), time: dt.getTime() };
}

function HolidaysTab() {
  const can = useCan();
  const manage = can('holidays.manage');
  const uk = isUk(useMe().region);
  const thisYear = Number(currentPeriod().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [form, setForm] = useState<'add' | HolidayRow | null>(null);
  const [tool, setTool] = useState<'import' | 'copy' | null>(null);
  const [removing, setRemoving] = useState<HolidayRow | null>(null);
  const q = useQuery({ queryKey: lpKeys.holidays(year), queryFn: () => lpApi.holidays(year) });
  const rules = useCompOffRules();
  const remove = useAction((h: HolidayRow) => lpApi.deleteHoliday(h.id), { success: (_r, h) => `${h.name} removed from the calendar`, invalidate: HOLIDAY_DEPENDENTS, onSuccess: () => setRemoving(null) });
  const copy = useAction((toYear: number) => lpApi.copyHolidays({ fromYear: toYear - 1, toYear }), {
    success: (r, toYear) =>
      (r.count ? `${r.count} holidays copied to ${toYear}` : `Nothing to copy — ${toYear - 1} has no holidays missing from ${toYear}`) +
      (r.skipped ? ` · ${r.skipped} skipped (that date already has a holiday)` : ''),
    invalidate: HOLIDAY_DEPENDENTS,
    onSuccess: () => setTool(null),
  });
  // Holidays added before the one-per-date rule can still clash: flag them so HR deletes the extra one.
  const clashWith = (h: HolidayRow) => (q.data ?? []).find((o) => o.id !== h.id && o.date === h.date && holidayLocationsOverlap(o.locationIds, h.locationIds));
  const clashDates = [...new Set((q.data ?? []).filter((h) => clashWith(h)).map((h) => h.dateLabel))];
  const rows = q.data ?? [];
  const mandatory = rows.filter((h) => h.type === 'MANDATORY').length;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const nextId = rows.find((h) => dateParts(h.date).time >= today.getTime())?.id;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="rc-toolbar">
        {manage && (
          <>
            <button className="btn btn-primary btn-sm hrl-btn" onClick={() => setForm('add')}><Icon name="plus" size={14} />Add holiday</button>
            <button className="btn btn-secondary btn-sm hrl-btn" onClick={() => setTool('import')}><Icon name="download" size={14} />Import list</button>
            <button className="btn btn-secondary btn-sm hrl-btn" onClick={() => setTool('copy')}><Icon name="refresh" size={14} />Copy from {year - 1}</button>
          </>
        )}
        <span className="hrl-spacer" />
        {q.data && (
          <span className="hrl-hsum">
            <b className="tnum">{rows.length}</b> holidays · <b className="tnum">{mandatory}</b> mandatory · <b className="tnum">{rows.length - mandatory}</b> optional
          </span>
        )}
        <RcSeg label="Year" options={[thisYear - 1, thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }))} value={String(year)} onChange={(v) => setYear(Number(v))} />
      </div>
      <div className="hrl-note">
        <Icon name="sun" size={16} />
        <span>
          Mandatory holidays are paid days off: they are skipped in leave day counts, attendance and payroll working days. Optional holidays stay working days — employees take them as leave.{' '}
          {rules.data &&
            (rules.data.enabled
            ? `Anyone called in to work on a holiday or weekly off logs the hours in their timesheet; when the timesheet gets final approval, comp-off is credited automatically — 1 day for ${dur(rules.data.fullDayMinutes)} or more (capped at the shift length), ½ day for ${dur(rules.data.halfDayMinutes)} or more — valid for ${rules.data.expiryDays} days.`
            : 'Comp-off is switched off (no active comp-off leave type), so holiday work is not credited.')}
        </span>
      </div>
      {clashDates.length > 0 && (
        <div className="hrl-note danger">
          <Icon name="alert" size={16} />
          <span>{clashDates.join(', ')} {clashDates.length === 1 ? 'has' : 'have'} two holidays for the same people. Keep one and delete the other — only one holiday per date is allowed.</span>
        </div>
      )}
      {q.error ? (
        <ErrorBlock error={q.error} retry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <RcEmpty icon="sun" title={`No holidays for ${year}`}>{manage ? `No holidays for ${year} yet — add one or import a ready-made list.` : `No holidays published for ${year} yet.`}</RcEmpty>
      ) : (
        <div className="hrl-hgrid">
          {rows.map((h) => {
            const p = dateParts(h.date);
            const other = clashWith(h);
            const past = p.time < today.getTime();
            const open = manage ? () => setForm(h) : undefined;
            return (
              <article
                key={h.id}
                className={`hrl-hol ${h.type === 'MANDATORY' ? 'mand' : 'opt'}${past ? ' past' : ''}${h.id === nextId ? ' next' : ''}${other ? ' clash' : ''}${open ? ' clickable' : ''}`}
                role={open ? 'button' : undefined}
                tabIndex={open ? 0 : undefined}
                onClick={open}
                onKeyDown={open ? (e) => (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && (e.preventDefault(), open()) : undefined}
              >
                <span className="hrl-hol-date" aria-hidden="true">
                  <span className="hrl-hol-mon">{p.mon}</span>
                  <span className="hrl-hol-day tnum">{p.day}</span>
                  <span className="hrl-hol-wd">{h.weekday}</span>
                </span>
                <span className="hrl-hol-body">
                  <b className="hrl-hol-name">{h.name}</b>
                  <span className="hrl-hol-meta">
                    <span className="tnum">{h.date}</span>
                    {h.id === nextId && <span className="hrl-hol-next">Next up</span>}
                  </span>
                  <span className="hrl-hol-tags">
                    <span className={`hrl-htype ${h.type === 'MANDATORY' ? 'mand' : 'opt'}`}>{h.type === 'MANDATORY' ? 'Mandatory' : 'Optional'}</span>
                    <span className="hrl-hol-loc" title={h.locations}><Icon name="mapPin" size={12} />{h.locations}</span>
                  </span>
                  {other && (
                    <span className="em-status s-deleted hrl-hol-clash" title="Two holidays on one date for the same people — keep one and delete the other">
                      <i aria-hidden="true" />Same date as {other.name}
                    </span>
                  )}
                </span>
                {manage && (
                  <span className="hrl-hol-acts" onClick={(e) => e.stopPropagation()}>
                    <ActBtn icon="pen" label="Edit" onClick={() => setForm(h)} />
                    <ActBtn icon="trash" label="Delete" danger onClick={() => setRemoving(h)} />
                  </span>
                )}
              </article>
            );
          })}
        </div>
      )}
      {form && <HolidayForm row={form === 'add' ? null : form} onClose={() => setForm(null)} />}
      {tool === 'import' && <HolidayImportForm year={year} onClose={() => setTool(null)} />}
      {tool === 'copy' && (
        <ConfirmDialog
          title={`Copy ${year - 1} holidays to ${year}?`}
          body={
            uk
              ? `Every ${year - 1} holiday is added on the same date in ${year}. Holidays already on the ${year} calendar are skipped. Bank holidays move every year (Easter, substitute days) — use Import list for the UK bank holidays instead.`
              : `Every ${year - 1} holiday is added on the same date in ${year}. Holidays already on the ${year} calendar are skipped. Festivals that move every year (Diwali, Holi, Eid…) need their dates corrected afterwards.`
          }
          confirmLabel="Copy holidays"
          busy={copy.isPending}
          onConfirm={() => copy.mutate(year)}
          onClose={() => setTool(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Delete ${removing.name}?`}
          body={`${removing.dateLabel} becomes a normal working day again. Attendance for past dates is recalculated.`}
          confirmLabel="Delete"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

function HolidayForm({ row, onClose }: { row: HolidayRow | null; onClose: () => void }) {
  const look = useLookups(['locations']);
  const save = useAction(
    (v: Record<string, any>): Promise<{ ok: boolean; count?: number }> => {
      const body = { name: v.name, date: v.date, type: v.type, locationIds: v.locationIds ?? [] };
      return row ? lpApi.updateHoliday(row.id, body) : lpApi.createHoliday({ ...body, endDate: v.endDate || null });
    },
    { success: (r) => (row ? 'Holiday updated' : (r.count ?? 1) > 1 ? `${r.count} holiday days added` : 'Holiday added'), invalidate: HOLIDAY_DEPENDENTS },
  );
  const fields: FieldDef[] = [
    { name: 'name', label: 'Holiday name', type: 'text', span: 2, required: true, placeholder: 'Diwali' },
    { name: 'date', label: row ? 'Date' : 'From date', type: 'date', required: true },
    ...(row ? [] : [{ name: 'endDate', label: 'To date', type: 'date', hint: 'Only for holidays longer than one day' } satisfies FieldDef]),
    { name: 'type', label: 'Type', type: 'select', required: true, options: HOLIDAY_TYPES },
    { name: 'locationIds', label: 'Locations', type: 'multiselect', span: 2, options: opts(look.data, 'locations'), hint: 'Leave empty to apply to every location' },
  ];
  if (look.isLoading) return null;
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon={row ? 'pen' : 'sun'} sub={row ? row.dateLabel : 'One day or a range of days'}>{row ? `Edit ${row.name}` : 'Add holiday'}</RcDlgTitle>}
      fields={fields}
      initial={row ? { name: row.name, date: row.date, type: row.type, locationIds: row.locationIds } : { type: 'MANDATORY' }}
      submitLabel={row ? 'Save' : 'Add holiday'}
      onSubmit={(v) => {
        if (v.endDate && v.endDate < v.date) throw new Error('To date must be on or after the from date');
        return save.mutateAsync(v);
      }}
      onClose={onClose}
    />
  );
}

function HolidayImportForm({ year, onClose }: { year: number; onClose: () => void }) {
  const uk = isUk(useMe().region);
  const run = useAction((v: { calendar: HolidayCalendar }) => lpApi.importHolidays({ year, calendar: v.calendar }), {
    success: (r) =>
      (r.count ? `${r.count} ${uk ? 'bank ' : ''}holidays imported` : 'Every holiday in that list is already on the calendar') +
      (r.skipped && r.count ? ` · ${r.skipped} skipped (that date already has a holiday)` : '') +
      (uk && r.message ? ` · ${r.message}` : ''),
    invalidate: HOLIDAY_DEPENDENTS,
  });
  const fields: FieldDef[] = uk
    ? [{ name: 'calendar', label: 'Bank holiday list', type: 'select', span: 2, required: true, options: UK_HOLIDAY_CALENDARS.map((c) => ({ value: c, label: c })) }]
    : [{ name: 'calendar', label: 'Holiday list', type: 'select', span: 2, required: true, options: HOLIDAY_CALENDARS.map((c) => ({ value: c, label: c === 'National' ? 'National (all India)' : `${c} (national + state)` })) }];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="download" sub="Ready-made list · safe to import twice">{uk ? `Import ${year} UK bank holidays` : `Import ${year} holidays`}</RcDlgTitle>}
      intro={
        uk
          ? "Adds the GOV.UK bank holidays for the year, with substitute days. They apply to the work locations set to that nation (Work locations → nation); if no location has a nation yet they apply to every location. Dates that already have a holiday are skipped, so importing twice is safe."
          : 'Adds the built-in list for the year. Holidays already on the calendar are skipped, so importing twice is safe.'
      }
      fields={fields}
      submitLabel="Import"
      onSubmit={(v) => run.mutateAsync(v as { calendar: HolidayCalendar })}
      onClose={onClose}
    />
  );
}
