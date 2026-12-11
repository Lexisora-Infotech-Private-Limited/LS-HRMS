/**
 * Pure business rules for the work domain (unit-tested in work.rules.spec.ts):
 * progress, project health, task transitions + git side effects, board access, intern aggregates.
 */

export type TaskStatus = 'OPEN' | 'ALLOTTED' | 'WIP' | 'DEV_COMPLETED' | 'QA' | 'DONE' | 'CANCELLED';
export type ProjectStatus = 'PLANNING' | 'ACTIVE' | 'ON_HOLD' | 'COMPLETED' | 'ARCHIVED' | 'CANCELLED';
export type ProjectHealth = 'NA' | 'ON_TRACK' | 'AT_RISK' | 'OFF_TRACK';

export const COLUMN_ORDER: TaskStatus[] = ['OPEN', 'ALLOTTED', 'WIP', 'DEV_COMPLETED', 'QA', 'DONE'];
/** WIP is shown as "In progress" (the stored value stays WIP). Same as TASK_STATUS_LABELS in shared. */
export const STATUS_LABEL: Record<TaskStatus, string> = {
  OPEN: 'Open',
  ALLOTTED: 'Allotted',
  WIP: 'In progress',
  DEV_COMPLETED: 'Dev completed',
  QA: 'QA',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
};

/** Weight of each status towards project progress (TenantWorkSettings defaults). */
export const PROGRESS_WEIGHTS: Record<TaskStatus, number> = {
  OPEN: 0,
  ALLOTTED: 0,
  WIP: 0.25,
  DEV_COMPLETED: 0.7,
  QA: 0.9,
  DONE: 1,
  CANCELLED: 0,
};

export const DAY_MS = 86_400_000;

// ── Progress ───────────────────────────────────────────────────────────────

/**
 * Progress % = Σ(taskEstimate × weight[status]) / Σ taskEstimate over non-cancelled, non-standing tasks.
 * If the project budget is larger than the tasks broken down so far, the un-broken-down budget counts
 * as not started (denominator = max(Σ estimates, budget)). With no estimates at all, a count-based
 * fraction with the same weights is used. Rounded half-up to an integer.
 * A finished project (Completed, or Archived — which is only reachable from Completed) is 100 %:
 * budget that was never broken into tasks is no longer "not started" once the project is closed (M14).
 */
export function computeProgress(
  tasks: { status: TaskStatus; estimatedMinutes: number | null; isStanding?: boolean }[],
  budgetMinutes = 0,
  projectStatus?: ProjectStatus,
): number {
  if (projectStatus === 'COMPLETED' || projectStatus === 'ARCHIVED') return 100;
  const live = tasks.filter((t) => t.status !== 'CANCELLED' && !t.isStanding);
  if (!live.length) return 0;
  const sumEst = live.reduce((s, t) => s + (t.estimatedMinutes ?? 0), 0);
  if (sumEst <= 0) {
    const w = live.reduce((s, t) => s + PROGRESS_WEIGHTS[t.status], 0);
    return Math.round((w / live.length) * 100);
  }
  const earned = live.reduce((s, t) => s + (t.estimatedMinutes ?? 0) * PROGRESS_WEIGHTS[t.status], 0);
  const denom = Math.max(sumEst, budgetMinutes || 0);
  return Math.min(100, Math.round((earned / denom) * 100 + 1e-9));
}

// ── Health ─────────────────────────────────────────────────────────────────

export type HealthOptions = {
  /** AT_RISK when burn − progress exceeds this (0.15 = logged 15 points ahead of progress). */
  burnGap: number;
  /** AT_RISK when the deadline is within this many days and progress is below `nearProgressPct`. */
  nearDays: number;
  nearProgressPct: number;
  /** AT_RISK when time elapsed − progress exceeds this and the deadline is ≤ 30 days away. */
  elapsedGap: number;
};
export const DEFAULT_HEALTH: HealthOptions = { burnGap: 0.15, nearDays: 14, nearProgressPct: 80, elapsedGap: 0.15 };

