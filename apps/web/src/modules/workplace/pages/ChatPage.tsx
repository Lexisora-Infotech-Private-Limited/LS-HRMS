import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { CALLS_NOT_SET_UP, CHAT_EDIT_WINDOW_MIN, type CallJoin, type ChatChannelRow, type ChatChannelsResponse, type ChatMessageRow, type ChatPerson, activeTimezone } from '@lexisora/shared';
import { fileUrl, uploadFile } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { emitRealtime, getSocket, onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';
import { isDoNotDisturb, presenceOf, usePresence, usePresenceVersion } from '@/lib/presence';
import { PresenceRing, presenceText } from '@/components/presence-dot';
import { ConfirmDialog, Empty, ErrorBlock, Loading, Modal } from '@/components/ui';
import { MultiSelect } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { dayHeading, hubApi, hubKeys, newClientId, type ChatSendBody } from '../api-b';
import { CallPanel } from '../components/CallPanel';
import { Icon, type IconName } from '@/components/icons';
import '../workplace.css';
import '../hub.css';

const MAX_FILES = 10;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const istKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: activeTimezone() });
const draftKey = (id: string) => `wp.chat.draft.${id}`;
const readDraft = (id: string) => {
  try {
    return localStorage.getItem(draftKey(id)) ?? '';
  } catch {
    return '';
  }
};
const writeDraft = (id: string, v: string) => {
  try {
    if (v) localStorage.setItem(draftKey(id), v);
    else localStorage.removeItem(draftKey(id));
  } catch {
    /* storage unavailable */
  }
};

/** Comms hub — wireframe "Comms hub" (spec §5): channels + DMs, realtime, history, attachments, mentions, calls. */
export default function ChatPage() {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [params, setParams] = useSearchParams();
  const list = useQuery({ queryKey: hubKeys.channels, queryFn: hubApi.channels });
  const [browse, setBrowse] = useState(false);
  const [newDm, setNewDm] = useState(false);
  const [call, setCall] = useState<CallJoin | null>(null);
  const [ring, setRing] = useState<{ callId: string; channelId: string; channelLabel: string; kind: string; from: string } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [railQ, setRailQ] = useState('');
  const myUserId = list.data?.userId ?? '';
  const all = useMemo(() => [...(list.data?.channels ?? []), ...(list.data?.dms ?? []), ...(list.data?.archived ?? [])], [list.data]);
  const activeId = params.get('c') ?? list.data?.channels[0]?.id ?? null;
  const active = all.find((c) => c.id === activeId) ?? null;
  const activeRef = useRef<string | null>(activeId);
  activeRef.current = activeId;

  const open = useCallback((id: string) => setParams((p) => {
    const n = new URLSearchParams(p);
    n.set('c', id);
    return n;
  }), [setParams]);

  const patchChannel = useCallback((id: string, fn: (c: ChatChannelRow) => ChatChannelRow) => {
    qc.setQueryData<ChatChannelsResponse>(hubKeys.channels, (d) => (d ? { ...d, channels: d.channels.map((c) => (c.id === id ? fn(c) : c)), dms: d.dms.map((c) => (c.id === id ? fn(c) : c)), archived: d.archived.map((c) => (c.id === id ? fn(c) : c)) } : d));
  }, [qc]);

  // Unread badges and channel list updates for the channels not on screen.
  useEffect(() => {
    const offs = [
      onRealtime<ChatMessageRow>('chat:message', (m) => {
        const known = qc.getQueryData<ChatChannelsResponse>(hubKeys.channels);
        const exists = known && [...known.channels, ...known.dms].some((c) => c.id === m.channelId);
        if (!exists) return void qc.invalidateQueries({ queryKey: hubKeys.channels });
        patchChannel(m.channelId, (c) => ({ ...c, lastSeq: Math.max(c.lastSeq, m.seq), lastMessageAt: m.createdAt, unread: m.channelId === activeRef.current || m.senderUserId === myUserId || m.kind !== 'USER' ? c.unread : c.unread + 1 }));
      }),
      onRealtime<{ channelId: string; seq: number }>('chat:read', (p) => patchChannel(p.channelId, (c) => ({ ...c, lastReadSeq: Math.max(c.lastReadSeq, p.seq), unread: 0 }))),
      onRealtime('chat:channels', () => void qc.invalidateQueries({ queryKey: hubKeys.channels })),
      // Back online after a drop: unread counts and the channel list may have moved on meanwhile.
      onRealtime('connect', () => void qc.invalidateQueries({ queryKey: hubKeys.channels })),
      onRealtime<{ callId: string; channelId: string; channelLabel: string; kind: string; from: string; fromUserId: string }>('call:ring', (p) => {
        patchChannel(p.channelId, (c) => ({ ...c, liveCall: { callId: p.callId, kind: p.kind } }));
        // Do not disturb: the call still shows on the channel, but nothing rings.
        if (p.fromUserId !== myUserId && !isDoNotDisturb()) {
          setRing(p);
          beep();
        }
      }),
      onRealtime<{ callId: string; channelId: string }>('call:ended', (p) => {
        patchChannel(p.channelId, (c) => ({ ...c, liveCall: null }));
        setRing((r) => (r?.callId === p.callId ? null : r));
      }),
    ];
    return () => offs.forEach((o) => o());
  }, [qc, patchChannel, myUserId]);

  /** Camera / mic / screen share work only on https:// (or localhost): say so before ringing anyone. */
  function secureOrWarn(): boolean {
    if (window.isSecureContext && navigator.mediaDevices) return true;
    toastError(new Error(`Calls need the secure address: open https://${location.hostname}${location.pathname}${location.search}`));
    return false;
  }

  async function startCall(kind: 'AUDIO' | 'VIDEO' | 'SCREEN') {
    if (!active || !list.data?.callsEnabled) return;
    if (!secureOrWarn()) return;
    try {
      const c = active.liveCall ? await hubApi.joinCall(active.liveCall.callId) : await hubApi.startCall(active.id, kind);
      setCall(c);
      toast(active.liveCall ? 'Joined the call' : 'Starting call');
    } catch (e) {
      toastError(e);
    }
  }

  async function joinRing() {
    if (!ring) return;
    if (!secureOrWarn()) return;
    try {
      setCall(await hubApi.joinCall(ring.callId));
      open(ring.channelId);
    } catch (e) {
      toastError(e);
    }
    setRing(null);
  }

  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorBlock error={list.error} retry={() => void list.refetch()} />;
  const data = list.data!;
  const match = (c: ChatChannelRow) => !railQ.trim() || c.label.toLowerCase().includes(railQ.trim().toLowerCase());
  const chans = data.channels.filter(match);
  const dms = data.dms.filter(match);

  return (
    <div data-screen-label="Comms hub" className="wp-chat">
      <aside className="wp-chat-rail" aria-label="Channels and direct messages">
        <div className="wp-rail-top">
          <div className="wp-rail-brand">
            <span className="wp-rail-brand-ic" aria-hidden="true">
              <Icon name="commsHub" size={20} />
            </span>
            <span>Comms hub</span>
          </div>
          <label className="wp-rail-search">
            <Icon name="search" size={14} />
            <input value={railQ} onChange={(e) => setRailQ(e.target.value)} placeholder="Find a channel or person" aria-label="Find a channel or person" />
          </label>
        </div>
        <div className="wp-rail-head">
          <span className="wp-rail-head-lbl"><span className="wp-rail-head-ic" aria-hidden="true"><Icon name="layers" size={12} /></span>Channels</span>
          <button className="wp-rail-add" onClick={() => setBrowse(true)} aria-label="Browse or create channels" title="Browse or create channels">
            <Icon name="plus" size={14} />
          </button>
        </div>
        {chans.map((c) => <RailItem key={c.id} c={c} active={c.id === activeId} onPick={() => open(c.id)} />)}
        <div className="wp-rail-head" style={{ marginTop: 10 }}>
          <span className="wp-rail-head-lbl"><span className="wp-rail-head-ic" aria-hidden="true"><Icon name="users" size={12} /></span>Direct messages</span>
          <button className="wp-rail-add" onClick={() => setNewDm(true)} aria-label="New message" title="New message">
            <Icon name="plus" size={14} />
          </button>
        </div>
        {dms.map((c) => <RailItem key={c.id} c={c} active={c.id === activeId} onPick={() => open(c.id)} />)}
        {railQ.trim() && !chans.length && !dms.length && <div className="wp-rail-none">No channel or person matches “{railQ.trim()}”.</div>}
        <button className="wp-rail-item wp-rail-new" onClick={() => setNewDm(true)}>
          <span className="wp-rail-label">
            <span className="wp-rail-ic new" aria-hidden="true">
              <Icon name="pen" size={13} />
            </span>
            New message
          </span>
        </button>
        {data.archived.length > 0 && (
          <>
            <button className="wp-rail-head wp-rail-toggle" aria-expanded={showArchived || data.archived.some((c) => c.id === activeId)} onClick={() => setShowArchived((v) => !v)}>
              <span>Archived · {data.archived.length}</span>
              <span aria-hidden>{showArchived ? '▾' : '▸'}</span>
            </button>
            {(showArchived || data.archived.some((c) => c.id === activeId)) && data.archived.map((c) => <RailItem key={c.id} c={c} active={c.id === activeId} onPick={() => open(c.id)} />)}
          </>
        )}
      </aside>
      {active ? (
        <ChannelPane key={active.id} channel={active} myUserId={myUserId} callsEnabled={data.callsEnabled} onStartCall={startCall} onLeft={() => setParams({})} onOpenChannel={open} channels={data.channels} />
      ) : params.get('c') ? (
        // A shared ?c= link to a channel that was deleted, or that you are not a member of.
        <div className="wp-chat-empty">
          <Empty>
            This channel was not found, or you’re not a member of it. Public channels can be joined from{' '}
            <button className="wp-link" onClick={() => setBrowse(true)}>Browse channels</button>; for a private one, ask its owner to add you.
          </Empty>
        </div>
      ) : (
        <div className="wp-chat-empty"><Empty>Pick a channel or start a conversation.</Empty></div>
      )}
      {ring && !call && (
        <div className="wp-ring" role="alert">
          <div className="wp-ring-top">
            <span className="wp-ring-ic" aria-hidden="true"><Icon name={ring.kind === 'AUDIO' ? 'phone' : ring.kind === 'SCREEN' ? 'monitor' : 'video'} size={20} /></span>
            <div><strong>{ring.from}</strong> started a {ring.kind === 'AUDIO' ? 'audio call' : ring.kind === 'SCREEN' ? 'screen share' : 'video call'} in {ring.channelLabel}</div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="wp-ring-btn join" onClick={() => void joinRing()}><Icon name="phone" size={14} />Join</button>
            <button className="wp-ring-btn" onClick={() => setRing(null)}>Dismiss</button>
          </div>
        </div>
      )}
      {call && <CallPanel call={call} onClose={() => { setCall(null); void qc.invalidateQueries({ queryKey: hubKeys.channels }); }} />}
      {browse && <BrowseModal canCreate={data.canCreate} onClose={() => setBrowse(false)} onOpen={(id) => { setBrowse(false); open(id); }} />}
      {newDm && <NewMessageModal myUserId={myUserId} onClose={() => setNewDm(false)} onOpen={(id) => { setNewDm(false); open(id); }} />}
    </div>
  );
}

