import { activeTimezone, IDLE_CLAIM_APPROVER_LABEL, IDLE_CLAIM_APPROVERS, isUk, POLICY_BOOL_FIELDS, UK_NATION_LABELS, UK_NATIONS, regionText } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { useState, type CSSProperties } from 'react';
import type { AttendancePolicyDto, LocationRow, PolicyUpdateResult, ShiftAllocationRow, ShiftRow } from '@lexisora/shared';
import { FormModal, MultiSelect, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { DataTable } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { RC_DLG, RcAvatar, RcDlgTitle, RcFigure, RcHero } from '@/modules/people/recruit-ui';
import { HrIc, HrPill, HrSwitch } from './HrKit';
import { del, patch, post } from '@/lib/api';
import { useAction } from '@/lib/query';
import { istToday, tk, useAllocations, useLocation, useLocations, usePolicy, useShifts } from '../api';
import '../time.css';

// ── Shifts ────────────────────────────────────────────────────────────────────
const WEEKLY_OFF_OPTIONS = [
  { value: '6,0', label: 'Sat, Sun' },
  { value: '0', label: 'Sun' },
  { value: '5,6', label: 'Fri, Sat' },
  { value: '6', label: 'Sat' },
  { value: 'none', label: 'None (rotational)' },
];
/** Mon-first key of a weekly-off set ("6,0"); "none" for no fixed weekly off. */
const offKey = (days: number[]) => (days.length ? [...days].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b)).join(',') : 'none');
/** Presets, plus the shift's own combination when it isn't one of them (editing never changes it silently). */
const offOptions = (edit: ShiftRow | null) => {
  const k = edit ? offKey(edit.weeklyOffDays) : null;
  return k && !WEEKLY_OFF_OPTIONS.some((o) => o.value === k) ? [{ value: k, label: `${edit!.weeklyOff} (current)` }, ...WEEKLY_OFF_OPTIONS] : WEEKLY_OFF_OPTIONS;
};

