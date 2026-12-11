import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type CareerTabDto, type ProbationState, type ProfileDto, type TimelineKind } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { Icon, type IconName } from '@/components/icons';
import { ConfirmDialog, ErrorBlock, Loading } from '@/components/ui';
import { peopleKeys } from '../api';
import { lifecycleApi, lifecycleKeys } from '../lifecycle-api';
import { todayKey } from '../components';
import type { RcTone } from '../recruit-ui';

const PROBATION_TONE: Record<ProbationState, RcTone> = { NONE: 'slate', IN_PROBATION: 'blue', DUE: 'amber', OVERDUE: 'red', CONFIRMED: 'green' };
const KIND: Record<TimelineKind, { label: string; icon: IconName; tone: RcTone }> = {
  JOINED: { label: 'Joined', icon: 'userPlus', tone: 'green' },
  CAREER: { label: 'Career', icon: 'trendingUp', tone: 'blue' },
  PROBATION: { label: 'Probation', icon: 'checkCircle', tone: 'teal' },
  SALARY: { label: 'Pay', icon: 'wallet', tone: 'amber' },
  RTW: { label: 'Right to work', icon: 'shield', tone: 'teal' },
  APPRAISAL: { label: 'Appraisal', icon: 'award', tone: 'violet' },
  RESIGNATION: { label: 'Resignation', icon: 'logout', tone: 'red' },
  EXIT: { label: 'Exit', icon: 'logout', tone: 'red' },
  CONTRACT: { label: 'Contract', icon: 'fileText', tone: 'slate' },
};

type Dialog = null | 'confirm' | 'extend' | 'move' | 'contract' | 'resign' | 'withdraw';

/** One status card (Probation / Contract / Resignation), drawn like the Overview cards (profile-premium.css). */
function StatusCard({ tone, icon, title, pill, children, actions }: { tone: RcTone; icon: IconName; title: string; pill?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className={`ep-card t-${tone} ec-card`}>
      <header className="ep-card-head">
        <span className="ep-card-ic" aria-hidden="true"><Icon name={icon} size={17} /></span>
        <h3>{title}</h3>
        {pill && <span className="ec-pill">{pill}</span>}
      </header>
      <div className="ec-body">{children}</div>
      {actions && <footer className="ec-actions">{actions}</footer>}
    </section>
  );
}