export function computeHealth(
  p: { status: ProjectStatus; estimatedMinutes: number; loggedMinutes: number; progressPct: number; startDate: Date | null; deadline: Date | null },
  today: Date,
  opts: HealthOptions = DEFAULT_HEALTH,
): { health: ProjectHealth; reason: string | null } {
  if (p.status !== 'ACTIVE') return { health: 'NA', reason: null };
  const progress = p.progressPct / 100;
  const burn = p.estimatedMinutes > 0 ? p.loggedMinutes / p.estimatedMinutes : null;
  const daysLeft = p.deadline ? Math.round((p.deadline.getTime() - today.getTime()) / DAY_MS) : null;
  const pct = (x: number) => `${Math.round(x * 100)}%`;

  if (daysLeft !== null && daysLeft < 0 && p.progressPct < 100) {
    return { health: 'OFF_TRACK', reason: `Deadline passed ${-daysLeft} day${daysLeft === -1 ? '' : 's'} ago at ${p.progressPct}% progress` };
  }
  if (burn !== null && burn > 1 && progress < 0.9) {
    return { health: 'OFF_TRACK', reason: `Logged ${pct(burn)} of estimate vs ${p.progressPct}% progress` };
  }
  if (burn !== null && burn - progress > opts.burnGap + 1e-9) {
    return { health: 'AT_RISK', reason: `Logged ${pct(burn)} of estimate vs ${p.progressPct}% progress` };
  }
  if (daysLeft !== null && daysLeft <= opts.nearDays && p.progressPct < opts.nearProgressPct) {
    return { health: 'AT_RISK', reason: `Deadline in ${daysLeft} day${daysLeft === 1 ? '' : 's'} with ${p.progressPct}% progress` };
  }
  if (p.startDate && p.deadline && daysLeft !== null && daysLeft <= 30) {
    const span = p.deadline.getTime() - p.startDate.getTime();
    if (span > 0) {
      const elapsed = Math.min(1, Math.max(0, (today.getTime() - p.startDate.getTime()) / span));
      if (elapsed - progress > opts.elapsedGap + 1e-9) {
        return { health: 'AT_RISK', reason: `${pct(elapsed)} of the schedule elapsed vs ${p.progressPct}% progress` };
      }
    }
  }
  return { health: 'ON_TRACK', reason: null };
}

/** Wireframe "Status" column: health when active, else the lifecycle status. */
export function projectStatusLabel(status: ProjectStatus, health: ProjectHealth): string {
  if (status === 'ACTIVE') {
    if (health === 'AT_RISK') return 'At risk';
    if (health === 'OFF_TRACK') return 'Off track';
    return 'On track';
  }
  return { PLANNING: 'Planning', ON_HOLD: 'On hold', COMPLETED: 'Completed', ARCHIVED: 'Archived', CANCELLED: 'Cancelled', ACTIVE: 'Active' }[status];
}

/** Logged time just reached the task's estimate (100%) — notify once, on the crossing only. */
export function crossedEstimate(before: number, after: number, estimatedMinutes: number | null | undefined): boolean {
  return !!estimatedMinutes && estimatedMinutes > 0 && before < estimatedMinutes && after >= estimatedMinutes;
}

// ── Billable KPI ───────────────────────────────────────────────────────────

/**
 * Projects KPI "Billable hours this month": every billable client project (not internal), whatever its
 * status today — a project cancelled, completed or archived later in the month still had billable work
 * logged in it. Which hours count is decided by the month's time entries (WorkMetrics.billableMinutes);
 * ₹ = minutes × (project rate ?? client default rate) / 60 per project, so hours and ₹ cover the same set.
 */
export function billableTotals(
  projects: { id: string; name: string; billable: boolean; isInternal: boolean; ratePerHourPaise: number | null; clientRatePerHourPaise: number | null }[],
  minutesByProject: ReadonlyMap<string, number>,
): { minutes: number; paise: number; rateMissing: string[] } {
  let minutes = 0;
  let paise = 0;
  const rateMissing: string[] = [];
  for (const p of projects) {
    if (!p.billable || p.isInternal) continue;
    const min = minutesByProject.get(p.id) ?? 0;
    const rate = p.ratePerHourPaise ?? p.clientRatePerHourPaise ?? null;
    minutes += min;
    if (rate == null) {
      if (min > 0) rateMissing.push(p.name);
      continue;
    }
    paise += Math.round((min * rate) / 60);
  }
  return { minutes, paise, rateMissing };
}

// ── Git naming ─────────────────────────────────────────────────────────────

