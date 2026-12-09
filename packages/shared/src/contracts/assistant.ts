import { z } from 'zod';

/**
 * AI HR assistant. It answers from the company's published policies and the asker's own data,
 * through tools that each check the asker's permissions. It never sees other employees' records,
 * never makes decisions (disciplinary, pay, approvals), and says so. Off until an admin turns it on.
 */

export const ASSISTANT_MAX_TURNS = 20;
export const ASSISTANT_MAX_CHARS = 4000;

export const assistantTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(ASSISTANT_MAX_CHARS * 3),
});

export const askAssistantSchema = z
  .object({
    /** The conversation so far, oldest first, ending with the new question. Kept in the browser only. */
    turns: z.array(assistantTurnSchema).min(1).max(ASSISTANT_MAX_TURNS),
  })
  .refine((v) => v.turns[v.turns.length - 1]!.role === 'user', { message: 'The last turn must be a question' })
  .refine((v) => v.turns[v.turns.length - 1]!.text.length <= ASSISTANT_MAX_CHARS, { message: `Keep a question under ${ASSISTANT_MAX_CHARS} characters` });
export type AskAssistantInput = z.infer<typeof askAssistantSchema>;

export type AssistantAnswer = {
  text: string;
  /** Labels of the data the answer used, shown under the reply ("Your leave balances", "Policy: Leave policy v3"). */
  sources: string[];
  /** Set when the answer is incomplete or declined. */
  notice: string | null;
};

export const assistantSettingsSchema = z.object({ enabled: z.boolean() });
export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;
export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = { enabled: false };

export type AssistantStatusDto = {
  /** The server has an AI key configured. */
  configured: boolean;
  /** This company has turned the assistant on. */
  enabled: boolean;
  canManage: boolean;
  /** What the assistant can look at for this user (tool labels). */
  canSee: string[];
  suggestions: string[];
};

/** Pure: the starter questions that make sense for what this person can see. */
export function assistantSuggestions(toolNames: string[]): string[] {
  const has = (n: string) => toolNames.includes(n);
  const out: string[] = [];
  if (has('my_leave_balances')) out.push('How many days of annual leave do I have left?');
  if (has('list_policies')) out.push('What does our leave policy say about carrying days over?');
  if (has('my_attendance')) out.push('How many times was I late this month?');
  if (has('upcoming_holidays')) out.push('When is the next company holiday?');
  if (has('my_payslips')) out.push('Why was my last payslip different from the one before?');
  if (has('my_expense_claims')) out.push('Has my last expense claim been paid?');
  if (has('my_approvals_waiting')) out.push('What is waiting for my approval?');
  return out.slice(0, 5);
}
