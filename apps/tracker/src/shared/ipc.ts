import { z } from 'zod';
export { IPC } from './channels';

/**
 * Typed IPC contract between the sandboxed renderer and Electron main.
 * The renderer imports these as *types only*; main validates every command with zod.
 * Tokens and keys never cross this boundary — the renderer only ever sees the view model.
 */

export type TrackerTab = 'track' | 'summary' | 'settings';
export type View = 'boot' | 'login' | 'pair' | 'home';
export type EngineStatus = 'OUT' | 'WORKING' | 'BREAK';
export type IdleCauseView = 'NO_INPUT' | 'LOCK' | 'SUSPEND' | 'APP_NOT_RUNNING';
/** Mirrors TrackerMode in @lexisora/shared: PUNCH (remote / WFH) or MONITOR_ONLY (office staff, biometric punch). */
export type TrackingMode = 'PUNCH' | 'MONITOR_ONLY';
export type Tone = 'tag-neutral' | 'tag-accent' | 'tag-outline';

export type Prefs = { launchAtStartup: boolean; showTrayWidget: boolean; breakReminders: boolean };
export const PREF_KEYS = ['launchAtStartup', 'showTrayWidget', 'breakReminders'] as const;

export const SIMULATIONS = ['idle', 'screenshot', 'offline', 'lock', 'appGap', 'breakReminder', 'clock'] as const;
export type Simulation = (typeof SIMULATIONS)[number];

export const commandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('login'),
    // Optional: the server finds the workspace from the email.
    workspace: z.string().trim().max(200).default(''),
    email: z.string().trim().toLowerCase().email('Enter your official email'),
    password: z.string().min(1, 'Password is required').max(200),
  }),
  z.object({
    type: z.literal('server.set'),
    // "hrms.example.com" is accepted too: http:// is added when no scheme is typed.
    url: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() && !/^https?:\/\//i.test(v.trim()) ? `http://${v.trim()}` : v),
      z.string().trim().url('Enter the server address, e.g. http://hrms.example.com').max(300),
    ),
  }),
  /**
   * "Switch account" on a paired tracker (shared / borrowed PC). First call checks the sign-in and
   * answers CONFIRM_CODES.switchAccount (who is signed in now → who will be); `confirmed` switches.
   */
  z.object({
    type: z.literal('account.switch'),
    workspace: z.string().trim().max(200).default(''),
    email: z.string().trim().toLowerCase().email('Enter your official email'),
    password: z.string().min(1, 'Password is required').max(200),
    confirmed: z.boolean().optional(),
  }),
  /** Answer to the "someone signed in on the web on this PC" pop-up (ViewState.handover). */
  z.object({ type: z.literal('handover.answer'), accept: z.boolean() }),
  z.object({ type: z.literal('pair.poll') }),
  z.object({ type: z.literal('pair.newCode') }),
  z.object({ type: z.literal('pair.copyCode') }),
  z.object({ type: z.literal('pair.cancel') }),
  z.object({ type: z.literal('punchIn') }),
  /** The "Start your day?" pop-up shown at PC start-up / wake: punch in, or not now. */
  z.object({ type: z.literal('startPrompt'), action: z.enum(['punchIn', 'dismiss']) }),
  /** The "Your shift time is complete" pop-up: keep working, or punch out now. */
  z.object({ type: z.literal('shiftDone'), action: z.enum(['continue', 'punchOut']) }),
  /** The "You haven't punched out" pop-up shown when Windows shuts down / signs out while punched in. */
  z.object({ type: z.literal('shutdownAsk'), action: z.enum(['punchOut', 'break', 'keep']) }),
  z.object({ type: z.literal('punchOut'), confirmed: z.boolean().optional() }),
  z.object({ type: z.literal('attach') }),
  z.object({ type: z.literal('break.toggle') }),
  z.object({ type: z.literal('task.switch'), taskId: z.string().min(1).max(100) }),
  z.object({
    type: z.literal('idle.resolve'),
    resolution: z.enum(['WORKING', 'BREAK', 'IDLE']),
    note: z.string().trim().max(140).optional(),
    /** "Mark as idle" with a reason: sent as a claim (resolution WORKING) of type IDLE. */
    claimType: z.enum(['WORKING', 'IDLE']).optional(),
  }),
  /** Idle dialog "Internal meeting": fetch the coworker list for the picker. */
  z.object({ type: z.literal('idle.coworkers') }),
  z.object({ type: z.literal('tab'), tab: z.enum(['track', 'summary', 'settings']) }),
  /** "Add to weekly timesheet": checkpoint + force sync + confirm the day. */
  z.object({ type: z.literal('sync.force') }),
  z.object({ type: z.literal('pref.set'), key: z.enum(PREF_KEYS), value: z.boolean() }),
  z.object({
    type: z.literal('signOut'),
    confirmed: z.boolean().optional(),
    discard: z.literal('UNPAIR').optional(),
  }),
  z.object({ type: z.literal('window'), action: z.enum(['minimize', 'maximize', 'close']) }),
  z.object({ type: z.literal('widget'), action: z.enum(['open', 'close', 'toggle']) }),
  z.object({ type: z.literal('open'), tab: z.enum(['track', 'summary', 'settings']).optional() }),
  z.object({ type: z.literal('copyDiagnostics') }),
  z.object({ type: z.literal('update.open') }),
  z.object({ type: z.literal('update.check') }),
  /** Settings → "Install now" for a downloaded update (refused while punched in: it installs after punch out). */
  z.object({ type: z.literal('update.install') }),
  z.object({ type: z.literal('simulate'), kind: z.enum(SIMULATIONS) }),
]);
export type Command = z.infer<typeof commandSchema>;

