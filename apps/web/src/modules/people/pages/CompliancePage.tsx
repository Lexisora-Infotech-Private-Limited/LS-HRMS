import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type ComplianceItem, type ComplianceSeverity } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { Icon, type IconName } from '@/components/icons';
import { ErrorBlock, Loading } from '@/components/ui';
import { lifecycleApi, lifecycleKeys } from '../lifecycle-api';
import { RcEmpty, RcFigure, RcHero, RcSeg, type RcTone } from '../recruit-ui';
import '../people.css';
import '../compliance.css';

const SEV: Record<ComplianceSeverity, { label: string; tone: RcTone; icon: IconName }> = {
  overdue: { label: 'Overdue', tone: 'red', icon: 'alert' },
  due: { label: 'Due soon', tone: 'amber', icon: 'clock' },
  ok: { label: 'OK', tone: 'green', icon: 'checkCircle' },
};

/** Icon for an area, matched on its name (areas come from every module's compliance registry). */
const AREA_ICONS: [RegExp, IconName][] = [
  [/right to work|rtw|visa/i, 'shield'],
  [/payroll|hmrc|fps|paye|salary/i, 'wallet'],
  [/tax|gst|tds|vat|pf|esi|filing|return/i, 'receipt'],
  [/probation/i, 'hourglass'],
  [/contract/i, 'fileText'],
  [/document|vault|id/i, 'folder'],
  [/polic/i, 'book'],
  [/train|learn|course/i, 'graduation'],
  [/exit|resign/i, 'logout'],
  [/attendance|shift|overtime|workforce/i, 'calendarCheck'],
  [/workplace|facility|asset/i, 'building'],
];
const areaIcon = (area: string): IconName => AREA_ICONS.find(([re]) => re.test(area))?.[1] ?? 'layers';

type Sev = 'all' | ComplianceSeverity;

/**
 * Compliance centre: everything that has lapsed or falls due soon, from every area the person
 * can see. UK: right to work, HMRC FPS uploads, VAT / PAYE deadlines; India: GST / TDS / PF
 * deadlines; both: probation, contracts, document expiry, policies, training, exits.
 */
export default function CompliancePage() {
  const nav = useNavigate();
  const can = useCan();
  const [settings, setSettings] = useState(false);
  const [sev, setSev] = useState<Sev>('all');
  const [area, setArea] = useState('all');
  const q = useQuery({ queryKey: lifecycleKeys.compliance, queryFn: lifecycleApi.compliance, refetchInterval: 5 * 60_000 });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const o = q.data;
  const areas = [...new Set(o.items.map((i) => i.area))];
  const bySev = sev === 'all' ? o.items : o.items.filter((i) => i.severity === sev);
  const shown = area === 'all' ? bySev : bySev.filter((i) => i.area === area);
  const toggle = (s: ComplianceSeverity) => setSev((cur) => (cur === s ? 'all' : s));

  return (
    <div data-screen-label="Compliance centre" className="stack rc-page em-page cp-page" style={{ gap: 18 }}>
      <RcHero
        icon="shield"
        title="Compliance centre"
        sub="What has lapsed or falls due soon, across people, payroll and tax. Daily reminders go to the people responsible."
        actions={
          can('employees.manage') && (
            <button className="btn rc-btn-ghost" onClick={() => setSettings(true)}>
              <Icon name="settings" size={16} />
              Probation & expiry settings
            </button>
          )
        }
        aside={
          <div className="rc-figs">
            <RcFigure value={o.overdue} label="Overdue · act now" icon="alert" tone="red" on={sev === 'overdue'} onClick={() => toggle('overdue')} />
            <RcFigure value={o.due} label="Due soon" icon="clock" tone="amber" on={sev === 'due'} onClick={() => toggle('due')} />
            <RcFigure value={areas.length || '—'} label="Areas with items" icon="layers" tone="blue" />
          </div>
        }
      />

      {o.items.length === 0 ? (
        <RcEmpty icon="checkCircle" title="All clear">Nothing is overdue or due soon in the areas you can see.</RcEmpty>
      ) : (
        <>
          <div className="rc-toolbar cp-toolbar">
            <RcSeg<string>
              label="Area"
              value={area}
              onChange={setArea}
              options={[{ value: 'all', label: 'All areas', count: bySev.length }, ...areas.map((a) => ({ value: a, label: a, icon: areaIcon(a), count: bySev.filter((i) => i.area === a).length }))]}
            />
            {sev !== 'all' && (
              <button className="cp-filter" onClick={() => setSev('all')}>
                {SEV[sev].label} only
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
          {shown.length === 0 ? (
            <RcEmpty icon="checkCircle" title="Nothing here">No {sev === 'all' ? '' : `${SEV[sev].label.toLowerCase()} `}items in this area.</RcEmpty>
          ) : (
            <div className="cp-list">
              {shown.map((i) => (
                <ItemRow key={i.key} i={i} onOpen={() => nav(i.link)} />
              ))}
            </div>
          )}
        </>
      )}
      <div className="cp-foot">
        <Icon name="refresh" size={13} />
        <span>Updated {formatDate(o.generatedAt)}. Lexisora does not file returns or submit to HMRC for you; mark returns as filed once you have submitted them.</span>
      </div>
      {settings && <SettingsModal onClose={() => setSettings(false)} />}
    </div>
  );
}

function ItemRow({ i, onOpen }: { i: ComplianceItem; onOpen: () => void }) {
  const s = SEV[i.severity];
  return (
    <article className={`cp-item t-${s.tone}`}>
      <span className="cp-item-ic" aria-hidden="true"><Icon name={areaIcon(i.area)} size={18} /></span>
      <div className="cp-item-text">
        <div className="cp-item-meta">
          <span className="cp-sev"><Icon name={s.icon} size={12} />{s.label}</span>
          <span className="cp-area">{i.area}</span>
          {i.dueDate && (
            <span className="cp-date">
              <Icon name="calendar" size={12} />
              {i.severity === 'overdue' ? 'Since' : 'From'} {formatDate(i.dueDate)}
            </span>
          )}
        </div>
        <div className="cp-item-title">{i.title}</div>
        {i.detail && <div className="cp-item-detail">{i.detail}</div>}
      </div>
      <button className="btn btn-secondary btn-sm cp-open" onClick={onOpen}>
        Open
        <Icon name="arrowRight" size={14} />
      </button>
    </article>
  );
}

function SettingsModal({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: lifecycleKeys.settings, queryFn: lifecycleApi.settings });
  const save = useAction((b: { probationMonths: number; expiryWarningDays: number }) => lifecycleApi.saveSettings(b), { success: 'Settings saved', invalidate: [lifecycleKeys.settings, lifecycleKeys.compliance], onSuccess: onClose });
  if (q.isLoading || !q.data) return null;
  return (
    <FormModal
      title="Probation & expiry settings"
      intro={<span className="faint" style={{ fontSize: 12.5 }}>Company policy. The probation length applies to people added from now on; existing employees keep their dates (set them with Edit on the profile).</span>}
      fields={[
        { name: 'probationMonths', label: 'Probation for new joiners (months)', type: 'number', required: true, hint: '0 = no probation. Interns never have probation.' },
        { name: 'expiryWarningDays', label: 'Warn before a contract or document expires (days)', type: 'number', required: true },
      ]}
      initial={q.data}
      submitLabel="Save"
      onClose={onClose}
      onSubmit={(v) => save.mutateAsync({ probationMonths: Number(v.probationMonths), expiryWarningDays: Number(v.expiryWarningDays) })}
    />
  );
}
