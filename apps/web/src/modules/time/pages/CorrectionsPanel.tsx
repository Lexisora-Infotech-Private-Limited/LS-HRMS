import { useState } from 'react';
import type { RegularizationRow } from '@lexisora/shared';
import { ConfirmDialog, ErrorBlock, Loading, Modal, Tag, toneFor } from '@/components/ui';
import { Icon, IconTile, type IconName } from '@/components/icons';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcSeg, type RcTone } from '@/modules/people/recruit-ui';
import { HrIc, HrPill } from './HrKit';
import { fileUrl, post } from '@/lib/api';
import { useAction } from '@/lib/query';
import { stamp, tk, useMyRegs, useRegs } from '../api';
import '../time.css';

type Status = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
const STATUS_LABEL: Record<string, string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };
/** "2026-09-28" → "September" */
const monthName = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });

/**
 * Attendance corrections (regularizations) awaiting a decision. Managers see requests routed to
 * them; HR (attendance.manage) sees everyone's. Used on Timesheet approvals and Attendance → Corrections.
 */
export function CorrectionsPanel() {
  const [status, setStatus] = useState<Status>('PENDING');
  const q = useRegs(status);
  const [deciding, setDeciding] = useState<{ row: RegularizationRow; action: 'approve' | 'reject' } | null>(null);

  return (
    <div className="time-panel hr-corr-panel">
      <div className="hr-corr-head">
        <span className="hr-corr-intro">
          <HrIc icon="calendarCheck" tone="blue" size={40} solid />
          <span>Missed punches, wrong times and late-mark excuses. Approving rewrites the day's punches and recomputes attendance.</span>
        </span>
        <RcSeg<Status>
          label="Status"
          options={[
            { value: 'PENDING', label: 'Waiting', icon: 'hourglass' },
            { value: 'APPROVED', label: 'Approved', icon: 'checkCircle' },
            { value: 'REJECTED', label: 'Rejected', icon: 'xCircle' },
            { value: 'ALL', label: 'All', icon: 'layers' },
          ]}
          value={status}
          onChange={setStatus}
        />
      </div>
      {q.isLoading && <Loading />}
      {q.isError && <ErrorBlock error={q.error} retry={() => void q.refetch()} />}
      {q.data && !q.data.length && (
        <RcEmpty icon={status === 'PENDING' ? 'checkCircle' : 'calendarCheck'} title={status === 'PENDING' ? 'All clear' : 'Nothing here'}>
          {status === 'PENDING' ? 'No correction requests waiting for you.' : 'No correction requests here.'}
        </RcEmpty>
      )}
      <div className="hr-corr-list">
        {q.data?.map((r) => {
          const k = KIND[r.type] ?? KIND_OTHER;
          const st = STATUS_TONE[r.status] ?? 'slate';
          return (
            <div key={r.id} className={`hr-corr t-${k.tone}${r.status === 'PENDING' ? ' pending' : ''}`}>
              <div className="hr-corr-main">
                <div className="hr-corr-top">
                  <span className="hr-corr-who">
                    <RcAvatar name={r.employeeName} size={42} />
                    <span className="hr-corr-name">
                      <b>{r.employeeName}</b>
                      <small><Icon name="calendar" size={12} />{r.dateLabel}</small>
                    </span>
                  </span>
                  <span className="hr-corr-tags">
                    <HrPill tone={st} dot>{STATUS_LABEL[r.status] ?? r.status}</HrPill>
                    {r.devicePunchesNow && <HrPill tone="amber" icon="monitor" title="A biometric or desktop punch for this day arrived after the request was made">Device punches now exist</HrPill>}
                    {r.status === 'PENDING' && r.periodLocked && <HrPill tone="slate" icon="lock">{monthName(r.date)} locked</HrPill>}
                  </span>
                </div>
                <div className="hr-corr-meta">
                  <span className={`hr-kind t-${k.tone}`}><Icon name={k.icon} size={13} />{r.typeLabel}</span>
                  {(r.requestedIn || r.requestedOut) && (
                    <span className="hr-corr-times">
                      <span className="lbl">corrected</span>
                      <span className="in"><Icon name="login" size={12} />in {r.requestedIn ?? '—'}</span>
                      <span className="out"><Icon name="logout" size={12} />out {r.requestedOut ?? '—'}</span>
                    </span>
                  )}
                  {r.status === 'PENDING' && (r.recordedIn || r.recordedOut) && (
                    <span className="hr-corr-times was">
                      <span className="lbl">recorded</span>
                      <span>in {r.recordedIn ?? '—'}</span>
                      <span>out {r.recordedOut ?? '—'}</span>
                    </span>
                  )}
                </div>
                <blockquote className="hr-quote">“{r.reason}”</blockquote>
                <div className="hr-corr-foot">
                  {r.attachmentFileId && (
                    <a className="hr-attach" href={fileUrl(r.attachmentFileId)} target="_blank" rel="noreferrer">
                      <Icon name="paperclip" size={13} />
                      View attachment
                    </a>
                  )}
                  <span>
                    Requested {stamp(r.createdAt)} · approver {r.approverName ?? 'HR'}
                    {r.decidedByName && ` · ${STATUS_LABEL[r.status]?.toLowerCase() ?? 'decided'} by ${r.decidedByName}`}
                    {r.decisionComment && ` · “${r.decisionComment}”`}
                  </span>
                </div>
              </div>
              {r.status === 'PENDING' && (
                <div className="hr-corr-acts">
                  <button className="btn btn-sm hr-btn-reject" onClick={() => setDeciding({ row: r, action: 'reject' })}>
                    <Icon name="x" size={14} />
                    Reject
                  </button>
                  <button
                    className="btn btn-sm hr-btn-approve"
                    disabled={r.periodLocked}
                    title={r.periodLocked ? `${monthName(r.date)} is locked · reject it, or ask HR to unlock the month in Period locks` : undefined}
                    onClick={() => setDeciding({ row: r, action: 'approve' })}
                  >
                    <Icon name="check" size={14} />
                    Approve
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {deciding && <DecisionDialog row={deciding.row} action={deciding.action} onClose={() => setDeciding(null)} />}
    </div>
  );
}

const KIND: Record<string, { icon: IconName; tone: RcTone }> = {
  MISSED_PUNCH: { icon: 'alert', tone: 'amber' },
  WRONG_TIME: { icon: 'clock', tone: 'blue' },
  WFH_FORGOT: { icon: 'laptop', tone: 'teal' },
  ON_DUTY: { icon: 'briefcase', tone: 'violet' },
  LATE_EXCUSE: { icon: 'hourglass', tone: 'red' },
};
const KIND_OTHER: { icon: IconName; tone: RcTone } = { icon: 'pen', tone: 'slate' };
const STATUS_TONE: Record<string, RcTone> = { PENDING: 'amber', APPROVED: 'green', REJECTED: 'red', CANCELLED: 'slate' };

function DecisionDialog({ row, action, onClose }: { row: RegularizationRow; action: 'approve' | 'reject'; onClose: () => void }) {
  const [comment, setComment] = useState('');
  const approve = action === 'approve';
  const act = useAction(() => post(`/regularizations/${row.id}/${action}`, { comment: comment.trim() || null }), {
    success: approve ? 'Correction approved · attendance updated' : 'Correction rejected · employee notified',
    invalidate: [tk.all, ['approvals']],
    onSuccess: onClose,
  });
  const valid = approve || comment.trim().length >= 5;
  return (
    <Modal
      className={RC_DLG}
      title={<RcDlgTitle icon={approve ? 'checkCircle' : 'xCircle'} sub={`${row.dateLabel} · ${row.typeLabel}`}>{`${approve ? 'Approve' : 'Reject'} correction · ${row.employeeName}`}</RcDlgTitle>}
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className={`btn ${approve ? 'btn-primary' : 'btn-danger'}`} disabled={!valid || act.isPending} onClick={() => act.mutate(undefined)}>
            {approve ? 'Approve' : 'Reject'}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        <div className="note hr-dlg-note">
          {row.dateLabel} · {row.typeLabel}
          {(row.requestedIn || row.requestedOut) && ` · in ${row.requestedIn ?? '—'} · out ${row.requestedOut ?? '—'}`}
          {(row.recordedIn || row.recordedOut) && <div className="faint" style={{ marginTop: 4 }}>Recorded now: in {row.recordedIn ?? '—'} · out {row.recordedOut ?? '—'}</div>}
          <blockquote className="hr-quote" style={{ marginTop: 8 }}>“{row.reason}”</blockquote>
        </div>
        {approve && row.type === 'LATE_EXCUSE' && <div className="faint" style={{ fontSize: 12.5 }}>The late mark is removed; a half day booked for this late arrival is given back automatically.</div>}
        {approve && row.type !== 'LATE_EXCUSE' && <div className="faint" style={{ fontSize: 12.5 }}>The day's existing punches are superseded by the corrected times (source: Regularization).</div>}
        <div className="field">
          <label htmlFor="reg-comment">{approve ? 'Comment (optional)' : 'Reason for rejecting'}</label>
          <textarea id="reg-comment" className="input" value={comment} onChange={(e) => setComment(e.target.value)} placeholder={approve ? '' : 'At least 5 characters, shared with the employee'} />
        </div>
      </div>
    </Modal>
  );
}

/** Employee side: my correction requests with status; pending ones can be withdrawn. */
export function MyCorrections() {
  const q = useMyRegs();
  const [cancel, setCancel] = useState<RegularizationRow | null>(null);
  const [all, setAll] = useState(false);
  const act = useAction((id: string) => post(`/regularizations/${id}/cancel`), { success: 'Correction request withdrawn', invalidate: [tk.all], onSuccess: () => setCancel(null) });
  if (q.isError) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  if (!q.data?.length) return null;
  const shown = all ? q.data : q.data.slice(0, 6);
  return (
    <section className="pcard">
      <div className="pcard-h">
        <IconTile name="pen" size={32} />
        <h3>My correction requests</h3>
      </div>
      {shown.map((r) => (
        <div key={r.id} className="time-item att-corr" style={{ alignItems: 'center' }}>
          <span>
            {r.dateLabel} · {r.typeLabel}
            {(r.requestedIn || r.requestedOut) && <span className="faint"> · {r.requestedIn ?? '—'}–{r.requestedOut ?? '—'}</span>}
            {r.decisionComment && <span className="faint" style={{ display: 'block', fontSize: 12 }}>“{r.decisionComment}” — {r.decidedByName ?? 'Manager'}</span>}
          </span>
          <span className="row" style={{ gap: 6 }}>
            <Tag tone={toneFor(r.status)}>{STATUS_LABEL[r.status] ?? r.status}</Tag>
            {r.status === 'PENDING' && <button className="btn btn-ghost btn-sm" onClick={() => setCancel(r)}>Withdraw</button>}
          </span>
        </div>
      ))}
      {q.data.length > 6 && (
        <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${q.data.length}`}
        </button>
      )}
      {cancel && (
        <ConfirmDialog
          title="Withdraw this correction request?"
          body={`${cancel.dateLabel} · ${cancel.typeLabel}. Your approver will no longer see it.`}
          confirmLabel="Withdraw"
          busy={act.isPending}
          onConfirm={() => act.mutate(cancel.id)}
          onClose={() => setCancel(null)}
        />
      )}
    </section>
  );
}
