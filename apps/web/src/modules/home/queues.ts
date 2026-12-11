import type { IconName } from '@/components/icons';

export type QueueTone = 'blue' | 'green' | 'amber' | 'violet' | 'teal' | 'rose' | 'slate';

/** Icon and colour of an approvals-inbox queue (keys come from each module's approvals provider). */
const LOOKS: Record<string, { icon: IconName; tone: QueueTone }> = {
  leave: { icon: 'calendarPlus', tone: 'blue' },
  regularizations: { icon: 'calendarCheck', tone: 'teal' },
  timesheets: { icon: 'listChecks', tone: 'violet' },
  overtime: { icon: 'clock', tone: 'amber' },
  expenses: { icon: 'receipt', tone: 'amber' },
  documents: { icon: 'fileText', tone: 'slate' },
  scorecards: { icon: 'star', tone: 'violet' },
  appraisals: { icon: 'award', tone: 'green' },
  helpdesk: { icon: 'lifebuoy', tone: 'rose' },
  resignations: { icon: 'logout', tone: 'rose' },
};

export function queueLook(key: string): { icon: IconName; tone: QueueTone } {
  return LOOKS[key] ?? { icon: 'checkCircle', tone: 'blue' };
}