/** "feature/{key}" + "AT-101" → "feature/at-101" (lowercased, slug-safe, ≤ 100 chars). */
export function branchName(key: string, pattern = 'feature/{key}'): string {
  const raw = pattern.replace(/\{key\}/g, key.toLowerCase()).replace(/\{KEY\}/g, key.toLowerCase());
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-/]+|[-/]+$/g, '')
    .slice(0, 100);
}

export function mrTitle(key: string, title: string, pattern = '{KEY}: {title}'): string {
  return pattern.replace(/\{KEY\}/g, key).replace(/\{key\}/g, key.toLowerCase()).replace(/\{title\}/g, title).slice(0, 255);
}

/** Task keys mentioned in a commit message or branch name ("AT-101 fix pdf", "feature/at-101"). */
export function taskKeysIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b([A-Za-z]{2,6})-(\d{1,6})\b/g)) out.add(`${m[1]!.toUpperCase()}-${m[2]}`);
  return [...out];
}

// ── Transitions ────────────────────────────────────────────────────────────

export type TransitionPlan = {
  /** Git side effect to run after the status change commits. */
  git: 'branch' | 'mr' | 'none';
  /** Field changes besides status. */
  set: {
    startedAt?: Date;
    devCompletedAt?: Date | null;
    qaAt?: Date;
    doneAt?: Date | null;
    assigneeEmployeeId?: string | null;
  };
  backward: boolean;
  /** Dev completed / QA / Done → In progress. */
  rework: boolean;
};

/**
 * What happens when a card moves `from` → `to`:
 *  - to WIP: create the feature branch from the target branch (GitLab adapter); startedAt only the first time
 *  - to DEV_COMPLETED: ensure the branch and open (or reuse) a merge request
 *  - back to WIP from Dev completed / QA / Done (rework): devCompletedAt is cleared
 *  - to OPEN: the card is unassigned; leaving OPEN without an assignee assigns the mover
 *  - status timestamps are stamped; leaving DONE clears doneAt
 */
export function planTransition(input: {
  from: TaskStatus;
  to: TaskStatus;
  hasRepo: boolean;
  assigneeEmployeeId: string | null;
  moverEmployeeId: string | null;
  startedAt: Date | null;
  now: Date;
}): TransitionPlan {
  const { from, to, now } = input;
  const set: TransitionPlan['set'] = {};
  const rework = to === 'WIP' && (from === 'DEV_COMPLETED' || from === 'QA' || from === 'DONE');
  if (to === 'WIP' && !input.startedAt) set.startedAt = now;
  if (rework) set.devCompletedAt = null;
  if (to === 'DEV_COMPLETED') set.devCompletedAt = now;
  if (to === 'QA') set.qaAt = now;
  if (to === 'DONE') set.doneAt = now;
  if (from === 'DONE' && to !== 'DONE') set.doneAt = null;
  if (to === 'OPEN') set.assigneeEmployeeId = null;
  else if (!input.assigneeEmployeeId && input.moverEmployeeId) set.assigneeEmployeeId = input.moverEmployeeId;

  let git: TransitionPlan['git'] = 'none';
  if (input.hasRepo && from !== to) {
    if (to === 'WIP' && from !== 'DEV_COMPLETED' && from !== 'QA' && from !== 'DONE') git = 'branch';
    else if (to === 'DEV_COMPLETED') git = 'mr';
  }
  const backward = COLUMN_ORDER.indexOf(to) < COLUMN_ORDER.indexOf(from);
  return { git, set, backward, rework };
}

// ── Timer (desktop tracker) ────────────────────────────────────────────────

/**
 * The timer runs only on In progress cards:
 *  - into In progress (Allotted → In progress, or rework from Dev completed / QA): start the assignee's timer
 *  - out of In progress, or any move of a card a tracker is timing: stop it
 */
export function timerAction(from: TaskStatus, to: TaskStatus, running: boolean): 'start' | 'stop' | 'none' {
  if (from === to) return 'none';
  if (to === 'WIP') return 'start';
  if (from === 'WIP' || running) return 'stop';
  return 'none';
}

export type AssigneeTimerState = { hasDevice: boolean; punchedIn: boolean; onBreak: boolean };

