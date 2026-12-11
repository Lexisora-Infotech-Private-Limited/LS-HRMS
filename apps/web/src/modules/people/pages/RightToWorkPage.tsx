import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  RTW_DOCUMENT_TYPES,
  RTW_METHOD_HELP,
  RTW_METHOD_LABELS,
  RTW_METHODS,
  RTW_RESULT_LABELS,
  RTW_RESULTS,
  formatDate,
  normaliseShareCode,
  type RtwCheckDto,
  type RtwMethod,
  type RtwPersonRow,
  type RtwResult,
  type RtwStatus,
} from '@lexisora/shared';
import { fileUrl, uploadFile } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useToast } from '@/lib/toast';
import { useQueryClient } from '@tanstack/react-query';
import { FileDrop } from '@/components/form';
import { DataTable, type Column } from '@/components/table';
import { ErrorBlock, Loading, Modal, Pills } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { peopleApi, peopleKeys } from '../api';
import { todayKey } from '../components';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty, RcFigure, RcHero, RcSeg, type RcTone } from '../recruit-ui';
import '../people.css';
import '../compliance.css';

type Filter = 'all' | 'due' | 'missing' | 'checked';

export function rtwTone(s: RtwStatus): RcTone {
  if (s === 'EXPIRED' || s === 'NO_RIGHT') return 'red';
  if (s === 'MISSING') return 'slate';
  if (s === 'FOLLOW_UP_DUE') return 'amber';
  return 'green';
}

/** Status pill in the person's tone; a "!" marks a check that carries warnings. */
function RtwChip({ status, label, warnings }: { status: RtwStatus; label: string; warnings?: string[] }) {
  return (
    <span className={`rt-chip t-${rtwTone(status)}`} title={warnings?.join(' ') || undefined}>
      <i aria-hidden="true" />
      {label}
      {!!warnings?.length && <Icon name="alert" size={12} />}
    </span>
  );
}

const METHOD_ICON: Record<RtwMethod, IconName> = { SHARE_CODE: 'key', IDSP: 'shield', MANUAL: 'fileText' };

const inFilter = (r: RtwPersonRow, f: Filter) =>
  f === 'all' ? true : f === 'due' ? r.status === 'FOLLOW_UP_DUE' || r.status === 'EXPIRED' : f === 'missing' ? r.status === 'MISSING' || r.status === 'NO_RIGHT' : r.status === 'CURRENT';