/** "#m42" in the URL (a copied message link) → 42. */
function linkedSeq(): number | null {
  const m = /^#m(\d+)$/.exec(window.location.hash);
  return m ? Number(m[1]) : null;
}

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 660;
    g.gain.value = 0.05;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.25);
  } catch {
    /* audio unavailable */
  }
}

const CALL_ICON: Record<'AUDIO' | 'VIDEO' | 'SCREEN', IconName> = { AUDIO: 'phone', VIDEO: 'video', SCREEN: 'monitor' };

function MenuItem({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button role="menuitem" onClick={onClick}>
      <span className="pmenu-ic" aria-hidden="true">
        <Icon name={icon} size={15} />
      </span>
      {label}
    </button>
  );
}

/** Messages from the same person within 5 minutes stack under one name and avatar. */
const GROUP_MS = 5 * 60_000;

/** A small set of everyday emoji for the composer. */
const EMOJI = ['😀', '😂', '😊', '😍', '🤔', '😅', '😎', '🙏', '👍', '👏', '🙌', '🎉', '🔥', '✅', '❤️', '💡', '🚀', '👀', '💯', '☕', '🎂', '🥳', '😢', '👌'];

/** A steady avatar colour per person (never green, so the online dot stays readable). */
const toneOf = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `tone-${h % 6}`;
};

