import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { alertCategory, alertWhenLabel, type AlertDto, type AlertTab } from '@lexisora/shared';
import { ErrorBlock, Loading } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { useAction } from '@/lib/query';
import { useToast } from '@/lib/toast';
import { alertsApi, useAlerts } from '../api';
import '../platform.css';

function upcomingLast(list: AlertDto[], now = Date.now()): AlertDto[] {
  const t = (a: AlertDto) => new Date(a.createdAt).getTime();
  const past = list.filter((a) => t(a) <= now).sort((a, b) => t(b) - t(a));
  const future = list.filter((a) => t(a) > now).sort((a, b) => t(a) - t(b));
  return [...past, ...future];
}

/** Alerts (wireframe GEN "notif"): Alert / From / When, backed by core /notifications. */
export default function AlertsPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toastError } = useToast();
  const alerts = useAlerts();
  const [tab, setTab] = useState<AlertTab>('all');
  const readAll = useAction(() => alertsApi.readAll(), { success: 'All alerts marked as read', invalidate: [['notifications']] });

  // Newest first; alerts dated in the future (upcoming birthdays, events) follow, soonest first.
  const loaded = useMemo(() => alerts.data?.pages.flatMap((p) => p.items) ?? [], [alerts.data]);
  const rows = useMemo(() => upcomingLast(loaded), [loaded]);
  const cat = useMemo(() => new Map(rows.map((a) => [a.id, alertCategory(a.type, a.link, a.title)])), [rows]);
  const counts = {
    all: rows.length,
    unread: rows.filter((a) => !a.readAt).length,
    approvals: rows.filter((a) => cat.get(a.id) === 'approval').length,
    reminders: rows.filter((a) => cat.get(a.id) === 'reminder').length,
    other: rows.filter((a) => cat.get(a.id) === 'info').length,
  };
  const shown = rows.filter((a) => {
    if (tab === 'all') return true;
    if (tab === 'unread') return !a.readAt;
    if (tab === 'approvals') return cat.get(a.id) === 'approval';
    if (tab === 'reminders') return cat.get(a.id) === 'reminder';
    return cat.get(a.id) === 'info';
  });

  async function open(a: AlertDto) {
    if (!a.readAt) {
      try {
        await alertsApi.read(a.id);
      } catch (e) {
        toastError(e);
      }
      void qc.invalidateQueries({ queryKey: ['notifications'] });
    }
    if (a.link) nav(a.link);
  }

  const emptyCopy: Record<AlertTab, string> = {
    all: 'You’re all caught up. New reminders and approvals will appear here.',
    unread: 'No unread alerts.',
    approvals: 'Nothing is waiting for your approval.',
    reminders: 'No reminders right now.',
    other: 'No other updates.',
  };

  const tabs: { value: AlertTab; label: string; icon: IconName }[] = [
    { value: 'all', label: 'All', icon: 'bell' },
    { value: 'unread', label: 'Unread', icon: 'dot' },
    { value: 'approvals', label: 'Approvals', icon: 'checkCircle' },
    { value: 'reminders', label: 'Reminders', icon: 'clock' },
    { value: 'other', label: 'Other', icon: 'sparkle' },
  ];

  return (
    <div className="al" data-screen-label="Alerts">
      <section className="al-hero">
        <svg className="al-hero-art" viewBox="0 0 220 180" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="150" cy="70" r="38" />
            <circle cx="150" cy="70" r="66" />
            <circle cx="150" cy="70" r="94" strokeDasharray="3 6" />
          </g>
        </svg>
        <div className="al-hero-main">
          <span className="al-hero-ic" aria-hidden="true">
            <Icon name="bell" size={24} />
            {!!counts.unread && <i />}
          </span>
          <div className="al-hero-text">
            <h2>Alerts</h2>
            <p>Reminders and approvals that need your attention.</p>
          </div>
          <button className="btn btn-soft al-readall" disabled={!counts.unread || readAll.isPending} onClick={() => readAll.mutate(undefined)}>
            <Icon name="checkCircle" size={16} />
            Mark all read
          </button>
        </div>
      </section>

      <div className="al-tabs" role="tablist" aria-label="Filter alerts">
        {tabs.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={tab === t.value}
            className={`al-tab${tab === t.value ? ' on' : ''}`}
            onClick={() => setTab(t.value)}
          >
            <Icon name={t.icon} size={15} />
            <span>{t.label}</span>
            <span className="al-count">{counts[t.value]}</span>
          </button>
        ))}
      </div>

      {alerts.error ? (
        <ErrorBlock error={alerts.error} retry={() => void alerts.refetch()} />
      ) : alerts.isLoading && !alerts.data ? (
        <Loading label="Loading alerts…" />
      ) : shown.length ? (
        <ul className="al-list">
          {shown.map((a) => {
            const c = cat.get(a.id) ?? 'info';
            return (
              <li key={a.id}>
                <button type="button" className={`al-item c-${c}${a.readAt ? '' : ' unread'}`} onClick={() => void open(a)}>
                  <span className="al-ic" aria-hidden="true">
                    <Icon name={CAT_ICON[c] ?? 'bell'} size={19} />
                  </span>
                  <span className="al-main">
                    <span className="al-title">
                      {!a.readAt && <span className="al-dot" aria-label="Unread" />}
                      {a.title}
                    </span>
                    {a.body && a.body !== a.title && <span className="al-body">{a.body}</span>}
                  </span>
                  <span className="al-meta">
                    <span className="al-from">{a.fromLabel}</span>
                    <span className="al-when">
                      <Icon name="calendar" size={13} />
                      {alertWhenLabel(a.createdAt)}
                    </span>
                  </span>
                  <span className="al-go" aria-hidden="true">
                    <Icon name="arrowRight" size={14} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="al-empty">
          <span className="al-empty-ic" aria-hidden="true">
            <Icon name="bell" size={30} />
          </span>
          <p>{emptyCopy[tab]}</p>
        </div>
      )}
      {alerts.hasNextPage && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button className="btn btn-secondary btn-sm" disabled={alerts.isFetchingNextPage} onClick={() => void alerts.fetchNextPage()}>
            <Icon name="history" size={14} />
            {alerts.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}

/** Category → icon on the alert card (colours come from the c-* class). */
const CAT_ICON: Record<string, IconName> = { approval: 'checkCircle', reminder: 'clock', info: 'bell' };