export type CommandResult<T = unknown> =
  | { ok: true; data?: T; message?: string }
  | { ok: false; code: string; error: string; meta?: Record<string, unknown> };

export { CONFIRM_CODES } from './channels';

export type TaskRow = {
  id: string;
  key: string;
  title: string;
  projectName: string;
  time: string;
  seconds: number;
  active: boolean;
};

export type TimelineBar = { kind: 'WORK' | 'BREAK' | 'IDLE' | 'IDLE_WORK' | 'GAP'; flex: number; label: string };

export type LogLine = { t: string; m: string };

export type SettingsRow = {
  key: string;
  label: string;
  note: string;
  value: string;
  tone: Tone;
  toggle?: keyof Prefs;
  action?: 'copyDiagnostics' | 'update.open' | 'update.install';
  disabled?: boolean;
  hint?: string;
};

/** Idle dialog "Internal meeting" picker entry (`idle.coworkers` command result). */
export type CoworkerOption = { id: string; name: string };

/**
 * One idle popup button (Admin › Idle reasons). A group (no `resolution`) opens its `children`;
 * an option resolves the idle time as `resolution`, after a coworker pick / note if asked.
 */
export type IdleReasonView = {
  id: string;
  label: string;
  resolution?: 'WORKING' | 'BREAK' | 'IDLE';
  note: 'NONE' | 'OPTIONAL' | 'REQUIRED';
  pickCoworker: boolean;
  children?: IdleReasonView[];
};

export type IdleDialogView = {
  cause: IdleCauseView;
  title: string;
  body: string;
  since: string;
  until: string | null;
  claimsAllowed: boolean;
  /** The popup's buttons for this employee. */
  reasons: IdleReasonView[];
};

export type StartPromptView = {
  title: string;
  body: string;
  /** false for biometric (monitor-only) staff: they punch in at the sensor, so only "OK" is offered. */
  canPunch: boolean;
  /** Punch in can't go through right now (offline too long / update required). */
  blocked: string | null;
};

/** "Your shift time is complete — continue or punch out?" (once a day). */
export type ShiftDoneView = {
  title: string;
  body: string;
  /** false for biometric (monitor-only) sessions: they punch out at the sensor, so only "OK" is offered. */
  canPunch: boolean;
};