/** "# general" → "general"; DM labels unchanged. */
const bareName = (label: string) => label.replace(/^#\s*/, '');
const initialsOf = (name: string) =>
  name
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

/** A person's live status as the colour of the ring round their avatar. */
function ChatPresence({ userId, online }: { userId: string | null; online: boolean }) {
  const e = usePresence({ userId });
  // Until presence has loaded, the plain online flag decides (green / grey).
  return <PresenceRing status={e?.status ?? (online ? 'AVAILABLE' : 'OFFLINE')} title={e ? presenceText(e) : undefined} />;
}

function ChatPresenceText({ userId, online }: { userId: string | null; online: boolean }) {
  const e = usePresence({ userId });
  return <span className="sr-only">{e ? presenceText(e) : online ? 'Online' : 'Offline'}</span>;
}

/** Members who are not Offline, live ("Appear offline" counts as offline). */
function OnlineCount({ members }: { members: { userId: string; online: boolean }[] }) {
  usePresenceVersion();
  const n = members.filter((m) => {
    const e = presenceOf({ userId: m.userId });
    return e ? e.status !== 'OFFLINE' : m.online;
  }).length;
  return <>{n}</>;
}

/** A channel's icon (no "#"): company-wide, announcements, department, project, private or a plain topic channel. */
const channelIcon = (c: Pick<ChatChannelRow, 'kind' | 'linkedType'>): IconName =>
  c.kind === 'PRIVATE'
    ? 'lock'
    : c.linkedType === 'COMPANY_GENERAL'
      ? 'building'
      : c.linkedType === 'COMPANY_ANNOUNCEMENTS'
        ? 'megaphone'
        : c.linkedType === 'DEPARTMENT'
          ? 'briefcase'
          : c.linkedType === 'PROJECT'
            ? 'folder'
            : 'chat';

/** A person's round avatar: their profile photo when uploaded, otherwise initials on a steady colour. */
function PersonFace({ name, initials, photoFileId, className = '' }: { name: string; initials: string; photoFileId?: string | null; className?: string }) {
  return (
    <span className={`${className} ${photoFileId ? 'has-photo' : toneOf(name)}`} aria-hidden="true">
      {photoFileId ? <img src={fileUrl(photoFileId)} alt="" loading="lazy" /> : initials}
    </span>
  );
}

/** Channel glyph: an icon per channel type; DMs get the person's photo (or initials) with a presence ring. */
function ChannelGlyph({ c, size = 'sm' }: { c: ChatChannelRow; size?: 'sm' | 'lg' }) {
  const dm = c.kind === 'DM' || c.kind === 'GROUP_DM';
  if (dm)
    return (
      <span className={`wp-rail-ic dm ${size} ${c.dmPhotoFileId ? 'has-photo' : toneOf(c.label)}`} aria-hidden="true">
        {c.kind === 'GROUP_DM' ? <Icon name="users" size={size === 'lg' ? 18 : 13} /> : c.dmPhotoFileId ? <img src={fileUrl(c.dmPhotoFileId)} alt="" loading="lazy" /> : initialsOf(c.label)}
        {c.kind === 'DM' && <ChatPresence userId={c.dmUserId} online={!!c.online} />}
      </span>
    );
  return (
    <span className={`wp-rail-ic ${c.kind === 'PRIVATE' ? 'private' : ''} ${size}`} aria-hidden="true">
      <Icon name={channelIcon(c)} size={size === 'lg' ? 18 : 14} />
    </span>
  );
}

function RailItem({ c, active, onPick }: { c: ChatChannelRow; active: boolean; onPick: () => void }) {
  const dm = c.kind === 'DM' || c.kind === 'GROUP_DM';
  const badge = c.unread > 99 ? '99+' : c.unread ? String(c.unread) : '';
  return (
    <button className={`wp-rail-item${active ? ' is-active' : ''}${c.muted ? ' is-muted' : ''}${badge ? ' has-unread' : ''}`} onClick={onPick} aria-current={active ? 'page' : undefined}>
      <span className="wp-rail-label">
        <ChannelGlyph c={c} />
        <span className="wp-rail-name">{dm ? c.label : bareName(c.label)}</span>
        {c.kind === 'DM' && <ChatPresenceText userId={c.dmUserId} online={!!c.online} />}
        {c.liveCall && <span className="wp-live-dot" title="Call in progress" />}
      </span>
      {badge && (
        <span className="wp-unread" aria-label={`${badge} unread`}>
          {badge}
        </span>
      )}
    </button>
  );
}

// ── Markdown-lite: **bold**, _italic_, `code`, links, @mentions, #channels ─────
const TOKEN = /(\*\*[^*\n]+\*\*|_[^_\n]+_|`[^`\n]+`|https?:\/\/[^\s<]+|@[A-Za-z][\w.'-]*(?: [A-Z][\w'-]*)?|#[a-z0-9][a-z0-9-]*)/g;
function renderBody(text: string, onChannel: (name: string) => void): ReactNode[] {
  return text.split('\n').flatMap((line, li) => {
    const out: ReactNode[] = li ? [<br key={`br${li}`} />] : [];
    let last = 0;
    for (const m of line.matchAll(TOKEN)) {
      const tok = m[0];
      const i = m.index ?? 0;
      if (i > last) out.push(line.slice(last, i));
      const k = `${li}-${i}`;
      if (tok.startsWith('**')) out.push(<strong key={k}>{tok.slice(2, -2)}</strong>);
      else if (tok.startsWith('_')) out.push(<em key={k}>{tok.slice(1, -1)}</em>);
      else if (tok.startsWith('`')) out.push(<code key={k} className="wp-code">{tok.slice(1, -1)}</code>);
      else if (tok.startsWith('http')) out.push(<a key={k} href={tok} target="_blank" rel="noreferrer noopener" className="wp-link">{tok}</a>);
      else if (tok.startsWith('@')) out.push(<span key={k} className="wp-mention">{tok}</span>);
      else out.push(<button key={k} className="wp-link-plain wp-chan-ref" onClick={() => onChannel(tok.slice(1))}>{tok}</button>);
      last = i + tok.length;
    }
    if (last < line.length) out.push(line.slice(last));
    return out;
  });
}

type PageState = { items: ChatMessageRow[]; hasMore: boolean };

