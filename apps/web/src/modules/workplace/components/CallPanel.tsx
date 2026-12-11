import { useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, Track, type RemoteTrack, type RemoteParticipant } from 'livekit-client';
import type { CallJoin } from '@lexisora/shared';
import { onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';
import { hubApi } from '../api-b';
import { Icon, type IconName } from '@/components/icons';

type Props = { call: CallJoin; onClose: () => void };

/**
 * Self-hosted LiveKit sits behind our own web server at /livekit (nginx, and Caddy for https). Connect
 * to it on the address this page was opened with — http://localhost:5173, https://<office IP>, … — so
 * calls work from any of them. A hosted LiveKit (LiveKit Cloud: wss://<project>.livekit.cloud) is used as is.
 */
function signalUrl(url: string, loc: Pick<Location, 'protocol' | 'host'> = location): string {
  try {
    if (new URL(url).pathname.replace(/\/+$/, '') !== '/livekit') return url;
  } catch {
    return url;
  }
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/livekit`;
}

/** The LiveKit client's errors, in words people can act on. */
function callError(e: unknown): string {
  const msg = (e as Error)?.message ?? '';
  if (/signal connection|failed to fetch|websocket/i.test(msg)) return 'Could not reach the call server. Check your connection and try again; if it keeps happening, ask your admin to check that calls are switched on.';
  if (/permission|notallowed|denied/i.test(msg)) return 'Allow the microphone (and camera) for this site in the browser, then try again.';
  return msg || 'Could not access the camera or microphone';
}

const KIND_LABEL: Record<string, string> = { AUDIO: 'Audio call', VIDEO: 'Video call', SCREEN: 'Screen share' };

/** Round call control with its label underneath (red for Leave, highlighted when on/off). */
function CtrlBtn({ icon, label, onClick, off, active, leave, rec, pressed }: { icon: IconName; label: string; onClick: () => void; off?: boolean; active?: boolean; leave?: boolean; rec?: boolean; pressed?: boolean }) {
  return (
    <button type="button" className={`wp-ctrl${off ? ' off' : ''}${active ? ' active' : ''}${leave ? ' leave' : ''}${rec ? ' rec' : ''}`} aria-pressed={pressed} onClick={onClick}>
      <span className="wp-ctrl-ic" aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <span className="wp-ctrl-label">{label}</span>
    </button>
  );
}

/**
 * Call window (spec §5.1): LiveKit when the API is configured with LIVEKIT_*, otherwise a local
 * camera / microphone / screen preview with the note "Calls need LiveKit configured".
 * The "This call may be recorded" banner shows only while recording is on.
 */
export function CallPanel({ call: initial, onClose }: Props) {
  const { toast, toastError } = useToast();
  const [call, setCall] = useState(initial);
  const [count, setCount] = useState(initial.participants.length);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(initial.kind === 'VIDEO');
  const [sharing, setSharing] = useState(initial.kind === 'SCREEN');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const screenVideo = useRef<HTMLVideoElement>(null);
  const remoteGrid = useRef<HTMLDivElement>(null);
  const roomRef = useRef<Room | null>(null);
  const streams = useRef<{ media: MediaStream | null; screen: MediaStream | null }>({ media: null, screen: null });
  const left = useRef(false);
  const live = call.provider === 'livekit' && !!call.url && !!call.token;

  // Timer from the server start time.
  useEffect(() => {
    const start = new Date(call.startedAt).getTime();
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [call.startedAt]);

  // Realtime: participants, recording, ended.
  useEffect(() => {
    const offs = [
      onRealtime<{ callId: string; count: number }>('call:participants', (p) => p.callId === call.callId && setCount(p.count)),
      onRealtime<{ callId: string; on: boolean }>('call:recording', (p) => p.callId === call.callId && setCall((c) => ({ ...c, recording: p.on }))),
      onRealtime<{ callId: string }>('call:ended', (p) => {
        if (p.callId !== call.callId) return;
        left.current = true; // nothing to leave any more
        toast('Call ended');
        cleanup();
        onClose();
      }),
    ];
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.callId]);

  function stopLocal() {
    for (const s of [streams.current.media, streams.current.screen]) s?.getTracks().forEach((t) => t.stop());
    streams.current = { media: null, screen: null };
  }

  function cleanup() {
    stopLocal();
    void roomRef.current?.disconnect();
    roomRef.current = null;
  }

  // Connect: LiveKit room, or local preview.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Browsers allow camera / mic / screen share only on https:// (or localhost).
        if (!window.isSecureContext || !navigator.mediaDevices) {
          throw new Error(`Calls need the secure address. Open https://${location.hostname}${location.pathname}${location.search} and try again.`);
        }
        if (live) {
          const room = new Room({ adaptiveStream: true, dynacast: true });
          roomRef.current = room;
          const attach = (track: RemoteTrack, participant: RemoteParticipant) => {
            const el = track.attach();
            el.dataset.participant = participant.identity;
            if (track.kind === Track.Kind.Video) {
              const tile = document.createElement('div');
              tile.className = 'wp-call-tile';
              tile.dataset.sid = track.sid ?? '';
              tile.appendChild(el);
              const name = document.createElement('span');
              name.className = 'wp-call-name';
              name.textContent = participant.name || participant.identity;
              tile.appendChild(name);
              remoteGrid.current?.appendChild(tile);
            } else remoteGrid.current?.appendChild(el);
          };
          room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => attach(track, participant));
          room.on(RoomEvent.TrackUnsubscribed, (track) => {
            track.detach().forEach((el) => el.remove());
            remoteGrid.current?.querySelector(`[data-sid="${track.sid}"]`)?.remove();
          });
          await room.connect(signalUrl(call.url!), call.token!);
          if (cancelled) return void room.disconnect();
          await room.localParticipant.setMicrophoneEnabled(true);
          if (call.kind === 'VIDEO') await room.localParticipant.setCameraEnabled(true);
          if (call.kind === 'SCREEN') await room.localParticipant.setScreenShareEnabled(true);
          const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
          if (camPub?.track && localVideo.current) camPub.track.attach(localVideo.current);
          const scrPub = room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
          if (scrPub?.track && screenVideo.current) scrPub.track.attach(screenVideo.current);
        } else {
          const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: call.kind === 'VIDEO' });
          if (cancelled) return void media.getTracks().forEach((t) => t.stop());
          streams.current.media = media;
          if (localVideo.current) localVideo.current.srcObject = media;
          if (call.kind === 'SCREEN') await startScreen();
        }
      } catch (e) {
        setError(callError(e));
      }
    })();
    return () => {
      cancelled = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Closing the panel any other way (navigating away from the hub, switching module) must leave
  // the call on the server too, or the user stays listed as a participant. Deferred one tick so
  // React StrictMode's dev-only unmount/remount doesn't drop the user from a call they are in.
  const pendingLeave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (pendingLeave.current) clearTimeout(pendingLeave.current);
    pendingLeave.current = null;
    const callId = call.callId;
    return () => {
      if (left.current) return;
      pendingLeave.current = setTimeout(() => {
        if (left.current) return;
        left.current = true;
        void hubApi.leaveCall(callId).catch(() => undefined);
      }, 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function startScreen() {
    if (live && roomRef.current) {
      await roomRef.current.localParticipant.setScreenShareEnabled(true);
      const pub = roomRef.current.localParticipant.getTrackPublication(Track.Source.ScreenShare);
      if (pub?.track && screenVideo.current) pub.track.attach(screenVideo.current);
      setSharing(true);
      return;
    }
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    streams.current.screen = screen;
    if (screenVideo.current) screenVideo.current.srcObject = screen;
    screen.getVideoTracks()[0]?.addEventListener('ended', () => setSharing(false));
    setSharing(true);
  }

  async function toggleScreen() {
    try {
      if (sharing) {
        if (live) await roomRef.current?.localParticipant.setScreenShareEnabled(false);
        streams.current.screen?.getTracks().forEach((t) => t.stop());
        streams.current.screen = null;
        setSharing(false);
      } else await startScreen();
    } catch (e) {
      toastError(e);
    }
  }

  async function toggleMic() {
    const next = !micOn;
    if (live) await roomRef.current?.localParticipant.setMicrophoneEnabled(next);
    streams.current.media?.getAudioTracks().forEach((t) => (t.enabled = next));
    setMicOn(next);
  }

  async function toggleCam() {
    const next = !camOn;
    try {
      if (live && roomRef.current) {
        await roomRef.current.localParticipant.setCameraEnabled(next);
        const pub = roomRef.current.localParticipant.getTrackPublication(Track.Source.Camera);
        if (next && pub?.track && localVideo.current) pub.track.attach(localVideo.current);
      } else if (next) {
        const v = await navigator.mediaDevices.getUserMedia({ video: true });
        const media = streams.current.media ?? new MediaStream();
        v.getVideoTracks().forEach((t) => media.addTrack(t));
        streams.current.media = media;
        if (localVideo.current) localVideo.current.srcObject = media;
      } else {
        streams.current.media?.getVideoTracks().forEach((t) => {
          t.stop();
          streams.current.media?.removeTrack(t);
        });
      }
      setCamOn(next);
    } catch (e) {
      toastError(e);
    }
  }

  async function toggleRecording() {
    try {
      const r = await hubApi.recording(call.callId, !call.recording);
      setCall(r);
      toast(r.recording ? 'Recording started' : 'Recording stopped');
    } catch (e) {
      toastError(e);
    }
  }

  async function leave() {
    if (left.current) return;
    left.current = true;
    cleanup();
    try {
      const r = await hubApi.leaveCall(call.callId);
      toast(r.ended ? 'Call ended' : 'You left the call');
    } catch {
      /* the call may already be over */
    }
    onClose();
  }

  const mm = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
  return (
    <div className="dialog-backdrop wp-call-backdrop">
      <div className="wp-call" role="dialog" aria-modal aria-label={`${KIND_LABEL[call.kind] ?? 'Call'} in ${call.channelLabel}`}>
        <header className="wp-call-head">
          <span className="wp-call-kind" aria-hidden="true">
            <Icon name={call.kind === 'AUDIO' ? 'phone' : call.kind === 'SCREEN' ? 'monitor' : 'video'} size={20} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="wp-call-title">{call.channelLabel}</div>
            <div className="wp-call-chips">
              <span>{KIND_LABEL[call.kind] ?? 'Call'}</span>
              <span className="tnum"><Icon name="clock" size={12} />{mm}</span>
              <span><Icon name="users" size={12} />{count} {count === 1 ? 'participant' : 'participants'}</span>
            </div>
          </div>
          {call.recording && <span className="wp-rec" role="status">REC</span>}
          <button type="button" className="wp-call-x" aria-label="Close" onClick={() => void leave()}>×</button>
        </header>
        {call.recording && <div className="wp-call-note rec">This call may be recorded</div>}
        {call.notice && <div className="wp-call-note">{call.notice} — showing your local camera, microphone and screen preview only.</div>}
        {error && <div className="wp-call-note err" role="alert">{error}</div>}
        <div className="wp-call-grid">
          <div className="wp-call-tile me">
            {/* Video elements stay mounted so streams can attach before the tile is shown. */}
            <video ref={localVideo} autoPlay playsInline muted style={{ display: camOn ? 'block' : 'none' }} />
            {!camOn && (
              <div className="wp-call-off">
                <span className="wp-call-av">You</span>
                <span>{micOn ? 'Camera off' : 'Camera and mic off'}</span>
              </div>
            )}
            <span className="wp-call-name">{!micOn && <Icon name="micOff" size={12} />}You{micOn ? '' : ' · muted'}</span>
          </div>
          <div className="wp-call-tile" style={{ display: sharing ? undefined : 'none' }}>
            <video ref={screenVideo} autoPlay playsInline muted />
            <span className="wp-call-name"><Icon name="monitor" size={12} />Your screen</span>
          </div>
          <div ref={remoteGrid} style={{ display: 'contents' }} />
          {!live && count > 1 && (
            <div className="wp-call-tile">
              <div className="wp-call-off">
                <span className="wp-call-av"><Icon name="users" size={22} /></span>
                <span>{count - 1} other {count - 1 === 1 ? 'person' : 'people'} in this call</span>
              </div>
            </div>
          )}
        </div>
        <div className="wp-call-ctrls">
          <CtrlBtn icon={micOn ? 'mic' : 'micOff'} label={micOn ? 'Mute' : 'Unmute'} off={!micOn} pressed={!micOn} onClick={() => void toggleMic()} />
          <CtrlBtn icon={camOn ? 'video' : 'videoOff'} label={camOn ? 'Stop camera' : 'Camera'} off={!camOn} pressed={camOn} onClick={() => void toggleCam()} />
          <CtrlBtn icon="monitor" label={sharing ? 'Stop sharing' : 'Share screen'} active={sharing} pressed={sharing} onClick={() => void toggleScreen()} />
          {call.canRecord && <CtrlBtn icon="record" label={call.recording ? 'Stop recording' : 'Record'} active={call.recording} rec onClick={() => void toggleRecording()} />}
          <CtrlBtn icon="phone" label="Leave" leave onClick={() => void leave()} />
        </div>
      </div>
    </div>
  );
}
