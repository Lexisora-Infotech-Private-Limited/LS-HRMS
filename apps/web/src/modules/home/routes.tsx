import { lazy, Suspense, type ReactNode } from 'react';
import type { RouteObject } from 'react-router-dom';
import { guard } from '@/layout/Guard';
import { Loading } from '@/components/ui';

const InboxPage = lazy(() => import('./pages/InboxPage'));
const MyWorkspacePage = lazy(() => import('./pages/MyWorkspacePage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const AssistantPage = lazy(() => import('./pages/AssistantPage'));

const s = (el: ReactNode) => <Suspense fallback={<Loading />}>{el}</Suspense>;

/** Cross-domain home screens (relative to the app shell). Collected automatically by App.tsx. */
export const routes: RouteObject[] = [
  { path: 'my', element: guard('dashboard.view', s(<MyWorkspacePage />)) },
  { path: 'analytics', element: guard('analytics.view', s(<AnalyticsPage />)) },
  { path: 'assistant', element: guard('assistant.use', s(<AssistantPage />)) },
  {
    path: 'inbox',
    element: guard(['leave.approve', 'leave.manage', 'attendance.regularize.approve', 'attendance.manage', 'timesheet.approve.l1', 'timesheet.approve.l2', 'expenses.approve', 'expenses.manage'], s(<InboxPage />)),
  },
];