/** UK right to work checks: who has been checked, how, and when the next check is due. */
export default function RightToWorkPage() {
  const me = useMe();
  const [sp] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('all');
  const [recording, setRecording] = useState<{ employeeId?: string } | null>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(sp.get('employee'));
  const q = useQuery({ queryKey: peopleKeys.rtw, queryFn: peopleApi.rtwList, enabled: me.region === 'GB' });

  if (me.region !== 'GB') {
    return (
      <div data-screen-label="Right to work" className="stack rc-page em-page" style={{ gap: 18 }}>
        <RcHero icon="shield" title="Right to work" sub="UK right to work checks: who has been checked, how, and when the next check is due." />
        <RcEmpty icon="globe" title="Only for UK workspaces">Right to work checks are for companies set up in the United Kingdom.</RcEmpty>
      </div>
    );
  }

  const c = q.data?.counts;
  const items = q.data?.items ?? [];
  const rows = items.filter((r) => inFilter(r, filter));
  const cols: Column<RtwPersonRow>[] = [
    {
      key: 'p',
      header: 'Person',
      render: (r) => (
        <span className="em-person">
          <RcAvatar name={r.name} size={36} />
          <span className="em-person-text">
            <b>{r.name}</b>
            <small>{r.empCode}{r.employeeStatus === 'ONBOARDING' && r.joiningDate ? ` · starts ${formatDate(r.joiningDate)}` : ''}</small>
          </span>
        </span>
      ),
    },
    { key: 'm', header: 'How checked', render: (r) => (r.check ? <div><div>{r.check.methodLabel}</div><div className="pp-sub">{formatDate(r.check.checkedOn)}</div></div> : <span className="faint">—</span>) },
    { key: 'd', header: 'Document', render: (r) => (r.check ? <div><div>{r.check.documentType}</div>{r.check.shareCode && <div className="pp-sub tnum">{r.check.shareCode}</div>}</div> : '—') },
    {
      key: 'r',
      header: 'Permission',
      render: (r) =>
        r.check ? (
          <div>
            <div>{r.check.result === 'TIME_LIMITED' && r.check.permissionExpiresOn ? `Until ${formatDate(r.check.permissionExpiresOn)}` : r.check.resultLabel}</div>
            {r.check.sponsored && <div className="pp-sub">Sponsored worker</div>}
          </div>
        ) : (
          '—'
        ),
    },
    {
      key: 'f',
      header: 'Re-check by',
      render: (r) =>
        r.check?.followUpOn ? (
          <div>
            <div>{formatDate(r.check.followUpOn)}</div>
            {r.daysToFollowUp !== null && <div className="pp-sub">{r.daysToFollowUp < 0 ? `${-r.daysToFollowUp} days overdue` : r.daysToFollowUp === 0 ? 'Today' : `In ${r.daysToFollowUp} days`}</div>}
          </div>
        ) : (
          <span className="faint">{r.check ? 'Not needed' : '—'}</span>
        ),
    },
    {
      key: 's',
      header: 'Status',
      render: (r) => (
        <span className="row" style={{ gap: 6, justifyContent: 'space-between' }} onClick={(e) => e.stopPropagation()}>
          <RtwChip status={r.status} label={r.statusLabel} warnings={r.check?.warnings} />
          <button className="btn btn-ghost btn-sm" onClick={() => setRecording({ employeeId: r.employeeId })}><Icon name={r.check ? 'refresh' : 'plus'} size={14} />{r.check ? 'Re-check' : 'Record'}</button>
        </span>
      ),
    },
  ];

  return (
    <div data-screen-label="Right to work" className="stack rc-page em-page" style={{ gap: 18 }}>
      <RcHero
        icon="shield"
        title="Right to work"
        sub="Check every worker's right to work in the UK before they start, keep the evidence, and re-check time-limited permission before it ends."
        actions={
          <button className="btn rc-btn-glow" onClick={() => setRecording({})}>
            <Icon name="plus" size={16} />
            Record a check
          </button>
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={c ? c.checked : '—'} label={c ? `Checked of ${c.total}` : 'Checked'} icon="checkCircle" tone="green" on={filter === 'checked'} onClick={() => setFilter(filter === 'checked' ? 'all' : 'checked')} />
            <RcFigure value={c ? c.followUpDue + c.expired : '—'} label={c?.expired ? `Re-check due · ${c.expired} expired` : 'Re-check due'} icon="hourglass" tone="amber" on={filter === 'due'} onClick={() => setFilter(filter === 'due' ? 'all' : 'due')} />
            <RcFigure value={c ? c.missing : '—'} label="Not checked" icon="alert" tone="red" on={filter === 'missing'} onClick={() => setFilter(filter === 'missing' ? 'all' : 'missing')} />
            <RcFigure value={c ? c.sponsored : '—'} label="Sponsored" icon="idCard" tone="violet" />
          </div>
        }
      />
      <section className="rt-guide" aria-label="How to check">
        <div className="rt-guide-k"><Icon name="book" size={13} />Three ways to check</div>
        <div className="rt-methods">
          {RTW_METHODS.map((m, i) => (
            <article key={m} className="rt-method">
              <span className="rt-method-ic" aria-hidden="true"><Icon name={METHOD_ICON[m]} size={18} /></span>
              <div>
                <b><span className="rt-method-n tnum">{i + 1}</span>{RTW_METHOD_LABELS[m]}</b>
                <p>{RTW_METHOD_HELP[m]}</p>
              </div>
            </article>
          ))}
        </div>
      </section>
      <div className="rc-toolbar">
        <RcSeg<Filter>
          label="Right to work filter"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All', icon: 'users', count: items.length },
            { value: 'due', label: 'Due soon', icon: 'hourglass', count: items.filter((r) => inFilter(r, 'due')).length },
            { value: 'missing', label: 'Missing', icon: 'alert', count: items.filter((r) => inFilter(r, 'missing')).length },
            { value: 'checked', label: 'Checked', icon: 'checkCircle', count: items.filter((r) => inFilter(r, 'checked')).length },
          ]}
        />
      </div>
      {q.error ? (
        <ErrorBlock error={q.error} retry={() => void q.refetch()} />
      ) : q.data && rows.length === 0 ? (
        <RcEmpty icon="shield" title="Nobody here.">Current staff and joiners show up automatically.</RcEmpty>
      ) : (
        <div className="rc-table em-table">
          <DataTable columns={cols} rows={q.data ? rows : undefined} loading={q.isLoading} rowKey={(r) => r.employeeId} onRowClick={(r) => setHistoryFor(r.employeeId)} mobileCards empty="Nobody here. Current staff and joiners show up automatically." />
        </div>
      )}
      {recording && <RecordCheckModal people={items} employeeId={recording.employeeId} onClose={() => setRecording(null)} />}
      {historyFor && <HistoryModal employeeId={historyFor} onClose={() => setHistoryFor(null)} onRecord={() => setRecording({ employeeId: historyFor })} />}
    </div>
  );
}

