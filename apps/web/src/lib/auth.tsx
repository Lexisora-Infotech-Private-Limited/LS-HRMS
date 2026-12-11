import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { setRegionResolver, type LoginInput, type LoginResponse, type PermissionKey, type RegionCode, type SessionUser } from '@lexisora/shared';
import { api, onSessionRefreshed, post, refreshSession, setAccessToken, setSessionExpiredHandler } from './api';
import { applyBranding, restoreBranding } from './branding';
import { connectSocket, disconnectSocket, onRealtime } from './socket';

// Login page and first paint use the workspace's last theme, same as inside the app.
restoreBranding();

/**
 * Region of the signed-in tenant. Shared formatters (money, dates, times) read it through the
 * resolver, so every screen shows pounds and UK time for UK tenants and is unchanged for India.
 */
let sessionRegion: RegionCode = 'IN';
setRegionResolver(() => sessionRegion);
function applyRegion(u: SessionUser | null) {
  sessionRegion = u?.region === 'GB' ? 'GB' : 'IN';
}

type AuthState = {
  user: SessionUser | null;
  ready: boolean;
  login: (input: Omit<LoginInput, 'client'>) => Promise<SessionUser>;
  logout: () => Promise<void>;
  /** Re-fetch /auth/me (after profile/role changes). */
  reload: () => Promise<void>;
  acceptSession: (r: LoginResponse) => void;
  can: (perm: PermissionKey | PermissionKey[]) => boolean;
};

const Ctx = createContext<AuthState | null>(null);
/** Who signed in last in this browser (all tabs share the session cookie). */
const SESSION_KEY = 'lx.session';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const qc = useQueryClient();

  const acceptSession = useCallback((r: LoginResponse) => {
    // Other tabs of this browser still showing someone else reload as this person (same session cookie).
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ userId: r.user.id, at: Date.now() }));
    } catch {}
    setAccessToken(r.accessToken);
    applyRegion(r.user);
    setUser(r.user);
    applyBranding(r.user.branding);
    connectSocket(r.accessToken);
    // Signed in again: a break started by signing out while punched in ends now (no-op otherwise).
    // The dashboard may have read today's attendance before this finished (still "on break", clock
    // stopped), and the realtime push can arrive before the socket is connected: re-read it now.
    if (r.user.employeeId && r.user.permissions?.includes('attendance.self')) {
      void post('/attendance/me/break', { action: 'END' })
        .catch(() => undefined)
        .finally(() => {
          void qc.invalidateQueries({ queryKey: ['time'] });
          void qc.invalidateQueries({ queryKey: ['home', 'today'] });
        });
    }
  }, [qc]);

  useEffect(() => {
    const off = onSessionRefreshed((d) => {
      applyRegion(d.user);
      setUser(d.user);
      // Page reload restores the session here (not via login): the tenant theme must be applied too.
      applyBranding(d.user.branding);
      connectSocket(d.accessToken);
    });
    setSessionExpiredHandler(() => {
      setAccessToken(null);
      applyRegion(null);
      setUser(null);
      disconnectSocket();
    });
    // Restore the session from the refresh cookie on page load.
    refreshSession().finally(() => setReady(true));
    return () => {
      off();
    };
  }, []);

  // Someone else signed in in another tab (web sign-in, or the tracker's "Switch account"): the cookie is
  // theirs now, so this tab must not keep showing — or acting as — the previous person.
  const userId = user?.id ?? null;
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SESSION_KEY || !e.newValue) return;
      try {
        const next = (JSON.parse(e.newValue) as { userId?: string }).userId;
        if (next && next !== userId) window.location.reload();
      } catch {}
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [userId]);

  // Proactively refresh a minute before the 15-minute access token expires.
  useEffect(() => {
    if (!user) return;
    const t = setInterval(() => void refreshSession(), 13 * 60 * 1000);
    return () => clearInterval(t);
  }, [user]);

  // Force-logout push from the server: this account signed in on another device. Clear the session
  // immediately and show the login screen with a short note, so no stale UI keeps calling the API.
  useEffect(() => {
    if (!user) return;
    return onRealtime<{ reason?: string }>('session.force_logout', () => {
      setAccessToken(null);
      applyRegion(null);
      setUser(null);
      disconnectSocket();
      qc.clear();
      try {
        sessionStorage.setItem('lx.signoutReason', 'You were signed out because this account signed in on another device.');
      } catch {}
      window.location.replace('/login');
    });
  }, [user, qc]);

  const login = useCallback(
    async (input: Omit<LoginInput, 'client'>) => {
      const r = await post<LoginResponse>('/auth/login', { ...input, client: 'web' });
      acceptSession(r);
      try {
        localStorage.setItem('lx.workspace', input.workspace);
      } catch {}
      return r.user;
    },
    [acceptSession],
  );

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } finally {
      setAccessToken(null);
      applyRegion(null);
      setUser(null);
      disconnectSocket();
      qc.clear();
    }
  }, [qc]);

  const reload = useCallback(async () => {
    const me = await api<SessionUser>('/auth/me');
    applyRegion(me);
    setUser(me);
    applyBranding(me.branding);
  }, []);

  const perms = useMemo(() => new Set(user?.permissions ?? []), [user]);
  const can = useCallback(
    (p: PermissionKey | PermissionKey[]) => (Array.isArray(p) ? p.some((x) => perms.has(x)) : perms.has(p)),
    [perms],
  );

  const value = useMemo<AuthState>(() => ({ user, ready, login, logout, reload, acceptSession, can }), [user, ready, login, logout, reload, acceptSession, can]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}

/** The signed-in user (only use inside authenticated routes). */
export function useMe(): SessionUser {
  const { user } = useAuth();
  if (!user) throw new Error('Not signed in');
  return user;
}

export function useCan() {
  return useAuth().can;
}

/**
 * True when the signed-in account is linked to an employee record. Self-service calls
 * (`/…/me/…`, `/…/mine`) need one; a pure Admin / CEO login without an employee profile
 * must not fire them, or the API answers 400 NO_EMPLOYEE. Guard such queries with this.
 */
export function useIsEmployee(): boolean {
  return !!useAuth().user?.employeeId;
}