/** Windows is shutting down / signing out while still punched in: "punch out or take a break?". */
export type ShutdownAskView = {
  title: string;
  body: string;
  /** "shut down" / "sign out": what to do again once answered. */
  again: string;
};

export type ViewState = {
  view: View;
  tab: TrackerTab;
  isDev: boolean;
  appVersion: string;
  serverUrl: string;
  /** HH:mm IST. */
  clock: string;

  login: {
    workspace: string;
    email: string;
    busy: boolean;
    error: string | null;
    notEligible: boolean;
    /** Info banner, e.g. "This device was revoked by HR. Sign in again to pair it." */
    notice: string | null;
  };
  pair: {
    code: string[];
    /** "9:41" countdown. */
    expiresIn: string | null;
    status: 'IDLE' | 'PENDING' | 'AWAITING_HR' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'ERROR';
    deviceLine: string;
    permissions: string;
    busy: boolean;
    error: string | null;
    userName: string | null;
  };

  mode: TrackingMode;
  status: EngineStatus;
  statusLabel: string;
  statusTone: Tone;
  shiftLabel: string;
  workedSec: number;
  worked: string;
  /** "00:14:07": the big live clock, same format and value as the web portal's punch clock. */
  workedClock: string;
  breakTime: string;
  /** Deducted idle + an open idle dialog + "I was working" claims waiting for review. */
  idleTime: string;
  /** The claimed part of idleTime, null when none. */
  idleClaimed: string | null;
  tasks: TaskRow[];
  showTaskSearch: boolean;
  activeTask: { id: string; key: string; title: string } | null;
  idle: IdleDialogView | null;
  /** "Start your day?" pop-up (PC start-up / wake while not punched in). */
  startPrompt: StartPromptView | null;
  /** "Your shift time is complete" pop-up (worked time reached the shift's required time). */
  shiftDone: ShiftDoneView | null;
  /** Windows shutdown / sign-out held while punched in: punch out, take a break, or keep working. */
  shutdownAsk: ShutdownAskView | null;
  punch: {
    /** Punch in blocked (offline too long / update required / not allowed). */
    blocked: string | null;
    helper: string;
    busy: boolean;
  };
  /** A session already open on the server (web / biometric / other desktop) this device can attach to. */
  serverSession: null | { label: string; action: string };
  /** MONITOR_ONLY copy shown instead of the punch buttons. */
  monitorNote: string | null;
  nextShot: string | null;
  lastInput: string;

  summary: {
    title: string;
    byTask: { key: string; title: string; time: string; projectName?: string }[];
    screenshots: number;
    timeline: TimelineBar[];
    canConfirm: boolean;
    confirmHint: string | null;
    confirmedAt: string | null;
  };

  online: boolean;
  queued: number;
  syncing: boolean;
  lastSyncAt: string | null;

  settings: SettingsRow[];
  /** Who is signed in on this tracker (null while signed out). */
  account: null | { name: string; email: string };
  /**
   * Someone else signed in on the web portal on this PC (lexisora-tracker://handover): "switch the
   * tracker to them?" pop-up. `busy` while the switch runs.
   */
  handover: null | { current: string; next: string; punchedIn: boolean; monitorOnly: boolean; busy: boolean; error: string | null };
  prefs: Prefs;
  device: null | { hostname: string; pairedAt: string | null };
  update: null | {
    version: string;
    mandatory: boolean;
    notes: string | null;
    hasUrl: boolean;
    /** Automatic update (Windows): available → downloading → ready → installing, or failed. */
    stage: 'available' | 'downloading' | 'ready' | 'installing' | 'failed';
    progress: number | null;
    error: string | null;
  };
  unpair: { busy: boolean; progress: string | null };
  widget: { open: boolean; lastShot: string | null };
  log: LogLine[];
};

export type ToastMessage = { id: number; text: string; tone?: 'info' | 'error' };

export type ShotToast = { time: string; taskKey: string; blurred: boolean; thumb: string | null; audience: string };
