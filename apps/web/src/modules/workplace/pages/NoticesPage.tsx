import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { noticeReadLabel, WP_EVENT_KIND_LABEL, WP_EVENT_KINDS, type CompanyEventRow, type NoticeDetail, type NoticeRow, type NoticeTab, type QuoteRow } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { onRealtime } from '@/lib/socket';
import { Check, ConfirmDialog, ErrorBlock, Loading, Tag } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { DataTable, Pager, type Column } from '@/components/table';
import { FormModal, type FieldDef } from '@/components/form';
import { dayMonthOf, dayMonthTime, fromLocalInput, toLocalInput, wpApi, wpKeys } from '../api';
import { NoticeDrawer, statusLabel } from '../components/NoticeDrawer';
import { NoticeFormModal } from '../components/NoticeForm';
import '../workplace.css';

type PageTab = NoticeTab | 'events' | 'quotes';
const PAGE_SIZE = 25;
const EVENT_ICON: Record<string, IconName> = { TOWN_HALL: 'megaphone', CELEBRATION: 'gift', TRAINING: 'graduation', OTHER: 'calendar' };

/** Notice board — GEN.notices + FORMS.notice (spec §2), with Events and Thought of the day tabs. */
export default function NoticesPage() {
  const can = useCan();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const canPublish = can('notices.publish.global') || can('notices.publish.team');
  const tab = (params.get('tab') as PageTab) || 'all';
  const openId = params.get('open');
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ notice: NoticeDetail | null } | null>(null);

  const setTab = (t: PageTab) => {
    setPage(1);
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('tab', t);
      n.delete('open');
      return n;
    });
  };
  const setOpen = (id: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (id) n.set('open', id);
      else n.delete('open');
      return n;
    });

  const listTab: NoticeTab = tab === 'events' || tab === 'quotes' ? 'all' : tab;
  const list = useQuery({ queryKey: wpKeys.noticeList(listTab, page), queryFn: () => wpApi.notices({ tab: listTab, page, pageSize: PAGE_SIZE }), enabled: tab !== 'events' && tab !== 'quotes' });
  const counts = list.data?.counts;

  useEffect(() => onRealtime('notice:new', () => void qc.invalidateQueries({ queryKey: wpKeys.notices })), [qc]);
  useEffect(() => onRealtime('notice:receipt', () => void qc.invalidateQueries({ queryKey: wpKeys.notices })), [qc]);

  const tabs: { value: PageTab; label: string; icon: IconName }[] = [
    { value: 'all', label: 'All', icon: 'layers' },
    { value: 'global', label: 'Global', icon: 'globe' },
    // HR / Admin see every team notice there (L7); everyone else, the notices for their own teams.
    { value: 'teams', label: can('notices.publish.global') ? 'Team notices' : 'My teams', icon: 'users' },
    ...(canPublish ? [{ value: 'drafts' as const, label: 'Drafts & scheduled', icon: 'pen' as IconName }] : []),
    { value: 'events', label: 'Events', icon: 'calendar' },
    ...(can('quotes.manage') ? [{ value: 'quotes' as const, label: 'Thought of the day', icon: 'sparkle' as IconName }] : []),
  ];
  const countOf = (t: PageTab) => (t === 'events' || t === 'quotes' ? undefined : counts?.[t]);
  const empty = tab === 'drafts' ? 'No drafts or scheduled notices.' : tab === 'teams' ? 'No team notices for your teams yet.' : 'No notices yet.';

  return (
    <div data-screen-label="Notice board" className="stack" style={{ gap: 18 }}>
      <section className="phero">
        <svg className="phero-art" viewBox="0 0 220 180" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="150" cy="70" r="38" />
            <circle cx="150" cy="70" r="66" />
            <circle cx="150" cy="70" r="94" strokeDasharray="3 6" />
          </g>
        </svg>
        <div className="phero-main">
          <span className="phero-ic" aria-hidden="true">
            <Icon name="megaphone" size={26} />
          </span>
          <div className="phero-text">
            <h2>Notice board</h2>
            <p>Global notices reach everyone. Team-specific notices are visible only to the selected department or project.</p>
          </div>
          {canPublish && (
            <button className="btn btn-primary" onClick={() => setForm({ notice: null })}>
              <Icon name="plus" size={17} />
              Publish notice
            </button>
          )}
        </div>
      </section>

      <div className="ptabs" role="tablist" aria-label="Notice board sections">
        {tabs.map((t) => {
          const n = countOf(t.value);
          return (
            <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} className={`ptab${tab === t.value ? ' on' : ''}`} onClick={() => setTab(t.value)}>
              <Icon name={t.icon} size={15} />
              <span>{t.label}</span>
              {!!n && <span className="ptab-count">{n}</span>}
            </button>
          );
        })}
      </div>

      {tab === 'events' && <EventsTab focusId={params.get('event')} />}
      {tab === 'quotes' && can('quotes.manage') && <QuotesTab />}
      {tab !== 'events' && tab !== 'quotes' && (
        <>
          {list.error && <ErrorBlock error={list.error} retry={() => void list.refetch()} />}
          {list.isLoading && !list.data ? (
            <Loading label="Loading notices…" />
          ) : list.data?.items.length ? (
            <ul className="nb-list">
              {list.data.items.map((r) => (
                <li key={r.id}>
                  <NoticeCard r={r} onOpen={() => setOpen(r.id)} />
                </li>
              ))}
            </ul>
          ) : (
            list.data && (
              <div className="nb-empty">
                <span className="nb-empty-ic" aria-hidden="true">
                  <Icon name="megaphone" size={28} />
                </span>
                <p>{empty}</p>
              </div>
            )
          )}
          {list.data && list.data.total > PAGE_SIZE && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />}
        </>
      )}

      {openId && (
        <NoticeDrawer
          id={openId}
          onClose={() => setOpen(null)}
          onEdit={(n) => {
            setOpen(null);
            setForm({ notice: n });
          }}
        />
      )}
      {form && <NoticeFormModal notice={form.notice} onClose={() => setForm(null)} onSaved={(n) => n.status === 'DRAFT' && tab !== 'drafts' && canPublish && setTab('drafts')} />}
    </div>
  );
}

