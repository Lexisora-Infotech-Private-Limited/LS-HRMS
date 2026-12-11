import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CONTRIB_KINDS, type FeedReviewItem, type MyFeedPostRow, type MyPostState } from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { ConfirmDialog, Empty, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { ago, withFileTokens, wpApi, wpKeys } from '../api';
import { htmlText, RichTextEditor, SafeHtml } from './RichText';
import { EotmPhoto } from './EotmPhoto';

/**
 * Employee posts with HR review (India): employees write a Blog / Update / Milestone and send it
 * to HR; HR approves it (it goes live under the author's name) or sends it back with a note.
 */

type ContribKind = (typeof CONTRIB_KINDS)[number];
const KIND_META: Record<ContribKind, { label: string; icon: IconName; hint: string; placeholder: string }> = {
  UPDATE: { label: 'Update', icon: 'megaphone', hint: 'News from your team or project', placeholder: 'What happened? e.g. “We shipped the new attendance report to the client today…”' },
  BLOG: { label: 'Blog', icon: 'book', hint: 'Something you learned or want to teach', placeholder: 'Share a tip, a learning or a how-to with everyone…' },
  MILESTONE: { label: 'Milestone', icon: 'flag', hint: 'A win worth celebrating', placeholder: 'Tell everyone about the win — who helped, what it means…' },
};

const STATE_META: Record<MyPostState, { label: string; icon: IconName; cls: string }> = {
  DRAFT: { label: 'Draft', icon: 'pen', cls: 's-draft' },
  IN_REVIEW: { label: 'In review', icon: 'hourglass', cls: 's-review' },
  RETURNED: { label: 'Sent back', icon: 'reply', cls: 's-returned' },
  LIVE: { label: 'Live', icon: 'checkCircle', cls: 's-live' },
  ARCHIVED: { label: 'Archived', icon: 'archive', cls: 's-archived' },
};

const invalidateFeed = [['workplace', 'feed'] as const];

// ── Employee: share card ─────────────────────────────────────────────────────

/** Top-of-feed card for employees: start a post, open "My posts". */
export function ShareCard({ myOpen, openMineId }: { myOpen: number; openMineId: string | null }) {
  const me = useMe();
  const [writing, setWriting] = useState<{ kind: ContribKind; id?: string } | null>(null);
  const [mine, setMine] = useState(!!openMineId);
  useEffect(() => {
    if (openMineId) setMine(true);
  }, [openMineId]);

  return (
    <section className="fc-share">
      <div className="fc-share-top">
        <span className="fc-share-av" aria-hidden="true">
          {me.initials}
        </span>
        <button type="button" className="fc-share-prompt" onClick={() => setWriting({ kind: 'UPDATE' })}>
          Share an update, a win or something you learned, {me.firstName}…
        </button>
      </div>
      <div className="fc-share-foot">
        <div className="fc-share-kinds">
          {CONTRIB_KINDS.map((k) => (
            <button key={k} type="button" className={`fc-kind-chip k-${k.toLowerCase()}`} onClick={() => setWriting({ kind: k })}>
              <Icon name={KIND_META[k].icon} size={15} />
              {KIND_META[k].label}
            </button>
          ))}
        </div>
        <button type="button" className="fc-mine-btn" onClick={() => setMine(true)}>
          <Icon name="fileText" size={15} />
          My posts
          {myOpen > 0 && <b className="fc-mine-count">{myOpen}</b>}
        </button>
      </div>
      <div className="fc-share-note">
        <Icon name="shield" size={13} />
        HR reviews every post before it goes live on the feed.
      </div>
      {writing && <ContributeModal initialKind={writing.kind} postId={writing.id} onClose={() => setWriting(null)} />}
      {mine && (
        <MyPostsModal
          focusId={openMineId}
          onClose={() => setMine(false)}
          onEdit={(row) => {
            setMine(false);
            setWriting({ kind: (row.kind as ContribKind) ?? 'UPDATE', id: row.id });
          }}
        />
      )}
    </section>
  );
}

// ── Employee: write / edit ───────────────────────────────────────────────────

function ContributeModal({ initialKind, postId, onClose }: { initialKind: ContribKind; postId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const existing = useQuery({ queryKey: [...wpKeys.feed, 'post', postId], queryFn: () => wpApi.post(postId!), enabled: !!postId });
  const [kind, setKind] = useState<ContribKind>(initialKind);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [editorKey, setEditorKey] = useState(0);
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);
  const [loaded, setLoaded] = useState(!postId);
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const inReview = existing.data?.status === 'PENDING_REVIEW';
  // Closing with unsaved writing asks first (Esc, ×, Cancel).
  const requestClose = () => (dirty ? setConfirmClose(true) : onClose());

  useEffect(() => {
    if (!existing.data || loaded) return;
    setKind((CONTRIB_KINDS as readonly string[]).includes(existing.data.kind) ? (existing.data.kind as ContribKind) : 'UPDATE');
    setTitle(existing.data.title);
    setBody(withFileTokens(existing.data.bodyHtml));
    setEditorKey((k) => k + 1);
    setLoaded(true);
  }, [existing.data, loaded]);

  const words = useMemo(() => htmlText(body).split(/\s+/).filter(Boolean).length, [body]);

  async function save(action: 'draft' | 'submit') {
    if (!title.trim()) return toastError(new Error('Add a title first'));
    if (action === 'submit' && !htmlText(body) && !/<img/i.test(body)) return toastError(new Error('Write something before sending it for review'));
    setBusy(action);
    try {
      const payload = { title: title.trim(), kind, bodyHtml: body, coverFileId: null, action };
      if (postId) await wpApi.editContribution(postId, payload);
      else await wpApi.contribute(payload);
      void qc.invalidateQueries({ queryKey: wpKeys.feed });
      toast(action === 'submit' && !inReview ? 'Sent to HR for review' : inReview ? 'Changes saved — still in review' : 'Draft saved');
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal title={postId ? 'Edit your post' : 'Share with the company'} onClose={requestClose} wide className="fc-modal">
      {postId && !loaded ? (
        existing.error ? <ErrorBlock error={existing.error} /> : <Loading />
      ) : (
        <div className="fc-write">
          {existing.data?.status === 'DRAFT' && <ReturnedNote postId={postId!} />}
          <div className="fc-kind-pick" role="radiogroup" aria-label="Kind of post">
            {CONTRIB_KINDS.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={`fc-kind-opt k-${k.toLowerCase()}${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>
                <span className="fc-kind-ic">
                  <Icon name={KIND_META[k].icon} size={18} />
                </span>
                <span>
                  <b>{KIND_META[k].label}</b>
                  <small>{KIND_META[k].hint}</small>
                </span>
              </button>
            ))}
          </div>
          <input
            className="input fc-title"
            placeholder="Give it a title"
            aria-label="Title"
            maxLength={150}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setDirty(true);
            }}
          />
          <RichTextEditor
            key={editorKey}
            value={body}
            onChange={(html) => {
              if (html !== body) setDirty(true);
              setBody(html);
            }}
            placeholder={KIND_META[kind].placeholder}
            tools={['B', 'I', 'H2', 'Link', 'Image', 'List']}
            minHeight={170}
          />
          <div className="fc-write-foot">
            <span className="faint">
              {words} word{words === 1 ? '' : 's'} · {title.length}/150
            </span>
            <div className="fc-guide">
              <Icon name="shield" size={13} />
              Keep it work-friendly. Don’t share client data, passwords or personal details.
            </div>
          </div>
          <div className="dialog-actions" style={{ margin: 0, padding: 0, border: 0 }}>
            <button className="btn btn-secondary" onClick={requestClose}>
              Cancel
            </button>
            {!inReview && (
              <button className="btn btn-secondary" disabled={!!busy || !title.trim()} onClick={() => void save('draft')}>
                {busy === 'draft' ? 'Saving…' : 'Save draft'}
              </button>
            )}
            <button className="btn btn-primary fc-submit" disabled={!!busy} onClick={() => void save('submit')}>
              <Icon name="send" size={15} />
              {busy === 'submit' ? 'Sending…' : inReview ? 'Save changes' : 'Send for review'}
            </button>
          </div>
        </div>
      )}
      {confirmClose && (
        <ConfirmDialog
          title="Discard your changes?"
          body="What you wrote hasn’t been saved. Use “Save draft” to keep it for later."
          confirmLabel="Discard"
          danger
          onConfirm={onClose}
          onClose={() => setConfirmClose(false)}
        />
      )}
    </Modal>
  );
}

/** HR's note on a post that was sent back (shown while editing it). */
function ReturnedNote({ postId }: { postId: string }) {
  const mine = useQuery({ queryKey: wpKeys.feedMine, queryFn: wpApi.myPosts });
  const row = mine.data?.find((r) => r.id === postId);
  if (!row?.reviewNote) return null;
  return (
    <div className="fc-returned">
      <Icon name="reply" size={16} />
      <div>
        <b>{row.reviewer ?? 'HR'} asked for a change</b>
        <p>{row.reviewNote}</p>
      </div>
    </div>
  );
}

// ── Employee: my posts ───────────────────────────────────────────────────────

function MyPostsModal({ focusId, onClose, onEdit }: { focusId: string | null; onClose: () => void; onEdit: (row: MyFeedPostRow) => void }) {
  const q = useQuery({ queryKey: wpKeys.feedMine, queryFn: wpApi.myPosts });
  const [del, setDel] = useState<MyFeedPostRow | null>(null);
  const withdraw = useAction((id: string) => wpApi.withdrawContribution(id), { success: 'Taken back — it’s a draft again', invalidate: invalidateFeed });
  const remove = useAction((id: string) => wpApi.deleteContribution(id), { success: 'Post deleted', invalidate: invalidateFeed, onSuccess: () => setDel(null) });
  const counts = useMemo(() => {
    const c: Partial<Record<MyPostState, number>> = {};
    for (const r of q.data ?? []) c[r.state] = (c[r.state] ?? 0) + 1;
    return c;
  }, [q.data]);

  return (
    <Modal title="My posts" onClose={onClose} wide className="fc-modal">
      <div className="fc-mine">
        {q.data && q.data.length > 0 && (
          <div className="fc-mine-stats">
            {(['IN_REVIEW', 'RETURNED', 'LIVE', 'DRAFT'] as const).map((s) => (
              <span key={s} className={`fc-state ${STATE_META[s].cls}`}>
                <Icon name={STATE_META[s].icon} size={13} />
                {counts[s] ?? 0} {STATE_META[s].label.toLowerCase()}
              </span>
            ))}
          </div>
        )}
        {q.isLoading && <Loading />}
        {q.error && <ErrorBlock error={q.error} retry={() => void q.refetch()} />}
        {q.data && !q.data.length && <Empty>You haven’t written a post yet. Share an update, a win or a learning — HR will review it and put it on the feed.</Empty>}
        {q.data?.map((r) => (
          <article key={r.id} className={`fc-mine-row ${STATE_META[r.state].cls}${r.id === focusId ? ' focus' : ''}`}>
            <div className="fc-mine-head">
              <span className={`fc-state ${STATE_META[r.state].cls}`}>
                <Icon name={STATE_META[r.state].icon} size={13} />
                {STATE_META[r.state].label}
              </span>
              <span className="fc-mine-kind">{r.kindLabel}</span>
              <span className="faint fc-mine-when">
                {r.state === 'LIVE' && r.publishedAt ? `Live ${ago(r.publishedAt)}` : r.state === 'IN_REVIEW' && r.submittedAt ? `Sent ${ago(r.submittedAt)}` : `Edited ${ago(r.updatedAt)}`}
              </span>
            </div>
            <div className="fc-mine-title">{r.title}</div>
            {r.excerpt && <div className="fc-mine-ex">{r.excerpt}</div>}
            {r.state === 'RETURNED' && r.reviewNote && (
              <div className="fc-returned">
                <Icon name="reply" size={16} />
                <div>
                  <b>{r.reviewer ?? 'HR'} asked for a change</b>
                  <p>{r.reviewNote}</p>
                </div>
              </div>
            )}
            {r.state === 'IN_REVIEW' && (
              <div className="fc-progress" aria-label="Review progress">
                <span className="done">Written</span>
                <span className="done">Sent to HR</span>
                <span className="now">In review</span>
                <span>Live</span>
              </div>
            )}
            <div className="fc-mine-actions">
              {r.state === 'LIVE' && (
                <>
                  <span className="fc-mine-stat">
                    <Icon name="heart" size={13} /> {r.likeCount}
                  </span>
                  <span className="fc-mine-stat">
                    <Icon name="chat" size={13} /> {r.commentCount}
                  </span>
                  <Link className="btn btn-soft btn-sm" to={`/feed?post=${r.id}`} onClick={onClose}>
                    View on feed
                  </Link>
                </>
              )}
              {(r.state === 'DRAFT' || r.state === 'RETURNED' || r.state === 'IN_REVIEW') && (
                <button className="btn btn-soft btn-sm" onClick={() => onEdit(r)}>
                  <Icon name="pen" size={13} />
                  {r.state === 'RETURNED' ? 'Edit & resend' : r.state === 'DRAFT' ? 'Continue' : 'Edit'}
                </button>
              )}
              {r.state === 'IN_REVIEW' && (
                <button className="btn btn-ghost btn-sm" disabled={withdraw.isPending} onClick={() => withdraw.mutate(r.id)}>
                  Take back
                </button>
              )}
              {r.state !== 'LIVE' && r.state !== 'ARCHIVED' && (
                <button className="btn btn-ghost btn-sm danger" onClick={() => setDel(r)}>
                  <Icon name="trash" size={13} />
                  Delete
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
      {del && <ConfirmDialog title="Delete this post?" body={`“${del.title}” will be removed. This cannot be undone.`} confirmLabel="Delete" danger busy={remove.isPending} onConfirm={() => remove.mutate(del.id)} onClose={() => setDel(null)} />}
    </Modal>
  );
}

// ── HR: review queue ─────────────────────────────────────────────────────────

/** Banner + queue of employee posts waiting for HR (India). */
export function ReviewPanel({ count, autoOpen, focusId }: { count: number; autoOpen: boolean; focusId: string | null }) {
  const [open, setOpen] = useState(autoOpen);
  useEffect(() => {
    if (autoOpen) setOpen(true);
  }, [autoOpen]);
  const q = useQuery({ queryKey: wpKeys.feedReview, queryFn: wpApi.reviewQueue, enabled: open });
  if (!count && !open) return null;

  return (
    <section className={`fc-review${open ? ' open' : ''}`}>
      <button type="button" className="fc-review-bar" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="fc-review-ic" aria-hidden="true">
          <Icon name="hourglass" size={18} />
        </span>
        <span className="fc-review-text">
          <b>{count ? `${count} employee post${count === 1 ? '' : 's'} waiting for review` : 'Review queue'}</b>
          <small>{count ? 'Approve to publish under their name, or send back with a note.' : 'Nothing waiting — you’re all caught up.'}</small>
        </span>
        <span className="fc-review-cta">
          {open ? 'Hide' : 'Review now'}
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={15} />
        </span>
      </button>
      {open && (
        <div className="fc-review-list">
          {q.isLoading && <Loading />}
          {q.error && <ErrorBlock error={q.error} retry={() => void q.refetch()} />}
          {q.data && !q.data.length && <div className="fc-review-empty">🎉 All caught up — no posts waiting.</div>}
          {q.data?.map((p) => <ReviewCard key={p.id} p={p} focus={p.id === focusId} />)}
        </div>
      )}
    </section>
  );
}

const QUICK_NOTES = ['Please remove client / customer names', 'Add a bit more detail', 'Please fix spelling and formatting', 'Not suitable for the company feed'];

function ReviewCard({ p, focus }: { p: FeedReviewItem; focus: boolean }) {
  const [back, setBack] = useState(false);
  const [note, setNote] = useState('');
  const html = useMemo(() => withFileTokens(p.bodyHtml), [p.bodyHtml]);
  const approve = useAction(() => wpApi.approvePost(p.id), { success: 'Approved — the post is live', invalidate: invalidateFeed });
  const sendBack = useAction(() => wpApi.returnPost(p.id, note.trim()), {
    success: 'Sent back to the author',
    invalidate: invalidateFeed,
    onSuccess: () => setBack(false),
  });

  useEffect(() => {
    if (focus) document.getElementById(`review-${p.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focus, p.id]);

  return (
    <article id={`review-${p.id}`} className={`fc-rcard${focus ? ' focus' : ''}`}>
      <div className="fc-rcard-head">
        <EotmPhoto name={p.author.name} photoFileId={p.authorPhotoFileId} size={44} medal={false} />
        <div className="fc-rcard-who">
          <b>{p.author.name}</b>
          <small>
            {[p.author.meta.split(' · ')[0], p.authorDepartment].filter(Boolean).join(' · ')}
            {p.submittedAt && ` · sent ${ago(p.submittedAt)}`}
          </small>
        </div>
        <span className={`fc-kind-chip k-${p.kind.toLowerCase()}`}>{p.kindLabel}</span>
      </div>
      <div className="fc-rcard-title">{p.title}</div>
      <div className="fc-rcard-body">
        <SafeHtml html={html} />
      </div>
      {back ? (
        <div className="fc-back">
          <label className="fc-back-label" htmlFor={`note-${p.id}`}>
            What should {p.author.name.split(' ')[0]} change?
          </label>
          <div className="fc-quick">
            {QUICK_NOTES.map((n) => (
              <button key={n} type="button" className="fc-quick-chip" onClick={() => setNote(n)}>
                {n}
              </button>
            ))}
          </div>
          <textarea id={`note-${p.id}`} className="input" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Your note goes to the author with the post…" />
          <div className="fc-rcard-actions">
            <button className="btn btn-secondary" onClick={() => setBack(false)}>
              Cancel
            </button>
            <button className="btn btn-danger" disabled={note.trim().length < 3 || sendBack.isPending} onClick={() => sendBack.mutate(undefined)}>
              {sendBack.isPending ? 'Sending…' : 'Send back'}
            </button>
          </div>
        </div>
      ) : (
        <div className="fc-rcard-actions">
          <button className="btn btn-secondary" onClick={() => setBack(true)}>
            <Icon name="reply" size={15} />
            Send back
          </button>
          <button className="btn fc-approve" disabled={approve.isPending} onClick={() => approve.mutate(undefined)}>
            <Icon name="check" size={15} />
            {approve.isPending ? 'Publishing…' : 'Approve & publish'}
          </button>
        </div>
      )}
    </article>
  );
}
