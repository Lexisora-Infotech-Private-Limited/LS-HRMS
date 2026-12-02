/**
 * Pure rules for ID card compliance and attendance period locks (spec-time G5, D9).
 * Kept free of Prisma so they are unit-tested directly.
 */

/** Rounded percentage, or null when nothing was counted. */
export function pctOf(yes: number, total: number): number | null {
  if (!total) return null;
  return Math.round((yes / total) * 100);
}

export type IdFigures = { inOffice: number; checked: number; wearing: number; wearingPct: number; missing: number; unchecked: number };

/**
 * Day KPIs. inOffice = distinct employees in office by punch, plus anyone checked at the desk
 * (a host who has not punched yet still counts as present in the building).
 * Wearing % is over the checked population; unchecked = in office by punch but not checked yet.
 */
export function idDayFigures(inOfficeIds: string[], checks: { employeeId: string; wearing: boolean }[]): IdFigures {
  const office = new Set(inOfficeIds);
  const checked = new Set(checks.map((c) => c.employeeId));
  const wearing = checks.filter((c) => c.wearing).length;
  return {
    inOffice: new Set([...office, ...checked]).size,
    checked: checks.length,
    wearing,
    wearingPct: pctOf(wearing, checks.length) ?? 0,
    missing: checks.length - wearing,
    unchecked: [...office].filter((id) => !checked.has(id)).length,
  };
}

/** Month compliance delta in percentage points ("+2% vs Aug"). */
export function complianceDelta(month: number | null, prev: number | null): number | null {
  return month != null && prev != null ? month - prev : null;
}

/**
 * Validation for locking a month: no future months, `upTo` inside the month and not after today.
 * Returns the user-facing error or null.
 */
export function lockRangeError(month: string, upTo: string | undefined, today: string): string | null {
  if (!/^\d{4}-\d{2}$/.test(month)) return 'Choose a month';
  if (month > today.slice(0, 7)) return "You can't lock a future month";
  // Today is still being worked (people punch out later): the running month locks up to yesterday at most.
  if (month === today.slice(0, 7) && today.endsWith('-01')) return 'Nothing to lock yet · the month started today';
  if (upTo) {
    if (upTo.slice(0, 7) !== month) return 'Lock date must fall in the chosen month';
    if (upTo > today) return "You can't lock days that haven't happened yet";
    if (upTo === today) return "You can't lock today · people still need to punch out. Lock up to yesterday";
  }
  return null;
}

/** "2026-09-29" → "2026-09-28". */
function dayBefore(key: string): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** Last day to lock by default: month end, or yesterday when locking the running month. */
export function defaultLockUpTo(month: string, monthEnd: string, today: string): string {
  return month === today.slice(0, 7) && today <= monthEnd ? dayBefore(today) : monthEnd;
}

/**
 * Server-side cap for any lock (HR or payroll): never today or later, so open sessions can still be
 * punched out. Returns the capped date, or null when nothing in the month has finished yet.
 */
export function clampLockUpTo(month: string, upTo: string, today: string): string | null {
  const capped = upTo >= today ? dayBefore(today) : upTo;
  return capped.slice(0, 7) === month ? capped : null;
}

/** An active period lock: `month` "YYYY-MM" locked from its 1st up to (and including) `lockedUpTo`. */
export type ActiveLock = { month: string; lockedUpTo: string };

/** The earliest of `dates` ("YYYY-MM-DD") that falls in an active lock, or null when all are open. */
export function firstLockedDate(dates: string[], locks: ActiveLock[]): string | null {
  const upTo = new Map(locks.map((l) => [l.month, l.lockedUpTo]));
  const hit = [...new Set(dates)].sort().find((d) => {
    const u = upTo.get(d.slice(0, 7));
    return !!u && d <= u;
  });
  return hit ?? null;
}

/**
 * Lock state of a month for its header: fully locked (up to the month end or later), or locked only
 * up to a day inside it (payroll / HR locked "up to the 15th") — then `lockedUpTo` says which day.
 */
export function monthLockState(lockedUpTo: string | null, monthEnd: string): { locked: boolean; lockedUpTo: string | null } {
  if (!lockedUpTo) return { locked: false, lockedUpTo: null };
  return { locked: lockedUpTo >= monthEnd, lockedUpTo };
}

/**
 * What a badge scan (USB scanner / camera QR) yields → the card's verify token (or an emp code).
 * Accepts the printed verify URL (`…/id-cards/verify/<token>`), vCard/scan URLs or a bare token.
 */
export function parseBadgeToken(scanned: string): string {
  const t = scanned.trim();
  const verify = /\/verify\/([\w-]+)/.exec(t);
  if (verify) return verify[1]!;
  const url = /\/(?:vcard|id-cards?|idcards?)\/(?:scan\/)?([\w-]+)/.exec(t);
  return url?.[1] ?? t;
}