/** One notice: scope icon, title with pinned / attachment / new marks, visibility · audience · published, read state. */
function NoticeCard({ r, onOpen }: { r: NoticeRow; onOpen: () => void }) {
  const global = r.visibility === 'GLOBAL';
  const unread = r.myRead === false && r.status === 'PUBLISHED';
  const read = noticeReadLabel(r);
  return (
    <button type="button" className={`nb-card${unread ? ' unread' : ''}${r.pinned ? ' pinned' : ''}`} onClick={onOpen}>
      <span className={`nb-av${global ? '' : ' team'}`} aria-hidden="true">
        <Icon name={global ? 'globe' : 'users'} size={21} />
      </span>
      <span className="nb-main">
        <span className="nb-title">
          {r.title}
          {unread && <span className="wp-dot" title="New" />}
        </span>
        <span className="nb-meta">
          <Tag tone={global ? 'accent' : 'outline'}>{global ? 'Global' : 'Team'}</Tag>
          {r.pinned && (
            <span className="nb-chip pin">
              <Icon name="pin" size={12} />
              Pinned
            </span>
          )}
          {r.hasAttachment && (
            <span className="nb-chip" title="Has attachments">
              <Icon name="fileText" size={12} />
              attachment
            </span>
          )}
          <span className="nb-aud" title={r.audienceLabel}>
            <Icon name="users" size={13} />
            {r.audienceLabel}
          </span>
          {r.status === 'DRAFT' || r.status === 'SCHEDULED' ? (
            <Tag tone="outline">{statusLabel(r)}</Tag>
          ) : (
            <span className="nb-date">
              <Icon name="calendar" size={13} />
              {dayMonthOf(r.publishedAt)}
              {r.status === 'EXPIRED' && (
                <>
                  {' '}
                  <Tag tone="neutral">Expired</Tag>
                </>
              )}
            </span>
          )}
        </span>
      </span>
      <span className="nb-read">{read.tone === 'plain' ? <span className="tnum">{read.text}</span> : <Tag tone={read.tone}>{read.text}</Tag>}</span>
      <span className="db-go" aria-hidden="true">
        <Icon name="arrowRight" size={14} />
      </span>
    </button>
  );
}

// ── Events (company events + birthdays & anniversaries) ───────────────────

