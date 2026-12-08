import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type CareerTabDto, type ProbationState, type ProfileDto, type TimelineKind } from '@lexisora/shared';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { opts, useLookups } from '@/components/lookups';
import { Card, ConfirmDialog, ErrorBlock, Loading, Tag, type Tone } from '@/components/ui';
import { peopleKeys } from '../api';
import { lifecycleApi, lifecycleKeys } from '../lifecycle-api';
import { todayKey } from '../components';

const PROBATION_TONE: Record<ProbationState, Tone> = { NONE: 'neutral', IN_PROBATION: 'outline', DUE: 'accent', OVERDUE: 'danger', CONFIRMED: 'accent' };
const KIND_LABEL: Record<TimelineKind, string> = { JOINED: 'Joined', CAREER: 'Career', PROBATION: 'Probation', SALARY: 'Pay', RTW: 'Right to work', APPRAISAL: 'Appraisal', RESIGNATION: 'Resignation', EXIT: 'Exit', CONTRACT: 'Contract' };

type Dialog = null | 'confirm' | 'extend' | 'move' | 'contract' | 'resign' | 'withdraw';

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
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid-2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
        <ProbationCard c={c} onConfirm={() => setDialog('confirm')} onExtend={() => setDialog('extend')} />
        <Card kicker="Contract">
          <div style={{ fontSize: 14 }}>{c.contractEndDate ? <>Ends <b>{formatDate(c.contractEndDate)}</b></> : 'Open-ended'}</div>
          {c.canManage && c.contractEndDate && <div className="row" style={{ marginTop: 10 }}><button className="btn btn-secondary btn-sm" onClick={() => setDialog('contract')}>Extend contract</button></div>}
        </Card>
        <ResignationCard c={c} isSelf={p.isSelf} onResign={() => setDialog('resign')} onWithdraw={() => setDialog('withdraw')} />
      </div>

      <div className="row-between">
        <div className="kicker">Timeline</div>
        {c.canManage && p.status !== 'EXITED' && <button className="btn btn-secondary btn-sm" onClick={() => setDialog('move')}>Record promotion / transfer</button>}
      </div>
      {c.timeline.length ? (
        <ol className="pp-timeline" style={{ listStyle: 'none', margin: 0, padding: 0, borderLeft: '2px solid var(--color-divider)' }}>
          {c.timeline.map((t, i) => (
            <li key={`${t.date}-${i}`} style={{ position: 'relative', padding: '0 0 14px 18px' }}>
              <span aria-hidden style={{ position: 'absolute', left: -6, top: 4, width: 10, height: 10, borderRadius: '50%', background: t.kind === 'EXIT' || t.kind === 'RESIGNATION' ? 'var(--color-danger)' : 'var(--color-accent)' }} />
              <div className="faint" style={{ fontSize: 12 }}>{formatDate(t.date)} · {KIND_LABEL[t.kind]}</div>
              <div style={{ fontSize: 14 }}>{t.title}</div>
              {t.detail && <div className="muted" style={{ fontSize: 12.5 }}>{t.detail}</div>}
            </li>
          ))}
        </ol>
      ) : (
        <div className="faint">No history yet.</div>
      )}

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
  return (
    <Card kicker="Probation">
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <Tag tone={PROBATION_TONE[pr.state]}>{pr.stateLabel}</Tag>
      </div>
      <div style={{ fontSize: 13.5, marginTop: 8 }}>
        {pr.state === 'CONFIRMED' && pr.confirmedOn && <>Confirmed on <b>{formatDate(pr.confirmedOn)}</b></>}
        {open && pr.endDate && (
          <>
            Ends <b>{formatDate(pr.endDate)}</b>
            {pr.daysLeft != null && <span className="faint">{pr.daysLeft < 0 ? ` · ${-pr.daysLeft} days overdue` : pr.daysLeft === 0 ? ' · today' : ` · in ${pr.daysLeft} days`}</span>}
          </>
        )}
        {pr.state === 'NONE' && <span className="faint">No probation on record. HR can set an end date with Edit.</span>}
      </div>
      {c.canManage && open && (
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn btn-primary btn-sm" onClick={onConfirm}>Confirm</button>
          <button className="btn btn-secondary btn-sm" onClick={onExtend}>Extend</button>
        </div>
      )}
    </Card>
  );
}

function ResignationCard({ c, isSelf, onResign, onWithdraw }: { c: CareerTabDto; isSelf: boolean; onResign: () => void; onWithdraw: () => void }) {
  const r = c.resignation;
  if (!r && !c.canResign) return null;
  return (
    <Card kicker="Resignation">
      {r ? (
        <>
          <div className="row" style={{ gap: 8 }}>
            <Tag tone={r.status === 'SUBMITTED' ? 'accent' : r.status === 'DECLINED' ? 'danger' : 'neutral'}>{r.statusLabel}</Tag>
            <span className="faint" style={{ fontSize: 12.5 }}>Submitted {formatDate(r.submittedOn)}</span>
          </div>
          {r.proposedLastDay && <div style={{ fontSize: 13.5, marginTop: 6 }}>Proposed last day <b>{formatDate(r.proposedLastDay)}</b></div>}
          {r.decisionNote && <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>HR: {r.decisionNote}</div>}
          {r.canWithdraw && <div className="row" style={{ marginTop: 10 }}><button className="btn btn-secondary btn-sm" onClick={onWithdraw}>Withdraw</button></div>}
        </>
      ) : null}
      {isSelf && c.canResign && (
        <div className="row" style={{ marginTop: r ? 10 : 0 }}>
          <button className="btn btn-secondary btn-sm" onClick={onResign}>Submit resignation</button>
        </div>
      )}
    </Card>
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