/** Toast for a start: "Timer started on AT-101", or why it starts later. */
export function timerStartMessage(key: string, state: AssigneeTimerState, assignee: { isMover: boolean; short: string }): string {
  const who = assignee.isMover ? 'you' : assignee.short;
  if (!state.hasDevice) return `${key} is In progress · no desktop tracker is paired for ${who}, so no time is tracked`;
  if (!state.punchedIn) return `${key} is In progress · the timer starts when ${who} punch${assignee.isMover ? '' : 'es'} in`;
  if (state.onBreak) return `${key} is In progress · the timer starts when ${assignee.isMover ? 'your' : `${assignee.short}’s`} break ends`;
  return assignee.isMover ? `Timer started on ${key}` : `Timer started on ${key} for ${assignee.short}`;
}

/** Toast for a stop: "AT-101 timer stopped · 9:45 used of 8h estimate". */
export function timerStopMessage(key: string, spent: string, estimate: string | null): string {
  return `${key} timer stopped · ${spent} used${estimate ? ` of ${estimate} estimate` : ''}`;
}

// ── Move links ─────────────────────────────────────────────────────────────

/**
 * Columns this viewer may move a card to. This is the only move rule: the board's ← / → links, drag
 * and drop, the task drawer's "Move to…" and the API all use it.
 *  - one step at a time (Open → Allotted → In progress → Dev completed → QA → Done): nobody skips QA
 *  - nothing on a read-only board or for cards the viewer can't move
 *  - back to Open only for the board lead or the assignee
 *  - out of Open without an assignee only when the viewer is on the board (they become the assignee)
 *  - QA → Done (passing QA) only for a QA reviewer, and never on a card assigned to yourself
 */
export function allowedMoves(input: {
  status: TaskStatus;
  canManage: boolean;
  canView: boolean;
  locked: boolean;
  assigneeEmployeeId: string | null;
  me: string | null;
  /** Board members (department lead + allocated); undefined = not checked. */
  boardPeople?: ReadonlySet<string>;
  /** May pass or fail QA on this project (see WorkAccessService.qaTeam). */
  qaReviewer?: boolean;
}): TaskStatus[] {
  const { status, assigneeEmployeeId, me } = input;
  if (input.locked || !canMoveTask(input)) return [];
  // A cancelled task is restored to Open by the board lead, then walks the columns again.
  if (status === 'CANCELLED') return input.canManage ? ['OPEN'] : [];
  const i = COLUMN_ORDER.indexOf(status);
  if (i < 0) return [];
  const out: TaskStatus[] = [];
  const back = COLUMN_ORDER[i - 1];
  const forward = COLUMN_ORDER[i + 1];
  if (back && !(back === 'OPEN' && assigneeEmployeeId && !input.canManage && assigneeEmployeeId !== me)) out.push(back);
  // Passing QA needs a second pair of eyes: a reviewer, and not the person the card is assigned to.
  const canPassQa = !!input.qaReviewer && !(assigneeEmployeeId && assigneeEmployeeId === me);
  if (forward && !(status === 'QA' && !canPassQa)) {
    const pickUp = !assigneeEmployeeId;
    const canPickUp = !!me && (!input.boardPeople || input.boardPeople.has(me));
    if (!pickUp || canPickUp) out.push(forward);
  }
  return out;
}

/**
 * Who reviews QA on a project:
 *  - the project has a QA board (the QA department's lead or anyone allocated to it) → that QA team,
 *    plus managers who see every board;
 *  - no QA board → the board lead (department lead / project lead) and managers.
 * Nobody passes QA on their own card (allowedMoves), whatever their role.
 */
export function isQaReviewer(input: { viewAll: boolean; canManage: boolean; me: string | null; qaTeam: ReadonlySet<string> }): boolean {
  if (input.viewAll) return true;
  if (input.qaTeam.size) return !!input.me && input.qaTeam.has(input.me);
  return input.canManage;
}

/** Toast copy for a move (wireframe: "AT-102 → Dev completed · pushed to GitLab (feature/at-102)", "AT-106 closed"). */
export function moveMessage(key: string, to: TaskStatus, git: { action: 'branch' | 'mr' | 'none'; status: string; branch?: string | null; targetBranch?: string }): string {
  if (to === 'DONE') return `${key} closed`;
  const label = STATUS_LABEL[to];
  if (git.action === 'mr') {
    if (git.status === 'SYNCED') return `${key} → ${label} · pushed to GitLab (${git.branch})`;
    if (git.status === 'FAILED') return `${key} → ${label} · GitLab sync failed, retry from the card`;
  }
  if (git.action === 'branch' && git.status === 'SYNCED') return `${key} → ${label} · branch ${git.branch} created from ${git.targetBranch ?? 'develop'}`;
  return `${key} → ${label}`;
}

