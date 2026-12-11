import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NoticeDetail } from '@lexisora/shared';
import { fileUrl, HttpError } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { Avatar, ConfirmDialog, ErrorBlock, Loading, Tag } from '@/components/ui';
import { Icon } from '@/components/icons';
import { dayMonthOf, dayMonthTime, fileSize, wpApi, wpKeys } from '../api';
import { SafeHtml } from './RichText';

const LIVE = ['PUBLISHED', 'EXPIRED'];

export function statusLabel(n: Pick<NoticeDetail, 'status' | 'publishAt'>): string {
  switch (n.status) {
    case 'DRAFT':
      return 'Draft';
    case 'SCHEDULED':
      return `Scheduled · ${dayMonthTime(n.publishAt)}`;
    case 'EXPIRED':
      return 'Expired';
    case 'ARCHIVED':
      return 'Archived';
    default:
      return 'Published';
  }
}

/** Notice detail drawer: full body, attachments, author; opening it marks the notice read. */
export function NoticeDrawer({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit?: (n: NoticeDetail) => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const { data: n, isLoading, error, refetch } = useQuery({ queryKey: wpKeys.notice(id), queryFn: () => wpApi.notice(id) });
  const marked = useRef<string | null>(null);
  const [confirm, setConfirm] = useState<'archive' | 'delete' | 'empty' | null>(null);
  const { toast, toastError } = useToast();

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !confirm && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, confirm]);

  useEffect(() => {
    if (!n || marked.current === n.id) return;
    marked.current = n.id;
    if (LIVE.includes(n.status) && n.myRead === false) {
      wpApi
        .readNotice(n.id)
        .then(() => {
          void qc.invalidateQueries({ queryKey: wpKeys.notices });
          void qc.invalidateQueries({ queryKey: wpKeys.dashboard });
        })
        .catch(() => undefined);
    }
  }, [n, qc]);

  const inv = [wpKeys.notices, wpKeys.dashboard];
  // Ask the server first (force=false); an empty audience comes back as 409 and we confirm, like the form does (L8).
  const publish = useMutation({
    // "Publish now" means now: the server skips a future publish time instead of re-scheduling.
    mutationFn: (force: boolean) => wpApi.publishNotice(id, force, true),
    onSuccess: (r) => {
      for (const k of inv) void qc.invalidateQueries({ queryKey: k });
      toast(r.status === 'SCHEDULED' ? 'Notice scheduled' : 'Notice published');
    },
    onError: (e) => (e instanceof HttpError && e.code === 'NOTICE_AUDIENCE_EMPTY' ? setConfirm('empty') : toastError(e)),
  });
  const unschedule = useAction(() => wpApi.unscheduleNotice(id), { success: 'Moved back to drafts', invalidate: inv });
  const archive = useAction(() => wpApi.archiveNotice(id), { success: 'Notice archived', invalidate: inv, onSuccess: onClose });
  const remove = useAction(() => wpApi.deleteNotice(id), { success: 'Draft deleted', invalidate: inv, onSuccess: onClose });
  const pin = useAction((on: boolean) => wpApi.pinNotice(id, on), { success: (_r, on) => (on ? 'Pinned to top' : 'Unpinned'), invalidate: inv });

  const live = !!n && LIVE.includes(n.status);
  const draft = !!n && (n.status === 'DRAFT' || n.status === 'SCHEDULED');

  // Portalled to <body> so the app's sticky top bar cannot cover the drawer's header.
  return createPortal(
    // A click on the dimmed area beside the panel closes it, like Escape; not while a confirm dialog is up.
    <div className="wp-drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !confirm && onClose()}>
      <aside className="wp-drawer nd" role="dialog" aria-modal aria-label="Notice" onMouseDown={(e) => e.stopPropagation()} data-screen-label="Notice detail">
        {isLoading && <Loading />}
        {error && <ErrorBlock error={error} retry={() => void refetch()} />}
        {!n && (
          <div className="nd-close-only">
            <button className="nd-close" onClick={onClose} aria-label="Close">
              <Icon name="xCircle" size={18} />
            </button>
          </div>
        )}
        {n && (
          <>
            <header className={`nd-hero${n.visibility === 'GLOBAL' ? '' : ' team'}`}>
              <svg className="nd-hero-art" viewBox="0 0 220 180" aria-hidden="true">
                <g fill="none" stroke="currentColor" strokeWidth="1.2">
                  <circle cx="160" cy="40" r="36" />
                  <circle cx="160" cy="40" r="64" />
                  <circle cx="160" cy="40" r="92" strokeDasharray="3 6" />
                </g>
              </svg>
              <div className="nd-hero-top">
                <span className="nd-scope" aria-hidden="true">
                  <Icon name={n.visibility === 'GLOBAL' ? 'globe' : 'users'} size={22} />
                </span>
                <div className="nd-tags">
                  <Tag tone={n.visibility === 'GLOBAL' ? 'accent' : 'outline'}>{n.visibility === 'GLOBAL' ? 'Global' : 'Team'}</Tag>
                  {n.pinned && (
                    <span className="nb-chip pin">
                      <Icon name="pin" size={12} />
                      Pinned
                    </span>
                  )}
                  {n.status !== 'PUBLISHED' && <Tag tone={n.status === 'EXPIRED' || n.status === 'ARCHIVED' ? 'neutral' : 'outline'}>{statusLabel(n)}</Tag>}
                </div>
                <button className="nd-close" onClick={onClose} aria-label="Close">
                  <Icon name="xCircle" size={18} />
                </button>
              </div>
              <h3 className="nd-title">{n.title}</h3>
              <div className="nd-meta">
                <span>
                  <Icon name="users" size={13} />
                  {n.audienceLabel}
                </span>
                <span>
                  <Icon name="calendar" size={13} />
                  {n.publishedAt ? dayMonthOf(n.publishedAt) : statusLabel(n)}
                </span>
                {n.editedAt && (
                  <span>
                    <Icon name="pen" size={13} />
                    edited {dayMonthOf(n.editedAt)}
                  </span>
                )}
                {n.expiresAt && (
                  <span>
                    <Icon name="clock" size={13} />
                    until {dayMonthTime(n.expiresAt)}
                  </span>
                )}
              </div>
            </header>

            <div className="nd-body">
              <div className="nd-author">
                <Avatar name={n.authorName} size={42} />
                <div>
                  <div className="nd-author-name">{n.authorName}</div>
                  {n.authorTitle && <div className="nd-author-title">{n.authorTitle}</div>}
                </div>
              </div>

              <div className="nd-message">{n.bodyHtml ? <SafeHtml html={n.bodyHtml} /> : <div className="faint">No message — see the attachment.</div>}</div>

              {n.attachments.length > 0 && (
                <section>
                  <div className="nd-sec-title">
                    <Icon name="fileText" size={14} />
                    Attachments
                  </div>
                  <div className="nd-files">
                    {n.attachments.map((a) => (
                      <div key={a.fileId} className="nd-file">
                        <span className="nd-file-ic" aria-hidden="true">
                          <Icon name="fileText" size={20} />
                        </span>
                        <span className="nd-file-main">
                          <span className="nd-file-name">{a.name}</span>
                          <span className="nd-file-size">{fileSize(a.sizeBytes)}</span>
                        </span>
                        <a className="btn btn-soft btn-sm" href={fileUrl(a.fileId)} target="_blank" rel="noreferrer">
                          Open
                          <Icon name="arrowRight" size={13} />
                        </a>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {n.canManage && (
                <div className="nd-actions">
                  {n.status !== 'ARCHIVED' && onEdit && (
                    <button className="btn btn-secondary btn-sm" onClick={() => onEdit(n)}>
                      <Icon name="pen" size={14} />
                      Edit
                    </button>
                  )}
                  {draft && (
                    <button className="btn btn-primary btn-sm" disabled={publish.isPending} onClick={() => publish.mutate(false)}>
                      <Icon name="megaphone" size={14} />
                      Publish now
                    </button>
                  )}
                  {n.status === 'SCHEDULED' && (
                    <button className="btn btn-secondary btn-sm" disabled={unschedule.isPending} onClick={() => unschedule.mutate(undefined)}>
                      Unschedule
                    </button>
                  )}
                  {n.status === 'PUBLISHED' && can('notices.publish.global') && (
                    <button className="btn btn-secondary btn-sm" disabled={pin.isPending} onClick={() => pin.mutate(!n.pinned)}>
                      <Icon name="pin" size={14} />
                      {n.pinned ? 'Unpin' : 'Pin to top'}
                    </button>
                  )}
                  {live && (
                    <button className="btn btn-ghost btn-sm" onClick={() => setConfirm('archive')}>
                      <Icon name="archive" size={14} />
                      Archive
                    </button>
                  )}
                  {draft && (
                    <button className="btn btn-danger btn-sm" onClick={() => setConfirm('delete')}>
                      Delete draft
                    </button>
                  )}
                </div>
              )}
              {n.canManage && live && <Receipts id={n.id} />}
            </div>
          </>
        )}
      </aside>
      {confirm === 'empty' && n && (
        <ConfirmDialog
          title="Nobody is in this audience yet"
          body="The selected teams have no active members right now. People who join later will still receive this notice. Publish anyway?"
          confirmLabel="Publish anyway"
          busy={publish.isPending}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            publish.mutate(true);
          }}
        />
      )}
      {(confirm === 'archive' || confirm === 'delete') && n && (
        <ConfirmDialog
          title={confirm === 'archive' ? 'Archive this notice?' : 'Delete this draft?'}
          body={confirm === 'archive' ? 'It will be hidden from the notice board and dashboards. Read receipts are kept.' : 'The draft and its attachments list will be removed.'}
          confirmLabel={confirm === 'archive' ? 'Archive' : 'Delete'}
          danger={confirm === 'delete'}
          busy={archive.isPending || remove.isPending}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            if (confirm === 'archive') archive.mutate(undefined);
            else remove.mutate(undefined);
          }}
        />
      )}
    </div>,
    document.body,
  );
}

