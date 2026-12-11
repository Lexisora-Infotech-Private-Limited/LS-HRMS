import { zoneOffsetMinutes } from '@lexisora/shared';
import { useState, type ReactNode } from 'react';
import type { BiometricDeviceRow, EnrollmentRow, RawLogRow } from '@lexisora/shared';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { DataTable } from '@/components/table';
import { Avatar, ConfirmDialog, ErrorBlock } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { RcSeg } from '@/modules/people/recruit-ui';
import { del, get, HttpError, patch, post, put } from '@/lib/api';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { stamp, tk, useBioLogs, useDevices, useEnrollments, useUnclaimed } from '../api';
import '../time.css';

type Tab = 'devices' | 'enrollments' | 'logs' | 'simulator';
const DIRECTION: Record<string, string> = { FIRST_LAST: 'First in · last out', DEVICE_STATUS: 'Device in/out key', ALTERNATE: 'Alternate in/out' };
const STATUS_CODE: Record<number, string> = { 0: 'Check-in', 1: 'Check-out', 2: 'Break out', 3: 'Break in', 4: 'OT in', 5: 'OT out' };
const ERROR_COPY: Record<string, string> = {
  UNKNOWN_PIN: 'Unknown PIN · enrol the employee',
  DUPLICATE: 'Duplicate tap',
  PERIOD_LOCKED: 'Period locked',
  DEVICE_CLOCK: 'Device clock ahead',
  PUNCH_NOT_ALLOWED: 'Punch not allowed',
};
const ICLOCK = '/attendance/biometric/iclock/cdata';
const MODE_ICON: Record<string, IconName> = { OFFICE: 'building', REMOTE: 'globe', HYBRID: 'laptop' };

/** Premium section card used by every tab: icon tile, title, optional chip, tools on the right. */
function Panel({ icon, title, chip, tools, children }: { icon: IconName; title: string; chip?: ReactNode; tools?: ReactNode; children: ReactNode }) {
  return (
    <section className="pcard bio-card">
      <div className="pcard-h att-days-h">
        <IconTile name={icon} size={32} />
        <h3>{title}</h3>
        {chip}
        {tools && <div className="att-pager">{tools}</div>}
      </div>
      {children}
    </section>
  );
}

/** Outcome of one raw log: recorded, error (red while unprocessed, grey once handled) or waiting. */
function LogResult({ log }: { log: Pick<RawLogRow, 'processed' | 'error'> }) {
  if (log.processed && !log.error) return <span className="bio-res ok"><Icon name="checkCircle" size={12} />Punch recorded</span>;
  if (log.error) return <span className={`bio-res ${log.processed ? 'muted' : 'bad'}`}><Icon name="alert" size={12} />{ERROR_COPY[log.error] ?? log.error}</span>;
  return <span className="bio-res wait"><Icon name="hourglass" size={12} />Waiting</span>;
}

/** Biometric devices (ZKTeco ADMS push): registry, PIN enrolment, raw logs and an HR punch simulator. */
export function BiometricPanel({ focusDevice }: { focusDevice?: string | null }) {
  const [tab, setTab] = useState<Tab>('devices');
  const [logDevice, setLogDevice] = useState(focusDevice ?? '');
  const devices = useDevices();
  const waiting = (devices.data ?? []).reduce((n, d) => n + (d.unprocessed || 0), 0);
  return (
    <div className="time-panel">
      <div className="rc-toolbar">
        <RcSeg<Tab>
          label="Biometric sections"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'devices', label: 'Devices', icon: 'server', count: devices.data?.length },
            { value: 'enrollments', label: 'PIN enrolment', icon: 'idCard' },
            { value: 'logs', label: 'Raw logs', icon: 'fileText', count: waiting || undefined },
            { value: 'simulator', label: 'Punch simulator', icon: 'play' },
          ]}
        />
      </div>
      {tab === 'devices' && (
        <Devices
          onLogs={(id) => {
            setLogDevice(id);
            setTab('logs');
          }}
        />
      )}
      {tab === 'enrollments' && <Enrollments />}
      {tab === 'logs' && <Logs deviceId={logDevice} setDeviceId={setLogDevice} />}
      {tab === 'simulator' && <Simulator />}
    </div>
  );
}