export function ShiftsPage() {
  const [tab, setTab] = useState<'master' | 'alloc'>('master');
  const [form, setForm] = useState<{ edit: ShiftRow | null } | null>(null);
  const [allocOpen, setAllocOpen] = useState(false);
  const [archive, setArchive] = useState<ShiftRow | null>(null);
  const shifts = useShifts();
  const allocs = useAllocations();
  const removeAlloc = useAction((id: string) => del(`/shifts/allocations/${id}`), { success: 'Allocation removed', invalidate: [tk.all, ['lookups']] });
  const archiveShift = useAction((id: string) => del(`/shifts/${id}`), { success: 'Shift archived', invalidate: [tk.all, ['lookups']], onSuccess: () => setArchive(null) });

  const onShifts = (shifts.data ?? []).reduce((s, r) => s + r.employees, 0);
  const currentAllocs = (allocs.data ?? []).filter((r) => r.current).length;

  return (
    <div data-screen-label="Shifts" className="stack rc-page em-page hr-page" style={{ gap: 18 }}>
      <RcHero
        icon="clock"
        title="Shifts"
        sub="Shift master and employee shift allocation."
        actions={
          <>
            <button className="btn rc-btn-ghost" onClick={() => setAllocOpen(true)}>
              <Icon name="users" size={16} />
              Allocate shift
            </button>
            <button className="btn rc-btn-glow" onClick={() => setForm({ edit: null })}>
              <Icon name="plus" size={16} />
              Add shift
            </button>
          </>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={shifts.data ? shifts.data.length : '—'} label="Shift master" icon="layers" tone="blue" on={tab === 'master'} onClick={() => setTab('master')} />
            <RcFigure value={allocs.data ? allocs.data.length : '—'} label="Allocation" icon="calendarCheck" tone="teal" on={tab === 'alloc'} onClick={() => setTab('alloc')} />
            <RcFigure value={shifts.data ? onShifts : '—'} label="Employees on shifts" icon="users" tone="violet" />
            <RcFigure value={allocs.data ? currentAllocs : '—'} label="Current allocations" icon="checkCircle" tone="green" />
          </div>
        }
      />
      {tab === 'master' &&
        (shifts.isError ? (
          <ErrorBlock error={shifts.error} retry={() => void shifts.refetch()} />
        ) : (
          <div className="rc-table em-table hr-table">
            <DataTable<ShiftRow> mobileCards
              loading={shifts.isLoading}
              rows={shifts.data}
              rowKey={(r) => r.id}
              onRowClick={(r) => setForm({ edit: r })}
              columns={[
                {
                  key: 'n',
                  header: 'Shift',
                  render: (r) => (
                    <span className="em-person">
                      <HrIc icon={r.isDefault ? 'star' : 'clock'} tone={r.isDefault ? 'amber' : 'blue'} size={36} />
                      <span className="em-person-text">
                        <b>{r.name}</b>
                        {r.isDefault && <span className="em-status s-active hr-mini"><i aria-hidden="true" />Default</span>}
                      </span>
                    </span>
                  ),
                },
                { key: 't', header: 'Timing', render: (r) => <span className="hr-chip"><Icon name="clock" size={13} />{r.timing}</span> },
                {
                  key: 'g',
                  header: 'Late rules',
                  render: (r) => (
                    <span className="hr-rule">
                      <HrPill tone="amber" icon="hourglass">{r.graceMinutes} min grace</HrPill>
                      <span className="hr-rule-sub">{r.halfDayIfLateByMinutes ? `half day if ${r.halfDayIfLateByMinutes} min+ late` : 'no half-day rule'}{r.lateMarksAllowed > 0 && ` · ${r.lateMarksAllowed} late${r.lateMarksAllowed === 1 ? '' : 's'} allowed a month, then half day${r.lateMarksAllowedFrom ? ` (from ${r.lateMarksAllowedFrom.slice(8, 10)}/${r.lateMarksAllowedFrom.slice(5, 7)})` : ''}`}</span>
                    </span>
                  ),
                },
                { key: 'b', header: 'Break', render: (r) => <span className="hr-chip"><Icon name="coffee" size={13} />{`${r.breakMinutes} min`}</span> },
                { key: 'w', header: 'Weekly off', render: (r) => <HrPill tone="violet" icon="calendar">{r.weeklyOff}</HrPill> },
                { key: 'e', header: 'Employees', render: (r) => <span className="hr-count">{r.employees}</span>, num: true },
                {
                  key: 'x',
                  header: '',
                  render: (r) =>
                    !r.isDefault && (
                      <button className="btn btn-sm hr-row-btn danger" onClick={(e) => { e.stopPropagation(); setArchive(r); }}>
                        <Icon name="archive" size={13} />
                        Archive
                      </button>
                    ),
                },
              ]}
            />
          </div>
        ))}
      {tab === 'alloc' &&
        (allocs.isError ? (
          <ErrorBlock error={allocs.error} />
        ) : (
          <div className="rc-table em-table hr-table">
            <DataTable<ShiftAllocationRow> mobileCards
              loading={allocs.isLoading}
              rows={allocs.data}
              rowKey={(r) => r.id}
              empty="No shift allocations yet. Employees without one follow the default shift."
              columns={[
                {
                  key: 'e',
                  header: 'Employee',
                  render: (r) => (
                    <span className="em-person">
                      <RcAvatar name={r.employeeName} size={34} />
                      <span className="em-person-text"><b className="hr-name-sm">{r.employeeName}</b></span>
                    </span>
                  ),
                },
                { key: 'd', header: 'Department', render: (r) => (r.department ? <span className="em-dept" style={{ '--h': hueOf(r.department) } as CSSProperties}><i aria-hidden="true" />{r.department}</span> : '—') },
                { key: 's', header: 'Shift', render: (r) => <span className="hr-chip strong"><Icon name="clock" size={13} />{r.shiftName}</span> },
                { key: 'f', header: 'From', render: (r) => <span className="hr-date tnum">{r.from}</span> },
                { key: 't', header: 'To', render: (r) => (r.to ? <span className="hr-date tnum">{r.to}</span> : <span className="hr-date open">Ongoing</span>) },
                { key: 'b', header: 'Allocated by', render: (r) => r.allocatedBy ?? '—' },
                {
                  key: 'c',
                  header: 'Status',
                  render: (r) => {
                    const label = r.current ? 'Current' : r.from > istToday() ? 'Upcoming' : 'Past';
                    return <span className={`em-status ${r.current ? 's-active' : label === 'Upcoming' ? 's-other' : 's-exited'}`}><i aria-hidden="true" />{label}</span>;
                  },
                },
                {
                  key: 'x',
                  header: '',
                  render: (r) => (
                    <button className="btn btn-sm hr-row-btn danger" disabled={removeAlloc.isPending} onClick={() => removeAlloc.mutate(r.id)}>
                      <Icon name="trash" size={13} />
                      Remove
                    </button>
                  ),
                },
              ]}
            />
          </div>
        ))}
      {form && <ShiftForm edit={form.edit} onClose={() => setForm(null)} />}
      {allocOpen && <AllocateForm onClose={() => setAllocOpen(false)} />}
      {archive && (
        <ConfirmDialog
          title={`Archive ${archive.name}?`}
          body={archive.employees ? `${archive.employees} employees move to the default shift.` : 'The shift will no longer be available for allocation.'}
          confirmLabel="Archive"
          danger
          busy={archiveShift.isPending}
          onConfirm={() => archiveShift.mutate(archive.id)}
          onClose={() => setArchive(null)}
        />
      )}
    </div>
  );
}