/** Profile → Career: probation, contract, resignation and the career timeline. */
export function CareerTab({ p }: { p: ProfileDto }) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const key = lifecycleKeys.career(p.id);
  const q = useQuery({ queryKey: key, queryFn: () => lifecycleApi.career(p.isSelf ? 'me' : p.id) });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const c = q.data;
  const close = () => setDialog(null);
  const inv = [key, peopleKeys.profile(p.isSelf ? 'me' : p.id), peopleKeys.employees];

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="ep-grid ec-grid">
        <ProbationCard c={c} onConfirm={() => setDialog('confirm')} onExtend={() => setDialog('extend')} />
        <StatusCard
          tone="teal"
          icon="fileText"
          title="Contract"
          pill={c.contractEndDate ? 'Fixed term' : 'Permanent'}
          actions={c.canManage && c.contractEndDate ? <button className="btn btn-secondary btn-sm" onClick={() => setDialog('contract')}>Extend contract</button> : undefined}
        >
          <span className="ec-label">{c.contractEndDate ? 'Ends on' : 'End date'}</span>
          <b className="ec-value">{c.contractEndDate ? formatDate(c.contractEndDate) : 'Open-ended'}</b>
          {!c.contractEndDate && <span className="ec-sub">No contract end date on record.</span>}
        </StatusCard>
        <ResignationCard c={c} isSelf={p.isSelf} onResign={() => setDialog('resign')} onWithdraw={() => setDialog('withdraw')} />
      </div>

      <section className="ep-card t-blue ec-timeline">
        <header className="ep-card-head">
          <span className="ep-card-ic" aria-hidden="true"><Icon name="history" size={17} /></span>
          <h3>Career timeline</h3>
          {c.timeline.length > 0 && <span className="ep-card-n tnum">{c.timeline.length}</span>}
          {c.canManage && p.status !== 'EXITED' && (
            <button className="btn btn-secondary btn-sm" onClick={() => setDialog('move')}><Icon name="trendingUp" size={14} />Record promotion / transfer</button>
          )}
        </header>
        {c.timeline.length ? (
          <ol className="ec-tl">
            {c.timeline.map((t, i) => {
              const k = KIND[t.kind];
              return (
                <li key={`${t.date}-${i}`} className={`ec-tl-item t-${k.tone}`}>
                  <span className="ec-tl-ic" aria-hidden="true"><Icon name={k.icon} size={16} /></span>
                  <div className="ec-tl-text">
                    <span className="ec-tl-kind">{k.label}</span>
                    <div className="ec-tl-title">{t.title}</div>
                    {t.detail && <div className="ec-tl-detail">{t.detail}</div>}
                  </div>
                  <span className="ec-tl-date tnum">{formatDate(t.date)}</span>
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="ec-empty">No history yet. Joining, promotions, transfers and pay changes show up here.</div>
        )}
      </section>

      {dialog === 'confirm' && <ConfirmProbation id={p.id} name={p.fullName} endDate={c.probation.endDate} invalidate={inv} onClose={close} />}
      {dialog === 'extend' && <ExtendProbation id={p.id} name={p.fullName} invalidate={inv} onClose={close} />}
      {dialog === 'contract' && <ExtendContract id={p.id} name={p.fullName} invalidate={inv} onClose={close} />}
      {dialog === 'move' && <CareerMove id={p.id} name={p.fullName} invalidate={inv} onClose={close} />}
      {dialog === 'resign' && <Resign invalidate={inv} onClose={close} />}
      {dialog === 'withdraw' && c.resignation && <WithdrawResignation id={c.resignation.id} invalidate={inv} onClose={close} />}
    </div>
  );
}

function ProbationCard({ c, onConfirm, onExtend }: { c: CareerTabDto; onConfirm: () => void; onExtend: () => void }) {
  const pr = c.probation;
  const open = pr.state === 'IN_PROBATION' || pr.state === 'DUE' || pr.state === 'OVERDUE';
  const left = pr.daysLeft == null ? null : pr.daysLeft < 0 ? `${-pr.daysLeft} day${pr.daysLeft === -1 ? '' : 's'} overdue` : pr.daysLeft === 0 ? 'Ends today' : `${pr.daysLeft} day${pr.daysLeft === 1 ? '' : 's'} to go`;
  return (
    <StatusCard
      tone={PROBATION_TONE[pr.state]}
      icon="hourglass"
      title="Probation"
      pill={pr.stateLabel}
      actions={
        c.canManage && open ? (
          <>
            <button className="btn btn-primary btn-sm" onClick={onConfirm}>Confirm</button>
            <button className="btn btn-secondary btn-sm" onClick={onExtend}>Extend</button>
          </>
        ) : undefined
      }
    >
      {pr.state === 'CONFIRMED' && (
        <>
          <span className="ec-label">Confirmed on</span>
          <b className="ec-value">{pr.confirmedOn ? formatDate(pr.confirmedOn) : '—'}</b>
        </>
      )}
      {open && (
        <>
          <span className="ec-label">Ends on</span>
          <b className="ec-value">{pr.endDate ? formatDate(pr.endDate) : '—'}</b>
          {left && <span className={`ec-sub${pr.state === 'OVERDUE' ? ' is-bad' : ''}`}>{left}</span>}
        </>
      )}
      {pr.state === 'NONE' && <span className="ec-sub">No probation on record. HR can set an end date with Edit.</span>}
    </StatusCard>
  );
}

const RESIGNATION_TONE: Record<string, RcTone> = { SUBMITTED: 'amber', ACCEPTED: 'violet', DECLINED: 'red', WITHDRAWN: 'slate' };

function ResignationCard({ c, isSelf, onResign, onWithdraw }: { c: CareerTabDto; isSelf: boolean; onResign: () => void; onWithdraw: () => void }) {
  const r = c.resignation;
  if (!r && !c.canResign) return null;
  const actions = (
    <>
      {r?.canWithdraw && <button className="btn btn-secondary btn-sm" onClick={onWithdraw}>Withdraw</button>}
      {isSelf && c.canResign && <button className="btn btn-secondary btn-sm" onClick={onResign}>Submit resignation</button>}
    </>
  );
  const hasActions = !!r?.canWithdraw || (isSelf && c.canResign);
  return (
    <StatusCard tone={r ? (RESIGNATION_TONE[r.status] ?? 'slate') : 'slate'} icon="logout" title="Resignation" pill={r?.statusLabel} actions={hasActions ? actions : undefined}>
      {r ? (
        <>
          <span className="ec-label">{r.proposedLastDay ? 'Proposed last day' : 'Submitted on'}</span>
          <b className="ec-value">{formatDate(r.proposedLastDay ?? r.submittedOn)}</b>
          {r.proposedLastDay && <span className="ec-sub">Submitted {formatDate(r.submittedOn)}</span>}
          {r.decisionNote && <div className="ec-note">HR: {r.decisionNote}</div>}
        </>
      ) : (
        <span className="ec-sub">Nothing on file. If you resign, HR and your manager are told straight away.</span>
      )}
    </StatusCard>
  );
}

type Inv = readonly (readonly unknown[])[];

function ConfirmProbation({ id, name, endDate, invalidate, onClose }: { id: string; name: string; endDate: string | null; invalidate: Inv; onClose: () => void }) {
  const run = useAction((b: { effectiveDate: string; note?: string }) => lifecycleApi.confirmProbation(id, b), { success: `${name} confirmed`, invalidate: invalidate as never, onSuccess: onClose });
  return (
    <FormModal
      title={`Confirm ${name}`}
      fields={[
        { name: 'effectiveDate', label: 'Confirmed from', type: 'date', required: true },
        { name: 'note', label: 'Note to the employee', type: 'area', span: 2 },
      ]}
      initial={{ effectiveDate: endDate && endDate < todayKey() ? endDate : todayKey() }}
      submitLabel="Confirm employment"
      onClose={onClose}
      onSubmit={(v) => run.mutateAsync(v as never)}
    />
  );
}

function ExtendProbation({ id, name, invalidate, onClose }: { id: string; name: string; invalidate: Inv; onClose: () => void }) {
  const run = useAction((b: { newEndDate: string; reason: string }) => lifecycleApi.extendProbation(id, b), { success: 'Probation extended', invalidate: invalidate as never, onSuccess: onClose });
  return (
    <FormModal
      title={`Extend ${name}'s probation`}
      fields={[
        { name: 'newEndDate', label: 'New end date', type: 'date', required: true },
        { name: 'reason', label: 'Reason (shared with the employee)', type: 'area', required: true, span: 2 },
      ]}
      submitLabel="Extend probation"
      onClose={onClose}
      onSubmit={(v) => run.mutateAsync(v as never)}
    />
  );
}

function ExtendContract({ id, name, invalidate, onClose }: { id: string; name: string; invalidate: Inv; onClose: () => void }) {
  const run = useAction((b: { newEndDate: string; note?: string }) => lifecycleApi.extendContract(id, b), { success: 'Contract extended', invalidate: invalidate as never, onSuccess: onClose });
  return (
    <FormModal
      title={`Extend ${name}'s contract`}
      fields={[
        { name: 'newEndDate', label: 'New end date', type: 'date', required: true },
        { name: 'note', label: 'Note', type: 'area', span: 2 },
      ]}
      submitLabel="Extend contract"
      onClose={onClose}
      onSubmit={(v) => run.mutateAsync(v as never)}
    />
  );
}

function CareerMove({ id, name, invalidate, onClose }: { id: string; name: string; invalidate: Inv; onClose: () => void }) {
  const lk = useLookups(['designations', 'departments', 'managers']);
  const run = useAction((b: Record<string, unknown>) => lifecycleApi.move(id, b as never), { success: 'Saved to the career history', invalidate: invalidate as never, onSuccess: onClose });
  if (lk.isLoading) return null;
  return (
    <FormModal
      title={`Promotion or transfer · ${name}`}
      fields={[
        { name: 'type', label: 'Type', type: 'select', required: true, options: [{ value: 'PROMOTION', label: 'Promotion' }, { value: 'TRANSFER', label: 'Transfer' }] },
        { name: 'effectiveDate', label: 'Effective date', type: 'date', required: true },
        { name: 'designationId', label: 'New designation', type: 'select', options: opts(lk.data, 'designations') },
        { name: 'departmentId', label: 'New department', type: 'select', options: opts(lk.data, 'departments') },
        { name: 'managerId', label: 'New reporting manager', type: 'select', span: 2, options: opts(lk.data, 'managers') },
        { name: 'note', label: 'Note', type: 'area', span: 2, hint: 'A salary change is recorded separately under Salary structures.' },
      ]}
      initial={{ type: 'PROMOTION', effectiveDate: todayKey() }}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) => run.mutateAsync(v)}
    />
  );
}

