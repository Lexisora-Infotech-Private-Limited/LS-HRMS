import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ONBOARDING_STEP_LABELS,
  TSHIRT_SIZES,
  UK_ID_DOCUMENT_LABELS,
  UK_STARTER_STATEMENT_LABELS,
  UK_STARTER_STATEMENTS,
  UK_STUDENT_LOAN_LABELS,
  UK_STUDENT_LOAN_PLANS,
  formatDate,
  formatShareCode,
  formatSortCode,
  maskAadhaar,
  maskBankAccount,
  normaliseShareCode,
  type OnboardingDto,
  type OnboardingListRow,
  type OnboardingStepDto,
  type OnboardingStepKey,
} from '@lexisora/shared';
import { authUrl, uploadFile } from '@/lib/api';
import { useCan, useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { FileDrop } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { DialogTitle, HealthPill, Person, PillTabs, StatTiles, WorkHero } from '@/components/premium';
import { DataTable, type Column } from '@/components/table';
import { ErrorBlock, Loading, Modal, Seg, Tag } from '@/components/ui';
import { peopleApi, peopleKeys, type OnboardingDetail, type QueueRow } from '../api';
import { DocStatus, VerifyButtons, openDoc, statusTone } from '../components';
import '../people.css';

const COPY: Record<OnboardingStepKey, { title?: string; body: string; action: string; cta: string }> = {
  offer: { body: '', action: 'Sign offer letter', cta: 'Sign & continue' },
  nda: { body: '', action: 'Sign NDA', cta: 'Sign & continue' },
  docs: { title: 'Upload your documents', body: 'PAN, Aadhaar, education marksheets and previous employment letters. HR verifies each one.', action: 'Upload documents', cta: 'Upload & continue' },
  bank: { title: 'Bank and tax details', body: 'Salary account, IFSC and tax regime selection for payroll.', action: 'Bank details', cta: 'Save & continue' },
  kit: { title: 'Your welcome kit', body: 'T-shirt, mug, notebook and bag will be handed over on day one. Pick your T-shirt size.', action: 'Confirm size', cta: 'Finish onboarding' },
};
/** UK (region GB) wording for the docs and bank steps; India keeps COPY unchanged. */
const UK_COPY: Partial<typeof COPY> = {
  docs: { title: 'Upload your documents', body: 'Passport or photo ID, your right to work share code (if you are not a British or Irish citizen), and optional proof of address, qualifications and references. HR verifies each one.', action: 'Upload documents', cta: 'Upload & continue' },
  bank: { title: 'Bank and tax details', body: 'Your UK bank account, National Insurance number and the HMRC new starter checklist, so your first pay is taxed correctly.', action: 'Bank & tax details', cta: 'Save & continue' },
};
function useCopy(): typeof COPY {
  const uk = useMe().region === 'GB';
  return uk ? { ...COPY, ...UK_COPY } : COPY;
}

const OB_STATUS_LABEL: Record<string, string> = { NOT_STARTED: 'Not started', IN_PROGRESS: 'In progress', SUBMITTED: 'Submitted · HR verifying', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };

/** Paperless onboarding — joiner's 5 steps; HR sees all joiners + verification. */
export default function OnboardingPage() {
  const can = useCan();
  const me = useMe();
  const hr = can('onboarding.manage');
  const [sp] = useSearchParams();
  const [view, setView] = useState<'joiners' | 'mine'>(hr ? 'joiners' : 'mine');
  return (
    <div data-screen-label="Paperless onboarding" className="stack" style={{ gap: 20 }}>
      <WorkHero
        icon="userPlus"
        title="Paperless onboarding"
        sub="New joiners sign, upload and receive their welcome kit here before day one."
        actions={
          hr && me.employeeId ? (
            <PillTabs
              label="Onboarding view"
              value={view}
              onChange={setView}
              tabs={[
                { value: 'joiners', label: 'New joiners', icon: 'users' },
                { value: 'mine', label: 'My onboarding', icon: 'user' },
              ]}
            />
          ) : undefined
        }
      />
      {view === 'joiners' && hr ? <HrOnboardings initialEmployee={sp.get('employee')} initialTab={hrTabParam(sp.get('tab'))} /> : <JoinerFlow />}
    </div>
  );
}

// ── Joiner ────────────────────────────────────────────────────────────────

const STEP_ICON: Record<OnboardingStepKey, IconName> = { offer: 'pen', nda: 'shield', docs: 'idCard', bank: 'wallet', kit: 'gift' };

function stepState(s: OnboardingStepDto, current: OnboardingStepKey | null) {
  if (s.status === 'NEEDS_ATTENTION') return 'Fix';
  if (s.status === 'DONE') return 'Done';
  if (s.status === 'SKIPPED') return 'Skipped';
  return s.key === current ? 'Now' : 'Next';
}
const stateClass = (st: string) => (st === 'Done' ? 'is-done' : st === 'Fix' ? 'is-fix' : st === 'Skipped' ? 'is-skip' : st === 'Now' ? 'is-now' : 'is-next');

function JoinerFlow() {
  const copy = useCopy();
  const uk = useMe().region === 'GB';
  const q = useQuery({ queryKey: peopleKeys.onboardingMe, queryFn: peopleApi.myOnboarding });
  const [sel, setSel] = useState<OnboardingStepKey | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const ob = q.data;
  const readOnly = ob.status === 'SUBMITTED' || ob.status === 'COMPLETED' || ob.status === 'CANCELLED';
  const key: OnboardingStepKey = sel ?? ob.currentStep ?? 'kit';
  const step = ob.steps.find((s) => s.key === key)!;
  const next = (d: OnboardingDto) => setSel(d.currentStep ?? 'kit');
  const done = ob.steps.filter((s) => s.status === 'DONE' || s.status === 'SKIPPED').length;
  const pct = Math.round((done / Math.max(1, ob.steps.length)) * 100);
  const current = ob.currentStep ? ob.steps.find((s) => s.key === ob.currentStep) : null;
  const bannerIcon: IconName = ob.status === 'COMPLETED' ? 'checkCircle' : ob.status === 'SUBMITTED' ? 'hourglass' : 'xCircle';
  return (
    <div className="stack" style={{ gap: 18 }}>
      {readOnly && (
        <div className={`wk-banner${ob.status === 'CANCELLED' ? ' is-warn' : ''}`}>
          <Icon name={bannerIcon} size={16} />
          <span>
            {ob.status === 'COMPLETED'
              ? ob.id
                ? `Onboarding complete${ob.completedAt ? ` · ${formatDate(ob.completedAt)}` : ''}. HR has verified your documents and bank details.`
                : 'You joined before paperless onboarding went live. Here is a read-only summary; your documents are in My digital vault.'
              : ob.status === 'SUBMITTED'
                ? `Submitted${ob.submittedAt ? ` on ${formatDate(ob.submittedAt)}` : ''} · HR notified, ID card queued. HR is verifying your documents and bank details.`
                : 'This onboarding was cancelled.'}
          </span>
        </div>
      )}
      <div className="ob-progress">
        <div className="ob-progress-ring" style={{ '--p': pct } as CSSProperties} aria-hidden="true">
          <span>{pct}%</span>
        </div>
        <div className="ob-progress-text">
          <div className="ob-progress-title">{done} of {ob.steps.length} steps done</div>
          <div className="ob-progress-sub">
            {readOnly || !current ? OB_STATUS_LABEL[ob.status] ?? ob.status : <>Up next: <b>{current.label}</b></>}
          </div>
        </div>
        <div className="ob-progress-meta">
          {ob.joiningDate && <span className="ob-chip"><Icon name="calendar" size={13} />Joining {formatDate(ob.joiningDate)}</span>}
          {ob.designation && <span className="ob-chip"><Icon name="briefcase" size={13} />{ob.designation}</span>}
          {ob.empCode && <span className="ob-chip"><Icon name="idCard" size={13} />{ob.empCode}</span>}
        </div>
      </div>
      <ol className="pp-steps" aria-label="Onboarding steps">
        {ob.steps.map((s) => {
          const st = stepState(s, ob.currentStep);
          return (
            <li key={s.key}>
              <button
                type="button"
                className={`pp-step ${stateClass(st)}${s.key === key ? ' on' : ''}${s.status === 'NEEDS_ATTENTION' ? ' attn' : ''}`}
                aria-current={s.key === key ? 'step' : undefined}
                onClick={() => setSel(s.key)}
              >
                <span className="pp-step-ic" aria-hidden="true">
                  <Icon name={st === 'Done' ? 'check' : st === 'Fix' ? 'alert' : STEP_ICON[s.key]} size={st === 'Done' ? 18 : 17} />
                </span>
                <span className="pp-step-text">
                  <span className="pp-step-k">Step {s.order} · {st}</span>
                  <span className="pp-step-label">{s.label}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="pp-ob">
        <DocPanel ob={ob} step={step} />
        <div className="pp-action">
          <div className="pp-action-h">
            <span className="pp-action-ic" aria-hidden="true"><Icon name={STEP_ICON[key]} size={18} /></span>
            <h4>{copy[key].action}</h4>
          </div>
          {step.note && step.status === 'NEEDS_ATTENTION' && (
            <div className="wk-banner is-warn pp-err-banner"><Icon name="alert" size={16} /><span>{step.note}</span></div>
          )}
          {readOnly || step.status === 'DONE' || step.status === 'SKIPPED' ? (
            key === 'kit' && !readOnly && ob.status !== 'NOT_STARTED' ? <KitStep ob={ob} onDone={next} /> : <StepSummary ob={ob} step={step} />
          ) : key === 'offer' || key === 'nda' ? (
            <SignStep ob={ob} step={step} onDone={next} />
          ) : key === 'docs' ? (
            uk ? <UkDocsStep ob={ob} onDone={next} /> : <DocsStep ob={ob} onDone={next} />
          ) : key === 'bank' ? (
            uk ? <UkBankStep ob={ob} onDone={next} /> : <BankStep ob={ob} onDone={next} />
          ) : (
            <KitStep ob={ob} onDone={next} />
          )}
          {/* A finished step is only a summary: offer a one-click way back to the step that still needs doing. */}
          {!readOnly && current && current.key !== key && (step.status === 'DONE' || step.status === 'SKIPPED') && (
            <button type="button" className="btn btn-soft pp-continue" onClick={() => setSel(current.key)}>
              Continue to {current.label}
              <Icon name="arrowRight" size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The four welcome-kit items named in the kit copy, shown as tiles on the document side. */
const KIT_ITEMS: { label: string; icon: IconName }[] = [
  { label: 'T-shirt', icon: 'shirt' },
  { label: 'Mug', icon: 'coffee' },
  { label: 'Notebook', icon: 'book' },
  { label: 'Bag', icon: 'backpack' },
];

function DocPanel({ ob, step }: { ob: OnboardingDto; step: OnboardingStepDto }) {
  const copy = useCopy();
  const uk = useMe().region === 'GB';
  const k = step.key;
  const title = k === 'offer' ? ob.offerDoc.title : k === 'nda' ? ob.ndaDoc.title : copy[k].title!;
  const body = k === 'offer' ? ob.offerDoc.body : k === 'nda' ? ob.ndaDoc.body : copy[k].body;
  const docs = k === 'docs' ? ob.documents.filter((d) => (uk ? ['GOVERNMENT_ID', 'EDUCATION', 'EMPLOYMENT', 'OTHER'] : ['GOVERNMENT_ID', 'EDUCATION', 'EMPLOYMENT']).includes(d.category)) : [];
  return (
    <div className="pp-doc">
      <div className="pp-doc-head">
        <span className="pp-doc-ic" aria-hidden="true"><Icon name={k === 'offer' || k === 'nda' ? 'fileText' : STEP_ICON[k]} size={20} /></span>
        <div className="pp-doc-title">{title}</div>
      </div>
      <div className="pp-doc-body">{body}</div>
      {step.envelopeId ? (
        <>
          <iframe title={title} src={authUrl(`/esign/${step.envelopeId}/pdf`)} />
          <a className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} href={authUrl(`/esign/${step.envelopeId}/pdf`)} target="_blank" rel="noreferrer">
            <Icon name="external" size={14} />Open full document
          </a>
        </>
      ) : docs.length ? (
        <div className="pp-doclist">
          {docs.map((d) => (
            <div key={d.id} className="pp-docrow">
              <span className="pp-docrow-ic" aria-hidden="true"><Icon name="fileText" size={16} /></span>
              <button className="pp-docrow-title" onClick={() => openDoc(d.id)}>{d.title}</button>
              <DocStatus status={d.status} label={d.statusLabel} />
            </div>
          ))}
        </div>
      ) : k === 'kit' ? (
        <div className="pp-kit">
          {KIT_ITEMS.map((it) => (
            <div key={it.label} className="pp-kit-item">
              <span className="pp-kit-ic" aria-hidden="true"><Icon name={it.icon} size={22} /></span>
              <span>{it.label}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="pp-doc-lines" aria-hidden="true">
          <div className="pp-doc-line" style={{ width: '92%' }} />
          <div className="pp-doc-line" style={{ width: '86%' }} />
          <div className="pp-doc-line" style={{ width: '90%' }} />
          <div className="pp-doc-line" style={{ width: '60%' }} />
        </div>
      )}
    </div>
  );
}

function StepSummary({ ob, step }: { ob: OnboardingDto; step: OnboardingStepDto }) {
  const d = (step.data ?? {}) as Record<string, any>;
  const lines: string[] = [];
  if (step.status === 'SKIPPED') lines.push('Skipped by HR');
  if (step.key === 'offer' || step.key === 'nda') {
    lines.push(d.signedAt ? `Signed ${formatDate(d.signedAt)}` : step.note ?? 'Signed');
    if (d.signedSha256) lines.push(`Document fingerprint ${String(d.signedSha256).slice(0, 16)}…`);
  } else if (step.key === 'docs' && (d.nationality || d.idDocument)) {
    // UK tenant
    lines.push(d.nationality === 'BRITISH_IRISH' ? 'British or Irish citizen' : 'Other nationality');
    if (d.shareCode) lines.push(`Right to work share code ${formatShareCode(d.shareCode)}`);
    lines.push('Each document shows its HR verification status on the left.');
  } else if (step.key === 'bank' && (d.sortCode || d.starterStatement)) {
    // UK tenant
    if (d.last4) lines.push(`Account ${maskBankAccount(String(d.last4))}${d.sortCode ? ` · sort code ${formatSortCode(d.sortCode)}` : ''}`);
    if (d.niLast4) lines.push(`National Insurance number •• •• ${d.niLast4}`);
    if (d.starterStatement) lines.push(`Starter checklist: statement ${d.starterStatement}`);
    if (d.taxCode) lines.push(`Starting tax code ${d.taxCode}${d.taxBasis === 'NON_CUMULATIVE' ? ' (Month 1 basis)' : ''}`);
    lines.push(ob.bankVerified ? 'Verified by HR' : 'Awaiting HR verification');
  } else if (step.key === 'docs') {
    if (d.pan) lines.push(`PAN ${d.pan}`);
    if (d.aadhaarLast4) lines.push(`Aadhaar ${maskAadhaar(String(d.aadhaarLast4))}`);
    lines.push('Each document shows its HR verification status on the left.');
  } else if (step.key === 'bank') {
    if (d.last4) lines.push(`Account ${maskBankAccount(String(d.last4))}${d.bank ? ` · ${d.bank}` : ''}`);
    if (d.ifsc) lines.push(`IFSC ${d.ifsc}`);
    lines.push(`Tax regime: ${d.taxRegime === 'OLD' ? 'Old' : 'New'}`);
    lines.push(ob.bankVerified ? 'Verified by HR' : 'Awaiting HR verification');
  } else if (step.key === 'kit') {
    if (d.tshirtSize) lines.push(`T-shirt size ${d.tshirtSize}`);
    lines.push(d.delivery === 'SHIPPED' ? 'Shipping to your address' : 'Handed over on day one');
  }
  const signedDoc = step.key === 'offer' || step.key === 'nda' ? ob.documents.find((x) => x.docType === (step.key === 'offer' ? 'OFFER_LETTER' : 'NDA')) : null;
  return (
    <div className="stack" style={{ gap: 10 }}>
      <span style={{ alignSelf: 'flex-start' }}>
        <HealthPill kind={step.status === 'SKIPPED' ? 'idle' : 'good'}>{step.status === 'SKIPPED' ? 'Skipped' : 'Done'}{step.completedAt ? ` · ${formatDate(step.completedAt)}` : ''}</HealthPill>
      </span>
      <ul className="pp-summary">
        {lines.map((l) => (
          <li key={l}><Icon name="check" size={14} />{l}</li>
        ))}
      </ul>
      {signedDoc && (
        <button className="btn btn-secondary" style={{ alignSelf: 'flex-start' }} onClick={() => openDoc(signedDoc.id)}>
          <Icon name="download" size={15} />Download signed copy
        </button>
      )}
    </div>
  );
}

/** Draw-or-type signature → local e-sign (stamped into the PDF with name/time/IP). */
function SignStep({ ob, step, onDone }: { ob: OnboardingDto; step: OnboardingStepDto; onDone: (d: OnboardingDto) => void }) {
  const [mode, setMode] = useState<'DRAWN' | 'TYPED'>('DRAWN');
  const [typed, setTyped] = useState(ob.employeeName);
  const [font, setFont] = useState<'Times-Italic' | 'Helvetica-Oblique' | 'Courier-Oblique'>('Times-Italic');
  const [consent, setConsent] = useState(false);
  const [png, setPng] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const key = step.key as 'offer' | 'nda';
  const sign = useAction(
    () => peopleApi.sign(key, { signatureType: mode, drawnPng: mode === 'DRAWN' ? png : null, typedName: mode === 'TYPED' ? typed : null, typedFont: mode === 'TYPED' ? font : null, consent: true }),
    { success: key === 'offer' ? 'Offer letter signed' : 'NDA signed', invalidate: [peopleKeys.vault], onSuccess: (d) => onDone(d) },
  );
  const qc = useQueryClient();
  const decline = useAction(() => peopleApi.decline(reason), { success: 'Offer declined · HR notified', onSuccess: () => { setDeclining(false); void qc.invalidateQueries({ queryKey: peopleKeys.onboardingMe }); } });
  const ready = consent && (mode === 'DRAWN' ? !!png : typed.trim().length >= 2) && !!step.envelopeId;
  const fontCss = font === 'Times-Italic' ? 'italic 30px "Times New Roman", serif' : font === 'Helvetica-Oblique' ? 'oblique 28px Helvetica, Arial, sans-serif' : 'oblique 26px "Courier New", monospace';
  return (
    <>
      <div className="ptabs pp-seg" role="tablist" aria-label="Signature method">
        {([{ value: 'DRAWN', label: 'Draw', icon: 'pen' }, { value: 'TYPED', label: 'Type', icon: 'fileText' }] as const).map((o) => (
          <button key={o.value} type="button" role="tab" aria-selected={mode === o.value} className={`ptab${mode === o.value ? ' on' : ''}`} onClick={() => setMode(o.value)}>
            <Icon name={o.icon} size={14} />{o.label}
          </button>
        ))}
      </div>
      {mode === 'DRAWN' ? (
        <SignaturePad onChange={setPng} />
      ) : (
        <>
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type your full name" aria-label="Typed signature" />
          <div className="pp-fonts" role="radiogroup" aria-label="Signature style">
            {(['Times-Italic', 'Helvetica-Oblique', 'Courier-Oblique'] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={font === f} className={`pp-font${font === f ? ' on' : ''}`} onClick={() => setFont(f)}>{f.split('-')[0]}</button>
            ))}
          </div>
          <div className="pp-typed" style={{ font: fontCss }}>{typed || 'Your signature'}</div>
        </>
      )}
      <label className="pp-consent">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span className="pp-consent-box" aria-hidden="true"><Icon name="check" size={13} /></span>
        I have read and agree to this document
      </label>
      {!step.envelopeId && <div className="pp-hint"><Icon name="hourglass" size={14} />Your document is being prepared…</div>}
      <button className="btn btn-primary pp-cta" disabled={!ready || sign.isPending} onClick={() => sign.mutate(undefined)}>
        <Icon name="pen" size={15} />{sign.isPending ? 'Signing…' : COPY[key].cta}
      </button>
      <div className="pp-hint"><Icon name="shield" size={14} />Your signature, name, time and IP address are stamped into the PDF with an audit trail.</div>
      {key === 'offer' && (
        <button className="btn btn-ghost btn-sm pp-decline" onClick={() => setDeclining(true)}>
          <Icon name="xCircle" size={14} />Decline offer
        </button>
      )}
      {declining && (
        <Modal
          title={<DialogTitle icon="xCircle">Decline the offer?</DialogTitle>}
          onClose={() => setDeclining(false)}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => setDeclining(false)}>Cancel</button>
              <button className="btn btn-danger" disabled={reason.trim().length < 2 || decline.isPending} onClick={() => decline.mutate(undefined)}>Decline offer</button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="decl">Reason (shared with HR)</label>
            <textarea id="decl" className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </Modal>
      )}
    </>
  );
}

function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  const [empty, setEmpty] = useState(true);
  useEffect(() => {
    // Back the canvas at device-pixel resolution so the stroke is crisp on high-DPI screens.
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(c.clientWidth * dpr);
    c.height = Math.round(c.clientHeight * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    g.lineWidth = 2.2;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#1b1b1b';
  }, []);
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const end = (c: HTMLCanvasElement) => {
    if (!drawing.current) return;
    drawing.current = false;
    if (dirty.current) {
      setEmpty(false);
      onChange(c.toDataURL('image/png'));
    }
  };
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="pp-sigwrap">
        {empty && <span className="pp-sig-hint" aria-hidden="true"><Icon name="pen" size={15} />Sign here</span>}
        <span className="pp-sig-line" aria-hidden="true" />
      <canvas
        ref={ref}
        className="pp-sigpad"
        aria-label="Draw your signature"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          const g = e.currentTarget.getContext('2d')!;
          const [x, y] = pos(e);
          g.beginPath();
          g.moveTo(x, y);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const g = e.currentTarget.getContext('2d')!;
          const [x, y] = pos(e);
          g.lineTo(x, y);
          g.stroke();
          dirty.current = true;
        }}
        onPointerUp={(e) => end(e.currentTarget)}
        onPointerCancel={(e) => end(e.currentTarget)}
      />
      </div>
      <div className="row-between">
        <span className="faint" style={{ fontSize: 12 }}>Draw or type your signature</span>
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => {
            const c = ref.current!;
            const g = c.getContext('2d')!;
            g.save();
            g.setTransform(1, 0, 0, 1, 0, 0);
            g.clearRect(0, 0, c.width, c.height);
            g.restore();
            dirty.current = false;
            setEmpty(true);
            onChange(null);
          }}
        >
          <Icon name="rotate" size={14} />Clear
        </button>
      </div>
    </div>
  );
}

/** Digits only, max 12, shown as "1234 5678 9012" — the spaces are added for the user, not typed. */
const formatAadhaar = (v: string) => (v.replace(/\D/g, '').slice(0, 12).match(/\d{1,4}/g) ?? []).join(' ');

/** Read-only row for a document HR hasn't rejected — it stays in the vault and isn't re-uploaded. */
function SubmittedDoc({ label, status }: { label: string; status: string }) {
  return (
    <div className={`pp-submitted${status === 'VERIFIED' ? ' is-verified' : ''}`}>
      <span className="pp-submitted-ic" aria-hidden="true"><Icon name={status === 'VERIFIED' ? 'checkCircle' : 'hourglass'} size={16} /></span>
      <span className="pp-submitted-label">{label}</span>
      <span className="pp-submitted-state">{status === 'VERIFIED' ? 'Verified ✓' : 'Submitted · awaiting HR'}</span>
    </div>
  );
}

function DocsStep({ ob, onDone }: { ob: OnboardingDto; onDone: (d: OnboardingDto) => void }) {
  const { toast, toastError } = useToast();
  const qc = useQueryClient();
  const [pan, setPan] = useState('');
  const [panFile, setPanFile] = useState<File | null>(null);
  const [aadhaar, setAadhaar] = useState('');
  const [aadhaarFile, setAadhaarFile] = useState<File | null>(null);
  const [marks, setMarks] = useState<(File | null)[]>(() => Array.from({ length: Math.max(1, ob.documents.filter((d) => d.docType === 'DEGREE' && d.status === 'REJECTED').length) }, () => null));
  const [prev, setPrev] = useState<File | null>(null);
  const [decl, setDecl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const markFiles = marks.filter((m): m is File => !!m);
  // Only missing or HR-rejected documents need a (re)upload; the rest are left untouched.
  const ofType = (t: string) => ob.documents.filter((d) => d.docType === t);
  const needsUpload = (t: string) => ofType(t).length === 0 || ofType(t).some((d) => d.status === 'REJECTED');
  const needPan = needsUpload('PAN');
  const needAadhaar = needsUpload('AADHAAR');
  const degrees = ofType('DEGREE');
  const needMarks = degrees.length === 0 ? 1 : degrees.filter((d) => d.status === 'REJECTED').length;
  const ready = (!needPan || (pan.trim() && panFile)) && (!needAadhaar || (aadhaar.replace(/\s/g, '').length === 12 && aadhaarFile)) && markFiles.length >= needMarks && decl;
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const up = (f: File) => uploadFile(f, 'vault').then((r) => r.id);
      const [panFileId, aadhaarFileId, prevId, ...markIds] = await Promise.all([
        needPan && panFile ? up(panFile) : Promise.resolve(undefined),
        needAadhaar && aadhaarFile ? up(aadhaarFile) : Promise.resolve(undefined),
        prev ? up(prev) : Promise.resolve(null),
        ...markFiles.map(up),
      ]);
      const d = await peopleApi.submitDocs({
        ...(needPan ? { panNumber: pan.trim().toUpperCase(), panFileId } : {}),
        ...(needAadhaar ? { aadhaarNumber: aadhaar.replace(/\s+/g, ''), aadhaarFileId } : {}),
        marksheetFileIds: markIds as string[],
        prevEmploymentFileId: prevId,
        declaration: true,
      });
      qc.setQueryData(peopleKeys.onboardingMe, d);
      void qc.invalidateQueries({ queryKey: peopleKeys.vault });
      toast('Documents uploaded · HR will verify them');
      onDone(d);
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      {needPan ? (
        <>
          <div className="field"><label htmlFor="pan">PAN number</label><input id="pan" className="input" value={pan} maxLength={10} placeholder="ABCPE1234F" onChange={(e) => setPan(e.target.value.toUpperCase())} /></div>
          <FileDrop file={panFile} onFile={setPanFile} accept=".pdf,image/*" label="Drop PAN card or browse" />
        </>
      ) : (
        <SubmittedDoc label="PAN card" status={ofType('PAN')[0]!.status} />
      )}
      {needAadhaar ? (
        <>
          <div className="field"><label htmlFor="aad">Aadhaar number</label><input id="aad" className="input" value={aadhaar} maxLength={14} placeholder="1234 5678 9012" inputMode="numeric" autoComplete="off" onChange={(e) => setAadhaar(formatAadhaar(e.target.value))} /></div>
          <FileDrop file={aadhaarFile} onFile={setAadhaarFile} accept=".pdf,image/*" label="Drop Aadhaar card or browse" />
        </>
      ) : (
        <SubmittedDoc label="Aadhaar card" status={ofType('AADHAAR')[0]!.status} />
      )}
      {needMarks > 0 ? (
        <div className="field">
          <label>Education marksheets</label>
          <div className="stack" style={{ gap: 6 }}>
            {marks.map((m, i) => (
              <FileDrop key={i} file={m} onFile={(f) => setMarks((s) => s.map((x, j) => (j === i ? f : x)))} accept=".pdf,image/*" label="Drop marksheet or browse" />
            ))}
            {marks.length < 5 && <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setMarks((s) => [...s, null])}><Icon name="plus" size={14} />Add another marksheet</button>}
          </div>
        </div>
      ) : (
        <SubmittedDoc label="Education marksheets" status={degrees.every((d) => d.status === 'VERIFIED') ? 'VERIFIED' : 'PENDING'} />
      )}
      <div className="field"><label>Previous employment letter (optional)</label><FileDrop file={prev} onFile={setPrev} accept=".pdf,image/*" /></div>
      <label className="radio"><input type="checkbox" checked={decl} onChange={(e) => setDecl(e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />I confirm these documents are genuine and belong to me</label>
      {err && <div className="field-error" role="alert">{err}</div>}
      <button className="btn btn-primary pp-cta" disabled={!ready || busy} onClick={() => void submit()}><Icon name="upload" size={15} />{busy ? 'Uploading…' : COPY.docs.cta}</button>
    </div>
  );
}

function BankStep({ ob, onDone }: { ob: OnboardingDto; onDone: (d: OnboardingDto) => void }) {
  const prev = (ob.steps.find((s) => s.key === 'bank')?.data ?? {}) as Record<string, any>;
  const [v, setV] = useState({ holderName: (prev.holderName as string) ?? ob.employeeName, accountNumber: '', confirmAccountNumber: '', ifsc: (prev.ifsc as string) ?? '', taxRegime: ((prev.taxRegime as string) ?? 'NEW') as 'NEW' | 'OLD', uan: '' });
  const [cheque, setCheque] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [busy, setBusy] = useState(false);
  // Keep each field to the characters and length it can legally hold (account 9-18 digits, UAN 12 digits, IFSC 11 alphanumerics).
  const clean: Partial<Record<keyof typeof v, (x: string) => string>> = {
    accountNumber: (x) => x.replace(/\D/g, '').slice(0, 18),
    confirmAccountNumber: (x) => x.replace(/\D/g, '').slice(0, 18),
    uan: (x) => x.replace(/\D/g, '').slice(0, 12),
    ifsc: (x) => x.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11),
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: clean[k] ? clean[k]!(e.target.value) : e.target.value }));
  const ifscBad = v.ifsc.length > 0 && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.ifsc);
  const accountBad = v.accountNumber.length > 0 && v.accountNumber.length < 9;
  const uanBad = v.uan.length > 0 && v.uan.length !== 12;
  const mismatch = v.confirmAccountNumber && v.accountNumber.replace(/\s/g, '') !== v.confirmAccountNumber.replace(/\s/g, '');
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const chequeFileId = cheque ? (await uploadFile(cheque, 'vault')).id : null;
      const d = await peopleApi.submitBank({ ...v, uan: v.uan || null, chequeFileId });
      qc.setQueryData(peopleKeys.onboardingMe, d);
      toast('Bank details saved');
      onDone(d);
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="field"><label htmlFor="bh">Account holder name</label><input id="bh" className="input" value={v.holderName} onChange={set('holderName')} /></div>
      <div className="form-grid">
        <div className="field"><label htmlFor="ba">Account no.</label><input id="ba" className="input" inputMode="numeric" autoComplete="off" value={v.accountNumber} onChange={set('accountNumber')} aria-invalid={accountBad || undefined} />{accountBad && <div className="field-error">Account number must be 9 to 18 digits</div>}</div>
        <div className="field"><label htmlFor="bc">Confirm account no.</label><input id="bc" className="input" inputMode="numeric" autoComplete="off" value={v.confirmAccountNumber} onChange={set('confirmAccountNumber')} aria-invalid={!!mismatch || undefined} />{mismatch && <div className="field-error">Account numbers don't match</div>}</div>
        <div className="field"><label htmlFor="bi">IFSC</label><input id="bi" className="input" maxLength={11} placeholder="HDFC0001234" value={v.ifsc} onChange={set('ifsc')} aria-invalid={ifscBad || undefined} />{ifscBad && <div className="field-error">IFSC is 4 letters, then 0, then 6 letters or digits</div>}</div>
        <div className="field"><label htmlFor="bu">UAN (optional)</label><input id="bu" className="input" inputMode="numeric" value={v.uan} onChange={set('uan')} aria-invalid={uanBad || undefined} />{uanBad && <div className="field-error">UAN must be exactly 12 digits</div>}</div>
      </div>
      <div className="field">
        <label>Tax regime</label>
        <Seg value={v.taxRegime} onChange={(t) => setV((s) => ({ ...s, taxRegime: t }))} options={[{ value: 'NEW', label: 'New regime' }, { value: 'OLD', label: 'Old regime' }]} />
      </div>
      <div className="field"><label>Cancelled cheque (optional)</label><FileDrop file={cheque} onFile={setCheque} accept=".pdf,image/*" /></div>
      {err && <div className="field-error" role="alert">{err}</div>}
      <button className="btn btn-primary pp-cta" disabled={busy || !v.holderName || v.accountNumber.length < 9 || accountBad || !v.confirmAccountNumber || !!mismatch || v.ifsc.length !== 11 || ifscBad || uanBad} onClick={() => void submit()}><Icon name="check" size={15} />{busy ? 'Saving…' : COPY.bank.cta}</button>
      <div className="pp-hint"><Icon name="lock" size={14} />Your account number is encrypted; HR and Payroll see only the last 4 digits.</div>
    </div>
  );
}

// ── UK (region GB) steps ──────────────────────────────────────────────────

function UkDocsStep({ ob, onDone }: { ob: OnboardingDto; onDone: (d: OnboardingDto) => void }) {
  const { toast, toastError } = useToast();
  const qc = useQueryClient();
  const prev = (ob.steps.find((s) => s.key === 'docs')?.data ?? {}) as Record<string, any>;
  const ids = ob.documents.filter((d) => d.docType === 'PASSPORT');
  const needId = ids.length === 0 || ids.some((d) => d.status === 'REJECTED');
  const [idDocument, setIdDocument] = useState<'PASSPORT' | 'PHOTO_ID'>((prev.idDocument as never) ?? 'PASSPORT');
  const [idFile, setIdFile] = useState<File | null>(null);
  const [nationality, setNationality] = useState<'BRITISH_IRISH' | 'OTHER'>((prev.nationality as never) ?? 'BRITISH_IRISH');
  const [shareCode, setShareCode] = useState<string>(prev.shareCode ? formatShareCode(prev.shareCode) : '');
  const [rtwProof, setRtwProof] = useState<File | null>(null);
  const [address, setAddress] = useState<File | null>(null);
  const [qual, setQual] = useState<File | null>(null);
  const [prevJob, setPrevJob] = useState<File | null>(null);
  const [decl, setDecl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const code = normaliseShareCode(shareCode);
  const codeBad = nationality === 'OTHER' && shareCode.length > 0 && !/^[A-Z0-9]{9}$/.test(code);
  const ready = (!needId || idFile) && (nationality === 'BRITISH_IRISH' || (code.length === 9 && !codeBad)) && decl;
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const up = (f: File | null) => (f ? uploadFile(f, 'vault').then((r) => r.id) : Promise.resolve(null));
      const [idFileId, rtwProofFileId, addressProofFileId, qualId, prevId] = await Promise.all([needId ? up(idFile) : Promise.resolve(null), up(rtwProof), up(address), up(qual), up(prevJob)]);
      const d = await peopleApi.submitUkDocs({
        idDocument,
        ...(idFileId ? { idFileId } : {}),
        nationality,
        shareCode: nationality === 'OTHER' ? code : null,
        rtwProofFileId,
        addressProofFileId,
        qualificationFileIds: qualId ? [qualId] : [],
        prevEmploymentFileId: prevId,
        declaration: true,
      });
      qc.setQueryData(peopleKeys.onboardingMe, d);
      void qc.invalidateQueries({ queryKey: peopleKeys.vault });
      toast('Documents uploaded · HR will verify them');
      onDone(d);
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      {needId ? (
        <>
          <div className="field">
            <label>Identity document</label>
            <Seg value={idDocument} onChange={setIdDocument} options={[{ value: 'PASSPORT', label: UK_ID_DOCUMENT_LABELS.PASSPORT }, { value: 'PHOTO_ID', label: 'Photo ID card' }]} />
          </div>
          <FileDrop file={idFile} onFile={setIdFile} accept=".pdf,image/*" label={idDocument === 'PASSPORT' ? 'Drop the photo page of your passport or browse' : 'Drop both sides of your ID card or browse'} />
        </>
      ) : (
        <SubmittedDoc label={ids[0]!.title} status={ids[0]!.status} />
      )}
      <div className="field">
        <label>Right to work in the UK</label>
        <Seg value={nationality} onChange={setNationality} options={[{ value: 'BRITISH_IRISH', label: 'British or Irish citizen' }, { value: 'OTHER', label: 'Other nationality' }]} />
      </div>
      {nationality === 'OTHER' ? (
        <>
          <div className="field">
            <label htmlFor="sc">Share code</label>
            <input id="sc" className="input tnum" value={shareCode} maxLength={11} placeholder="W4K 7RT 2PQ" autoComplete="off" onChange={(e) => setShareCode(e.target.value.toUpperCase())} aria-invalid={codeBad || undefined} />
            {codeBad && <div className="field-error">A share code is 9 letters or numbers</div>}
            <div className="faint" style={{ fontSize: 11.5 }}>Get it from GOV.UK "Prove your right to work to an employer". HR uses it with your date of birth to check online.</div>
          </div>
          <div className="field"><label>eVisa or BRP proof (optional)</label><FileDrop file={rtwProof} onFile={setRtwProof} accept=".pdf,image/*" /></div>
        </>
      ) : (
        <div className="faint" style={{ fontSize: 12 }}>HR checks your passport (in person or with a digital ID check) before your first day. No share code is needed.</div>
      )}
      <div className="field"><label>Proof of address (optional)</label><FileDrop file={address} onFile={setAddress} accept=".pdf,image/*" label="Utility bill or bank statement" /></div>
      <div className="field"><label>Qualification certificate (optional)</label><FileDrop file={qual} onFile={setQual} accept=".pdf,image/*" /></div>
      <div className="field"><label>Previous employment letter or reference (optional)</label><FileDrop file={prevJob} onFile={setPrevJob} accept=".pdf,image/*" /></div>
      <label className="radio"><input type="checkbox" checked={decl} onChange={(e) => setDecl(e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />I confirm these documents are genuine and belong to me</label>
      {err && <div className="field-error" role="alert">{err}</div>}
      <button className="btn btn-primary pp-cta" disabled={!ready || busy} onClick={() => void submit()}><Icon name="upload" size={15} />{busy ? 'Uploading…' : UK_COPY.docs!.cta}</button>
    </div>
  );
}

/** "£1,234.56" typed by the joiner → pence (empty → null). */
const poundsToPence = (s: string): number | null => {
  const n = Number(s.replace(/[£,\s]/g, ''));
  return s.trim() && Number.isFinite(n) ? Math.round(n * 100) : null;
};

function UkBankStep({ ob, onDone }: { ob: OnboardingDto; onDone: (d: OnboardingDto) => void }) {
  const prev = (ob.steps.find((s) => s.key === 'bank')?.data ?? {}) as Record<string, any>;
  const [v, setV] = useState({
    holderName: (prev.holderName as string) ?? ob.employeeName,
    sortCode: prev.sortCode ? formatSortCode(prev.sortCode) : '',
    accountNumber: '',
    confirmAccountNumber: '',
    niNumber: '',
  });
  const [starter, setStarter] = useState<'A' | 'B' | 'C' | null>((prev.starterStatement as never) ?? null);
  const [plans, setPlans] = useState<string[]>((prev.studentLoanPlans as string[]) ?? []);
  const [pgl, setPgl] = useState<boolean>(!!prev.postgraduateLoan);
  const [hasP45, setHasP45] = useState<boolean>(!!prev.hasP45);
  const [p45Pay, setP45Pay] = useState(prev.previousPayPence ? String(prev.previousPayPence / 100) : '');
  const [p45Tax, setP45Tax] = useState(prev.previousTaxPence ? String(prev.previousTaxPence / 100) : '');
  const [p45File, setP45File] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const clean: Partial<Record<keyof typeof v, (x: string) => string>> = {
    sortCode: (x) => formatSortCode(x.replace(/\D/g, '').slice(0, 6)),
    accountNumber: (x) => x.replace(/\D/g, '').slice(0, 8),
    confirmAccountNumber: (x) => x.replace(/\D/g, '').slice(0, 8),
    niNumber: (x) => x.toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 13),
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV((s) => ({ ...s, [k]: clean[k] ? clean[k]!(e.target.value) : e.target.value }));
  const sortDigits = v.sortCode.replace(/\D/g, '');
  const sortBad = sortDigits.length > 0 && sortDigits.length !== 6;
  const accountBad = v.accountNumber.length > 0 && v.accountNumber.length !== 8;
  const mismatch = v.confirmAccountNumber && v.accountNumber !== v.confirmAccountNumber;
  const ni = v.niNumber.replace(/\s+/g, '');
  const niBad = ni.length > 0 && !/^(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/.test(ni);
  const togglePlan = (p: string) => setPlans((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]));
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const p45FileId = hasP45 && p45File ? (await uploadFile(p45File, 'vault')).id : null;
      const d = await peopleApi.submitUkBank({
        holderName: v.holderName,
        sortCode: sortDigits,
        accountNumber: v.accountNumber,
        confirmAccountNumber: v.confirmAccountNumber,
        niNumber: ni || null,
        starterStatement: starter!,
        studentLoanPlans: plans as never,
        postgraduateLoan: pgl,
        hasP45,
        previousPayPence: hasP45 ? poundsToPence(p45Pay) : null,
        previousTaxPence: hasP45 ? poundsToPence(p45Tax) : null,
        p45FileId,
      });
      qc.setQueryData(peopleKeys.onboardingMe, d);
      toast('Bank and tax details saved');
      onDone(d);
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="field"><label htmlFor="ubh">Account holder name</label><input id="ubh" className="input" value={v.holderName} onChange={set('holderName')} /></div>
      <div className="form-grid">
        <div className="field"><label htmlFor="ubs">Sort code</label><input id="ubs" className="input tnum" inputMode="numeric" placeholder="20-00-00" value={v.sortCode} onChange={set('sortCode')} aria-invalid={sortBad || undefined} />{sortBad && <div className="field-error">Sort code is 6 digits</div>}</div>
        <div className="field"><label htmlFor="ubn">NI number (if you have one)</label><input id="ubn" className="input tnum" placeholder="AB 12 34 56 C" autoComplete="off" value={v.niNumber} onChange={set('niNumber')} aria-invalid={niBad || undefined} />{niBad && <div className="field-error">2 letters, 6 digits, then A, B, C or D</div>}</div>
        <div className="field"><label htmlFor="uba">Account number</label><input id="uba" className="input tnum" inputMode="numeric" autoComplete="off" value={v.accountNumber} onChange={set('accountNumber')} aria-invalid={accountBad || undefined} />{accountBad && <div className="field-error">Account number is 8 digits</div>}</div>
        <div className="field"><label htmlFor="ubc">Confirm account number</label><input id="ubc" className="input tnum" inputMode="numeric" autoComplete="off" value={v.confirmAccountNumber} onChange={set('confirmAccountNumber')} aria-invalid={!!mismatch || undefined} />{mismatch && <div className="field-error">Account numbers don't match</div>}</div>
      </div>
      <div className="field">
        <label>New starter checklist (HMRC) · pick the statement that applies</label>
        <div className="stack" style={{ gap: 4 }}>
          {UK_STARTER_STATEMENTS.map((s) => (
            <label key={s} className="radio"><input type="radio" name="starter" checked={starter === s} onChange={() => setStarter(s)} /><span className="dot" />{UK_STARTER_STATEMENT_LABELS[s]}</label>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Student loans (tick any you are repaying)</label>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          {UK_STUDENT_LOAN_PLANS.map((p) => (
            <label key={p} className="radio"><input type="checkbox" checked={plans.includes(p)} onChange={() => togglePlan(p)} /><span className="dot" style={{ borderRadius: 3 }} />{UK_STUDENT_LOAN_LABELS[p]}</label>
          ))}
          <label className="radio"><input type="checkbox" checked={pgl} onChange={(e) => setPgl(e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />Postgraduate loan</label>
        </div>
      </div>
      <label className="radio"><input type="checkbox" checked={hasP45} onChange={(e) => setHasP45(e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />I have a P45 from a job earlier in this tax year</label>
      {hasP45 && (
        <>
          <div className="form-grid">
            <div className="field"><label htmlFor="p45p">Total pay to date (£)</label><input id="p45p" className="input tnum" inputMode="decimal" value={p45Pay} onChange={(e) => setP45Pay(e.target.value)} /></div>
            <div className="field"><label htmlFor="p45t">Total tax to date (£)</label><input id="p45t" className="input tnum" inputMode="decimal" value={p45Tax} onChange={(e) => setP45Tax(e.target.value)} /></div>
          </div>
          <div className="field"><label>P45 (optional)</label><FileDrop file={p45File} onFile={setP45File} accept=".pdf,image/*" /></div>
        </>
      )}
      {err && <div className="field-error" role="alert">{err}</div>}
      <button className="btn btn-primary pp-cta" disabled={busy || v.holderName.trim().length < 2 || sortDigits.length !== 6 || v.accountNumber.length !== 8 || !!mismatch || !v.confirmAccountNumber || niBad || !starter} onClick={() => void submit()}><Icon name="check" size={15} />{busy ? 'Saving…' : UK_COPY.bank!.cta}</button>
      <div className="pp-hint"><Icon name="lock" size={14} />Your account and NI numbers are encrypted; HR and Payroll see only the last 4 characters. Your starting tax code comes from the checklist; Payroll updates it when HMRC sends a new one.</div>
    </div>
  );
}

function KitStep({ ob, onDone }: { ob: OnboardingDto; onDone: (d: OnboardingDto) => void }) {
  const prev = (ob.steps.find((s) => s.key === 'kit')?.data ?? {}) as Record<string, any>;
  const [size, setSize] = useState<(typeof TSHIRT_SIZES)[number] | null>((prev.tshirtSize as never) ?? null);
  const [delivery, setDelivery] = useState<'HANDOVER' | 'SHIPPED'>((prev.delivery as never) ?? (ob.workMode === 'REMOTE' ? 'SHIPPED' : 'HANDOVER'));
  const [address, setAddress] = useState<string>((prev.address as string) ?? '');
  const qc = useQueryClient();
  const copy = useCopy();
  const fin = useAction(() => peopleApi.finish({ tshirtSize: size!, delivery, address: delivery === 'SHIPPED' ? address : null }), {
    success: 'Onboarding complete · HR notified, ID card queued',
    invalidate: [peopleKeys.vault],
    onSuccess: (d) => {
      qc.setQueryData(peopleKeys.onboardingMe, d);
      onDone(d);
    },
  });
  const blocked = ob.incomplete.filter((k) => k !== 'kit');
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="pp-sizes" role="radiogroup" aria-label="T-shirt size">
        {TSHIRT_SIZES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={size === s} className={`pp-size${size === s ? ' on' : ''}`} onClick={() => setSize(s)}>{s}</button>
        ))}
      </div>
      <div className="pp-delivery" role="radiogroup" aria-label="Delivery">
        {([{ value: 'HANDOVER', label: 'Hand over on day one', icon: 'building' }, { value: 'SHIPPED', label: 'Ship to my address', icon: 'send' }] as const).map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={delivery === o.value} className={`pp-deliv${delivery === o.value ? ' on' : ''}`} onClick={() => setDelivery(o.value)}>
            <span className="pp-deliv-ic" aria-hidden="true"><Icon name={o.icon} size={17} /></span>
            {o.label}
            {delivery === o.value && <Icon name="checkCircle" size={16} className="pp-deliv-tick" />}
          </button>
        ))}
      </div>
      {delivery === 'SHIPPED' && <textarea className="input" placeholder="Delivery address" value={address} onChange={(e) => setAddress(e.target.value)} />}
      {blocked.length > 0 && <div className="wk-banner is-warn"><Icon name="alert" size={16} /><span>Complete {blocked.map((k) => ONBOARDING_STEP_LABELS[k]).join(', ')} first.</span></div>}
      <button className="btn btn-primary pp-cta" disabled={!size || blocked.length > 0 || fin.isPending || (delivery === 'SHIPPED' && address.trim().length < 5)} onClick={() => fin.mutate(undefined)}>
        <Icon name="gift" size={15} />{fin.isPending ? 'Finishing…' : copy.kit.cta}
      </button>
    </div>
  );
}

// ── HR ────────────────────────────────────────────────────────────────────

type HrTab = 'all' | 'IN_PROGRESS' | 'SUBMITTED' | 'COMPLETED' | 'queue';
const HR_TABS: readonly string[] = ['all', 'IN_PROGRESS', 'SUBMITTED', 'COMPLETED', 'queue'];

/** `?tab=` deep links (dashboard / notifications); `verification` is an alias of the verification queue. */
function hrTabParam(t: string | null): HrTab {
  if (t === 'verification') return 'queue';
  return t && HR_TABS.includes(t) ? (t as HrTab) : 'all';
}

function HrOnboardings({ initialEmployee, initialTab = 'all' }: { initialEmployee: string | null; initialTab?: HrTab }) {
  const [tab, setTab] = useState<HrTab>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]); // a new deep link while the page is open
  const [open, setOpen] = useState<string | null>(initialEmployee);
  const list = useQuery({ queryKey: peopleKeys.onboardingList, queryFn: () => peopleApi.onboardings() });
  const queue = useQuery({ queryKey: peopleKeys.queue, queryFn: () => peopleApi.queue() });
  const rows = (list.data ?? []).filter((r) => tab === 'all' || tab === 'queue' || (tab === 'IN_PROGRESS' ? r.status === 'IN_PROGRESS' || r.status === 'NOT_STARTED' : r.status === tab));
  const count = (s: HrTab) => (list.data ?? []).filter((r) => (s === 'IN_PROGRESS' ? r.status === 'IN_PROGRESS' || r.status === 'NOT_STARTED' : r.status === s)).length;
  const cols: Column<OnboardingListRow>[] = [
    { key: 'n', header: 'Joiner', render: (r) => <Person name={r.name} sub={r.empCode} size={32} /> },
    { key: 'j', header: 'Joining', render: (r) => <span className="pp-date"><Icon name="calendar" size={13} />{formatDate(r.joiningDate)}</span> },
    {
      key: 'p',
      header: 'Progress',
      render: (r) => (
        <div className="pp-prog">
          <span className="tnum">{r.stepsDone} of 5 steps</span>
          <span className="pp-prog-dots" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => <i key={i} className={i < r.stepsDone ? 'on' : undefined} />)}
          </span>
        </div>
      ),
    },
    { key: 'd', header: 'Docs to verify', num: true, render: (r) => (r.docsPending ? <span className="pp-badge">{r.docsPending}</span> : '—') },
    { key: 'b', header: 'Bank', render: (r) => r.bank },
    { key: 's', header: 'Status', render: (r) => <Tag tone={statusTone(r.status)}>{r.statusLabel}</Tag> },
  ];
  const qcols: Column<QueueRow>[] = [
    { key: 'e', header: 'Employee', render: (r) => <Person name={r.employee} sub={r.empCode} size={32} /> },
    {
      key: 'd',
      header: 'Document',
      render: (r) => (
        <span className="pp-qdoc">
          <span className="pp-docrow-ic" aria-hidden="true"><Icon name="fileText" size={16} /></span>
          <span><span className="pp-qdoc-title">{r.title}</span>{r.captured && <span className="pp-sub" style={{ display: 'block' }}>Captured: {r.captured}</span>}</span>
        </span>
      ),
    },
    { key: 'c', header: 'Category', render: (r) => r.categoryLabel },
    { key: 'u', header: 'Uploaded', render: (r) => <span className="pp-date"><Icon name="calendar" size={13} />{formatDate(r.uploadedAt)}</span> },
    {
      key: 'a',
      header: '',
      render: (r) => (
        <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost btn-sm" onClick={() => openDoc(r.id)}><Icon name="eye" size={14} />View</button>
          <VerifyButtons doc={r} invalidate={[peopleKeys.queue, peopleKeys.onboardingList, ['people', 'onboarding', 'detail']]} />
        </span>
      ),
    },
  ];
  const all = list.data?.length;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <StatTiles
        items={[
          { icon: 'users', tone: 'blue', label: 'Joiners', value: all ?? '…', sub: 'All onboardings' },
          { icon: 'activity', tone: 'violet', label: 'In progress', value: list.data ? count('IN_PROGRESS') : '…', sub: 'Still filling their steps' },
          { icon: 'hourglass', tone: 'amber', label: 'Submitted', value: list.data ? count('SUBMITTED') : '…', sub: 'HR verifying' },
          { icon: 'shield', tone: queue.data?.length ? 'amber' : 'green', label: 'Verification queue', value: queue.data?.length ?? '…', sub: 'Documents waiting for you' },
        ]}
      />
      <div className="pcard wk-list-card">
        <PillTabs<HrTab>
          label="Onboarding status"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'all', label: 'All', icon: 'grid', count: list.data?.length ?? 0 },
            { value: 'IN_PROGRESS', label: 'In progress', icon: 'activity', count: count('IN_PROGRESS') },
            { value: 'SUBMITTED', label: 'Submitted', icon: 'hourglass', count: count('SUBMITTED') },
            { value: 'COMPLETED', label: 'Completed', icon: 'checkCircle', count: count('COMPLETED') },
            { value: 'queue', label: 'Verification queue', icon: 'shield', count: queue.data?.length ?? 0 },
          ]}
        />
        {tab === 'queue' ? (
          queue.error ? <ErrorBlock error={queue.error} /> : <div className="ptable"><DataTable columns={qcols} rows={queue.data} loading={queue.isLoading} rowKey={(r) => r.id} empty="Nothing waiting for verification." /></div>
        ) : list.error ? (
          <ErrorBlock error={list.error} retry={() => void list.refetch()} />
        ) : (
          <div className="ptable wk-ptable"><DataTable columns={cols} rows={list.data ? rows : undefined} loading={list.isLoading} rowKey={(r) => r.employeeId} onRowClick={(r) => setOpen(r.employeeId)} empty="No joiners here. Add an employee to send an onboarding invite." /></div>
        )}
      </div>
      {open && <HrDetail employeeId={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function HrDetail({ employeeId, onClose }: { employeeId: string; onClose: () => void }) {
  const nav = useNavigate();
  const q = useQuery({ queryKey: peopleKeys.onboardingDetail(employeeId), queryFn: () => peopleApi.onboardingDetail(employeeId) });
  const [reopening, setReopening] = useState<OnboardingStepKey | null>(null);
  const [overriding, setOverriding] = useState(false);
  const [rejectBank, setRejectBank] = useState(false);
  const [reason, setReason] = useState('');
  const inv = [peopleKeys.onboardingDetail(employeeId), peopleKeys.onboardingList, peopleKeys.queue];
  const reopen = useAction((k: OnboardingStepKey) => peopleApi.reopen(employeeId, k, reason), { success: 'Step reopened · joiner notified', invalidate: inv, onSuccess: () => { setReopening(null); setReason(''); } });
  const override = useAction(() => peopleApi.override(employeeId, reason), { success: 'Onboarding marked complete', invalidate: inv, onSuccess: () => { setOverriding(false); setReason(''); } });
  const bank = useAction((d: 'VERIFIED' | 'REJECTED') => peopleApi.verifyBank(employeeId, d, d === 'REJECTED' ? reason : null), {
    success: (_r, d) => (d === 'VERIFIED' ? 'Bank details verified' : 'Bank details rejected · joiner notified'),
    invalidate: inv,
    onSuccess: () => { setRejectBank(false); setReason(''); },
  });
  const ob: OnboardingDetail | undefined = q.data;
  const open = ob && ob.status !== 'COMPLETED' && ob.status !== 'CANCELLED' && !!ob.id;
  return (
    <Modal
      title={<DialogTitle icon="userPlus">{ob ? `${ob.employeeName} · ${ob.empCode}` : 'Onboarding'}</DialogTitle>}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-ghost" onClick={() => nav(`/employees/${employeeId}`)}><Icon name="user" size={15} />Open profile</button>
          {open && <button className="btn btn-secondary" onClick={() => setOverriding(true)}><Icon name="checkCircle" size={15} />Mark complete</button>}
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </>
      }
    >
      {!ob ? (
        q.error ? <ErrorBlock error={q.error} /> : <Loading />
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Tag tone={statusTone(ob.status)}>{OB_STATUS_LABEL[ob.status] ?? ob.status}</Tag>
            {ob.designation && <span className="ob-chip"><Icon name="briefcase" size={13} />{ob.designation}</span>}
            {ob.joiningDate && <span className="ob-chip"><Icon name="calendar" size={13} />Joins {formatDate(ob.joiningDate)}</span>}
          </div>
          <div className="pp-sec">
            <div className="wk-section-title"><Icon name="listChecks" size={14} />Steps</div>
            {ob.steps.map((s) => (
              <div key={s.key} className={`pp-check-row st-${s.status.toLowerCase()}`}>
                <div className="pp-check-main">
                  <span className="pp-check-ic" aria-hidden="true"><Icon name={s.status === 'DONE' ? 'check' : s.status === 'NEEDS_ATTENTION' ? 'alert' : STEP_ICON[s.key]} size={15} /></span>
                  <span>
                    {s.order}. {s.label}
                    {s.note && <div className="faint" style={{ fontSize: 12 }}>{s.note}</div>}
                  </span>
                </div>
                <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                  <Tag tone={s.status === 'DONE' ? 'accent' : s.status === 'NEEDS_ATTENTION' ? 'danger' : s.status === 'SKIPPED' ? 'neutral' : 'outline'}>{s.status === 'NEEDS_ATTENTION' ? 'Needs attention' : s.status === 'IN_PROGRESS' ? 'In progress' : s.status.charAt(0) + s.status.slice(1).toLowerCase()}</Tag>
                  {open && s.status === 'DONE' && <button className="btn btn-ghost btn-sm" onClick={() => setReopening(s.key)}><Icon name="rotate" size={13} />Reopen</button>}
                </span>
              </div>
            ))}
          </div>
          <div className="pp-sec">
            <div className="wk-section-title"><Icon name="fileText" size={14} />Documents</div>
            {ob.documents.length === 0 ? (
              <div className="faint" style={{ fontSize: 13 }}>No documents yet.</div>
            ) : (
              ob.documents.map((d) => (
                <div key={d.id} className="pp-check-row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}>
                  <div className="pp-check-main">
                    <span className="pp-check-ic" aria-hidden="true"><Icon name="fileText" size={15} /></span>
                    <span>
                    <button className="pp-docrow-title" onClick={() => openDoc(d.id)}>{d.title}</button>
                    <span className="faint" style={{ fontSize: 12 }}> · {d.categoryLabel}</span>
                    {d.status === 'REJECTED' && d.rejectionReason && <div className="pp-err">{d.rejectionReason}</div>}
                    </span>
                  </div>
                  <span className="row" style={{ gap: 6 }}>
                    <DocStatus status={d.status} label={d.statusLabel} />
                    {d.status === 'PENDING' && <VerifyButtons doc={d} invalidate={inv} />}
                  </span>
                </div>
              ))
            )}
          </div>
          {ob.bank.uk && (
            <div className="pp-sec">
              <div className="wk-section-title"><Icon name="shield" size={14} />Right to work</div>
              <div className="pp-kv">
                <div>Nationality</div><div>{ob.bank.uk.nationality ?? 'Not given yet'}</div>
                <div>Share code</div><div className="tnum">{ob.bank.uk.shareCode ?? '—'}</div>
              </div>
              <button className="btn btn-ghost btn-sm" style={{ paddingLeft: 0, marginTop: 4 }} onClick={() => nav(`/right-to-work?employee=${employeeId}`)}>Record the check on the Right to work page</button>
            </div>
          )}
          <div className="pp-sec">
            <div className="wk-section-title"><Icon name="wallet" size={14} />Bank & tax</div>
            {ob.bank.uk ? (
              <div className="pp-kv">
                <div>Account holder</div><div>{ob.bank.holder ?? '—'}</div>
                <div>Account</div><div>{ob.bank.account || '—'}</div>
                <div>Sort code</div><div>{ob.bank.uk.sortCode ?? '—'}</div>
                <div>NI number</div><div>{ob.bank.uk.niNumber}</div>
                <div>Starter checklist</div><div>{ob.bank.uk.starterStatement ?? '—'}</div>
                <div>Tax code</div><div>{ob.bank.uk.taxCode ?? '—'}</div>
                <div>Student loans</div><div>{ob.bank.uk.studentLoans}</div>
                <div>P45</div><div>{ob.bank.uk.p45 ?? 'None'}</div>
              </div>
            ) : (
            <div className="pp-kv">
              <div>Account holder</div><div>{ob.bank.holder ?? '—'}</div>
              <div>Account</div><div>{ob.bank.account || '—'}{ob.bank.bank ? ` · ${ob.bank.bank}` : ''}</div>
              <div>IFSC</div><div>{ob.bank.ifsc ?? '—'}</div>
              <div>PAN</div><div>{ob.bank.pan || '—'}</div>
              <div>Tax regime</div><div>{ob.bank.taxRegime === 'OLD' ? 'Old regime' : 'New regime'}</div>
              <div>UAN</div><div>{ob.bank.uan ?? '—'}</div>
            </div>
            )}
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              {ob.bankVerified ? (
                <Tag tone="accent">Bank verified</Tag>
              ) : ob.steps.find((s) => s.key === 'bank')?.status === 'NEEDS_ATTENTION' ? (
                <span className="row" style={{ gap: 8 }}>
                  <Tag tone="danger">Rejected · waiting for employee</Tag>
                  {ob.steps.find((s) => s.key === 'bank')?.note && <span className="faint" style={{ fontSize: 12.5 }}>{ob.steps.find((s) => s.key === 'bank')?.note}</span>}
                </span>
              ) : (ob.bank.uk ? ob.bank.uk.sortCode : ob.bank.ifsc) && open ? (
                <>
                  <button className="btn btn-secondary btn-sm" disabled={bank.isPending} onClick={() => bank.mutate('VERIFIED')}><Icon name="check" size={14} />Verify bank details</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setRejectBank(true)}><Icon name="x" size={14} />Reject</button>
                </>
              ) : (
                <span className="faint" style={{ fontSize: 12.5 }}>Not submitted yet</span>
              )}
            </div>
          </div>
        </div>
      )}
      {(reopening || overriding || rejectBank) && (
        <Modal
          title={<DialogTitle icon={reopening ? 'rotate' : overriding ? 'checkCircle' : 'xCircle'}>{reopening ? `Reopen “${ONBOARDING_STEP_LABELS[reopening]}”` : overriding ? 'Mark onboarding complete' : 'Reject bank details'}</DialogTitle>}
          onClose={() => { setReopening(null); setOverriding(false); setRejectBank(false); }}
          actions={
            <>
              <button className="btn btn-secondary" onClick={() => { setReopening(null); setOverriding(false); setRejectBank(false); }}>Cancel</button>
              <button
                className="btn btn-primary"
                disabled={reason.trim().length < 2}
                onClick={() => (reopening ? reopen.mutate(reopening) : overriding ? override.mutate(undefined) : bank.mutate('REJECTED'))}
              >
                {reopening ? 'Reopen step' : overriding ? 'Mark complete' : 'Reject'}
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="hr-reason">{overriding ? 'Reason (open steps are marked skipped; recorded in the audit log)' : 'Reason (emailed to the joiner)'}</label>
            <textarea id="hr-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        </Modal>
      )}
    </Modal>
  );
}