function ShiftForm({ edit, onClose }: { edit: ShiftRow | null; onClose: () => void }) {
  const save = useAction((v: Record<string, unknown>) => (edit ? patch(`/shifts/${edit.id}`, v) : post('/shifts', v)), {
    success: edit ? 'Shift updated' : 'Shift added',
    invalidate: [tk.all, ['lookups']],
  });
  const fields: FieldDef[] = [
    { name: 'name', label: 'Shift name', type: 'text', span: 2, required: true },
    { name: 'start', label: 'Start', type: 'time', required: true },
    { name: 'end', label: 'End', type: 'time', required: true },
    { name: 'graceMinutes', label: 'Grace (min)', type: 'number', required: true },
    { name: 'halfDayIfLateByMinutes', label: 'Half day if late by (min)', type: 'number' },
    { name: 'lateMarksAllowed', label: 'Late arrivals allowed (per month)', type: 'number' },
    { name: 'breakMinutes', label: 'Break (min)', type: 'number', required: true },
    { name: 'weeklyOff', label: 'Weekly off', type: 'select', required: true, options: offOptions(edit) },
    { name: 'minFullDayMinutes', label: 'Full day after (min worked)', type: 'number' },
    { name: 'minHalfDayMinutes', label: 'Half day after (min worked)', type: 'number' },
    { name: 'isDefault', label: 'Default shift for new employees', type: 'checkbox', span: 2 },
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="clock" sub={edit ? edit.timing : 'Timing, grace, late rules and weekly off'}>{edit ? `Edit shift · ${edit.name}` : 'Add shift'}</RcDlgTitle>}
      fields={fields}
      intro={edit && edit.employees > 0 ? <div className="note">Changes recompute this month's attendance of the {edit.employees} people on this shift.</div> : undefined}
      initial={
        edit
          ? { ...edit, weeklyOff: offKey(edit.weeklyOffDays), halfDayIfLateByMinutes: edit.halfDayIfLateByMinutes ?? '' }
          : { start: '09:30', end: '18:30', graceMinutes: 15, halfDayIfLateByMinutes: 120, lateMarksAllowed: 0, breakMinutes: 60, earlyOutGraceMinutes: 15, weeklyOff: '6,0', minFullDayMinutes: 450, minHalfDayMinutes: 240 }
      }
      onSubmit={(v) => {
        const { weeklyOff, ...rest } = v;
        return save.mutateAsync({
          ...rest,
          isDefault: !!v.isDefault,
          halfDayIfLateByMinutes: v.halfDayIfLateByMinutes ? Number(v.halfDayIfLateByMinutes) : null,
          lateMarksAllowed: v.lateMarksAllowed ?? 0,
          earlyOutGraceMinutes: v.earlyOutGraceMinutes ?? undefined,
          minFullDayMinutes: v.minFullDayMinutes ?? undefined,
          minHalfDayMinutes: v.minHalfDayMinutes ?? undefined,
          weeklyOffDays: weeklyOff === 'none' ? [] : String(weeklyOff ?? '').split(',').filter((x) => x !== '').map(Number),
        });
      }}
      onClose={onClose}
    />
  );
}

function AllocateForm({ onClose }: { onClose: () => void }) {
  const lk = useLookups(['employees', 'shifts']);
  const save = useAction((v: Record<string, unknown>) => post('/shifts/allocate', v), { success: 'Shift allocated', invalidate: [tk.all, ['lookups']] });
  if (lk.isLoading) return null;
  const fields: FieldDef[] = [
    { name: 'employeeIds', label: 'Employees', type: 'multiselect', span: 2, required: true, options: opts(lk.data, 'employees') },
    { name: 'shiftId', label: 'Shift', type: 'select', required: true, options: opts(lk.data, 'shifts') },
    { name: 'effectiveFrom', label: 'From date', type: 'date', required: true },
    { name: 'effectiveTo', label: 'To date (optional)', type: 'date' },
  ];
  return <FormModal className={RC_DLG} title={<RcDlgTitle icon="users" sub="Put employees on a shift from a date">Allocate shift</RcDlgTitle>} fields={fields} submitLabel="Allocate" initial={{ effectiveFrom: istToday() }} onSubmit={(v) => save.mutateAsync(v)} onClose={onClose} />;
}

