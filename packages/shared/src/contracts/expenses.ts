import { z } from 'zod';
import { formatINR } from '../format';

/**
 * Expense claims: an employee claims a business expense with a receipt, their approver decides,
 * and approved claims are paid with the next pay run as a non-taxable reimbursement (or marked as
 * paid outside payroll). Categories, limits and receipt rules are company policy, never law.
 * Amounts are minor units of the company currency (paise for INR, pence for GBP).
 */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date');

export const EXPENSE_STATUSES = ['SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'REIMBURSED'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];
export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  SUBMITTED: 'Waiting for approval',
  APPROVED: 'Approved · to be paid',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  REIMBURSED: 'Paid',
};

// ── Policy ──────────────────────────────────────────────────────────────────

export const expenseCategorySchema = z.object({
  key: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/, 'Lower-case letters, digits, - or _'),
  label: z.string().trim().min(1).max(60),
  /** Most one claim in this category may be (minor units). null = no limit. */
  maxPerClaimPaise: z.coerce.number().int().min(0).nullable().optional(),
  active: z.boolean().default(true),
});
export type ExpenseCategory = z.infer<typeof expenseCategorySchema>;

export const expensePolicySchema = z.object({
  categories: z.array(expenseCategorySchema).min(1, 'Keep at least one category').max(40),
  /** A receipt is required when a claim is above this (minor units). 0 = always. */
  receiptRequiredAbovePaise: z.coerce.number().int().min(0),
  /** How old an expense may be when claimed (days). */
  maxAgeDays: z.coerce.number().int().min(1).max(365),
});
export type ExpensePolicy = z.infer<typeof expensePolicySchema>;

export const DEFAULT_EXPENSE_POLICY: ExpensePolicy = {
  categories: [
    { key: 'travel', label: 'Travel', maxPerClaimPaise: null, active: true },
    { key: 'accommodation', label: 'Accommodation', maxPerClaimPaise: null, active: true },
    { key: 'meals', label: 'Meals & client entertainment', maxPerClaimPaise: null, active: true },
    { key: 'mileage', label: 'Fuel / mileage', maxPerClaimPaise: null, active: true },
    { key: 'phone', label: 'Phone & internet', maxPerClaimPaise: null, active: true },
    { key: 'supplies', label: 'Office supplies & equipment', maxPerClaimPaise: null, active: true },
    { key: 'training', label: 'Training & certification', maxPerClaimPaise: null, active: true },
    { key: 'other', label: 'Other', maxPerClaimPaise: null, active: true },
  ],
  receiptRequiredAbovePaise: 0,
  maxAgeDays: 90,
};

// ── Claims ──────────────────────────────────────────────────────────────────

export const createExpenseSchema = z.object({
  category: z.string().min(1, 'Choose a category'),
  title: z.string().trim().min(3, 'Say what it was for').max(120),
  description: z.string().trim().max(1000).optional().nullable(),
  expenseDate: dateStr,
  amountPaise: z.coerce.number().int().positive('Enter the amount').max(100_000_000, 'That amount is too large for one claim'),
  receiptFileId: z.string().optional().nullable(),
});
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

export const decideExpenseSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  comment: z.string().trim().max(500).optional().nullable(),
});
export type DecideExpenseInput = z.infer<typeof decideExpenseSchema>;

export const markExpensePaidSchema = z.object({ note: z.string().trim().min(3, 'Say how it was paid (e.g. bank transfer ref)').max(300) });
export type MarkExpensePaidInput = z.infer<typeof markExpensePaidSchema>;

export const expenseListQuery = z.object({
  scope: z.enum(['team', 'all']).default('team'),
  status: z.enum([...EXPENSE_STATUSES, 'ALL']).default('SUBMITTED'),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});
export type ExpenseListQuery = z.infer<typeof expenseListQuery>;

export type ExpenseRow = {
  id: string;
  claimNo: string;
  employeeId: string;
  employeeName: string;
  category: string;
  categoryLabel: string;
  title: string;
  description: string | null;
  expenseDate: string;
  amountPaise: number;
  receiptFileId: string | null;
  status: ExpenseStatus;
  statusLabel: string;
  approverName: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  /** Pay period the reimbursement is queued for / was paid in (YYYY-MM). */
  payPeriod: string | null;
  reimbursedVia: 'PAYROLL' | 'OUTSIDE' | null;
  reimbursedAt: string | null;
  createdAt: string;
  /** The viewer may approve / reject it now. */
  canDecide: boolean;
};

export type ExpenseMineDto = {
  rows: ExpenseRow[];
  totals: { pendingPaise: number; approvedPaise: number; paidThisYearPaise: number };
  policy: ExpensePolicy;
};

export type ExpenseListDto = {
  rows: ExpenseRow[];
  counts: Record<ExpenseStatus, number>;
  totalPaise: number;
};

/** Pure: problems with a claim against company policy (empty = fine). Dates are YYYY-MM-DD. */
export function expensePolicyErrors(
  c: { category: string; expenseDate: string; amountPaise: number; receiptFileId?: string | null },
  policy: ExpensePolicy,
  today: string,
): Record<string, string> {
  const errs: Record<string, string> = {};
  const cat = policy.categories.find((x) => x.key === c.category && x.active !== false);
  if (!cat) errs.category = 'Choose a category from the list';
  if (c.expenseDate > today) errs.expenseDate = "You can't claim an expense from the future";
  else {
    const age = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${c.expenseDate}T00:00:00Z`)) / 86_400_000);
    if (age > policy.maxAgeDays) errs.expenseDate = `Expenses older than ${policy.maxAgeDays} days can't be claimed`;
  }
  if (cat?.maxPerClaimPaise != null && c.amountPaise > cat.maxPerClaimPaise) errs.amountPaise = `${cat.label} claims are limited to ${formatINR(cat.maxPerClaimPaise, { decimals: true })} per claim`;
  if (!c.receiptFileId && c.amountPaise > policy.receiptRequiredAbovePaise) errs.receiptFileId = 'Attach the receipt';
  return errs;
}
