import { zoneOffsetMinutes } from '@lexisora/shared';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { FacilityRow, FrontDeskCard, RoomAvailability, RoomRow, VisitorPassResult } from '@lexisora/shared';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, HealthPill, Monogram, Person, PillTabs, SearchBox, SectionHead, StatTiles, WorkHero, hueOf, type Health } from '@/components/premium';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Pills, Seg } from '@/components/ui';
import { FormModal, MultiSelect, type FieldDef } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { hubApi, hubKeys, istTodayKey, type FacilityQuery } from '../api-b';
import '../workplace.css';
import '../hub.css';
import './facility.css';

type Tab = 'bookings' | 'visitors' | 'frontdesk' | 'rooms';
type BookingDraft = { roomId?: string; date?: string; from?: string; to?: string };
type AvailRoom = RoomAvailability['rooms'][number];

const SLOT_MIN = 15;
const DAY_FROM = 8 * 60;
const DAY_TO = 21 * 60;

const toMin = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Minutes since midnight, IST. */
function nowMin(): number {
  const ist = new Date(Date.now() + zoneOffsetMinutes(new Date()) * 60_000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}
/** Next quarter hour from now (IST), clamped to the bookable day. */
function nextQuarter(): string {
  const m = Math.ceil(nowMin() / SLOT_MIN) * SLOT_MIN;
  return toHHMM(Math.min(Math.max(m, DAY_FROM + 60), DAY_TO - 60));
}
const plus = (t: string, mins: number) => toHHMM(Math.min(toMin(t) + mins, DAY_TO));
/** "2026-12-02" ± n days. */
function shiftDay(key: string, n: number): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dayTitle(key: string): { title: string; sub: string } {
  const today = istTodayKey();
  const d = new Date(`${key}T00:00:00Z`);
  const sub = `${WEEKDAY[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}`;
  if (key === today) return { title: 'Today', sub };
  if (key === shiftDay(today, 1)) return { title: 'Tomorrow', sub };
  if (key === shiftDay(today, -1)) return { title: 'Yesterday', sub };
  return { title: sub, sub: key < today ? 'Past' : 'Upcoming' };
}
const fmtDur = (mins: number) => (mins < 60 ? `${mins} min` : mins % 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins / 60}h`);
const initials = (s: string) => s.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?';
const hueStyle = (seed: string) => ({ '--h': hueOf(seed) }) as CSSProperties;

/** Status → pill colour. Bookings: Booked / Completed / Cancelled. Visitors: Registered … Cancelled. */
const STATUS_KIND: Record<string, Health> = {
  BOOKED: 'good',
  COMPLETED: 'idle',
  CANCELLED: 'bad',
  REGISTERED: 'warn',
  PASS_SENT: 'done',
  CHECKED_IN: 'good',
  CHECKED_OUT: 'idle',
  NO_SHOW: 'bad',
};
const kindOf = (status: string): Health => STATUS_KIND[status] ?? 'idle';

/** Amenity keyword → icon (free text, so match loosely). */
function amenityIcon(a: string): IconName {
  const s = a.toLowerCase();
  if (/video|vc|zoom|teams|meet|conferenc|camera/.test(s)) return 'video';
  if (/tv|screen|display|projector|monitor/.test(s)) return 'monitor';
  if (/white ?board|board|flip/.test(s)) return 'pen';
  if (/phone|speaker|call/.test(s)) return 'phone';
  if (/mic|audio|sound/.test(s)) return 'mic';
  if (/wi-?fi|internet|lan/.test(s)) return 'globe';
  if (/coffee|tea|pantry|water/.test(s)) return 'coffee';
  if (/laptop|hdmi|cable|charg/.test(s)) return 'laptop';
  if (/^a\.?c\.?$|air ?con/.test(s)) return 'leaf';
  return 'check';
}
function Amenities({ items, max }: { items: string[]; max?: number }) {
  if (!items.length) return null;
  const shown = max ? items.slice(0, max) : items;
  return (
    <span className="fc2-amen">
      {shown.map((a) => (
        <span key={a} className="fc2-amen-chip" title={a}>
          <Icon name={amenityIcon(a)} size={12} />
          {a}
        </span>
      ))}
      {max && items.length > max && <span className="fc2-amen-chip is-more">+{items.length - max}</span>}
    </span>
  );
}

/** Live status of a room for today's availability. */
function roomNow(r: AvailRoom, now: number): { kind: Health; label: string; detail: string } {
  const open = toMin(r.openFrom);
  const close = toMin(r.openTo);
  if (now < open) return { kind: 'idle', label: 'Opens later', detail: `Opens at ${r.openFrom}` };
  if (now >= close) return { kind: 'idle', label: 'Closed', detail: `Closed for today · ${r.openFrom} – ${r.openTo}` };
  const cur = r.busy.find((b) => toMin(b.from) <= now && toMin(b.to) > now);
  if (cur) return { kind: 'bad', label: 'In use', detail: `Until ${cur.to} · ${cur.host.split(' ')[0]}` };
  const next = r.busy.filter((b) => toMin(b.from) > now).sort((a, b) => toMin(a.from) - toMin(b.from))[0];
  return next ? { kind: 'good', label: 'Free now', detail: `Free until ${next.from}` } : { kind: 'good', label: 'Free now', detail: `Free until ${r.openTo}` };
}

function EmptyState({ icon, title, children, action }: { icon: IconName; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="fc2-empty">
      <span className="fc2-empty-ic" aria-hidden="true">
        <Icon name={icon} size={26} />
      </span>
      <b>{title}</b>
      {children && <span>{children}</span>}
      {action}
    </div>
  );
}

/** Rooms & visitors — GEN.facility + FORMS.booking / FORMS.visitor (spec §8). */
export default function FacilityPage() {
  const can = useCan();
  const manage = can('facility.manage');
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'bookings';
  const [booking, setBooking] = useState<BookingDraft | null>(null);
  const [visitor, setVisitor] = useState<{ walkIn: boolean } | null>(null);
  const [pass, setPass] = useState<VisitorPassResult | null>(null);
  const set = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
      return n;
    });
  // Counts for the tab labels come from the list endpoint (both tabs share the query shape).
  const countsQ = useQuery({ queryKey: hubKeys.facilityList({ tab: 'bookings', scope: 'all' }), queryFn: () => hubApi.facility({ tab: 'bookings', scope: 'all' }) });
  const counts = countsQ.data?.counts;
  const today = istTodayKey();
  const todayAvail = useQuery({ queryKey: hubKeys.availability(today), queryFn: () => hubApi.availability(today) });
  const now = nowMin();
  const availRooms = todayAvail.data?.rooms ?? [];
  const freeNow = availRooms.filter((r) => roomNow(r, now).label === 'Free now').length;
  const inUse = availRooms.filter((r) => roomNow(r, now).kind === 'bad').length;
  const todayBookings = availRooms.reduce((s, r) => s + r.busy.length, 0);
  const myToday = availRooms.reduce((s, r) => s + r.busy.filter((b) => b.mine).length, 0);

  const tabs: { value: Tab; label: string; icon: IconName; count?: number | null }[] = [
    { value: 'bookings', label: 'Room bookings', icon: 'calendar', count: counts?.bookings ?? null },
    { value: 'visitors', label: 'Visitor log', icon: 'users', count: counts?.visitors ?? null },
    ...(manage ? [{ value: 'frontdesk' as const, label: 'Front desk', icon: 'idCard' as IconName }, { value: 'rooms' as const, label: 'Rooms', icon: 'building' as IconName }] : []),
  ];

  return (
    <div data-screen-label="Rooms & visitors" className="stack wk-page fc2" style={{ gap: 20 }}>
      <WorkHero
        icon="building"
        title="Rooms & visitors"
        sub="Book conference rooms and register visitors to issue e-passes."
        kicker={
          <>
            <Icon name="mapPin" size={13} />
            Workplace · meeting rooms and front desk
          </>
        }
        actions={
          <>
            <button className="btn btn-secondary" onClick={() => setVisitor({ walkIn: false })}>
              <Icon name="userPlus" size={16} />
              Register visitor
            </button>
            <button className="btn btn-primary" onClick={() => setBooking({})}>
              <Icon name="calendarPlus" size={16} />
              Book room
            </button>
          </>
        }
      />

      {(todayAvail.data || counts) && (
        <StatTiles
          items={[
            {
              icon: 'checkCircle',
              tone: freeNow ? 'green' : 'slate',
              label: 'Free right now',
              value: (
                <span className="tnum">
                  {freeNow}
                  <small className="fc2-of"> / {availRooms.length}</small>
                </span>
              ),
              sub: availRooms.length ? (inUse ? `${inUse} room${inUse === 1 ? '' : 's'} in use` : 'Every open room is free') : 'No rooms set up yet',
            },
            { icon: 'calendarCheck', tone: 'amber', label: 'Booked today', value: todayBookings, sub: myToday ? `${myToday} of them yours` : 'None of them yours' },
            { icon: 'calendar', tone: 'blue', label: 'Room bookings', value: counts?.bookings ?? '—', sub: 'Last 7 days and upcoming' },
            { icon: 'users', tone: 'violet', label: 'Visitors', value: counts?.visitors ?? '—', sub: manage ? 'Last 7 days and upcoming' : 'You are hosting' },
          ]}
        />
      )}

      <PillTabs label="Rooms and visitors sections" tabs={tabs} value={tab} onChange={(v) => set({ tab: v === 'bookings' ? null : v, view: null })} />
      {tab === 'bookings' && <BookingsTab onBook={setBooking} avail={todayAvail.data} />}
      {tab === 'visitors' && <VisitorsTab manage={manage} onPass={setPass} onRegister={() => setVisitor({ walkIn: false })} />}
      {tab === 'frontdesk' && manage && <FrontDeskTab onWalkIn={() => setVisitor({ walkIn: true })} />}
      {tab === 'rooms' && manage && <RoomsTab />}
      {booking && <BookRoomModal draft={booking} onClose={() => setBooking(null)} />}
      {visitor && <VisitorModal walkIn={visitor.walkIn} manage={manage} onClose={() => setVisitor(null)} onDone={(r) => { setVisitor(null); setPass(r); }} />}
      {pass && <PassModal result={pass} onClose={() => setPass(null)} />}
    </div>
  );
}

// ── Room bookings ─────────────────────────────────────────────────────────

/** Today's rooms as cards: live free/busy, capacity, amenities and a mini day strip. */
function RoomsNow({ avail, onBook }: { avail: RoomAvailability; onBook: (d: BookingDraft) => void }) {
  const rooms = useQuery({ queryKey: hubKeys.rooms(false), queryFn: () => hubApi.rooms(false) });
  const now = nowMin();
  if (!avail.rooms.length) return null;
  return (
    <div className="fc2-now" aria-label="Rooms right now">
      {avail.rooms.map((r) => {
        const st = roomNow(r, now);
        const meta = rooms.data?.find((x) => x.id === r.id);
        const open = toMin(r.openFrom);
        const span = Math.max(toMin(r.openTo) - open, 1);
        const pct = (m: number) => `${Math.max(0, Math.min(100, ((m - open) / span) * 100))}%`;
        const nowIn = now >= open && now <= toMin(r.openTo);
        return (
          <div key={r.id} className={`fc2-room k-${st.kind}`}>
            <div className="fc2-room-top">
              <Monogram text={initials(r.name)} seed={r.id} size={40} />
              <div className="fc2-room-name">
                <b>{r.name}</b>
                <span>
                  <Icon name="users" size={12} /> {r.capacity} seats{meta?.branch ? ` · ${meta.branch}` : ''}
                </span>
              </div>
              <HealthPill kind={st.kind}>{st.label}</HealthPill>
            </div>
            <div className="fc2-strip" title={`${r.openFrom} – ${r.openTo}`}>
              {r.busy.map((b) => (
                <span
                  key={b.bookingId}
                  className={`fc2-strip-b${b.mine ? ' is-mine' : ''}`}
                  style={{ left: pct(toMin(b.from)), width: `calc(${pct(toMin(b.to))} - ${pct(toMin(b.from))})` }}
                  title={`${b.from} – ${b.to} · ${b.host} · ${b.purpose}`}
                />
              ))}
              {nowIn && <span className="fc2-strip-now" style={{ left: pct(now) }} />}
            </div>
            <div className="fc2-strip-scale">
              <span>{r.openFrom}</span>
              <span>{r.busy.length ? `${r.busy.length} booking${r.busy.length === 1 ? '' : 's'} today` : 'No bookings today'}</span>
              <span>{r.openTo}</span>
            </div>
            <div className="fc2-room-foot">
              <span className="fc2-room-detail">
                <Icon name="clock" size={13} />
                {st.detail}
              </span>
              <button className="btn btn-secondary btn-sm" onClick={() => onBook({ roomId: r.id, date: istTodayKey() })}>
                <Icon name="calendarPlus" size={14} />
                Book
              </button>
            </div>
            {meta && meta.amenities.length > 0 && <Amenities items={meta.amenities} max={4} />}
          </div>
        );
      })}
    </div>
  );
}

function BookingsTab({ onBook, avail }: { onBook: (d: BookingDraft) => void; avail?: RoomAvailability }) {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'day' ? 'day' : 'list';
  const scope = (params.get('scope') as 'mine' | 'all') || 'all';
  const date = params.get('date') ?? '';
  const roomId = params.get('room') ?? '';
  const setP = (k: string, v: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      v ? n.set(k, v) : n.delete(k);
      return n;
    });
  const rooms = useQuery({ queryKey: hubKeys.rooms(false), queryFn: () => hubApi.rooms(false) });
  const q: FacilityQuery = { tab: 'bookings', scope, ...(date ? { date } : {}), ...(roomId ? { roomId } : {}) };
  const list = useQuery({ queryKey: hubKeys.facilityList(q), queryFn: () => hubApi.facility(q), enabled: view === 'list' });
  const [edit, setEdit] = useState<FacilityRow | null>(null);
  const [cancel, setCancel] = useState<FacilityRow | null>(null);
  const [reason, setReason] = useState('');
  const doCancel = useAction((r: FacilityRow) => hubApi.cancelBooking(r.id, reason.trim() || null), { success: (_, r) => `${r.name} booking cancelled`, invalidate: [hubKeys.facility] });
  const dayKey = view === 'day' ? date || istTodayKey() : date;

  const groups = useMemo(() => {
    const m = new Map<string, FacilityRow[]>();
    for (const r of list.data?.items ?? []) m.set(r.dateKey, [...(m.get(r.dateKey) ?? []), r]);
    return [...m.entries()];
  }, [list.data]);
  const today = istTodayKey();
  const now = nowMin();

  return (
    <div className="stack" style={{ gap: 18 }}>
      {view === 'list' && avail && avail.rooms.length > 0 && (
        <div className="pcard">
          <SectionHead icon="building" title="Rooms right now" count={avail.rooms.length} end={<span className="fc2-legend"><i className="is-busy" />Booked <i className="is-mine" />Yours <i className="is-now" />Now</span>} />
          <RoomsNow avail={avail} onBook={onBook} />
        </div>
      )}
      <div className="pcard wk-list-card">
        <SectionHead icon="calendar" title={view === 'day' ? 'Day calendar' : 'Bookings'} count={view === 'list' ? list.data?.items.length : undefined} />
        <div className="wk-filterbar fc2-filters">
          <div className="fc2-filter-group">
            <Seg
              options={[
                { value: 'list', label: <span className="fc2-seg"><Icon name="listChecks" size={14} />List</span> },
                { value: 'day', label: <span className="fc2-seg"><Icon name="grid" size={14} />Day calendar</span> },
              ]}
              value={view}
              onChange={(v) => setP('view', v === 'list' ? null : v)}
            />
            {view === 'list' && <Pills options={[{ value: 'all', label: 'All' }, { value: 'mine', label: 'My bookings' }]} value={scope} onChange={(v) => setP('scope', v === 'all' ? null : v)} />}
          </div>
          <div className="fc2-filter-group">
            {view === 'list' && (
              <label className="fc2-field">
                <Icon name="building" size={15} />
                <select className="input" aria-label="Room" value={roomId} onChange={(e) => setP('room', e.target.value || null)}>
                  <option value="">All rooms</option>
                  {(rooms.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}{r.branch ? ` · ${r.branch}` : ''}</option>)}
                </select>
              </label>
            )}
            {view === 'day' && (
              <button type="button" className="fc2-iconbtn" aria-label="Previous day" onClick={() => setP('date', shiftDay(dayKey, -1))}>
                <Icon name="arrowLeft" size={15} />
              </button>
            )}
            <label className="fc2-field">
              <Icon name="calendar" size={15} />
              <input className="input" type="date" aria-label="Date" value={dayKey} onChange={(e) => setP('date', e.target.value || null)} />
            </label>
            {view === 'day' && (
              <>
                <button type="button" className="fc2-iconbtn" aria-label="Next day" onClick={() => setP('date', shiftDay(dayKey, 1))}>
                  <Icon name="arrowRight" size={15} />
                </button>
                {dayKey !== istTodayKey() && <button className="btn btn-ghost btn-sm" onClick={() => setP('date', null)}>Today</button>}
              </>
            )}
            {view === 'list' && date && (
              <button className="fc2-clear" onClick={() => setP('date', null)}>
                <Icon name="x" size={12} />
                Clear date
              </button>
            )}
          </div>
        </div>
        {view === 'day' ? (
          <DayCalendar date={dayKey} onPick={onBook} />
        ) : list.error ? (
          <ErrorBlock error={list.error} retry={() => void list.refetch()} />
        ) : list.isLoading ? (
          <Loading />
        ) : !groups.length ? (
          <EmptyState
            icon="calendar"
            title={scope === 'mine' ? 'You have no bookings in this range.' : 'No room bookings in this range.'}
            action={
              <button className="btn btn-primary btn-sm" onClick={() => onBook(date ? { date } : {})}>
                <Icon name="calendarPlus" size={14} />
                Book a room
              </button>
            }
          >
            Pick a room and a time — attendees get a calendar invite.
          </EmptyState>
        ) : (
          <div className="fc2-ledger">
            {groups.map(([key, rows]) => {
              const d = dayTitle(key);
              return (
                <div key={key} className={`fc2-day${key === today ? ' is-today' : ''}`}>
                  <div className="fc2-day-h">
                    <b>{d.title}</b>
                    <span>{d.sub}</span>
                    <span className="fc2-day-n">{rows.length}</span>
                  </div>
                  {rows.map((r) => {
                    const live = r.status === 'BOOKED' && key === today && r.from && r.to && toMin(r.from) <= now && toMin(r.to) > now;
                    const done = r.status !== 'BOOKED' || key < today || (key === today && !!r.to && toMin(r.to) <= now);
                    return (
                      <div key={r.id} className={`fc2-line k-${kindOf(r.status)}${done ? ' is-done' : ''}${live ? ' is-live' : ''}`}>
                        <div className="fc2-time">
                          <b className="tnum">{r.from ?? r.time}</b>
                          {r.to && <span className="tnum">{r.to}</span>}
                          {r.from && r.to && <em>{fmtDur(toMin(r.to) - toMin(r.from))}</em>}
                        </div>
                        <div className="fc2-line-main">
                          <Monogram text={initials(r.name)} seed={r.roomId ?? r.name} size={36} />
                          <div className="fc2-line-text">
                            <b>{r.name}</b>
                            <span>{r.purpose}</span>
                          </div>
                        </div>
                        <div className="fc2-line-host">
                          <Person name={r.host} sub="Host" size={28} />
                        </div>
                        <div className="fc2-line-state">
                          {live ? <HealthPill kind="warn">In progress</HealthPill> : <HealthPill kind={kindOf(r.status)}>{r.statusLabel}</HealthPill>}
                        </div>
                        <div className="fc2-line-act">
                          {r.canEdit && (
                            <button className="btn btn-ghost btn-sm" onClick={() => setEdit(r)}>
                              <Icon name="clock" size={14} />
                              Edit time
                            </button>
                          )}
                          {r.canCancel && (
                            <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => { setReason(''); setCancel(r); }}>
                              <Icon name="xCircle" size={14} />
                              Cancel
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {edit && <EditTimeModal row={edit} onClose={() => setEdit(null)} />}
      {cancel && (
        <ConfirmDialog
          title={<DialogTitle icon="xCircle">Cancel {cancel.name} · {cancel.date} {cancel.time}?</DialogTitle>}
          body={
            <div className="stack" style={{ gap: 10 }}>
              <span className="wk-hint">
                <Icon name="send" size={14} />
                Attendees get a cancellation email.
              </span>
              <input className="input" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
            </div>
          }
          confirmLabel="Cancel booking"
          danger
          busy={doCancel.isPending}
          onConfirm={() => doCancel.mutate(cancel, { onSuccess: () => setCancel(null) })}
          onClose={() => setCancel(null)}
        />
      )}
    </div>
  );
}

/** Rooms as columns, 15-minute rows 08:00–21:00; drag over free slots to book. */
function DayCalendar({ date, onPick }: { date: string; onPick: (d: BookingDraft) => void }) {
  const avail = useQuery({ queryKey: hubKeys.availability(date), queryFn: () => hubApi.availability(date) });
  const [sel, setSel] = useState<{ roomId: string; a: number; b: number } | null>(null);
  const dragging = useRef(false);
  const slots = useMemo(() => Array.from({ length: (DAY_TO - DAY_FROM) / SLOT_MIN }, (_, i) => DAY_FROM + i * SLOT_MIN), []);

  useEffect(() => {
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      setSel((s) => {
        if (s) {
          const lo = Math.min(s.a, s.b);
          const hi = Math.max(s.a, s.b);
          // A single click books 30 minutes when the next slot is free too.
          onPick({ roomId: s.roomId, date, from: toHHMM(lo), to: toHHMM(hi + SLOT_MIN * (lo === hi ? 2 : 1)) });
        }
        return null;
      });
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, [date, onPick]);

  if (avail.isLoading) return <Loading />;
  if (avail.error) return <ErrorBlock error={avail.error} retry={() => void avail.refetch()} />;
  const rooms = avail.data?.rooms ?? [];
  if (!rooms.length) return <EmptyState icon="building" title="No rooms are set up yet." />;

  const isToday = date === istTodayKey();
  const nowM = nowMin();
  const busyAt = (r: AvailRoom, m: number) => r.busy.find((b) => toMin(b.from) < m + SLOT_MIN && toMin(b.to) > m) ?? null;
  const closed = (r: AvailRoom, m: number) => m < toMin(r.openFrom) || m + SLOT_MIN > toMin(r.openTo);
  const past = (m: number) => {
    if (date > istTodayKey()) return false;
    if (date < istTodayKey()) return true;
    return m + SLOT_MIN <= nowM;
  };

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="fc2-cal-help">
        <span className="wk-hint">
          <Icon name="move" size={14} />
          Drag across free slots in a room to book it. Dark blocks are your bookings.
        </span>
        <span className="fc2-legend">
          <i className="is-free" />Free <i className="is-busy" />Booked <i className="is-mine" />Yours <i className="is-off" />Unavailable
        </span>
      </div>
      <div className="fc2-cal" style={{ gridTemplateColumns: `60px repeat(${rooms.length}, minmax(130px, 1fr))` }} role="grid" aria-label={`Room calendar for ${date}`}>
        <div className="fc2-cal-corner">
          <Icon name="clock" size={14} />
        </div>
        {rooms.map((r) => (
          <div key={r.id} className="fc2-cal-head">
            <span className="fc2-cal-dot" style={hueStyle(r.id)} />
            <span className="fc2-cal-name">{r.name}</span>
            <span className="fc2-cal-cap">
              <Icon name="users" size={11} />
              {r.capacity}
            </span>
          </div>
        ))}
        {slots.map((m) => {
          const nowRow = isToday && nowM >= m && nowM < m + SLOT_MIN;
          return (
            <div key={m} style={{ display: 'contents' }}>
              <div className={`fc2-cal-hour${m % 60 === 0 ? ' is-hour' : ''}${nowRow ? ' is-now' : ''}`}>{m % 60 === 0 ? toHHMM(m) : ''}</div>
              {rooms.map((r) => {
                const b = busyAt(r, m);
                const off = closed(r, m) || past(m);
                const isStart = !!b && ((toMin(b.from) >= m && toMin(b.from) < m + SLOT_MIN) || m === DAY_FROM);
                const isEnd = !!b && toMin(b.to) <= m + SLOT_MIN;
                const inSel = sel && sel.roomId === r.id && m >= Math.min(sel.a, sel.b) && m <= Math.max(sel.a, sel.b);
                const cls = ['fc2-slot', m % 60 === 0 ? 'is-hour' : '', b ? 'is-busy' : '', b?.mine ? 'is-mine' : '', isStart ? 'is-start' : '', isEnd ? 'is-end' : '', off && !b ? 'is-off' : '', inSel ? 'is-sel' : '', nowRow ? 'is-now' : '']
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={cls}
                    title={b ? `${b.from} – ${b.to} · ${b.host} · ${b.purpose}` : `${r.name} · ${toHHMM(m)}`}
                    aria-label={b ? `${r.name} ${b.from} to ${b.to} booked by ${b.host}` : `${r.name} ${toHHMM(m)} ${off ? 'unavailable' : 'free'}`}
                    disabled={!!b || off}
                    onMouseDown={(e) => {
                      if (b || off) return;
                      e.preventDefault();
                      dragging.current = true;
                      setSel({ roomId: r.id, a: m, b: m });
                    }}
                    onMouseEnter={() => {
                      if (!dragging.current || !sel || sel.roomId !== r.id || b || off) return;
                      // Stop the drag at the first busy slot between the anchor and here.
                      const lo = Math.min(sel.a, m);
                      const hi = Math.max(sel.a, m);
                      for (let x = lo; x <= hi; x += SLOT_MIN) if (busyAt(r, x)) return;
                      setSel({ ...sel, b: m });
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !b && !off) {
                        e.preventDefault();
                        onPick({ roomId: r.id, date, from: toHHMM(m), to: toHHMM(m + 2 * SLOT_MIN) });
                      }
                    }}
                  >
                    {b && isStart ? (
                      <span className="fc2-slot-label">
                        <b>{b.from}</b> {b.host.split(' ')[0]} · {b.purpose}
                      </span>
                    ) : inSel && m === Math.min(sel.a, sel.b) ? (
                      <span className="fc2-slot-label">{toHHMM(m)}</span>
                    ) : (
                      ''
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function useBookingCheck(v: { roomId: string; date: string; from: string; to: string }, excludeId?: string) {
  const [res, setRes] = useState<{ ok: boolean; message: string | null } | null>(null);
  useEffect(() => {
    if (!v.roomId || !v.date || !v.from || !v.to) return setRes(null);
    if (toMin(v.to) <= toMin(v.from)) return setRes({ ok: false, message: 'End time must be after the start time' });
    let live = true;
    const t = setTimeout(() => {
      hubApi
        .checkBooking({ roomId: v.roomId, date: v.date, from: v.from, to: v.to, ...(excludeId ? { excludeId } : {}) })
        .then((r) => live && setRes(r))
        .catch(() => live && setRes(null));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [v.roomId, v.date, v.from, v.to, excludeId]);
  return res;
}

function CheckBanner({ check }: { check: { ok: boolean; message: string | null } | null }) {
  if (!check) return null;
  return (
    <div className={`fc2-check${check.ok ? ' is-ok' : ' is-bad'}`} role={check.ok ? 'status' : 'alert'}>
      <Icon name={check.ok ? 'checkCircle' : 'alert'} size={16} />
      <span>{check.message ?? (check.ok ? 'The room is free at this time.' : 'This slot is not available.')}</span>
    </div>
  );
}

const DURATIONS = [30, 60, 90, 120];
/** Quick duration chips: set the end time from the start. */
function DurationChips({ from, to, onPick }: { from: string; to: string; onPick: (to: string) => void }) {
  const cur = from && to ? toMin(to) - toMin(from) : 0;
  return (
    <div className="fc2-chips" role="group" aria-label="Duration">
      {DURATIONS.map((d) => (
        <button key={d} type="button" className={`fc2-chip${cur === d ? ' on' : ''}`} aria-pressed={cur === d} disabled={!from} onClick={() => onPick(plus(from, d))}>
          {fmtDur(d)}
        </button>
      ))}
    </div>
  );
}

function BookRoomModal({ draft, onClose }: { draft: BookingDraft; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useMe();
  const rooms = useQuery({ queryKey: hubKeys.rooms(false), queryFn: () => hubApi.rooms(false) });
  const lk = useLookups(['employees']);
  const people = opts(lk.data, 'employees').filter((o) => o.value !== me.employeeId);
  const initialFrom = draft.from ?? nextQuarter();
  const [v, setV] = useState({ roomId: draft.roomId ?? '', date: draft.date ?? istTodayKey(), from: initialFrom, to: draft.to ?? plus(initialFrom, 60), purpose: '' });
  const [attendees, setAttendees] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const roomId = v.roomId || rooms.data?.[0]?.id || '';
  const check = useBookingCheck({ ...v, roomId });
  const room = rooms.data?.find((r) => r.id === roomId);
  const upd = (k: keyof typeof v, x: string) => setV((s) => ({ ...s, [k]: x }));

  async function submit() {
    if (!roomId) return setErr('Pick a room');
    if (v.purpose.trim().length < 2) return setErr('Purpose is required');
    if (check && !check.ok) return setErr(check.message);
    setBusy(true);
    setErr(null);
    try {
      const row = await hubApi.book({ roomId, date: v.date, from: v.from, to: v.to, purpose: v.purpose.trim(), attendeeEmployeeIds: attendees });
      toast(`${row.name} booked · ${row.date} ${row.time}`);
      await qc.invalidateQueries({ queryKey: hubKeys.facility });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={<DialogTitle icon="calendarPlus">Book a room</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || (!!check && !check.ok)} onClick={() => void submit()}>
            <Icon name="check" size={15} />
            {busy ? 'Booking…' : 'Book'}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="field">
          <label id="b-room-l">Room</label>
          {rooms.isLoading ? (
            <Loading />
          ) : !rooms.data?.length ? (
            <div className="wk-hint"><Icon name="alert" size={14} />No rooms are set up yet.</div>
          ) : (
            <div className="fc2-pick" role="radiogroup" aria-labelledby="b-room-l">
              {rooms.data.map((r) => (
                <button key={r.id} type="button" role="radio" aria-checked={r.id === roomId} className={`fc2-pick-tile${r.id === roomId ? ' on' : ''}`} onClick={() => upd('roomId', r.id)}>
                  <Monogram text={initials(r.name)} seed={r.id} size={32} />
                  <span className="fc2-pick-text">
                    <b>{r.name}</b>
                    <span>
                      {r.capacity} seats{r.branch ? ` · ${r.branch}` : ''}
                    </span>
                  </span>
                  {r.id === roomId && <Icon name="checkCircle" size={16} className="fc2-pick-ok" />}
                </button>
              ))}
            </div>
          )}
          {room && room.amenities.length > 0 && <Amenities items={room.amenities} />}
        </div>
        <div className="form-grid">
          <div className="field span-2"><label htmlFor="b-date">Date</label><input id="b-date" className="input" type="date" min={istTodayKey()} value={v.date} onChange={(e) => upd('date', e.target.value)} /></div>
          <div className="field"><label htmlFor="b-from">From</label><input id="b-from" className="input" type="time" step={900} value={v.from} onChange={(e) => upd('from', e.target.value)} /></div>
          <div className="field"><label htmlFor="b-to">To</label><input id="b-to" className="input" type="time" step={900} value={v.to} onChange={(e) => upd('to', e.target.value)} /></div>
          <div className="field span-2"><DurationChips from={v.from} to={v.to} onPick={(t) => upd('to', t)} /></div>
          <div className="field span-2"><label htmlFor="b-purpose">Purpose</label><input id="b-purpose" className="input" maxLength={120} value={v.purpose} onChange={(e) => upd('purpose', e.target.value)} placeholder="Sprint planning" /></div>
          <div className="field span-2">
            <label>Attendees (optional)</label>
            <MultiSelect options={people} value={attendees} onChange={setAttendees} />
            <div className="fc2-sub"><Icon name="send" size={12} />They get a calendar invite by email.</div>
          </div>
        </div>
        <CheckBanner check={check} />
        {err && (!check || check.ok || err !== check.message) && <div className="field-error" role="alert">{err}</div>}
      </div>
    </Modal>
  );
}

function EditTimeModal({ row, onClose }: { row: FacilityRow; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [v, setV] = useState({ date: row.dateKey, from: row.from ?? '10:00', to: row.to ?? '11:00' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = useBookingCheck({ roomId: row.roomId ?? '', ...v }, row.id);
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const r = await hubApi.updateBooking(row.id, v);
      toast(`${r.name} moved to ${r.date} ${r.time}`);
      await qc.invalidateQueries({ queryKey: hubKeys.facility });
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={<DialogTitle icon="clock">Edit time · {row.name}</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || (!!check && !check.ok)} onClick={() => void submit()}>
            <Icon name="check" size={15} />
            Save
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="wk-hint">
          <Icon name="calendar" size={14} />
          <span>
            Currently <b>{row.date} · {row.time}</b> — {row.purpose}
          </span>
        </div>
        <div className="form-grid">
          <div className="field span-2"><label htmlFor="e-date">Date</label><input id="e-date" className="input" type="date" min={istTodayKey()} value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></div>
          <div className="field"><label htmlFor="e-from">From</label><input id="e-from" className="input" type="time" step={900} value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} /></div>
          <div className="field"><label htmlFor="e-to">To</label><input id="e-to" className="input" type="time" step={900} value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} /></div>
          <div className="field span-2"><DurationChips from={v.from} to={v.to} onPick={(t) => setV({ ...v, to: t })} /></div>
        </div>
        <CheckBanner check={check} />
        {err && <div className="field-error" role="alert">{err}</div>}
      </div>
    </Modal>
  );
}

// ── Visitor log ───────────────────────────────────────────────────────────

function VisitorsTab({ manage, onPass, onRegister }: { manage: boolean; onPass: (r: VisitorPassResult) => void; onRegister: () => void }) {
  const [scope, setScope] = useState<'mine' | 'all'>(manage ? 'all' : 'mine');
  const [date, setDate] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const q: FacilityQuery = { tab: 'visitors', scope, ...(date ? { date } : {}) };
  const list = useQuery({ queryKey: hubKeys.facilityList(q), queryFn: () => hubApi.facility(q) });
  const [cancel, setCancel] = useState<FacilityRow | null>(null);
  const inv = [hubKeys.facility];
  const resend = useAction((r: FacilityRow) => hubApi.resendPass(r.id), { success: (r) => r.toast, invalidate: inv, onSuccess: (r) => onPass(r) });
  const doCancel = useAction((r: FacilityRow) => hubApi.cancelVisitor(r.id), { success: (_, r) => `Visit by ${r.name} cancelled · e-pass revoked`, invalidate: inv });
  const checkIn = useAction((r: FacilityRow) => hubApi.checkIn(r.id), { success: (c) => `${c.name} checked in · host notified`, invalidate: inv });
  const checkOut = useAction((r: FacilityRow) => hubApi.checkOut(r.id), { success: (c) => `${c.name} checked out`, invalidate: inv });

  const items = list.data?.items ?? [];
  const statuses = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    for (const r of items) m.set(r.status, { label: r.statusLabel, n: (m.get(r.status)?.n ?? 0) + 1 });
    return [...m.entries()];
  }, [items]);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return items.filter((r) => (status === 'ALL' || r.status === status) && (!s || [r.name, r.company ?? '', r.host, r.purpose, r.shortCode ?? ''].some((x) => x.toLowerCase().includes(s))));
  }, [items, status, search]);

  return (
    <div className="pcard wk-list-card">
      <SectionHead icon="users" title="Visitor log" count={list.data ? items.length : undefined} end={!manage ? <span className="fc2-muted">Visitors you host. Reception sees everyone.</span> : undefined} />
      <div className="wk-filterbar fc2-filters">
        <div className="fc2-filter-group">
          {manage && <Pills options={[{ value: 'all', label: 'All visitors' }, { value: 'mine', label: 'My visitors' }]} value={scope} onChange={setScope} />}
          <label className="fc2-field">
            <Icon name="calendar" size={15} />
            <input className="input" type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          {date && (
            <button className="fc2-clear" onClick={() => setDate('')}>
              <Icon name="x" size={12} />
              Clear date
            </button>
          )}
        </div>
        <SearchBox value={search} onChange={setSearch} placeholder="Search visitor, company, host" />
      </div>
      {statuses.length > 1 && (
        <div className="fc2-chips" role="group" aria-label="Filter by status">
          <button type="button" className={`fc2-chip${status === 'ALL' ? ' on' : ''}`} aria-pressed={status === 'ALL'} onClick={() => setStatus('ALL')}>
            All <span>{items.length}</span>
          </button>
          {statuses.map(([k, s]) => (
            <button key={k} type="button" className={`fc2-chip k-${kindOf(k)}${status === k ? ' on' : ''}`} aria-pressed={status === k} onClick={() => setStatus(status === k ? 'ALL' : k)}>
              <i className="fc2-chip-dot" />
              {s.label} <span>{s.n}</span>
            </button>
          ))}
        </div>
      )}
      {list.error ? (
        <ErrorBlock error={list.error} retry={() => void list.refetch()} />
      ) : list.isLoading ? (
        <Loading />
      ) : !items.length ? (
        <EmptyState
          icon="users"
          title="No visitors in this range."
          action={
            <button className="btn btn-primary btn-sm" onClick={onRegister}>
              <Icon name="userPlus" size={14} />
              Register visitor
            </button>
          }
        >
          Register one to send an e-pass.
        </EmptyState>
      ) : !shown.length ? (
        <EmptyState icon="search" title="No visitors match." action={<button className="btn btn-ghost btn-sm" onClick={() => { setSearch(''); setStatus('ALL'); }}>Clear filters</button>} />
      ) : (
        <div className="fc2-vgrid">
          {shown.map((r) => {
            const k = kindOf(r.status);
            const showPass = !!r.passLink && (r.status === 'PASS_SENT' || r.status === 'REGISTERED' || r.status === 'CHECKED_IN');
            const hasActions = r.canCheckIn || r.canCheckOut || showPass || !!r.waLink || r.canResend || r.canCancel;
            return (
              <article key={r.id} className={`fc2-visitor k-${k}`}>
                <header className="fc2-visitor-h">
                  <span className="fc2-ava" style={hueStyle(r.name)} aria-hidden="true">{initials(r.name)}</span>
                  <div className="fc2-visitor-name">
                    <b>{r.name}</b>
                    <span>{r.company || 'Visitor'}</span>
                  </div>
                  <HealthPill kind={k}>{r.statusLabel}</HealthPill>
                </header>
                <div className="fc2-visitor-meta">
                  <span><Icon name="calendar" size={13} />{['Today', 'Tomorrow', 'Yesterday'].includes(dayTitle(r.dateKey).title) ? `${dayTitle(r.dateKey).title} · ${r.date}` : r.date}</span>
                  <span className="tnum"><Icon name="clock" size={13} />{r.time}</span>
                  <span><Icon name="user" size={13} />Host {r.host}</span>
                  <span><Icon name="tag" size={13} />{r.purpose}</span>
                </div>
                {r.shortCode && (
                  <div className="fc2-visitor-code">
                    <span>Pass code</span>
                    <span className="wk-key">{r.shortCode}</span>
                  </div>
                )}
                {hasActions && (
                  <footer className="fc2-visitor-act">
                    {r.canCheckIn && (
                      <button className="btn btn-primary btn-sm" disabled={checkIn.isPending} onClick={() => checkIn.mutate(r)}>
                        <Icon name="login" size={14} />
                        Check in
                      </button>
                    )}
                    {r.canCheckOut && (
                      <button className="btn btn-secondary btn-sm" disabled={checkOut.isPending} onClick={() => checkOut.mutate(r)}>
                        <Icon name="logout" size={14} />
                        Check out
                      </button>
                    )}
                    {showPass && (
                      <a className="btn btn-ghost btn-sm" href={r.passLink!} target="_blank" rel="noreferrer">
                        <Icon name="idCard" size={14} />
                        E-pass
                      </a>
                    )}
                    {r.waLink && (
                      <a className="btn btn-ghost btn-sm" href={r.waLink} target="_blank" rel="noreferrer">
                        <Icon name="chat" size={14} />
                        WhatsApp
                      </a>
                    )}
                    {r.canResend && (
                      <button className="btn btn-ghost btn-sm" disabled={resend.isPending} onClick={() => resend.mutate(r)}>
                        <Icon name="send" size={14} />
                        Resend
                      </button>
                    )}
                    {r.canCancel && (
                      <button className="btn btn-ghost btn-sm wk-danger-ghost" onClick={() => setCancel(r)}>
                        <Icon name="xCircle" size={14} />
                        Cancel
                      </button>
                    )}
                  </footer>
                )}
              </article>
            );
          })}
        </div>
      )}
      {cancel && (
        <ConfirmDialog
          title={<DialogTitle icon="xCircle">Cancel the visit by {cancel.name}?</DialogTitle>}
          body="The e-pass stops working immediately."
          confirmLabel="Cancel visit"
          danger
          busy={doCancel.isPending}
          onConfirm={() => doCancel.mutate(cancel, { onSuccess: () => setCancel(null) })}
          onClose={() => setCancel(null)}
        />
      )}
    </div>
  );
}

function VisitorModal({ walkIn, manage, onClose, onDone }: { walkIn: boolean; manage: boolean; onClose: () => void; onDone: (r: VisitorPassResult) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const me = useMe();
  const lk = useLookups(['employees']);
  const hosts = opts(lk.data, 'employees');
  const nowHHMM = toHHMM(Math.ceil(nowMin() / 5) * 5);
  const [v, setV] = useState({ name: '', company: '', hostEmployeeId: me.employeeId ?? '', date: istTodayKey(), expectedTime: walkIn ? nowHHMM : '10:00', phone: '', email: '', purpose: walkIn ? 'Walk-in' : 'Client visit', sendVia: 'WHATSAPP' as 'WHATSAPP' | 'EMAIL' | 'BOTH' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const upd = (k: keyof typeof v, x: string) => setV((s) => ({ ...s, [k]: x }));
  const sendVia = !v.phone.trim() && v.sendVia !== 'EMAIL' ? (v.email.trim() ? 'EMAIL' : v.sendVia) : v.sendVia;

  async function submit() {
    const fe: Record<string, string> = {};
    if (v.name.trim().length < 2) fe.name = 'Visitor name is required';
    const phone = v.phone.replace(/[\s-]/g, '');
    if (phone && !/^(\+91)?[6-9]\d{9}$/.test(phone)) fe.phone = 'Enter a valid Indian mobile number';
    if (!phone && !v.email.trim() && !walkIn) fe.phone = 'Add a phone or an email to send the e-pass';
    setFieldErr(fe);
    if (Object.keys(fe).length) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await hubApi.registerVisitor({
        name: v.name.trim(),
        company: v.company.trim() || null,
        hostEmployeeId: manage ? v.hostEmployeeId || null : null,
        date: walkIn ? istTodayKey() : v.date,
        expectedTime: v.expectedTime,
        phone: phone || null,
        email: v.email.trim() || null,
        purpose: v.purpose.trim() || 'Visit',
        sendVia,
        walkIn,
      });
      toast(walkIn ? `${v.name.trim()} checked in · host notified` : r.toast);
      await qc.invalidateQueries({ queryKey: hubKeys.facility });
      onDone(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const via: { value: 'WHATSAPP' | 'EMAIL' | 'BOTH'; label: string; icon: IconName }[] = [
    { value: 'WHATSAPP', label: 'WhatsApp', icon: 'chat' },
    { value: 'EMAIL', label: 'Email', icon: 'send' },
    { value: 'BOTH', label: 'WhatsApp and email', icon: 'layers' },
  ];

  return (
    <Modal
      title={<DialogTitle icon={walkIn ? 'login' : 'userPlus'}>{walkIn ? 'Walk-in visitor' : 'Register visitor'}</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
            <Icon name={walkIn ? 'login' : 'send'} size={15} />
            {busy ? 'Sending…' : walkIn ? 'Register & check in' : 'Send e-pass'}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="wk-hint">
          <Icon name={walkIn ? 'login' : 'idCard'} size={14} />
          <span>{walkIn ? 'Registers the visitor for today and checks them in right away. The host is notified.' : 'The visitor gets an e-pass with a QR code and a six-character pass code, valid on the visit date only.'}</span>
        </div>
        <div className="fc2-form-sec"><Icon name="user" size={13} />Visitor</div>
        <div className="form-grid">
          <div className="field"><label htmlFor="v-name">Visitor name</label><input id="v-name" className="input" value={v.name} onChange={(e) => upd('name', e.target.value)} aria-invalid={!!fieldErr.name} />{fieldErr.name && <div className="field-error">{fieldErr.name}</div>}</div>
          <div className="field"><label htmlFor="v-company">Company</label><input id="v-company" className="input" value={v.company} onChange={(e) => upd('company', e.target.value)} /></div>
          <div className="field span-2"><label htmlFor="v-phone">Phone</label><input id="v-phone" className="input" inputMode="tel" placeholder="+91 98250 12345" value={v.phone} onChange={(e) => upd('phone', e.target.value)} aria-invalid={!!fieldErr.phone} />{fieldErr.phone && <div className="field-error">{fieldErr.phone}</div>}</div>
          <div className="field span-2"><label htmlFor="v-email">Email (optional)</label><input id="v-email" className="input" type="email" value={v.email} onChange={(e) => upd('email', e.target.value)} /></div>
        </div>
        <div className="fc2-form-sec"><Icon name="calendar" size={13} />Visit</div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="v-host">Host</label>
            <select id="v-host" className="input" value={v.hostEmployeeId} disabled={!manage} onChange={(e) => upd('hostEmployeeId', e.target.value)}>
              {!hosts.some((h) => h.value === v.hostEmployeeId) && <option value={v.hostEmployeeId}>{me.name}</option>}
              {hosts.map((h) => <option key={h.value} value={h.value}>{h.label}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="v-purpose">Purpose</label><input id="v-purpose" className="input" maxLength={160} value={v.purpose} onChange={(e) => upd('purpose', e.target.value)} /></div>
          <div className="field"><label htmlFor="v-date">Date</label><input id="v-date" className="input" type="date" min={istTodayKey()} disabled={walkIn} value={walkIn ? istTodayKey() : v.date} onChange={(e) => upd('date', e.target.value)} /></div>
          <div className="field"><label htmlFor="v-time">Expected time</label><input id="v-time" className="input" type="time" step={300} value={v.expectedTime} onChange={(e) => upd('expectedTime', e.target.value)} /></div>
          <div className="field span-2">
            <label id="v-via-l">Send pass via</label>
            <div className="fc2-chips" role="radiogroup" aria-labelledby="v-via-l">
              {via.map((o) => (
                <button key={o.value} type="button" role="radio" aria-checked={sendVia === o.value} className={`fc2-chip is-lg${sendVia === o.value ? ' on' : ''}`} onClick={() => upd('sendVia', o.value)}>
                  <Icon name={o.icon} size={14} />
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {err && <div className="field-error" role="alert">{err}</div>}
      </div>
    </Modal>
  );
}

function PassModal({ result, onClose }: { result: VisitorPassResult; onClose: () => void }) {
  const r = result.row;
  return (
    <Modal
      title={<DialogTitle icon="idCard">E-pass</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <a className="btn btn-secondary" href={result.passUrl} target="_blank" rel="noreferrer">
            <Icon name="external" size={15} />
            Open pass
          </a>
          {result.waLink && (
            <a className="btn btn-primary" href={result.waLink} target="_blank" rel="noreferrer">
              <Icon name="chat" size={15} />
              Send on WhatsApp
            </a>
          )}
          <button className="btn btn-secondary" onClick={onClose}>Done</button>
        </>
      }
    >
      <div className="fc2-ticket">
        <div className="fc2-ticket-qr">
          <img src={`${result.passUrl}/qr.png`} alt={`QR code for ${r.name}`} />
        </div>
        <div className="fc2-ticket-body">
          <div className="fc2-ticket-top">
            <span className="fc2-ava" style={hueStyle(r.name)} aria-hidden="true">{initials(r.name)}</span>
            <div className="fc2-visitor-name">
              <b>{r.name}</b>
              <span>{r.company || 'Visitor'}</span>
            </div>
          </div>
          <div className="fc2-visitor-meta">
            <span><Icon name="calendar" size={13} />{r.date} · {r.time}</span>
            <span><Icon name="user" size={13} />Host {r.host}</span>
            <span><Icon name="tag" size={13} />{r.purpose}</span>
          </div>
          {r.shortCode && (
            <div>
              <div className="fc2-ticket-k">Pass code</div>
              <div className="fc2-ticket-code">{r.shortCode}</div>
            </div>
          )}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <HealthPill kind={kindOf(r.status)}>{r.statusLabel}</HealthPill>
            {result.delivered.length > 0 && (
              <span className="fc2-sub">
                <Icon name="send" size={12} />
                Sent via {result.delivered.join(' and ')}.
              </span>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ── Front desk (facility.manage) ──────────────────────────────────────────

type BarcodeDetectorLike = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

function FrontDeskTab({ onWalkIn }: { onWalkIn: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const desk = useQuery({ queryKey: hubKeys.frontDesk, queryFn: hubApi.frontDesk, refetchInterval: 60_000 });
  const [code, setCode] = useState('');
  const [card, setCard] = useState<FrontDeskCard | null>(null);
  const [scan, setScan] = useState(false);
  const canScan = typeof window !== 'undefined' && 'BarcodeDetector' in window;

  async function lookup(c: string) {
    if (c.trim().length < 4) return;
    try {
      setCard(await hubApi.lookupPass(c.trim()));
    } catch (e) {
      setCard(null);
      toastError(e);
    }
  }
  async function act(kind: 'in' | 'out', id: string) {
    try {
      const c = kind === 'in' ? await hubApi.checkIn(id) : await hubApi.checkOut(id);
      setCard((x) => (x && x.id === id ? c : x));
      toast(kind === 'in' ? `${c.name} checked in · host notified` : `${c.name} checked out`);
      await qc.invalidateQueries({ queryKey: hubKeys.facility });
    } catch (e) {
      toastError(e);
    }
  }

  const rows = desk.data ?? [];
  const onSite = rows.filter((c) => c.status === 'CHECKED_IN').length;
  const left = rows.filter((c) => c.status === 'CHECKED_OUT').length;
  const waiting = rows.filter((c) => c.status === 'PASS_SENT' || c.status === 'REGISTERED').length;

  return (
    <div className="fc2-desk">
      <div className="stack" style={{ gap: 18, minWidth: 0 }}>
        <div className="pcard fc2-scan">
          <SectionHead icon="idCard" title="Scan or type a pass" />
          <form className="fc2-scan-form" onSubmit={(e) => { e.preventDefault(); void lookup(code); }}>
            <label className="fc2-code">
              <Icon name="hash" size={18} />
              <input className="input" placeholder="Pass code, e.g. K7Q2M9" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} aria-label="Pass code" autoComplete="off" spellCheck={false} />
            </label>
            <button className="btn btn-primary" type="submit">
              <Icon name="search" size={15} />
              Find
            </button>
            {canScan && (
              <button className="btn btn-secondary" type="button" onClick={() => setScan(true)}>
                <Icon name="camera" size={15} />
                Scan QR
              </button>
            )}
          </form>
          {card && <DeskCard card={card} onAct={act} />}
        </div>
        <div className="pcard">
          <SectionHead
            icon="users"
            title="Expected today"
            count={desk.data ? rows.length : undefined}
            end={
              <button className="btn btn-secondary btn-sm" onClick={onWalkIn}>
                <Icon name="userPlus" size={14} />
                Walk-in visitor
              </button>
            }
          />
          {rows.length > 0 && (
            <div className="fc2-tally">
              <span className="k-warn"><b>{waiting}</b> waiting</span>
              <span className="k-good"><b>{onSite}</b> on site</span>
              <span className="k-idle"><b>{left}</b> left</span>
            </div>
          )}
          {desk.isLoading ? <Loading /> : desk.error ? <ErrorBlock error={desk.error} retry={() => void desk.refetch()} /> : !rows.length ? (
            <EmptyState icon="coffee" title="No visitors expected today." action={<button className="btn btn-ghost btn-sm" onClick={onWalkIn}><Icon name="userPlus" size={14} />Register a walk-in</button>} />
          ) : (
            <div className="fc2-desk-list">
              {rows.map((c) => (
                <div key={c.id} className={`fc2-desk-row k-${kindOf(c.status)}`}>
                  <span className="fc2-desk-time tnum">{c.expectedTime}</span>
                  <span className="fc2-ava is-sm" style={hueStyle(c.name)} aria-hidden="true">{initials(c.name)}</span>
                  <span className="fc2-desk-who">
                    <b>{c.name}{c.company ? <em> · {c.company}</em> : null}</b>
                    <span>Host {c.host}{c.checkedInAt ? ` · in ${c.checkedInAt}` : ''}{c.checkedOutAt ? ` · out ${c.checkedOutAt}` : ''}</span>
                  </span>
                  <span className="fc2-desk-act">
                    <HealthPill kind={kindOf(c.status)}>{c.statusLabel}</HealthPill>
                    {(c.status === 'PASS_SENT' || c.status === 'REGISTERED') && (
                      <button className="btn btn-primary btn-sm" onClick={() => void act('in', c.id)}>
                        <Icon name="login" size={14} />
                        Check in
                      </button>
                    )}
                    {c.status === 'CHECKED_IN' && (
                      <button className="btn btn-secondary btn-sm" onClick={() => void act('out', c.id)}>
                        <Icon name="logout" size={14} />
                        Check out
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <aside className="pcard fc2-how">
        <SectionHead icon="lifebuoy" title="How it works" />
        <ol className="fc2-steps">
          <li>
            <span className="fc2-step-ic"><Icon name="camera" size={15} /></span>
            <div><b>Scan or type</b><span>Visitors show the QR on their phone or read out the six-character pass code.</span></div>
          </li>
          <li>
            <span className="fc2-step-ic"><Icon name="calendarCheck" size={15} /></span>
            <div><b>Same-day only</b><span>A pass is valid on the visit date only.</span></div>
          </li>
          <li>
            <span className="fc2-step-ic"><Icon name="bell" size={15} /></span>
            <div><b>Host notified</b><span>Checking in notifies the host.</span></div>
          </li>
        </ol>
      </aside>
      {scan && <ScanModal onClose={() => setScan(false)} onCode={(c) => { setScan(false); setCode(''); void lookup(c); }} />}
    </div>
  );
}

function DeskCard({ card, onAct }: { card: FrontDeskCard; onAct: (k: 'in' | 'out', id: string) => void }) {
  return (
    <div className={`fc2-deskcard${card.validNow ? ' is-valid' : ' is-invalid'}`}>
      <div className="fc2-deskcard-h">
        <span className="fc2-ava" style={hueStyle(card.name)} aria-hidden="true">{initials(card.name)}</span>
        <div className="fc2-visitor-name">
          <b>{card.name}</b>
          <span>{card.company ? `${card.company} · ` : ''}Host {card.host}</span>
        </div>
        <HealthPill kind={card.validNow ? 'good' : 'warn'}>{card.statusLabel}</HealthPill>
      </div>
      <div className="fc2-visitor-meta">
        <span><Icon name="calendar" size={13} />{card.date}</span>
        <span className="tnum"><Icon name="clock" size={13} />Expected {card.expectedTime}</span>
        {card.checkedInAt && <span className="tnum"><Icon name="login" size={13} />In {card.checkedInAt}</span>}
        {card.checkedOutAt && <span className="tnum"><Icon name="logout" size={13} />Out {card.checkedOutAt}</span>}
        <span><Icon name="hash" size={13} /><span className="wk-key">{card.shortCode}</span></span>
      </div>
      {card.reason && (
        <div className="fc2-check is-bad" role="alert">
          <Icon name="alert" size={16} />
          <span>{card.reason}</span>
        </div>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-primary" disabled={!card.validNow || card.status === 'CHECKED_IN' || card.status === 'CHECKED_OUT'} onClick={() => onAct('in', card.id)}>
          <Icon name="login" size={15} />
          Check in
        </button>
        <button className="btn btn-secondary" disabled={card.status !== 'CHECKED_IN'} onClick={() => onAct('out', card.id)}>
          <Icon name="logout" size={15} />
          Check out
        </button>
      </div>
    </div>
  );
}

function ScanModal({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let done = false;
    const Detector = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
    const detector = new Detector({ formats: ['qr_code'] });
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then((s) => {
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        timer = setInterval(() => {
          if (!video.current || done || video.current.readyState < 2) return;
          void detector.detect(video.current).then((hits) => {
            const raw = hits[0]?.rawValue;
            if (raw && !done) {
              done = true;
              onCode(raw);
            }
          }).catch(() => undefined);
        }, 400);
      })
      .catch(() => setErr('Camera access was blocked. Type the pass code instead.'));
    return () => {
      done = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);
  return (
    <Modal title={<DialogTitle icon="camera">Scan e-pass</DialogTitle>} onClose={onClose} actions={<button className="btn btn-secondary" onClick={onClose}>Close</button>}>
      {err ? (
        <div className="fc2-check is-bad" role="alert">
          <Icon name="alert" size={16} />
          <span>{err}</span>
        </div>
      ) : (
        <div className="fc2-viewfinder">
          <video ref={video} muted playsInline />
          <span className="fc2-vf-frame" aria-hidden="true" />
        </div>
      )}
      <div className="wk-hint" style={{ marginTop: 10 }}>
        <Icon name="idCard" size={14} />
        Hold the visitor's QR code up to the camera.
      </div>
    </Modal>
  );
}

// ── Rooms master (facility.manage) ────────────────────────────────────────

function RoomsTab() {
  const rooms = useQuery({ queryKey: hubKeys.rooms(true), queryFn: () => hubApi.rooms(true) });
  const lk = useLookups(['branches']);
  const branches = opts(lk.data, 'branches');
  const qc = useQueryClient();
  const { toast } = useToast();
  const [edit, setEdit] = useState<RoomRow | 'new' | null>(null);
  const fields: FieldDef[] = [
    { name: 'name', label: 'Name', type: 'text', required: true, span: 2 },
    { name: 'branchId', label: 'Location', type: 'select', options: [{ value: '', label: 'Any location' }, ...branches] },
    { name: 'capacity', label: 'Capacity', type: 'number', required: true },
    { name: 'amenities', label: 'Amenities', type: 'text', span: 2, placeholder: 'TV, Whiteboard, Video conferencing', hint: 'Comma-separated' },
    { name: 'active', label: 'Active (bookable)', type: 'checkbox', span: 2 },
  ];
  const list = rooms.data ?? [];
  const active = list.filter((r) => r.active).length;
  const seats = list.filter((r) => r.active).reduce((s, r) => s + r.capacity, 0);
  return (
    <div className="pcard wk-list-card">
      <SectionHead
        icon="building"
        title="Rooms"
        count={rooms.data ? list.length : undefined}
        end={
          <button className="btn btn-primary btn-sm" onClick={() => setEdit('new')}>
            <Icon name="plus" size={14} />
            Add room
          </button>
        }
      />
      {list.length > 0 && (
        <div className="fc2-tally">
          <span className="k-good"><b>{active}</b> bookable</span>
          <span className="k-idle"><b>{list.length - active}</b> inactive</span>
          <span className="k-done"><b>{seats}</b> seats</span>
        </div>
      )}
      {rooms.error ? (
        <ErrorBlock error={rooms.error} retry={() => void rooms.refetch()} />
      ) : rooms.isLoading ? (
        <Loading />
      ) : !list.length ? (
        <EmptyState icon="building" title="No rooms yet." action={<button className="btn btn-primary btn-sm" onClick={() => setEdit('new')}><Icon name="plus" size={14} />Add room</button>}>
          Add meeting rooms so people can book them.
        </EmptyState>
      ) : (
        <div className="fc2-rgrid">
          {list.map((r) => (
            <article key={r.id} className={`fc2-rcard${r.active ? '' : ' is-off'}`} style={hueStyle(r.id)}>
              <div className="fc2-rcard-band" aria-hidden="true" />
              <div className="fc2-room-top">
                <Monogram text={initials(r.name)} seed={r.id} size={44} />
                <div className="fc2-room-name">
                  <b>{r.name}</b>
                  <span><Icon name="mapPin" size={12} /> {r.branch ?? 'Any location'}</span>
                </div>
                <HealthPill kind={r.active ? 'good' : 'idle'}>{r.active ? 'Active' : 'Inactive'}</HealthPill>
              </div>
              <div className="fc2-rcard-stats">
                <div><Icon name="users" size={14} /><b className="tnum">{r.capacity}</b><span>seats</span></div>
                <div><Icon name="clock" size={14} /><b className="tnum">{r.openFrom} – {r.openTo}</b><span>hours</span></div>
                <div><Icon name="calendar" size={14} /><b className="tnum">{r.upcoming}</b><span>upcoming</span></div>
              </div>
              {r.amenities.length > 0 ? <Amenities items={r.amenities} /> : <span className="fc2-muted">No amenities listed</span>}
              <div className="fc2-rcard-foot">
                <span className="fc2-muted">Max {fmtDur(r.maxBookingMins)} per booking</span>
                <button className="btn btn-ghost btn-sm" onClick={() => setEdit(r)}>
                  <Icon name="pen" size={14} />
                  Edit
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      {edit && (
        <FormModal
          title={<DialogTitle icon="building">{edit === 'new' ? 'Add room' : `Edit ${edit.name}`}</DialogTitle>}
          intro={
            <div className="wk-hint">
              <Icon name="sparkle" size={14} />
              <span>Amenities show as icons on the room cards. Only active rooms can be booked.</span>
            </div>
          }
          fields={fields}
          submitLabel="Save"
          initial={edit === 'new' ? { capacity: 6, active: true } : { name: edit.name, branchId: edit.branchId ?? '', capacity: edit.capacity, amenities: edit.amenities.join(', '), active: edit.active }}
          onSubmit={async (v) => {
            const body = { name: String(v.name).trim(), capacity: Number(v.capacity) || 1, amenities: String(v.amenities ?? '').split(',').map((s) => s.trim()).filter(Boolean), branchId: v.branchId || null, active: !!v.active };
            if (edit === 'new') await hubApi.createRoom(body);
            else await hubApi.updateRoom(edit.id, body);
            toast(edit === 'new' ? `${body.name} added` : `${body.name} updated`);
            await qc.invalidateQueries({ queryKey: hubKeys.facility });
          }}
          onClose={() => setEdit(null)}
        />
      )}
    </div>
  );
}