// ── Work locations ───────────────────────────────────────────────────────────
export function LocationsPage() {
  const q = useLocations();
  const uk = isUk(useMe().region);
  const [form, setForm] = useState<{ edit: LocationRow | null } | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const rows = q.data ?? [];
  const bio = rows.filter((r) => r.punchMode === 'BIOMETRIC_ONLY').length;
  const assigned = rows.reduce((s, r) => s + r.employees, 0);

  return (
    <div data-screen-label="Work locations" className="stack rc-page em-page hr-page" style={{ gap: 18 }}>
      <RcHero
        icon="mapPin"
        title="Work locations"
        sub="Offices and their punch rules. Biometric-only locations block web punch for employees assigned there."
        actions={
          <button className="btn rc-btn-glow" onClick={() => setForm({ edit: null })}>
            <Icon name="plus" size={16} />
            Add location
          </button>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={q.data ? rows.length : '—'} label="Locations" icon="building" tone="blue" />
            <RcFigure value={q.data ? bio : '—'} label="Biometric only" icon="shield" tone="violet" />
            <RcFigure value={q.data ? rows.length - bio : '—'} label="Web / desktop allowed" icon="laptop" tone="teal" />
            <RcFigure value={q.data ? assigned : '—'} label="Employees assigned" icon="users" tone="green" />
          </div>
        }
      />
      {q.isError ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        <div className="rc-table em-table hr-table">
          <DataTable<LocationRow> mobileCards
            loading={q.isLoading}
            rows={q.data}
            rowKey={(r) => r.id}
            onRowClick={(r) => setDetail(r.id)}
            columns={[
              {
                key: 'n',
                header: 'Location',
                render: (r) => (
                  <span className="em-person">
                    <HrIc icon={r.isRemote ? 'globe' : 'building'} tone={r.isRemote ? 'teal' : 'blue'} size={36} />
                    <span className="em-person-text"><b>{r.name}</b></span>
                  </span>
                ),
              },
              { key: 'a', header: 'Address', render: (r) => (r.address ? <span className="hr-addr"><Icon name="mapPin" size={13} />{r.address}</span> : '—') },
              { key: 'g', header: 'Geo radius', render: (r) => <span className="hr-chip"><Icon name="target" size={13} />{r.geoRadius}</span> },
              {
                key: 'p',
                header: 'Punch mode',
                render: (r) => (r.punchMode === 'BIOMETRIC_ONLY' ? <HrPill tone="violet" icon="shield">{r.punchModeLabel}</HrPill> : <HrPill tone="teal" icon="laptop">{r.punchModeLabel}</HrPill>),
              },
              ...(uk ? [{ key: 'uk', header: 'UK nation', render: (r: LocationRow) => (r.ukNation ? <span className="hr-chip"><Icon name="flag" size={13} />{UK_NATION_LABELS[r.ukNation as keyof typeof UK_NATION_LABELS] ?? r.ukNation}</span> : <span className="faint">Not set</span>) }] : []),
              { key: 'e', header: 'Employees', render: (r) => <span className="hr-count">{r.employees}</span>, num: true },
            ]}
          />
        </div>
      )}
      {form && <LocationForm edit={form.edit} onClose={() => setForm(null)} />}
      {detail && (
        <LocationDetailModal
          id={detail}
          onClose={() => setDetail(null)}
          onEdit={(r) => {
            setDetail(null);
            setForm({ edit: r });
          }}
        />
      )}
    </div>
  );
}

