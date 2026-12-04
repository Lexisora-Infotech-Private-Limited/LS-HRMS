import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_ESI_SETTINGS,
  DEFAULT_PF_SETTINGS,
  EMPLOYMENT_TYPE_LABEL,
  SALARY_CALC_KINDS,
  SALARY_CALC_LABELS,
  STANDARD_SALARY_LINES,
  formatINR,
  validateSalaryTemplateLines,
  type SalaryTemplateInput,
  type SalaryTemplateLine,
  type SalaryTemplateRow,
  currencySymbol,
} from '@lexisora/shared';
import { useMe } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { ConfirmDialog, ErrorBlock, Loading, Modal } from '@/components/ui';
import { Icon } from '@/components/icons';
import { RC_DLG, RcDlgTitle, RcEmpty, RcFigure, RcHero } from '@/modules/people/recruit-ui';
import { lpApi, lpKeys } from '../api';
import '../leavepay.css';
import '../hr-finance.css';

const EMP_TYPES = ['FULL_TIME', 'CONTRACT', 'INTERN'] as const;
const digits = (v: string) => v.replace(/\D/g, '');
const pct = (v: string) => {
  const m = /^\d{0,3}(\.\d{0,2})?/.exec(v.replace(/[^\d.]/g, ''));
  return m ? m[0] : '';
};
const rupeesToPaise = (v: string) => (v === '' ? null : Number(v) * 100);
const slug = (label: string) => {
  const c = label.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  return c.length < 2 ? '' : /^\d/.test(c) ? `C_${c}`.slice(0, 24) : c;
};

/** The range as the CTCs it actually covers: the lower limit is included, the upper limit is not (so it shows one rupee less). */
/** UK default structure: the whole salary is basic pay (no HRA / PF / ESI). */
const UK_SALARY_LINES: SalaryTemplateLine[] = [{ componentCode: 'BASIC', label: 'Basic salary', calc: 'BALANCING' } as SalaryTemplateLine];

function rangeText(t: Pick<SalaryTemplateRow, 'minCtcPaise' | 'maxCtcPaise'>) {
  const { minCtcPaise: lo, maxCtcPaise: hi } = t;
  if (lo == null && hi == null) return 'Any CTC';
  if (hi == null) return `${formatINR(lo!)} and above`;
  if (lo == null) return `Up to ${formatINR(hi - 100)}`;
  return `${formatINR(lo)} – ${formatINR(hi - 100)}`;
}

/** Each line as a chip: its name, how it is worked out, and whether it is an earning or a company deduction. */
function summarise(lines: SalaryTemplateLine[]) {
  const name = (code?: string) => lines.find((l) => l.componentCode === code)?.label ?? code ?? '';
  return lines.map((l) => ({
    code: l.componentCode,
    label: l.label,
    deduction: l.kind === 'DEDUCTION',
    how: l.calc === 'PERCENT_OF_GROSS' ? `${l.value}%` : l.calc === 'PERCENT_OF_COMPONENT' ? `${l.value}% of ${name(l.base)}` : l.calc === 'FIXED' ? `₹${l.value}` : 'balance',
  }));
}