/** `min` (a datetime-local value) greys out past days and times in the Starts / Ends pickers. */
const eventFields = (min: string): FieldDef[] => [
  { name: 'title', label: 'Event', type: 'text', span: 2, required: true, placeholder: 'e.g. Town hall' },
  { name: 'kind', label: 'Type', type: 'select', required: true, options: WP_EVENT_KINDS.map((k) => ({ value: k, label: WP_EVENT_KIND_LABEL[k] })) },
  { name: 'location', label: 'Where', type: 'text', placeholder: 'e.g. Terrace · Mumbai HQ' },
  { name: 'startsAt', label: 'Starts', type: 'datetime', required: true, min },
  { name: 'endsAt', label: 'Ends', type: 'datetime', min },
  { name: 'description', label: 'Details', type: 'area' },
];

/** No past dates for a new event. Editing keeps an already-saved start (an event that began earlier can still be corrected). */
function checkEventDates(v: { startsAt?: string; endsAt?: string }, savedStart: string | null) {
  const now = toLocalInput(new Date().toISOString());
  if (v.startsAt && v.startsAt < now && v.startsAt !== savedStart) throw new Error('The start date and time cannot be in the past');
  if (v.endsAt && v.endsAt < now) throw new Error('The end date and time cannot be in the past');
  if (v.startsAt && v.endsAt && v.endsAt <= v.startsAt) throw new Error('The event must end after it starts');
}

