import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  DOC_CATEGORY_LABELS,
  EXIT_TYPE_LABELS,
  EXIT_TYPES,
  VAULT_UPLOAD_TYPES,
  activeRegion,
  formatDate,
  formatHm,
  formatINR,
  type ExitCaseDto,
  type ProfileAssetRow,
  type ProfileAttendanceRow,
  type ProfileDto,
  type ProfilePayRow,
  type ProfileTab,
} from '@lexisora/shared';
import { fileUrl, uploadFile } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Tag } from '@/components/ui';
import { presenceRingStyle, presenceText } from '@/components/presence-dot';
import { usePresence } from '@/lib/presence';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { DevicesPanel } from '@/modules/tracker/DevicesPanel';
import { CareerTab } from './CareerTab';
import { CustomizeTab } from './CustomizeTab';
import { ScreenshotGrid, ScreenshotIntervalEditor } from '@/modules/tracker/widgets';
import { lpApi, lpKeys } from '@/modules/leavepay/api';
import '@/modules/leavepay/gratuity.css';
import { peopleApi, peopleKeys } from '../api';
import { DocumentsTable, EmployeeFormModal, SelfEditModal, WORK_MODE_SHORT, statusTone, todayKey } from '../components';
import { RcSeg, type RcTone } from '../recruit-ui';
import '../people.css';
import '../profile-premium.css';

const TAB_LABEL: Record<ProfileTab, string> = { overview: 'Overview', career: 'Career', documents: 'Documents', assets: 'Assets', pay: 'Offer & pay', attendance: 'Attendance', screenshots: 'Screenshots', devices: 'Devices', customize: 'Customize' };
const TAB_ICON: Record<ProfileTab, IconName> = { overview: 'user', career: 'history', documents: 'fileText', assets: 'laptop', pay: 'wallet', attendance: 'calendarCheck', screenshots: 'camera', devices: 'monitor', customize: 'palette' };
const MODE_ICON: Record<string, IconName> = { OFFICE: 'building', REMOTE: 'globe', HYBRID: 'laptop' };

/** Colour family for the status pill and the dot on the photo (same families as the Employees list). */
function profileKind(p: ProfileDto): 'active' | 'intern' | 'notice' | 'exited' | 'deleted' | 'other' {
  if (p.deletedAt) return 'deleted';
  if (p.status === 'EXITED') return 'exited';
  if (p.status === 'NOTICE_PERIOD') return p.exitCase?.overdue ? 'deleted' : 'notice';
  if (p.employmentType === 'INTERN') return 'intern';
  if (p.status === 'ACTIVE') return 'active';
  return 'other';
}

/** Overview cards: the API sends a flat label/value list, grouped here by label. */
type GroupKey = 'contact' | 'work' | 'personal' | 'finance' | 'other';
const OVERVIEW_GROUPS: { key: GroupKey; title: string; icon: IconName; tone: RcTone }[] = [
  { key: 'contact', title: 'Contact', icon: 'contact', tone: 'blue' },
  { key: 'work', title: 'Work & employment', icon: 'briefcase', tone: 'teal' },
  { key: 'personal', title: 'Personal', icon: 'heart', tone: 'violet' },
  { key: 'finance', title: 'Bank & tax', icon: 'wallet', tone: 'amber' },
  { key: 'other', title: 'More details', icon: 'layers', tone: 'slate' },
];
const FIELD_GROUP: Record<string, GroupKey> = {
  'Official email': 'contact', Phone: 'contact', 'Personal email': 'contact', 'Emergency contact': 'contact', Address: 'contact',
  Shift: 'work', 'Work location': 'work', Branch: 'work', 'Employment type': 'work', 'Last working day': 'work', 'Exited on': 'work',
  'Blood group': 'personal', 'Date of birth': 'personal',
  PAN: 'finance', 'National Insurance number': 'finance', 'Bank account': 'finance', 'Tax regime': 'finance',
};
const FIELD_ICON: Record<string, IconName> = {
  'Official email': 'send', Phone: 'phone', 'Personal email': 'send', 'Emergency contact': 'lifebuoy', Address: 'mapPin',
  Shift: 'clock', 'Work location': 'pin', Branch: 'building', 'Employment type': 'briefcase', 'Last working day': 'logout', 'Exited on': 'logout',
  'Blood group': 'heart', 'Date of birth': 'cake',
  PAN: 'idCard', 'National Insurance number': 'idCard', 'Bank account': 'creditCard', 'Tax regime': 'receipt',
};
const groupOf = (label: string): GroupKey => FIELD_GROUP[label] ?? 'other';
const isFilled = (v: string | null | undefined) => !!v && v.trim() !== '' && v.trim() !== '—';