function ChannelPane({ channel, myUserId, callsEnabled, onStartCall, onLeft, onOpenChannel, channels }: { channel: ChatChannelRow; myUserId: string; callsEnabled: boolean; onStartCall: (k: 'AUDIO' | 'VIDEO' | 'SCREEN') => void; onLeft: () => void; onOpenChannel: (id: string) => void; channels: ChatChannelRow[] }) {
  const qc = useQueryClient();
  const me = useMe();
  const { toast, toastError } = useToast();
  const [page, setPage] = useState<PageState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [divider] = useState(channel.lastReadSeq);
  const [draft, setDraft] = useState(() => readDraft(channel.id));
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessageRow | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [typing, setTyping] = useState<Record<string, { name: string; at: number }>>({});
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState<'members' | 'search' | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'leave' | 'archive' | 'unarchive' | 'delete'; id?: string } | null>(null);
  const [mentionQ, setMentionQ] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const lastTyping = useRef(0);
  const typingOff = useRef<ReturnType<typeof setTimeout>>();
  const restore = useRef<number | null>(null);
  // "Copy link" → /chat?c=<channel>#m<seq>: jump to (and highlight) that message once it is loaded.
  const jumpTo = useRef<number | null>(linkedSeq());
  const [flash, setFlash] = useState<number | null>(null);
  const members = useQuery({ queryKey: hubKeys.members(channel.id), queryFn: () => hubApi.members(channel.id), staleTime: 60_000 });
  const dm = channel.kind === 'DM' || channel.kind === 'GROUP_DM';

  const markRead = useCallback((seq: number) => {
    if (!seq) return;
    const s = getSocket();
    if (s?.connected) emitRealtime('chat:read', { channelId: channel.id, seq });
    else void hubApi.read(channel.id, seq).catch(() => undefined);
    const clear = (c: ChatChannelRow) => (c.id === channel.id ? { ...c, unread: 0, lastReadSeq: seq } : c);
    qc.setQueryData<ChatChannelsResponse>(hubKeys.channels, (d) => (d ? { ...d, channels: d.channels.map(clear), dms: d.dms.map(clear), archived: d.archived.map(clear) } : d));
  }, [channel.id, qc]);

  // Initial page + join the socket room.
  useEffect(() => {
    let alive = true;
    emitRealtime('chat:join', { channelId: channel.id });
    hubApi
      .messages(channel.id, { limit: 50 })
      .then(async (p) => {
        let { items, hasMore } = p;
        const target = jumpTo.current;
        // A linked message older than the first page: page back (up to ~1,000 messages) until it is loaded.
        for (let i = 0; target && hasMore && items.length && items[0]!.seq > target && i < 10; i++) {
          const older = await hubApi.messages(channel.id, { beforeSeq: items[0]!.seq, limit: 100 });
          items = [...older.items, ...items];
          hasMore = older.hasMore;
        }
        if (!alive) return;
        if (target) stick.current = false;
        setPage({ items, hasMore });
        markRead(p.lastSeq);
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [channel.id, markRead]);

  // Back online after a drop (Wi-Fi blip, laptop sleep): fetch what was posted meanwhile (M8).
  // The server puts the socket back in its channel rooms on every connect; only the missed messages need fetching.
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(() => {
    return onRealtime('connect', () => {
      const p = pageRef.current;
      if (!p) return; // first load still running; it brings everything
      const lastSeq = p.items.length ? p.items[p.items.length - 1]!.seq : 0;
      const LIMIT = 100;
      void (async () => {
        try {
          const missed = await hubApi.messages(channel.id, { afterSeq: lastSeq, limit: LIMIT });
          if (missed.items.length >= LIMIT) {
            // A long time away: start again from the latest page instead of stitching a huge gap.
            const fresh = await hubApi.messages(channel.id, { limit: 50 });
            setPage({ items: fresh.items, hasMore: fresh.hasMore });
          } else if (missed.items.length) {
            setPage((cur) => (cur ? { ...cur, items: [...cur.items, ...missed.items.filter((m) => !cur.items.some((x) => x.id === m.id))] } : cur));
          }
          if (missed.items.length && document.visibilityState === 'visible') markRead(missed.lastSeq);
        } catch {
          /* still offline: the next reconnect tries again */
        }
      })();
    });
  }, [channel.id, markRead]);

  // Live updates for this channel.
  useEffect(() => {
    const offs = [
      onRealtime<ChatMessageRow>('chat:message', (m) => {
        if (m.channelId !== channel.id) return;
        setPage((p) => (p && !p.items.some((x) => x.id === m.id) ? { ...p, items: [...p.items, m] } : p));
        setTyping((t) => {
          if (!m.senderUserId || !t[m.senderUserId]) return t;
          const n = { ...t };
          delete n[m.senderUserId];
          return n;
        });
        if (document.visibilityState === 'visible') markRead(m.seq);
      }),
      onRealtime<ChatMessageRow>('chat:message:updated', (m) => m.channelId === channel.id && setPage((p) => (p ? { ...p, items: p.items.map((x) => (x.id === m.id ? { ...x, body: m.body, editedAt: m.editedAt, mentions: m.mentions } : x)) } : p))),
      onRealtime<{ id: string; channelId: string }>('chat:message:deleted', (d) => d.channelId === channel.id && setPage((p) => (p ? { ...p, items: p.items.map((x) => (x.id === d.id ? { ...x, deleted: true, body: null, attachments: [] } : x)) } : p))),
      onRealtime<{ channelId: string; userId: string; name: string; on: boolean }>('chat:typing', (t) => {
        if (t.channelId !== channel.id || t.userId === myUserId) return;
        setTyping((s) => {
          const n = { ...s };
          if (t.on) n[t.userId] = { name: t.name, at: Date.now() };
          else delete n[t.userId];
          return n;
        });
      }),
    ];
    const sweep = setInterval(() => setTyping((s) => Object.fromEntries(Object.entries(s).filter(([, v]) => Date.now() - v.at < 6000))), 2000);
    return () => {
      offs.forEach((o) => o());
      clearInterval(sweep);
    };
  }, [channel.id, myUserId, markRead]);

  // Messages that arrived while the tab was hidden were not marked read (above). When the user
  // comes back to the tab (or the window regains focus), mark the open channel read up to the
  // newest message so its unread badge doesn't stay stuck.
  const channelRef = useRef(channel);
  channelRef.current = channel;
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState !== 'visible') return;
      const c = channelRef.current;
      const items = pageRef.current?.items ?? [];
      const newest = Math.max(c.lastSeq, items.length ? items[items.length - 1]!.seq : 0);
      if (newest > c.lastReadSeq || c.unread > 0) markRead(newest);
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => {
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('focus', onBack);
    };
  }, [markRead]);

  // Scroll: stick to the bottom for new messages; keep position when older pages load.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !page) return;
    if (jumpTo.current !== null) {
      const seq = jumpTo.current;
      jumpTo.current = null;
      history.replaceState(history.state, '', location.pathname + location.search); // don't jump again on remount
      const target = el.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
      if (target) {
        target.scrollIntoView({ block: 'center' });
        setFlash(seq);
      } else {
        el.scrollTop = el.scrollHeight;
        stick.current = true;
        toast('That message is no longer available — showing the latest messages');
      }
    } else if (restore.current !== null) {
      el.scrollTop = el.scrollHeight - restore.current;
      restore.current = null;
    } else if (stick.current) el.scrollTop = el.scrollHeight;
  }, [page]);

  async function loadOlder() {
    if (!page?.hasMore || loadingOlder || !page.items.length) return;
    setLoadingOlder(true);
    try {
      const el = scroller.current;
      const older = await hubApi.messages(channel.id, { beforeSeq: page.items[0]!.seq, limit: 50 });
      restore.current = el ? el.scrollHeight - el.scrollTop : null;
      setPage((p) => (p ? { items: [...older.items.filter((o) => !p.items.some((x) => x.id === o.id)), ...p.items], hasMore: older.hasMore } : p));
    } catch (e) {
      toastError(e);
    } finally {
      setLoadingOlder(false);
    }
  }

  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 320);
    if (el.scrollTop < 40) void loadOlder();
  }

  function toLatest() {
    const el = scroller.current;
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  /** Wrap the selection in the composer with a markdown token (**bold**, _italic_, `code`). */
  function wrap(token: string) {
    const ta = composer.current;
    if (!ta) return;
    const { selectionStart: s, selectionEnd: e } = ta;
    const sel = draft.slice(s, e) || (token === '`' ? 'code' : 'text');
    const next = `${draft.slice(0, s)}${token}${sel}${token}${draft.slice(e)}`;
    setDraftValue(next);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(s + token.length, s + token.length + sel.length);
    });
  }

  function insertEmoji(em: string) {
    const ta = composer.current;
    const s = ta?.selectionStart ?? draft.length;
    const e = ta?.selectionEnd ?? draft.length;
    setDraftValue(`${draft.slice(0, s)}${em}${draft.slice(e)}`);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      ta?.focus();
      ta?.setSelectionRange(s + em.length, s + em.length);
    });
  }

  function setDraftValue(v: string) {
    setDraft(v);
    writeDraft(channel.id, v);
    const at = /(^|\s)@([\w.]{0,20})$/.exec(v);
    setMentionQ(at ? at[2]! : null);
    const now = Date.now();
    if (v && now - lastTyping.current > 3000) {
      lastTyping.current = now;
      emitRealtime('chat:typing', { channelId: channel.id, on: true });
    }
    clearTimeout(typingOff.current);
    typingOff.current = setTimeout(() => {
      lastTyping.current = 0;
      emitRealtime('chat:typing', { channelId: channel.id, on: false });
    }, 4000);
  }

  function pickMention(name: string) {
    setDraftValue(draft.replace(/@([\w.]{0,20})$/, `@${name} `));
    setMentionQ(null);
    composer.current?.focus();
  }

  function addFiles(list: FileList | null) {
    if (!list) return;
    const picked = [...list];
    const tooBig = picked.find((f) => f.size > MAX_FILE_BYTES);
    if (tooBig) toastError(new Error(`${tooBig.name} is larger than 25 MB`));
    setFiles((f) => [...f, ...picked.filter((x) => x.size <= MAX_FILE_BYTES)].slice(0, MAX_FILES));
  }

  async function send() {
    const body = draft.trim();
    if ((!body && !files.length) || sending || !channel.canPost) return;
    setSending(true);
    try {
      const attachments = [];
      for (const f of files) {
        const up = await uploadFile(f, 'chat');
        attachments.push({ fileId: up.id, name: up.filename, mime: up.mime, size: up.size });
      }
      const payload: ChatSendBody = { body, clientMsgId: newClientId(), attachments, replyToId: replyTo?.id ?? null };
      const msg = await sendMessage(channel.id, payload);
      stick.current = true;
      setPage((p) => (p && !p.items.some((x) => x.id === msg.id) ? { ...p, items: [...p.items, msg] } : p));
      setDraftValue('');
      setFiles([]);
      setReplyTo(null);
      clearTimeout(typingOff.current);
      emitRealtime('chat:typing', { channelId: channel.id, on: false });
    } catch (e) {
      toastError(e);
    } finally {
      setSending(false);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    try {
      const m = await hubApi.editMessage(editing.id, editing.body);
      setPage((p) => (p ? { ...p, items: p.items.map((x) => (x.id === m.id ? { ...x, body: m.body, editedAt: m.editedAt } : x)) } : p));
      setEditing(null);
    } catch (e) {
      toastError(e);
    }
  }

  const mute = useAction(() => hubApi.mute(channel.id, !channel.muted), { success: channel.muted ? 'Notifications on' : 'Channel muted', invalidate: [hubKeys.channels] });
  async function confirmAction() {
    if (!confirm) return;
    try {
      if (confirm.kind === 'leave') {
        await hubApi.leaveChannel(channel.id);
        toast(`You left ${channel.label}`);
        await qc.invalidateQueries({ queryKey: hubKeys.channels });
        onLeft();
      } else if (confirm.kind === 'archive') {
        await hubApi.archiveChannel(channel.id, true);
        toast(`${channel.label} archived · find it under Archived`);
        await qc.invalidateQueries({ queryKey: hubKeys.channels });
      } else if (confirm.kind === 'unarchive') {
        await hubApi.archiveChannel(channel.id, false);
        toast(`${channel.label} is back · members can post again`);
        await qc.invalidateQueries({ queryKey: hubKeys.channels });
      } else if (confirm.id) {
        await hubApi.deleteMessage(confirm.id);
        setPage((p) => (p ? { ...p, items: p.items.map((x) => (x.id === confirm.id ? { ...x, deleted: true, body: null, attachments: [] } : x)) } : p));
      }
    } catch (e) {
      toastError(e);
    }
    setConfirm(null);
  }

  const now = Date.now();
  const flags = (m: ChatMessageRow) => {
    const mine = !!m.senderUserId && m.senderUserId === myUserId;
    return {
      mine,
      canEdit: mine && m.kind === 'USER' && !m.deleted && now - new Date(m.createdAt).getTime() <= CHAT_EDIT_WINDOW_MIN * 60_000,
      canDelete: !m.deleted && m.kind === 'USER' && (mine || channel.canManage),
    };
  };
  // Same sender, same day, within 5 minutes, no "New messages" line between → stacked under one header.
  const grouped = (i: number) => {
    const items = page?.items ?? [];
    const m = items[i];
    const prev = items[i - 1];
    if (!m || !prev || prev.kind !== 'USER' || m.kind !== 'USER' || prev.senderUserId !== m.senderUserId || m.replyTo) return false;
    if (istKey(prev.createdAt) !== istKey(m.createdAt)) return false;
    if (divider > 0 && m.seq > divider && prev.seq <= divider && m.senderUserId !== myUserId) return false;
    return new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < GROUP_MS;
  };
  const typers = Object.values(typing).map((t) => t.name);
  const suggestions = mentionQ !== null ? (members.data ?? []).filter((p) => p.userId !== myUserId && p.name.toLowerCase().includes(mentionQ.toLowerCase())).slice(0, 6) : [];
  const channelByName = (name: string) => channels.find((c) => c.name.toLowerCase() === name.toLowerCase());
  const meta = dm ? channel.topic : [channel.topic, `${channel.memberCount} member${channel.memberCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ');

  return (
    <section className="wp-chat-main" aria-label={channel.label}>
      <header className="wp-chat-head">
        <ChannelGlyph c={channel} size="lg" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="wp-chat-title">{channel.label}</div>
          {meta && <div className="wp-chat-meta">{meta}</div>}
        </div>
        {!dm && !!members.data?.length && (
          <button className="wp-head-people" onClick={() => setPanel('members')} title="Members">
            <span className="wp-stack" aria-hidden="true">
              {members.data.slice(0, 4).map((p) => (
                <PersonFace key={p.userId} className="wp-stack-av" name={p.name} initials={p.initials} photoFileId={p.photoFileId} />
              ))}
              {members.data.length > 4 && <span className="wp-stack-av more">+{members.data.length - 4}</span>}
            </span>
            <span className="wp-online">
              <i />
              <OnlineCount members={members.data} /> online
            </span>
          </button>
        )}
        <div className="wp-call-btns">
          {(['AUDIO', 'VIDEO', 'SCREEN'] as const).map((k) => (
            <button
              key={k}
              className={`wp-call-btn k-${k.toLowerCase()}`}
              disabled={!channel.canPost || !callsEnabled || channel.canStartCall === false}
              title={!callsEnabled ? CALLS_NOT_SET_UP : !channel.canPost ? (channel.postingNote ?? undefined) : channel.canStartCall === false ? 'Only HR/Admin can start a call in a company-wide channel' : undefined}
              onClick={() => onStartCall(k)}
            >
              <Icon name={CALL_ICON[k]} size={15} />
              <span>{k === 'AUDIO' ? 'Audio' : k === 'VIDEO' ? 'Video' : 'Share screen'}</span>
            </button>
          ))}
        </div>
        <div className="wp-menu-anchor">
          <button className="db-icon-btn" aria-haspopup="menu" aria-expanded={menu} aria-label="More" onClick={() => setMenu((v) => !v)}>
            <Icon name="more" size={18} />
          </button>
          {menu && (
            <div className="menu pmenu" role="menu" onMouseLeave={() => setMenu(false)}>
              {!dm && <MenuItem icon="users" label="Members" onClick={() => { setPanel('members'); setMenu(false); }} />}
              <MenuItem icon="search" label="Search" onClick={() => { setPanel('search'); setMenu(false); }} />
              <MenuItem icon="bell" label={channel.muted ? 'Unmute' : 'Mute'} onClick={() => { mute.mutate(undefined); setMenu(false); }} />
              {!dm && !channel.managed && <MenuItem icon="logout" label="Leave" onClick={() => { setConfirm({ kind: 'leave' }); setMenu(false); }} />}
              {channel.canArchive && !channel.archived && <MenuItem icon="archive" label="Archive" onClick={() => { setConfirm({ kind: 'archive' }); setMenu(false); }} />}
              {channel.canArchive && channel.archived && <MenuItem icon="archive" label="Unarchive" onClick={() => { setConfirm({ kind: 'unarchive' }); setMenu(false); }} />}
            </div>
          )}
        </div>
      </header>
      {channel.archived && (
        <div className="wp-archived-banner" role="status">
          <span>This channel is archived. You can read the history; nobody can post.</span>
          {channel.canArchive && <button className="btn btn-secondary btn-sm" onClick={() => setConfirm({ kind: 'unarchive' })}>Unarchive</button>}
        </div>
      )}
      {channel.liveCall && (
        <div className="wp-live-banner">
          <span>A {channel.liveCall.kind === 'AUDIO' ? 'call' : channel.liveCall.kind === 'SCREEN' ? 'screen share' : 'video call'} is in progress</span>
          <button className="btn btn-primary btn-sm" onClick={() => onStartCall(channel.liveCall!.kind as 'AUDIO' | 'VIDEO' | 'SCREEN')}>Join</button>
        </div>
      )}
      <div className="wp-chat-scroll" ref={scroller} onScroll={onScroll} aria-live="polite">
        {error ? <ErrorBlock error={error} /> : !page ? <Loading /> : (
          <>
            {page.hasMore && <div className="wp-chat-older">{loadingOlder ? 'Loading earlier messages…' : <button className="btn btn-ghost btn-sm" onClick={() => void loadOlder()}>Load earlier messages</button>}</div>}
            {!page.items.length && <Empty>No messages yet. Say hello!</Empty>}
            {page.items.map((m, i) => {
              const prev = page.items[i - 1];
              const newDay = !prev || istKey(prev.createdAt) !== istKey(m.createdAt);
              const showDivider = divider > 0 && m.seq > divider && (!prev || prev.seq <= divider) && m.senderUserId !== myUserId;
              const f = flags(m);
              return (
                <Fragment key={m.id}>
                  {newDay && <div className="wp-day-sep"><span>{dayHeading(m.createdAt)}</span></div>}
                  {showDivider && <div className="wp-new-sep"><span>New messages</span></div>}
                  {m.kind !== 'USER' ? (
                    <div className="wp-sys-msg" data-seq={m.seq}>
                      <span>
                        {m.kind === 'CALL_SUMMARY' && <Icon name="phone" size={12} />}
                        {m.body} · {m.t}
                      </span>
                    </div>
                  ) : (
                    <div className={`wp-msg${f.mine ? ' is-mine' : ''}${grouped(i) ? ' is-grouped' : ''}${m.mentions.includes(myUserId) ? ' is-mention' : ''}${flash === m.seq ? ' is-linked' : ''}`} data-seq={m.seq}>
                      {grouped(i) ? <span className="wp-msg-avatar ghost" aria-hidden /> : <PersonFace className="wp-msg-avatar" name={m.who} initials={m.init} photoFileId={m.photoFileId} />}
                      <div className="wp-msg-body">
                        {!grouped(i) && <div className="wp-msg-head"><strong>{m.who}</strong> <span className="muted">{m.t}</span>{m.editedAt && !m.deleted && <span className="muted"> · edited</span>}</div>}
                        {grouped(i) && m.editedAt && !m.deleted && <div className="wp-msg-head"><span className="muted">edited</span></div>}
                        {m.replyTo && <div className="wp-reply-quote"><Icon name="reply" size={12} /> <strong>{m.replyTo.who}</strong> {m.replyTo.body ?? 'Message deleted'}</div>}
                        {editing?.id === m.id ? (
                          <div className="wp-edit">
                            <textarea className="input" value={editing.body} onChange={(e) => setEditing({ id: m.id, body: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void saveEdit(); } if (e.key === 'Escape') setEditing(null); }} rows={2} autoFocus />
                            <div className="row" style={{ gap: 6 }}><button className="btn btn-primary btn-sm" onClick={() => void saveEdit()}>Save</button><button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button></div>
                          </div>
                        ) : m.deleted ? (
                          <div className="muted wp-deleted">Message deleted</div>
                        ) : (
                          <div className="wp-msg-text">{renderBody(m.body ?? '', (name) => { const c = channelByName(name); if (c) onOpenChannel(c.id); })}</div>
                        )}
                        {!m.deleted && m.attachments.length > 0 && (
                          <div className="wp-attachments">
                            {m.attachments.map((a) =>
                              a.mime.startsWith('image/') ? (
                                <a key={a.fileId} href={fileUrl(a.fileId)} target="_blank" rel="noreferrer"><img src={fileUrl(a.fileId)} alt={a.name} className="wp-thumb" /></a>
                              ) : (
                                <a key={a.fileId} className="wp-chip" href={fileUrl(a.fileId)} target="_blank" rel="noreferrer">
                                  <span className="wp-chip-ic" aria-hidden="true"><Icon name="fileText" size={14} /></span>
                                  <span className="wp-chip-name">{a.name}</span>
                                  <span className="muted">{Math.max(1, Math.round(a.size / 1024))} KB</span>
                                </a>
                              ),
                            )}
                          </div>
                        )}
                      </div>
                      {!m.deleted && editing?.id !== m.id && (
                        <div className="wp-msg-actions">
                          {channel.canPost && <button className="wp-act" title="Reply" aria-label="Reply" onClick={() => { setReplyTo(m); composer.current?.focus(); }}><Icon name="reply" size={14} /><span>Reply</span></button>}
                          {f.canEdit && <button className="wp-act" title="Edit" aria-label="Edit" onClick={() => setEditing({ id: m.id, body: m.body ?? '' })}><Icon name="pen" size={14} /><span>Edit</span></button>}
                          {f.canDelete && <button className="wp-act danger" title="Delete" aria-label="Delete" onClick={() => setConfirm({ kind: 'delete', id: m.id })}><Icon name="xCircle" size={14} /><span>Delete</span></button>}
                          <button className="wp-act" title="Copy link" aria-label="Copy link" onClick={() => { void navigator.clipboard?.writeText(`${location.origin}/chat?c=${channel.id}#m${m.seq}`); toast('Link copied'); }}><Icon name="link" size={14} /><span>Copy link</span></button>
                        </div>
                      )}
                    </div>
                  )}
                </Fragment>
              );
            })}
          </>
        )}
      </div>
      {away && (
        <button className="wp-jump" onClick={toLatest}>
          <Icon name="arrowDown" size={14} />
          Jump to latest
        </button>
      )}
      <div className="wp-typing" aria-live="polite">
        {typers.length > 0 && (
          <>
            <span className="wp-typing-dots" aria-hidden="true"><i /><i /><i /></span>
            {`${typers.slice(0, 2).join(' and ')}${typers.length > 2 ? ' and others' : ''} ${typers.length === 1 ? 'is' : 'are'} typing…`}
          </>
        )}
      </div>
      {channel.canPost ? (
        <div className="wp-composer-box">
          {replyTo && (
            <div className="wp-reply-bar">
              <Icon name="reply" size={14} />
              <span>Replying to <strong>{replyTo.who}</strong>: {(replyTo.body ?? '').slice(0, 80)}</span>
              <button className="db-icon-btn" onClick={() => setReplyTo(null)} aria-label="Cancel reply"><Icon name="xCircle" size={14} /></button>
            </div>
          )}
          {files.length > 0 && (
            <div className="wp-attachments">
              {files.map((f, i) => (
                <span key={`${f.name}-${i}`} className="wp-chip">
                  <span className="wp-chip-ic" aria-hidden="true"><Icon name="paperclip" size={13} /></span>
                  <span className="wp-chip-name">{f.name}</span>
                  <button className="wp-link-plain" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}>×</button>
                </span>
              ))}
            </div>
          )}
          {suggestions.length > 0 && (
            <div className="wp-mentions" role="listbox" aria-label="Mention someone">
              {suggestions.map((p) => <button key={p.userId} role="option" aria-selected={false} onClick={() => pickMention(p.name)}><span className="wp-msg-avatar">{p.initials}</span>{p.name}<span className="muted">{p.title ?? ''}</span></button>)}
            </div>
          )}
          {emojiOpen && (
            <div className="wp-emoji-pop" role="dialog" aria-label="Insert emoji" onMouseLeave={() => setEmojiOpen(false)}>
              {EMOJI.map((em) => (
                <button key={em} type="button" onClick={() => insertEmoji(em)} aria-label={`Insert ${em}`}>{em}</button>
              ))}
            </div>
          )}
          <div className="wp-composer-row">
            <div className="wp-composer-field">
              <div className="wp-fmt" role="toolbar" aria-label="Formatting">
                <button type="button" onClick={() => wrap('**')} title="Bold" aria-label="Bold"><strong>B</strong></button>
                <button type="button" onClick={() => wrap('_')} title="Italic" aria-label="Italic"><em>I</em></button>
                <button type="button" onClick={() => wrap('`')} title="Code" aria-label="Code"><Icon name="code" size={14} /></button>
                <span className="wp-fmt-sep" aria-hidden="true" />
                <button type="button" onClick={() => fileInput.current?.click()} aria-label="Attach files" title="Attach files (up to 10, 25 MB each)"><Icon name="paperclip" size={15} /></button>
                <button type="button" className={emojiOpen ? 'on' : undefined} onClick={() => setEmojiOpen((v) => !v)} aria-label="Emoji" aria-expanded={emojiOpen} title="Emoji"><Icon name="smile" size={15} /></button>
                <button type="button" onClick={() => { setDraftValue(`${draft}${draft && !draft.endsWith(' ') ? ' ' : ''}@`); composer.current?.focus(); }} aria-label="Mention someone" title="Mention someone"><strong>@</strong></button>
                <span className="wp-fmt-hint">Enter to send · Shift+Enter for a new line</span>
              </div>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            <textarea
              ref={composer}
              className="input"
              rows={1}
              placeholder="Message"
              aria-label={`Message ${channel.label}`}
              value={draft}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (suggestions.length && mentionQ !== null) pickMention(suggestions[0]!.name);
                  else void send();
                }
                if (e.key === 'Escape') setMentionQ(null);
              }}
              onPaste={(e) => e.clipboardData.files.length && addFiles(e.clipboardData.files)}
            />
            </div>
            <button className="wp-send" onClick={() => void send()} disabled={sending || (!draft.trim() && !files.length)} aria-label="Send" title="Send">
              <Icon name="send" size={17} />
              <span>{sending ? 'Sending…' : 'Send'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="wp-composer-box wp-readonly">{channel.postingNote ?? 'This channel is read-only'}</div>
      )}
      {panel === 'members' && <MembersModal channel={channel} me={me.name} onClose={() => setPanel(null)} />}
      {panel === 'search' && <SearchModal channel={channel} onClose={() => setPanel(null)} onOpen={(id) => { setPanel(null); onOpenChannel(id); }} />}
      {confirm && (
        <ConfirmDialog
          title={confirm.kind === 'leave' ? `Leave ${channel.label}?` : confirm.kind === 'archive' ? `Archive ${channel.label}?` : confirm.kind === 'unarchive' ? `Unarchive ${channel.label}?` : 'Delete this message?'}
          body={
            confirm.kind === 'leave'
              ? 'You can join public channels again from Browse.'
              : confirm.kind === 'archive'
                ? 'Members keep the history under “Archived” in the channel list; nobody can post until it is unarchived.'
                : confirm.kind === 'unarchive'
                  ? 'The channel goes back to the channel list and members can post again.'
                  : 'Everyone in the channel will see “Message deleted”.'
          }
          confirmLabel={confirm.kind === 'leave' ? 'Leave' : confirm.kind === 'archive' ? 'Archive' : confirm.kind === 'unarchive' ? 'Unarchive' : 'Delete'}
          danger={confirm.kind !== 'unarchive'}
          onConfirm={() => void confirmAction()}
          onClose={() => setConfirm(null)}
        />
      )}
    </section>
  );
}