/** The GitLab part of a move toast, to follow a timer message ("pushed to GitLab (feature/at-101)"). */
export function gitNote(git: { action: 'branch' | 'mr' | 'none'; status: string; branch?: string | null; targetBranch?: string }): string | null {
  if (git.action === 'mr') {
    if (git.status === 'SYNCED') return `pushed to GitLab (${git.branch})`;
    if (git.status === 'FAILED') return 'GitLab sync failed, retry from the card';
  }
  if (git.action === 'branch') {
    if (git.status === 'SYNCED') return `branch ${git.branch} created from ${git.targetBranch ?? 'develop'}`;
    if (git.status === 'FAILED') return 'GitLab branch failed, retry from the card';
  }
  return null;
}

// ── Board access ───────────────────────────────────────────────────────────

export type BoardAccessInput = {
  /** Holds tasks.viewAllBoards (manager, admin). */
  viewAll: boolean;
  /** Department.leadEmployeeId === me for the board's department. */
  isDeptLead: boolean;
  /** Allocated by the department lead (BoardMember row). */
  isAllocated: boolean;
  /** Project lead: sees and manages every board of their own project (allocating people stays with the department lead). */
  isProjectLead: boolean;
};

export function boardAccess(a: BoardAccessInput): { canView: boolean; canManage: boolean; canAllocate: boolean } {
  const canView = a.viewAll || a.isDeptLead || a.isAllocated || a.isProjectLead;
  return {
    canView,
    canManage: a.viewAll || a.isDeptLead || a.isProjectLead,
    // The project lead staffs every board of their own project (not only the department lead).
    canAllocate: a.viewAll || a.isDeptLead || a.isProjectLead,
  };
}

/** Members may move their own cards or pick up unassigned ones; board managers move anything; QA reviewers move cards in QA. */
export function canMoveTask(input: { canManage: boolean; canView: boolean; assigneeEmployeeId: string | null; me: string | null; status?: TaskStatus; qaReviewer?: boolean }): boolean {
  if (!input.canView) return false;
  if (input.canManage) return true;
  if (input.status === 'QA' && input.qaReviewer) return true;
  if (!input.me) return false;
  return input.assigneeEmployeeId === null || input.assigneeEmployeeId === input.me;
}

/**
 * Who may cancel a card: board managers (department lead, project lead, manager/admin), or the person who
 * raised it while it is still Open, or Allotted to themselves and not started (a card added by mistake).
 * The assignee alone cannot: they ask the lead. Standing tasks and already-cancelled cards have nothing to
 * cancel. The drawer's button and the server check both use this, so the button only shows when the click will work.
 */
export function canCancelTask(input: { canManage: boolean; me: string | null; reporterEmployeeId: string | null; assigneeEmployeeId?: string | null; status: TaskStatus; isStanding: boolean }): boolean {
  if (input.isStanding || input.status === 'CANCELLED') return false;
  if (input.canManage) return true;
  if (!input.me || input.reporterEmployeeId !== input.me) return false;
  return input.status === 'OPEN' || (input.status === 'ALLOTTED' && input.assigneeEmployeeId === input.me);
}

// ── Formatting helpers ─────────────────────────────────────────────────────

/** "Priya Sharma" → "Priya S." */
export function shortName(full: string | null | undefined): string {
  if (!full) return '—';
  const [first, ...rest] = full.trim().split(/\s+/);
  const last = rest.pop();
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first!;
}

/** Suggest a project key from its name: "Atlas CRM" → "AT", "Orbit HR portal" → "OR". */
export function suggestKey(name: string, taken: Set<string> = new Set()): string {
  const letters = name.toUpperCase().replace(/[^A-Z ]/g, '');
  const words = letters.split(/\s+/).filter(Boolean);
  const candidates: string[] = [];
  const first = words[0] ?? 'PR';
  candidates.push(first.slice(0, 2));
  if (words.length > 1) candidates.push(words.map((w) => w[0]).join('').slice(0, 4));
  candidates.push(first.slice(0, 3), first.slice(0, 4));
  for (const c of candidates) if (c.length >= 2 && !taken.has(c)) return c;
  for (let i = 0; i < 26; i++) {
    const c = first.slice(0, 2) + String.fromCharCode(65 + i);
    if (!taken.has(c)) return c;
  }
  return 'PRJ';
}

