import { badRequest } from '../../../core/http/errors';
import { isDateKey, isMonthKey } from './time-utils';

/**
 * Query-string checks shared by the time and leave controllers: a value that is absent falls back,
 * a value that is present but wrong is a 400 with a clear message (never a 500 from Prisma / Date).
 */

/** `?date=`: absent → undefined; present → must be a real calendar date (YYYY-MM-DD). */
export function optDateParam(v: string | undefined, name = 'date'): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (!isDateKey(v)) throw badRequest(`${name} must be a real date in the form YYYY-MM-DD`, 'INVALID_DATE');
  return v;
}

/** `?month=`: absent → `fallback`; present → must be YYYY-MM with a month 01–12. */
export function optMonthParam(v: string | undefined, fallback: string, name?: string): string;
export function optMonthParam(v: string | undefined, fallback?: undefined, name?: string): string | undefined;
export function optMonthParam(v: string | undefined, fallback?: string, name = 'month'): string | undefined {
  if (v === undefined || v === '') return fallback;
  if (!isMonthKey(v)) throw badRequest(`${name} must be a real month in the form YYYY-MM`, 'INVALID_MONTH');
  return v;
}

/** Pure: an upper-cased value in `allowed` (or one of `extra`, e.g. ALL), else null. */
export function matchEnum(v: string, allowed: readonly string[], extra: readonly string[] = []): string | null {
  const u = v.trim().toUpperCase();
  return allowed.includes(u) || extra.includes(u) ? u : null;
}

/** `?status=` against an enum (case-insensitive): absent → `fallback`; unknown → 400 listing the values. */
export function enumParam(v: string | undefined, allowed: readonly string[], opts: { name?: string; extra?: readonly string[]; fallback?: string } = {}): string | undefined {
  if (v === undefined || v.trim() === '') return opts.fallback;
  const hit = matchEnum(v, allowed, opts.extra);
  if (!hit) throw badRequest(`${opts.name ?? 'status'} must be one of ${[...allowed, ...(opts.extra ?? [])].join(', ')}`, 'INVALID_QUERY');
  return hit;
}