function deviceFields(locations: { value: string; label: string }[], edit: boolean): FieldDef[] {
  return [
    { name: 'serialNumber', label: 'Serial number', type: 'text', required: true, disabled: edit, placeholder: 'e.g. CQZ7232560019', hint: 'Printed on the device label (System → Device info).' },
    { name: 'name', label: 'Device name', type: 'text', required: true, placeholder: 'Ahmedabad HQ · Main entrance' },
    { name: 'locationId', label: 'Work location', type: 'select', options: [{ value: '', label: 'Not set' }, ...locations] },
    { name: 'model', label: 'Model', type: 'text', placeholder: 'SpeedFace-V5L' },
    { name: 'directionMode', label: 'Direction mode', type: 'select', required: true, options: Object.entries(DIRECTION).map(([value, label]) => ({ value, label })), hint: 'First in · last out suits single-door offices.' },
    ...(edit ? [{ name: 'status', label: 'Status', type: 'select' as const, required: true, options: [{ value: 'ACTIVE', label: 'Active' }, { value: 'DISABLED', label: 'Disabled' }] }] : []),
  ];
}

function Devices({ onLogs }: { onLogs: (deviceId: string) => void }) {
  const q = useDevices();
  const unclaimed = useUnclaimed();
  const lookups = useLookups(['locations']);
  const locations = opts(lookups.data, 'locations');
  const { toast, toastError } = useToast();
  const [form, setForm] = useState<{ edit: BiometricDeviceRow | null; sn?: string } | null>(null);
  const [remove, setRemove] = useState<BiometricDeviceRow | null>(null);
  const [check, setCheck] = useState<{ sn: string; ok: boolean; text: string } | null>(null);
  const endpoint = `${window.location.origin}/api/v1${ICLOCK}`;

  const save = useAction(
    (v: Record<string, any>) => {
      const body = { name: v.name, locationId: v.locationId || null, model: v.model || null, directionMode: v.directionMode, ...(form?.edit ? { status: v.status } : { serialNumber: v.serialNumber }) };
      return form?.edit ? patch(`/attendance/biometric/devices/${form.edit.id}`, body) : post('/attendance/biometric/devices', body);
    },
    { success: form?.edit ? 'Device updated' : 'Device registered · it can push punches now', invalidate: [tk.devices, tk.unclaimed], onSuccess: () => setForm(null) },
  );
  const removeAct = useAction((id: string) => del(`/attendance/biometric/devices/${id}`), { success: 'Device removed', invalidate: [tk.devices], onSuccess: () => setRemove(null) });

  async function checkEndpoint(sn: string) {
    try {
      const text = await get<string>(ICLOCK, { SN: sn, probe: 1 });
      const ok = typeof text === 'string' && text.startsWith('GET OPTION FROM');
      setCheck({ sn, ok, text: String(text) });
      if (ok) toast('Endpoint reachable · handshake OK');
    } catch (e) {
      setCheck({ sn, ok: false, text: e instanceof HttpError ? `${e.status} ${e.message}` : 'Could not reach the endpoint' });
      toastError(e);
    }
  }

  return (
    <>
      <Panel
        icon="server"
        title="Devices"
        chip={q.data ? <span className="att-chip">{q.data.length} registered</span> : undefined}
        tools={
          <button className="att-pg accent" onClick={() => setForm({ edit: null })}>
            <Icon name="plus" size={13} />
            Register device
          </button>
        }
      >
        <p className="bio-lead">Office staff punch on these devices. Each push is stored raw, matched to an enrolled PIN and turned into a punch.</p>
        {q.isError ? (
          <ErrorBlock error={q.error} retry={() => void q.refetch()} />
        ) : (
          <div className="ptable">
            <DataTable
              loading={q.isLoading}
              rows={q.data}
              rowKey={(r) => r.id}
              onRowClick={(r) => setForm({ edit: r })}
              empty="No biometric devices registered yet."
              columns={[
                {
                  key: 'n',
                  header: 'Device',
                  render: (r) => (
                    <span className="att-person">
                      <span className="bio-dev-ic" aria-hidden="true"><Icon name="server" size={15} /></span>
                      <span>
                        <b>{r.name}</b>
                        <small>{r.locationName ?? 'No location'}</small>
                      </span>
                    </span>
                  ),
                },
                { key: 's', header: 'Serial no.', render: (r) => <code className="bio-code">{r.serialNumber}</code> },
                { key: 'm', header: 'Model / firmware', render: (r) => [r.model, r.firmware].filter(Boolean).join(' · ') || '—' },
                { key: 'd', header: 'Direction mode', render: (r) => DIRECTION[r.directionMode] ?? r.directionMode },
                { key: 'l', header: 'Last seen', render: (r) => (r.lastSeenAt ? stamp(r.lastSeenAt) : <span className="faint">Never</span>) },
                { key: 'st', header: 'Status', render: (r) => <span className={`bio-st s-${r.status.toLowerCase()}`}><i aria-hidden="true" />{r.status}</span> },
                {
                  key: 'u',
                  header: 'Waiting logs',
                  num: true,
                  render: (r) =>
                    r.unprocessed ? (
                      <button className="bio-waiting" onClick={(e) => { e.stopPropagation(); onLogs(r.id); }}>{r.unprocessed}</button>
                    ) : (
                      <span className="faint">0</span>
                    ),
                },
                {
                  key: 'x',
                  header: '',
                  render: (r) => (
                    <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); void checkEndpoint(r.serialNumber); }}><Icon name="activity" size={13} />Check</button>
                      <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); onLogs(r.id); }}><Icon name="fileText" size={13} />Logs</button>
                      <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); setRemove(r); }}><Icon name="trash" size={13} />Remove</button>
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}
      </Panel>

      <div className="grid-2-1 bio-grid">
        <Panel icon="globe" title="ADMS push setup">
          <div className="stack" style={{ gap: 10, fontSize: 13 }}>
            <div>On the device open <b>Comm → Cloud server setting</b>, enter this server's address and enable <b>HTTPS</b> if your proxy terminates TLS. The device then calls:</div>
            <div className="bio-endpoint">{endpoint}?SN=&lt;serial&gt;</div>
            <div className="faint" style={{ fontSize: 12.5 }}>ZKTeco firmware always calls <code>/iclock/cdata</code> at the server root; the reverse proxy forwards <code>/iclock/</code> to the path above. Unknown serial numbers are listed alongside for you to register.</div>
            {check && (
              <div className={`bio-check${check.ok ? ' ok' : ' bad'}`}>
                <div className="row" style={{ gap: 8 }}>
                  <span className={`bio-res ${check.ok ? 'ok' : 'bad'}`}><Icon name={check.ok ? 'checkCircle' : 'xCircle'} size={12} />{check.ok ? 'Handshake OK' : 'No handshake'}</span>
                  <span className="faint" style={{ fontSize: 12 }}>SN {check.sn}</span>
                </div>
                <div className="bio-endpoint">{check.text}</div>
                {!check.ok && check.text === 'OK' && <div className="faint" style={{ fontSize: 12 }}>The endpoint answered, but this serial is not registered or is disabled, so the device would get no options.</div>}
              </div>
            )}
          </div>
        </Panel>
        <Panel icon="bell" title="Calling in" chip={unclaimed.data?.length ? <span className="att-chip warn">{unclaimed.data.length} new</span> : undefined}>
          {unclaimed.data?.length ? (
            <div className="bio-unclaimed">
              {unclaimed.data.map((u) => (
                <div key={u.serialNumber} className="bio-unclaimed-row">
                  <span className="bio-dev-ic warn" aria-hidden="true"><Icon name="server" size={15} /></span>
                  <span className="bio-unclaimed-text">
                    <code className="bio-code">{u.serialNumber}</code>
                    <small>Last call {stamp(u.lastSeenAt)}{u.ip ? ` · ${u.ip}` : ''}</small>
                  </span>
                  <button className="btn btn-secondary btn-sm" onClick={() => setForm({ edit: null, sn: u.serialNumber })}>Register</button>
                </div>
              ))}
            </div>
          ) : (
            <div className="bio-empty"><Icon name="checkCircle" size={16} />No unregistered devices. A new device shows up here after its first call.</div>
          )}
        </Panel>
      </div>

      {form && (
        <FormModal
          title={form.edit ? `Edit ${form.edit.name}` : 'Register biometric device'}
          fields={deviceFields(locations, !!form.edit)}
          submitLabel={form.edit ? 'Save' : 'Register'}
          initial={
            form.edit
              ? { serialNumber: form.edit.serialNumber, name: form.edit.name, locationId: form.edit.locationId ?? '', model: form.edit.model ?? '', directionMode: form.edit.directionMode, status: form.edit.status === 'Disabled' ? 'DISABLED' : 'ACTIVE' }
              : { serialNumber: form.sn ?? '', directionMode: 'FIRST_LAST' }
          }
          onSubmit={(v) => save.mutateAsync(v)}
          onClose={() => setForm(null)}
        />
      )}
      {remove && (
        <ConfirmDialog
          title={`Remove ${remove.name}?`}
          body="A device that already sent punches is disabled instead of deleted, so its history stays available."
          confirmLabel="Remove"
          danger
          busy={removeAct.isPending}
          onConfirm={() => removeAct.mutate(remove.id)}
          onClose={() => setRemove(null)}
        />
      )}
    </>
  );
}

