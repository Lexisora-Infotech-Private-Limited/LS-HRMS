import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { CourseDetail, CourseReportRow, CourseTile, LessonRow, ManageCourseRow } from '@lexisora/shared';
import { download, fileUrl, uploadFile } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, Facts, HealthPill, PillTabs, Person, Progress, SearchBox, SectionHead, StatTiles, WorkHero, type Health } from '@/components/premium';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Seg } from '@/components/ui';
import { DataTable, type Column } from '@/components/table';
import { FileDrop, type Option } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { hubApi, hubKeys } from '../api-b';
import '../workplace.css';
import '../hub.css';
import './learning.css';

type Tab = 'my' | 'catalogue' | 'certificates' | 'manage';
type StatusFilter = 'ALL' | 'ACTIVE' | 'NOT_STARTED' | 'COMPLETED';
const HEARTBEAT_MS = 15_000;

// ── Look: one icon + colour per course category, one glyph per CTA / lesson type ──

const CAT: Record<string, { icon: IconName; color: string; label: string }> = {
  REQUIRED: { icon: 'target', color: '#2563eb', label: 'Required' },
  ONBOARDING: { icon: 'rocket', color: '#7c3aed', label: 'Onboarding' },
  OPTIONAL: { icon: 'sparkle', color: '#0d9488', label: 'Optional' },
};
const CAT_ORDER = ['REQUIRED', 'ONBOARDING', 'OPTIONAL'];
const catOf = (c: string) => CAT[c] ?? { icon: 'book' as IconName, color: '#64748b', label: c };
const tint = (color: string) => ({ '--lc': color }) as CSSProperties;
/** "Required · 40 min" → "40 min". */
const durationOf = (kicker: string) => kicker.split(' · ').slice(1).join(' · ') || null;

const CTA_ICON: Record<CourseTile['cta'], IconName> = { Start: 'play', Continue: 'play', 'Download certificate': 'download', Review: 'eye', Enroll: 'plus' };

function tileState(t: CourseTile): { kind: Health; label: string } {
  switch (t.status) {
    case 'COMPLETED':
      return { kind: 'good', label: 'Completed' };
    case 'OVERDUE':
      return { kind: 'bad', label: 'Overdue' };
    case 'IN_PROGRESS':
      return { kind: 'done', label: 'In progress' };
    case 'NOT_STARTED':
      return { kind: 'warn', label: 'Not started' };
    default:
      return { kind: 'idle', label: 'Open to enrol' };
  }
}
const isActive = (t: CourseTile) => t.status === 'IN_PROGRESS' || t.status === 'OVERDUE';
const courseStatus = (s: string): { kind: Health; label: string } => (s === 'PUBLISHED' ? { kind: 'good', label: 'Published' } : s === 'DRAFT' ? { kind: 'warn', label: 'Draft' } : { kind: 'idle', label: 'Archived' });

/** Circular progress with the percentage (or any label) in the middle. */
function Ring({ pct, size = 56, stroke = 5, children, tone }: { pct: number; size?: number; stroke?: number; children?: ReactNode; tone?: 'light' }) {
  const v = Math.max(0, Math.min(100, pct));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span className={`ln2-ring${v >= 100 ? ' full' : ''}${tone === 'light' ? ' light' : ''}`} style={{ width: size, height: size }} role="img" aria-label={`${v}% complete`}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} className="ln2-ring-bg" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} className="ln2-ring-fg" strokeWidth={stroke} strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="ln2-ring-val">{children ?? `${v}%`}</span>
    </span>
  );
}

