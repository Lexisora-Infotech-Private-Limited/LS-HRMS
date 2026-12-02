import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { APPRAISAL_STATUS_LABELS, KRA_RATING_LABELS, formatDate, type AppraisalReviewInput, type ReviewDetail } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { Icon } from '@/components/icons';
import { DialogTitle, WorkHero } from '@/components/premium';
import { ErrorBlock, Loading, StatusTag } from '@/components/ui';
import { peopleApi, peopleKeys } from '../api';
import { reviewTag, scoreClass } from './AppraisalsPage';
import '../people.css';

type Draft = Record<string, { rating: number | null; comment: string }>;

function weighted(items: ReviewDetail['items'], d: Draft): number | null {
  if (!items.length || items.some((i) => d[i.id]?.rating == null)) return null;
  const w = items.reduce((a, i) => a + i.weight, 0);
  return w ? Math.round((items.reduce((a, i) => a + i.weight * (d[i.id]!.rating as number), 0) / w) * 100) / 100 : null;
}
const band = (s: number | null) => (s == null ? null : s >= 4.5 ? 'Outstanding' : s >= 3.5 ? 'Exceeds expectations' : s >= 2.5 ? 'Meets expectations' : s >= 1.5 ? 'Needs improvement' : 'Unsatisfactory');

function Rating({ value, onChange, disabled }: { value: number | null; onChange?: (v: number) => void; disabled?: boolean }) {
  const ro = disabled || !onChange;
  return (
    <div className={`pp-rating${ro ? ' ro' : ''}`}>
      <div className="pp-rates" role="radiogroup" aria-label="Rating 1 to 5">
        {[1, 2, 3, 4, 5].map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            className={`pp-rate r${v}${value === v ? ' on' : ''}${value != null && v < value ? ' below' : ''}`}
            title={KRA_RATING_LABELS[v - 1]}
            disabled={ro}
            onClick={() => onChange?.(v)}
          >
            {v}
          </button>
        ))}
      </div>
      <span className={`pp-rate-label${value != null ? ` r${value}` : ''}`}>{value != null ? KRA_RATING_LABELS[value - 1] : ro ? 'Not rated' : 'Pick a rating'}</span>
    </div>
  );
}

