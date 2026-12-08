import { useState, type CSSProperties } from 'react';
import { formatDate, formatTime, type PrivacyOverview } from '@lexisora/shared';
import { ErrorBlock, Loading } from '@/components/ui';
import { DataTable, type Column } from '@/components/table';
import { Icon, type IconName } from '@/components/icons';
import { RcAvatar, RcEmpty, RcFigure, RcHero } from '../../people/recruit-ui';
import { usePrivacy } from '../api';
import '../platform.css';
import '../privacy-premium.css';

type Row = PrivacyOverview['rows'][number];
type Access = PrivacyOverview['platformAccess'][number];

/** Icon and hue for a data class row, picked from its name. */
function dataLook(name: string): { icon: IconName; hue: number } {
  const n = name.toLowerCase();
  if (/chat|call|record/.test(n)) return { icon: 'chat', hue: 262 };
  if (/salar|payslip|pay/.test(n)) return { icon: 'wallet', hue: 152 };
  if (/document|personal|pan|aadhaar/.test(n)) return { icon: 'fileText', hue: 28 };
  if (/usage|billing|metric/.test(n)) return { icon: 'activity', hue: 221 };
  return { icon: 'lock', hue: 210 };
}

const isBlocked = (r: Row) => /no access/i.test(r.platformAdmin);
const CONTROL_ICONS: IconName[] = ['layers', 'shield', 'user', 'key', 'scroll', 'lock'];