/** Read receipts — "Read 112 / 128", who has / hasn't read, "Remind unread" (24 h throttle). */
function Receipts({ id }: { id: string }) {
  const [tab, setTab] = useState<'read' | 'unread'>('unread');
  const { data, isLoading } = useQuery({ queryKey: wpKeys.receipts(id), queryFn: () => wpApi.receipts(id) });
  const remind = useAction(() => wpApi.remindUnread(id), {
    success: (r) => (r.reminded ? `Reminder sent to ${r.reminded} ${r.reminded === 1 ? 'person' : 'people'}` : 'Everyone has read it'),
    invalidate: [wpKeys.receipts(id)],
  });
  if (isLoading || !data) return <Loading />;
  const list = tab === 'read' ? data.read : data.unread;
  const pct = data.recipientCount ? Math.round((data.readCount / data.recipientCount) * 100) : 0;
  return (
    <section className="wp-receipts nd-receipts" aria-label="Read receipts">
      <div className="row-between">
        <div>
          <div className="kicker">Read receipts</div>
          <div className="serif tnum" style={{ fontSize: 26 }}>
            Read {data.readCount} / {data.recipientCount}
          </div>
        </div>
        <button className="btn btn-secondary btn-sm" disabled={!data.canRemind || remind.isPending} onClick={() => remind.mutate(undefined)} title={data.canRemind ? undefined : data.lastRemindedAt ? `Last reminder ${dayMonthTime(data.lastRemindedAt)} — once every 24 hours` : 'Everyone has read it'}>
          <Icon name="bell" size={14} />
          Remind unread
        </button>
      </div>
      <div className="nd-progress" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="ptabs">
        {([
          { value: 'unread' as const, label: 'Not yet read', n: data.unread.length },
          { value: 'read' as const, label: 'Read', n: data.read.length },
        ]).map((t) => (
          <button key={t.value} type="button" className={`ptab${tab === t.value ? ' on' : ''}`} aria-pressed={tab === t.value} onClick={() => setTab(t.value)}>
            <span>{t.label}</span>
            <span className="ptab-count">{t.n}</span>
          </button>
        ))}
      </div>
      <div>
        {list.map((p) => (
          <div key={p.employeeId} className="wp-person">
            <Avatar name={p.name} initials={p.initials} size={26} />
            <span className="grow">
              {p.name}
              {p.department && <span className="faint"> · {p.department}</span>}
              {p.exited && <span className="faint"> · left</span>}
            </span>
            <span className="faint tnum" style={{ fontSize: 12 }}>
              {p.readAt ? dayMonthTime(p.readAt) : ''}
            </span>
          </div>
        ))}
        {!list.length && <div className="faint" style={{ fontSize: 13, padding: '8px 0' }}>{tab === 'read' ? 'Nobody has opened it yet.' : 'Everyone has read it.'}</div>}
      </div>
    </section>
  );
}
