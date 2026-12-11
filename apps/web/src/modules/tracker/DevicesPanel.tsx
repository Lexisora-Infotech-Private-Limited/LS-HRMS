import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDate, TRACKER_FOOTER_NOTE, type ActiveSessionRow, type DeviceRow } from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { onRealtime } from '@/lib/socket';
import { DataTable, type Column } from '@/components/table';
import { ConfirmDialog, ErrorBlock, Loading, Tag } from '@/components/ui';
import { Icon } from '@/components/icons';
import { ago, trackerApi, trackerKeys } from './api';
import { DeviceStatusTag, HrDecisionDialog, PairDeviceModal, RevokeDeviceDialog } from './components';
import { TrackerDownloadCard } from './TrackerDownloadCard';
import './tracker.css';

/**
 * Profile → Devices: enter the 6-digit code shown by the desktop tracker to pair it,
 * list and revoke paired devices. Implemented by the Tracker module; used on the profile.
 *
 * - Own profile (no employeeId, or my own): "Pair device", revoke (reason optional).
 * - HR (devices.manage) on another profile: approve/reject AWAITING_HR, revoke with a mandatory reason.
 * - Reporting manager on a report's profile: read-only.
 *
 * Drawn with the profile's card styles (.ep-card in people/profile-premium.css); the profile is its only host.
 */
export function DevicesPanel({ employeeId }: { employeeId?: string }) {
  const me = useMe();
  const own = !employeeId || employeeId === me.employeeId;
  return own ? <OwnDevices /> : <EmployeeDevices employeeId={employeeId!} />;
}

/** HR shortcut to the tenant-wide device list (/devices is not in the side nav). */
function AllDevicesLink() {
  const can = useCan();
  if (!can('devices.manage')) return null;
  return (
    <Link className="btn btn-ghost btn-sm" to="/devices">
      All devices →
    </Link>
  );
}

function OwnDevices() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: trackerKeys.myDevices, queryFn: trackerApi.myDevices });
  const [pairing, setPairing] = useState(false);
  const [revoking, setRevoking] = useState<DeviceRow | null>(null);
  const [waitingHost, setWaitingHost] = useState<string | null>(null);

  useEffect(() => {
    const offs = [
      onRealtime<{ hostname: string }>('device.pairing.requested', (p) => {
        setWaitingHost(p.hostname);
        void qc.invalidateQueries({ queryKey: trackerKeys.myDevices });
      }),
      onRealtime('device.paired', () => {
        setWaitingHost(null);
        void qc.invalidateQueries({ queryKey: trackerKeys.myDevices });
      }),
      onRealtime('device.unpaired', () => void qc.invalidateQueries({ queryKey: trackerKeys.myDevices })),
    ];
    return () => offs.forEach((o) => o());
  }, [qc]);

  const waiting = waitingHost ?? q.data?.waiting[0]?.hostname ?? null;
  const invalidate = [trackerKeys.myDevices];
  const columns: Column<DeviceRow>[] = [
    { key: 'device', header: 'Device', render: (d) => <strong style={{ letterSpacing: '0.02em' }}>{d.hostname}</strong> },
    { key: 'os', header: 'OS', render: (d) => d.os },
    { key: 'ver', header: 'App version', render: (d) => `v${d.appVersion}` },
    { key: 'paired', header: 'Paired', render: (d) => (d.pairedAt ? formatDate(d.pairedAt) : '—') },
    { key: 'seen', header: 'Last seen', render: (d) => (d.status === 'ACTIVE' ? ago(d.lastSeenAt) : d.revokedAt ? `Revoked ${formatDate(d.revokedAt)}` : '—') },
    { key: 'status', header: 'Status', render: (d) => <DeviceStatusTag d={d} /> },
    {
      key: 'act',
      header: '',
      render: (d) =>
        d.status === 'ACTIVE' ? (
          <button className="btn btn-ghost btn-sm" onClick={() => setRevoking(d)}>
            Revoke
          </button>
        ) : null,
    },
  ];

  return (
    <div className="stack dv-page" style={{ gap: 18 }} data-screen-label="Profile · Devices">
      <section className="ep-card t-violet dv-card">
        <header className="ep-card-head">
          <span className="ep-card-ic" aria-hidden="true"><Icon name="download" size={17} /></span>
          <h3>Get the desktop tracker</h3>
        </header>
        <p className="dv-lead">Install it on your work laptop, sign in with your portal email and password, then pair it below with the 6-digit code it shows.</p>
        <div className="dv-platforms">
          <TrackerDownloadCard platform="win" />
          <TrackerDownloadCard platform="linux" />
          <TrackerDownloadCard platform="mac" />
        </div>
      </section>

      <section className="ep-card t-blue dv-card">
        <header className="ep-card-head">
          <span className="ep-card-ic" aria-hidden="true"><Icon name="monitor" size={17} /></span>
          <h3>Paired devices</h3>
          {!!q.data?.items.length && <span className="ep-card-n tnum">{q.data.items.length}</span>}
          <div className="dv-head-actions">
            <AllDevicesLink />
            <button className="btn btn-primary btn-sm" onClick={() => setPairing(true)}>
              <Icon name="plus" size={14} />
              Pair device
            </button>
          </div>
        </header>
        <p className="dv-lead">Laptops paired to your account. Sign in to Lexisora Tracker, then enter the 6-digit code it shows here. {TRACKER_FOOTER_NOTE}</p>
        {waiting && (
          <div className="dv-waiting" role="status">
            <span className="dv-waiting-ic" aria-hidden="true"><Icon name="hourglass" size={16} /></span>
            <span className="dv-waiting-text">A device (<b>{waiting}</b>) is waiting — enter the code shown on it.</span>
            <button className="btn btn-primary btn-sm" onClick={() => setPairing(true)}>
              Enter code
            </button>
          </div>
        )}
        <div className="dv-body">
          {q.isLoading ? (
            <Loading />
          ) : q.error ? (
            <ErrorBlock error={q.error} retry={() => void q.refetch()} />
          ) : (
            <div className="ptable">
              <DataTable columns={columns} rows={q.data?.items} rowKey={(d) => d.id} empty="No devices paired yet. Install Lexisora Tracker, sign in and pair it with the code it shows." />
            </div>
          )}
        </div>
      </section>
      {pairing && (
        <PairDeviceModal
          invalidate={invalidate}
          onClose={() => {
            setPairing(false);
            setWaitingHost(null);
          }}
        />
      )}
      {revoking && <RevokeDeviceDialog device={revoking} reasonRequired={false} invalidate={invalidate} onClose={() => setRevoking(null)} />}
      <SessionsCard />
    </div>
  );
}