function RecordCheckModal({ people, employeeId, onClose }: { people: RtwPersonRow[]; employeeId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, toastError } = useToast();
  const [v, setV] = useState({
    employeeId: employeeId ?? '',
    method: 'SHARE_CODE' as RtwMethod,
    documentType: 'eVisa',
    shareCode: '',
    result: 'TIME_LIMITED' as RtwResult,
    permissionExpiresOn: '',
    followUpOn: '',
    checkedOn: todayKey(),
    sponsored: false,
    notes: '',
  });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((s) => ({ ...s, [k]: x }));
  const person = people.find((p) => p.employeeId === v.employeeId);
  const code = normaliseShareCode(v.shareCode);
  const codeBad = v.method === 'SHARE_CODE' && v.shareCode.length > 0 && !/^[A-Z0-9]{9}$/.test(code);
  const late = !!person?.joiningDate && v.checkedOn > person.joiningDate;
  const ready = v.employeeId && v.documentType.trim().length >= 2 && v.checkedOn && (v.method !== 'SHARE_CODE' || (code.length === 9 && !codeBad)) && (v.result !== 'TIME_LIMITED' || v.permissionExpiresOn);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const evidenceFileId = file ? (await uploadFile(file, 'rtw')).id : null;
      await peopleApi.rtwCreate({
        employeeId: v.employeeId,
        method: v.method,
        documentType: v.documentType,
        shareCode: v.method === 'SHARE_CODE' ? code : null,
        result: v.result,
        permissionExpiresOn: v.result === 'TIME_LIMITED' ? v.permissionExpiresOn : null,
        followUpOn: v.result === 'NO_RIGHT' ? null : v.followUpOn || null,
        checkedOn: v.checkedOn,
        sponsored: v.sponsored,
        evidenceFileId,
        notes: v.notes || null,
      });
      void qc.invalidateQueries({ queryKey: peopleKeys.rtw });
      toast('Right to work check recorded');
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      toastError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      className={RC_DLG}
      title={<RcDlgTitle icon="shield" sub="Keep the evidence; time-limited permission gets a re-check date">Record a right to work check</RcDlgTitle>}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save check'}</button>
        </>
      }
    >
      <div className="form-grid">
        <div className="field span-2">
          <label htmlFor="rtw-p">Person</label>
          <select id="rtw-p" className="input" value={v.employeeId} onChange={(e) => set('employeeId', e.target.value)} disabled={!!employeeId}>
            <option value="">Pick a person</option>
            {people.map((p) => <option key={p.employeeId} value={p.employeeId}>{p.name} · {p.empCode}</option>)}
          </select>
        </div>
        <div className="field span-2">
          <label>How was it checked?</label>
          <Pills<RtwMethod>
            value={v.method}
            onChange={(m) => setV((s) => ({ ...s, method: m, documentType: m === 'SHARE_CODE' ? 'eVisa' : 'British passport', result: m === 'SHARE_CODE' ? s.result : 'UNLIMITED' }))}
            options={RTW_METHODS.map((m) => ({ value: m, label: RTW_METHOD_LABELS[m] }))}
          />
          <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{RTW_METHOD_HELP[v.method]}</div>
        </div>
        <div className="field">
          <label htmlFor="rtw-d">Document type</label>
          <select id="rtw-d" className="input" value={v.documentType} onChange={(e) => set('documentType', e.target.value)}>
            {RTW_DOCUMENT_TYPES.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        {v.method === 'SHARE_CODE' ? (
          <div className="field">
            <label htmlFor="rtw-c">Share code</label>
            <input id="rtw-c" className="input tnum" placeholder="W4K 7RT 2PQ" maxLength={11} value={v.shareCode} onChange={(e) => set('shareCode', e.target.value.toUpperCase())} aria-invalid={codeBad || undefined} />
            {codeBad && <div className="field-error">A share code is 9 letters or numbers</div>}
          </div>
        ) : (
          <div className="field">
            <label htmlFor="rtw-on2">Checked on</label>
            <input id="rtw-on2" type="date" className="input" value={v.checkedOn} max={todayKey()} onChange={(e) => set('checkedOn', e.target.value)} />
          </div>
        )}
        <div className="field">
          <label htmlFor="rtw-r">Result</label>
          <select id="rtw-r" className="input" value={v.result} onChange={(e) => set('result', e.target.value as RtwResult)}>
            {RTW_RESULTS.map((r) => <option key={r} value={r}>{RTW_RESULT_LABELS[r]}</option>)}
          </select>
        </div>
        {v.method === 'SHARE_CODE' && (
          <div className="field">
            <label htmlFor="rtw-on">Checked on</label>
            <input id="rtw-on" type="date" className="input" value={v.checkedOn} max={todayKey()} onChange={(e) => set('checkedOn', e.target.value)} />
          </div>
        )}
        {v.result === 'TIME_LIMITED' && (
          <div className="field">
            <label htmlFor="rtw-x">Permission ends on</label>
            <input id="rtw-x" type="date" className="input" value={v.permissionExpiresOn} min={v.checkedOn} onChange={(e) => set('permissionExpiresOn', e.target.value)} />
          </div>
        )}
        {v.result !== 'NO_RIGHT' && (
          <div className="field">
            <label htmlFor="rtw-f">Re-check by (optional)</label>
            <input id="rtw-f" type="date" className="input" value={v.followUpOn} min={v.checkedOn} onChange={(e) => set('followUpOn', e.target.value)} />
            <div className="faint" style={{ fontSize: 11.5 }}>{v.result === 'TIME_LIMITED' ? 'Defaults to the day the permission ends.' : 'Unlimited right: no re-check is needed.'}</div>
          </div>
        )}
        <div className="field span-2">
          <label className="radio"><input type="checkbox" checked={v.sponsored} onChange={(e) => set('sponsored', e.target.checked)} /><span className="dot" style={{ borderRadius: 3 }} />Sponsored worker (e.g. Skilled Worker visa)</label>
        </div>
        <div className="field span-2">
          <label>Evidence (GOV.UK profile page, IDSP report or dated copy of the document)</label>
          <FileDrop file={file} onFile={setFile} accept=".pdf,image/*" label="Drop evidence or browse" />
        </div>
        <div className="field span-2">
          <label htmlFor="rtw-n">Notes (optional)</label>
          <textarea id="rtw-n" className="input" value={v.notes} onChange={(e) => set('notes', e.target.value)} />
        </div>
      </div>
      {late && <div className="note pp-err" style={{ fontSize: 12.5, marginTop: 10 }}>{person!.name} started on {formatDate(person!.joiningDate!)}. Checks must be done on or before the first day of work, otherwise you have no statutory excuse.</div>}
      {v.result === 'NO_RIGHT' && <div className="note pp-err" style={{ fontSize: 12.5, marginTop: 10 }}>This person has no right to work in the UK. Do not employ them; stop their work now.</div>}
      {err && <div className="field-error" role="alert" style={{ marginTop: 8 }}>{err}</div>}
    </Modal>
  );
}