function Resign({ invalidate, onClose }: { invalidate: Inv; onClose: () => void }) {
  const run = useAction((b: { proposedLastDay?: string | null; reason: string }) => lifecycleApi.resign(b), { success: 'Resignation sent to HR', invalidate: invalidate as never, onSuccess: onClose });
  return (
    <FormModal
      title="Submit your resignation"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>HR and your manager are told straight away. You can withdraw it until HR accepts it.</span>}
      fields={[
        { name: 'proposedLastDay', label: 'Proposed last working day', type: 'date', hint: 'Leave blank to follow your notice period' },
        { name: 'reason', label: 'Reason', type: 'area', required: true, span: 2 },
      ]}
      submitLabel="Submit resignation"
      onClose={onClose}
      onSubmit={(v) => run.mutateAsync(v as never)}
    />
  );
}

function WithdrawResignation({ id, invalidate, onClose }: { id: string; invalidate: Inv; onClose: () => void }) {
  const run = useAction(() => lifecycleApi.withdrawResignation(id), { success: 'Resignation withdrawn', invalidate: invalidate as never, onSuccess: onClose });
  return <ConfirmDialog title="Withdraw your resignation?" body="HR and your manager are told that you are staying." confirmLabel="Withdraw" busy={run.isPending} onClose={onClose} onConfirm={() => run.mutate(undefined)} />;
}