/**
 * Profile → Devices → Active sessions. Lists every un-revoked refresh token for the signed-in
 * user (web + mobile), marks the current one, and lets them sign other sessions out. "Sign out
 * all others" and single-row Revoke both broadcast session.force_logout so the affected clients
 * fall back to the login page within seconds.
 */
function SessionsCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: trackerKeys.mySessions, queryFn: trackerApi.mySessions });
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [busy, setBusy] = useState(false);

  const invalidate = () => void qc.invalidateQueries({ queryKey: trackerKeys.mySessions });

  const describeClient = (c: string) => (c === 'mobile' ? 'Mobile app' : c === 'tracker' ? 'Desktop tracker' : 'Web browser');
  const otherCount = q.data?.filter((r) => !r.current).length ?? 0;

  const columns: Column<ActiveSessionRow>[] = [
    {
      key: 'client',
      header: 'Client',
      render: (r) => (
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <strong>{describeClient(r.client)}</strong>
          {r.current && <Tag tone="accent">This session</Tag>}
        </div>
      ),
    },
    { key: 'where', header: 'Where', render: (r) => r.ip || '—' },
    { key: 'agent', header: 'Device', render: (r) => <span className="faint" title={r.userAgent ?? ''}>{shortAgent(r.userAgent)}</span> },
    { key: 'since', header: 'Signed in', render: (r) => ago(r.createdAt) },
    {
      key: 'act',
      header: '',
      render: (r) =>
        r.current ? null : (
          <button className="btn btn-ghost btn-sm" onClick={() => setRevokingId(r.id)}>
            Revoke
          </button>
        ),
    },
  ];

  const onRevokeOne = async () => {
    if (!revokingId) return;
    setBusy(true);
    try {
      await trackerApi.revokeSession(revokingId);
      invalidate();
      setRevokingId(null);
    } finally {
      setBusy(false);
    }
  };

  const onRevokeOthers = async () => {
    setBusy(true);
    try {
      await trackerApi.revokeOtherSessions();
      invalidate();
      setRevokingOthers(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ep-card dv-card">
      <header className="ep-card-head">
        <span className="ep-card-ic" aria-hidden="true"><Icon name="shield" size={17} /></span>
        <h3>Active sessions</h3>
        {!!q.data?.length && <span className="ep-card-n tnum">{q.data.length}</span>}
        <div className="dv-head-actions">
          <button className="btn btn-secondary btn-sm" disabled={otherCount === 0} onClick={() => setRevokingOthers(true)}>
            Sign out all other sessions
          </button>
        </div>
      </header>
      <p className="dv-lead">Every browser and mobile sign-in you have open right now. Revoking one signs it out within seconds.</p>
      <div className="dv-body">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorBlock error={q.error} retry={() => void q.refetch()} />
        ) : (
          <div className="ptable">
            <DataTable columns={columns} rows={q.data} rowKey={(r) => r.id} empty="No active sessions." />
          </div>
        )}
      </div>
      {revokingId && (
        <ConfirmDialog
          title="Sign out this session?"
          body="The other browser or app will be returned to the login screen within a few seconds."
          confirmLabel="Sign out"
          danger
          busy={busy}
          onConfirm={() => void onRevokeOne()}
          onClose={() => setRevokingId(null)}
        />
      )}
      {revokingOthers && (
        <ConfirmDialog
          title={`Sign out ${otherCount} other session${otherCount === 1 ? '' : 's'}?`}
          body="This session stays signed in. Every other browser or mobile app you have open will be signed out."
          confirmLabel="Sign out others"
          danger
          busy={busy}
          onConfirm={() => void onRevokeOthers()}
          onClose={() => setRevokingOthers(false)}
        />
      )}
    </section>
  );
}