function LocationForm({ edit, onClose }: { edit: LocationRow | null; onClose: () => void }) {
  const uk = isUk(useMe().region);
  const save = useAction((v: Record<string, unknown>) => (edit ? patch(`/locations/${edit.id}`, v) : post('/locations', v)), {
    success: edit ? 'Location updated' : 'Location added',
    invalidate: [tk.all, ['lookups']],
  });
  const fields: FieldDef[] = [
    { name: 'name', label: 'Name', type: 'text', span: 2, required: true },
    { name: 'address', label: 'Address', type: 'area', span: 2 },
    { name: 'geoRadiusM', label: 'Geo radius (m)', type: 'number' },
    {
      name: 'punchMode',
      label: 'Punch mode',
      type: 'select',
      required: true,
      options: [
        { value: 'BIOMETRIC_ONLY', label: 'Biometric only' },
        { value: 'WEB_DESKTOP_ALLOWED', label: 'Web / desktop allowed' },
      ],
    },
    { name: 'lat', label: 'Latitude (optional)', type: 'text' },
    { name: 'lng', label: 'Longitude (optional)', type: 'text' },
    { name: 'geoFenceWebPunch', label: 'Check geo radius on web punch', type: 'checkbox', span: 2, showIf: (v) => v.punchMode === 'WEB_DESKTOP_ALLOWED' },
    // UK only: which nation's bank holidays apply here (India never shows or sends it).
    ...(uk
      ? [{ name: 'ukNation', label: 'UK nation', type: 'select', span: 2, placeholder: 'Not set', options: UK_NATIONS.map((n) => ({ value: n, label: UK_NATION_LABELS[n] })), hint: 'Decides which bank holidays apply to people at this location.' } satisfies FieldDef]
      : []),
  ];
  return (
    <FormModal
      className={RC_DLG}
      title={<RcDlgTitle icon="mapPin" sub="Address, punch mode and geo radius">{edit ? `Edit location · ${edit.name}` : 'Add work location'}</RcDlgTitle>}
      fields={fields}
      initial={edit ? { ...edit, lat: edit.lat ?? '', lng: edit.lng ?? '' } : { punchMode: 'BIOMETRIC_ONLY', geoRadiusM: 150 }}
      onSubmit={(v) =>
        save.mutateAsync({
          ...v,
          lat: v.lat === null || v.lat === '' ? null : Number(v.lat),
          lng: v.lng === null || v.lng === '' ? null : Number(v.lng),
          geoFenceWebPunch: !!v.geoFenceWebPunch,
        })
      }
      onClose={onClose}
    />
  );
}

