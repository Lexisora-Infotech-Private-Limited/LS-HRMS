import type { CreateExpenseInput, DecideExpenseInput, ExpenseListDto, ExpenseMineDto, ExpensePolicy, ExpenseRow, MarkExpensePaidInput } from '@lexisora/shared';
import { get, post, put } from '@/lib/api';

/** Expense claims (claim → approve → paid with payroll or outside it). */
export const expenseKeys = {
  all: ['expenses'] as const,
  mine: ['expenses', 'mine'] as const,
  list: (scope: string, status: string, month: string) => ['expenses', 'list', scope, status, month] as const,
  policy: ['expenses', 'policy'] as const,
};

export const expenseApi = {
  mine: () => get<ExpenseMineDto>('/expenses/mine'),
  list: (scope: 'team' | 'all', status: string, month?: string) => get<ExpenseListDto>('/expenses', { scope, status, ...(month ? { month } : {}) }),
  create: (b: CreateExpenseInput) => post<ExpenseRow>('/expenses', b),
  cancel: (id: string) => post<ExpenseRow>(`/expenses/${id}/cancel`),
  decide: (id: string, b: DecideExpenseInput) => post<ExpenseRow>(`/expenses/${id}/decide`, b),
  markPaid: (id: string, b: MarkExpensePaidInput) => post<ExpenseRow>(`/expenses/${id}/mark-paid`, b),
  policy: () => get<ExpensePolicy>('/expenses/policy'),
  savePolicy: (b: ExpensePolicy) => put<ExpensePolicy>('/expenses/policy', b),
};