// ── Archive ────────────────────────────────────────────────────────────────

export type ArchiveAccessKey = 'LEADS_ONLY' | 'ALL_DEVELOPERS';

/**
 * Archive access levels a viewer may open (null = all). `archive.view` (leads, managers, admin)
 * opens everything; any other employee with `projects.view` only "All developers" items.
 */
export function archiveAccessLevels(p: { canViewArchive: boolean; canViewProjects: boolean }): ArchiveAccessKey[] | null {
  if (p.canViewArchive) return null;
  return p.canViewProjects ? ['ALL_DEVELOPERS'] : [];
}

export function canOpenArchiveItem(access: string, p: { canViewArchive: boolean; canViewProjects: boolean }): boolean {
  const levels = archiveAccessLevels(p);
  return levels === null || levels.includes(access as ArchiveAccessKey);
}

/**
 * Client-vault documents (contracts, NDAs) — same rule everywhere: the live project page, the archive
 * drawer, archive downloads and /files. `vaultPerms` is CLIENT_VAULT_PERMS from shared.
 */
export function canSeeClientVault<P extends string>(vaultPerms: readonly P[], has: (perm: P) => boolean): boolean {
  return vaultPerms.some((perm) => has(perm));
}

// ── Interns ────────────────────────────────────────────────────────────────

/** Relationship scope on an intern's sheet: self, mentor (= reporting manager) or interns.viewAll. */
export function internAccess(a: { viewerEmployeeId: string | null; internId: string; internManagerId: string | null; viewAll: boolean }) {
  const isSelf = !!a.viewerEmployeeId && a.internId === a.viewerEmployeeId;
  const isMentor = !!a.viewerEmployeeId && a.internManagerId === a.viewerEmployeeId;
  return { isSelf, isMentor, canView: isSelf || isMentor || a.viewAll, canScore: isMentor || a.viewAll, canEditOwn: isSelf };
}

/** Fields an intern may change on their own task (status, hours, note); everything else is the mentor's. */
export const INTERN_SELF_FIELDS = ['status', 'hours', 'internNote'] as const;
export function internForbiddenFields(keys: string[]): string[] {
  return keys.filter((k) => !(INTERN_SELF_FIELDS as readonly string[]).includes(k));
}

export type InternStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'DONE' | 'NOT_DONE';

/** Sheet status for an intern's day: Done / In progress / Not started / Not done / Not assigned. */
export function internDayStatus(statuses: InternStatus[], opts: { isPastDay: boolean; afterCutoff: boolean }): { key: string; label: string } {
  if (!statuses.length) return { key: 'NOT_ASSIGNED', label: 'Not assigned' };
  if (statuses.every((s) => s === 'DONE')) return { key: 'DONE', label: 'Done' };
  if (statuses.some((s) => s === 'NOT_DONE')) return { key: 'NOT_DONE', label: 'Not done' };
  if ((opts.isPastDay || opts.afterCutoff) && statuses.some((s) => s !== 'DONE')) return { key: 'NOT_DONE', label: 'Not done' };
  if (statuses.some((s) => s === 'IN_PROGRESS' || s === 'DONE')) return { key: 'IN_PROGRESS', label: 'In progress' };
  return { key: 'ASSIGNED', label: 'Not started' };
}

/** Mean of scores rounded to 1 decimal, or null. */
export function meanScore(scores: (number | null | undefined)[]): number | null {
  const s = scores.filter((x): x is number => typeof x === 'number');
  if (!s.length) return null;
  return Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 10) / 10;
}

/** Monday (YYYY-MM-DD) of the ISO week containing a YYYY-MM-DD date. */
export function weekStartOf(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  return new Date(d.getTime() - dow * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(dateKey: string, n: number): string {
  return new Date(new Date(`${dateKey}T00:00:00Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

/** Next working day (skips Sunday) — for intern carry-over. */
export function nextWorkingDay(dateKey: string): string {
  let d = addDays(dateKey, 1);
  if (new Date(`${d}T00:00:00Z`).getUTCDay() === 0) d = addDays(d, 1);
  return d;
}