/** Data privacy guarantee (wireframe GEN "privacy"): who can see what, enforced controls, platform access log. */
export default function PrivacyPage() {
  const p = usePrivacy();
  const [showTables, setShowTables] = useState(false);
  if (p.isLoading) return <Loading />;
  if (p.error || !p.data) return <ErrorBlock error={p.error} retry={() => void p.refetch()} />;
  const d = p.data;
  const locked = d.rows.filter(isBlocked).length;

  const columns: Column<Row>[] = [
    {
      key: 'data', header: 'Data', render: (r) => {
        const l = dataLook(r.data);
        return (
          <span className="dp-data">
            <span className="dp-data-ic" style={{ '--h': l.hue } as CSSProperties} aria-hidden="true"><Icon name={l.icon} size={16} /></span>
            <b>{r.data}</b>
          </span>
        );
      },
    },
    { key: 'tenant', header: 'Tenant admin', render: (r) => <span className="dp-who"><Icon name="users" size={13} />{r.tenantAdmin}</span> },
    {
      key: 'platform', header: 'Lexisora super-admin', render: (r) => isBlocked(r)
        ? <span className="dp-lock"><Icon name="lock" size={12} />{r.platformAdmin}</span>
        : <span className="dp-agg"><Icon name="eye" size={12} />{r.platformAdmin}</span>,
    },
    { key: 'enc', header: 'Encryption', render: (r) => <span className="dp-enc"><Icon name="key" size={13} />{r.encryption}</span> },
  ];
  const accessCols: Column<Access>[] = [
    {
      key: 'when', header: 'When', render: (a) => (
        <span className="dp-when"><span className="dp-date">{formatDate(a.createdAt)}</span><span className="dp-time">{formatTime(a.createdAt)}</span></span>
      ),
    },
    {
      key: 'who', header: 'Who', render: (a) => (
        <span className="dp-actor"><RcAvatar name={a.actorName} size={32} /><b>{a.actorName}</b></span>
      ),
    },
    { key: 'what', header: 'What', render: (a) => <span className="dp-what">{a.summary}</span> },
  ];

  return (
    <div data-screen-label="Data privacy" className="stack rc-page dp-page" style={{ gap: 18 }}>
      <RcHero
        icon="shield"
        title="Data privacy guarantee"
        sub="The platform super-admin cannot read a tenant's chats, salaries or personal documents. These controls are enforced, not optional."
        actions={<span className="dp-hero-pill"><Icon name="lock" size={13} />{d.key.algorithm} · key {d.key.version}</span>}
        aside={
          <div className="rc-figs">
            <RcFigure value={d.rows.length} label="Data classes" icon="layers" tone="blue" />
            <RcFigure value={locked} label="Sealed from Lexisora" icon="lock" tone="green" />
            <RcFigure value={d.blockedModels.length} label="Restricted tables" icon="shield" tone="violet" />
            <RcFigure value={d.platformAccess.length} label="Staff actions · 90d" icon="activity" tone="amber" />
          </div>
        }
      />

      <section className="dp-card">
        <header className="dp-card-head">
          <span className="dp-card-ic" aria-hidden="true"><Icon name="eye" size={17} /></span>
          <div>
            <span className="dp-kicker">Access matrix</span>
            <h3>Who can see what</h3>
          </div>
        </header>
        <div className="rc-table em-table dp-table">
          <DataTable columns={columns} rows={d.rows} rowKey={(r) => r.data} />
        </div>
      </section>

      <div className="grid-2-1 dp-grid" style={{ alignItems: 'start' }}>
        <section className="dp-card">
          <header className="dp-card-head">
            <span className="dp-card-ic g" aria-hidden="true"><Icon name="checkCircle" size={17} /></span>
            <div>
              <span className="dp-kicker">Enforced in code</span>
              <h3>How the guarantee is kept</h3>
            </div>
          </header>
          <ol className="dp-steps">
            {d.controls.map((c, i) => (
              <li key={c.title} className="dp-step">
                <span className="dp-step-n" aria-hidden="true"><Icon name={CONTROL_ICONS[i % CONTROL_ICONS.length]} size={15} /></span>
                <div className="dp-step-body">
                  <span className="dp-step-no tnum">{String(i + 1).padStart(2, '0')}</span>
                  <strong>{c.title}</strong>
                  <p>{c.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          <button className="btn btn-sm rc-btn-ghost dp-toggle" onClick={() => setShowTables((v) => !v)} aria-expanded={showTables}>
            <Icon name={showTables ? 'chevronDown' : 'chevronRight'} size={14} />
            {showTables ? 'Hide' : 'Show'} the {d.blockedModels.length} restricted tables
          </button>
          {showTables && (
            <div className="dp-models">
              {d.blockedModels.map((m) => (
                <span key={m} className="dp-model"><Icon name="lock" size={11} />{m}</span>
              ))}
            </div>
          )}
        </section>

        <div className="stack" style={{ gap: 16 }}>
          <section className="dp-key">
            <span className="dp-key-kicker"><Icon name="key" size={13} />Encryption key</span>
            <div className="dp-key-algo">{d.key.algorithm}</div>
            <div className="dp-key-rows">
              <div><span>Key</span><b>{d.key.provider}</b></div>
              <div><span>Version</span><b className="dp-key-ver">{d.key.version}</b></div>
            </div>
            <button className="btn btn-sm dp-key-btn" disabled title="Available on Enterprise">
              <Icon name="rotate" size={13} />Rotate key
            </button>
            <div className="dp-key-hint">Per-tenant keys and rotation · Available on Enterprise</div>
          </section>

          <section className="dp-card">
            <header className="dp-card-head">
              <span className="dp-card-ic v" aria-hidden="true"><Icon name="sparkle" size={17} /></span>
              <div>
                <span className="dp-kicker">Available on Enterprise</span>
                <h3>More controls</h3>
              </div>
            </header>
            <div className="dp-ups">
              {d.upcoming.map((u) => (
                <div key={u.title} className="dp-up">
                  <div className="dp-up-text">
                    <b>{u.title}</b>
                    <p>{u.detail}</p>
                  </div>
                  <button className="btn btn-sm rc-btn-ghost dp-up-btn" disabled title="Available on Enterprise">
                    <Icon name="lock" size={12} />Request
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      <section className="dp-card">
        <header className="dp-card-head">
          <span className="dp-card-ic a" aria-hidden="true"><Icon name="history" size={17} /></span>
          <div>
            <span className="dp-kicker">Last 90 days</span>
            <h3>Platform access log</h3>
            <p className="dp-card-sub">Every action Lexisora staff took on this workspace. The same rows are in Audit log → Platform.</p>
          </div>
          <span className="em-status s-other dp-count"><Icon name="activity" size={12} />{d.platformAccess.length} events</span>
        </header>
        {d.platformAccess.length === 0 ? (
          <RcEmpty icon="shield" title="No staff access">Lexisora staff haven’t accessed this workspace in the last 90 days.</RcEmpty>
        ) : (
          <div className="rc-table em-table dp-table">
            <DataTable columns={accessCols} rows={d.platformAccess} rowKey={(a) => a.id} />
          </div>
        )}
      </section>
    </div>
  );
}