/** Learning — GEN.lms tiles + FORMS.course (spec §7). */
export default function LearningPage() {
  const can = useCan();
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'my';
  const courseId = params.get('course');
  const editId = params.get('edit');
  const [upload, setUpload] = useState(false);
  const [search, setSearch] = useState('');
  const [cat, setCat] = useState('ALL');
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const manage = can('lms.manage');
  const tiles = useQuery({ queryKey: hubKeys.lmsTiles(tab === 'manage' ? 'my' : tab), queryFn: () => hubApi.tiles(tab === 'manage' ? 'my' : tab), enabled: tab !== 'manage' });
  // "My learning" feeds the overview tiles on every learner tab (shares the cache with the My learning tab).
  const mine = useQuery({ queryKey: hubKeys.lmsTiles('my'), queryFn: () => hubApi.tiles('my'), enabled: tab !== 'manage' });
  const counts = tiles.data?.counts ?? mine.data?.counts;
  const set = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
      return n;
    });
  const setTab = (v: Tab) => {
    setSearch('');
    setCat('ALL');
    setStatus('ALL');
    set({ tab: v === 'my' ? null : v });
  };

  async function act(t: CourseTile) {
    try {
      if (t.cta === 'Download certificate' && t.enrollmentId) {
        await download(`/lms/enrollments/${t.enrollmentId}/certificate`);
        await qc.invalidateQueries({ queryKey: hubKeys.lms });
        return;
      }
      if (t.cta === 'Enroll') {
        await hubApi.enroll(t.courseId);
        toast(`Enrolled in ${t.title}`);
        await qc.invalidateQueries({ queryKey: hubKeys.lms });
      }
      set({ course: t.courseId });
    } catch (e) {
      toastError(e);
    }
  }

  // Overview (from My learning).
  const my = mine.data?.items ?? [];
  const inProgress = my.filter(isActive).length;
  const notStarted = my.filter((t) => t.status === 'NOT_STARTED').length;
  const completed = my.filter((t) => t.status === 'COMPLETED').length;
  const overdue = my.filter((t) => t.status === 'OVERDUE' || t.overdue).length;
  const avg = my.length ? Math.round(my.reduce((s, t) => s + t.progressPct, 0) / my.length) : 0;
  const spotlight = useMemo(() => [...(mine.data?.items ?? [])].filter(isActive).sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.progressPct - a.progressPct)[0] ?? null, [mine.data]);

  // Current tab list + filters.
  const items = tiles.data?.items;
  const cats = useMemo(() => CAT_ORDER.filter((c) => (items ?? []).some((t) => t.category === c)).concat([...new Set((items ?? []).map((t) => t.category))].filter((c) => !CAT_ORDER.includes(c))), [items]);
  const statusCount = (f: StatusFilter) => (items ?? []).filter((t) => matchStatus(t, f)).length;
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (items ?? []).filter((t) => (cat === 'ALL' || t.category === cat) && (tab !== 'my' || matchStatus(t, status)) && (!s || t.title.toLowerCase().includes(s) || t.kicker.toLowerCase().includes(s) || (t.description ?? '').toLowerCase().includes(s)));
  }, [items, cat, status, search, tab]);
  const filtered = !!search.trim() || cat !== 'ALL' || status !== 'ALL';

  const tabs: { value: Tab; label: string; icon: IconName; count?: number | null }[] = [
    { value: 'my', label: 'My learning', icon: 'graduation', count: counts?.my ?? null },
    { value: 'catalogue', label: 'Catalogue', icon: 'layers', count: counts?.catalogue ?? null },
    { value: 'certificates', label: 'Certificates', icon: 'award', count: counts?.certificates ?? null },
    ...(manage ? [{ value: 'manage' as const, label: 'Manage courses', icon: 'settings' as IconName }] : []),
  ];

  const empty = filtered
    ? { icon: 'search' as IconName, title: 'No courses match', body: 'Try another search or filter.' }
    : tab === 'catalogue'
      ? { icon: 'checkCircle' as IconName, title: 'You’re enrolled in everything', body: 'You are enrolled in every published course.' }
      : tab === 'certificates'
        ? { icon: 'award' as IconName, title: 'No certificates yet', body: 'Complete a course to earn your first certificate.' }
        : { icon: 'graduation' as IconName, title: 'Nothing assigned yet', body: 'No courses assigned to you yet. Browse the catalogue to enrol.' };

  return (
    <div data-screen-label="Learning" className="stack ln2" style={{ gap: 20 }}>
      <WorkHero
        icon="graduation"
        title="Learning"
        sub="Training videos and coding guidelines. Certificates issue automatically on completion."
        kicker={
          <>
            <Icon name="award" size={13} />
            Learn at your pace · progress saves as you watch
          </>
        }
        actions={
          manage ? (
            <button className="btn btn-primary" onClick={() => setUpload(true)}>
              <Icon name="upload" size={16} />
              Upload course
            </button>
          ) : undefined
        }
      />

      {tab !== 'manage' && mine.data && (
        <StatTiles
          items={[
            { icon: 'graduation', tone: 'blue', label: 'My courses', value: mine.data.counts.my, sub: my.length ? `${inProgress} in progress · ${notStarted} not started` : 'Nothing assigned yet' },
            {
              icon: 'trendingUp',
              tone: 'green',
              label: 'Average progress',
              value: `${avg}%`,
              sub: my.length ? `${completed} of ${my.length} completed` : 'Start a course to track progress',
            },
            { icon: overdue ? 'alert' : 'checkCircle', tone: overdue ? 'amber' : 'slate', label: 'Overdue', value: overdue, sub: overdue ? 'Catch up on these first' : 'You’re on schedule' },
            { icon: 'award', tone: 'violet', label: 'Certificates', value: mine.data.counts.certificates, sub: `${mine.data.counts.catalogue} more ${mine.data.counts.catalogue === 1 ? 'course' : 'courses'} in the catalogue` },
          ]}
        />
      )}

      {tab === 'my' && spotlight && !filtered && (
        <div className={`ln2-spot${spotlight.overdue || spotlight.status === 'OVERDUE' ? ' is-late' : ''}`} style={tint(catOf(spotlight.category).color)}>
          <Ring pct={spotlight.progressPct} size={68} stroke={6} tone="light" />
          <div className="ln2-spot-text">
            <span className="ln2-spot-k">
              <Icon name={spotlight.overdue || spotlight.status === 'OVERDUE' ? 'alert' : 'play'} size={13} />
              {spotlight.overdue || spotlight.status === 'OVERDUE' ? 'Overdue — pick up where you left off' : 'Continue where you left off'}
            </span>
            <h3>{spotlight.title}</h3>
            <span className="ln2-spot-sub">
              {spotlight.statusLine}
              {spotlight.dueLabel ? ` · ${spotlight.overdue ? `Overdue · ${spotlight.dueLabel.replace('Due ', '')}` : spotlight.dueLabel}` : ''}
            </span>
          </div>
          <button className="btn ln2-spot-btn" onClick={() => void act(spotlight)}>
            <Icon name={CTA_ICON[spotlight.cta]} size={15} />
            {spotlight.cta}
          </button>
        </div>
      )}

      <PillTabs<Tab> label="Learning" tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'manage' ? (
        <ManageCourses onOpen={(id) => set({ edit: id })} onUpload={() => setUpload(true)} />
      ) : (
        <div className="pcard wk-list-card">
          <SectionHead
            icon={tab === 'catalogue' ? 'layers' : tab === 'certificates' ? 'award' : 'graduation'}
            title={tab === 'catalogue' ? 'Course catalogue' : tab === 'certificates' ? 'Your certificates' : 'My learning'}
            count={items ? shown.length : undefined}
          />
          {(items?.length ?? 0) > 0 && (cats.length > 1 || tab === 'my' || (items?.length ?? 0) > 4) && (
            <div className="wk-filterbar">
              <div className="ln2-filters">
                {tab === 'my' && (
                  <div className="ln2-chips" role="group" aria-label="Status">
                    {(
                      [
                        ['ALL', 'All', 'listChecks'],
                        ['ACTIVE', 'In progress', 'play'],
                        ['NOT_STARTED', 'Not started', 'hourglass'],
                        ['COMPLETED', 'Completed', 'checkCircle'],
                      ] as const
                    )
                      .filter(([v]) => v === 'ALL' || statusCount(v) > 0)
                      .map(([v, label, icon]) => (
                        <button key={v} type="button" className={`ln2-chip${status === v ? ' on' : ''}`} aria-pressed={status === v} onClick={() => setStatus(status === v ? 'ALL' : v)}>
                          <Icon name={icon} size={13} />
                          {label} <span>{statusCount(v)}</span>
                        </button>
                      ))}
                  </div>
                )}
                {cats.length > 1 && (
                  <div className="ln2-chips" role="group" aria-label="Category">
                    {tab !== 'my' && (
                      <button type="button" className={`ln2-chip${cat === 'ALL' ? ' on' : ''}`} aria-pressed={cat === 'ALL'} onClick={() => setCat('ALL')}>
                        All <span>{items?.length ?? 0}</span>
                      </button>
                    )}
                    {cats.map((c) => (
                      <button key={c} type="button" className={`ln2-chip${cat === c ? ' on' : ''}`} aria-pressed={cat === c} style={tint(catOf(c).color)} onClick={() => setCat(cat === c ? 'ALL' : c)}>
                        <Icon name={catOf(c).icon} size={13} />
                        {catOf(c).label} <span>{items?.filter((t) => t.category === c).length}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {(items?.length ?? 0) > 4 && <SearchBox value={search} onChange={setSearch} placeholder="Search courses" />}
            </div>
          )}
          {tiles.isLoading ? (
            <Loading />
          ) : tiles.error ? (
            <ErrorBlock error={tiles.error} retry={() => void tiles.refetch()} />
          ) : !shown.length ? (
            <div className="ln2-empty">
              <span className="ln2-empty-ic" aria-hidden="true">
                <Icon name={empty.icon} size={26} />
              </span>
              <b>{empty.title}</b>
              <span>{empty.body}</span>
              {filtered ? (
                <button className="btn btn-ghost btn-sm" onClick={() => { setSearch(''); setCat('ALL'); setStatus('ALL'); }}>
                  <Icon name="x" size={14} />
                  Clear filters
                </button>
              ) : tab !== 'catalogue' ? (
                <button className="btn btn-secondary btn-sm" onClick={() => setTab('catalogue')}>
                  <Icon name="layers" size={14} />
                  Browse the catalogue
                </button>
              ) : null}
            </div>
          ) : (
            <div className="ln2-grid">
              {shown.map((t) => (
                <CourseCard key={t.courseId} t={t} cert={tab === 'certificates'} onOpen={() => set({ course: t.courseId })} onAct={() => void act(t)} />
              ))}
            </div>
          )}
        </div>
      )}
      {courseId && <CoursePlayer id={courseId} onClose={() => set({ course: null })} />}
      {editId && manage && <CourseEditor id={editId} onClose={() => set({ edit: null })} />}
      {upload && <UploadCourse onClose={() => setUpload(false)} onCreated={(id) => { setUpload(false); set({ tab: 'manage', edit: id }); }} />}
    </div>
  );
}

function matchStatus(t: CourseTile, f: StatusFilter) {
  if (f === 'ALL') return true;
  if (f === 'ACTIVE') return isActive(t);
  return t.status === f;
}

/** One course as a card: coloured cover with the category glyph, status, progress and the CTA. */
function CourseCard({ t, cert, onOpen, onAct }: { t: CourseTile; cert: boolean; onOpen: () => void; onAct: () => void }) {
  const c = catOf(t.category);
  const st = tileState(t);
  const dur = durationOf(t.kicker);
  const enrolled = t.status !== 'NOT_ENROLLED';
  const late = t.overdue || t.status === 'OVERDUE';
  return (
    <article className={`ln2-card${cert ? ' is-cert' : ''}${late ? ' is-late' : ''}${t.status === 'COMPLETED' ? ' is-done' : ''}`} style={tint(c.color)}>
      <button type="button" className="ln2-cover" onClick={onOpen} aria-label={`Open ${t.title}`}>
        <svg className="ln2-cover-art" viewBox="0 0 200 120" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="168" cy="18" r="46" />
            <circle cx="168" cy="18" r="70" strokeDasharray="3 6" />
            <rect x="-14" y="74" width="64" height="64" rx="16" transform="rotate(18 18 106)" />
          </g>
        </svg>
        <span className="ln2-cover-cat">
          <Icon name={c.icon} size={12} />
          {c.label}
        </span>
        <span className="ln2-cover-glyph" aria-hidden="true">
          <Icon name={cert ? 'award' : t.status === 'COMPLETED' ? 'check' : t.media === 'Document' ? 'fileText' : 'play'} size={cert ? 28 : 24} />
        </span>
        <span className="ln2-cover-foot">
          <span>
            <Icon name={t.media === 'Document' ? 'fileText' : 'video'} size={12} />
            {t.media}
          </span>
          {dur && (
            <span>
              <Icon name="clock" size={12} />
              {dur}
            </span>
          )}
        </span>
      </button>
      <div className="ln2-card-body">
        <div className="ln2-card-top">
          <HealthPill kind={st.kind}>{st.label}</HealthPill>
          {t.required && t.category !== 'REQUIRED' && <span className="ln2-req">Required</span>}
        </div>
        <button type="button" className="ln2-card-title" onClick={onOpen}>
          {t.title}
        </button>
        {t.description && <p className="ln2-card-desc">{t.description}</p>}
        <div className="ln2-card-meta">
          <span>
            <Icon name="listChecks" size={13} />
            {enrolled ? `${t.lessonsDone}/${t.lessonsTotal} lessons` : `${t.lessonsTotal} ${t.lessonsTotal === 1 ? 'lesson' : 'lessons'}`}
          </span>
          <span className="ln2-card-line">{t.statusLine}</span>
        </div>
        {enrolled && t.status !== 'NOT_STARTED' && (
          <div className={`ln2-bar${t.progressPct >= 100 ? ' full' : ''}`} aria-label={`${t.progressPct}% complete`}>
            <span className="ln2-bar-track">
              <i style={{ width: `${Math.max(0, Math.min(100, t.progressPct))}%` }} />
            </span>
            <b className="tnum">{t.progressPct}%</b>
          </div>
        )}
        <div className="ln2-card-foot">
          {t.dueLabel ? (
            <span className={`ln2-due${t.overdue ? ' is-late' : ''}`}>
              <Icon name={t.overdue ? 'alert' : 'calendar'} size={12} />
              {t.overdue ? `Overdue · ${t.dueLabel.replace('Due ', '')}` : t.dueLabel}
            </span>
          ) : (
            <span />
          )}
          <button className={`btn btn-sm ${t.cta === 'Start' || t.cta === 'Continue' || t.cta === 'Enroll' ? 'btn-primary' : 'btn-secondary'} ln2-cta`} onClick={onAct}>
            <Icon name={CTA_ICON[t.cta]} size={14} />
            {t.cta}
          </button>
        </div>
      </div>
    </article>
  );
}

// ── Player (full screen) ───────────────────────────────────────────────────

function CoursePlayer({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const course = useQuery({ queryKey: hubKeys.course(id), queryFn: () => hubApi.course(id) });
  const [lessonId, setLessonId] = useState<string | null>(null);
  const d = course.data;
  useEffect(() => {
    if (d && !lessonId) setLessonId(d.nextLessonId ?? d.lessons[0]?.id ?? null);
  }, [d, lessonId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const lesson = d?.lessons.find((l) => l.id === lessonId) ?? null;
  const idx = d && lesson ? d.lessons.findIndex((l) => l.id === lesson.id) : -1;
  const c = catOf(d?.category ?? '');
  const done = d ? d.lessons.filter((l) => l.done).length : 0;
  const pct = d?.enrollment ? d.enrollment.progressPct : d && d.lessons.length ? Math.round((done / d.lessons.length) * 100) : 0;
  const isComplete = d?.enrollment?.status === 'COMPLETED';

  function onProgress(r: { courseCompleted: boolean; certificateId: string | null; done: boolean }, wasComplete: boolean) {
    void qc.invalidateQueries({ queryKey: hubKeys.course(id) });
    void qc.invalidateQueries({ queryKey: hubKeys.lms });
    if (r.courseCompleted && !wasComplete) toast(r.certificateId ? 'Course completed · certificate ready' : 'Course completed');
  }

  async function enroll() {
    try {
      await hubApi.enroll(id);
      await qc.invalidateQueries({ queryKey: hubKeys.lms });
      toast(`Enrolled in ${d?.title ?? 'the course'}`);
    } catch (e) {
      toastError(e);
    }
  }
  const downloadCert = () => void download(`/lms/enrollments/${d!.enrollment!.id}/certificate`).then(() => qc.invalidateQueries({ queryKey: hubKeys.lms })).catch(toastError);

  return (
    <div className="ln2-px-backdrop">
      <section className="ln2-px" role="dialog" aria-modal aria-label={d?.title ?? 'Course'} data-screen-label="Course player" style={tint(c.color)}>
        <header className="ln2-px-top">
          <button type="button" className="ln2-px-back" onClick={onClose}>
            <Icon name="arrowLeft" size={16} />
            <span>Back to learning</span>
          </button>
          <span className="ln2-px-sep" aria-hidden="true" />
          <div className="ln2-px-title">
            <span className="ln2-px-ic" aria-hidden="true">
              <Icon name={c.icon} size={18} />
            </span>
            <div className="ln2-px-title-text">
              <span className="ln2-px-kicker">{d ? `${d.kicker}${d.enrollment ? ` · ${isComplete ? 'Completed' : `${d.enrollment.lessonsDone} of ${d.lessons.length} lessons done`}` : ''}` : 'Course'}</span>
              <h2>{d?.title ?? 'Loading…'}</h2>
            </div>
          </div>
          <div className="ln2-px-acts">
            {d?.enrollment?.certificateId && (
              <button className="btn btn-secondary btn-sm" onClick={downloadCert} aria-label="Download certificate">
                <Icon name="download" size={14} />
                <span className="ln2-hide-sm">Download certificate</span>
              </button>
            )}
            <button className="nd-close" onClick={onClose} aria-label="Close">
              <Icon name="x" size={16} />
            </button>
          </div>
        </header>

        {course.isLoading ? (
          <Loading />
        ) : course.error ? (
          <div style={{ padding: 16 }}>
            <ErrorBlock error={course.error} retry={() => void course.refetch()} />
          </div>
        ) : (
          d && (
            <div className="ln2-px-body">
              <main className="ln2-px-main">
                {lesson ? (
                  <>
                    <LessonView key={lesson.id} lesson={lesson} index={idx} total={d.lessons.length} enrolled={!!d.enrollment || d.canEnroll} completed={isComplete} onProgress={onProgress} />
                    <div className="ln2-px-nav">
                      <button className="btn btn-ghost btn-sm" disabled={idx <= 0} onClick={() => setLessonId(d.lessons[idx - 1]!.id)}>
                        <Icon name="arrowLeft" size={14} />
                        Previous
                      </button>
                      <span className="faint tnum">
                        Lesson {idx + 1} of {d.lessons.length}
                      </span>
                      {idx >= 0 && idx < d.lessons.length - 1 ? (
                        <button className="btn btn-primary btn-sm" onClick={() => setLessonId(d.lessons[idx + 1]!.id)}>
                          Next lesson
                          <Icon name="arrowRight" size={14} />
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  </>
                ) : (
                  <div className="ln2-empty ln2-px-none">
                    <span className="ln2-empty-ic" aria-hidden="true">
                      <Icon name="video" size={26} />
                    </span>
                    <b>No lessons yet</b>
                    <span>This course has no lessons yet.</span>
                  </div>
                )}
              </main>

              <aside className="ln2-px-side">
                {isComplete ? (
                  <div className="ln2-px-card ln2-done">
                    <span className="ln2-done-ic" aria-hidden="true">
                      <Icon name="award" size={22} />
                    </span>
                    <div>
                      <b>Course completed</b>
                      <span>{d.enrollment?.completedAt ? `Finished ${new Date(d.enrollment.completedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Well done!'}</span>
                    </div>
                    {d.enrollment?.certificateId && (
                      <button className="btn btn-primary btn-sm" onClick={downloadCert}>
                        <Icon name="download" size={14} />
                        Certificate
                      </button>
                    )}
                  </div>
                ) : d.enrollment ? (
                  <div className="ln2-px-card ln2-px-prog">
                    <Ring pct={pct} size={64} stroke={6} />
                    <div>
                      <b>Your progress</b>
                      <span>
                        {done} of {d.lessons.length} lessons done
                      </span>
                      {d.enrollment.dueLabel && (
                        <span className={`ln2-due${d.enrollment.overdue ? ' is-late' : ''}`}>
                          <Icon name={d.enrollment.overdue ? 'alert' : 'calendar'} size={12} />
                          {d.enrollment.dueLabel}
                        </span>
                      )}
                    </div>
                  </div>
                ) : null}
                {!d.enrollment && d.canEnroll && (
                  <div className="ln2-px-card ln2-enrol">
                    <div className="ln2-enrol-text">
                      <b>You’re not enrolled</b>
                      <span>Enroll to track your progress and earn {d.certificateOnCompletion ? 'a certificate' : 'completion'}.</span>
                    </div>
                    <button className="btn btn-primary btn-sm" onClick={() => void enroll()}>
                      <Icon name="plus" size={14} />
                      Enroll
                    </button>
                  </div>
                )}

                <div className="ln2-px-card">
                  <div className="nd-sec-title">
                    <Icon name="listChecks" size={13} />
                    Lessons · {d.lessons.length}
                  </div>
                  <nav className="ln2-lessons" aria-label="Lessons">
                    {d.lessons.map((l) => (
                      <button key={l.id} type="button" className={`ln2-lesson${l.id === lessonId ? ' is-active' : ''}${l.done ? ' is-done' : ''}`} onClick={() => setLessonId(l.id)} aria-current={l.id === lessonId ? 'step' : undefined}>
                        <span className="ln2-lesson-dot" aria-label={l.done ? 'Done' : 'Not done'}>
                          {l.done ? <Icon name="check" size={12} /> : l.id === lessonId ? <Icon name="play" size={10} /> : l.order}
                        </span>
                        <span className="ln2-lesson-text">
                          <b>{l.title}</b>
                          <span>
                            <Icon name={l.type === 'DOCUMENT' ? 'fileText' : 'video'} size={12} />
                            {l.type === 'DOCUMENT' ? 'Document' : 'Video'} · {l.durationLabel}
                            {!l.done && l.watchedPct ? ` · ${l.watchedPct}%` : ''}
                          </span>
                          {!l.done && l.watchedPct > 0 && (
                            <span className="ln2-lesson-bar">
                              <i style={{ width: `${Math.min(100, l.watchedPct)}%` }} />
                            </span>
                          )}
                        </span>
                      </button>
                    ))}
                  </nav>
                </div>

                <div className="ln2-px-card">
                  <div className="nd-sec-title">
                    <Icon name="book" size={13} />
                    About this course
                  </div>
                  {d.description && <p className="ln2-px-desc">{d.description}</p>}
                  <Facts
                    rows={[
                      { icon: c.icon, label: 'Category', value: c.label },
                      { icon: 'clock', label: 'Duration', value: d.durationLabel },
                      { icon: 'listChecks', label: 'Lessons', value: d.lessons.length },
                      { icon: 'award', label: 'Certificate', value: d.certificateOnCompletion ? 'Issued on completion' : 'No certificate' },
                      { icon: 'flag', label: 'Assignment', value: d.enrollment?.required ? 'Required for you' : 'Optional', hide: !d.enrollment },
                    ]}
                  />
                </div>
              </aside>
            </div>
          )
        )}
      </section>
    </div>
  );
}

function LessonView({ lesson, index, total, enrolled, completed, onProgress }: { lesson: LessonRow; index: number; total: number; enrolled: boolean; completed: boolean; onProgress: (r: { courseCompleted: boolean; certificateId: string | null; done: boolean }, wasComplete: boolean) => void }) {
  const { toastError } = useToast();
  const video = useRef<HTMLVideoElement>(null);
  const lastSent = useRef(0);
  const [rate, setRate] = useState(1);
  // Documents unlock "Mark as read" after 10 seconds; the countdown is shown next to the button.
  const [left, setLeft] = useState(lesson.type === 'DOCUMENT' ? 10 : 0);
  const readyToMark = left === 0;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(lesson.done);

  useEffect(() => {
    if (lesson.type !== 'DOCUMENT') return;
    const t = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [lesson.type]);

  async function beat(force = false) {
    const v = video.current;
    if (!v || !enrolled || done) return;
    const now = Date.now();
    if (!force && now - lastSent.current < HEARTBEAT_MS) return;
    lastSent.current = now;
    try {
      const r = await hubApi.heartbeat(lesson.id, v.currentTime, v.playbackRate);
      if (r.done && !done) {
        setDone(true);
        onProgress(r, completed);
      }
    } catch {
      /* the next heartbeat retries */
    }
  }

  async function mark() {
    setBusy(true);
    try {
      const r = await hubApi.completeLesson(lesson.id);
      setDone(true);
      onProgress(r, completed);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  const isDoc = lesson.type === 'DOCUMENT';
  return (
    <div className="ln2-lv">
      <div className="ln2-lv-head">
        <span className="ln2-lv-ic" aria-hidden="true">
          <Icon name={isDoc ? 'fileText' : 'video'} size={18} />
        </span>
        <div className="ln2-lv-title">
          <span className="ln2-lv-k">
            Lesson {index + 1} of {total} · {isDoc ? 'Document' : 'Video'} · {lesson.durationLabel}
          </span>
          <h3>{lesson.title}</h3>
        </div>
        {done && <HealthPill kind="good">{isDoc ? 'Read' : 'Done'}</HealthPill>}
      </div>

      <div className={`ln2-stage${isDoc && lesson.fileId ? ' is-doc' : ''}`}>
        {lesson.type === 'VIDEO' && lesson.fileId ? (
          <video
            ref={video}
            src={fileUrl(lesson.fileId)}
            controls
            preload="metadata"
            onLoadedMetadata={(e) => { if (lesson.positionSec && !lesson.done) e.currentTarget.currentTime = lesson.positionSec; }}
            onTimeUpdate={() => void beat()}
            onPause={() => void beat(true)}
            onEnded={() => void beat(true)}
          />
        ) : isDoc && lesson.fileId ? (
          <iframe src={fileUrl(lesson.fileId)} title={lesson.title} />
        ) : (
          <div className="ln2-stage-empty">
            <span aria-hidden="true">
              <Icon name={isDoc ? 'fileText' : 'video'} size={30} />
            </span>
            <b>{isDoc ? 'Document' : 'Video'}</b>
            <span>No file attached — read the notes below.</span>
          </div>
        )}
      </div>

      {lesson.type === 'VIDEO' && lesson.fileId && (
        <div className="ln2-ctrl">
          <div className="ln2-speed" role="group" aria-label="Playback speed">
            <Icon name="activity" size={14} />
            <span>Speed</span>
            {[0.75, 1, 1.25, 1.5].map((r) => (
              <button
                key={r}
                type="button"
                className={rate === r ? 'on' : ''}
                aria-pressed={rate === r}
                onClick={() => {
                  setRate(r);
                  if (video.current) video.current.playbackRate = r;
                }}
              >
                {r}×
              </button>
            ))}
          </div>
          <div className={`ln2-watch${done ? ' is-done' : ''}`}>
            {done ? (
              <>
                <Icon name="checkCircle" size={15} />
                Completed
              </>
            ) : (
              <>
                <span className="ln2-watch-bar" aria-hidden="true">
                  <i style={{ width: `${Math.min(100, lesson.watchedPct)}%` }} />
                  <em />
                </span>
                <span className="tnum">Watched {lesson.watchedPct}% · completes at 90%</span>
              </>
            )}
          </div>
        </div>
      )}

      {lesson.content && (
        <div className="ln2-notes">
          <div className="nd-sec-title">
            <Icon name="pen" size={13} />
            Notes
          </div>
          <p>{lesson.content}</p>
        </div>
      )}

      {(isDoc || !lesson.fileId) && (
        <div className="ln2-mark">
          <button className="btn btn-primary" disabled={done || busy || !readyToMark || !enrolled} onClick={() => void mark()}>
            <Icon name={done ? 'checkCircle' : 'check'} size={16} />
            {done ? (isDoc ? 'Read' : 'Done') : isDoc ? 'Mark as read' : 'Mark as done'}
          </button>
          {!readyToMark && !done && (
            <span className="ln2-mark-wait">
              <Ring pct={((10 - left) / 10) * 100} size={30} stroke={3}>
                <span className="tnum">{left}</span>
              </Ring>
              Available after 10 seconds of reading
            </span>
          )}
          {!enrolled && !done && <span className="faint">Enroll to record your progress.</span>}
        </div>
      )}
    </div>
  );
}

// ── Upload course (FORMS.course) ─────────────────────────────────────────

function useAssignOptions(): { options: Option[]; parse: (v: string) => { type: string; refId: string | null; label: string | null } | null } {
  const lk = useLookups(['departments', 'projects']);
  return useMemo(() => {
    const depts = opts(lk.data, 'departments');
    const projects = opts(lk.data, 'projects');
    const deptLabel = (name: string) => (name === 'Development' ? 'All developers' : name === 'QA' ? 'QA team' : `${name} team`);
    const options: Option[] = [
      ...depts.filter((d) => d.label === 'Development').map((d) => ({ value: `DEPARTMENT:${d.value}`, label: deptLabel(d.label) })),
      { value: 'ALL', label: 'All employees' },
      ...depts.filter((d) => d.label !== 'Development').map((d) => ({ value: `DEPARTMENT:${d.value}`, label: deptLabel(d.label) })),
      ...projects.map((p) => ({ value: `PROJECT:${p.value}`, label: `Project · ${p.label}` })),
      { value: 'EMPLOYMENT_TYPE:INTERN', label: 'Interns' },
      { value: 'NEW_JOINERS', label: 'New joiners' },
      { value: '', label: 'Nobody — self-enrol from the catalogue' },
    ];
    const parse = (v: string) => {
      if (!v) return null;
      const [type, refId] = v.split(':');
      const label = options.find((o) => o.value === v)?.label ?? null;
      return { type: type!, refId: refId ?? null, label };
    };
    return { options, parse };
  }, [lk.data]);
}

function videoDurationMin(file: File): Promise<number> {
  return new Promise((resolve) => {
    if (!file.type.startsWith('video/')) return resolve(10);
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.preload = 'metadata';
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Math.max(1, Math.round((v.duration || 600) / 60)));
    };
    v.onerror = () => resolve(10);
    v.src = url;
  });
}

/** Category picker as three tinted cards. */
function CategoryPicker({ value, onChange, disabled, idPrefix }: { value: string; onChange: (v: 'REQUIRED' | 'OPTIONAL' | 'ONBOARDING') => void; disabled?: boolean; idPrefix: string }) {
  return (
    <div className="ln2-catpick" role="radiogroup" aria-labelledby={`${idPrefix}-cat-l`}>
      {(['REQUIRED', 'OPTIONAL', 'ONBOARDING'] as const).map((k) => {
        const c = catOf(k);
        return (
          <button key={k} type="button" role="radio" aria-checked={value === k} disabled={disabled} className={`ln2-catpick-opt${value === k ? ' on' : ''}`} style={tint(c.color)} onClick={() => onChange(k)}>
            <span className="ln2-catpick-ic" aria-hidden="true">
              <Icon name={c.icon} size={15} />
            </span>
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

function UploadCourse({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { options, parse } = useAssignOptions();
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [cert, setCert] = useState('Yes');
  const [assign, setAssign] = useState<string | null>(null);
  const [category, setCategory] = useState<'REQUIRED' | 'OPTIONAL' | 'ONBOARDING'>('REQUIRED');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const assignValue = assign ?? options[0]?.value ?? 'ALL';

  async function submit() {
    if (title.trim().length < 3) return setErr('Title is required');
    if (!file) return setErr('Add the first video (or a PDF)');
    setBusy(true);
    setErr(null);
    try {
      const durationMin = await videoDurationMin(file);
      const up = await uploadFile(file, 'lms');
      const a = parse(assignValue);
      const c = await hubApi.createCourse({
        title: title.trim(),
        description: null,
        category: assignValue === 'NEW_JOINERS' ? 'ONBOARDING' : category,
        certificateOnCompletion: cert === 'Yes',
        videoFileId: up.id,
        lessonTitle: null,
        durationMin,
        assignTo: a ? { type: a.type as 'ALL', refId: a.refId, label: a.label } : null,
        dueInDays: due ? Number(due) : null,
        publish: true,
      });
      toast('Course published');
      await qc.invalidateQueries({ queryKey: hubKeys.lms });
      onCreated(c.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={<DialogTitle icon="upload">Upload course</DialogTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
            <Icon name="rocket" size={15} />
            {busy ? 'Publishing…' : 'Publish'}
          </button>
        </>
      }
    >
      <div className="wk-hint" style={{ marginBottom: 14 }}>
        <Icon name="bell" size={15} />
        <span>The file becomes the first lesson. Everyone in the audience is enrolled and notified; you can add more lessons right after publishing.</span>
      </div>
      <div className="form-grid">
        <div className="field span-2"><label htmlFor="c-title">Title</label><input id="c-title" className="input" value={title} placeholder="e.g. Secure coding basics" onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field span-2"><label>Video</label><FileDrop file={file} onFile={setFile} accept="video/mp4,video/webm,video/quicktime,application/pdf" label="Drop an mp4, mov or webm (or a PDF) or browse" /></div>
        <div className="field span-2">
          <label id="up-cat-l">Category</label>
          <CategoryPicker idPrefix="up" value={assignValue === 'NEW_JOINERS' ? 'ONBOARDING' : category} disabled={assignValue === 'NEW_JOINERS'} onChange={setCategory} />
        </div>
        <div className="field"><label htmlFor="c-assign">Assign to</label><select id="c-assign" className="input" value={assignValue} onChange={(e) => setAssign(e.target.value)}>{options.map((o) => <option key={o.value || 'none'} value={o.value}>{o.label}</option>)}</select></div>
        <div className="field"><label htmlFor="c-due">Due in (days)</label><input id="c-due" className="input" type="number" min={1} max={365} placeholder={assignValue === 'NEW_JOINERS' ? '14' : 'No due date'} value={due} onChange={(e) => setDue(e.target.value)} /></div>
        <div className="field">
          <label>Certificate on completion</label>
          <Seg options={[{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }]} value={cert} onChange={setCert} />
        </div>
      </div>
      {err && (
        <div className="ln2-err" role="alert">
          <Icon name="alert" size={15} />
          {err}
        </div>
      )}
    </Modal>
  );
}

// ── Manage courses (lms.manage) ──────────────────────────────────────────

function ManageCourses({ onOpen, onUpload }: { onOpen: (id: string) => void; onUpload: () => void }) {
  const rows = useQuery({ queryKey: hubKeys.lmsManage, queryFn: hubApi.manageCourses });
  const [search, setSearch] = useState('');
  const data = rows.data;
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (data ?? []).filter((r) => !s || r.title.toLowerCase().includes(s) || r.assignedTo.toLowerCase().includes(s) || r.categoryLabel.toLowerCase().includes(s));
  }, [data, search]);
  const live = (data ?? []).filter((r) => r.status === 'PUBLISHED');
  const enrolled = (data ?? []).reduce((s, r) => s + r.enrolled, 0);
  const overdue = (data ?? []).reduce((s, r) => s + r.overdue, 0);
  const avg = live.length ? Math.round(live.reduce((s, r) => s + r.completedPct, 0) / live.length) : 0;

  const cols: Column<ManageCourseRow>[] = [
    {
      key: 'title',
      header: 'Course',
      render: (r) => (
        <span className="ln2-mc" style={tint(catOf(r.category).color)}>
          <span className="ln2-mc-ic" aria-hidden="true">
            <Icon name={catOf(r.category).icon} size={15} />
          </span>
          <span className="ln2-mc-text">
            <b>{r.title}</b>
            <span>
              {r.categoryLabel} · {r.lessons} {r.lessons === 1 ? 'lesson' : 'lessons'} · {r.durationLabel}
            </span>
          </span>
        </span>
      ),
    },
    {
      key: 'assigned',
      header: 'Assigned to',
      render: (r) => (
        <span className="ln2-aud">
          <Icon name="users" size={13} />
          {r.assignedTo}
        </span>
      ),
    },
    { key: 'enrolled', header: 'Enrolled', num: true, render: (r) => <b className="tnum">{r.enrolled}</b> },
    { key: 'done', header: 'Completed', render: (r) => <Progress pct={r.completedPct} /> },
    { key: 'overdue', header: 'Overdue', num: true, render: (r) => (r.overdue ? <HealthPill kind="bad">{r.overdue}</HealthPill> : <span className="faint">0</span>) },
    { key: 'status', header: 'Status', render: (r) => <HealthPill kind={courseStatus(r.status).kind}>{courseStatus(r.status).label}</HealthPill> },
    {
      key: 'go',
      header: '',
      render: () => (
        <span className="wk-row-go" aria-hidden="true">
          <Icon name="chevronRight" size={16} />
        </span>
      ),
    },
  ];
  if (rows.error) return <ErrorBlock error={rows.error} retry={() => void rows.refetch()} />;
  return (
    <>
      {data && (
        <StatTiles
          items={[
            { icon: 'layers', tone: 'blue', label: 'Courses', value: data.length, sub: `${live.length} published · ${data.filter((r) => r.status === 'DRAFT').length} draft` },
            { icon: 'users', tone: 'violet', label: 'Enrolments', value: enrolled, sub: 'Across all courses' },
            { icon: 'trendingUp', tone: 'green', label: 'Avg. completion', value: `${avg}%`, sub: 'Published courses' },
            { icon: 'alert', tone: overdue ? 'amber' : 'slate', label: 'Overdue learners', value: overdue, sub: overdue ? 'Open a course for the report' : 'Nobody is late' },
          ]}
        />
      )}
      <div className="pcard wk-list-card">
        <SectionHead
          icon="settings"
          title="Manage courses"
          count={data ? shown.length : undefined}
          end={
            <button className="btn btn-secondary btn-sm" onClick={onUpload}>
              <Icon name="upload" size={14} />
              Upload course
            </button>
          }
        />
        {(data?.length ?? 0) > 4 && (
          <div className="wk-filterbar">
            <span />
            <SearchBox value={search} onChange={setSearch} placeholder="Search courses or audiences" />
          </div>
        )}
        <div className="ptable wk-ptable">
          <DataTable columns={cols} rows={data ? shown : undefined} rowKey={(r) => r.id} loading={rows.isLoading} onRowClick={(r) => onOpen(r.id)} empty={search ? 'No courses match your search.' : 'No courses yet. Use Upload course to publish the first one.'} />
        </div>
      </div>
    </>
  );
}

function CourseEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toastError, toast } = useToast();
  const course = useQuery({ queryKey: hubKeys.course(id), queryFn: () => hubApi.course(id) });
  const report = useQuery({ queryKey: hubKeys.courseReport(id), queryFn: () => hubApi.courseReport(id) });
  const { options, parse } = useAssignOptions();
  const [view, setView] = useState<'lessons' | 'assign' | 'report' | 'details'>('lessons');
  const [lesson, setLesson] = useState({ title: '', type: 'VIDEO' as 'VIDEO' | 'DOCUMENT', duration: '5', content: '' });
  const [lessonFile, setLessonFile] = useState<File | null>(null);
  const [assign, setAssign] = useState({ value: 'ALL', required: true, due: '' });
  const [confirm, setConfirm] = useState<null | { kind: 'archive' } | { kind: 'lesson'; id: string; title: string }>(null);
  const [busy, setBusy] = useState(false);
  const inv = () => {
    void qc.invalidateQueries({ queryKey: hubKeys.lms });
  };
  const run = async (fn: () => Promise<CourseDetail | unknown>, success?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'lessons' in (r as CourseDetail)) qc.setQueryData(hubKeys.course(id), r);
      inv();
      if (success) toast(success);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const d = course.data;
  const [details, setDetails] = useState<{ title: string; description: string; category: string; cert: boolean } | null>(null);
  useEffect(() => {
    if (d && !details) setDetails({ title: d.title, description: d.description ?? '', category: d.category, cert: d.certificateOnCompletion });
  }, [d, details]);

  async function addLesson() {
    const ok = await run(async () => {
      let fileId: string | null = null;
      let duration = Number(lesson.duration) || 5;
      if (lessonFile) {
        if (lesson.type === 'VIDEO') duration = await videoDurationMin(lessonFile);
        fileId = (await uploadFile(lessonFile, 'lms')).id;
      }
      return hubApi.addLesson(id, { title: lesson.title, type: lesson.type, fileId, durationMin: duration, content: lesson.content || null });
    }, 'Lesson added');
    if (ok) {
      setLesson({ title: '', type: 'VIDEO', duration: '5', content: '' });
      setLessonFile(null);
    }
  }

  function move(i: number, dir: -1 | 1) {
    if (!d) return;
    const ids = d.lessons.map((l) => l.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void run(() => hubApi.reorderLessons(id, ids));
  }

  const c = catOf(d?.category ?? '');
  const st = courseStatus(d?.status ?? '');
  const doneCount = report.data?.filter((r) => r.status === 'COMPLETED').length ?? 0;
  const reportCols: Column<CourseReportRow>[] = [
    { key: 'name', header: 'Employee', render: (r) => <Person name={r.name} sub={r.department ?? undefined} /> },
    { key: 'progress', header: 'Progress', render: (r) => <span className="ln2-rep-prog"><Progress pct={r.progressPct} /><span className="faint tnum">{r.lessonsDone}/{r.lessonsTotal} lessons</span></span> },
    { key: 'due', header: 'Due', render: (r) => (r.overdue ? <HealthPill kind="bad">{r.dueLabel ?? 'Overdue'}</HealthPill> : <span className="faint">{r.dueLabel ?? '—'}</span>) },
    {
      key: 'status',
      header: 'Status',
      render: (r) =>
        r.status === 'COMPLETED' ? <HealthPill kind="good">Completed</HealthPill> : r.status === 'IN_PROGRESS' ? <HealthPill kind="done">In progress</HealthPill> : r.status === 'OVERDUE' ? <HealthPill kind="bad">Overdue</HealthPill> : <HealthPill kind="idle">Not started</HealthPill>,
    },
  ];

  return (
    <Modal
      title={<DialogTitle icon="graduation">{d ? `Course · ${d.title}` : 'Course'}</DialogTitle>}
      onClose={onClose}
      wide
      actions={
        <>
          {d?.status !== 'ARCHIVED' && (
            <button className="btn btn-ghost wk-danger-ghost" disabled={busy} onClick={() => setConfirm({ kind: 'archive' })}>
              <Icon name="archive" size={15} />
              Archive
            </button>
          )}
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
          {d && d.status !== 'PUBLISHED' && (
            <button className="btn btn-primary" disabled={busy || !d.lessons.length} onClick={() => void run(() => hubApi.publishCourse(id), 'Course published')}>
              <Icon name="rocket" size={15} />
              Publish
            </button>
          )}
        </>
      }
    >
      {course.isLoading ? (
        <Loading />
      ) : course.error ? (
        <ErrorBlock error={course.error} />
      ) : (
        d && (
          <div className="ln2-ed" style={tint(c.color)}>
            <div className="ln2-ed-head">
              <span className="ln2-ed-ic" aria-hidden="true">
                <Icon name={c.icon} size={20} />
              </span>
              <div className="ln2-ed-text">
                <span className="ln2-ed-k">{d.kicker}</span>
                <div className="ln2-ed-tags">
                  <HealthPill kind={st.kind}>{st.label}</HealthPill>
                  {d.certificateOnCompletion && (
                    <span className="ln2-ed-tag">
                      <Icon name="award" size={12} />
                      Certificate
                    </span>
                  )}
                </div>
              </div>
              <div className="ln2-ed-nums">
                <span><b className="tnum">{d.lessons.length}</b>lessons</span>
                <span><b className="tnum">{report.data?.length ?? '—'}</b>enrolled</span>
                <span><b className="tnum">{report.data?.length ? `${Math.round((doneCount / report.data.length) * 100)}%` : '—'}</b>completed</span>
              </div>
            </div>
            {d.status === 'DRAFT' && !d.lessons.length && (
              <div className="wk-banner is-warn">
                <Icon name="alert" size={16} />
                <span>Add at least one lesson before you publish this course.</span>
              </div>
            )}
            <PillTabs
              label="Course sections"
              value={view}
              onChange={setView}
              tabs={[
                { value: 'lessons' as const, label: 'Lessons', icon: 'listChecks', count: d.lessons.length },
                { value: 'assign' as const, label: 'Assignments', icon: 'users', count: d.assignments.length },
                { value: 'report' as const, label: 'Report', icon: 'trendingUp', count: report.data ? report.data.length : null },
                { value: 'details' as const, label: 'Details', icon: 'pen' },
              ]}
            />
            <div>
              {view === 'lessons' && (
                <div className="stack" style={{ gap: 14 }}>
                  {d.lessons.length ? (
                    <div className="ln2-rows">
                      {d.lessons.map((l, i) => (
                        <div key={l.id} className="ln2-row">
                          <span className="ln2-row-n tnum">{l.order}</span>
                          <span className="ln2-row-ic" aria-hidden="true">
                            <Icon name={l.type === 'DOCUMENT' ? 'fileText' : 'video'} size={15} />
                          </span>
                          <span className="ln2-row-text">
                            <b>{l.title}</b>
                            <span>
                              {l.type === 'DOCUMENT' ? 'Document' : 'Video'} · {l.durationLabel}
                              {l.fileId ? '' : ' · '}
                              {!l.fileId && <em className="ln2-nofile">no file</em>}
                            </span>
                          </span>
                          <span className="ln2-row-acts">
                            <button className="ln2-ibtn" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${l.title} up`} title="Move up">
                              <Icon name="chevronDown" size={15} className="ln2-flip" />
                            </button>
                            <button className="ln2-ibtn" disabled={busy || i === d.lessons.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${l.title} down`} title="Move down">
                              <Icon name="chevronDown" size={15} />
                            </button>
                            <button className="ln2-ibtn is-danger" disabled={busy} onClick={() => setConfirm({ kind: 'lesson', id: l.id, title: l.title })} aria-label={`Remove ${l.title}`} title="Remove">
                              <Icon name="trash" size={15} />
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="wk-hint">
                      <Icon name="video" size={15} />
                      <span>No lessons yet — add the first one below.</span>
                    </div>
                  )}
                  <div className="ln2-addbox">
                    <div className="nd-sec-title">
                      <Icon name="plus" size={13} />
                      Add a lesson
                    </div>
                    <div className="form-grid">
                      <div className="field"><label htmlFor="l-title">Lesson title</label><input id="l-title" className="input" value={lesson.title} onChange={(e) => setLesson({ ...lesson, title: e.target.value })} /></div>
                      <div className="field">
                        <label>Type</label>
                        <Seg options={[{ value: 'VIDEO' as const, label: 'Video' }, { value: 'DOCUMENT' as const, label: 'Document (PDF)' }]} value={lesson.type} onChange={(v) => setLesson({ ...lesson, type: v })} />
                      </div>
                      <div className="field span-2"><label>File</label><FileDrop file={lessonFile} onFile={setLessonFile} accept={lesson.type === 'VIDEO' ? 'video/mp4,video/webm,video/quicktime' : 'application/pdf'} /></div>
                      <div className="field"><label htmlFor="l-dur">Minutes</label><input id="l-dur" className="input" type="number" min={1} max={600} value={lesson.duration} onChange={(e) => setLesson({ ...lesson, duration: e.target.value })} disabled={lesson.type === 'VIDEO' && !!lessonFile} /></div>
                      <div className="field"><label htmlFor="l-notes">Notes</label><input id="l-notes" className="input" value={lesson.content} onChange={(e) => setLesson({ ...lesson, content: e.target.value })} /></div>
                    </div>
                    <div>
                      <button className="btn btn-secondary" disabled={busy || lesson.title.trim().length < 2 || (lesson.type === 'VIDEO' && !lessonFile && !lesson.content.trim())} onClick={() => void addLesson()}>
                        <Icon name="plus" size={15} />
                        Add lesson
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {view === 'assign' && (
                <div className="stack" style={{ gap: 14 }}>
                  {d.assignments.length ? (
                    <div className="ln2-rows">
                      {d.assignments.map((a) => (
                        <div key={a.id} className="ln2-row">
                          <span className="ln2-row-ic" aria-hidden="true">
                            <Icon name="users" size={15} />
                          </span>
                          <span className="ln2-row-text">
                            <b>{a.label}</b>
                            <span>
                              {a.dueInDays ? `Due in ${a.dueInDays} days · ` : 'No due date · '}
                              {a.enrolled} enrolled
                            </span>
                          </span>
                          <HealthPill kind={a.required ? 'done' : 'idle'}>{a.required ? 'Required' : 'Optional'}</HealthPill>
                          <button className="btn btn-ghost btn-sm wk-danger-ghost" disabled={busy} onClick={() => void run(() => hubApi.deleteAssignment(a.id), 'Assignment removed')}>
                            <Icon name="trash" size={14} />
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="wk-hint">
                      <Icon name="layers" size={15} />
                      <span>Not assigned — people can self-enrol from the catalogue.</span>
                    </div>
                  )}
                  <div className="ln2-addbox">
                    <div className="nd-sec-title">
                      <Icon name="userPlus" size={13} />
                      Assign to an audience
                    </div>
                    <div className="form-grid">
                      <div className="field"><label htmlFor="a-to">Assign to</label><select id="a-to" className="input" value={assign.value} onChange={(e) => setAssign({ ...assign, value: e.target.value })}>{options.filter((o) => o.value).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></div>
                      <div className="field"><label htmlFor="a-due">Due in (days)</label><input id="a-due" className="input" type="number" min={1} max={365} placeholder="No due date" value={assign.due} onChange={(e) => setAssign({ ...assign, due: e.target.value })} /></div>
                      <label className="ln2-check"><input type="checkbox" checked={assign.required} onChange={(e) => setAssign({ ...assign, required: e.target.checked })} /> Required</label>
                    </div>
                    <div>
                      <button className="btn btn-secondary" disabled={busy} onClick={() => { const a = parse(assign.value); if (a) void run(() => hubApi.addAssignment(id, { audienceType: a.type, refId: a.refId, label: a.label, required: assign.required, dueInDays: assign.due ? Number(assign.due) : null }), 'Course assigned'); }}>
                        <Icon name="userPlus" size={15} />
                        Add assignment
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {view === 'report' && (
                <div className="stack" style={{ gap: 12 }}>
                  <div className="ln2-rep-head">
                    <Ring pct={report.data?.length ? Math.round((doneCount / report.data.length) * 100) : 0} size={52} stroke={5} />
                    <div className="ln2-rep-text">
                      <b>
                        {doneCount} of {report.data?.length ?? 0} completed
                      </b>
                      <span>{report.data?.filter((r) => r.overdue).length ?? 0} overdue · {report.data?.filter((r) => r.status === 'IN_PROGRESS').length ?? 0} in progress</span>
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={() => void download(`/lms/courses/${id}/report.csv`).catch(toastError)}>
                      <Icon name="download" size={14} />
                      Download CSV
                    </button>
                  </div>
                  <div className="ptable wk-ptable">
                    <DataTable columns={reportCols} rows={report.data} rowKey={(r) => r.enrollmentId} loading={report.isLoading} empty="Nobody is enrolled yet." />
                  </div>
                </div>
              )}
              {view === 'details' && details && (
                <div className="form-grid">
                  <div className="field span-2"><label htmlFor="d-title">Title</label><input id="d-title" className="input" value={details.title} onChange={(e) => setDetails({ ...details, title: e.target.value })} /></div>
                  <div className="field span-2"><label htmlFor="d-desc">Description</label><textarea id="d-desc" className="input" rows={3} value={details.description} onChange={(e) => setDetails({ ...details, description: e.target.value })} /></div>
                  <div className="field span-2">
                    <label id="ed-cat-l">Category</label>
                    <CategoryPicker idPrefix="ed" value={details.category} onChange={(v) => setDetails({ ...details, category: v })} />
                  </div>
                  <label className="ln2-check span-2"><input type="checkbox" checked={details.cert} onChange={(e) => setDetails({ ...details, cert: e.target.checked })} /> Certificate on completion</label>
                  <div className="span-2">
                    <button className="btn btn-primary" disabled={busy} onClick={() => void run(() => hubApi.updateCourse(id, { title: details.title, description: details.description || null, category: details.category, certificateOnCompletion: details.cert }), 'Course updated')}>
                      <Icon name="check" size={15} />
                      Save
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm.kind === 'archive' ? 'Archive this course?' : `Remove “${confirm.title}”?`}
          body={confirm.kind === 'archive' ? 'Learners keep their certificates; the course leaves the catalogue.' : 'Learners lose their progress on this lesson.'}
          confirmLabel={confirm.kind === 'archive' ? 'Archive' : 'Remove'}
          danger
          onConfirm={() => { const c = confirm; setConfirm(null); void run(() => (c.kind === 'archive' ? hubApi.archiveCourse(id) : hubApi.deleteLesson(c.id)), c.kind === 'archive' ? 'Course archived' : 'Lesson removed'); }}
          onClose={() => setConfirm(null)}
        />
      )}
    </Modal>
  );
}