/** Salary structures (Admin/CEO and HR): how an annual CTC splits into earnings and company deductions, per CTC range. */
export default function SalaryStructuresPage() {
  const q = useQuery({ queryKey: lpKeys.templates, queryFn: lpApi.templates });
  const [editing, setEditing] = useState<null | 'new' | 'standard' | SalaryTemplateRow>(null);
  const [removing, setRemoving] = useState<SalaryTemplateRow | null>(null);
  const remove = useAction((t: SalaryTemplateRow) => lpApi.deleteTemplate(t.id), {
    success: (r) => (r.deactivated ? 'Structure deactivated (it is used by existing salaries)' : 'Structure deleted'),
    invalidate: [lpKeys.templates],
    onSuccess: () => setRemoving(null),
  });
  const rows = q.data ?? [];
  const layouts = useQuery({ queryKey: lpKeys.payslipTemplate, queryFn: lpApi.payslipTemplates });
  const layoutOf = (structureId: string) => {
    const v = layouts.data;
    if (!v) return null;
    const id = v.structures.find((x) => x.id === structureId)?.templateId;
    return v.templates.find((t) => t.id === id) ?? v.templates.find((t) => t.isDefault) ?? null;
  };
  const activeCount = rows.filter((t) => t.active).length;
  const defaultRow = rows.find((t) => t.isDefault);
  const dash = q.data ? undefined : '—';

  return (
    <div data-screen-label="Salary structures" className="stack rc-page em-page hrf-page" style={{ gap: 18 }}>
      <RcHero
        icon="layers"
        title="Salary structures"
        sub="How an annual CTC splits into earnings and company deductions, chosen by CTC range."
        actions={
          <button className="btn rc-btn-glow" onClick={() => setEditing('new')}>
            <Icon name="plus" size={16} />
            Add structure
          </button>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={dash ?? rows.length} label="Structures" icon="layers" tone="blue" />
            <RcFigure value={dash ?? activeCount} label="Active" icon="checkCircle" tone="green" />
            <RcFigure value={dash ?? rows.length - activeCount} label="Inactive" icon="archive" tone="slate" />
            <RcFigure value={<span className="hrf-fig-text">{dash ?? defaultRow?.name ?? 'Standard'}</span>} label="Default" icon="star" tone="amber" />
          </div>
        }
      />
      <div className="hrf-note">
        <Icon name="alert" size={16} />
        <span>
          A structure applies to <b>new salary revisions</b> whose annual CTC falls in its range — existing salaries are not changed. PF, ESI, professional tax and income tax
          always follow the statutory rules; use a structure for your own allowances and company deductions.
        </span>
      </div>
      {q.error ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Loading />
      ) : !rows.length ? (
        <RcEmpty icon="layers" title="No custom structure yet.">
          <span className="stack" style={{ gap: 12, alignItems: 'center' }}>
            <span>So the <b>built-in Standard</b> applies to every salary: Basic 50% of gross, HRA 50% of Basic, Special allowance = the balance.</span>
            <button className="btn btn-secondary" onClick={() => setEditing('standard')}>Start from the Standard structure</button>
          </span>
        </RcEmpty>
      ) : (
        <div className="hrf-ss-grid">
          {rows.map((t) => {
            const parts = summarise(t.lines);
            const earnings = parts.filter((p) => !p.deduction);
            const deductions = parts.filter((p) => p.deduction);
            return (
              <article
                key={t.id}
                className={`hrf-ss-card${t.active ? '' : ' off'}${t.isDefault ? ' def' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => setEditing(t)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    setEditing(t);
                  }
                }}
              >
                <header className="hrf-ss-head">
                  <span className="hrf-ss-ic" aria-hidden="true"><Icon name="layers" size={18} /></span>
                  <div className="hrf-ss-title">
                    <b>{t.name}</b>
                    <span className="hrf-ss-tags">
                      {t.isDefault && <span className="em-status s-other"><i />Default</span>}
                      {t.active ? <span className="em-status s-active"><i />Active</span> : <span className="em-status s-exited"><i />Inactive</span>}
                    </span>
                  </div>
                </header>
                <div className="hrf-ss-meta">
                  <div>
                    <small>Applies to</small>
                    <b className="tnum">{rangeText(t)}</b>
                    <span>{t.employmentTypes.length ? t.employmentTypes.map((e) => EMPLOYMENT_TYPE_LABEL[e] ?? e).join(', ') : 'All employee types'}</span>
                  </div>
                  <div>
                    <small>Payslip layout</small>
                    <b>{layoutOf(t.id)?.name ?? '—'}</b>
                  </div>
                </div>
                <div className="hrf-ss-comps">
                  <div className="hrf-ss-group earn">
                    <small><Icon name="trendingUp" size={13} /> Earnings</small>
                    <div className="hrf-chips">
                      {earnings.length ? earnings.map((p) => (
                        <span key={p.code} className="hrf-chip earn"><span>{p.label}</span><b className="tnum">{p.how}</b></span>
                      )) : <span className="faint">—</span>}
                    </div>
                  </div>
                  {deductions.length > 0 && (
                    <div className="hrf-ss-group ded">
                      <small><Icon name="arrowDown" size={13} /> Company deductions</small>
                      <div className="hrf-chips">
                        {deductions.map((p) => (
                          <span key={p.code} className="hrf-chip ded"><span>− {p.label}</span><b className="tnum">{p.how}</b></span>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="hrf-ss-stat">
                    <span className="hrf-chip stat"><span>PF</span><b className="tnum">{t.pf.employerPct}% employer / {t.pf.employeePct}% employee up to {formatINR(t.pf.wageCeiling * 100)}</b></span>
                    <span className={`hrf-chip stat${t.esi.enabled ? '' : ' mute'}`}>
                      {t.esi.enabled ? <><span>ESI</span><b className="tnum">{t.esi.employerPct}% / {t.esi.employeePct}% up to {formatINR(t.esi.grossLimit * 100)}</b></> : <span>ESI off</span>}
                    </span>
                  </div>
                </div>
                <footer className="hrf-ss-foot">
                  <span className="hrf-ss-upd">
                    <Icon name="history" size={13} />
                    {t.updatedByName ?? '—'} · <span className="tnum">{t.updatedAt.slice(0, 10)}</span>
                  </span>
                  <span className="hrf-ss-acts">
                    <button className="btn btn-ghost btn-sm" onClick={(e) => { e.stopPropagation(); setEditing(t); }}><Icon name="pen" size={14} /> Edit</button>
                    <button className="btn btn-ghost btn-sm hrf-danger" onClick={(e) => { e.stopPropagation(); setRemoving(t); }}><Icon name="trash" size={14} /> Delete</button>
                  </span>
                </footer>
              </article>
            );
          })}
        </div>
      )}
      {editing && <TemplateEditor row={typeof editing === 'object' ? editing : null} fromStandard={editing === 'standard'} onClose={() => setEditing(null)} />}
      {removing && (
        <ConfirmDialog
          title={`Delete “${removing.name}”?`}
          body="If existing salaries were created with it, it is only deactivated so their history stays intact. Salaries already set are not changed either way."
          confirmLabel="Delete"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

type EditorLine = { code: string; locked: boolean; label: string; kind: 'EARNING' | 'DEDUCTION'; calc: (typeof SALARY_CALC_KINDS)[number]; value: string; base: string };

/** Basic is always a % of gross. Any other earning can be a % of gross, a % of Basic, a fixed amount, or the balance; deductions can be a % of gross, a % of Basic or fixed. */
const methodsFor = (l: Pick<EditorLine, 'kind' | 'code'>): EditorLine['calc'][] =>
  l.kind === 'DEDUCTION' ? ['PERCENT_OF_GROSS', 'PERCENT_OF_COMPONENT', 'FIXED'] : l.code === 'BASIC' ? ['PERCENT_OF_GROSS'] : ['PERCENT_OF_GROSS', 'PERCENT_OF_COMPONENT', 'FIXED', 'BALANCING'];

const toEditor = (l: SalaryTemplateLine): EditorLine => ({ code: l.componentCode, locked: true, label: l.label, kind: l.kind, calc: l.calc, value: l.value != null ? String(l.value) : '', base: l.calc === 'PERCENT_OF_COMPONENT' ? 'BASIC' : (l.base ?? '') });
const toLine = (e: EditorLine): SalaryTemplateLine => ({ componentCode: e.code, label: e.label.trim(), kind: e.kind, calc: e.calc, ...(e.calc === 'BALANCING' ? {} : { value: e.value === '' ? undefined : Number(e.value) }), ...(e.calc === 'PERCENT_OF_COMPONENT' ? { base: 'BASIC' } : {}) });

/** Which payslip template employees on this structure get. Saved as soon as it is chosen. */
function PayslipLayoutPicker({ structureId }: { structureId: string }) {
  const q = useQuery({ queryKey: lpKeys.payslipTemplate, queryFn: lpApi.payslipTemplates });
  const assign = useAction((templateId: string | null) => lpApi.assignPayslipTemplate({ salaryTemplateId: structureId, templateId }), { success: 'Payslip layout saved · it applies from the next payroll run', invalidate: [lpKeys.payslipTemplate] });
  if (!q.data) return null;
  const chosen = q.data.structures.find((x) => x.id === structureId)?.templateId ?? '';
  const defaultName = q.data.templates.find((t) => t.isDefault)?.name ?? 'Default';
  return (
    <div className="field span-2">
      <label htmlFor="ss-layout">Payslip layout</label>
      <select id="ss-layout" className="input" value={chosen} disabled={assign.isPending} onChange={(e) => assign.mutate(e.target.value || null)}>
        <option value="">Default template ({defaultName})</option>
        {q.data.templates.filter((t) => !t.isDefault).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <span className="field-hint">Payslips for employees on this structure use this layout. Design layouts in Payslip design.</span>
    </div>
  );
}

function TemplateEditor({ row, fromStandard, onClose }: { row: SalaryTemplateRow | null; fromStandard: boolean; onClose: () => void }) {
  const [name, setName] = useState(row?.name ?? (fromStandard ? 'Standard' : ''));
  const [types, setTypes] = useState<string[]>(row?.employmentTypes ?? []);
  const [minR, setMinR] = useState(row?.minCtcPaise != null ? String(row.minCtcPaise / 100) : '');
  const [maxR, setMaxR] = useState(row?.maxCtcPaise != null ? String(row.maxCtcPaise / 100) : '');
  const [isDefault, setIsDefault] = useState(row?.isDefault ?? fromStandard);
  const [active, setActive] = useState(row?.active ?? true);
  const uk = useMe().region === 'GB';
  const [lines, setLines] = useState<EditorLine[]>((row?.lines ?? (fromStandard || !row ? (uk ? UK_SALARY_LINES : STANDARD_SALARY_LINES) : [])).map(toEditor));
  const [eePct, setEePct] = useState(String((row?.pf ?? DEFAULT_PF_SETTINGS).employeePct));
  const [erPct, setErPct] = useState(String((row?.pf ?? DEFAULT_PF_SETTINGS).employerPct));
  const [ceiling, setCeiling] = useState(String((row?.pf ?? DEFAULT_PF_SETTINGS).wageCeiling));
  const [esiOn, setEsiOn] = useState((row?.esi ?? DEFAULT_ESI_SETTINGS).enabled);
  const [esiEr, setEsiEr] = useState(String((row?.esi ?? DEFAULT_ESI_SETTINGS).employerPct));
  const [esiEe, setEsiEe] = useState(String((row?.esi ?? DEFAULT_ESI_SETTINGS).employeePct));
  const [esiLimit, setEsiLimit] = useState(String((row?.esi ?? DEFAULT_ESI_SETTINGS).grossLimit));
  const [sample, setSample] = useState(row?.minCtcPaise ? String(Math.max(row.minCtcPaise / 100, 100000)) : '600000');

  const payload = useMemo(() => lines.map(toLine), [lines]);
  const problems = useMemo(() => validateSalaryTemplateLines(payload), [payload]);
  const minP = rupeesToPaise(minR);
  const maxP = rupeesToPaise(maxR);
  const rangeBad = minP != null && maxP != null && minP >= maxP;
  const blank = lines.some((l) => !l.label.trim() || !l.code);
  const pfProblems = [
    eePct === '' || Number(eePct) > 25 ? 'Employee PF % must be between 0 and 25' : '',
    erPct === '' || Number(erPct) > 25 ? 'Employer PF % must be between 0 and 25' : '',
    Number(ceiling) < 1000 || Number(ceiling) > 100000 ? 'PF wage ceiling must be between 1,000 and 1,00,000' : '',
  ].filter(Boolean);
  const esiProblems = esiOn
    ? [
        esiEr === '' || Number(esiEr) > 10 ? 'Employer ESI % must be between 0 and 10' : '',
        esiEe === '' || Number(esiEe) > 10 ? 'Employee ESI % must be between 0 and 10' : '',
        Number(esiLimit) < 1000 || Number(esiLimit) > 100000 ? 'ESI gross limit must be between 1,000 and 1,00,000' : '',
      ].filter(Boolean)
    : [];
  const esi = useMemo(() => ({ enabled: esiOn, employeePct: Number(esiEe) || 0, employerPct: Number(esiEr) || 0, grossLimit: Number(esiLimit) || 21000 }), [esiOn, esiEe, esiEr, esiLimit]);
  const pf = useMemo(() => ({ employeePct: Number(eePct) || 0, employerPct: Number(erPct) || 0, wageCeiling: Number(ceiling) || 0 }), [eePct, erPct, ceiling]);
  const ready = name.trim().length >= 2 && !blank && !problems.length && !rangeBad && !pfProblems.length && !esiProblems.length;

  // Live preview (debounced) of the monthly breakup for a sample CTC.
  const [debounced, setDebounced] = useState({ payload, sample, pf, esi });
  useEffect(() => {
    const t = setTimeout(() => setDebounced({ payload, sample, pf, esi }), 350);
    return () => clearTimeout(t);
  }, [payload, sample, pf, esi]);
  const samplePaise = Number(sample) * 100;
  const previewable = samplePaise > 0 && !blank && lines.length > 0;
  const preview = useQuery({
    queryKey: ['leavepay', 'template-preview', JSON.stringify(debounced.payload), debounced.sample, JSON.stringify(debounced.pf), JSON.stringify(debounced.esi)],
    queryFn: () => lpApi.previewTemplate({ ctcAnnualPaise: Number(debounced.sample) * 100, lines: debounced.payload, pfCeilingOpted: true, pf: debounced.pf, esi: debounced.esi }),
    enabled: previewable && !problems.length && !pfProblems.length && !esiProblems.length,
    placeholderData: (p) => p,
  });

  // The lowest CTC at which no component goes negative (from the preview); the range must start at or above it.
  const floor = !problems.length && !pfProblems.length && !esiProblems.length ? preview.data?.lowestCtcPaise ?? 0 : 0;
  const floorBad = floor > 0 && (minP ?? 0) < floor;
  const save = useAction(
    () => {
      const body: SalaryTemplateInput = { name: name.trim(), employmentTypes: types as SalaryTemplateInput['employmentTypes'], minCtcPaise: minP, maxCtcPaise: maxP, isDefault, active, pf, esi, lines: payload };
      return row ? lpApi.updateTemplate(row.id, body) : lpApi.createTemplate(body);
    },
    { success: row ? 'Structure saved' : 'Structure added', invalidate: [lpKeys.templates], onSuccess: onClose },
  );

  const setLine = (i: number, patch: Partial<EditorLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const rename = (i: number, label: string) =>
    setLines((ls) =>
      ls.map((l, j) => {
        if (j !== i) return l;
        if (l.locked) return { ...l, label };
        let code = slug(label);
        const taken = new Set(ls.filter((_, k) => k !== i).map((x) => x.code));
        for (let n = 2; code && taken.has(code); n++) code = `${slug(label).slice(0, 21)}_${n}`;
        return { ...l, label, code };
      }),
    );

  return (
    <Modal
      title={<RcDlgTitle icon="layers" sub="Earnings, company deductions, PF / ESI and a live monthly preview.">{row ? `Edit “${row.name}”` : 'Add salary structure'}</RcDlgTitle>}
      onClose={onClose}
      wide
      className={`${RC_DLG} hrf-dlg`}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!ready || floorBad || save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending ? 'Saving…' : 'Save structure'}</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="form-grid">
          <div className="field span-2">
            <label htmlFor="st-name">Structure name</label>
            <input id="st-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Executive (₹6L and above)" />
          </div>
          <div className="field">
            <label htmlFor="st-min">{uk ? 'Annual salary from' : 'CTC from'} ({currencySymbol()} per year, optional)</label>
            <input id="st-min" className="input" inputMode="numeric" value={minR} onChange={(e) => setMinR(digits(e.target.value))} placeholder="0" />
          </div>
          <div className="field">
            <label htmlFor="st-max">{uk ? 'Annual salary up to' : 'CTC up to'}, not including ({currencySymbol()} per year, optional)</label>
            <input id="st-max" className="input" inputMode="numeric" value={maxR} onChange={(e) => setMaxR(digits(e.target.value))} placeholder="no upper limit" aria-invalid={rangeBad || undefined} />
            {rangeBad && <div className="field-error">The upper CTC must be higher than the lower CTC</div>}
          </div>
          {!rangeBad && (minP != null || maxP != null) && (
            <div className="faint span-2" style={{ fontSize: 12.5 }}>
              Applies to a CTC {minP != null && maxP != null ? `from ${formatINR(minP)} to ${formatINR(maxP - 100)}` : minP != null ? `of ${formatINR(minP)} and above` : `up to ${formatINR(maxP! - 100)}`}
              {maxP != null && <> — a CTC of exactly {formatINR(maxP)} falls to the next structure.</>}
            </div>
          )}
          {floorBad && (
            <div className="field-error span-2">
              This structure only works from an annual CTC of about {formatINR(floor)}: below that the balancing component would go negative. Raise “CTC from” to at least {formatINR(floor)}, or reduce the fixed amounts.
            </div>
          )}
          <div className="field span-2">
            <label>Employee types (none selected = all)</label>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {EMP_TYPES.map((t) => (
                <button key={t} type="button" className={`btn btn-sm ${types.includes(t) ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTypes((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))}>
                  {EMPLOYMENT_TYPE_LABEL[t]}
                </button>
              ))}
            </div>
          </div>
          <label className="radio span-2">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            <span className="dot" style={{ borderRadius: 3 }} />
            Default structure — used when no CTC range matches
          </label>
          {row && (
            <label className="radio span-2">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              <span className="dot" style={{ borderRadius: 3 }} />
              Active
            </label>
          )}
          {row && <PayslipLayoutPicker structureId={row.id} />}
        </div>

        <div className="stack" style={{ gap: 8 }}>
          <div className="kicker hrf-kicker">Components</div>
          <div className="faint" style={{ fontSize: 12.5 }}>
            Earnings add up to the monthly gross. Company deductions are taken from pay after PF, ESI and tax. Keep exactly one “Balance” earning so the parts add up.
          </div>
          {lines.map((l, i) => (
            <div key={i} className={`st-line hrf-line ${l.kind === 'DEDUCTION' ? 'ded' : 'earn'}`}>
              <input className="input" aria-label="Component name" value={l.label} maxLength={40} onChange={(e) => rename(i, e.target.value)} placeholder="Component name" />
              <select className="input" aria-label="Type" value={l.kind} onChange={(e) => {
                const kind = e.target.value as EditorLine['kind'];
                const allowed = methodsFor({ kind, code: l.code });
                setLine(i, { kind, ...(allowed.includes(l.calc) ? {} : { calc: allowed[0]!, base: allowed[0] === 'PERCENT_OF_COMPONENT' ? 'BASIC' : '' }) });
              }}>
                <option value="EARNING">Earning</option>
                <option value="DEDUCTION">Deduction</option>
              </select>
              <select className="input" aria-label="Method" value={l.calc} onChange={(e) => setLine(i, { calc: e.target.value as EditorLine['calc'], base: e.target.value === 'PERCENT_OF_COMPONENT' ? 'BASIC' : '' })}>
                {methodsFor(l).map((k) => <option key={k} value={k}>{SALARY_CALC_LABELS[k]}</option>)}
              </select>
              {l.calc === 'BALANCING' ? (
                <span className="faint" style={{ fontSize: 12 }}>the rest</span>
              ) : (
                <input className="input" aria-label={l.calc === 'FIXED' ? 'Amount in rupees' : 'Percentage'} inputMode="decimal" value={l.value} onChange={(e) => setLine(i, { value: l.calc === 'FIXED' ? digits(e.target.value) : pct(e.target.value) })} placeholder={l.calc === 'FIXED' ? '₹ / month' : '%'} />
              )}
              {l.calc === 'PERCENT_OF_COMPONENT' ? <span className="faint" style={{ fontSize: 12 }}>of Basic</span> : l.calc === 'PERCENT_OF_GROSS' ? <span className="faint" style={{ fontSize: 12 }}>of gross</span> : <span />}
              <button className="btn btn-ghost btn-sm" aria-label={`Remove ${l.label || 'component'}`} title="Remove" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={l.code === 'BASIC'}>✕</button>
            </div>
          ))}
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setLines((ls) => [...ls, { code: '', locked: false, label: '', kind: 'EARNING', calc: 'FIXED', value: '', base: '' }])}>+ Add earning</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setLines((ls) => [...ls, { code: '', locked: false, label: '', kind: 'DEDUCTION', calc: 'PERCENT_OF_GROSS', value: '', base: '' }])}>+ Add company deduction</button>
          </div>
          {problems.map((p) => <div key={p} className="field-error">{p}</div>)}
        </div>

        {uk ? (
          <div className="faint" style={{ fontSize: 12.5 }}>
            UK structures hold earnings only. PAYE tax, National Insurance, student loans and workplace pension are worked out in each pay run from the employee&apos;s tax code, NI category and pension settings (Pay &amp; PAYE details).
          </div>
        ) : (
        <>
        <div className="stack" style={{ gap: 8 }}>
          <div className="kicker hrf-kicker">Provident fund (PF)</div>
          <div className="faint" style={{ fontSize: 12.5 }}>
            PF is added automatically from Basic using these rates. Defaults are the statutory 12% + 12% on a ₹15,000 wage ceiling. To switch PF off for one employee, untick <b>PF applicable</b> in that employee&apos;s salary screen.
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="pf-er">Employer contribution (% of Basic)</label>
              <input id="pf-er" className="input" inputMode="decimal" value={erPct} onChange={(e) => setErPct(pct(e.target.value))} aria-invalid={Number(erPct) > 25 || erPct === '' || undefined} />
            </div>
            <div className="field">
              <label htmlFor="pf-ee">Employee contribution (% of Basic)</label>
              <input id="pf-ee" className="input" inputMode="decimal" value={eePct} onChange={(e) => setEePct(pct(e.target.value))} aria-invalid={Number(eePct) > 25 || eePct === '' || undefined} />
            </div>
            <div className="field span-2">
              <label htmlFor="pf-ceil">Monthly wage ceiling (₹) — PF is calculated on Basic up to this amount</label>
              <input id="pf-ceil" className="input" inputMode="numeric" value={ceiling} onChange={(e) => setCeiling(digits(e.target.value))} />
            </div>
          </div>
          {pfProblems.map((p) => <div key={p} className="field-error">{p}</div>)}
        </div>

        <div className="stack" style={{ gap: 8 }}>
          <div className="kicker hrf-kicker">Employees' State Insurance (ESI)</div>
          <div className="faint" style={{ fontSize: 12.5 }}>
            ESI is added automatically when the monthly gross is at or below the limit below (employer share is part of the CTC; the employee share is deducted in payroll). Defaults are the statutory 3.25% + 0.75% up to ₹21,000. To override it for one employee, set <b>ESI</b> to Always on or Off in that employee&apos;s salary screen.
          </div>
          <label className="radio">
            <input type="checkbox" checked={esiOn} onChange={(e) => setEsiOn(e.target.checked)} />
            <span className="dot" style={{ borderRadius: 3 }} />
            Apply ESI under this structure
          </label>
          {esiOn && (
            <div className="form-grid">
              <div className="field">
                <label htmlFor="esi-er">Employer contribution (% of gross)</label>
                <input id="esi-er" className="input" inputMode="decimal" value={esiEr} onChange={(e) => setEsiEr(pct(e.target.value))} aria-invalid={Number(esiEr) > 10 || esiEr === '' || undefined} />
              </div>
              <div className="field">
                <label htmlFor="esi-ee">Employee contribution (% of gross)</label>
                <input id="esi-ee" className="input" inputMode="decimal" value={esiEe} onChange={(e) => setEsiEe(pct(e.target.value))} aria-invalid={Number(esiEe) > 10 || esiEe === '' || undefined} />
              </div>
              <div className="field span-2">
                <label htmlFor="esi-limit">Monthly gross limit (₹) — ESI applies when gross is at or below this</label>
                <input id="esi-limit" className="input" inputMode="numeric" value={esiLimit} onChange={(e) => setEsiLimit(digits(e.target.value))} />
              </div>
            </div>
          )}
          {esiProblems.map((p) => <div key={p} className="field-error">{p}</div>)}
        </div>
        </>
        )}

        <div className="stack" style={{ gap: 8 }}>
          <div className="row-between">
            <div className="kicker hrf-kicker">Preview</div>
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <label htmlFor="st-sample" className="faint" style={{ fontSize: 12.5 }}>{uk ? 'For an annual salary of' : 'For an annual CTC of'} {currencySymbol()}</label>
              <input id="st-sample" className="input" style={{ width: 130 }} inputMode="numeric" value={sample} onChange={(e) => setSample(digits(e.target.value))} />
            </div>
          </div>
          {preview.data && !problems.length ? (
            <table className="lp-lines hrf-preview">
              <thead>
                <tr><td className="faint">Component</td><td className="num faint">Monthly</td><td className="num faint">Annual</td></tr>
              </thead>
              <tbody>
                {preview.data.rows.filter((r) => r.kind !== 'DEDUCTION').map((r) => (
                  <tr key={r.code} className={r.code === 'CTC' ? 'total' : undefined}><td>{r.label}</td><td className="num">{formatINR(r.monthlyPaise)}</td><td className="num">{formatINR(r.annualPaise)}</td></tr>
                ))}
                {preview.data.rows.some((r) => r.kind === 'DEDUCTION') && <tr className="sect"><td colSpan={3} className="faint" style={{ paddingTop: 10 }}>Company deductions (taken from pay)</td></tr>}
                {preview.data.rows.filter((r) => r.kind === 'DEDUCTION').map((r) => (
                  <tr key={r.code} className="ded"><td>− {r.label}</td><td className="num">{formatINR(r.monthlyPaise)}</td><td className="num">{formatINR(r.annualPaise)}</td></tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="faint" style={{ fontSize: 12.5 }}>{problems.length ? 'Fix the issues above to see the preview.' : 'Enter an annual CTC to see the monthly breakup.'}</div>
          )}
          {preview.data?.warnings.filter((w) => !problems.includes(w)).map((w) => <div key={w} className="field-hint">{w}</div>)}
        </div>
      </div>
    </Modal>
  );
}
