import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CameraRow, CctvSessionRow, CctvView } from '@lexisora/shared';
import { onRealtime } from '@/lib/socket';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { ConfirmDialog, ErrorBlock, Loading } from '@/components/ui';
import { DataTable, type Column } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { Icon } from '@/components/icons';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg } from '@/modules/people/recruit-ui';
import { hubApi, hubKeys, type CameraInput } from '../api-b';
import '../workplace.css';
import '../hub.css';
import '../cctv.css';

type Tab = 'live' | 'cameras' | 'log';
type Layout = '2' | '3' | '4';
const HEARTBEAT_MS = 60_000;

/** Colour family of a camera's state: live, offline (enabled but not streaming) or disabled. */
const camState = (c: CameraRow): 'live' | 'off' | 'disabled' => (!c.enabled || c.status === 'DISABLED' ? 'disabled' : c.live ? 'live' : 'off');

/** Wall clock that ticks every second (hero and tile timestamps, like an NVR overlay). */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
const two = (n: number) => String(n).padStart(2, '0');
const clockText = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
const dateText = (d: Date) => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function Clock({ withDate }: { withDate?: boolean }) {
  const now = useNow();
  return withDate ? (
    <span className="cv-clock">
      <b className="tnum">{clockText(now)}</b>
      <small>{dateText(now)}</small>
    </span>
  ) : (
    <span className="tnum">{clockText(now)}</span>
  );
}