function EventsTab({ focusId }: { focusId: string | null }) {
  const can = useCan();
  const manage = can('notices.publish.global');
  const events = useQuery({ queryKey: wpKeys.events, queryFn: () => wpApi.events(60) });
  const cel = useQuery({ queryKey: wpKeys.celebrations, queryFn: () => wpApi.celebrations(14) });
  const [form, setForm] = useState<{ row: CompanyEventRow | null } | null>(null);
  const [cancel, setCancel] = useState<CompanyEventRow | null>(null);
  const [remove, setRemove] = useState<CompanyEventRow | null>(null);
  const inv = [wpKeys.events, wpKeys.dashboard];
  const save = useAction(
    (a: { id?: string; body: Parameters<typeof wpApi.createEvent>[0] }) => (a.id ? wpApi.updateEvent(a.id, a.body) : wpApi.createEvent(a.body)),
    { success: (_r, a) => (a.id ? 'Event updated' : 'Event added'), invalidate: inv },
  );
  const doCancel = useAction((id: string) => wpApi.cancelEvent(id), { success: 'Event cancelled', invalidate: inv });
  const doDelete = useAction((id: string) => wpApi.deleteEvent(id), { success: 'Event deleted', invalidate: inv });
  // Deep link from the "New event" alert: bring the event into view.
  useEffect(() => {
    if (focusId && events.data?.some((e) => e.id === focusId)) document.getElementById(`ev-${focusId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusId, events.data]);

  return (
    <div className="nb-events">
      <section className="pcard">
        <div className="pcard-h">
          <IconTile name="calendar" size={32} />
          <h3>Company events</h3>
          {manage && (
            <div className="end">
              <button className="btn btn-soft btn-sm" onClick={() => setForm({ row: null })}>
                <Icon name="plus" size={14} />
                Add event
              </button>
            </div>
          )}
        </div>
        {events.error && <ErrorBlock error={events.error} retry={() => void events.refetch()} />}
        {events.isLoading && <Loading />}
        {!!events.data?.length && (
          <ul className="nb-evs">
            {events.data.map((e) => (
              <li key={e.id} id={`ev-${e.id}`} aria-current={e.id === focusId || undefined} className={`nb-ev k-${e.kind.toLowerCase()}${e.cancelled ? ' cancelled' : ''}`} style={e.id === focusId ? { outline: '2px solid var(--accent, #2563eb)', outlineOffset: 2, borderRadius: 12 } : undefined}>
                <span className="nb-ev-ic" aria-hidden="true">
                  <Icon name={EVENT_ICON[e.kind] ?? 'calendar'} size={19} />
                </span>
                <span className="nb-ev-main">
                  <span className={`nb-ev-title${e.cancelled ? ' wp-strike' : ''}`}>{e.title}</span>
                  <span className="nb-meta">
                    <span className={`nb-date${e.cancelled ? ' wp-strike' : ''}`}>
                      <Icon name="clock" size={13} />
                      {e.when}
                    </span>
                    <span className="nb-aud">
                      <Icon name="mapPin" size={13} />
                      {e.location ?? <span className="faint">—</span>}
                    </span>
                  </span>
                </span>
                {e.cancelled ? <Tag tone="danger">Cancelled</Tag> : <Tag tone={e.kind === 'TOWN_HALL' ? 'accent' : 'neutral'}>{WP_EVENT_KIND_LABEL[e.kind]}</Tag>}
                {manage && (
                  <span className="nb-ev-acts">
                    {!e.cancelled && (
                      <>
                        <button className="btn btn-ghost btn-sm" onClick={() => setForm({ row: e })}>
                          Edit
                        </button>
                        <button className="btn btn-ghost btn-sm" onClick={() => setCancel(e)}>
                          Cancel
                        </button>
                      </>
                    )}
                    <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setRemove(e)}>
                      Delete
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {events.data && !events.data.length && <div className="db-muted">No events in the next 60 days.</div>}
      </section>
      <section className="pcard db-party">
        <div className="pcard-h">
          <IconTile name="cake" size={32} />
          <h3>Birthdays &amp; anniversaries</h3>
        </div>
        {!!cel.data?.length && (
          <ul className="db-events">
            {cel.data.map((c) => (
              <li key={c.id} className="db-event">
                <span className={`db-event-ic k-${c.kind.toLowerCase()}`}>
                  <Icon name={c.kind === 'ANNIVERSARY' ? 'award' : c.kind === 'BIRTHDAY' ? 'cake' : 'calendar'} size={17} />
                </span>
                <span className="db-event-what">{c.what}</span>
                <span className="db-event-when">{c.when}</span>
              </li>
            ))}
          </ul>
        )}
        {cel.data && !cel.data.length && <div className="db-muted">None in the next two weeks.</div>}
      </section>
      {form && (
        <FormModal
          title={form.row ? 'Edit event' : 'Add event'}
          fields={eventFields(form.row ? [toLocalInput(form.row.startsAt), toLocalInput(new Date().toISOString())].sort()[0]! : toLocalInput(new Date().toISOString()))}
          submitLabel={form.row ? 'Save' : 'Add event'}
          initial={
            form.row
              ? { title: form.row.title, kind: form.row.kind, location: form.row.location ?? '', startsAt: toLocalInput(form.row.startsAt), endsAt: toLocalInput(form.row.endsAt), description: form.row.description ?? '' }
              : { kind: 'TOWN_HALL' }
          }
          onSubmit={(v) => {
            checkEventDates(v, form.row ? toLocalInput(form.row.startsAt) : null);
            return save.mutateAsync({
              id: form.row?.id,
              body: { title: v.title, kind: v.kind, location: v.location, description: v.description, startsAt: fromLocalInput(v.startsAt) ?? '', endsAt: fromLocalInput(v.endsAt) },
            });
          }}
          onClose={() => setForm(null)}
        />
      )}
      {cancel && (
        <ConfirmDialog
          title={`Cancel ${cancel.title}?`}
          body="It stays listed here as cancelled until its day has passed, and disappears from dashboards straight away."
          confirmLabel="Cancel event"
          danger
          busy={doCancel.isPending}
          onClose={() => setCancel(null)}
          onConfirm={() => {
            doCancel.mutate(cancel.id);
            setCancel(null);
          }}
        />
      )}
      {remove && (
        <ConfirmDialog
          title={`Delete ${remove.title}?`}
          body="The event is removed for everyone. To keep a record that it was called off, cancel it instead."
          confirmLabel="Delete event"
          danger
          busy={doDelete.isPending}
          onClose={() => setRemove(null)}
          onConfirm={() => {
            doDelete.mutate(remove.id);
            setRemove(null);
          }}
        />
      )}
    </div>
  );
}

// ── Thought of the day (quotes.manage) ─────────────────────────────────────

const QUOTE_FIELDS: FieldDef[] = [
  { name: 'text', label: 'Quote', type: 'area', required: true, placeholder: 'Up to 280 characters' },
  { name: 'author', label: 'Author', type: 'text', placeholder: 'Optional' },
  { name: 'scheduledFor', label: 'Show on a specific day', type: 'date', hint: 'Leave empty to add it to the daily rotation' },
  { name: 'active', label: 'Active', type: 'checkbox' },
];

function QuotesTab() {
  const q = useQuery({ queryKey: wpKeys.quotes, queryFn: wpApi.quotes });
  const [form, setForm] = useState<{ row: QuoteRow | null } | null>(null);
  const [del, setDel] = useState<QuoteRow | null>(null);
  const inv = [wpKeys.quotes, wpKeys.dashboard];
  const save = useAction(
    (a: { id?: string; body: Parameters<typeof wpApi.createQuote>[0] }) => (a.id ? wpApi.updateQuote(a.id, a.body) : wpApi.createQuote(a.body)),
    { success: (_r, a) => (a.id ? 'Quote updated' : 'Quote added'), invalidate: inv },
  );
  const toggle = useAction((a: { id: string; active: boolean }) => wpApi.updateQuote(a.id, { active: a.active }), { success: (_r, a) => (a.active ? 'Quote back in rotation' : 'Quote paused'), invalidate: inv });
  const remove = useAction((id: string) => wpApi.deleteQuote(id), { success: 'Quote deleted', invalidate: inv });
  const today = q.data?.find((x) => x.isToday);
  const pool = (q.data ?? []).filter((x) => x.active && !x.scheduledFor).length;

  const cols: Column<QuoteRow>[] = [
    {
      key: 'text',
      header: 'Quote',
      render: (r) => (
        <span className="serif" style={{ fontStyle: 'italic' }}>
          {r.text}
          {r.isToday && (
            <>
              {' '}
              <Tag tone="accent">Today</Tag>
            </>
          )}
        </span>
      ),
    },
    { key: 'author', header: 'Author', render: (r) => r.author ?? <span className="faint">—</span> },
    { key: 'when', header: 'Shows', render: (r) => (r.scheduledFor ? dayMonthOf(`${r.scheduledFor}T06:30:00Z`) : <span className="faint">Rotation</span>) },
    { key: 'active', header: 'Active', render: (r) => <Check checked={r.active} onChange={(on) => toggle.mutate({ id: r.id, active: on })} label="Active" /> },
    {
      key: 'act',
      header: '',
      render: (r) => (
        <span className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => setForm({ row: r })}>
            Edit
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setDel(r)}>
            Delete
          </button>
        </span>
      ),
    },
  ];

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row-between">
        <div className="note" style={{ flex: 1, minWidth: 260 }}>
          Everyone sees the same thought on a given day. A quote scheduled for a date wins; otherwise the dashboard rotates through the {pool} active quote{pool === 1 ? '' : 's'} in the pool.
          {today && (
            <>
              {' '}
              Today: <em>“{today.text}”</em>
            </>
          )}
        </div>
        <button className="btn btn-secondary" onClick={() => setForm({ row: null })}>
          Add quote
        </button>
      </div>
      {q.error && <ErrorBlock error={q.error} retry={() => void q.refetch()} />}
      <section className="pcard">
        <div className="pcard-h">
          <IconTile name="sparkle" size={32} />
          <h3>Thought of the day</h3>
        </div>
        <div className="ptable">
          <DataTable columns={cols} rows={q.data} rowKey={(r) => r.id} loading={q.isLoading} empty="No quotes yet — the dashboard falls back to the default set." />
        </div>
      </section>
      {form && (
        <FormModal
          title={form.row ? 'Edit quote' : 'Add quote'}
          fields={QUOTE_FIELDS}
          submitLabel={form.row ? 'Save' : 'Add quote'}
          initial={form.row ? { text: form.row.text, author: form.row.author ?? '', scheduledFor: form.row.scheduledFor ?? '', active: form.row.active } : { active: true }}
          onSubmit={(v) => save.mutateAsync({ id: form.row?.id, body: { text: String(v.text ?? ''), author: v.author || null, scheduledFor: v.scheduledFor || null, active: !!v.active } })}
          onClose={() => setForm(null)}
        />
      )}
      {del && (
        <ConfirmDialog
          title="Delete this quote?"
          body={`“${del.text}”`}
          confirmLabel="Delete"
          danger
          busy={remove.isPending}
          onClose={() => setDel(null)}
          onConfirm={() => {
            remove.mutate(del.id);
            setDel(null);
          }}
        />
      )}
    </div>
  );
}
