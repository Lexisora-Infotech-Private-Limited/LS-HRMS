import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { navFor } from '@lexisora/shared';
import { useAuth, useMe } from '@/lib/auth';
import { get, post } from '@/lib/api';
import { onRealtime } from '@/lib/socket';
import { useToast } from '@/lib/toast';
import { Avatar } from '@/components/ui';
import { Icon, NAV_ICONS } from '@/components/icons';
import { IdleWatcher } from '@/modules/time/idle';
import { LatePunchDialog, PunchButton, PunchedInSignOutDialog, ShiftDoneDialog, usePunch } from '@/modules/time/punch';
import { GlobalSearch } from '@/modules/platform/GlobalSearch';
import { PresenceSync, usePresenceSelf } from '@/lib/presence';
import { AlertToastProvider, alertSoundOn, previewAlertSound, setAlertSound } from '@/lib/alert-toast';
import { selfStatus, StatusMenuSection } from '@/components/presence';
import { SidebarNav } from './SidebarNav';
import { TrackerHandoverDialog } from '@/components/TrackerHandoverDialog';
import { TrackerIdlePromptDialog } from '@/modules/tracker/IdlePromptDialog';

export function AppShell() {
  const me = useMe();
  const { logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const { toastError } = useToast();
  const [sound, setSound] = useState(alertSoundOn);
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const granted = new Set(me.permissions);
  const myPresence = usePresenceSelf();
  const punch = usePunch();
  const [signOutAsk, setSignOutAsk] = useState(false);
  // Punched in: the dialog offers punch out, or a break (timer paused until they're back), then sign out.
  const signOut = async (onBreak = false) => {
    if (onBreak) await post('/attendance/me/break', { action: 'START' }).catch((e) => toastError(e));
    setSignOutAsk(false);
    await logout();
    nav('/login');
  };

  const count = useQuery({ queryKey: ['notifications', 'count'], queryFn: () => get<{ unread: number }>('/notifications/count'), refetchInterval: 60_000 });
  // Keyed under the workplace notices prefix so reading/publishing a notice refreshes the badge.
  const noticesUnread = useQuery({
    queryKey: ['workplace', 'notices', 'unread'],
    queryFn: () => get<{ unread: number }>('/notices/unread-count'),
    enabled: granted.has('notices.view'),
    refetchInterval: 120_000,
  });
  const badges: Record<string, number | undefined> = { notif: count.data?.unread, notices: noticesUnread.data?.unread };

  // A new alert ('notification') pops up at the top right and refreshes the badge: AlertToastProvider below.
  // An alert was taken back or settled by someone else (e.g. a cancelled device pairing): refresh quietly.
  useEffect(() => onRealtime('notification.withdrawn', () => void qc.invalidateQueries({ queryKey: ['notifications'] })), [qc]);

  useEffect(() => setOpen(false), [loc.pathname]);
  // Small screens: Escape closes the menu too.
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  useEffect(() => {
    const close = (e: MouseEvent) => menuRef.current && !menuRef.current.contains(e.target as Node) && setMenu(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const groups = navFor(granted, me.region);
  // The top bar (search, punch, alerts, profile) shows on every page; the Comms hub fills the height under it.
  const onPage = (p: string) => loc.pathname === p || loc.pathname.startsWith(`${p}/`);
  const fullHeight = onPage('/chat');
  // Org chart: no top bar on desktop either, so the chart gets the whole screen.
  const noTopbar = fullHeight || onPage('/org-chart');

  return (
    <AlertToastProvider>
    <div className="shell">
      {open && <div className="sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden />}
      <aside className={`sidebar${open ? ' open' : ''}`}>
        <div className="sidebar-head">
          <NavLink to="/dashboard" className="brand" onClick={() => setOpen(false)}>
            {me.branding?.logoUrl ? (
              <img className="brand-logo" src={me.branding.logoUrl} alt="" />
            ) : (
              <span className="brand-mono" aria-hidden="true">{(me.tenantName || 'L').trim().charAt(0).toUpperCase()}</span>
            )}
            <span className="brand-text">
              <span className="brand-name">{me.tenantName}</span>
              <span className="brand-sub">
                People &amp; Operations
                <span
                  className={`region-badge${me.region === 'GB' ? ' region-badge-uk' : ''}`}
                  title={me.region === 'GB' ? 'Running as United Kingdom: pounds (£), UK time, PAYE payroll and UK rules' : 'Running as India: rupees (₹), IST, Indian payroll and rules'}
                  aria-label={me.region === 'GB' ? 'Region: United Kingdom' : 'Region: India'}
                >
                  {me.region === 'GB' ? 'UK' : 'IND'}
                </span>
              </span>
            </span>
          </NavLink>
          {/* Small screens only: close the menu (it also closes on any link, outside tap or Escape). */}
          <button className="sidebar-close" aria-label="Close menu" title="Close menu" onClick={() => setOpen(false)}>
            ←
          </button>
        </div>
        <SidebarNav groups={groups} badges={badges} onNavigate={() => setOpen(false)} />
      </aside>

      <div className={`shell-col${fullHeight ? ' shell-col-full' : ''}`}>
        {/* Background watchers live outside the top bar so they keep running where the bar is hidden. */}
        {/* Portalled to <body>: a parent's backdrop-filter / transform would otherwise trap these fixed dialogs. */}
        {createPortal(<><LatePunchDialog /><IdleWatcher /><TrackerIdlePromptDialog /><ShiftDoneDialog /><TrackerHandoverDialog /></>, document.body)}
        <PresenceSync />
        {/* Comms hub: no top bar on desktop, so the chat gets the full height (phones keep it for the menu button). */}
        <header className={`topbar${noTopbar ? ' topbar-off' : ''}`}>
          <button className="btn btn-secondary btn-icon mobile-nav-toggle" aria-label="Menu" onClick={() => setOpen((o) => !o)}>☰</button>
          <GlobalSearch />
          <div className="topbar-spacer" style={{ marginLeft: 'auto' }} />
          <PunchButton />
          <button className="btn topbar-alerts tb-al" onClick={() => nav('/alerts')}>
            <Icon name="bell" size={16} />
            <span>Alerts</span>
            {!!count.data?.unread && <span className="count-badge tb-badge">{count.data.unread}</span>}
          </button>
          <span className="tb-div" aria-hidden="true" />
          <div className="topbar-user" style={{ position: 'relative' }} ref={menuRef}>
            <button className="user-btn" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
              <Avatar initials={me.initials} name={me.name} size={38} status={selfStatus(myPresence.data)} />
              <span className="topbar-user-text" style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
                <span className="topbar-user-name">{me.name}</span>
                <span className="topbar-user-role">{me.roleName}</span>
              </span>
              <Icon name="chevronDown" size={15} className="tb-chev" />
            </button>
            {menu && (
              <div className="menu pm-menu" role="menu">
                {/* Teams-style: who I am, my status (change it, for a while, or reset), then the account links. */}
                <div className="pm-head">
                  <Avatar initials={me.initials} name={me.name} size={44} status={selfStatus(myPresence.data)} />
                  <div style={{ minWidth: 0 }}>
                    <div className="pm-head-name">{me.name}</div>
                    <div className="pm-head-mail">{me.email}</div>
                  </div>
                </div>
                <StatusMenuSection onDone={() => setMenu(false)} />
                <div className="menu-sep" />
                <button onClick={() => { setMenu(false); nav('/me'); }}>My profile &amp; devices</button>
                <button onClick={() => { setMenu(false); nav('/visiting-card'); }}>{granted.has('vcard.self') ? 'ID & visiting card' : 'My ID card'}</button>
                <button onClick={() => { setMenu(false); nav('/change-password'); }}>Change password</button>
                <button
                  role="menuitemcheckbox"
                  aria-checked={sound}
                  onClick={() => {
                    setAlertSound(!sound);
                    setSound(!sound);
                    // Turned on: play it once, so it's clear what it sounds like (and the browser allows audio).
                    if (!sound) previewAlertSound();
                  }}
                >
                  Alert sound: {sound ? 'On' : 'Off'}
                </button>
                <button
                  onClick={() => {
                    setMenu(false);
                    // Still punched in: ask first (punch out, or go on break; signing out alone doesn't stop the clock).
                    if (punch.enabled && punch.punchedIn) setSignOutAsk(true);
                    else void signOut();
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </header>
        {signOutAsk && createPortal(<PunchedInSignOutDialog onClose={() => setSignOutAsk(false)} onSignOut={signOut} />, document.body)}
        <main className={`main${fullHeight ? ' main-full' : ''}`}>
          <Outlet />
        </main>
      </div>
      {!fullHeight && <BottomTabs groups={groups} badges={badges} onMore={() => setOpen(true)} />}
    </div>
    </AlertToastProvider>
  );
}

/** Phone tab bar: the everyday screens the person can open, plus "More" for the full menu. Hidden on wide screens. */
const TAB_IDS = ['workspace', 'attendance', 'inbox', 'leave', 'expenses', 'payslips'];
function BottomTabs({ groups, badges, onMore }: { groups: ReturnType<typeof navFor>; badges: Record<string, number | undefined>; onMore: () => void }) {
  const items = groups.flatMap((g) => g.items);
  const tabs = TAB_IDS.map((id) => items.find((i) => i.id === id)).filter((i): i is NonNullable<typeof i> => !!i).slice(0, 4);
  const SHORT: Record<string, string> = { workspace: 'Home', attendance: 'Attendance', inbox: 'Approvals', leave: 'Time off', expenses: 'Expenses', payslips: 'Payslips' };
  return (
    <nav className="bottom-tabs" aria-label="Quick navigation">
      {tabs.map((t) => (
        <NavLink key={t.id} to={t.path} className={({ isActive }) => `bottom-tab${isActive ? ' active' : ''}`}>
          <Icon name={NAV_ICONS[t.id] ?? 'dot'} size={20} />
          <span>{SHORT[t.id] ?? t.label}</span>
          {!!badges[t.id] && <span className="bottom-tab-badge tnum">{badges[t.id]}</span>}
        </NavLink>
      ))}
      <button type="button" className="bottom-tab" onClick={onMore}>
        <Icon name="more" size={20} />
        <span>More</span>
      </button>
    </nav>
  );
}
