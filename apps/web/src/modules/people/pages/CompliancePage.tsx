import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatDate, type ComplianceItem, type ComplianceSeverity } from '@lexisora/shared';
import { useCan } from '@/lib/auth';
import { useAction } from '@/lib/query';
import { FormModal } from '@/components/form';
import { ErrorBlock, Kpis, Loading, PageHeader, Tag, type Tone } from '@/components/ui';
import { lifecycleApi, lifecycleKeys } from '../lifecycle-api';

const TONE: Record<ComplianceSeverity, Tone> = { overdue: 'danger', due: 'accent', ok: 'neutral' };
const LABEL: Record<ComplianceSeverity, string> = { overdue: 'Overdue', due: 'Due soon', ok: 'OK' };

/**
 * Compliance centre: everything that has lapsed or falls due soon, from every area the person
 * can see. UK: right to work, HMRC FPS uploads, VAT / PAYE deadlines; India: GST / TDS / PF
 * deadlines; both: probation, contracts, document expiry, policies, training, exits.
 */
export default function CompliancePage() {
  const nav = useNavigate();
  const can = useCan();
  const [settings, setSettings] = useState(false);
  const q = useQuery({ queryKey: lifecycleKeys.compliance, queryFn: lifecycleApi.compliance, refetchInterval: 5 * 60_000 });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBlock error={q.error} retry={() => void q.refetch()} />;
  const o = q.data;
  const areas = [...new Set(o.items.map((i) => i.area))];

  return (
    <div data-screen-label="Compliance centre" className="stack" style={{ gap: 18 }}>
      <PageHeader
        title="Compliance centre"
        sub="What has lapsed or falls due soon, across people, payroll and tax. Daily reminders go to the people responsible."
        actions={can('employees.manage') && <button className="btn btn-secondary" onClick={() => setSettings(true)}>Probation & expiry settings</button>}
      />
      <Kpis
        items={[
          { label: 'Overdue', value: <span style={{ color: o.overdue ? 'var(--color-danger)' : undefined }}>{o.overdue}</span>, sub: 'needs action now' },
          { label: 'Due soon', value: o.due, sub: 'coming up' },
          { label: 'Areas checked', value: areas.length || '—', sub: areas.join(' · ') || 'nothing to report' },
        ]}
      />
      {o.items.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 28 }}>
          <div style={{ fontSize: 15 }}>All clear</div>
          <div className="faint" style={{ fontSize: 13 }}>Nothing is overdue or due soon in the areas you can see.</div>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {o.items.map((i) => (
            <ItemRow key={i.key} i={i} onOpen={() => nav(i.link)} />
          ))}
        </div>
      )}
      <div className="faint" style={{ fontSize: 12 }}>Updated {formatDate(o.generatedAt)}. Lexisora does not file returns or submit to HMRC for you; mark returns as filed once you have submitted them.</div>
      {settings && <SettingsModal onClose={() => setSettings(false)} />}
    </div>
  );
}

function ItemRow({ i, onOpen }: { i: ComplianceItem; onOpen: () => void }) {
  return (
    <div className="card row-between" style={{ gap: 12, flexWrap: 'wrap', borderLeft: `3px solid ${i.severity === 'overdue' ? 'var(--color-danger)' : i.severity === 'due' ? 'var(--color-accent)' : 'var(--color-divider)'}` }}>
      <div style={{ minWidth: 220, flex: 1 }}>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <Tag tone={TONE[i.severity]}>{LABEL[i.severity]}</Tag>
          <span className="faint" style={{ fontSize: 12 }}>{i.area}</span>
          {i.dueDate && <span className="faint" style={{ fontSize: 12 }}>· {i.severity === 'overdue' ? 'since' : 'from'} {formatDate(i.dueDate)}</span>}
        </div>
        <div style={{ fontSize: 14.5, marginTop: 4 }}>{i.title}</div>
        {i.detail && <div className="muted" style={{ fontSize: 12.5 }}>{i.detail}</div>}
      </div>
      <button className="btn btn-secondary btn-sm" onClick={onOpen}>Open</button>
    </div>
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