/** Socket `chat:send` with an ack; falls back to REST (idempotent on clientMsgId). */
async function sendMessage(channelId: string, body: ChatSendBody): Promise<ChatMessageRow> {
  const s = getSocket();
  if (s?.connected) {
    const res = await new Promise<{ ok: boolean; message?: ChatMessageRow; error?: string } | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 6000);
      s.emit('chat:send', { ...body, channelId }, (r: { ok: boolean; message?: ChatMessageRow; error?: string }) => {
        clearTimeout(timer);
        resolve(r);
      });
    });
    if (res?.ok && res.message) return res.message;
    if (res && !res.ok) throw new Error(res.error ?? 'Message not sent');
  }
  return hubApi.send(channelId, body);
}

function MembersModal({ channel, onClose }: { channel: ChatChannelRow; me: string; onClose: () => void }) {
  const qc = useQueryClient();
  const members = useQuery({ queryKey: hubKeys.members(channel.id), queryFn: () => hubApi.members(channel.id) });
  const people = useQuery({ queryKey: hubKeys.people, queryFn: hubApi.people, enabled: channel.canManage });
  const [add, setAdd] = useState<string[]>([]);
  const inv = [hubKeys.members(channel.id), hubKeys.channels];
  const addAct = useAction((ids: string[]) => hubApi.addMembers(channel.id, ids), { success: 'Members added', invalidate: inv, onSuccess: () => setAdd([]) });
  const removeAct = useAction((userId: string) => hubApi.removeMember(channel.id, userId), { success: 'Member removed', invalidate: inv });
  const current = new Set((members.data ?? []).map((m) => m.userId));
  const options = (people.data ?? []).filter((p) => !current.has(p.userId)).map((p) => ({ value: p.userId, label: p.name }));
  return (
    <Modal title={<><span className="wp-modal-ic" aria-hidden="true"><Icon name="users" size={17} /></span><span>{`Members · ${channel.label}`}</span></>} onClose={onClose} actions={<button className="btn btn-secondary" onClick={onClose}>Close</button>}>
      {members.isLoading ? <Loading /> : (
        <div className="wp-member-list wp-pick-list">
          {(members.data ?? []).map((m) => (
            <div key={m.userId} className="wp-pick person">
              <span className={`wp-rail-ic dm ${m.photoFileId ? 'has-photo' : toneOf(m.name)}`} aria-hidden="true">{m.photoFileId ? <img src={fileUrl(m.photoFileId)} alt="" loading="lazy" /> : initialsOf(m.name)}<ChatPresence userId={m.userId} online={m.online} /></span>
              <span className="wp-pick-main">
                <strong>{m.name}</strong>
                <span className="muted">{m.title ?? ''}</span>
              </span>
              <span className="row" style={{ gap: 6 }}>
                {m.role === 'OWNER' && <span className="tag tag-outline">Owner</span>}
                {m.managed && <span className="tag tag-neutral" title="Member through their department or project">Team</span>}
                {channel.canManage && !m.managed && m.role !== 'OWNER' && <button className="btn btn-danger btn-sm" onClick={() => removeAct.mutate(m.userId)}>Remove</button>}
              </span>
            </div>
          ))}
        </div>
      )}
      {channel.canManage && (
        <div className="field wp-add-people">
          <label>Add people</label>
          <MultiSelect options={options} value={add} onChange={setAdd} />
          <button className="btn btn-primary btn-sm" style={{ marginTop: 8, alignSelf: 'flex-start' }} disabled={!add.length || addAct.isPending} onClick={() => addAct.mutate(add)}><Icon name="userPlus" size={14} />Add</button>
        </div>
      )}
      {void qc}
    </Modal>
  );
}