function mondayOf(dateKey: string) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - dow * 86400000).toISOString().slice(0, 10);
}
const shiftWeek = (wk: string, n: number) => new Date(new Date(`${wk}T00:00:00Z`).getTime() + n * 7 * 86400000).toISOString().slice(0, 10);

/** Employee profile (/employees/:id) and own profile (/me). */
export default function ProfilePage({ self }: { self?: boolean }) {
  const params = useParams();
  const id = self ? 'me' : params.id!;
  const nav = useNavigate();
  const can = useCan();
  const [sp, setSp] = useSearchParams();
  const [dialog, setDialog] = useState<null | 'edit' | 'exit' | 'convert' | 'invite' | 'delete'>(null);
  const q = useQuery({ queryKey: peopleKeys.profile(id), queryFn: () => peopleApi.profile(id) });
  // The strip scrolls once the tabs outgrow the width: keep the selected one in view, so arriving
  // on ?tab=customize (the last tab) does not land on a tab that is off-screen.
  const tabStrip = useRef<HTMLDivElement>(null);
  const tabParam = sp.get('tab') ?? 'overview';
  useEffect(() => {
    tabStrip.current?.querySelector('.rc-seg-btn.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tabParam]);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const p = q.data;
  const tab = (p.visibleTabs.includes(sp.get('tab') as ProfileTab) ? sp.get('tab') : 'overview') as ProfileTab;
  const setTab = (t: ProfileTab) => setSp(t === 'overview' ? {} : { tab: t }, { replace: true });
  const joined = p.joiningDate ? formatDate(p.joiningDate) : null;

  const kind = profileKind(p);
  const statusText = p.exitCase?.overdue ? `${p.statusLabel} · overdue` : p.statusLabel;

  return (
    <div data-screen-label={self ? 'My profile' : 'Employee profile'} className="stack rc-page ep-page" style={{ gap: 18 }}>
      {!self && can('employees.view') && (
        <button className="ep-back" onClick={() => nav('/employees')}>
          <Icon name="arrowLeft" size={15} />
          Employees
        </button>
      )}

      <section className="ep-hero">
        <svg className="ep-hero-art" viewBox="0 0 400 240" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1">
            <circle cx="340" cy="30" r="70" />
            <circle cx="340" cy="30" r="125" strokeDasharray="2 7" />
            <circle cx="340" cy="30" r="180" />
          </g>
        </svg>
        <div className="ep-hero-id">
          <ProfilePhoto employeeId={p.id} name={p.fullName} photoFileId={p.photoFileId} initials={p.initials} kind={kind} />
          <div className="ep-hero-text">
            <span className="ep-code tnum"><Icon name="idCard" size={13} />{p.empCode}</span>
            <h2>
              {p.fullName}
              <ProfilePresence employeeId={p.id} />
            </h2>
            <div className="ep-hero-meta">
              {p.designation && <span><Icon name="briefcase" size={14} />{p.designation}</span>}
              {p.department && <span><Icon name="building" size={14} />{p.department}</span>}
              {p.manager && <span><Icon name="user" size={14} />Reports to <b>{p.manager}</b></span>}
            </div>
            <div className="ep-hero-tags">
              <span className={`em-status s-${kind}`}><i aria-hidden="true" />{statusText}</span>
              <span className="ep-chip"><Icon name={MODE_ICON[p.workMode] ?? 'building'} size={13} />{WORK_MODE_SHORT[p.workMode] ?? p.workMode}</span>
              {joined && <span className="ep-chip"><Icon name="calendar" size={13} />{p.status === 'ONBOARDING' ? `Joins ${joined}` : `Joined ${joined}`}</span>}
              {p.badges.map((b) => <span key={b} className="ep-chip ep-chip-gold"><Icon name="award" size={13} />{b}</span>)}
              {p.moreBadges > 0 && <span className="ep-chip">+{p.moreBadges} more</span>}
            </div>
          </div>
        </div>
        <div className="ep-hero-actions">
          {can('idcard.manage') ? (
            <button className="btn rc-btn-ghost" onClick={() => nav(`/id-card?employee=${p.id}`)}><Icon name="idCard" size={16} />ID card</button>
          ) : p.isSelf ? (
            <button className="btn rc-btn-ghost" onClick={() => nav('/visiting-card')}><Icon name="contact" size={16} />{can('vcard.self') ? 'Visiting card' : 'My ID card'}</button>
          ) : null}
          {p.canLifecycle && p.status === 'ONBOARDING' && <button className="btn rc-btn-ghost" onClick={() => setDialog('invite')}><Icon name="send" size={16} />Resend invite</button>}
          {p.canLifecycle && p.employmentType === 'INTERN' && p.status === 'ACTIVE' && <button className="btn rc-btn-ghost" onClick={() => setDialog('convert')}><Icon name="graduation" size={16} />Convert to full-time</button>}
          {p.canLifecycle && (p.status === 'ACTIVE' || p.status === 'ONBOARDING') && <button className="btn rc-btn-ghost" onClick={() => setDialog('exit')}><Icon name="logout" size={16} />Start exit</button>}
          {p.canLifecycle && !p.isSelf && !p.deletedAt && <button className="btn ep-btn-danger" onClick={() => setDialog('delete')}><Icon name="trash" size={16} />Delete</button>}
          {!p.deletedAt && p.canEdit && <button className="btn rc-btn-glow" onClick={() => setDialog('edit')}><Icon name="pen" size={16} />Edit profile</button>}
        </div>
      </section>

      {p.deletedAt && <DeletedBanner p={p} />}

      <div className="ep-tabs" ref={tabStrip}>
        <RcSeg label="Profile sections" value={tab} onChange={setTab} options={p.visibleTabs.map((t) => ({ value: t, label: TAB_LABEL[t], icon: TAB_ICON[t] }))} />
      </div>

      <div className="ep-body">
        {tab === 'overview' && <Overview p={p} />}
        {tab === 'career' && <CareerTab p={p} />}
        {tab === 'documents' && <DocumentsTab p={p} />}
        {tab === 'assets' && <AssetsTab id={p.id} />}
        {tab === 'pay' && (
          <div className="stack" style={{ gap: 14 }}>
            <PayTab id={p.id} />
            <GratuityCard id={p.id} />
          </div>
        )}
        {tab === 'attendance' && <AttendanceTab id={p.id} />}
        {tab === 'screenshots' && <ScreenshotsTab id={p.id} isSelf={p.isSelf} />}
        {tab === 'devices' && <DevicesPanel employeeId={p.id} />}
        {tab === 'customize' && <CustomizeTab />}
      </div>

      {dialog === 'edit' && (p.canEdit ? <EmployeeFormModal profile={p} onClose={() => setDialog(null)} /> : <SelfEditModal profile={p} onClose={() => setDialog(null)} />)}
      {dialog === 'exit' && <StartExitModal p={p} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && <DeleteEmployeeModal p={p} onClose={() => setDialog(null)} onDone={() => nav('/employees')} />}
      {dialog === 'convert' && <ConvertModal p={p} onClose={() => setDialog(null)} />}
      {dialog === 'invite' && <ResendInvite p={p} onClose={() => setDialog(null)} />}    </div>
  );
}

/** The profile photo; its ring takes the person's live status colour. */
function ProfilePhoto({ employeeId, name, photoFileId, initials, kind }: { employeeId: string; name: string; photoFileId: string | null; initials: string; kind: string }) {
  const e = usePresence({ employeeId });
  return (
    <div
      className={`ep-photo${e ? ' has-presence' : ''}`}
      style={{ '--h': hueOf(name), ...(e ? presenceRingStyle(e.status) : {}) } as CSSProperties}
      title={e ? presenceText(e) : undefined}
    >
      <span>{photoFileId ? <img src={fileUrl(photoFileId)} alt="" /> : initials}</span>
      <i className={`ep-photo-dot k-${kind}`} aria-hidden="true" />
    </div>
  );
}

/** "Available" / "Offline · last seen 2 h ago" next to the name, live. */
function ProfilePresence({ employeeId }: { employeeId: string }) {
  const e = usePresence({ employeeId });
  if (!e) return null;
  return <span className="pp-presence">{presenceText(e)}</span>;
}

function Overview({ p }: { p: ProfileDto }) {
  const groups = OVERVIEW_GROUPS.map((g) => ({ ...g, rows: p.overview.filter((r) => groupOf(r.label) === g.key) })).filter((g) => g.rows.length > 0);
  const filled = p.overview.filter((r) => isFilled(r.value)).length;
  const pct = p.overview.length ? Math.round((filled / p.overview.length) * 100) : 0;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="ep-complete">
        <span className="ep-complete-ic" aria-hidden="true"><Icon name="sparkle" size={16} /></span>
        <div className="ep-complete-text">
          <b>Profile {pct}% complete</b>
          <span>{filled} of {p.overview.length} details filled in{pct < 100 ? ' · the rest show as “Not added”' : ''}</span>
        </div>
        <div className="ep-complete-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
      </div>
      <div className="ep-grid">
        {groups.map((g) => (
          <section key={g.key} className={`ep-card t-${g.tone}`}>
            <header className="ep-card-head">
              <span className="ep-card-ic" aria-hidden="true"><Icon name={g.icon} size={17} /></span>
              <h3>{g.title}</h3>
              <span className="ep-card-n tnum">{g.rows.length}</span>
            </header>
            <dl className="ep-fields">
              {g.rows.map((r) => (
                <div key={r.label} className={`ep-field${isFilled(r.value) ? '' : ' empty'}`}>
                  <span className="ep-field-ic" aria-hidden="true"><Icon name={FIELD_ICON[r.label] ?? 'dot'} size={15} /></span>
                  <dt>{r.label}</dt>
                  <dd>{isFilled(r.value) ? r.value : 'Not added'}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      {p.exitCase && p.exitCase.status !== 'WITHDRAWN' && <ExitPanel p={p} ec={p.exitCase} />}
    </div>
  );
}

function ExitPanel({ p, ec }: { p: ProfileDto; ec: ExitCaseDto }) {
  const [confirm, setConfirm] = useState<null | 'withdraw' | 'complete'>(null);
  const [override, setOverride] = useState('');
  const inv = [['people', 'profile'], peopleKeys.employees];
  const item = useAction((a: { key: string; status: 'PENDING' | 'DONE' | 'NA' }) => peopleApi.updateChecklist(p.id, a.key, a.status), { success: 'Checklist updated', invalidate: inv });
  const withdraw = useAction(() => peopleApi.withdrawExit(p.id), { success: 'Exit withdrawn · employee is active again', invalidate: inv, onSuccess: () => setConfirm(null) });
  const complete = useAction(() => peopleApi.completeExit(p.id, override || null), { success: `${p.fullName} marked as exited`, invalidate: inv, onSuccess: () => setConfirm(null) });
  const closed = ec.status === 'COMPLETED' || p.status === 'EXITED';
  const settled = ec.items.filter((i) => i.status !== 'PENDING').length;
  const pct = ec.items.length ? Math.round((settled / ec.items.length) * 100) : 0;
  const tone = closed ? 'slate' : ec.overdue ? 'red' : 'amber';
  return (
    <section className={`ep-exit t-${tone}`}>
      <header className="ep-exit-head">
        <span className="ep-exit-ic" aria-hidden="true"><Icon name={closed ? 'checkCircle' : 'hourglass'} size={20} /></span>
        <div className="ep-exit-text">
          <span className="ep-kicker">Exit · {EXIT_TYPE_LABELS[ec.exitType as keyof typeof EXIT_TYPE_LABELS] ?? ec.exitType}</span>
          <div className="ep-exit-dates">
            <span><small>Resigned</small><b>{formatDate(ec.resignationDate)}</b></span>
            <Icon name="arrowRight" size={14} />
            <span><small>Last working day</small><b>{formatDate(ec.lastWorkingDay)}</b></span>
            {ec.noticeShortfallDays > 0 && <span className="ep-exit-short">Notice shortfall · {ec.noticeShortfallDays} day{ec.noticeShortfallDays === 1 ? '' : 's'}</span>}
          </div>
          {ec.overdue && !closed && <div className="ep-exit-warn"><Icon name="alert" size={14} />The last working day has passed — complete the exit below.</div>}
          {ec.reason && <div className="ep-exit-reason">“{ec.reason}”</div>}
        </div>
        <div className="ep-exit-side">
          <div className="ep-exit-prog">
            <span className="tnum"><b>{settled}</b>/{ec.items.length} cleared</span>
            <div className="ep-exit-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
          </div>
          {p.canLifecycle && !closed && (
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-secondary btn-sm" onClick={() => setConfirm('withdraw')}>Withdraw</button>
              <button className="btn btn-primary btn-sm" onClick={() => setConfirm('complete')}>Complete exit</button>
            </div>
          )}
        </div>
      </header>
      <ol className="ep-checklist">
        {ec.items.map((i) => (
          <li key={i.key} className={`ep-check st-${i.status.toLowerCase()}`}>
            <span className="ep-check-ic" aria-hidden="true"><Icon name={i.status === 'DONE' ? 'check' : i.status === 'NA' ? 'x' : 'dot'} size={14} /></span>
            <div className="ep-check-text">
              <div className="ep-check-title">
                {i.label}
                {i.blocking && <span className="ep-req">Required</span>}
                {i.auto && <span className="ep-auto">Automatic</span>}
              </div>
              <div className="ep-check-sub">
                <span className="ep-owner">{i.ownerRole}</span>
                {i.doneByName && <span>{i.status === 'NA' ? 'Marked N/A' : 'Done'} by {i.doneByName}{i.doneAt ? ` · ${formatDate(i.doneAt)}` : ''}</span>}
              </div>
            </div>
            {p.canLifecycle && !closed && !i.auto ? (
              <select className="input ep-check-select" aria-label={`${i.label} status`} value={i.status} onChange={(e) => item.mutate({ key: i.key, status: e.target.value as 'PENDING' | 'DONE' | 'NA' })}>
                <option value="PENDING">Pending</option>
                <option value="DONE">Done</option>
                <option value="NA">Not applicable</option>
              </select>
            ) : (
              <span className={`ep-check-pill st-${i.status.toLowerCase()}`}>{i.status === 'DONE' ? 'Done' : i.status === 'NA' ? 'N/A' : 'Pending'}</span>
            )}
          </li>
        ))}
      </ol>
      {!closed && ec.blockers.length > 0 && (
        <div className="ep-blockers">
          <Icon name="lock" size={15} />
          <span>Before completing:</span>
          {ec.blockers.map((b) => <b key={b}>{b}</b>)}
        </div>
      )}
      {confirm === 'withdraw' && (
        <ConfirmDialog title="Withdraw this exit?" body={`${p.fullName} goes back to active and the checklist is closed.`} confirmLabel="Withdraw exit" busy={withdraw.isPending} onClose={() => setConfirm(null)} onConfirm={() => withdraw.mutate(undefined)} />
      )}
      {confirm === 'complete' && (
        <Modal
          title={`Complete exit for ${p.fullName}`}
          onClose={() => setConfirm(null)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn btn-danger" disabled={complete.isPending || (!ec.canComplete && override.trim().length < 2)} onClick={() => complete.mutate(undefined)}>Mark as exited</button>
            </>
          }
        >
          <div className="dialog-body">Login is disabled, tracker devices are revoked and the employee moves to the Exited tab.</div>
          {!ec.canComplete && (
            <div className="field">
              <label htmlFor="ov">Override reason (checklist still open: {ec.blockers.join(', ')})</label>
              <textarea id="ov" className="input" value={override} onChange={(e) => setOverride(e.target.value)} />
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}

function StartExitModal({ p, onClose }: { p: ProfileDto; onClose: () => void }) {
  const start = useAction((b: Record<string, unknown>) => peopleApi.startExit(p.id, b as never), { success: `${p.fullName} moved to notice period`, invalidate: [['people', 'profile'], peopleKeys.employees] });
  const fields: FieldDef[] = [
    { name: 'exitType', label: 'Exit type', type: 'select', required: true, options: EXIT_TYPES.map((t) => ({ value: t, label: EXIT_TYPE_LABELS[t] })) },
    { name: 'resignationDate', label: 'Resignation / notice date', type: 'date', required: true },
    { name: 'lastWorkingDay', label: 'Last working day', type: 'date', hint: 'Leave blank to apply the notice period from policy' },
    { name: 'reason', label: 'Reason / notes', type: 'area' },
  ];
  return (
    <FormModal
      title={`Start exit · ${p.fullName}`}
      fields={fields}
      initial={{ exitType: p.employmentType === 'INTERN' ? 'END_OF_INTERNSHIP' : 'RESIGNATION', resignationDate: todayKey() }}
      submitLabel="Start notice period"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Creates the exit checklist (asset return, knowledge transfer, full & final). The manager and HR are notified.</span>}
      onClose={onClose}
      onSubmit={(v) => start.mutateAsync(v)}
    />
  );
}

function ConvertModal({ p, onClose }: { p: ProfileDto; onClose: () => void }) {
  const lk = useLookups(['designations']);
  const conv = useAction((b: { effectiveDate: string; designationId: string }) => peopleApi.convertIntern(p.id, b.effectiveDate, b.designationId), { success: `${p.fullName} converted to full-time`, invalidate: [['people', 'profile'], peopleKeys.employees] });
  if (lk.isLoading) return null;
  return (
    <FormModal
      title={`Convert ${p.fullName} to full-time`}
      fields={[
        { name: 'effectiveDate', label: 'Effective date', type: 'date', required: true },
        { name: 'designationId', label: 'New designation', type: 'select', required: true, options: opts(lk.data, 'designations') },
      ]}
      initial={{ effectiveDate: todayKey() }}
      submitLabel="Convert"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>A new full-time Emp ID is issued; the intern ID stays on record.</span>}
      onClose={onClose}
      onSubmit={(v) => conv.mutateAsync(v as { effectiveDate: string; designationId: string })}
    />
  );
}

function ResendInvite({ p, onClose }: { p: ProfileDto; onClose: () => void }) {
  const send = useAction(() => peopleApi.resendInvite(p.id), { success: (r) => (r.inviteSent ? 'Invite sent' : 'Invite could not be emailed'), onSuccess: onClose });
  return <ConfirmDialog title="Resend onboarding invite?" body={`A fresh set-password link (valid 7 days) is emailed to ${p.fullName}. The previous link stops working.`} confirmLabel="Resend invite" busy={send.isPending} onClose={onClose} onConfirm={() => send.mutate(undefined)} />;
}

function DocumentsTab({ p }: { p: ProfileDto }) {
  const nav = useNavigate();
  const can = useCan();
  const [uploading, setUploading] = useState(false);
  const q = useQuery({ queryKey: ['people', 'profile', p.id, 'documents'], queryFn: () => peopleApi.profileDocuments(p.id) });
  const up = useAction((b: Record<string, unknown>) => peopleApi.uploadFor(p.id, b as never), { success: 'Uploaded', invalidate: [['people', 'profile', p.id, 'documents'], peopleKeys.vault] });
  if (q.error) return <ErrorBlock error={q.error} />;
  const hr = can('employees.manage') && !p.isSelf;
  return (
    <Section
      tone="violet"
      icon="fileText"
      title="Documents"
      count={q.data?.length}
      lead={<><Icon name="lock" size={13} />Visible only to {p.isSelf ? 'you' : p.fullName.split(' ')[0]} and HR.</>}
      tools={
        p.isSelf ? (
          <button className="btn btn-secondary btn-sm" onClick={() => nav('/vault')}><Icon name="folder" size={14} />Open my vault</button>
        ) : (
          hr && <button className="btn btn-primary btn-sm" onClick={() => setUploading(true)}><Icon name="plus" size={14} />Upload document</button>
        )
      }
    >
      <div className="ptable">
        <DocumentsTable rows={q.data} loading={q.isLoading} employeeId={p.id} />
      </div>
      {uploading && (
        <FormModal
          title={`Upload document for ${p.fullName}`}
          fields={[
            { name: 'docType', label: 'Folder / category', type: 'select', required: true, span: 2, options: [{ value: 'COMPENSATION_BREAKDOWN', label: `${DOC_CATEGORY_LABELS.OFFER_COMPENSATION} · Compensation breakdown` }, { value: 'RELIEVING_LETTER', label: 'Employment · Relieving letter' }, ...VAULT_UPLOAD_TYPES] },
            { name: 'title', label: 'Title', type: 'text', span: 2, placeholder: 'Defaults to the document type' },
            { name: 'fileId', label: 'File', type: 'file', required: true, category: 'vault', accept: '.pdf,image/*' },
            { name: 'expiresOn', label: 'Valid until', type: 'date', hint: 'Passport, visa, licence, certificate: HR is reminded before it lapses' },
            { name: 'tags', label: 'Tags', type: 'text', span: 2 },
          ]}
          submitLabel="Upload"
          onClose={() => setUploading(false)}
          onSubmit={(v) => up.mutateAsync(v)}
        />
      )}
    </Section>
  );
}

/** One profile tab's frame: the Overview card look (icon, title, count), tools on the right, a one-line lead. */
function Section({ tone, icon, title, count, tools, lead, children }: { tone: RcTone; icon: IconName; title: string; count?: number; tools?: ReactNode; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className={`ep-card t-${tone} ep-sec`}>
      <header className="ep-card-head">
        <span className="ep-card-ic" aria-hidden="true"><Icon name={icon} size={17} /></span>
        <h3>{title}</h3>
        {count != null && count > 0 && <span className="ep-card-n tnum">{count}</span>}
        {tools && <div className="ep-sec-tools">{tools}</div>}
      </header>
      {lead && <p className="ep-sec-lead">{lead}</p>}
      <div className="ep-sec-body">{children}</div>
    </section>
  );
}

function AssetsTab({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['people', 'profile', id, 'assets'], queryFn: () => peopleApi.profileAssets(id) });
  const cols: Column<ProfileAssetRow>[] = [
    {
      key: 'i',
      header: 'Item',
      render: (r) => (
        <span className="ep-cell">
          <span className="ep-cell-ic" aria-hidden="true"><Icon name="laptop" size={15} /></span>
          <b>{r.item}</b>
        </span>
      ),
    },
    { key: 's', header: 'Serial', render: (r) => (r.serial ? <code className="ep-code">{r.serial}</code> : '—') },
    { key: 'a', header: 'Assigned', render: (r) => r.assigned },
    { key: 't', header: 'Status', render: (r) => <Tag tone={statusTone(r.status)}>{r.statusLabel}</Tag> },
  ];
  if (q.error) return <ErrorBlock error={q.error} />;
  return (
    <Section tone="teal" icon="laptop" title="Assets" count={q.data?.rows.length} lead="Company equipment issued to this person. Return it on the last working day.">
      <div className="ptable">
        <DataTable columns={cols} rows={q.data?.rows} loading={q.isLoading} rowKey={(r) => r.id} empty="No assets assigned." />
      </div>
    </Section>
  );
}

function PayTab({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['people', 'profile', id, 'pay'], queryFn: () => peopleApi.profilePay(id) });
  const cols: Column<ProfilePayRow>[] = [
    { key: 'c', header: 'Component', render: (r) => (r.isTotal ? <b className="ep-total">{r.component}</b> : r.component) },
    { key: 'm', header: 'Monthly', num: true, render: (r) => (r.isTotal ? <b className="ep-total">{formatINR(r.monthlyPaise)}</b> : formatINR(r.monthlyPaise)) },
    { key: 'a', header: 'Annual', num: true, render: (r) => (r.isTotal ? <b className="ep-total">{formatINR(r.annualPaise)}</b> : formatINR(r.annualPaise)) },
  ];
  if (q.error) return <ErrorBlock error={q.error} />;
  return (
    <Section
      tone="amber"
      icon="wallet"
      title="Offer & pay"
      tools={q.data?.effectiveFrom ? <span className="ep-sec-chip"><Icon name="calendar" size={12} />Effective {formatDate(q.data.effectiveFrom)}</span> : undefined}
      lead={<><Icon name="lock" size={13} />Visible only to the employee and Payroll/HR.</>}
    >
      <div className="ptable ep-pay">
        <DataTable columns={cols} rows={q.data?.rows} loading={q.isLoading} rowKey={(r) => r.component} empty="No salary structure has been set up yet." />
      </div>
    </Section>
  );
}

/** India: gratuity accrued so far (or due at exit), under the Pay tab. Hidden where it doesn't apply. */
function GratuityCard({ id }: { id: string }) {
  const india = activeRegion() === 'IN';
  const q = useQuery({ queryKey: lpKeys.gratuityOf(id), queryFn: () => lpApi.gratuityOf(id), enabled: india });
  const v = q.data;
  if (!india || q.error || !v) return null;
  if (!v.applicable || !v.result) {
    return (
      <Section tone="slate" icon="gift" title="Gratuity" lead={<><Icon name="alert" size={13} />{v.notApplicableReason}</>}>
        {null}
      </Section>
    );
  }
  const r = v.result;
  const tone: RcTone = r.eligible ? 'green' : 'violet';
  const status = r.eligible ? (v.atExit ? 'Payable at exit' : 'Eligible') : `Eligible from ${formatDate(r.eligibleOn)}`;
  return (
    <Section
      tone={tone}
      icon="gift"
      title="Gratuity"
      tools={<span className="ep-sec-chip"><Icon name={r.eligible ? 'checkCircle' : 'hourglass'} size={12} />{status}</span>}
      lead={<><Icon name="book" size={13} />Basic + DA × 15 / {r.divisor} × years of service{v.atExit ? `, on the last working day (${formatDate(v.asOf)})` : ', as of today'}.</>}
    >
      <div className="gr-profile">
        <div className="gr-big">
          <span className="lbl">{v.atExit ? 'Gratuity at exit' : r.eligible ? 'Accrued so far' : 'Provision so far'}</span>
          <span className="val">{formatINR(r.amountPaise)}</span>
          <span className="note">{r.note}</span>
        </div>
        <dl className="gr-facts">
          <div><dt>Joined</dt><dd>{formatDate(v.joiningDate)}</dd></div>
          <div><dt>Service</dt><dd>{r.service.years}y {r.service.months}m {r.service.days}d</dd></div>
          <div><dt>Years counted</dt><dd>{r.countedYears}</dd></div>
          <div><dt>Basic + DA / month</dt><dd>{formatINR(v.basicDaMonthlyPaise)}</dd></div>
        </dl>
      </div>
    </Section>
  );
}

function ScreenshotsTab({ id, isSelf }: { id: string; isSelf: boolean }) {
  const thisWeek = mondayOf(todayKey());
  const [week, setWeek] = useState(thisWeek);
  const label = new Date(`${week}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className="stack" style={{ gap: 14 }}>
      {!isSelf && <ScreenshotIntervalEditor employeeId={id} />}
      <Section
        tone="blue"
        icon="camera"
        title="Screenshots"
        tools={
          <div className="ep-pager">
            <button className="ep-pg" onClick={() => setWeek((w) => shiftWeek(w, -1))}><Icon name="arrowLeft" size={13} />Previous</button>
            <span className="ep-sec-chip"><Icon name="calendar" size={12} />Week of {label}</span>
            {week !== thisWeek && <button className="ep-pg accent" onClick={() => setWeek(thisWeek)}>This week</button>}
            <button className="ep-pg" disabled={week >= thisWeek} onClick={() => setWeek((w) => shiftWeek(w, 1))}>Next<Icon name="arrowRight" size={13} /></button>
          </div>
        }
      >
        <ScreenshotGrid employeeId={id} week={week} />
      </Section>
    </div>
  );
}

function AttendanceTab({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['people', 'profile', id, 'attendance'], queryFn: () => peopleApi.profileAttendance(id) });
  const cols: Column<ProfileAttendanceRow>[] = [
    { key: 'm', header: 'Month', render: (r) => <b>{r.month}</b> },
    { key: 'p', header: 'Present', num: true, render: (r) => <span className="ep-num ok">{r.present}</span> },
    { key: 'l', header: 'Leave', num: true, render: (r) => <span className="ep-num">{r.leave}</span> },
    { key: 'i', header: 'Idle', num: true, render: (r) => formatHm(r.idleMinutes * 60) },
    { key: 't', header: 'Late', num: true, render: (r) => <span className={`ep-num${r.late > 0 ? ' warn' : ''}`}>{r.late}</span> },
  ];
  if (q.error) return <ErrorBlock error={q.error} />;
  return (
    <Section tone="teal" icon="calendarCheck" title="Attendance" count={q.data?.rows.length} lead="Month-by-month totals. Open Attendance for the day-by-day record.">
      <div className="ptable">
        <DataTable columns={cols} rows={q.data?.rows} loading={q.isLoading} rowKey={(r) => r.month} empty="No attendance recorded yet." />
      </div>
    </Section>
  );
}

/** Soft delete with a reason. The record is hidden everywhere and the login is disabled; HR can restore it. */
function DeleteEmployeeModal({ p, onClose, onDone }: { p: { id: string; fullName: string; empCode: string }; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const del = useAction(() => peopleApi.deleteEmployee(p.id, reason.trim()), {
    success: `${p.fullName} deleted`,
    invalidate: [peopleKeys.employees, ['lookups']],
    onSuccess: onDone,
  });
  return (
    <Modal
      title={`Delete ${p.fullName} (${p.empCode})?`}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-danger" disabled={reason.trim().length < 3 || del.isPending} onClick={() => del.mutate(undefined)}>Delete employee</button>
        </>
      }
    >
      <div className="dialog-body stack" style={{ gap: 10 }}>
        <div>The record is hidden from every list and the person can no longer sign in. Payslips, attendance and other history are kept. You can restore it from Employees → Deleted.</div>
        <div className="muted" style={{ fontSize: 13 }}>For someone who has left the company, use Start exit instead.</div>
        <div className="field">
          <label htmlFor="del-reason">Reason</label>
          <input id="del-reason" className="input" maxLength={300} value={reason} placeholder="e.g. Duplicate of LX-0015" onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

function DeletedBanner({ p }: { p: { id: string; fullName: string; canLifecycle: boolean; deletedAt?: string | null; deletedByName?: string | null; deleteReason?: string | null } }) {
  const restore = useAction(() => peopleApi.restoreEmployee(p.id), { success: `${p.fullName} restored`, invalidate: [peopleKeys.employees, peopleKeys.profile(p.id), ['lookups']] });
  return (
    <div className="ep-deleted">
      <span className="ep-deleted-ic" aria-hidden="true"><Icon name="trash" size={18} /></span>
      <div className="row-between" style={{ gap: 12, flexWrap: 'wrap', flex: 1 }}>
        <div>
          <div className="ep-kicker" style={{ color: 'var(--color-danger)' }}>Deleted record</div>
          <div style={{ fontSize: 13.5, marginTop: 2 }}>
            Deleted {p.deletedAt ? formatDate(p.deletedAt) : ''}{p.deletedByName ? ` by ${p.deletedByName}` : ''}{p.deleteReason ? ` · ${p.deleteReason}` : ''}
          </div>
        </div>
        {p.canLifecycle && <button className="btn btn-primary btn-sm" disabled={restore.isPending} onClick={() => restore.mutate(undefined)}>Restore</button>}
      </div>
    </div>
  );
}