function Enrollments() {
  const q = useEnrollments();
  const [filter, setFilter] = useState('');
  const rows = (q.data ?? []).filter((r) => !filter || `${r.name} ${r.empCode} ${r.pin ?? ''}`.toLowerCase().includes(filter.toLowerCase()));
  const enrolled = (q.data ?? []).filter((r) => r.pin).length;
  return (
    <Panel
      icon="idCard"
      title="PIN enrolment"
      chip={q.data ? <span className="att-chip accent">{enrolled} of {q.data.length} enrolled</span> : undefined}
      tools={
        <label className="att-date-pick bio-search">
          <Icon name="search" size={13} />
          <input placeholder="Search name, code or PIN" aria-label="Search employees" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      }
    >
      <p className="bio-lead">The PIN is the user ID enrolled on the device (fingerprint / face). Saving a PIN reprocesses logs that were waiting for it.</p>
      {q.isError ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        <div className="ptable">
          <DataTable
            loading={q.isLoading}
            rows={rows}
            rowKey={(r) => r.employeeId}
            empty="No employees match."
            columns={[
              {
                key: 'n',
                header: 'Employee',
                render: (r) => (
                  <span className="att-person">
                    <Avatar name={r.name} employeeId={r.employeeId} size={32} />
                    <span>
                      <b>{r.name}</b>
                      <small>{r.empCode}</small>
                    </span>
                  </span>
                ),
              },
              { key: 'm', header: 'Work mode', render: (r) => <span className="att-src bio-mode"><Icon name={MODE_ICON[r.workMode] ?? 'building'} size={12} />{r.workMode.charAt(0) + r.workMode.slice(1).toLowerCase()}</span> },
              { key: 'p', header: 'Device PIN', render: (r) => <PinInput row={r} /> },
            ]}
          />
        </div>
      )}
    </Panel>
  );
}

