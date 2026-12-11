import type { ReactNode } from 'react';
import { createBrowserRouter, isRouteErrorResponse, Navigate, RouterProvider, useLocation, useRouteError, type RouteObject } from 'react-router-dom';
import { isChunkLoadError, reloadForNewBuild } from '@/lib/chunkReload';
import { useAuth } from '@/lib/auth';
import { Loading } from '@/components/ui';
import { AppShell } from '@/layout/AppShell';
import { LoginPage } from '@/pages/Login';
import { TRACKER_WEB_SIGNIN_PATH } from '@lexisora/shared';
import { AcceptInvitePage, ChangePasswordPage, ForgotPasswordPage, NotFoundPage, ResetPasswordPage, TrackerSignInPage } from '@/pages/AuthPages';

// Each domain exports `routes` from src/modules/<domain>/routes.tsx.
const moduleRoutes = Object.values(
  import.meta.glob<{ routes: RouteObject[] }>('./modules/*/routes.tsx', { eager: true }),
).flatMap((m) => m.routes);

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <Loading label="Loading your workspace…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return <>{children}</>;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  if (!ready) return <Loading />;
  if (user) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

/** Wireframe deep links: /#screen=approvals&role=lead → /approvals */
function LegacyHashRedirect() {
  const p = new URLSearchParams(window.location.hash.slice(1));
  const screen = p.get('screen');
  return <Navigate to={screen && screen !== 'login' ? `/s/${screen}` : '/dashboard'} replace />;
}

/** Route error boundary: a stale-chunk error after a redeploy reloads once; anything else shows a message. */
function RouteError() {
  const err = useRouteError();
  if (isChunkLoadError(err) && reloadForNewBuild()) return <Loading label="Updating to the latest version…" />;
  const msg = isRouteErrorResponse(err) ? `${err.status} ${err.statusText}` : (err as Error)?.message ?? String(err);
  return (
    <div style={{ padding: 40, textAlign: 'center' }}>
      <h2>Something went wrong</h2>
      <p className="muted">{msg}</p>
      <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
}

const router = createBrowserRouter([
  { path: '/login', element: <PublicOnly><LoginPage /></PublicOnly> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/accept-invite', element: <AcceptInvitePage /> },
  { path: TRACKER_WEB_SIGNIN_PATH, element: <TrackerSignInPage /> },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteError />,
    children: [
      { index: true, element: <LegacyHashRedirect /> },
      { path: 's/:screen', lazy: async () => ({ Component: (await import('./layout/ScreenRedirect')).ScreenRedirect }) },
      { path: 'change-password', element: <ChangePasswordPage /> },
      ...moduleRoutes,
      // Old notification links still stored in databases.
      { path: 'timesheets', element: <Navigate to="/timesheet" replace /> },
      { path: 'work-locations', element: <Navigate to="/locations" replace /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