/** CCTV — GEN.cctv tiles (spec §11). Gateway HLS when CCTV_GATEWAY_URL is set, otherwise status-only tiles. */
export default function CctvPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('live');
  const [location, setLocation] = useState('');
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return (localStorage.getItem('wp.cctv.layout') as Layout) || '3';
    } catch {
      return '3';
    }
  });
  const [edit, setEdit] = useState<CameraRow | 'new' | null>(null);
  const list = useQuery({ queryKey: hubKeys.cameras(location), queryFn: () => hubApi.cameras(location || undefined), refetchInterval: 60_000 });
  const manage = !!list.data?.canManage;

  useEffect(() => onRealtime('cctv:status', () => void qc.invalidateQueries({ queryKey: hubKeys.cctv })), [qc]);
  const pickLayout = (v: Layout) => {
    setLayout(v);
    try {
      localStorage.setItem('wp.cctv.layout', v);
    } catch {
      /* per-viewer convenience only */
    }
  };

  const data = list.data;
  const items = data?.items ?? [];
  const visibleItems = tab === 'live' ? items.filter((c) => c.enabled) : items;
  const liveN = items.filter((c) => camState(c) === 'live').length;
  const offN = items.filter((c) => camState(c) === 'off').length;
  const disN = items.filter((c) => camState(c) === 'disabled').length;

  return (
    <div data-screen-label="CCTV" className="stack rc-page cv-page" style={{ gap: 18 }}>
      <RcHero
        icon="video"
        title="CCTV"
        sub="Live camera feeds streamed from the office NVR. Visible to Admin and Facility Manager only."
        actions={
          <>
            <span className={`cv-sys ${data?.gatewayDown ? 'down' : data?.mode === 'gateway' ? 'up' : 'stub'}`}>
              <i aria-hidden="true" />
              {data?.gatewayDown ? 'Gateway not responding' : data?.mode === 'gateway' ? 'Streaming gateway online' : 'Status-only mode'}
            </span>
            {manage && <button className="btn rc-btn-glow" onClick={() => setEdit('new')}><Icon name="plus" size={16} />Add camera</button>}
          </>
        }
        aside={
          <div className="rc-pipe">
            <div className="cv-hero-top">
              <Clock withDate />
              {location && <span className="cv-hero-loc"><Icon name="mapPin" size={13} />{location}</span>}
            </div>
            <div className="rc-figs">
              <RcFigure value={data ? items.length : '—'} label="Cameras" icon="video" tone="blue" />
              <RcFigure value={data ? liveN : '—'} label="Live now" icon="activity" tone="green" />
              <RcFigure value={data ? offN : '—'} label="Offline" icon="alert" tone="red" />
              <RcFigure value={data ? disN : '—'} label="Disabled" icon="power" tone="slate" />
            </div>
            {data && items.length > 0 && (
              <div className="rc-funnel" aria-hidden="true">
                {liveN > 0 && <span className="rc-funnel-seg t-green" style={{ flex: liveN }} />}
                {offN > 0 && <span className="rc-funnel-seg t-red" style={{ flex: offN }} />}
                {disN > 0 && <span className="rc-funnel-seg t-slate" style={{ flex: disN }} />}
              </div>
            )}
          </div>
        }
      />

      {manage && (
        <div className="cv-tabs">
          <RcSeg<Tab>
            label="CCTV views"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'live', label: 'Live view', icon: 'monitor' },
              { value: 'cameras', label: 'Cameras', icon: 'settings', count: data ? items.length : undefined },
              { value: 'log', label: 'Viewing log', icon: 'history' },
            ]}
          />
        </div>
      )}

      {tab !== 'log' && (
        <div className="cv-toolbar">
          <div className="cv-locs" role="tablist" aria-label="Location">
            {[{ value: '', label: 'All locations' }, ...(data?.locations ?? []).map((l) => ({ value: l, label: l }))].map((o) => (
              <button key={o.value || 'all'} type="button" role="tab" aria-selected={location === o.value} className={`cv-loc${location === o.value ? ' on' : ''}`} onClick={() => setLocation(o.value)}>
                <Icon name={o.value ? 'mapPin' : 'globe'} size={13} />
                {o.label}
              </button>
            ))}
          </div>
          {tab === 'live' && (
            <div className="cv-layout" role="group" aria-label="Grid layout">
              {(['2', '3', '4'] as const).map((v) => (
                <button key={v} type="button" aria-pressed={layout === v} className={`cv-layout-btn${layout === v ? ' on' : ''}`} onClick={() => pickLayout(v)} title={`${v}×${v} grid`}>
                  <span className={`cv-gl g-${v}`} aria-hidden="true">{Array.from({ length: Number(v) * Number(v) }, (_, i) => <i key={i} />)}</span>
                  {v}×{v}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {data?.mode === 'stub' && tab === 'live' && (
        <div className="cv-note">
          <span className="cv-note-ic" aria-hidden="true"><Icon name="server" size={16} /></span>
          <span>No streaming gateway is configured, so tiles show each camera's status without video. Set <code>CCTV_GATEWAY_URL</code> to stream the NVR feeds as HLS.</span>
        </div>
      )}
      {data?.gatewayDown && (
        <div className="cv-note cv-note-bad" role="alert">
          <span className="cv-note-ic" aria-hidden="true"><Icon name="alert" size={16} /></span>
          <span>The streaming gateway is not responding. Feeds resume automatically when it is back.</span>
        </div>
      )}

      {tab === 'log' ? (
        <SessionsLog />
      ) : list.isLoading ? (
        <Loading />
      ) : list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : tab === 'cameras' ? (
        <CamerasTable rows={items} onEdit={setEdit} />
      ) : !visibleItems.length ? (
        <RcEmpty icon="video" title={manage ? 'No cameras yet' : 'No cameras available'}>
          {manage ? 'Add one with its RTSP URL from the NVR.' : 'No cameras are available to you.'}
        </RcEmpty>
      ) : (
        <div className={`wp-cams cv-grid cols-${layout}`}>
          {visibleItems.map((c, i) => <CameraTile key={c.id} cam={c} index={i + 1} mode={data!.mode} lazy={visibleItems.length > 9} />)}
        </div>
      )}
      <div className="cv-foot"><Icon name="shield" size={14} />Viewing sessions are logged for audit.</div>
      {edit && <CameraForm cam={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function canPlayHlsNatively(): boolean {
  if (typeof document === 'undefined') return false;
  return !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl');
}

function CameraTile({ cam, index, mode, lazy }: { cam: CameraRow; index: number; mode: 'gateway' | 'stub'; lazy: boolean }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!lazy);
  const [view, setView] = useState<CctvView | null>(null);
  const [busy, setBusy] = useState(false);

  // With many cameras only the tiles on screen stream (saves NVR bandwidth).
  useEffect(() => {
    if (!lazy || !box.current || typeof IntersectionObserver === 'undefined') return setVisible(true);
    const io = new IntersectionObserver((e) => setVisible(!!e[0]?.isIntersecting), { rootMargin: '120px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, [lazy]);

  // A viewing session per live, visible tile; heartbeats keep it open, unmount ends it.
  useEffect(() => {
    if (!cam.live || !visible) return;
    let alive = true;
    let sid: string | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    hubApi
      .viewCamera(cam.id)
      .then((v) => {
        if (!alive) return void hubApi.endView(v.sessionId).catch(() => undefined);
        sid = v.sessionId;
        setView(v);
        timer = setInterval(() => void hubApi.heartbeatView(v.sessionId).catch(() => undefined), HEARTBEAT_MS);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
      if (sid) void hubApi.endView(sid).catch(() => undefined);
      setView(null);
    };
  }, [cam.id, cam.live, visible]);

  async function reconnect() {
    setBusy(true);
    try {
      const r = await hubApi.reconnectCamera(cam.id);
      toast(r.message);
      await qc.invalidateQueries({ queryKey: hubKeys.cctv });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  const fullscreen = () => void box.current?.requestFullscreen?.().catch(() => undefined);
  const hls = mode === 'gateway' && cam.live ? view?.hlsUrl ?? null : null;
  const st = camState(cam);

  return (
    <article className={`cv-tile s-${st}`}>
      <div ref={box} className="wp-cam-media cv-media">
        {hls ? (
          canPlayHlsNatively() ? (
            <video src={hls} muted autoPlay playsInline aria-label={`${cam.name} live feed`} />
          ) : (
            // Browsers without native HLS use the gateway's built-in player page (same signed token).
            <iframe src={hls.replace(/\/index\.m3u8/, '/')} title={`${cam.name} live feed`} allow="autoplay; fullscreen" />
          )
        ) : (
          <div className="cv-standby">
            <span className="cv-standby-ic" aria-hidden="true"><Icon name={st === 'live' ? 'video' : st === 'disabled' ? 'power' : 'videoOff'} size={26} /></span>
            <span>{st === 'live' ? 'Feed ready · status only' : st === 'disabled' ? 'Camera disabled' : 'Signal lost'}</span>
          </div>
        )}
        <span className="cv-scan" aria-hidden="true" />
        <div className="cv-osd cv-osd-top">
          <span className={`cv-badge s-${st}`}><i aria-hidden="true" />{st === 'live' ? 'Live' : st === 'disabled' ? 'Disabled' : 'Offline'}</span>
          <span className="cv-camno tnum">CAM {two(index)}</span>
          {st === 'live' && <span className="cv-rec tnum"><Clock /></span>}
        </div>
        <div className="cv-osd cv-osd-bottom">
          <div className="cv-osd-name">
            <b>{cam.name}</b>
            <span><Icon name="mapPin" size={12} />{cam.location}</span>
          </div>
        </div>
        {cam.live && (
          <button className="cv-full" onClick={fullscreen} aria-label={`Fullscreen ${cam.name}`} title="Fullscreen">
            <Icon name="move" size={15} />
          </button>
        )}
      </div>
      <footer className="cv-tile-foot">
        <span className={`cv-kicker s-${st}`}>{cam.kicker}</span>
        <span className="cv-meta">{cam.meta}</span>
        {!cam.live && cam.enabled && (
          <button className="cv-reconnect" disabled={busy} onClick={() => void reconnect()}>
            <Icon name="refresh" size={14} className={busy ? 'cv-spin' : undefined} />
            {busy ? 'Reconnecting…' : 'Reconnect'}
          </button>
        )}
      </footer>
    </article>
  );
}

function CamerasTable({ rows, onEdit }: { rows: CameraRow[]; onEdit: (c: CameraRow) => void }) {
  const inv = [hubKeys.cctv];
  const [del, setDel] = useState<CameraRow | null>(null);
  const test = useAction((c: CameraRow) => hubApi.testCamera(c.id), { success: (r) => r.message, invalidate: inv });
  const toggle = useAction((c: CameraRow) => hubApi.updateCamera(c.id, { enabled: !c.enabled }), { success: (r) => `${r.name} ${r.enabled ? 'enabled' : 'disabled'}`, invalidate: inv });
  const remove = useAction((c: CameraRow) => hubApi.deleteCamera(c.id), { success: (_, c) => `${c.name} removed`, invalidate: inv });
  const columns: Column<CameraRow>[] = [
    {
      key: 'name',
      header: 'Camera',
      render: (c) => (
        <span className="cv-cam-cell">
          <span className={`cv-cam-ic s-${camState(c)}`} aria-hidden="true"><Icon name="video" size={16} /></span>
          <b>{c.name}</b>
        </span>
      ),
    },
    { key: 'loc', header: 'Location', render: (c) => <span className="cv-loc-cell"><Icon name="mapPin" size={13} />{c.location}</span> },
    { key: 'rtsp', header: 'RTSP URL', render: (c) => (c.rtspMasked ? <code className="cv-rtsp"><Icon name="lock" size={12} />{c.rtspMasked}</code> : <span className="faint">—</span>) },
    { key: 'status', header: 'Status', render: (c) => <span className={`cv-badge light s-${camState(c)}`}><i aria-hidden="true" />{c.kicker}</span> },
    { key: 'seen', header: 'Last seen', render: (c) => (c.lastSeen ? <span className="cv-seen tnum"><Icon name="clock" size={13} />{c.lastSeen}</span> : <span className="faint">—</span>) },
    {
      key: 'en',
      header: 'Enabled',
      render: (c) => (
        <button type="button" role="switch" aria-checked={c.enabled} aria-label={`${c.enabled ? 'Disable' : 'Enable'} ${c.name}`} className={`cv-switch${c.enabled ? ' on' : ''}`} disabled={toggle.isPending} onClick={() => toggle.mutate(c)}>
          <i aria-hidden="true" />
        </button>
      ),
    },
    { key: 'sort', header: 'Sort', num: true, render: (c) => <span className="cv-sort tnum">{c.sortOrder}</span> },
    {
      key: 'act',
      header: '',
      render: (c) => (
        <span className="cv-acts">
          <button className="cv-act" onClick={() => onEdit(c)} title="Edit" aria-label={`Edit ${c.name}`}><Icon name="pen" size={14} /></button>
          <button className="cv-act cv-act-test" disabled={test.isPending || !c.enabled} onClick={() => test.mutate(c)} title="Test connection"><Icon name="activity" size={14} />Test</button>
          <button className="cv-act cv-act-del" onClick={() => setDel(c)} title="Delete" aria-label={`Delete ${c.name}`}><Icon name="trash" size={14} /></button>
        </span>
      ),
    },
  ];
  return (
    <>
      <div className="rc-table em-table cv-table">
        <DataTable columns={columns} rows={rows} rowKey={(c) => c.id} empty="No cameras yet." />
      </div>
      <div className="cv-foot"><Icon name="lock" size={14} />RTSP URLs are stored encrypted and are never shown again after saving.</div>
      {del && (
        <ConfirmDialog
          title={`Delete ${del.name}?`}
          body="The camera leaves the grid and its gateway path is removed. Viewing history is kept."
          confirmLabel="Delete"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate(del, { onSuccess: () => setDel(null) })}
          onClose={() => setDel(null)}
        />
      )}
    </>
  );
}

function CameraForm({ cam, onClose }: { cam: CameraRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const lk = useLookups(['branches']);
  const fields: FieldDef[] = [
    { name: 'name', label: 'Name', type: 'text', required: true, placeholder: 'Main entrance' },
    { name: 'location', label: 'Location', type: 'text', required: true, placeholder: 'Ahmedabad HQ' },
    { name: 'rtspUrl', label: 'RTSP URL', type: 'password', span: 2, required: !cam, placeholder: 'rtsp://user:pass@10.0.0.21/stream1', hint: cam ? `Current: ${cam.rtspMasked ?? 'not set'}. Leave blank to keep it.` : 'Stored encrypted; only a masked form is shown afterwards.' },
    { name: 'branchId', label: 'Branch', type: 'select', options: [{ value: '', label: cam ? 'Keep current' : 'None' }, ...opts(lk.data, 'branches')] },
    { name: 'sortOrder', label: 'Sort order', type: 'number' },
    { name: 'enabled', label: 'Enabled', type: 'checkbox', span: 2 },
  ];
  return (
    <FormModal
      title={<RcDlgTitle icon="video" sub={cam ? `${cam.location} · ${cam.kicker}` : 'Connect a camera from the office NVR by its RTSP URL'}>{cam ? `Edit ${cam.name}` : 'Add camera'}</RcDlgTitle>}
      className={RC_DLG}
      fields={fields}
      submitLabel={cam ? 'Save' : 'Add camera'}
      initial={cam ? { name: cam.name, location: cam.location, sortOrder: cam.sortOrder, enabled: cam.enabled } : { sortOrder: 0, enabled: true }}
      onSubmit={async (v) => {
        const body: Partial<CameraInput> = { name: String(v.name).trim(), location: String(v.location).trim(), sortOrder: Number(v.sortOrder) || 0, enabled: !!v.enabled };
        if (v.rtspUrl) body.rtspUrl = String(v.rtspUrl).trim();
        if (v.branchId || !cam) body.branchId = v.branchId || null;
        if (cam) await hubApi.updateCamera(cam.id, body);
        else await hubApi.createCamera(body as CameraInput);
        toast(cam ? `${body.name} updated` : `${body.name} added`);
        await qc.invalidateQueries({ queryKey: hubKeys.cctv });
      }}
      onClose={onClose}
    />
  );
}

function SessionsLog() {
  const q = useQuery({ queryKey: hubKeys.cctvSessions, queryFn: hubApi.cctvSessions });
  const columns: Column<CctvSessionRow>[] = [
    {
      key: 'cam',
      header: 'Camera',
      render: (s) => (
        <span className="cv-cam-cell">
          <span className="cv-cam-ic s-live" aria-hidden="true"><Icon name="video" size={16} /></span>
          <b>{s.camera}</b>
        </span>
      ),
    },
    { key: 'user', header: 'Viewer', render: (s) => <span className="cv-viewer"><RcAvatar name={s.user} size={28} />{s.user}</span> },
    { key: 'start', header: 'Started', render: (s) => <span className="cv-seen tnum"><Icon name="play" size={12} />{s.startedAt}</span> },
    { key: 'end', header: 'Ended', render: (s) => (s.endedAt ? <span className="cv-seen tnum"><Icon name="pause" size={12} />{s.endedAt}</span> : <span className="cv-badge light s-live"><i aria-hidden="true" />Watching</span>) },
    { key: 'min', header: 'Minutes', num: true, render: (s) => <span className="cv-sort tnum">{s.minutes} min</span> },
  ];
  if (q.error) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const watching = (q.data ?? []).filter((s) => !s.endedAt).length;
  return (
    <div className="stack" style={{ gap: 12 }}>
      {q.data && (
        <div className="cv-log-head">
          <span className="cv-note-ic" aria-hidden="true"><Icon name="eye" size={16} /></span>
          <span><b className="tnum">{q.data.length}</b> viewing sessions · <b className="tnum">{watching}</b> watching now</span>
        </div>
      )}
      <div className="rc-table em-table cv-table">
        <DataTable columns={columns} rows={q.data} rowKey={(s) => s.id} loading={q.isLoading} empty="Nobody has viewed a camera yet." />
      </div>
    </div>
  );
}
