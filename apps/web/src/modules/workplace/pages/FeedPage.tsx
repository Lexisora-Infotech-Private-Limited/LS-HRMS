import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { FEED_REACTION_EMOJI, FEED_REACTION_LABEL, FEED_REACTIONS, POLL_MAX_OPTIONS } from '@lexisora/shared';
import type { FEED_KINDS, FeedComment, FeedListResponse, FeedPoll, FeedPostView, FeedReaction, FeedSidebar } from '@lexisora/shared';
import { download } from '@/lib/api';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';
import { ConfirmDialog, Empty, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { ago, dayMonthTime, fromLocalInput, toLocalInput, withFileTokens, wpApi, wpKeys } from '../api';
import { htmlText, RichTextEditor, SafeHtml } from '../components/RichText';
import { EotmPhoto } from '../components/EotmPhoto';
import { ReviewPanel, ShareCard } from '../components/Contribute';
import '../workplace.css';

const PAGE = 10;
const TOOLS = ['B', 'I', 'H2', 'Link', 'Image', 'List'] as const;
const KINDS: { value: 'BLOG' | 'MILESTONE' | 'UPDATE' | 'POLL'; label: string }[] = [
  { value: 'BLOG', label: 'Blog' },
  { value: 'MILESTONE', label: 'Milestone' },
  { value: 'UPDATE', label: 'Update' },
  { value: 'POLL', label: 'Poll' },
];
type Kind = (typeof KINDS)[number]['value'];
type FeedPages = InfiniteData<FeedListResponse, number>;

/** Company feed (wireframe "Company feed", spec §3): composer, posts, likes, comments, sidebar. */
export default function FeedPage() {
  const can = useCan();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const focusId = params.get('post');
  const canPublish = can('feed.publish');
  const [kind, setKind] = useState<FilterKind>('ALL');
  // India has Employee of the Month only: no kudos filter (the API leaves kudos posts out too).
  const india = useMe().region !== 'GB';
  const filters = india ? FILTERS.filter((f) => f.value !== 'KUDOS') : FILTERS.filter((f) => !INDIA_ONLY.includes(f.value));

  const feed = useInfiniteQuery({
    queryKey: [...wpKeys.feed, 'list', kind],
    queryFn: ({ pageParam }) => wpApi.feed({ page: pageParam, pageSize: PAGE, ...(kind !== 'ALL' ? { kind } : {}) }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
  const posts = useMemo(() => feed.data?.pages.flatMap((p) => p.items) ?? [], [feed.data]);
  const focusLoaded = !!focusId && posts.some((p) => p.id === focusId);
  const focus = useQuery({ queryKey: [...wpKeys.feed, 'post', focusId], queryFn: () => wpApi.post(focusId!), enabled: !!focusId && !!feed.data && !focusLoaded, retry: false });

  // Live updates: new posts refetch; like/comment counters patch the cache in place.
  useEffect(() => onRealtime('feed:new', () => void qc.invalidateQueries({ queryKey: wpKeys.feed })), [qc]);
  useEffect(
    () =>
      onRealtime<{ postId: string; likeCount?: number; commentCount?: number }>('feed:like', (e) => patchPost(qc, e.postId, { likeCount: e.likeCount })),
    [qc],
  );
  useEffect(() => onRealtime<{ postId: string; commentCount?: number }>('feed:comment', (e) => patchPost(qc, e.postId, { commentCount: e.commentCount })), [qc]);
  useEffect(() => onRealtime<{ postId: string; reactions?: FeedPostView['reactions'] }>('feed:react', (e) => patchPost(qc, e.postId, { reactions: e.reactions })), [qc]);
  useEffect(() => onRealtime('feed:poll', () => void qc.invalidateQueries({ queryKey: [...wpKeys.feed, 'list'] })), [qc]);
  // Employee posts (India): a post was sent for review, taken back, approved or sent back — refresh
  // HR's queue + count and the author's "My posts" without a reload.
  useEffect(
    () =>
      onRealtime('feed:review', () => {
        void qc.invalidateQueries({ queryKey: [...wpKeys.feed, 'list'] });
        void qc.invalidateQueries({ queryKey: wpKeys.feedReview });
        void qc.invalidateQueries({ queryKey: wpKeys.feedMine });
      }),
    [qc],
  );

  // Deep link (?post=…): scroll the post into view once loaded.
  useEffect(() => {
    if (!focusId || !focusLoaded) return;
    const el = document.getElementById(`post-${focusId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focusId, focusLoaded]);

  // Infinite scroll sentinel.
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <div data-screen-label="Company feed" className="wp-feed fd">
      <div className="stack" style={{ gap: 16 }}>
        <section className="phero fd-hero">
          <svg className="phero-art" viewBox="0 0 220 180" aria-hidden="true">
            <g fill="none" stroke="currentColor" strokeWidth="1.2">
              <circle cx="150" cy="70" r="38" />
              <circle cx="150" cy="70" r="66" />
              <circle cx="150" cy="70" r="94" strokeDasharray="3 6" />
            </g>
          </svg>
          <div className="phero-main">
            <span className="phero-ic" aria-hidden="true">
              <Icon name="feed" size={26} />
            </span>
            <div className="phero-text">
              <h2>Company feed</h2>
            </div>
          </div>
        </section>
        <div className="ptabs" role="tablist" aria-label="Filter the feed">
          {filters.map((f) => (
            <button key={f.value} type="button" role="tab" aria-selected={kind === f.value} className={`ptab${kind === f.value ? ' on' : ''}`} onClick={() => setKind(f.value)}>
              <Icon name={f.icon} size={15} />
              <span>{f.label}</span>
            </button>
          ))}
        </div>
        {canPublish && india && (
          <ReviewPanel count={feed.data?.pages[0]?.pendingReview ?? 0} autoOpen={params.get('tab') === 'review' || !!params.get('review')} focusId={params.get('review')} />
        )}
        {canPublish && <Composer drafts={feed.data?.pages[0]?.drafts ?? 0} />}
        {!canPublish && feed.data?.pages[0]?.canContribute && <ShareCard myOpen={feed.data.pages[0].myOpen ?? 0} openMineId={params.get('mine')} />}
        {feed.error && <ErrorBlock error={feed.error} retry={() => void feed.refetch()} />}
        {feed.isLoading && <Loading />}
        {/* A shared link to a post that was deleted or archived (or isn't visible to me): say so (L5). */}
        {focusId && !focusLoaded && focus.isError && (
          <div className="note row-between" role="status">
            <span>This post was removed or isn’t available any more.</span>
            <button className="wp-link" onClick={() => setParams({})}>
              Back to the feed
            </button>
          </div>
        )}
        {focusId && !focusLoaded && focus.data && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="row-between">
              <span className="eyebrow">Shared post</span>
              <button className="wp-link" onClick={() => setParams({})}>
                Back to the feed
              </button>
            </div>
            <PostCard p={focus.data} highlight />
          </div>
        )}
        {posts.map((p) => (
          <PostCard key={p.id} p={p} highlight={p.id === focusId} />
        ))}
        {feed.data && !posts.length && (kind === 'ALL' ? <Empty>Nothing on the feed yet{canPublish ? ' — write the first post above.' : '.'}</Empty> : <Empty>No {FILTERS.find((f) => f.value === kind)?.label.toLowerCase()} posts yet.</Empty>)}
        <div ref={sentinel} />
        {feed.hasNextPage && (
          <button className="btn btn-secondary" style={{ alignSelf: 'center' }} disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
            {feed.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        )}
      </div>
      <FeedSidebarPanel india={india} />
    </div>
  );
}

/** Patch one post in every cached feed list (each filter has its own list). */
function patchPost(qc: ReturnType<typeof useQueryClient>, postId: string, patch: Partial<Pick<FeedPostView, 'likeCount' | 'commentCount' | 'liked' | 'reactions' | 'myReactions' | 'poll'>>) {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  qc.setQueriesData<FeedPages>({ queryKey: [...wpKeys.feed, 'list'] }, (d) =>
    d ? { ...d, pages: d.pages.map((pg) => ({ ...pg, items: pg.items.map((p) => (p.id === postId ? { ...p, ...clean } : p)) })) } : d,
  );
}

type FilterKind = 'ALL' | (typeof FEED_KINDS)[number];
const FILTERS: { value: FilterKind; label: string; icon: IconName }[] = [
  { value: 'ALL', label: 'All', icon: 'layers' },
  { value: 'BLOG', label: 'Blog', icon: 'book' },
  { value: 'MILESTONE', label: 'Milestone', icon: 'flag' },
  { value: 'UPDATE', label: 'Update', icon: 'megaphone' },
  { value: 'EOTM', label: 'Employee of the month', icon: 'trophy' },
  { value: 'KUDOS', label: 'Kudos', icon: 'award' },
  { value: 'POLL', label: 'Poll', icon: 'checkCircle' },
  { value: 'WELCOME', label: 'Welcome', icon: 'userPlus' },
  { value: 'BIRTHDAY', label: 'Birthdays', icon: 'cake' },
  { value: 'ANNIVERSARY', label: 'Anniversaries', icon: 'award' },
];
/** Filters each region shows: India has no kudos; birthday / anniversary posts are India-only. */
const INDIA_ONLY: FilterKind[] = ['BIRTHDAY', 'ANNIVERSARY'];
/** Kind badge on a post: icon + colour family (k-*). */
const KIND_ICON: Record<string, IconName> = { BLOG: 'book', MILESTONE: 'flag', UPDATE: 'megaphone', EOTM: 'trophy', KUDOS: 'award', POLL: 'checkCircle', WELCOME: 'userPlus', BIRTHDAY: 'cake', ANNIVERSARY: 'award' };

/** Kudos badge emblem by badge name (Star Coder, Bug Hunter, Team Player, Rising Star; anything else gets a ribbon). */
function badgeStyle(name: string): { icon: IconName; cls: string } {
  const n = name.toLowerCase();
  if (n.includes('coder') || n.includes('code')) return { icon: 'code', cls: 'b-coder' };
  if (n.includes('bug')) return { icon: 'bug', cls: 'b-bug' };
  if (n.includes('team')) return { icon: 'users', cls: 'b-team' };
  if (n.includes('rising') || n.includes('star')) return { icon: 'rocket', cls: 'b-rising' };
  return { icon: 'award', cls: 'b-default' };
}

/** Birthday / work-anniversary post header: the person's photo, name, role and the occasion. */
function CelebrationBanner({ kind, c }: { kind: 'BIRTHDAY' | 'ANNIVERSARY'; c: NonNullable<FeedPostView['celebration']> }) {
  const bday = kind === 'BIRTHDAY';
  return (
    <div className={`fd-cel ${bday ? 'is-bday' : 'is-anniv'}`}>
      <span className="fd-cel-photo">
        <EotmPhoto name={c.name} photoFileId={c.photoFileId} size={76} medal={false} />
        <i className="fd-cel-emoji" aria-hidden="true">
          {bday ? '🎂' : '🎉'}
        </i>
      </span>
      <div className="fd-cel-main">
        <div className="fd-cel-kicker">{bday ? 'Happy birthday' : `${c.years ?? ''} year${c.years === 1 ? '' : 's'} with us`}</div>
        <div className="fd-cel-name">{c.name}</div>
        <div className="fd-welcome-chips">
          {c.designation && (
            <span>
              <Icon name="briefcase" size={12} />
              {c.designation}
            </span>
          )}
          {c.department && (
            <span>
              <Icon name="building" size={12} />
              {c.department}
            </span>
          )}
        </div>
      </div>
      {!bday && c.years != null && (
        <span className="fd-cel-years" aria-hidden="true">
          <b>{c.years}</b>
          <small>{c.years === 1 ? 'year' : 'years'}</small>
        </span>
      )}
    </div>
  );
}

/** Gold medal on a ribbon (Employee of the month). */
function Medal({ size = 64 }: { size?: number }) {
  return (
    <svg className="fd-medal" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="fdGold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset=".5" stopColor="#f59e0b" />
          <stop offset="1" stopColor="#b45309" />
        </linearGradient>
        <linearGradient id="fdRib" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2563eb" />
          <stop offset="1" stopColor="#1e3a8a" />
        </linearGradient>
      </defs>
      <path d="M18 2h10l6 20h-10z" fill="url(#fdRib)" />
      <path d="M46 2H36l-6 20h10z" fill="#dc2626" />
      <path d="M36 2h10l-2 6h-10z" fill="#b91c1c" opacity=".6" />
      <circle cx="32" cy="40" r="20" fill="url(#fdGold)" />
      <circle cx="32" cy="40" r="15" fill="none" stroke="#fff7d6" strokeWidth="1.5" opacity=".8" />
      <path d="m32 30 3 6.2 6.8 1-4.9 4.8 1.2 6.7L32 45.5l-6.1 3.2 1.2-6.7-4.9-4.8 6.8-1z" fill="#fff7d6" />
    </svg>
  );
}

// ── Sidebar ────────────────────────────────────────────────────────────────

/** India's Employee of the Month card: the latest winner, their certificate and the two before. */
function EotmSpotlight({ data }: { data: FeedSidebar | undefined }) {
  const { toastError } = useToast();
  const e = data?.eotm;
  const previous = data?.previousEotm ?? [];
  return (
    <section className={`eb-card${e ? '' : ' empty'}`} aria-label="Employee of the month">
      {/* ID-card artwork: pink sweep, cyan stripe, plum shade. */}
      <div className="eb-band" aria-hidden="true">
        <span className="eb-band-cyan" />
        <span className="eb-band-plum" />
      </div>
      <div className="eb-head">
        <Icon name="trophy" size={14} />
        <span>Employee of the month</span>
      </div>
      {e ? (
        <div className="eb-hero">
          <EotmPhoto name={e.name} photoFileId={e.photoFileId} size={104} />
          <div className="eb-month">{e.month}</div>
          <div className="eb-name">{e.name}</div>
          {e.designation && <div className="eb-role">{e.designation}</div>}
          <p className="eb-cite">“{e.citation}”</p>
        </div>
      ) : (
        <div className="eb-hero">
          <div className="db-muted">{data ? 'Not announced yet.' : '…'}</div>
        </div>
      )}
      {!!previous.length && (
        <div className="eb-prev">
          <div className="eb-prev-h">Previous winners</div>
          <ul>
            {previous.map((p) => (
              <li key={p.month}>
                <EotmPhoto name={p.name} photoFileId={p.photoFileId} size={34} medal={false} />
                <span className="eb-prev-name">{p.name}</span>
                <span className="eb-prev-month">{p.month}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {e && (
        <div className="eb-acts">
          {e.certificateId && (
            <button type="button" className="eb-btn is-primary" onClick={() => void download(wpApi.certificatePdfPath(e.certificateId!)).catch(toastError)}>
              <Icon name="download" size={14} />
              Certificate
            </button>
          )}
          <Link to="/kudos?tab=eotm" className="eb-btn">
            Hall of fame
            <Icon name="arrowRight" size={13} />
          </Link>
        </div>
      )}
    </section>
  );
}

/** UK sidebar: this month’s Employee of the Month (or the last one) and kudos given this week. */
function UkEotmAndKudos({ data, canGive }: { data: FeedSidebar | undefined; canGive: boolean }) {
  return (
    <>
      <section className={`fd-eotm-card${data?.eotm ? '' : ' empty'}`}>
        <div className="fd-side-h">
          <Icon name="trophy" size={16} />
          <span>Employee of the month</span>
        </div>
        {data?.eotm ? (
          <div className="fd-eotm-body">
            <Medal size={70} />
            <div>
              <div className="fd-eotm-month">{data.eotm.month}</div>
              <div className="fd-eotm-name">{data.eotm.name}</div>
            </div>
            <p className="fd-eotm-cite">{data.eotm.citation}</p>
          </div>
        ) : (
          <div className="fd-eotm-body">
            <div className="db-muted">{data ? 'Not announced yet this month.' : '…'}</div>
            {data?.lastEotm && (
              <div className="faint" style={{ fontSize: 12.5 }}>
                Last: {data.lastEotm.name} · {data.lastEotm.month}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="pcard fd-side-card">
        <div className="pcard-h">
          <IconTile name="award" size={30} />
          <h3>Kudos this week</h3>
        </div>
        {!!data?.kudosThisWeek.length && (
          <ul className="fd-kudos-list">
            {data.kudosThisWeek.map((k) => {
              const b = badgeStyle(k.text);
              return (
                <li key={k.id}>
                  <Link to="/kudos" className="fd-kudos-row">
                    <span className={`fd-emblem sm ${b.cls}`} aria-hidden="true">
                      <Icon name={b.icon} size={14} />
                    </span>
                    <span>{k.text}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {data && !data.kudosThisWeek.length && <div className="db-muted">No kudos yet this week.</div>}
        {canGive && (
          <Link to="/kudos?give=1" className="btn btn-soft db-wide">
            <Icon name="award" size={15} />
            Give kudos
          </Link>
        )}
      </section>
    </>
  );
}

function FeedSidebarPanel({ india }: { india: boolean }) {
  const can = useCan();
  const { data } = useQuery({ queryKey: wpKeys.feedSidebar, queryFn: wpApi.feedSidebar });
  const cel = useQuery({ queryKey: wpKeys.celebrations, queryFn: () => wpApi.celebrations(14) });
  const events = useQuery({ queryKey: [...wpKeys.events, 30], queryFn: () => wpApi.events(30) });
  const upcoming = (events.data ?? []).filter((e) => !e.cancelled).slice(0, 4);
  return (
    <aside className="stack wp-feed-side fd-side" style={{ gap: 16 }}>
      {india ? <EotmSpotlight data={data} /> : <UkEotmAndKudos data={data} canGive={can('kudos.give')} />}

      <section className="pcard fd-side-card db-party">
        <div className="pcard-h">
          <IconTile name="cake" size={30} />
          <h3>Birthdays &amp; anniversaries</h3>
        </div>
        {!!cel.data?.length && (
          <ul className="db-events">
            {cel.data.slice(0, 5).map((c) => (
              <li key={c.id} className="db-event">
                <span className={`db-event-ic k-${c.kind.toLowerCase()}`}>
                  <Icon name={c.kind === 'ANNIVERSARY' ? 'award' : c.kind === 'BIRTHDAY' ? 'cake' : 'calendar'} size={16} />
                </span>
                <span className="db-event-what">{c.what}</span>
                <span className="db-event-when">{c.when}</span>
              </li>
            ))}
          </ul>
        )}
        {cel.data && !cel.data.length && <div className="db-muted">None in the next two weeks.</div>}
      </section>

      <section className="pcard fd-side-card">
        <div className="pcard-h">
          <IconTile name="calendar" size={30} />
          <h3>Upcoming events</h3>
          <Link to="/notices?tab=events" className="db-pill-link end">
            See all
            <Icon name="arrowRight" size={13} />
          </Link>
        </div>
        {!!upcoming.length && (
          <ul className="fd-events">
            {upcoming.map((e) => (
              <li key={e.id}>
                <span className="fd-ev-ic" aria-hidden="true">
                  <Icon name="calendar" size={15} />
                </span>
                <span className="fd-ev-main">
                  <span className="fd-ev-title">{e.title}</span>
                  <span className="fd-ev-when">{e.when}{e.location ? ` · ${e.location}` : ''}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {events.data && !upcoming.length && <div className="db-muted">No events in the next 30 days.</div>}
      </section>
    </aside>
  );
}

// ── Composer ───────────────────────────────────────────────────────────────

type Draft = { id: string | null; title: string; kind: Kind; bodyHtml: string; pollOptions: string[]; pollClosesAt: string };
const EMPTY: Draft = { id: null, title: '', kind: 'BLOG', bodyHtml: '', pollOptions: ['', ''], pollClosesAt: '' };
/** Draft fields from a saved post (poll choices and closing time when it is a poll). */
const draftOf = (p: FeedPostView): Draft => ({
  id: p.id,
  title: p.title,
  kind: (p.kind as Kind) ?? 'BLOG',
  bodyHtml: withFileTokens(p.bodyHtml),
  pollOptions: p.poll?.options.length ? p.poll.options.map((o) => o.label) : ['', ''],
  pollClosesAt: p.poll?.closesAt ? toLocalInput(p.poll.closesAt) : '',
});

/** New post / draft editor (and edit-in-place for published posts when `editing` is set). */
function Composer({ drafts, editing, onDone }: { drafts: number; editing?: FeedPostView; onDone?: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [d, setD] = useState<Draft>(() => (editing ? draftOf(editing) : EMPTY));
  // Choices are locked once people have voted (votes point at them).
  const pollLocked = !!editing?.poll && editing.poll.totalVotes > 0;
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<'draft' | 'publish' | null>(null);
  const [menu, setMenu] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [autosaved, setAutosaved] = useState<string | null>(null);
  const draftList = useQuery({ queryKey: wpKeys.feedDrafts, queryFn: wpApi.feedDrafts, enabled: menu });
  const live = !!editing;
  // Bumped on every edit: a save only clears "dirty" if nothing was typed while it was in flight.
  const editRev = useRef(0);

  const set = (patch: Partial<Draft>) => {
    editRev.current += 1;
    setD((s) => ({ ...s, ...patch }));
    setDirty(true);
  };
  const empty = !d.title.trim() && !htmlText(d.bodyHtml);
  const poll = d.kind === 'POLL';
  const choices = d.pollOptions.map((x) => x.trim()).filter(Boolean);
  const payload = (action: 'draft' | 'publish') => ({
    title: d.title.trim(),
    kind: d.kind,
    bodyHtml: d.bodyHtml,
    coverFileId: null,
    action,
    ...(poll ? { pollOptions: choices, pollClosesAt: fromLocalInput(d.pollClosesAt) ?? null } : {}),
  });

  async function save(action: 'draft' | 'publish', silent = false) {
    if (!d.title.trim()) {
      if (!silent) toastError(new Error(poll ? 'Write the question first' : 'Add a title first'));
      return;
    }
    if (action === 'publish' && !poll && !htmlText(d.bodyHtml) && !/<img/i.test(d.bodyHtml)) {
      toastError(new Error('Write something before publishing'));
      return;
    }
    if ((action === 'publish' || live) && poll && !pollLocked && choices.length < 2) {
      if (!silent) toastError(new Error('Add at least two choices to the poll'));
      return;
    }
    setBusy(action);
    const rev = editRev.current;
    try {
      const created = !d.id;
      const saved = d.id ? await wpApi.updatePost(d.id, payload(live ? 'publish' : action)) : await wpApi.createPost(payload(action));
      // Edits typed while the save was in flight stay unsaved, so the next autosave picks them up.
      if (editRev.current === rev) setDirty(false);
      // The 10-second autosave of an existing draft changes nothing on the feed: don't reload every loaded
      // page each time (L6). A new draft only moves the "Drafts" count, which the first page carries.
      if (!silent) void qc.invalidateQueries({ queryKey: wpKeys.feed });
      else if (created) void qc.invalidateQueries({ queryKey: [...wpKeys.feed, 'list'], refetchType: 'none' });
      if (live) {
        toast('Post updated');
        onDone?.();
      } else if (action === 'publish') {
        toast('Post published to feed');
        setD(EMPTY);
        setDirty(false);
        setEditorKey((k) => k + 1);
        setAutosaved(null);
      } else {
        setD((s) => ({ ...s, id: saved.id }));
        if (silent) setAutosaved(new Date().toISOString());
        else toast('Draft saved');
      }
    } catch (e) {
      if (!silent) toastError(e);
    } finally {
      setBusy(null);
    }
  }

  // Autosave drafts every 10 s while there are unsaved changes.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (live) return;
    const t = window.setInterval(() => {
      if (dirty && d.title.trim() && !busy) void saveRef.current('draft', true);
    }, 10_000);
    return () => window.clearInterval(t);
  }, [dirty, d.title, busy, live]);

  async function open(id: string) {
    setMenu(false);
    try {
      const p = await wpApi.post(id);
      setD(draftOf(p));
      setEditorKey((k) => k + 1);
      setDirty(false);
      setAutosaved(null);
    } catch (e) {
      toastError(e);
    }
  }

  const removeDraft = useAction(() => wpApi.deleteDraft(d.id!), {
    success: 'Draft deleted',
    invalidate: [wpKeys.feed],
    onSuccess: () => {
      setD(EMPTY);
      setEditorKey((k) => k + 1);
      setDiscard(false);
    },
  });

  return (
    <div className={live ? 'stack' : 'card wp-composer'} style={{ gap: 10 }}>
      <div className="wp-composer-head">
        <input className="input" placeholder={poll ? 'Ask a question' : 'Title'} aria-label={poll ? 'Question' : 'Title'} maxLength={150} value={d.title} onChange={(e) => set({ title: e.target.value })} />
        <select
          className="input"
          aria-label="Kind"
          value={d.kind}
          disabled={live && (editing?.kind === 'POLL' || false)}
          onChange={(e) => set({ kind: e.target.value as Kind })}
          style={{ width: 'auto' }}
        >
          {KINDS.filter((k) => !live || (editing?.kind === 'POLL') === (k.value === 'POLL')).map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        {!live && (
          <div className="wp-menu-anchor">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
              My drafts{drafts ? ` (${drafts})` : ''}
            </button>
            {menu && (
              <div className="menu" style={{ minWidth: 260 }} onMouseLeave={() => setMenu(false)}>
                {draftList.isLoading && <span className="faint" style={{ padding: 8 }}>Loading…</span>}
                {draftList.data?.map((x) => (
                  <button key={x.id} onClick={() => void open(x.id)}>
                    <div>{x.title}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>
                      Draft · saved {ago(x.updatedAt)}
                    </div>
                  </button>
                ))}
                {draftList.data && !draftList.data.length && <span className="faint" style={{ padding: 8, fontSize: 13 }}>No drafts.</span>}
              </div>
            )}
          </div>
        )}
      </div>
      <RichTextEditor
        key={editorKey}
        value={d.bodyHtml}
        onChange={(html) => set({ bodyHtml: html })}
        placeholder={poll ? 'Add some context for the poll (optional)…' : 'Write a blog post, milestone or update…'}
        tools={[...TOOLS]}
        minHeight={poll ? 40 : 70}
        variant="plain"
      />
      {poll && (
        <div className="fd-poll-edit">
          <div className="fd-poll-edit-h">
            <Icon name="checkCircle" size={15} />
            <span>Choices</span>
            {pollLocked && <span className="faint">People have voted — the choices can’t be changed any more.</span>}
          </div>
          {d.pollOptions.map((o, i) => (
            <div key={i} className="fd-poll-edit-row">
              <span className="fd-poll-edit-n">{i + 1}</span>
              <input
                className="input"
                placeholder={`Choice ${i + 1}`}
                aria-label={`Choice ${i + 1}`}
                maxLength={100}
                value={o}
                disabled={pollLocked}
                onChange={(e) => set({ pollOptions: d.pollOptions.map((x, j) => (j === i ? e.target.value : x)) })}
              />
              {!pollLocked && d.pollOptions.length > 2 && (
                <button type="button" className="db-icon-btn danger" aria-label={`Remove choice ${i + 1}`} onClick={() => set({ pollOptions: d.pollOptions.filter((_, j) => j !== i) })}>
                  <Icon name="xCircle" size={15} />
                </button>
              )}
            </div>
          ))}
          <div className="fd-poll-edit-foot">
            {!pollLocked && d.pollOptions.length < POLL_MAX_OPTIONS && (
              <button type="button" className="btn btn-soft btn-sm" onClick={() => set({ pollOptions: [...d.pollOptions, ''] })}>
                <Icon name="plus" size={14} />
                Add choice
              </button>
            )}
            <label className="fd-poll-close">
              <Icon name="clock" size={14} />
              <span>Closes</span>
              <input type="datetime-local" className="input" value={d.pollClosesAt} onChange={(e) => set({ pollClosesAt: e.target.value })} aria-label="Poll closes at" />
            </label>
          </div>
        </div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        {!live && autosaved && <span className="faint" style={{ fontSize: 12, marginRight: 'auto' }}>Draft autosaved {ago(autosaved)}</span>}
        {!live && d.id && (
          <button className="btn btn-ghost" onClick={() => setDiscard(true)}>
            Delete draft
          </button>
        )}
        {live ? (
          <>
            <button className="btn btn-secondary" onClick={onDone}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={!!busy} onClick={() => void save('publish')}>
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-secondary" disabled={!!busy || empty} onClick={() => void save('draft')}>
              {busy === 'draft' ? 'Saving…' : 'Save draft'}
            </button>
            <button className="btn btn-primary" disabled={!!busy} onClick={() => void save('publish')}>
              {busy === 'publish' ? 'Publishing…' : 'Publish'}
            </button>
          </>
        )}
      </div>
      {discard && <ConfirmDialog title="Delete this draft?" body="The draft will be removed. This cannot be undone." confirmLabel="Delete draft" danger busy={removeDraft.isPending} onConfirm={() => removeDraft.mutate(undefined)} onClose={() => setDiscard(false)} />}
    </div>
  );
}

// ── Post card ──────────────────────────────────────────────────────────────

function PostCard({ p, highlight }: { p: FeedPostView; highlight?: boolean }) {
  const qc = useQueryClient();
  const { toastError } = useToast();
  const [liked, setLiked] = useState(p.liked);
  const [likes, setLikes] = useState(p.likeCount);
  const [open, setOpen] = useState(highlight ?? false);
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState(false);
  const [edit, setEdit] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [busyLike, setBusyLike] = useState(false);
  useEffect(() => {
    setLiked(p.liked);
    setLikes(p.likeCount);
  }, [p.liked, p.likeCount]);

  const long = htmlText(p.bodyHtml).length > 600;
  const html = useMemo(() => withFileTokens(p.bodyHtml), [p.bodyHtml]);

  async function toggleLike() {
    if (busyLike) return;
    const next = !liked;
    setBusyLike(true);
    setLiked(next);
    setLikes((n) => Math.max(0, n + (next ? 1 : -1)));
    try {
      const r = await wpApi.like(p.id, next);
      setLikes(r.likeCount);
      patchPost(qc, p.id, { liked: next, likeCount: r.likeCount });
    } catch (e) {
      setLiked(!next);
      setLikes(p.likeCount);
      toastError(e);
    } finally {
      setBusyLike(false);
    }
  }

  const inv = [wpKeys.feed];
  const pin = useAction((on: boolean) => wpApi.pinPost(p.id, on), { success: (_r, on) => (on ? 'Pinned to the top of the feed' : 'Unpinned'), invalidate: inv });
  const archive = useAction(() => wpApi.archivePost(p.id), { success: 'Post archived', invalidate: inv, onSuccess: () => setConfirmArchive(false) });

  const { toast } = useToast();
  async function copyLink() {
    const url = `${window.location.origin}${window.location.pathname}?post=${p.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied');
    } catch {
      toastError(new Error('Couldn’t copy the link'));
    }
  }
  const eotm = p.kind === 'EOTM';
  const kudos = p.kind === 'KUDOS' && p.kudos;
  const badge = kudos ? badgeStyle(p.kudos!.badge) : null;

  return (
    <article id={`post-${p.id}`} className={`wp-post fd-post k-${p.kind.toLowerCase()}${highlight ? ' wp-post-focus' : ''}${p.kind === 'KUDOS' ? ' wp-post-kudos' : ''}${p.pinned ? ' pinned' : ''}`}>
      {eotm && (
        <div className="fd-eotm-art" aria-hidden="true">
          <Medal size={92} />
        </div>
      )}
      <div className="fd-post-head">
        <span className="fd-avatar">{p.author.initials}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="fd-author">{p.author.name}</div>
          <div className="fd-meta">
            {p.author.meta}
            {p.editedAt && ' · edited'}
            {p.pinned && (
              <span className="nb-chip pin">
                <Icon name="pin" size={11} />
                Pinned
              </span>
            )}
          </div>
        </div>
        <span className={`fd-kind k-${p.kind.toLowerCase()}`}>
          <Icon name={KIND_ICON[p.kind] ?? 'feed'} size={13} />
          {p.kindLabel}
        </span>
        {p.canModerate && (
          <div className="wp-menu-anchor" style={{ alignSelf: 'center' }}>
            <button className="db-icon-btn" aria-label="Post actions" onClick={() => setMenu((m) => !m)}>
              ⋯
            </button>
            {menu && (
              <div className="menu pmenu" style={{ right: 0, left: 'auto' }} onMouseLeave={() => setMenu(false)}>
                <button
                  onClick={() => {
                    setMenu(false);
                    pin.mutate(!p.pinned);
                  }}
                >
                  <span className="pmenu-ic" aria-hidden="true">
                    <Icon name="pin" size={15} />
                  </span>
                  {p.pinned ? 'Unpin' : 'Pin to top'}
                </button>
                {p.canEdit && (
                  <button
                    onClick={() => {
                      setMenu(false);
                      setEdit(true);
                    }}
                  >
                    <span className="pmenu-ic" aria-hidden="true">
                      <Icon name="pen" size={15} />
                    </span>
                    Edit post
                  </button>
                )}
                <button
                  onClick={() => {
                    setMenu(false);
                    setConfirmArchive(true);
                  }}
                >
                  <span className="pmenu-ic" aria-hidden="true">
                    <Icon name="archive" size={15} />
                  </span>
                  Archive
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {p.kind === 'WELCOME' && p.welcome && (
        <div className="fd-welcome">
          <span className="fd-welcome-av" aria-hidden="true">
            {p.welcome.name
              .split(/\s+/)
              .map((x) => x[0])
              .slice(0, 2)
              .join('')
              .toUpperCase()}
            <i className="fd-wave">👋</i>
          </span>
          <div className="fd-welcome-main">
            <div className="fd-welcome-name">{p.welcome.name}</div>
            <div className="fd-welcome-chips">
              {p.welcome.designation && (
                <span>
                  <Icon name="briefcase" size={12} />
                  {p.welcome.designation}
                </span>
              )}
              {p.welcome.department && (
                <span>
                  <Icon name="building" size={12} />
                  {p.welcome.department}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
      {(p.kind === 'BIRTHDAY' || p.kind === 'ANNIVERSARY') && p.celebration && <CelebrationBanner kind={p.kind} c={p.celebration} />}
      {kudos && badge ? (
        <div className={`fd-kudos ${badge.cls}`}>
          <span className={`fd-emblem ${badge.cls}`} aria-hidden="true">
            <Icon name={badge.icon} size={24} />
            <i className="fd-emblem-star">
              <Icon name="star" size={11} />
            </i>
          </span>
          <div className="fd-kudos-title">{p.title}</div>
        </div>
      ) : (
        <div className={`wp-post-title fd-title${eotm ? ' eotm' : ''}`}>{p.title}</div>
      )}
      <div className={`wp-post-body fd-body${long && !expanded ? ' clamped' : ''}`}>
        <SafeHtml html={html} />
      </div>
      {long && (
        <button className="db-more" style={{ alignSelf: 'flex-start' }} onClick={() => setExpanded((x) => !x)}>
          {expanded ? 'Show less' : 'Read more'}
          <Icon name={expanded ? 'chevronDown' : 'arrowRight'} size={13} className={expanded ? 'fd-up' : undefined} />
        </button>
      )}
      {p.poll && <PollBlock p={p} poll={p.poll} />}
      <div className="fd-actions">
        <button className={`fd-act like${liked ? ' on' : ''}`} aria-pressed={liked} onClick={() => void toggleLike()}>
          <Icon name="heart" size={15} />
          {liked ? 'Liked' : 'Like'} · {likes}
        </button>
        <Reactions p={p} />
        <button className={`fd-act${open ? ' on' : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name="chat" size={15} />
          {p.commentCount} comment{p.commentCount === 1 ? '' : 's'}
        </button>
        <button className="fd-act" onClick={() => void copyLink()}>
          <Icon name="link" size={15} />
          Copy link
        </button>
        {p.certificateId && (
          <button className="fd-act gold" onClick={() => void download(wpApi.certificatePdfPath(p.certificateId!)).catch(toastError)}>
            <Icon name="trophy" size={15} />
            Download certificate
          </button>
        )}
      </div>
      {open && <Comments post={p} />}
      {edit && (
        <Modal title="Edit post" onClose={() => setEdit(false)} wide>
          <Composer drafts={0} editing={p} onDone={() => setEdit(false)} />
        </Modal>
      )}
      {confirmArchive && (
        <ConfirmDialog
          title="Archive this post?"
          body="It disappears from the feed for everyone. Likes and comments are kept."
          confirmLabel="Archive"
          busy={archive.isPending}
          onConfirm={() => archive.mutate(undefined)}
          onClose={() => setConfirmArchive(false)}
        />
      )}
    </article>
  );
}

// ── Reactions (👏 🎉 💡) ─────────────────────────────────────────────────────

function Reactions({ p }: { p: FeedPostView }) {
  const qc = useQueryClient();
  const { toastError } = useToast();
  const [counts, setCounts] = useState(p.reactions);
  const [mine, setMine] = useState<FeedReaction[]>(p.myReactions);
  const [busy, setBusy] = useState<FeedReaction | null>(null);
  useEffect(() => {
    setCounts(p.reactions);
    setMine(p.myReactions);
  }, [p.reactions, p.myReactions]);

  async function toggle(r: FeedReaction) {
    if (busy) return;
    const on = !mine.includes(r);
    setBusy(r);
    // Optimistic: flip mine and the count, then settle with the server's numbers.
    setMine((m) => (on ? [...m, r] : m.filter((x) => x !== r)));
    setCounts((c) => ({ ...c, [r]: Math.max(0, c[r] + (on ? 1 : -1)) }));
    try {
      const res = await wpApi.react(p.id, r, on);
      setCounts(res.reactions);
      setMine(res.myReactions);
      patchPost(qc, p.id, { reactions: res.reactions, myReactions: res.myReactions });
    } catch (e) {
      setCounts(p.reactions);
      setMine(p.myReactions);
      toastError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <span className="fd-reacts" role="group" aria-label="Reactions">
      {FEED_REACTIONS.map((r) => {
        const on = mine.includes(r);
        return (
          <button key={r} type="button" className={`fd-react${on ? ' on' : ''}`} aria-pressed={on} title={FEED_REACTION_LABEL[r]} aria-label={`${FEED_REACTION_LABEL[r]} · ${counts[r]}`} onClick={() => void toggle(r)}>
            <span className="fd-emoji" aria-hidden="true">
              {FEED_REACTION_EMOJI[r]}
            </span>
            {counts[r] > 0 && <span className="fd-react-n">{counts[r]}</span>}
          </button>
        );
      })}
    </span>
  );
}

// ── Poll ───────────────────────────────────────────────────────────────────

/** Choices before I vote; results (bars, %, my choice) once I've voted or the poll is closed. Changing my vote is allowed while open. */
function PollBlock({ p, poll: initial }: { p: FeedPostView; poll: FeedPoll }) {
  const qc = useQueryClient();
  const { toastError } = useToast();
  const [poll, setPoll] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => setPoll(initial), [initial]);
  const showResults = !!poll.myVote || poll.closed;

  async function vote(optionId: string) {
    if (busy || poll.closed || optionId === poll.myVote) return;
    setBusy(optionId);
    try {
      const next = await wpApi.vote(p.id, optionId);
      setPoll(next);
      patchPost(qc, p.id, { poll: next });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={`fd-poll${poll.closed ? ' closed' : ''}`}>
      <div className="fd-poll-list" role={showResults ? undefined : 'radiogroup'} aria-label={p.title}>
        {poll.options.map((o) => {
          const pct = poll.totalVotes ? Math.round((o.votes / poll.totalVotes) * 100) : 0;
          const mine = poll.myVote === o.id;
          return (
            <button
              key={o.id}
              type="button"
              className={`fd-poll-opt${showResults ? ' results' : ''}${mine ? ' mine' : ''}`}
              disabled={poll.closed || !!busy}
              role={showResults ? undefined : 'radio'}
              aria-checked={showResults ? undefined : mine}
              onClick={() => void vote(o.id)}
            >
              {showResults && <i className="fd-poll-bar" style={{ width: `${pct}%` }} aria-hidden="true" />}
              <span className="fd-poll-dot" aria-hidden="true">
                {mine && <Icon name="checkCircle" size={16} />}
              </span>
              <span className="fd-poll-label">{o.label}</span>
              {showResults && (
                <span className="fd-poll-pct">
                  {pct}% <small>· {o.votes}</small>
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="fd-poll-foot">
        <span>
          <Icon name="users" size={13} />
          {poll.totalVotes} vote{poll.totalVotes === 1 ? '' : 's'}
        </span>
        {poll.closed ? (
          <span className="fd-poll-state closed">Poll closed</span>
        ) : poll.closesAt ? (
          <span>
            <Icon name="clock" size={13} />
            Closes {dayMonthTime(poll.closesAt)}
          </span>
        ) : null}
        {!poll.closed && poll.myVote && <span className="fd-poll-state">You voted · tap another choice to change</span>}
      </div>
    </div>
  );
}

// ── Comments ───────────────────────────────────────────────────────────────

function Comments({ post }: { post: FeedPostView }) {
  const qc = useQueryClient();
  const { toastError } = useToast();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.comments(post.id), queryFn: () => wpApi.comments(post.id) });
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<FeedComment | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => onRealtime<{ postId: string }>('feed:comment', (e) => e.postId === post.id && void refetch()), [post.id, refetch]);

  async function send() {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      const rows = await wpApi.addComment(post.id, text, replyTo?.id ?? null);
      qc.setQueryData(wpKeys.comments(post.id), rows);
      patchPost(qc, post.id, { commentCount: rows.filter((r) => !r.deleted).length });
      setBody('');
      setReplyTo(null);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  const remove = useAction((id: string) => wpApi.deleteComment(id), {
    success: 'Comment deleted',
    onSuccess: (r) => {
      patchPost(qc, post.id, { commentCount: r.commentCount });
      void refetch();
    },
  });

  const top = (data ?? []).filter((c) => !c.parentId);
  const replies = (id: string) => (data ?? []).filter((c) => c.parentId === id);

  return (
    <div className="wp-comments">
      {isLoading && <Loading />}
      {error && <ErrorBlock error={error} retry={() => void refetch()} />}
      {top.map((c) => (
        <div key={c.id} className="stack" style={{ gap: 6 }}>
          <CommentRow c={c} onReply={post.canComment ? () => setReplyTo(c) : undefined} onDelete={() => remove.mutate(c.id)} />
          {replies(c.id).map((r) => (
            <div key={r.id} style={{ marginLeft: 34 }}>
              <CommentRow c={r} onDelete={() => remove.mutate(r.id)} />
            </div>
          ))}
        </div>
      ))}
      {data && !data.length && <div className="faint" style={{ fontSize: 13 }}>No comments yet — start the conversation.</div>}
      {post.canComment ? (
        <div className="stack" style={{ gap: 6 }}>
          {replyTo && (
            <div className="faint" style={{ fontSize: 12 }}>
              Replying to {replyTo.authorName} ·{' '}
              <button className="wp-link" style={{ fontSize: 12 }} onClick={() => setReplyTo(null)}>
                cancel
              </button>
            </div>
          )}
          <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
            <input
              className="input"
              placeholder="Write a comment… (type @name to mention someone)"
              aria-label="Comment"
              maxLength={2000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button className="btn btn-primary" disabled={busy || !body.trim()} onClick={() => void send()}>
              {busy ? 'Posting…' : 'Comment'}
            </button>
          </div>
        </div>
      ) : (
        <div className="faint" style={{ fontSize: 12.5 }}>Comments are closed on archived posts.</div>
      )}
    </div>
  );
}

function CommentRow({ c, onReply, onDelete }: { c: FeedComment; onReply?: () => void; onDelete: () => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="row" style={{ gap: 10, alignItems: 'flex-start', flexWrap: 'nowrap' }}>
      <span className="wp-comment-avatar">{c.initials}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12.5 }}>
          <strong style={{ fontWeight: 600 }}>{c.authorName}</strong> <span className="faint">{ago(c.createdAt)}</span>
        </div>
        <div style={{ fontSize: 14 }} className={c.deleted ? 'faint' : undefined}>
          {c.body}
        </div>
        <div className="row" style={{ gap: 12 }}>
          {onReply && !c.deleted && (
            <button className="wp-link" style={{ fontSize: 12 }} onClick={onReply}>
              Reply
            </button>
          )}
          {c.canDelete && (
            <button className="wp-link" style={{ fontSize: 12 }} onClick={() => setConfirm(true)}>
              Delete
            </button>
          )}
        </div>
      </div>
      {confirm && (
        <ConfirmDialog
          title="Delete this comment?"
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            setConfirm(false);
            onDelete();
          }}
          onClose={() => setConfirm(false)}
        />
      )}
    </div>
  );
}