/** Shrink a User-Agent to the bit people recognise ("Chrome 142 · Windows"), falling back to the raw string. */
function shortAgent(ua: string | null | undefined): string {
  if (!ua) return '—';
  const browser =
    /Edg\/(\d+)/.exec(ua)?.[0] ||
    /Chrome\/(\d+)/.exec(ua)?.[0] ||
    /Firefox\/(\d+)/.exec(ua)?.[0] ||
    /Safari\/(\d+)/.exec(ua)?.[0] ||
    null;
  const os = /Windows NT \d+/.exec(ua)?.[0] || /Mac OS X [\d_]+/.exec(ua)?.[0] || /Android \d+/.exec(ua)?.[0] || /iPhone|iPad/.exec(ua)?.[0] || /Linux/.exec(ua)?.[0] || null;
  if (browser || os) return [browser, os].filter(Boolean).join(' · ');
  return ua.slice(0, 60);
}

function EmployeeDevices({ employeeId }: { employeeId: string }) {
  const q = useQuery({ queryKey: trackerKeys.employeeDevices(employeeId), queryFn: () => trackerApi.employeeDevices(employeeId) });
  const [revoking, setRevoking] = useState<DeviceRow | null>(null);
  const [deciding, setDeciding] = useState<DeviceRow | null>(null);
  const canManage = !!q.data?.canManage;
  const invalidate = [trackerKeys.employeeDevices(employeeId), trackerKeys.admin];
  const columns: Column<DeviceRow>[] = [
    { key: 'device', header: 'Device', render: (d) => <strong style={{ letterSpacing: '0.02em' }}>{d.hostname}</strong> },
    { key: 'os', header: 'OS', render: (d) => d.os },
    { key: 'ver', header: 'App version', render: (d) => `v${d.appVersion}` },
    { key: 'paired', header: 'Paired', render: (d) => (d.pairedAt ? formatDate(d.pairedAt) : '—') },
    { key: 'seen', header: 'Last seen', render: (d) => (d.status === 'ACTIVE' ? ago(d.lastSeenAt) : '—') },
    { key: 'status', header: 'Status', render: (d) => <DeviceStatusTag d={d} /> },
    ...(canManage
      ? [
          {
            key: 'act',
            header: '',
            render: (d: DeviceRow) =>
              d.status === 'ACTIVE' ? (
                <button className="btn btn-ghost btn-sm" onClick={() => setRevoking(d)}>
                  Revoke
                </button>
              ) : d.status === 'AWAITING_HR' ? (
                <button className="btn btn-secondary btn-sm" onClick={() => setDeciding(d)}>
                  Review
                </button>
              ) : null,
          },
        ]
      : []),
  ];
  return (
    <div className="stack dv-page" style={{ gap: 18 }} data-screen-label="Profile · Devices">
      <section className="ep-card t-blue dv-card">
        <header className="ep-card-head">
          <span className="ep-card-ic" aria-hidden="true"><Icon name="monitor" size={17} /></span>
          <h3>Desktop tracker devices</h3>
          {!!q.data?.items.length && <span className="ep-card-n tnum">{q.data.items.length}</span>}
          <div className="dv-head-actions">
            <AllDevicesLink />
          </div>
        </header>
        <p className="dv-lead">
          {canManage ? 'Tracker devices paired to this employee. Revoking signs the tracker out within seconds.' : 'Tracker devices paired to this employee (read-only).'}
        </p>
        <div className="dv-body">
          {q.isLoading ? (
            <Loading />
          ) : q.error ? (
            <ErrorBlock error={q.error} retry={() => void q.refetch()} />
          ) : (
            <div className="ptable">
              <DataTable columns={columns} rows={q.data?.items} rowKey={(d) => d.id} empty="No tracker devices paired." />
            </div>
          )}
        </div>
      </section>
      {revoking && <RevokeDeviceDialog device={revoking} reasonRequired invalidate={invalidate} onClose={() => setRevoking(null)} />}
      {deciding && <HrDecisionDialog device={deciding} invalidate={invalidate} onClose={() => setDeciding(null)} />}
    </div>
  );
}