/** /appraisals/review/:id — self review, manager review, calibration and acknowledgement. */
export default function ReviewPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const q = useQuery({ queryKey: [...peopleKeys.appraisals, 'review', id], queryFn: () => peopleApi.review(id) });
  const r = q.data;
  const [self, setSelf] = useState<Draft>({});
  const [mgr, setMgr] = useState<Draft>({});
  const [loadedFor, setLoadedFor] = useState('');
  const [calibrating, setCalibrating] = useState(false);
  const [ack, setAck] = useState(false);
  useEffect(() => {
    if (!r || loadedFor === r.id) return;
    setSelf(Object.fromEntries(r.items.map((i) => [i.id, { rating: i.selfRating, comment: i.selfComment ?? '' }])));
    setMgr(Object.fromEntries(r.items.map((i) => [i.id, { rating: i.managerRating, comment: i.managerComment ?? '' }])));
    setLoadedFor(r.id);
  }, [r, loadedFor]);

  const inv = [peopleKeys.appraisals];
  const save = useAction((b: AppraisalReviewInput) => peopleApi.saveReview(id, b), { success: (_x, b) => (b.submit ? 'Review submitted' : 'Draft saved'), invalidate: inv });
  const calibrate = useAction((b: { score: number; note: string | null }) => peopleApi.calibrate(id, b.score, b.note), { success: 'Calibrated score saved', invalidate: inv });
  const acknowledge = useAction((comment: string | null) => peopleApi.acknowledge(id, comment), { success: 'Acknowledged · thank you', invalidate: inv });

  if (q.error) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  if (!r) return <Loading />;
  const selfEditable = r.isSelf && !r.isReviewer && r.cycleStatus === 'SELF_REVIEW' && r.selfStatus !== 'SUBMITTED';
  const mgrEditable = r.isReviewer && (r.cycleStatus === 'SELF_REVIEW' || r.cycleStatus === 'MANAGER_REVIEW') && r.managerStatus !== 'SUBMITTED';
  const mgrCanSubmit = mgrEditable && r.cycleStatus === 'MANAGER_REVIEW';
  const editing = selfEditable ? 'self' : mgrEditable ? 'manager' : null;
  const draft = editing === 'self' ? self : mgr;
  const liveScore = editing ? weighted(r.items, draft) : null;
  const submit = (s: boolean) => save.mutate({ ratings: Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, { rating: v.rating, comment: v.comment || null }])), submit: s });
  const showMgrCol = !r.isSelf || r.cycleStatus === 'CLOSED' || r.isReviewer || r.canCalibrate;
  const rated = editing ? r.items.filter((i) => draft[i.id]?.rating != null).length : 0;

  return (
    <div data-screen-label="Appraisal review" className="stack" style={{ gap: 20 }}>
      <button className="wk-back" onClick={() => nav(-1)}>
        <Icon name="arrowLeft" size={15} />Back
      </button>
      <WorkHero
        icon={r.isSelf ? 'user' : 'users'}
        kicker={`${r.cycleName} · ${APPRAISAL_STATUS_LABELS[r.cycleStatus] ?? r.cycleStatus}`}
        title={r.isSelf ? 'Your self review' : `Review · ${r.employee}`}
        sub={`${r.employee} · reviewer ${r.reviewer}`}
      />
      <div className="pp-rv-status">
        <div className="pp-rv-stat"><span className="faint">Self</span>{reviewTag(r.selfStatus)}</div>
        <div className="pp-rv-stat"><span className="faint">Manager</span>{reviewTag(r.managerStatus)}</div>
        {r.finalScore != null && (
          <div className="pp-rv-stat">
            <span className="faint">Final</span>
            <span className={`pp-final ${scoreClass(r.finalScore)}`}><Icon name="award" size={14} />{r.finalScore.toFixed(2)}{r.band ? ` · ${r.band}` : ''}</span>
          </div>
        )}
        {editing && (
          <div className="pp-rv-stat pp-rv-progress">
            <span className="faint">Rated</span>
            <span className="tnum"><b>{rated}</b> of {r.items.length} KRAs</span>
            <span className="ap-pct-bar"><span style={{ width: `${(rated / Math.max(1, r.items.length)) * 100}%` }} /></span>
          </div>
        )}
      </div>
      {r.isReviewer && !r.showSelfToReviewer && <div className="wk-banner"><Icon name="hourglass" size={16} /><span>The self review is not submitted yet; you will see the employee's ratings once it is.</span></div>}
      {r.isSelf && r.cycleStatus !== 'CLOSED' && r.selfStatus === 'SUBMITTED' && <div className="wk-banner"><Icon name="checkCircle" size={16} /><span>Submitted. Your manager's ratings and the final result show here once the cycle closes.</span></div>}
      <div className="stack" style={{ gap: 14 }}>
        {r.items.map((k, n) => (
          <div key={k.id} className="pp-app">
            <div className="pp-app-head">
              <span className="pp-app-n">{n + 1}</span>
              <div className="pp-app-title">
                <div className="pp-app-name">{k.title}</div>
                {k.description && <div className="pp-sub">{k.description}</div>}
                {k.measurement && <div className="pp-sub"><Icon name="target" size={12} /> Measured by: {k.measurement}</div>}
              </div>
              <span className="pp-weight" title="Weight of this KRA in the score">
                <span className="tnum">{k.weight}%</span>
                <span className="ap-pct-bar"><span style={{ width: `${Math.min(100, k.weight)}%` }} /></span>
              </span>
            </div>
            <div className={`pp-review-grid${showMgrCol ? '' : ' one'}`}>
              <div className="pp-review-col">
                <div className="kicker"><Icon name="user" size={12} />Self</div>
                {editing === 'self' ? (
                  <>
                    <Rating value={self[k.id]?.rating ?? null} onChange={(v) => setSelf((s) => ({ ...s, [k.id]: { rating: v, comment: s[k.id]?.comment ?? '' } }))} />
                    <textarea className="input" placeholder="What did you deliver? Evidence, links, numbers" value={self[k.id]?.comment ?? ''} onChange={(e) => setSelf((s) => ({ ...s, [k.id]: { rating: s[k.id]?.rating ?? null, comment: e.target.value } }))} />
                  </>
                ) : (
                  <>
                    <Rating value={k.selfRating} disabled />
                    {k.selfComment ? <div style={{ fontSize: 13 }}>{k.selfComment}</div> : <div className="faint" style={{ fontSize: 13 }}>—</div>}
                  </>
                )}
              </div>
              {showMgrCol && (
                <div className="pp-review-col is-mgr">
                  <div className="kicker"><Icon name="users" size={12} />Manager</div>
                  {editing === 'manager' ? (
                    <>
                      <Rating value={mgr[k.id]?.rating ?? null} onChange={(v) => setMgr((s) => ({ ...s, [k.id]: { rating: v, comment: s[k.id]?.comment ?? '' } }))} />
                      <textarea className="input" placeholder="Your assessment" value={mgr[k.id]?.comment ?? ''} onChange={(e) => setMgr((s) => ({ ...s, [k.id]: { rating: s[k.id]?.rating ?? null, comment: e.target.value } }))} />
                    </>
                  ) : (
                    <>
                      <Rating value={k.managerRating} disabled />
                      {k.managerComment ? <div style={{ fontSize: 13 }}>{k.managerComment}</div> : <div className="faint" style={{ fontSize: 13 }}>—</div>}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="pp-rv-bar">
        <div className="pp-rv-scores">
          {editing ? (
            <span className="pp-rv-score">
              <span className={`pp-rv-score-n${liveScore != null ? ` ${scoreClass(liveScore)}` : ''}`}>{liveScore != null ? liveScore.toFixed(2) : '—'}</span>
              <span>Weighted score{liveScore != null && <span className="faint"> · {band(liveScore)}</span>}</span>
            </span>
          ) : (
            <>
              {r.selfScore != null && <span className="pp-rv-score"><span className={`pp-rv-score-n ${scoreClass(r.selfScore)}`}>{r.selfScore.toFixed(2)}</span><span>Self</span></span>}
              {r.managerScore != null && <span className="pp-rv-score"><span className={`pp-rv-score-n ${scoreClass(r.managerScore)}`}>{r.managerScore.toFixed(2)}</span><span>Manager</span></span>}
            </>
          )}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {editing && <button className="btn btn-secondary" disabled={save.isPending} onClick={() => submit(false)}><Icon name="fileText" size={15} />Save draft</button>}
          {(selfEditable || mgrCanSubmit) && <button className="btn btn-primary" disabled={save.isPending || liveScore == null} title={liveScore == null ? 'Rate every KRA first' : undefined} onClick={() => submit(true)}><Icon name="send" size={15} />Submit</button>}
          {mgrEditable && !mgrCanSubmit && <span className="faint" style={{ fontSize: 12.5 }}>You can submit once manager reviews open.</span>}
          {r.canCalibrate && <button className="btn btn-primary" onClick={() => setCalibrating(true)}><Icon name="target" size={15} />Calibrate</button>}
          {r.isSelf && r.cycleStatus === 'CLOSED' && !r.acknowledgedAt && <button className="btn btn-primary" onClick={() => setAck(true)}><Icon name="check" size={15} />Acknowledge</button>}
        </div>
      </div>
      {r.acknowledgedAt && (
        <div className="wk-hint">
          <Icon name="checkCircle" size={14} />
          <span>Acknowledged on {formatDate(r.acknowledgedAt)}{r.employeeComment ? ` · “${r.employeeComment}”` : ''}</span>
        </div>
      )}
      {r.cycleStatus === 'CLOSED' && r.band && <span style={{ alignSelf: 'flex-start' }}><StatusTag status="closed" label={`Final band: ${r.band}`} /></span>}
      {calibrating && (
        <FormModal
          title={<DialogTitle icon="target">{`Calibrate ${r.employee}`}</DialogTitle>}
          fields={[
            { name: 'score', label: 'Calibrated score (1–5)', type: 'number', required: true },
            { name: 'note', label: 'Calibration note', type: 'area' },
          ]}
          initial={{ score: r.finalScore ?? r.managerScore ?? '' }}
          submitLabel="Save score"
          onClose={() => setCalibrating(false)}
          onSubmit={(v) => calibrate.mutateAsync({ score: Number(v.score), note: (v.note as string) || null })}
        />
      )}
      {ack && (
        <FormModal
          title={<DialogTitle icon="check">Acknowledge your appraisal</DialogTitle>}
          fields={[{ name: 'comment', label: 'Comment (optional)', type: 'area' }]}
          submitLabel="Acknowledge"
          onClose={() => setAck(false)}
          onSubmit={(v) => acknowledge.mutateAsync((v.comment as string) || null)}
        />
      )}
    </div>
  );
}