function SearchModal({ channel, onClose, onOpen }: { channel: ChatChannelRow; onClose: () => void; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'here' | 'all'>('here');
  const [term, setTerm] = useState('');
  const res = useQuery({ queryKey: ['workplace', 'chat', 'search', term, scope, channel.id], queryFn: () => hubApi.search(term, scope === 'here' ? channel.id : undefined), enabled: term.length >= 2 });
  return (
    <Modal title={<><span className="wp-modal-ic" aria-hidden="true"><Icon name="search" size={17} /></span><span>Search messages</span></>} onClose={onClose} wide actions={<button className="btn btn-secondary" onClick={onClose}>Close</button>}>
      <form className="wp-search-bar" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); }}>
        <label className="wp-modal-search">
          <Icon name="search" size={15} />
          <input autoFocus placeholder="Search text" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search text" />
        </label>
        <select className="input" style={{ maxWidth: 200 }} value={scope} onChange={(e) => setScope(e.target.value as 'here' | 'all')} aria-label="Where">
          <option value="here">In {channel.label}</option>
          <option value="all">All my channels</option>
        </select>
        <button className="btn btn-primary" type="submit" disabled={q.trim().length < 2}><Icon name="search" size={15} />Search</button>
      </form>
      <div className="wp-pick-list" style={{ marginTop: 4 }}>
        {term.length < 2 ? <div className="wp-modal-note"><Icon name="search" size={14} />Type at least 2 characters.</div> : res.isLoading ? <Loading /> : res.error ? <ErrorBlock error={res.error} /> : !res.data?.length ? <Empty>No messages match “{term}”.</Empty> : (
          res.data.map((h) => (
            <button key={h.messageId} className="wp-search-hit" onClick={() => onOpen(h.channelId)}>
              <span className="wp-hit-meta"><span className="wp-hit-chan"><Icon name="chat" size={11} />{bareName(h.channelLabel)}</span>{h.date} {h.t}</span>
              <span><strong>{h.who}</strong> {h.body}</span>
            </button>
          ))
        )}
      </div>
    </Modal>
  );
}

