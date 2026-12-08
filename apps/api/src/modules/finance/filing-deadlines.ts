import type { ComplianceItem, FinComplianceItem } from '@lexisora/shared';

/**
 * Statutory filing deadlines (GST / TDS / PF for India; VAT / PAYE / FPS / CT for the UK) in the
 * Compliance centre, and the advance alerts sent to whoever manages filings. The deadlines
 * themselves come from the finance filing calendar (lib/compliance*.ts).
 */

/** Alerts 7 days and 1 day before, on the day, and the day after a return becomes overdue. */
export const filingAlertDue = (daysLeft: number) => daysLeft === 7 || daysLeft === 1 || daysLeft === 0 || daysLeft === -1;

export function filingAlerts(calendar: FinComplianceItem[]): FinComplianceItem[] {
  return calendar.filter((c) => c.status !== 'FILED' && filingAlertDue(c.daysLeft));
}

export function filingAlertTitle(c: FinComplianceItem): string {
  const what = `${c.label} for ${c.periodLabel}`;
  if (c.daysLeft < 0) return `${what} is overdue`;
  if (c.daysLeft === 0) return `${what} is due today`;
  return `${what} is due in ${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'}`;
}

/** Overdue and due-soon returns as Compliance centre rows (one row per return, so each has its own date). */
export function filingComplianceItems(calendar: FinComplianceItem[]): ComplianceItem[] {
  return calendar
    .filter((c) => c.status === 'OVERDUE' || c.status === 'DUE_SOON')
    .map((c) => ({
      key: `filing.${c.key}`,
      area: 'Tax filings',
      title: `${c.label} · ${c.periodLabel}`,
      severity: c.status === 'OVERDUE' ? ('overdue' as const) : ('due' as const),
      count: 1,
      detail: c.status === 'OVERDUE' ? `Was due ${c.dueDate}. Mark it filed in the Filing cabinet once submitted.` : `Due in ${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'}`,
      dueDate: c.dueDate,
      link: '/filing',
    }));
}