function LocationDetailModal({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (r: LocationRow) => void }) {
  const q = useLocation(id);
  const lk = useLookups(['employees']);
  const [pick, setPick] = useState<string[]>([]);
  const [confirmDel, setConfirmDel] = useState(false);
  const assign = useAction((ids: string[]) => post(`/locations/${id}/employees`, { employeeIds: ids }), {
    success: 'Employees assigned',
    invalidate: [tk.all],
    onSuccess: () => setPick([]),
  });
  const remove = useAction(() => del(`/locations/${id}`), { success: 'Location removed', invalidate: [tk.all, ['lookups']], onSuccess: onClose });
  const d = q.data;
  return (
    <Modal
      wide
      className={RC_DLG}
      title={<RcDlgTitle icon="mapPin" sub={d ? d.punchModeLabel : undefined}>{d?.name ?? 'Location'}</RcDlgTitle>}
      onClose={onClose}
      actions={
        d && (
          <>
            {!d.isSystem && (
              <button className="btn btn-ghost" onClick={() => setConfirmDel(true)} disabled={d.employees > 0} title={d.employees > 0 ? 'Move its employees first' : undefined}>
                Delete
              </button>
            )}
            <button className="btn btn-secondary" onClick={() => onEdit(d)}>Edit</button>
            <button className="btn btn-primary" onClick={onClose}>Done</button>
          </>
        )
      }
    >
      {!d ? (
        q.isError ? <ErrorBlock error={q.error} /> : <Loading />
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          <div className="hr-facts">
            <div className="hr-fact t-blue"><HrIc icon="mapPin" tone="blue" size={32} /><span><small>Address</small><b>{d.address ?? '—'}</b></span></div>
            <div className="hr-fact"><HrIc icon={d.punchMode === 'BIOMETRIC_ONLY' ? 'shield' : 'laptop'} tone={d.punchMode === 'BIOMETRIC_ONLY' ? 'violet' : 'teal'} size={32} /><span><small>Punch mode</small><b>{d.punchModeLabel}</b></span></div>
            <div className="hr-fact"><HrIc icon="target" tone="amber" size={32} /><span><small>Geo radius</small><b>{d.geoRadius}{d.geoFenceWebPunch ? ' · checked on web punch' : ''}</b></span></div>
            <div className="hr-fact"><HrIc icon="monitor" tone="green" size={32} /><span><small>Biometric devices</small><b>{d.devices.length ? d.devices.map((x) => `${x.name} (${x.status})`).join(', ') : 'None'}</b></span></div>
          </div>
          <div className="hr-sub-h"><Icon name="users" size={14} />Employees · {d.employeeList.length}</div>
          <div className="hr-emp-list" style={{ maxHeight: 220, overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable', paddingRight: 8 }}>
            {d.employeeList.map((e) => (
              <div key={e.id} className="hr-emp">
                <span className="em-person">
                  <RcAvatar name={e.name} size={30} />
                  <span className="hr-emp-name">{e.name} <span className="em-code tnum">{e.empCode}</span></span>
                </span>
                <span className="faint">{e.department ?? ''} · {e.workMode.toLowerCase()}</span>
              </div>
            ))}
            {d.employeeList.length === 0 && <div className="faint" style={{ fontSize: 13 }}>No one is assigned here yet.</div>}
          </div>
          <div className="field">
            <label>Assign employees</label>
            <MultiSelect options={opts(lk.data, 'employees')} value={pick} onChange={setPick} />
          </div>
          <div>
            <button className="btn btn-primary btn-sm" disabled={!pick.length || assign.isPending} onClick={() => assign.mutate(pick)}>
              <Icon name="userPlus" size={14} />
              Assign {pick.length || ''}
            </button>
          </div>
        </div>
      )}
      {confirmDel && d && (
        <ConfirmDialog title={`Delete ${d.name}?`} confirmLabel="Delete" danger busy={remove.isPending} onConfirm={() => remove.mutate(undefined)} onClose={() => setConfirmDel(false)} />
      )}
    </Modal>
  );
}

// ── Attendance policy ─────────────────────────────────────────────────────────
type BoolKey = { [K in keyof AttendancePolicyDto]: AttendancePolicyDto[K] extends boolean ? K : never }[keyof AttendancePolicyDto];
type NumKey =
  | 'autoIdleMinutes'
  | 'screenshotIntervalMinutes'
  | 'monthlyIdleAllowanceMinutes'
  | 'breakReminderMinutes'
  | 'offlineRetentionDays'
  | 'screenshotRetentionDays'
  | 'lateMarksPerPenalty'
  | 'latePenaltyDays'
  | 'missedPunchAutoCloseHours'
  | 'maxRegularizationsPerMonth'
  | 'regularizationWindowDays';
/** Allowed ranges (policyPatchSchema). */
const NUM_RANGE: Record<NumKey, [number, number, number?]> = {
  autoIdleMinutes: [1, 60],
  screenshotIntervalMinutes: [5, 60],
  monthlyIdleAllowanceMinutes: [0, 600],
  breakReminderMinutes: [0, 480],
  offlineRetentionDays: [1, 30],
  screenshotRetentionDays: [7, 365],
  lateMarksPerPenalty: [1, 31],
  latePenaltyDays: [0, 5, 0.5],
  missedPunchAutoCloseHours: [1, 24],
  maxRegularizationsPerMonth: [0, 31],
  regularizationWindowDays: [1, 60],
};
type SelectKey = 'latePenaltySource' | 'idleDeductionMode' | 'idleClaimApprover';
const SELECT_OPTIONS: Record<SelectKey, { value: string; label: string }[]> = {
  latePenaltySource: [
    { value: 'LEAVE_THEN_LOP', label: 'Leave first, then LOP' },
    { value: 'LOP', label: 'Loss of pay' },
    { value: 'NONE', label: 'No penalty' },
  ],
  idleDeductionMode: [
    { value: 'SHORTFALL_ONLY', label: 'Only the shortfall' },
    { value: 'ALL_IDLE', label: 'All idle time' },
  ],
  idleClaimApprover: IDLE_CLAIM_APPROVERS.map((value) => ({ value, label: IDLE_CLAIM_APPROVER_LABEL[value] })),
};

export function PolicyPage() {
  const q = usePolicy();
  const save = useAction(
    (a: { audience: 'office' | 'remote'; patch: Record<string, unknown> }) => patch<PolicyUpdateResult>(`/attendance-policy/${a.audience}`, a.patch),
    {
      success: (r) =>
        `Policy saved · pushed to ${r.pushedTo} tracker${r.pushedTo === 1 ? '' : 's'}${r.autoCleared.length ? ` · also turned off: ${r.autoCleared.join(', ')}` : ''}`,
      invalidate: [tk.policy, tk.today, ['time', 'month']],
    },
  );
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const { office, remote } = q.data;
  /** Saves one field; resolves false when the server refused it (the input then shows the saved value again). */
  const set = (aud: 'office' | 'remote', key: string, value: unknown) => {
    const p = aud === 'office' ? office : remote;
    return save.mutateAsync({ audience: aud, patch: { [key]: value, expectedVersion: p.version } }).then(
      () => true,
      () => false,
    );
  };

  const bool = (label: string, key: BoolKey) => (
    <div className="rw" key={key}>
      <span className="hr-rule-name"><i className="hr-dot t-blue" aria-hidden="true" />{regionText(label)}</span>
      <span data-aud="Office"><HrSwitch checked={office[key] as boolean} label={`${regionText(label)} · office`} disabled={save.isPending} onChange={(v) => void set('office', key, v)} /></span>
      <span data-aud="Remote / WFH"><HrSwitch checked={remote[key] as boolean} label={`${regionText(label)} · remote`} disabled={save.isPending} onChange={(v) => void set('remote', key, v)} /></span>
    </div>
  );
  const num = (label: string, key: NumKey, unit: string) => (
    <div className="rw" key={key}>
      <span className="hr-rule-name"><i className="hr-dot t-amber" aria-hidden="true" />{label}</span>
      <span data-aud="Office"><NumInput value={office[key]} unit={unit} range={NUM_RANGE[key]} disabled={save.isPending} onSave={(v) => set('office', key, v)} /></span>
      <span data-aud="Remote / WFH"><NumInput value={remote[key]} unit={unit} range={NUM_RANGE[key]} disabled={save.isPending} onSave={(v) => set('remote', key, v)} /></span>
    </div>
  );
  const select = (label: string, key: SelectKey) => (
    <div className="rw" key={key}>
      <span className="hr-rule-name"><i className="hr-dot t-violet" aria-hidden="true" />{label}</span>
      {(['office', 'remote'] as const).map((aud) => (
        <span key={aud} data-aud={aud === 'office' ? 'Office' : 'Remote / WFH'}>
          <select className="input hr-select" style={{ width: 'auto' }} value={(aud === 'office' ? office : remote)[key]} disabled={save.isPending} onChange={(e) => void set(aud, key, e.target.value)}>
            {SELECT_OPTIONS[key].map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </span>
      ))}
    </div>
  );
  const head = (first: string) => (
    <div className="hd">
      <span>{first}</span>
      <span><Icon name="building" size={14} />Office employees</span>
      <span><Icon name="globe" size={14} />Remote / WFH employees</span>
    </div>
  );
  const onCount = (p: AttendancePolicyDto) => POLICY_BOOL_FIELDS.filter((k) => p[k as BoolKey] === true).length;

  return (
    <div data-screen-label="Attendance policy" className="stack rc-page em-page hr-page" style={{ gap: 18 }}>
      <RcHero
        icon="shield"
        title="Attendance policy"
        sub="Controls how and where employees can punch in, late arrival rules, plus desktop tracker rules."
        aside={
          <div className="rc-figs">
            <RcFigure value={`${onCount(office)}/${POLICY_BOOL_FIELDS.length}`} label="Office rules on" icon="building" tone="blue" />
            <RcFigure value={`${onCount(remote)}/${POLICY_BOOL_FIELDS.length}`} label="Remote / WFH rules on" icon="globe" tone="teal" />
            <RcFigure value={`${office.autoIdleMinutes} · ${remote.autoIdleMinutes}`} label="Auto-idle (min)" icon="hourglass" tone="amber" />
            <RcFigure value={`${office.screenshotIntervalMinutes} · ${remote.screenshotIntervalMinutes}`} label="Screenshot every (min)" icon="camera" tone="violet" />
          </div>
        }
      />
      <section className="hr-pol-card t-blue">
        <div className="hr-pol-h">
          <HrIc icon="login" tone="blue" size={40} solid />
          <div>
            <h3>Punching &amp; tracking</h3>
            <p>Where people can punch in, and what the desktop tracker records.</p>
          </div>
        </div>
        <div className="time-matrix hr-matrix">
          {head('Rule')}
          {bool('Biometric punch mandatory', 'biometricMandatory')}
          {bool('Allow web punch-in', 'allowWebPunch')}
          {bool('Allow desktop app punch-in', 'allowDesktopPunch')}
          {bool('Auto-idle when there is no input', 'autoIdleEnabled')}
          {bool('Take screenshots', 'screenshotsEnabled')}
          {bool('Blur screenshots', 'blurScreenshots')}
          {bool('Deduct idle time from payroll', 'deductIdleFromPayroll')}
        </div>
      </section>
      <section className="hr-pol-card t-amber">
        <div className="hr-pol-h">
          <HrIc icon="hourglass" tone="amber" size={40} solid />
          <div>
            <h3>Late arrival</h3>
          </div>
        </div>
        <div className="hr-pol-note">
          <Icon name="alert" size={15} />
          <span>
            Grace minutes, “half day if late by” and late arrivals allowed per month are set per shift on the Shifts page. With an allowed number (e.g. 3), lates 1–3 cost nothing and from the 4th the first half of that day is a half day (booked as half-day leave when the switch below is on). The penalty rows below apply only to shifts without an allowed number. A late half day is never also charged as a late-mark penalty.
          </span>
        </div>
        <div className="time-matrix hr-matrix">
          {head('Rule')}
          {bool('Ask why on a late web punch-in (popup with reason)', 'lateReasonRequired')}
          {num('Late marks per penalty', 'lateMarksPerPenalty', 'marks')}
          {num('Penalty for those late marks', 'latePenaltyDays', 'day')}
          {select('Penalty taken from', 'latePenaltySource')}
          {bool('Book a half-day leave for a late half day (half-day limit or over the allowed lates)', 'lateHalfDayAsLeave')}
          {bool('Early punch-out counts as late mark', 'earlyOutCountsAsLate')}
          {bool('Punch-in reminder after shift start + grace', 'punchInReminder')}
        </div>
      </section>
      <section className="hr-pol-card t-violet">
        <div className="hr-pol-h">
          <HrIc icon="settings" tone="violet" size={40} solid />
          <div>
            <h3>Limits &amp; tracker settings</h3>
          </div>
        </div>
        <div className="time-matrix hr-matrix">
          {head('Setting')}
          {num('Auto-idle threshold', 'autoIdleMinutes', 'min')}
          {num('Screenshot interval', 'screenshotIntervalMinutes', 'min')}
          {num('Monthly idle allowance before deduction', 'monthlyIdleAllowanceMinutes', 'min')}
          {select('Idle deducted from payroll', 'idleDeductionMode')}
          {select('Idle reasons (“Working / meeting / call” or idle with a reason) shown to · counted as work, they can mark “not work”', 'idleClaimApprover')}
          {num('Break reminder after continuous work', 'breakReminderMinutes', 'min')}
          {num('Screenshot retention', 'screenshotRetentionDays', 'days')}
          {num('Offline data retention on device', 'offlineRetentionDays', 'days')}
          {num('Auto-close open session after shift end', 'missedPunchAutoCloseHours', 'h')}
          {num('Correction requests per month', 'maxRegularizationsPerMonth', '')}
          {num('Correction window', 'regularizationWindowDays', 'days')}
          {bool('Weekly timesheet required', 'timesheetRequired')}
          {bool('Desktop tracker required while punched in', 'trackerRequired')}
        </div>
      </section>
      <div className="hr-pol-foot">
        <Icon name="history" size={14} />
        <span>
          Last changed {new Date(remote.updatedAt > office.updatedAt ? remote.updatedAt : office.updatedAt).toLocaleString('en-IN', { timeZone: activeTimezone(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          {(remote.updatedAt > office.updatedAt ? remote.updatedByName : office.updatedByName) ? ` by ${remote.updatedAt > office.updatedAt ? remote.updatedByName : office.updatedByName}` : ''}. Changes reach desktop trackers immediately.
        </span>
      </div>
    </div>
  );
}

/** `range`: [min, max, step?] — out-of-range or refused values go back to the saved value. */
function NumInput({ value, unit, range, disabled, onSave }: { value: number; unit: string; range: [number, number, number?]; disabled?: boolean; onSave: (v: number) => Promise<boolean> }) {
  const [v, setV] = useState(String(value));
  const [prev, setPrev] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setV(String(value));
  }
  const [min, max, step = 1] = range;
  const commit = () => {
    const n = Number(v);
    const ok = Number.isFinite(n) && v.trim() !== '' && n >= min && n <= max && Math.abs(n / step - Math.round(n / step)) < 1e-9;
    if (!ok) return setV(String(value));
    if (n !== value) void onSave(n).then((saved) => !saved && setV(String(value)));
  };
  return (
    <span className="row hr-num" style={{ gap: 6 }}>
      <input
        className="input time-num-input"
        inputMode={step < 1 ? 'decimal' : 'numeric'}
        value={v}
        disabled={disabled}
        title={`${min}–${max}${step < 1 ? ` in steps of ${step}` : ''}`}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      {unit && <span className="hr-unit">{unit}</span>}
    </span>
  );
}