function HistoryModal({ employeeId, onClose, onRecord }: { employeeId: string; onClose: () => void; onRecord: () => void }) {
  const q = useQuery({ queryKey: peopleKeys.rtwHistory(employeeId), queryFn: () => peopleApi.rtwHistory(employeeId) });
  const h = q.data;
  return (
    <Modal
      className={RC_DLG}
      title={<RcDlgTitle icon="history" sub={h ? h.empCode : undefined}>{h ? `${h.name} · right to work` : 'Right to work history'}</RcDlgTitle>}
      wide
      onClose={onClose}
      actions={
        <>
          <button className="btn btn-secondary" onClick={() => { onClose(); onRecord(); }}>Record a check</button>
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </>
      }
    >
      {!h ? (
        q.error ? <ErrorBlock error={q.error} /> : <Loading />
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <div className="row" style={{ gap: 8 }}>
            <RtwChip status={h.status} label={h.statusLabel} />
            {h.joiningDate && <span className="rt-chip t-slate"><Icon name="calendar" size={12} />Started {formatDate(h.joiningDate)}</span>}
          </div>
          {h.checks.length === 0 ? (
            <RcEmpty icon="shield" title="No checks recorded yet.">Record a check before this person's first day of work.</RcEmpty>
          ) : (
            h.checks.map((c) => <CheckCard key={c.id} c={c} />)
          )}
        </div>
      )}
    </Modal>
  );
}