function BrowseModal({ canCreate, onClose, onOpen }: { canCreate: boolean; onClose: () => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [tab, setTab] = useState<'browse' | 'create'>('browse');
  const rows = useQuery({ queryKey: hubKeys.browse, queryFn: hubApi.browse });
  const people = useQuery({ queryKey: hubKeys.people, queryFn: hubApi.people, enabled: tab === 'create' });
  const lk = useLookups(['departments', 'projects']);
  const [form, setForm] = useState({ name: '', topic: '', kind: 'PUBLIC' as 'PUBLIC' | 'PRIVATE', link: '' as '' | 'DEPARTMENT' | 'PROJECT', linkedId: '', members: [] as string[] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function join(id: string) {
    try {
      await hubApi.joinChannel(id);
      await qc.invalidateQueries({ queryKey: hubKeys.chat });
      onOpen(id);
    } catch (e) {
      toastError(e);
    }
  }

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      const c = await hubApi.createChannel({ name: form.name.trim().toLowerCase(), topic: form.topic || null, kind: form.kind, memberUserIds: form.members, linkedType: form.link || null, linkedId: form.link ? form.linkedId || null : null });
      toast(`${c.label} created`);
      await qc.invalidateQueries({ queryKey: hubKeys.chat });
      onOpen(c.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={<><span className="wp-modal-ic" aria-hidden="true"><Icon name="layers" size={18} /></span><span>Channels</span></>}
      onClose={onClose}
      wide
      actions={tab === 'create' ? <><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || form.name.trim().length < 2 || (!!form.link && !form.linkedId)} onClick={() => void create()}><Icon name="plus" size={15} />{busy ? 'Creating…' : 'Create channel'}</button></> : <button className="btn btn-secondary" onClick={onClose}>Close</button>}
    >
      <div className="ptabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'browse'} className={`ptab${tab === 'browse' ? ' on' : ''}`} onClick={() => setTab('browse')}><Icon name="search" size={14} /><span>Browse</span></button>
        {canCreate && <button type="button" role="tab" aria-selected={tab === 'create'} className={`ptab${tab === 'create' ? ' on' : ''}`} onClick={() => setTab('create')}><Icon name="plus" size={14} /><span>Create</span></button>}
      </div>
      {tab === 'browse' ? (
        rows.isLoading ? <Loading /> : (
          <div className="wp-pick-list">
            {(rows.data ?? []).map((c) => (
              <div key={c.id} className={`wp-pick${c.joined ? ' joined' : ''}`}>
                <span className={`wp-rail-ic${c.kind === 'PRIVATE' ? ' private' : ''}`} aria-hidden="true"><Icon name={channelIcon({ kind: c.kind, linkedType: null })} size={15} /></span>
                <span className="wp-pick-main">
                  <strong>{c.label}</strong>
                  <span className="muted">{c.topic ?? ''}</span>
                </span>
                <span className="wp-pick-count"><Icon name="users" size={12} />{c.memberCount} members</span>
                {c.joined ? <button className="btn btn-secondary btn-sm" onClick={() => onOpen(c.id)}>Open<Icon name="arrowRight" size={13} /></button> : <button className="btn btn-primary btn-sm" onClick={() => void join(c.id)}><Icon name="plus" size={13} />Join</button>}
              </div>
            ))}
            {!canCreate && <div className="wp-modal-note"><Icon name="shield" size={14} />Leads, managers, HR and Admin can create channels.</div>}
          </div>
        )
      ) : (
        <div className="form-grid" style={{ marginTop: 10 }}>
          <div className="field"><label htmlFor="ch-name">Name</label><input id="ch-name" className="input" placeholder="e.g. kestrel-app" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} /></div>
          <div className="field"><label htmlFor="ch-kind">Visibility</label><select id="ch-kind" className="input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as 'PUBLIC' | 'PRIVATE' })}><option value="PUBLIC">Public — anyone can join</option><option value="PRIVATE">Private — invite only</option></select></div>
          <div className="field span-2"><label htmlFor="ch-topic">Topic</label><input id="ch-topic" className="input" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} /></div>
          <div className="field"><label htmlFor="ch-link">Members follow</label><select id="ch-link" className="input" value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value as '' | 'DEPARTMENT' | 'PROJECT', linkedId: '' })}><option value="">Nobody — invite people</option><option value="DEPARTMENT">A department</option><option value="PROJECT">A project</option></select></div>
          {form.link && (
            <div className="field"><label htmlFor="ch-ref">{form.link === 'DEPARTMENT' ? 'Department' : 'Project'}</label><select id="ch-ref" className="input" value={form.linkedId} onChange={(e) => setForm({ ...form, linkedId: e.target.value })}><option value="">Select…</option>{opts(lk.data, form.link === 'DEPARTMENT' ? 'departments' : 'projects').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></div>
          )}
          <div className="field span-2"><label>Invite people</label><MultiSelect options={(people.data ?? []).map((p: ChatPerson) => ({ value: p.userId, label: p.name }))} value={form.members} onChange={(v) => setForm({ ...form, members: v })} /></div>
          {err && <div className="field-error span-2" role="alert">{err}</div>}
        </div>
      )}
    </Modal>
  );
}