function PinInput({ row }: { row: EnrollmentRow }) {
  const [pin, setPin] = useState(row.pin ?? '');
  const save = useAction(() => put<{ reprocessed: number }>('/attendance/biometric/enrollments', { employeeId: row.employeeId, pin: pin.trim() }), {
    success: (r) => (r.reprocessed ? `PIN saved · ${r.reprocessed} waiting log${r.reprocessed === 1 ? '' : 's'} processed` : 'PIN saved'),
    invalidate: [tk.enrollments, tk.bioLogs, tk.devices],
  });
  const dirty = pin.trim() !== (row.pin ?? '') && /^\d{1,9}$/.test(pin.trim());
  return (
    <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
      <input
        className={`input bio-pin${row.pin ? ' set' : ''}`}
        inputMode="numeric"
        aria-label={`Device PIN for ${row.name}`}
        placeholder="Not enrolled"
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 9))}
        onKeyDown={(e) => e.key === 'Enter' && dirty && save.mutate(undefined)}
      />
      {dirty && <button className="btn btn-primary btn-sm" disabled={save.isPending} onClick={() => save.mutate(undefined)}>Save</button>}
    </span>
  );
}

function Logs({ deviceId, setDeviceId }: { deviceId: string; setDeviceId: (v: string) => void }) {
  const devices = useDevices();
  const q = useBioLogs(deviceId);
  const reprocess = useAction(() => post<{ message: string }>('/attendance/biometric/logs/reprocess', { deviceId: deviceId || null }), {
    success: (r) => r.message,
    invalidate: [tk.bioLogs, tk.devices, tk.all],
  });
  const waiting = (q.data ?? []).filter((r) => !r.processed).length;
  return (
    <Panel
      icon="fileText"
      title="Raw logs"
      chip={waiting ? <span className="att-chip warn"><Icon name="hourglass" size={12} />{waiting} waiting</span> : undefined}
      tools={
        <>
          <label className="att-date-pick">
            <Icon name="server" size={13} />
            <select aria-label="Device" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
              <option value="">All devices</option>
              {devices.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <button className="att-pg" disabled={reprocess.isPending} onClick={() => reprocess.mutate(undefined)}>
            <Icon name="refresh" size={13} />
            Reprocess waiting logs{waiting ? ` · ${waiting}` : ''}
          </button>
        </>
      }
    >
      {q.isError ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : (
        <div className="ptable">
          <DataTable<RawLogRow>
            loading={q.isLoading}
            rows={q.data}
            rowKey={(r) => r.id}
            empty="No pushes received yet. Use the punch simulator to test the pipeline."
            columns={[
              { key: 'r', header: 'Received', render: (r) => stamp(r.receivedAt) },
              { key: 'p', header: 'PIN', render: (r) => <code className="bio-code">{r.pin}</code> },
              { key: 'e', header: 'Employee', render: (r) => r.employeeName ?? <span className="faint">—</span> },
              { key: 't', header: 'Punch time (device)', render: (r) => r.punchedAtLocal.slice(0, 16) },
              { key: 's', header: 'Key', render: (r) => (r.statusCode != null ? <span className="att-src">{STATUS_CODE[r.statusCode] ?? r.statusCode}</span> : '—') },
              { key: 'x', header: 'Result', render: (r) => <LogResult log={r} /> },
            ]}
          />
        </div>
      )}
    </Panel>
  );
}

function nowLocal(): string {
  return new Date(Date.now() + zoneOffsetMinutes(new Date()) * 60_000).toISOString().slice(0, 16);
}

function Simulator() {
  const devices = useDevices();
  const enr = useEnrollments();
  const active = (devices.data ?? []).filter((d) => d.status !== 'Disabled');
  const enrolled = (enr.data ?? []).filter((e) => e.pin);
  const [sn, setSn] = useState('');
  const [pin, setPin] = useState('');
  const [at, setAt] = useState(nowLocal());
  const [status, setStatus] = useState('0');
  const [result, setResult] = useState<{ received: number; accepted: number; log: RawLogRow | null } | null>(null);
  const device = sn || active[0]?.serialNumber || '';
  const run = useAction(
    () => post<{ received: number; accepted: number; log: RawLogRow | null }>('/attendance/biometric/simulate', { serialNumber: device, pin: pin.trim(), at: at.replace('T', ' '), status: Number(status) }),
    {
      success: (r) => (r.accepted ? 'Punch received from device' : 'Log stored · see the result below'),
      invalidate: [tk.all],
      onSuccess: (r) => setResult(r),
    },
  );
  return (
    <div className="grid-2-1 bio-grid">
      <Panel icon="play" title="Send a test punch">
        <div className="stack" style={{ gap: 12 }}>
          <p className="bio-lead" style={{ padding: 0 }}>Pushes one ATTLOG line through the same pipeline as a real device: raw log → PIN match → punch → attendance day.</p>
          <div className="field">
            <label htmlFor="sim-dev">Device</label>
            <select id="sim-dev" className="input" value={device} onChange={(e) => setSn(e.target.value)}>
              {!active.length && <option value="">Register a device first</option>}
              {active.map((d) => <option key={d.id} value={d.serialNumber}>{d.name} · {d.serialNumber}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sim-emp">Employee</label>
            <select id="sim-emp" className="input" value={enrolled.some((e) => e.pin === pin) ? pin : ''} onChange={(e) => setPin(e.target.value)}>
              <option value="">Pick an enrolled employee…</option>
              {enrolled.map((e) => <option key={e.employeeId} value={e.pin!}>{e.name} · PIN {e.pin}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sim-pin">PIN</label>
            <input id="sim-pin" className="input" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 9))} placeholder="Or type any PIN (unknown PINs are kept for review)" />
          </div>
          <div className="row" style={{ gap: 10, alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: 1, minWidth: 180 }}>
              <label htmlFor="sim-at">Device time (IST)</label>
              <input id="sim-at" className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
            </div>
            <div className="field" style={{ width: 150 }}>
              <label htmlFor="sim-st">Key</label>
              <select id="sim-st" className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
                {[0, 1, 2, 3].map((k) => <option key={k} value={k}>{STATUS_CODE[k]}</option>)}
              </select>
            </div>
          </div>
          <div className="row">
            <button className="btn btn-primary" disabled={!device || !pin || !at || run.isPending} onClick={() => run.mutate(undefined)}>
              <Icon name="send" size={14} />
              Send punch
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setAt(nowLocal())}><Icon name="clock" size={13} />Now</button>
          </div>
        </div>
      </Panel>
      <Panel icon="activity" title="Result">
        {result ? (
          <div className="bio-result">
            <div className="bio-result-figs">
              <div><b className="tnum">{result.received}</b><span>Lines received</span></div>
              <div><b className="tnum">{result.accepted}</b><span>Punches created</span></div>
            </div>
            {result.log && (
              <div className="bio-result-log">
                <div>PIN <code className="bio-code">{result.log.pin}</code> · {result.log.employeeName ?? 'unknown employee'} · {result.log.punchedAtLocal.slice(0, 16)}</div>
                {/* Not processed and no error yet = still waiting, shown as an error state as before. */}
                <LogResult log={result.log.processed || result.log.error ? result.log : { processed: false, error: result.log.error ?? 'Waiting' }} />
              </div>
            )}
            <div className="faint" style={{ fontSize: 12 }}>Office employees see the punch on their Attendance card (source Biometric).</div>
          </div>
        ) : (
          <div className="bio-empty"><Icon name="send" size={16} />Nothing sent yet. Send a test punch to see what the pipeline does with it.</div>
        )}
      </Panel>
    </div>
  );
}