function CheckCard({ c }: { c: RtwCheckDto }) {
  const tone: RcTone = c.supersededAt ? 'slate' : c.result === 'NO_RIGHT' ? 'red' : 'green';
  return (
    <article className={`rt-check t-${tone}${c.supersededAt ? ' old' : ''}`}>
      <header className="rt-check-h">
        <span className="rt-method-ic" aria-hidden="true"><Icon name={METHOD_ICON[c.method] ?? 'shield'} size={17} /></span>
        <div className="rt-check-t">
          <b>{c.methodLabel}</b>
          <small>Checked {formatDate(c.checkedOn)}{c.checkedBy ? ` by ${c.checkedBy}` : ''}</small>
        </div>
        <span className={`rt-chip t-${tone}`}><i aria-hidden="true" />{c.supersededAt ? 'Replaced' : 'Current'}</span>
      </header>
      <dl className="rt-kv">
        <div><dt>Document</dt><dd>{c.documentType}</dd></div>
        {c.shareCode && <div><dt>Share code</dt><dd className="tnum">{c.shareCode}</dd></div>}
        <div><dt>Result</dt><dd>{c.resultLabel}{c.permissionExpiresOn ? ` · until ${formatDate(c.permissionExpiresOn)}` : ''}</dd></div>
        <div><dt>Re-check by</dt><dd>{c.followUpOn ? formatDate(c.followUpOn) : '—'}</dd></div>
        <div><dt>Sponsored</dt><dd>{c.sponsored ? 'Yes' : 'No'}</dd></div>
        <div>
          <dt>Evidence</dt>
          <dd>{c.evidenceFileId ? <a className="rt-evidence" href={fileUrl(c.evidenceFileId)} target="_blank" rel="noreferrer"><Icon name="fileText" size={13} />Open evidence</a> : 'None attached'}</dd>
        </div>
        {c.notes && <div className="wide"><dt>Notes</dt><dd>{c.notes}</dd></div>}
      </dl>
      {c.warnings.map((w) => <div key={w} className="rt-warn"><Icon name="alert" size={14} />{w}</div>)}
    </article>
  );
}