function NewMessageModal({ myUserId, onClose, onOpen }: { myUserId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const { toastError } = useToast();
  const people = useQuery({ queryKey: hubKeys.people, queryFn: hubApi.people });
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const rows = (people.data ?? []).filter((p) => p.userId !== myUserId && p.name.toLowerCase().includes(q.toLowerCase()));
  async function start() {
    setBusy(true);
    try {
      const c = await hubApi.openDm(picked);
      await qc.invalidateQueries({ queryKey: hubKeys.channels });
      onOpen(c.id);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={<><span className="wp-modal-ic" aria-hidden="true"><Icon name="pen" size={17} /></span><span>New message</span></>}
      onClose={onClose}
      actions={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={!picked.length || busy} onClick={() => void start()}><Icon name="chat" size={15} />{picked.length > 1 ? 'Start group chat' : 'Start chat'}</button></>}
    >
      <label className="wp-modal-search">
        <Icon name="search" size={15} />
        <input placeholder="Search people" autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" />
      </label>
      {picked.length > 0 && (
        <div className="wp-picked">
          {picked.map((id) => {
            const p = people.data?.find((x) => x.userId === id);
            return (
              <span key={id} className="wp-picked-chip">
                <span className="wp-stack-av">{initialsOf(p?.name ?? '?')}</span>
                {p?.name}
                <button type="button" onClick={() => setPicked((x) => x.filter((y) => y !== id))} aria-label={`Remove ${p?.name ?? ''}`}>×</button>
              </span>
            );
          })}
        </div>
      )}
      <div className="wp-modal-note"><Icon name="users" size={14} />Up to 8 people.</div>
      <div className="wp-people-pick wp-pick-list">
        {people.isLoading ? <Loading /> : rows.map((p) => {
          const on = picked.includes(p.userId);
          return (
            <label key={p.userId} className={`wp-pick person${on ? ' on' : ''}`}>
              <input type="checkbox" className="sr-only" checked={on} disabled={!on && picked.length >= 8} onChange={() => setPicked((x) => (on ? x.filter((y) => y !== p.userId) : [...x, p.userId]))} />
              <span className={`wp-rail-ic dm ${toneOf(p.name)}`} aria-hidden="true">{initialsOf(p.name)}<ChatPresence userId={p.userId} online={p.online} /></span>
              <span className="wp-pick-main">
                <strong>{p.name}</strong>
                <span className="muted">{p.title ?? ''}</span>
              </span>
              <span className="wp-pick-check" aria-hidden="true">{on && <Icon name="checkCircle" size={18} />}</span>
            </label>
          );
        })}
      </div>
    </Modal>
  );
}
