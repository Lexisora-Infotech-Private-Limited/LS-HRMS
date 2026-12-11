import { app, clipboard, dialog, powerMonitor, screen, shell as electronShell, type MenuItemConstructorOptions } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type {
  PairStatusResponse,
  ScreenshotMeta,
  TrackerBreakCommand,
  TrackerCoworker,
  TrackerEvent,
  TrackerIdlePrompt,
  TrackerIdleResolveCommand,
  TrackerLoginResponse,
  TrackerMode,
  TrackerPunchInput,
  TrackerSwitchResponse,
  TrackerTask,
  TrackerToday,
} from '@lexisora/shared';
import { TRACKER_PROTOCOL, TRACKER_WEB_SIGNIN_PATH } from '@lexisora/shared';
import { clock, compareVersions, hm, hms, istDayKey, shortDate } from '@tracker-shared/format';
import {
  CONFIRM_CODES,
  commandSchema,
  type Command,
  type CommandResult,
  type ShotToast,
  type Simulation,
  type TrackerTab,
  type View,
  type ViewState,
} from '@tracker-shared/ipc';
import { Connectivity } from '../engine/backoff';
import { TrustedClock, formatDrift, type ClockChange } from '../engine/clock';
import { TrackerEngine, type EngineSnapshot } from '../engine/engine';
import { combine, computeTotals, localSpans, timelineFromSpans, type Bar, type DayTotals, type TimelineSpan } from '../engine/summary';
import { EngineError, type EngineConfig, type EngineEvent, type EngineOutput, type Segment } from '../engine/types';
import { ApiClient, ApiError, isLoopback, normalizeServerUrl, type LatestRelease } from '../services/api-client';
import { canInstallNow, installerName, launchInstaller, updatesDir, verifyInstaller, type UpdateStage } from '../services/updater';
import type { KeyProtector } from '../services/crypto-box';
import { OutboxStore } from '../services/outbox-store';
import { RealtimeClient } from '../services/realtime';
import { captureScreens } from '../services/screenshots';
import { SyncService } from '../services/sync';
import { DiagLog } from './log';
import { deviceIdentity, persistentDeviceUuid } from './platform';
import { emptyCache, LocalStore, type CacheDoc, type Credentials, type StoredPrefs } from './storage';
import * as vm from './view-model';
import { clockChangeEvent, eventToWire, isPunchEvent, punchInput, segmentToWire } from './wire';

/** The window/tray layer the controller drives (implemented in main/index.ts with real windows). */
export interface UiShell {
  broadcast(state: ViewState): void;
  toast(text: string, tone?: 'info' | 'error'): void;
  showMain(): void;
  hideMain(): void;
  minimizeMain(): void;
  toggleMaximizeMain(): void;
  /** Bring the main window to the front and flash the taskbar button (idle prompt). */
  attention(): void;
  mainFocused(): boolean;
  /** The main window is on screen (not hidden in the tray, not minimized). */
  mainVisible(): boolean;
  widgetOpen(): void;
  widgetClose(): void;
  widgetToggle(): void;
  widgetVisible(): boolean;
  shotToast(shot: ShotToast): void;
  tray(dot: vm.DotState, tooltip: string): void;
  notify(title: string, body: string, onClick?: () => void): void;
  quit(): void;
  /** Normal main window title again (it names the reason while a shutdown is held). */
  resetTitle?(): void;
}

export interface ControllerOptions {
  userData: string;
  appVersion: string;
  isDev: boolean;
  defaultServerUrl: string;
  protector: KeyProtector;
  shell: UiShell;
}

type PairState = {
  pairingToken: string;
  sessionExpiresAt: number;
  login: TrackerLoginResponse;
  workspace: string;
  deviceId: string | null;
  code: string | null;
  codeExpiresAt: number | null;
  permissions: string[];
  status: ViewState['pair']['status'];
  error: string | null;
  busy: boolean;
};

/** Server → device realtime events (TRACKER_SOCKET_EVENTS in packages/shared/src/tracker.ts). */
const SOCKET = {
  policyUpdated: 'policy.updated',
  deviceRevoked: 'device.revoked',
  attendancePunched: 'attendance.punched',
  tasksUpdated: 'tasks.updated',
  syncNow: 'command.syncNow',
  switchTask: 'command.switchTask',
  breakCommand: 'command.break',
  idleResolve: 'command.idleResolve',
} as const;

/** "Punched in on the web portal at 19:08 · tracking started" */
const PUNCH_VIA: Record<string, string> = { WEB: 'on the web portal', MOBILE: 'on the mobile app', DESKTOP: 'on this PC', REGULARIZATION: 'by HR', SYSTEM: 'by HR' };

/** From the task board (TrackerSwitchCommand): start `taskId`, or stop `ifActive` when taskId is null. */
type SwitchCommand = { taskId?: string | null; ifActive?: string | null; key?: string | null; by?: string | null };

const ok = (message?: string): CommandResult => (message ? { ok: true, message } : { ok: true });
const fail = (code: string, error: string, meta?: Record<string, unknown>): CommandResult => ({ ok: false, code, error, ...(meta ? { meta } : {}) });
const toFailure = (e: unknown): CommandResult =>
  e instanceof EngineError || e instanceof ApiError ? fail(e.code, e.message) : fail('ERROR', e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const iso = (ms: number) => new Date(ms).toISOString();
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * Orchestrates the desktop tracker: the pure TrackerEngine (time accounting), the encrypted
 * outbox + SyncService (offline-first delivery), the realtime channel, powerMonitor signals,
 * screenshots, notifications and the view model pushed to the renderer windows.
 */
export class TrackerController {
  /** Dev "Change PC clock" simulation: added to the wall clock the TrustedClock reads. */
  private simClockSkewMs = 0;
  /**
   * Every timestamp the tracker records comes from here: the PC clock, kept continuous when
   * someone changes it (CLOCK_CHANGE, spec T5 §5). Declared before anything that reads time.
   */
  private readonly clock = new TrustedClock({ wall: () => Date.now() + this.simClockSkewMs, mono: () => performance.now() });
  private readonly local: LocalStore;
  private readonly store: OutboxStore;
  private readonly api: ApiClient;
  private readonly conn = new Connectivity();
  private readonly sync: SyncService;
  readonly log: DiagLog;
  private readonly identity = deviceIdentity();
  /** Hardware-anchored, survives app updates and reinstalls while the OS profile is intact. */
  private readonly deviceUuid: string;
  /** A task-board switch that arrived while the idle dialog was open; applied after the choice. */
  private pendingSwitch: SwitchCommand | null = null;
  /** Idle dialog "Internal meeting" picker: last list fetched, used while offline. */
  private coworkersCache: TrackerCoworker[] | null = null;
  private engine: TrackerEngine;
  private rt: RealtimeClient | null = null;

  private prefs: StoredPrefs;
  private creds: Credentials | null;
  private cache: CacheDoc;
  private pair: PairState | null = null;
  /** "Someone signed in on the web on this PC — switch the tracker to them?" (lexisora-tracker://handover). */
  private handover: (NonNullable<ViewState['handover']> & { token: string }) | null = null;

  private view: View = 'boot';
  private tab: TrackerTab = 'track';
  private loginForm: ViewState['login'];
  private mode: TrackerMode = 'PUNCH';
  private modeMessage: string | null = null;
  private lastIdleSec = 0;
  private punchBusy = false;
  /** When this device last punched in / out itself: older "today" replies must not re-attach. */
  private lastLocalPunchAt = 0;
  private confirmBusy = false;
  private unpairState: ViewState['unpair'] = { busy: false, progress: null };
  private update: LatestRelease | null = null;
  /** Automatic update progress for `update` (Windows installed app only). */
  private upd: { stage: UpdateStage; version: string; progress: number | null; error: string | null; path: string | null } | null = null;
  private updWaitLogged = false;
  private lastShot: { at: number; taskKey: string } | null = null;
  private capturing = false;
  private forcedOffline = false;
  private shuttingDown = false;
  private ready = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private onlineTimers: ReturnType<typeof setInterval>[] = [];
  private pairTimer: ReturnType<typeof setTimeout> | null = null;
  private todayTimer: ReturnType<typeof setTimeout> | null = null;
  private todayInFlight: Promise<void> | null = null;
  /** Bumped on every account change: /today replies requested before it are dropped. */
  private todayGen = 0;
  /** The push channel reconnected: apply a missed web sign-out break once the server view is current. */
  private breakCatchUp = false;
  /** `since` of the idle dialog last reported to the server (null = none): a change is reported at once. */
  private reportedIdleSince: string | null = null;
  private lastTickWall: number | null = null;
  private lastSave = 0;
  private lastTray = '';
  private lastState: ViewState | null = null;
  /** "Start your day?" pop-up: open, when "Not now" was last pressed, and whether it opened the window itself. */
  private startPrompt = { open: false, dismissedAt: null as number | null, openedWindow: false };
  /** "Your shift time is complete" pop-up: open, and when the worked time was last checked (every 15 s). */
  private shiftDone = { open: false, checkedAt: 0 };
  /** Windows shutdown / sign-out held while punched in: "You haven't punched out" pop-up. */
  private shutdownAsk = { open: false, logoff: false };
  /** Settles when the first policy / today / tasks fetch after start-up is done (or failed). */
  private bootstrapped: Promise<void> = Promise.resolve();

  constructor(private readonly opts: ControllerOptions) {
    this.local = new LocalStore(opts.userData, opts.protector);
    this.deviceUuid = persistentDeviceUuid(opts.userData);
    this.log = new DiagLog(this.local.logDir);
    this.store = new OutboxStore(this.local.outboxDir, this.local.key);
    this.prefs = this.local.readPrefs();
    this.creds = this.local.readCredentials();
    this.cache = this.local.readCache();
    // Unpaired: follow the server baked into this build (installing a new build moves the tracker to the live server)
    // unless the user typed an address themselves. A paired device stays on the server it was paired with.
    if (!this.creds && !this.prefs.serverUrlCustom) this.prefs.serverUrl = null;
    this.api = new ApiClient(this.creds?.serverUrl ?? this.prefs.serverUrl ?? opts.defaultServerUrl, `LexisoraTracker/${opts.appVersion}`);
    this.loginForm = { workspace: this.prefs.lastWorkspace, email: this.prefs.lastEmail, busy: false, error: null, notEligible: false, notice: null };
    this.engine = this.makeEngine(null);

    this.api.onOutcome = (reachable) => this.onOutcome(reachable);
    this.api.onUnauthorized = () => this.onRevoked('This device was signed out. Sign in again to pair it.');
    this.sync = new SyncService(this.store, this.api, () => this.isOnline(), {
      onChange: () => this.push(),
      onAcked: (ids, kind) => {
        const t = this.now();
        for (const id of ids) this.cache.acks[id] = [t, kind === 'shot'];
      },
      onPunch: (_input, r, startedAt) => this.applyToday(r.today, startedAt),
      onPunchRejected: (input, err) => this.onPunchRejected(input, err),
      onBatch: (r) => {
        this.cache.lastSyncAt = this.now();
        if (r.serverTime) this.verifyClock(r.serverTime);
        this.scheduleTodayRefresh();
      },
      onShot: () => this.scheduleTodayRefresh(),
      onAuthLost: () => this.onRevoked('This device was signed out. Sign in again to pair it.'),
      log: (m) => this.log.add(m, 'warn'),
    }, { now: () => this.now() });
  }

  /** Trusted epoch ms (see `clock`). */
  private now(): number {
    return this.clock.now();
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  init() {
    this.log.add(`Lexisora Tracker v${this.opts.appVersion} started`);
    if (this.cache.updatingTo) {
      // Back after an automatic update: say so (or that it didn't go through), then forget it.
      const done = compareVersions(this.opts.appVersion, this.cache.updatingTo) >= 0;
      this.log.add(done ? `Updated to v${this.opts.appVersion}` : `The update to v${this.cache.updatingTo} didn't install · it will be tried again`, done ? 'info' : 'warn');
      if (done) setTimeout(() => this.opts.shell.toast(`Lexisora Tracker updated to v${this.opts.appVersion}`), 3000);
      this.cache.updatingTo = null;
      this.saveCache();
    }
    if (this.store.corruptLines > 1) this.log.add(`${this.store.corruptLines} unreadable outbox lines were kept aside`, 'warn');
    this.pruneAcks();
    if (!this.prefs.firstRunDone) {
      this.prefs.firstRunDone = true;
      this.savePrefs();
      this.applyLoginItem();
    }
    const snap = this.local.snapshot.read();
    // PC clock set back while the tracker was closed → continue from the last recorded moment (spec T5 §5).
    this.clock.resumeFrom(snap ? Math.max(snap.lastTickAt ?? 0, snap.quitAt ?? 0) : null);
    if (this.creds) {
      this.api.token = this.creds.deviceToken;
      this.mode = this.cache.policy?.mode ?? this.creds.mode;
      this.modeMessage = this.cache.policy?.modeMessage ?? this.creds.modeMessage;
      this.engine = this.makeEngine(snap);
      this.view = 'home';
      const out = this.engine.recover(this.now());
      this.handleOutput(out);
      if (!this.engine.activeTaskId && this.cache.tasks[0] && !this.engine.prompting) {
        this.handleOutput(this.engine.switchTask(this.now(), this.cache.tasks[0].id));
      }
      this.startOnline();
      if (this.engine.status !== 'OUT' && this.prefs.showTrayWidget) this.opts.shell.widgetOpen();
    } else {
      this.view = 'login';
      if (snap) this.local.snapshot.write(this.engine.snapshot());
    }
    this.attachPower();
    this.scheduleTick();
    this.ready = true;
    this.saveSnapshot();
    this.push();
  }

  get paired() {
    return !!this.creds;
  }

  /** Where the user last dragged the tray widget (null = anchor near the tray). */
  get widgetPosition(): { x: number; y: number } | null {
    return this.prefs.widgetPos;
  }

  setWidgetPosition(pos: { x: number; y: number }) {
    this.prefs.widgetPos = { x: Math.round(pos.x), y: Math.round(pos.y) };
    this.savePrefs();
  }

  get stopped() {
    return this.shuttingDown;
  }

  /** Quit / OS shutdown: close what's open (APP_QUIT) and try to flush for up to 3 s. */
  async shutdown() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.tickTimer) clearTimeout(this.tickTimer);
    if (this.view === 'home') this.handleOutput(this.engine.appQuit(this.now()));
    this.saveSnapshot();
    this.saveCache();
    if (this.creds && this.isOnline() && this.store.queue.size) await Promise.race([this.sync.flush(), sleep(3000)]);
    this.sync.stop();
    this.stopOnline();
    this.clearPairTimer();
    this.log.add('Tracker stopped');
  }

  /** powerMonitor 'shutdown' / Windows session end: synchronous best effort. */
  onSystemShutdown() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    const stillIn = this.view === 'home' && this.engine.status !== 'OUT';
    if (this.view === 'home') this.handleOutput(this.engine.appQuit(this.now()));
    this.saveSnapshot();
    this.saveCache();
    // "Shut down anyway": the time while the PC is off is never counted as work (asked about on next start).
    this.log.add(stillIn ? 'Windows is shutting down while punched in · tracking paused' : 'Windows is shutting down · tracking paused');
  }

  /**
   * Windows asks to shut down / restart / sign out (query-session-end). Still punched in and working →
   * hold it and ask "punch out or take a break?" (people forget to punch out); the returned text is what
   * Windows' "preventing shutdown" screen shows. null = let Windows go on.
   */
  onQuerySessionEnd(reasons: string[]): string | null {
    if (this.shuttingDown || this.view !== 'home' || !this.creds) return null;
    if (!vm.shouldHoldShutdown({ status: this.engine.status, mode: this.mode, attached: this.engine.attached, reasons })) return null;
    const logoff = reasons.includes('logoff') && !reasons.includes('shutdown');
    this.shutdownAsk = { open: true, logoff };
    this.shiftDone.open = false;
    this.log.add(`Windows ${logoff ? 'sign-out' : 'shutdown / restart'} while punched in · asked to punch out or take a break`);
    // Whatever happens next (even "Shut down anyway"), the time so far is saved.
    this.saveSnapshot();
    this.saveCache();
    this.sync.trigger(0);
    this.tab = 'track';
    this.openMain('track');
    this.opts.shell.attention();
    this.push();
    return vm.SHUTDOWN_HOLD_TITLE;
  }

  private async answerShutdownAsk(action: 'punchOut' | 'break' | 'keep'): Promise<CommandResult> {
    this.shutdownAsk.open = false;
    this.opts.shell.resetTitle?.();
    if (action === 'keep') {
      this.log.add('Shutdown cancelled · kept working');
      this.push();
      return ok();
    }
    const again = this.shutdownAsk.logoff ? 'sign out' : 'shut down your PC';
    let r: CommandResult;
    if (action === 'punchOut') r = await this.punchOut(true);
    else r = this.engine.status === 'WORKING' ? await this.handle({ type: 'break.toggle' }) : ok();
    if (!r.ok) {
      if (this.engine.status === 'WORKING') this.shutdownAsk.open = true;
      this.push();
      return r;
    }
    // Get it to the server before the PC goes off.
    if (this.isOnline()) await Promise.race([this.sync.flush(), sleep(3000)]);
    this.push();
    return ok(`${action === 'punchOut' ? 'Punched out' : 'On break'} · you can ${again} now`);
  }

  /** Tray → Quit: "Punch out before quitting?" [Punch out & quit] / [Quit (tracking stops)] / [Cancel]. */
  async requestQuit() {
    if (this.view === 'home' && this.engine.status !== 'OUT' && !this.engine.attached && this.mode === 'PUNCH') {
      const r = await dialog.showMessageBox({
        type: 'question',
        title: 'Lexisora Tracker',
        message: 'Punch out before quitting?',
        detail: 'If you quit without punching out, tracking stops. When the tracker starts again you will be asked how to count the gap.',
        buttons: ['Punch out & quit', 'Quit (tracking stops)', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (r.response === 2) return;
      if (r.response === 0) {
        const now = this.now();
        if (this.engine.prompting) this.handleOutput(this.engine.resolveIdle(now, 'IDLE'));
        this.handleOutput(this.engine.punchOut(now));
        this.cache.sessionStartedAt = null;
        this.log.add('Punched out');
      }
    }
    await this.shutdown();
    this.opts.shell.quit();
  }

  private makeEngine(snapshot: EngineSnapshot | null): TrackerEngine {
    return new TrackerEngine({
      uuid: randomUUID,
      dayKey: istDayKey,
      config: this.engineConfig(),
      snapshot: snapshot && snapshot.v === 1 ? snapshot : null,
      now: this.now(),
    });
  }

  private engineConfig(): Partial<EngineConfig> {
    const p = this.cache?.policy;
    const reminders = this.prefs?.breakReminders ?? true;
    if (!p) return { breakReminderSec: reminders ? 7200 : 0 };
    return {
      idleThresholdSec: p.autoIdleEnabled ? p.idleThresholdMin * 60 : 0,
      screenshotsEnabled: p.screenshotsEnabled,
      screenshotIntervalSec: Math.max(60, p.screenshotIntervalMin * 60),
      breakReminderSec: reminders ? Math.max(0, p.breakReminderMin) * 60 : 0,
    };
  }

  private isOnline() {
    return this.conn.online && !this.forcedOffline;
  }

  // ── the 1-second loop ────────────────────────────────────────────────────
  private systemIdleSec(): number {
    try {
      return powerMonitor.getSystemIdleTime();
    } catch {
      return 0;
    }
  }

  /** Lock screen showing (Windows / macOS); null when the OS can't tell. */
  private screenLocked(): boolean | null {
    try {
      const st = powerMonitor.getSystemIdleState(1);
      return st === 'locked' ? true : st === 'unknown' ? null : false;
    } catch {
      return null;
    }
  }

  private onTick() {
    if (this.shuttingDown) return;
    const now = this.now();
    this.reportClockChanges();
    const idleSec = this.systemIdleSec();
    this.lastIdleSec = idleSec;
    if (this.view === 'home') {
      this.catchUpSleep(now);
      if (this.engine.status === 'OUT' && this.engine.rollDay(now)) {
        this.log.add('New day · totals reset');
        void this.refreshToday();
      }
      // While a forward clock jump is unconfirmed (it may be sleep without a suspend signal) the
      // idle detector waits: skipped ticks cost nothing, worked time comes from segment spans.
      if (!this.clock.unsettled) this.handleOutput(this.engine.tick(now, idleSec, this.screenLocked()));
      // The idle dialog opened / closed (answered here, on the web, or by punching out): tell the web now.
      if (this.creds && (this.idlePromptWire()?.since ?? null) !== this.reportedIdleSince) void this.heartbeat();
      this.checkShiftDone(now);
      this.maybeInstall(); // a downloaded update goes in as soon as the user isn't punched in
      if (now - this.lastSave > 15_000) {
        this.saveSnapshot();
        this.saveCache();
      }
    } else if (this.view === 'pair' && this.pair?.status === 'PENDING' && this.pair.codeExpiresAt && now > this.pair.codeExpiresAt) {
      this.pair.status = 'EXPIRED';
      this.clearPairTimer();
    }
    this.lastTickWall = now;
    this.push();
  }

  /** Queue what the engine produced; react to idle / screenshot / reminder signals. */
  private handleOutput(out: EngineOutput, opts: { punch?: 'queue' | 'skip' } = {}) {
    let queued = 0;
    for (const seg of out.segments) if (this.store.append('segment', seg.clientId, segmentToWire(seg))) queued++;
    for (const ev of out.events) {
      if (isPunchEvent(ev)) {
        if (opts.punch !== 'skip' && this.store.append('punch', ev.clientId, punchInput(ev))) queued++;
      } else if (this.store.append('event', ev.clientId, eventToWire(ev))) queued++;
    }
    if (out.idleStarted) this.onIdleStarted();
    if (out.shotDue) void this.captureScreenshot();
    if (out.breakReminderDue) this.onBreakReminder();
    if (queued) {
      // A break starting / ending goes up at once: the web clock pauses / resumes when it reaches the server.
      const breakChange = out.events.some((e) => e.type === 'BREAK_START' || e.type === 'BREAK_END');
      this.sync.trigger(breakChange ? 150 : undefined);
      this.saveSnapshot();
    }
  }

  // ── power signals ────────────────────────────────────────────────────────
  private attachPower() {
    powerMonitor.on('lock-screen', () => this.onPower('LOCK'));
    powerMonitor.on('unlock-screen', () => this.onPower('UNLOCK'));
    powerMonitor.on('suspend', () => this.onPower('SUSPEND'));
    powerMonitor.on('resume', () => this.onPower('RESUME'));
    powerMonitor.on('shutdown', () => this.onSystemShutdown());
  }

  private onPower(kind: 'LOCK' | 'UNLOCK' | 'SUSPEND' | 'RESUME') {
    // Sleep is elapsed time, not a clock change (even if Windows skipped the suspend signal).
    if (kind === 'SUSPEND' || kind === 'RESUME') this.clock.notePower(kind);
    if (this.view !== 'home' || this.shuttingDown) return;
    const now = this.now();
    if (kind === 'LOCK' || kind === 'SUSPEND') {
      const lastInput = now - this.systemIdleSec() * 1000;
      this.handleOutput(this.engine.lock(now, kind, lastInput));
      if (this.engine.status !== 'OUT') this.log.add(kind === 'LOCK' ? 'Screen locked' : 'PC going to sleep');
      this.saveSnapshot();
    } else {
      // A resume without the matching suspend: the gap since the last tick is handled as sleep.
      if (!(kind === 'RESUME' && this.catchUpSleep(now))) this.handleOutput(this.engine.unlock(now, kind));
      if (this.engine.status !== 'OUT') this.log.add(kind === 'UNLOCK' ? 'Screen unlocked' : 'PC resumed');
      this.lastTickWall = now;
      if (this.creds) {
        // Report the state right away (the task board shows Running / Paused from it).
        void this.heartbeat();
        // Back at the PC and not punched in yet today: ask (after today's state is fresh, so a web punch counts).
        const today = kind === 'RESUME' || !this.cache.today ? this.refreshToday() : Promise.resolve();
        void today.catch(() => undefined).then(() => this.offerStart('WAKE'));
      }
    }
    this.push();
  }

  /**
   * A long gap since the last tick without a suspend signal (hibernate, frozen VM, a missed
   * event) is handled as sleep: the idle dialog asks how to count it. Returns true when it did.
   */
  private catchUpSleep(now: number): boolean {
    const prev = this.lastTickWall;
    if (prev === null || now - prev <= 60_000 || this.engine.status !== 'WORKING' || this.engine.away || this.engine.prompting) return false;
    this.handleOutput(this.engine.lock(prev, 'SUSPEND', prev));
    this.handleOutput(this.engine.unlock(now, 'RESUME'));
    this.log.add(`No activity signal from ${clock(prev)} to ${clock(now)} (sleep?)`);
    this.lastTickWall = now;
    return true;
  }

  // ── clock changes (spec T5 §5, T8) ───────────────────────────────────────
  /** Queue CLOCK_CHANGE {driftSec} for the integrity view; the local timeline is already continuous. */
  private reportClockChanges() {
    for (const c of this.clock.takeChanges()) {
      const drift = formatDrift(c.driftSec);
      this.log.add(
        c.cause === 'RESTART'
          ? `PC clock is ${drift.replace(/^[−+]/, '')} behind the last recorded time · tracker time continues from ${clock(c.at)}`
          : `PC clock changed by ${drift} · tracker time kept continuous`,
        'warn',
      );
      if (this.view === 'home' && this.creds) this.queueClockChange(c);
    }
  }

  private queueClockChange(c: ClockChange) {
    const ev = clockChangeEvent(c, this.engine.activeTaskId, randomUUID());
    if (this.store.append('event', ev.clientId, ev)) this.sync.trigger();
  }

  /**
   * The PC clock a few seconds off the server: the tracker follows the server's time (see
   * TrustedClock.alignToServer), so breaks / punches / segments carry the same seconds the web shows
   * and stores. `wallAsked`: PC time the request was sent; the server's time is taken at the middle of
   * the round trip. Returns the ms the tracker's time moved (0 = none).
   */
  private alignClock(t: TrackerToday, wallAsked: number): number {
    const server = t.clock?.serverNow ? Date.parse(t.clock.serverNow) : NaN;
    const half = Math.max(0, (Date.now() - wallAsked) / 2);
    const moved = this.clock.alignToServer(server + half, half);
    if (moved) {
      const s = Math.abs(moved) / 1000;
      this.log.add(`PC clock ${s < 10 ? s.toFixed(1) : Math.round(s)} s ${moved > 0 ? 'behind' : 'ahead of'} the server · tracker uses server time`);
    }
    return moved;
  }

  /** A server-verified time (heartbeat / sync): once the PC clock agrees again, follow it. */
  private verifyClock(serverIso: string) {
    if (this.clock.verify(Date.parse(serverIso), this.engine.status === 'OUT')) {
      this.log.add('PC clock matches the server again · tracker time follows it');
    }
  }

  // ── connectivity ─────────────────────────────────────────────────────────
  private onOutcome(reachable: boolean) {
    if (this.forcedOffline) return;
    if (reachable) {
      if (this.conn.success().justReconnected) this.onReconnected();
    } else if (this.conn.failure().wentOffline) {
      this.log.add('Connection lost · tracking locally', 'warn');
      this.push();
    }
  }

  private onReconnected() {
    if (this.shuttingDown || !this.creds) return;
    const pending = this.store.queue.size;
    this.rt?.kick();
    void this.sync.flush().then((r) => {
      if (pending > 0 || r.synced > 0) {
        const msg = `Back online · ${plural(r.synced, 'entry').replace('entrys', 'entries')} synced`;
        this.log.add(msg);
        this.opts.shell.toast(msg);
      } else this.log.add('Back online');
      if (r.ok && this.cache.pendingConfirm) void this.confirmPending();
      void this.refreshToday();
      this.push();
    });
  }

  private startOnline() {
    this.stopOnline();
    this.sync.resume();
    this.startRealtime();
    const every = (ms: number, fn: () => void) => this.onlineTimers.push(setInterval(fn, ms));
    every(60_000, () => void this.heartbeat());
    every(60_000, () => void this.refreshToday());
    every(10 * 60_000, () => void this.refreshTasks());
    every(3600_000, () => void this.checkUpdate(false));
    every(3600_000, () => this.pruneQueue());
    this.bootstrapped = this.bootstrapFetch().catch(() => undefined);
  }

  private stopOnline() {
    for (const t of this.onlineTimers) clearInterval(t);
    this.onlineTimers = [];
    if (this.todayTimer) clearTimeout(this.todayTimer);
    this.todayTimer = null;
    this.rt?.stop();
    this.rt = null;
  }

  private async bootstrapFetch() {
    await this.refreshPolicy(false);
    await Promise.allSettled([this.refreshTasks(), this.refreshToday(), this.heartbeat()]);
    this.pruneQueue();
    if (this.store.queue.size) void this.sync.flush();
    if (this.cache.pendingConfirm && this.isOnline()) void this.confirmPending();
    void this.checkUpdate(false);
  }

  private startRealtime() {
    this.rt?.stop();
    this.rt = null;
    if (!this.creds || !RealtimeClient.supported()) return;
    const rt = new RealtimeClient(this.api.baseUrl, this.creds.deviceToken);
    rt.on(SOCKET.policyUpdated, () => void this.refreshPolicy(true));
    rt.on(SOCKET.deviceRevoked, (p: { message?: unknown } | null) => {
      const who = typeof p?.message === 'string' && p.message.trim() ? p.message.trim().replace(/\.$/, '') : 'This device was revoked by HR';
      this.onRevoked(`${who}. Sign in again to pair it.`);
    });
    rt.on(SOCKET.attendancePunched, () => void this.refreshToday());
    rt.on(SOCKET.tasksUpdated, () => void this.refreshTasks());
    rt.on(SOCKET.syncNow, () => void this.sync.flush());
    rt.on(SOCKET.switchTask, (p: SwitchCommand | null) => void this.remoteSwitch(p));
    rt.on(SOCKET.breakCommand, (p: TrackerBreakCommand | null) => this.remoteBreak(p));
    rt.on(SOCKET.idleResolve, (p: TrackerIdleResolveCommand | null) => this.remoteIdleResolve(p));
    rt.onStatus = (connected) => {
      if (!connected) return;
      this.breakCatchUp = true;
      void this.refreshToday().then(() => this.catchUpBreak());
      void this.catchUpTasks();
    };
    this.rt = rt;
    if (!this.forcedOffline) rt.start();
  }

  private async heartbeat() {
    if (!this.creds) return;
    try {
      // Away (locked / asleep) isn't timing anything either — the task board shows the task as paused.
      const status = this.engine.status === 'OUT' ? 'OUT' : this.engine.prompting || this.engine.away ? 'IDLE' : this.engine.status;
      const idlePrompt = this.idlePromptWire();
      this.reportedIdleSince = idlePrompt?.since ?? null;
      const r = await this.api.heartbeat({
        status,
        taskId: this.engine.activeTaskId,
        queueDepth: this.store.queue.size,
        appVersion: this.opts.appVersion,
        displays: Math.min(12, Math.max(1, screen.getAllDisplays().length)),
        // The idle dialog open here is shown on the web too, so it can be answered there.
        idlePrompt,
      });
      if (r.deviceStatus === 'REVOKED') return this.onRevoked('This device was revoked by HR. Sign in again to pair it.');
      if (r.serverTime) this.verifyClock(r.serverTime);
      if (!this.cache.policy || r.policyUpdatedAt !== this.cache.policy.updatedAt) void this.refreshPolicy(!!this.cache.policy);
      // The server answers but the push channel is down (e.g. it was restarted): reconnect now
      // instead of waiting out the backoff, so task-board moves reach this tracker again.
      this.rt?.kick();
    } catch {
      /* connectivity is tracked by onOutcome */
    }
  }

  /**
   * The task board moved a card (server command): moving it to In progress starts its timer here
   * (on punch-in / after the break if I'm out or on a break); moving it out stops it.
   */
  private async remoteSwitch(p: SwitchCommand | null) {
    if (!p || this.view !== 'home') return;
    if (!p.taskId) {
      if (p.ifActive) this.stopTask(p.ifActive, p.by ? `moved on the task board by ${p.by}` : 'moved on the task board');
      return;
    }
    await this.refreshTasks(); // the card may have only just become In progress / mine
    const t = this.cache.tasks.find((x) => x.id === p.taskId);
    if (!t || this.engine.activeTaskId === t.id) return;
    if (this.engine.prompting) {
      this.pendingSwitch = p;
      return;
    }
    this.handleOutput(this.engine.switchTask(this.now(), t.id));
    const when = this.engine.status === 'OUT' ? ' · starts when you punch in' : this.engine.status === 'BREAK' ? ' · starts when your break ends' : '';
    const msg = `Timer on ${t.key}${when} · from the task board`;
    this.log.add(msg);
    this.opts.shell.notify('Lexisora Tracker', msg);
    this.saveSnapshot();
    this.push();
  }

  /**
   * The push channel (re)connected: replay the board moves it missed while it was down. A card that
   * left In progress is dropped by refreshTasks; a card that became In progress meanwhile is started
   * exactly as its (lost) switch command would have done.
   */
  private async catchUpTasks() {
    const wipBefore = new Set(this.cache.tasks.filter((t) => t.status === 'WIP').map((t) => t.id));
    await this.refreshTasks();
    const started = this.cache.tasks.find((t) => !t.isStanding && t.status === 'WIP' && !wipBefore.has(t.id));
    if (started && this.engine.activeTaskId !== started.id) await this.remoteSwitch({ taskId: started.id, key: started.key, by: null });
  }

  /**
   * The push channel (re)connected: a web sign-out break it missed (or the end of one) is applied from
   * today's server clock. Without this the tracker kept reporting WORKING and the server ended the
   * break 90 s later, so time away counted as work. Only with nothing unsynced here, so the server's
   * view of this tracker's own breaks is current.
   */
  private catchUpBreak() {
    if (!this.breakCatchUp) return;
    const t = this.cache.today;
    // Wait (the next /today reply re-checks) until the server has everything this PC sent: nothing
    // queued, and no ack newer than the reply — else a break just ended here would be started again.
    if (!t || t.date !== istDayKey(this.now()) || this.engine.prompting || this.store.queue.size > 0 || Object.keys(this.cache.acks).length > 0) return;
    this.breakCatchUp = false;
    const onBreak = !!t.clock?.breakSince;
    if (onBreak && this.engine.status === 'WORKING') this.remoteBreak({ action: 'START', reason: 'SIGN_OUT' });
    else if (!onBreak && this.engine.status === 'BREAK' && this.cache.awayBreak) this.remoteBreak({ action: 'END', reason: 'SIGN_OUT' });
  }

  /** Stop timing `taskId` if it is the active task (time goes to "No task" until I pick one). */
  private stopTask(taskId: string, reason: string) {
    if (this.engine.activeTaskId !== taskId) return;
    if (this.engine.prompting) {
      this.pendingSwitch = { taskId: null, ifActive: taskId };
      return;
    }
    const key = this.taskKey(taskId);
    this.handleOutput(this.engine.switchTask(this.now(), null));
    this.log.add(`${key} timer stopped · ${reason}`);
    if (this.engine.status !== 'OUT') this.opts.shell.notify('Lexisora Tracker', `${key} timer stopped · ${reason}`);
    this.saveSnapshot();
    this.push();
  }

  private async refreshPolicy(announce: boolean) {
    if (!this.creds) return;
    try {
      const p = await this.api.policy();
      const prev = this.cache.policy;
      this.cache.policy = p;
      this.mode = p.mode;
      this.modeMessage = p.modeMessage;
      this.engine.setConfig(this.engineConfig());
      this.saveCache();
      if (announce && prev && prev.updatedAt !== p.updatedAt) {
        this.log.add('Tracker policy updated by HR');
        this.opts.shell.toast('Tracker policy updated by HR');
      }
      this.push();
    } catch {
      /* keep the cached policy */
    }
  }

  private async refreshTasks() {
    if (!this.creds) return;
    try {
      const tasks = await this.api.tasks();
      this.cache.tasks = tasks;
      for (const t of tasks) this.cache.known[t.id] = { key: t.key, title: t.title, projectName: t.projectName };
      // The active card left my list (out of In progress, done, reassigned): stop timing it.
      const active = this.engine.activeTaskId;
      if (active && !tasks.some((t) => t.id === active)) this.stopTask(active, 'no longer In progress for you');
      if (!this.engine.activeTaskId && tasks[0] && this.engine.status === 'OUT') this.engine.switchTask(this.now(), tasks[0].id);
      this.saveCache();
      this.push();
    } catch {
      /* keep cached tasks */
    }
  }

  private refreshToday(): Promise<void> {
    if (!this.creds) return Promise.resolve();
    if (this.todayInFlight) return this.todayInFlight;
    const requestedAt = this.now();
    const wallAsked = Date.now();
    const gen = this.todayGen;
    this.todayInFlight = this.api
      .today()
      // Asked for before a switch / sign-out: that reply is the previous person's day.
      .then((t) => {
        if (gen !== this.todayGen) return;
        // Moved forward: the request time in the new time base. Moved back: handed-out time holds still,
        // so it stays as it was (shifting it back would make this reply look older than the last one).
        const moved = this.alignClock(t, wallAsked);
        this.applyToday(t, requestedAt + Math.max(0, moved));
      })
      .catch(() => undefined)
      .finally(() => {
        this.todayInFlight = null;
      });
    return this.todayInFlight;
  }

  private scheduleTodayRefresh() {
    if (this.todayTimer) clearTimeout(this.todayTimer);
    this.todayTimer = setTimeout(() => {
      this.todayTimer = null;
      void this.refreshToday();
    }, 800);
  }

  /** New server baseline for today (all devices, everything synced before `requestedAt`). */
  private applyToday(t: TrackerToday, requestedAt: number) {
    // An older request answering late (the 60 s refresh racing a punch) never overwrites a newer reply.
    const prev = this.cache.today?.requestedAt;
    if (prev !== undefined && requestedAt < prev) return;
    this.cache.today = { ...t, requestedAt, fetchedAt: this.now() };
    for (const [id, [at]] of Object.entries(this.cache.acks)) if (at < requestedAt) delete this.cache.acks[id];
    for (const b of t.byTask)
      if (b.taskId)
        this.cache.known[b.taskId] = {
          ...this.cache.known[b.taskId],
          key: b.key,
          title: b.title,
          projectName: this.cache.known[b.taskId]?.projectName ?? this.cache.tasks.find((x) => x.id === b.taskId)?.projectName,
        };
    if (t.mode && t.mode !== this.mode) {
      this.mode = t.mode;
      void this.refreshPolicy(false);
    }
    this.reconcileSession(t, requestedAt);
    this.catchUpBreak();
    this.saveCache();
    this.push();
  }

  /** Account change (switch, re-pair, sign-out, revoke): drop in-flight replies and the old handover offer. */
  private forgetSessionReplies() {
    this.todayGen++;
    this.todayInFlight = null;
    this.breakCatchUp = false;
    this.handover = null;
    // Used by the sign-out / switch that just finished; a later sign-out decides afresh.
    this.cache.signOutBreak = false;
  }

  /**
   * An open server session this device starts tracking on its own: punched in on the web, mobile or
   * biometric, or by this device itself (its local state was lost), or by a tracker that is gone
   * (signed out, re-paired, PC off). Only a session another PC's tracker is recording right now is
   * offered ("Continue tracking here"): two devices recording it would overlap.
   */
  private autoAttachable(t: Pick<TrackerToday, 'status' | 'punchSource' | 'punchDeviceId' | 'punchDeviceLive'> | null): boolean {
    if (!t || t.status === 'OUT') return false;
    return t.punchSource !== 'DESKTOP' || !t.punchDeviceId || t.punchDeviceId === this.creds?.deviceId || t.punchDeviceLive === false;
  }

  /**
   * Keep this device in step with the attendance session on the server:
   *  - a punch-in anywhere (web, mobile, biometric) starts tracking here from that punch-in, and
   *    opens the tracker, so web and tracker always show the same session;
   *  - a session closed on the web portal (or by HR, or the biometric OUT) detaches this device;
   *  - a session another PC's tracker opened is offered as "Continue tracking here" (see buildState).
   * `requestedAt`: a reply requested before this device's last own punch is stale for attaching.
   */
  private reconcileSession(t: TrackerToday, requestedAt?: number) {
    if (this.punchBusy || this.store.queue.nextPunch()) return;
    const now = this.now();
    if (t.date && t.date !== istDayKey(now)) return;
    const st = this.engine.status;
    const mode = t.mode ?? this.mode;
    if (t.status === 'OUT') {
      if (st === 'OUT') return;
      const lastOut = t.lastOutAt ? Date.parse(t.lastOutAt) : null;
      const started = this.cache.sessionStartedAt ?? 0;
      // The server keeps a session open across midnight until its auto-close (shift end + 6 h,
      // spec T3 §5); "OUT" while this device still tracks yesterday's session means it was closed.
      const staleDay = this.engine.dayKey !== istDayKey(now);
      if (!this.engine.attached && !staleDay && (lastOut === null || lastOut < started - 60_000)) return;
      // Close at the last active moment rather than now, so an overnight idle prompt isn't sent as hours of idle.
      const idle = this.engine.idleState;
      const at = staleDay && idle.phase === 'PROMPT' ? idle.since : now;
      this.handleOutput(this.engine.punchOut(at, { detach: true }));
      this.cache.sessionStartedAt = null;
      const msg = staleDay
        ? `Your session from ${shortDate(started || at)} was closed automatically · regularize it on the web portal if wrong`
        : mode === 'MONITOR_ONLY'
          ? `Biometric OUT${lastOut ? ` at ${clock(lastOut)}` : ''} · tracking stopped`
          : `Punched out ${t.punchSource === 'BIOMETRIC' ? 'with biometric' : 'on the web portal'} · tracking stopped`;
      this.log.add(msg);
      this.opts.shell.notify('Lexisora Tracker', msg);
      this.tab = 'summary';
      this.opts.shell.widgetClose();
      return;
    }
    if (st !== 'OUT' || this.view !== 'home') return;
    if (requestedAt !== undefined && requestedAt < this.lastLocalPunchAt) return;
    if (mode !== 'MONITOR_ONLY' && !this.autoAttachable(t)) return;
    this.handleOutput(this.engine.punchIn(now, this.engine.activeTaskId ?? this.defaultTaskId(), { attached: true, since: this.attachSince(t, now) }));
    this.cache.sessionStartedAt = now;
    const at = t.punchedInAt ? ` at ${clock(Date.parse(t.punchedInAt))}` : '';
    const msg =
      mode === 'MONITOR_ONLY' || t.punchSource === 'BIOMETRIC'
        ? `Biometric IN${at} · tracking started`
        : `Punched in ${PUNCH_VIA[t.punchSource ?? ''] ?? 'elsewhere'}${at} · tracking started`;
    this.log.add(msg);
    this.opts.shell.notify('Lexisora Tracker', msg, () => this.openMain('track'));
    this.tab = 'track';
    this.openMain('track');
    if (this.prefs.showTrayWidget) this.opts.shell.widgetOpen();
    this.saveSnapshot();
  }

  private pruneQueue() {
    const days = this.cache.policy?.offlineRetentionDays ?? 7;
    const dropped = this.store.prune(days);
    if (dropped.length) {
      const msg = `${dropped.length} offline entries older than ${days} days were discarded`;
      this.log.add(msg, 'warn');
      this.opts.shell.toast(msg, 'error');
    }
  }

  private pruneAcks() {
    const cutoff = this.now() - 2 * 86_400_000;
    for (const [id, [at]] of Object.entries(this.cache.acks)) if (at < cutoff) delete this.cache.acks[id];
  }

  private async checkUpdate(manual: boolean): Promise<CommandResult> {
    if (!this.creds) return fail('NOT_PAIRED', 'Pair this device first');
    try {
      const r = await this.api.latestRelease();
      if (r && compareVersions(r.version, this.opts.appVersion) > 0) {
        const fresh = this.update?.version !== r.version;
        this.update = r;
        if (fresh) this.log.add(`Update v${r.version} available`);
        if (!this.autoUpdates()) return ok(manual ? `Update v${r.version} available · see Settings` : undefined);
        if (this.upd?.stage === 'ready' && this.upd.version === r.version) {
          if (manual && this.maybeInstall()) return ok(`Installing v${r.version} · the tracker restarts in a moment`);
          return ok(manual ? `Update v${r.version} is ready · it installs by itself after you punch out` : undefined);
        }
        void this.fetchUpdate(r);
        return ok(manual ? `Update v${r.version} found · downloading it now, it installs by itself` : undefined);
      }
      this.update = null;
      this.upd = null;
      return ok(manual ? (r ? "You're on the latest version" : 'Updates are rolled out by your IT team') : undefined);
    } catch (e) {
      return manual ? fail('UPDATE_CHECK_FAILED', "Couldn't check for updates. Try again later.") : ok();
    }
  }

  /** Automatic install works for the installed Windows app (not dev runs, not Linux / macOS). */
  private autoUpdates(): boolean {
    return process.platform === 'win32' && app.isPackaged && !this.opts.isDev;
  }

  /** Background download of the new installer → checked → ready (then installed when not punched in). */
  private async fetchUpdate(r: LatestRelease) {
    if (this.upd && this.upd.version === r.version && (this.upd.stage === 'downloading' || this.upd.stage === 'ready' || this.upd.stage === 'installing')) return;
    const name = installerName(r.version);
    this.upd = { stage: 'downloading', version: r.version, progress: 0, error: null, path: null };
    this.updWaitLogged = false;
    this.push();
    try {
      const dir = updatesDir(this.opts.userData, name);
      const dest = join(dir, name);
      const expect = { sizeBytes: r.sizeBytes ?? null, sha256: r.sha256 ?? null };
      if (!existsSync(dest) || (await verifyInstaller(dest, expect))) {
        rmSync(dest, { force: true });
        const part = `${dest}.part`;
        this.log.add(`Downloading update v${r.version}`);
        let lastPush = 0;
        await this.api.downloadInstaller(part, (got, total) => {
          const all = total ?? r.sizeBytes ?? null;
          if (this.upd) this.upd.progress = all ? Math.min(99, Math.floor((got * 100) / all)) : null;
          if (Date.now() - lastPush > 500) {
            lastPush = Date.now();
            this.push();
          }
        });
        const bad = await verifyInstaller(part, expect);
        if (bad) {
          rmSync(part, { force: true });
          throw new Error(bad);
        }
        renameSync(part, dest);
      }
      if (this.update?.version !== r.version) return; // a newer check replaced it meanwhile
      this.upd = { stage: 'ready', version: r.version, progress: 100, error: null, path: dest };
      this.log.add(`Update v${r.version} downloaded`);
      this.maybeInstall();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.upd = { stage: 'failed', version: r.version, progress: null, error: why, path: null };
      this.log.add(`Update v${r.version} download failed: ${why}`, 'warn');
    }
    this.push();
  }

  /** Installs a downloaded update when it is safe (not punched in). Called every tick, after download and punch out. */
  private maybeInstall(): boolean {
    const u = this.upd;
    if (!u || u.stage !== 'ready' || !u.path) return false;
    if (!canInstallNow({ signedIn: this.view === 'home', status: this.engine.status, shuttingDown: this.shuttingDown })) {
      if (!this.updWaitLogged) {
        this.updWaitLogged = true;
        this.log.add(`Update v${u.version} ready · installs by itself after you punch out`);
      }
      return false;
    }
    u.stage = 'installing';
    this.cache.updatingTo = u.version;
    this.saveCache();
    this.log.add(`Installing update v${u.version} · the tracker restarts in a moment`);
    this.opts.shell.toast(`Updating Lexisora Tracker to v${u.version} · it opens again in a moment`);
    this.push();
    try {
      launchInstaller(u.path, process.execPath);
    } catch (e) {
      u.stage = 'failed';
      u.error = e instanceof Error ? e.message : String(e);
      this.cache.updatingTo = null;
      this.log.add(`Could not start the update: ${u.error}`, 'warn');
      this.push();
      return false;
    }
    setTimeout(() => void this.shutdown().finally(() => this.opts.shell.quit()), 800);
    return true;
  }

  /** Stage of the automatic update for `update` ("available" = manual download only, e.g. not Windows). */
  private updView(): { stage: UpdateStage; progress: number | null; error: string | null } {
    const u = this.upd && this.update && this.upd.version === this.update.version ? this.upd : null;
    return u ? { stage: u.stage, progress: u.progress, error: u.error } : { stage: 'available', progress: null, error: null };
  }

  /** Settings → "Install now" (only when not punched in; otherwise it installs after punch out). */
  private installNow(): CommandResult {
    const u = this.upd;
    if (!u || u.stage === 'failed' || u.stage === 'available') {
      void this.checkUpdate(true);
      return ok('Checking for the update again…');
    }
    if (u.stage === 'downloading') return ok(`Downloading v${u.version}${u.progress != null ? ` · ${u.progress}%` : ''}`);
    if (u.stage === 'installing') return ok(`Installing v${u.version}…`);
    if (this.maybeInstall()) return ok(`Installing v${u.version} · the tracker restarts in a moment`);
    return fail('PUNCHED_IN', `Punch out first · v${u.version} installs by itself after you punch out`);
  }

  // ── commands (renderer IPC, tray, widget) ────────────────────────────────
  async handle(raw: unknown): Promise<CommandResult> {
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) return fail('VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Invalid request');
    try {
      return await this.dispatch(parsed.data);
    } catch (e) {
      return toFailure(e);
    } finally {
      this.push();
    }
  }

  private async dispatch(cmd: Command): Promise<CommandResult> {
    switch (cmd.type) {
      case 'login':
        return this.login(cmd.workspace, cmd.email, cmd.password);
      case 'server.set': {
        if (this.creds) return fail('PAIRED', 'Sign out first to change the server');
        this.api.setServer(cmd.url);
        this.prefs.serverUrl = this.api.baseUrl;
        // Typing the build's own address again goes back to following future builds.
        this.prefs.serverUrlCustom = this.api.baseUrl !== normalizeServerUrl(this.opts.defaultServerUrl);
        this.savePrefs();
        this.conn.success();
        return ok(`Server set to ${this.api.baseUrl}`);
      }
      case 'account.switch':
        return this.switchAccount(cmd);
      case 'handover.answer':
        return this.answerHandover(cmd.accept);
      case 'pair.poll':
        return this.pollPair(true);
      case 'pair.newCode':
        return this.newCode();
      case 'pair.copyCode': {
        // Only the 6 digits: text selected across the code boxes also copies the gaps between them.
        const code = (this.pair?.code ?? '').replace(/\D/g, '');
        if (code.length !== 6 || this.pair?.status === 'EXPIRED') return fail('NO_CODE', 'Get a new code first');
        clipboard.writeText(code);
        return ok('Code copied · paste it in the web portal under My profile → Devices');
      }
      case 'pair.cancel':
        return this.cancelPair();
      case 'punchIn':
        return this.punchIn();
      case 'startPrompt':
        return this.answerStartPrompt(cmd.action);
      case 'shiftDone':
        return this.answerShiftDone(cmd.action);
      case 'shutdownAsk':
        return this.answerShutdownAsk(cmd.action);
      case 'punchOut':
        return this.punchOut(!!cmd.confirmed);
      case 'attach':
        return this.attach();
      case 'break.toggle':
        return this.toggleBreak();
      case 'task.switch':
        return this.switchTask(cmd.taskId);
      case 'idle.resolve':
        return this.resolveIdle(cmd.resolution, cmd.note, cmd.claimType);
      case 'idle.coworkers':
        return this.idleCoworkers();
      case 'tab':
        return this.setTab(cmd.tab);
      case 'sync.force':
        return this.confirmDay();
      case 'pref.set':
        return this.setPref(cmd.key, cmd.value);
      case 'signOut':
        return this.signOut(cmd);
      case 'window':
        if (cmd.action === 'minimize') this.opts.shell.minimizeMain();
        else if (cmd.action === 'maximize') this.opts.shell.toggleMaximizeMain();
        else this.hideToTray();
        return ok();
      case 'widget':
        if (cmd.action === 'open') this.opts.shell.widgetOpen();
        else if (cmd.action === 'close') this.opts.shell.widgetClose();
        else this.opts.shell.widgetToggle();
        return ok();
      case 'open':
        this.opts.shell.widgetClose();
        this.openMain(cmd.tab ?? 'track');
        return ok();
      case 'copyDiagnostics':
        clipboard.writeText(JSON.stringify(this.diagnostics(), null, 2));
        this.log.add('Diagnostics copied');
        return ok('Diagnostics copied to the clipboard');
      case 'update.open': {
        const url = this.update?.url ?? this.update?.downloadUrl;
        if (!url || !/^https?:\/\//i.test(url)) return fail('NO_UPDATE', 'No download link is available yet');
        await electronShell.openExternal(url);
        return ok();
      }
      case 'update.check':
        return this.checkUpdate(true);
      case 'update.install':
        return this.installNow();
      case 'simulate':
        return this.simulate(cmd.kind);
    }
  }

  openMain(tab?: TrackerTab) {
    if (tab && this.view === 'home') this.tab = tab;
    this.opts.shell.showMain();
    this.push();
  }

  /**
   * Started by Windows at sign-in (`--hidden`) on a paired PC: wait briefly for the first sync (a web
   * punch-in may already be open), then show the tracker. Not punched in → the "Start your day?" pop-up.
   */
  async startupLaunch() {
    await Promise.race([this.bootstrapped, new Promise((r) => setTimeout(r, 8000))]);
    if (this.shuttingDown || !this.creds) return;
    if (!this.offerStart('BOOT')) this.openMain('track');
  }

  /** Show the start pop-up (opening the window) when the rules allow it. Returns true when shown. */
  private offerStart(reason: 'BOOT' | 'WAKE'): boolean {
    if (!this.creds || this.view !== 'home' || this.shuttingDown || this.startPrompt.open) return false;
    // Admin / CEO don't punch in: never asked to.
    if (this.cache.policy?.punchExempt) return false;
    const now = this.now();
    const day = this.dayView(now);
    const show = vm.shouldOfferStart({
      reason,
      status: this.engine.status,
      mode: this.mode,
      prompting: this.engine.prompting,
      punchQueued: !!this.store.queue.nextPunch(),
      workedTodaySec: day.clockSec ?? day.totals.workedSec,
      dismissedAt: this.startPrompt.dismissedAt,
      now,
    });
    if (!show) return false;
    const wasVisible = this.opts.shell.mainVisible();
    this.startPrompt = { ...this.startPrompt, open: true, openedWindow: !wasVisible };
    this.log.add(reason === 'BOOT' ? 'Start-up: asked to punch in' : 'Back at the PC: asked to punch in');
    this.openMain('track');
    this.opts.shell.attention();
    return true;
  }

  private async answerStartPrompt(action: 'punchIn' | 'dismiss'): Promise<CommandResult> {
    const { openedWindow } = this.startPrompt;
    this.startPrompt = { open: false, openedWindow: false, dismissedAt: action === 'dismiss' ? this.now() : this.startPrompt.dismissedAt };
    if (action === 'dismiss') {
      // Opened only for the question: back to the tray.
      if (openedWindow) this.opts.shell.hideMain();
      this.push();
      return ok();
    }
    if (this.mode !== 'PUNCH') {
      this.push();
      return ok();
    }
    const r = await this.punchIn();
    if (!r.ok) {
      this.startPrompt = { ...this.startPrompt, open: true, openedWindow };
      this.push();
    }
    return r;
  }

  /**
   * Worked time reached the shift's required time today (server `requiredSeconds`): ask once a day,
   * "continue working or punch out?". Opens the window and flashes it; a toast when it isn't in front.
   */
  private checkShiftDone(now: number) {
    if (this.shiftDone.open || this.shutdownAsk.open || now - this.shiftDone.checkedAt < 15_000) return;
    this.shiftDone.checkedAt = now;
    if (this.engine.status !== 'WORKING' || this.engine.prompting || this.startPrompt.open || this.shuttingDown) return;
    const today = istDayKey(now);
    const t = this.cache.today && this.cache.today.date === today ? this.cache.today : null;
    if (!t?.requiredSeconds || this.cache.shiftDoneAskedDay === today) return;
    const day = this.dayView(now);
    const workedSec = day.clockSec ?? day.totals.workedSec;
    const ask = vm.shouldAskShiftDone({ status: this.engine.status, prompting: this.engine.prompting, workedSec, requiredSec: t.requiredSeconds, askedDay: this.cache.shiftDoneAskedDay, today });
    if (!ask) return;
    this.shiftDone.open = true;
    this.cache.shiftDoneAskedDay = today;
    this.saveCache();
    this.log.add(`Shift time complete (${hm(workedSec)} worked) · asked to continue or punch out`);
    const focused = this.opts.shell.mainFocused();
    this.tab = 'track';
    this.openMain('track');
    this.opts.shell.attention();
    if (!focused) this.opts.shell.notify('Your shift time is complete', 'Continue working, or punch out now?', () => this.openMain('track'));
  }

  private async answerShiftDone(action: 'continue' | 'punchOut'): Promise<CommandResult> {
    this.shiftDone.open = false;
    if (action === 'continue') {
      this.log.add('Shift time complete · chose to continue working');
      this.push();
      return ok('OK · keep going, your time is still being tracked');
    }
    // Already past the required time, so no "Punch out before shift end?" question on top.
    const r = await this.punchOut(true);
    if (!r.ok && this.engine.status === 'WORKING') this.shiftDone.open = true;
    this.push();
    return r;
  }

  /** Tray left-click: toggle the mini widget (or open the window while not paired). */
  onTrayClick() {
    if (this.view !== 'home') this.openMain();
    else this.opts.shell.widgetToggle();
    this.push();
  }

  hideToTray() {
    this.opts.shell.hideMain();
    if (!this.prefs.trayHintShown) {
      this.prefs.trayHintShown = true;
      this.savePrefs();
      this.opts.shell.notify('Still tracking in the tray', 'Lexisora Tracker keeps running near the clock. Right-click the tray icon to quit.');
    }
  }

  trayMenu(): MenuItemConstructorOptions[] {
    const s = this.lastState ?? this.buildState();
    const items: MenuItemConstructorOptions[] = [];
    if (this.view === 'home') {
      const inSession = s.status !== 'OUT';
      items.push({ label: s.statusLabel, enabled: false });
      items.push({ label: `Worked today ${s.worked}`, enabled: false });
      if (s.activeTask) items.push({ label: `${s.activeTask.key} · ${s.activeTask.title}`.slice(0, 64), enabled: false });
      items.push({ type: 'separator' });
      items.push({ label: 'Open', click: () => this.openMain('track') });
      if (inSession) {
        items.push({ label: s.status === 'BREAK' ? 'End break' : 'Start break', enabled: !s.idle, click: () => void this.handle({ type: 'break.toggle' }) });
      }
      if (this.mode === 'PUNCH') {
        items.push(
          inSession
            ? { label: 'Punch out', enabled: !s.idle, click: () => void this.trayPunchOut() }
            : { label: 'Punch in', enabled: !s.punch.blocked && !s.serverSession, click: () => void this.trayCommand({ type: 'punchIn' }) },
        );
      }
      items.push({ label: 'Settings', click: () => this.openMain('settings') });
      items.push({ label: 'Check for updates', click: () => void this.trayCommand({ type: 'update.check' }) });
    } else {
      items.push({ label: 'Lexisora Tracker · not signed in', enabled: false }, { type: 'separator' }, { label: 'Open', click: () => this.openMain() });
    }
    items.push({ type: 'separator' }, { label: 'Quit', click: () => void this.requestQuit() });
    return items;
  }

  private async trayCommand(cmd: Command) {
    const r = await this.handle(cmd);
    if (!r.ok) this.opts.shell.notify('Lexisora Tracker', r.error);
    else if (r.message) this.opts.shell.notify('Lexisora Tracker', r.message);
  }

  private async trayPunchOut() {
    const r = await this.handle({ type: 'punchOut' });
    if (!r.ok && r.code === CONFIRM_CODES.earlyPunchOut) {
      const c = await dialog.showMessageBox({ type: 'question', title: 'Lexisora Tracker', message: r.error, buttons: ['Punch out', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true });
      if (c.response === 0) await this.trayCommand({ type: 'punchOut', confirmed: true });
    } else if (!r.ok) this.opts.shell.notify('Lexisora Tracker', r.error);
  }

  // ── sign-in & pairing ───────────────────────────────────────────────────
  private async login(workspace: string, email: string, password: string): Promise<CommandResult> {
    if (this.creds) return fail('PAIRED', 'This device is already paired');
    this.loginForm = { workspace, email, busy: true, error: null, notEligible: false, notice: null };
    this.push();
    try {
      let res: TrackerLoginResponse;
      try {
        res = await this.api.login({ workspace, email, password });
      } catch (e) {
        // The saved address doesn't answer (an old office IP, localhost…): fall back to this build's server once.
        const fallback = normalizeServerUrl(this.opts.defaultServerUrl);
        if (!(e instanceof ApiError && e.network) || this.api.baseUrl === fallback || this.prefs.serverUrlCustom) throw e;
        this.log.add(`${this.api.baseUrl} did not answer · trying ${fallback}`, 'warn');
        this.api.setServer(fallback);
        res = await this.api.login({ workspace, email, password });
      }
      const ws = res.workspace ?? workspace;
      this.prefs.lastWorkspace = ws;
      this.prefs.lastEmail = email;
      this.prefs.serverUrl = this.api.baseUrl;
      this.savePrefs();
      this.pair = {
        pairingToken: res.pairingToken,
        sessionExpiresAt: this.serverDeadline(res.expiresAt),
        login: res,
        workspace: ws,
        deviceId: null,
        code: null,
        codeExpiresAt: null,
        permissions: [],
        status: 'IDLE',
        error: null,
        busy: true,
      };
      this.view = 'pair';
      this.log.add(`Signed in as ${res.user.name}`);
      await this.pairStart();
      return ok();
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'ERROR', String(e));
      if (err.code === 'TRACKER_NOT_ELIGIBLE') this.loginForm.notEligible = true;
      this.loginForm.error =
        err.code === 'TRACKER_NOT_ELIGIBLE'
          ? err.message || vm.FOOTER_NOTE
          : err.code === 'WORKSPACE_NOT_FOUND'
            ? 'Workspace not found. Leave it empty to find it from your email.'
            : err.network && isLoopback(this.api.baseUrl)
              ? `Can't reach ${this.api.baseUrl} — that is this laptop, not the HRMS server. Click Change below and enter the server address from HRMS → My profile → Devices.`
              : err.network
                ? `Can't reach ${this.api.baseUrl}. Check your internet connection and the server address (Change below).`
                : err.code === 'HTTP_404' || err.code === 'HTTP_405' || (err.status === 404 && /^Cannot (GET|POST)/.test(err.message))
                  ? `${this.api.baseUrl} isn't a Lexisora HRMS server. Check the server address.`
                  : err.status >= 500
                    ? 'The server is starting up or had a problem. Try signing in again in a minute.'
                    : err.message;
      return fail(err.code, this.loginForm.error);
    } finally {
      this.loginForm.busy = false;
    }
  }

  private async pairStart() {
    const p = this.pair;
    if (!p) return;
    p.busy = true;
    p.error = null;
    this.push();
    try {
      const r = await this.api.pairStart(p.pairingToken, { hostname: this.identity.hostname, os: this.identity.os, appVersion: this.opts.appVersion, deviceUuid: this.deviceUuid });
      if (this.pair !== p) return;
      p.deviceId = r.deviceId;
      p.code = r.code;
      p.codeExpiresAt = this.serverDeadline(r.expiresAt);
      // The server keeps the sign-in alive for the code's life + 5 min (devices.service pairStart).
      p.sessionExpiresAt = Math.max(p.sessionExpiresAt, p.codeExpiresAt + 5 * 60_000);
      p.permissions = r.permissions?.length ? r.permissions : vm.DEFAULT_PERMISSIONS;
      p.status = 'PENDING';
      this.log.add('Pairing code issued');
      this.schedulePairPoll(r.pollAfterSec ?? 3);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return this.pairSessionExpired();
      p.status = 'ERROR';
      p.error = e instanceof ApiError ? e.message : String(e);
    } finally {
      p.busy = false;
      this.push();
    }
  }

  /**
   * A server timestamp as a deadline on this PC's clock. PCs are often hours off (wrong time zone with the
   * clock set by hand to IST), which made every pairing code look expired the moment it was issued.
   */
  private serverDeadline(iso: string): number {
    const at = Date.parse(iso);
    const serverNow = this.api.lastServerDate;
    return serverNow ? this.now() + (at - serverNow) : at;
  }

  private pairSessionExpired() {
    this.clearPairTimer();
    this.pair = null;
    this.view = 'login';
    this.loginForm.error = 'Your sign-in expired. Sign in again to pair this device';
    this.push();
  }

  private schedulePairPoll(sec: number) {
    this.clearPairTimer();
    this.pairTimer = setTimeout(() => void this.pollPair(false), Math.max(1, sec) * 1000);
  }

  private clearPairTimer() {
    if (this.pairTimer) clearTimeout(this.pairTimer);
    this.pairTimer = null;
  }

  private async pollPair(manual: boolean): Promise<CommandResult> {
    const p = this.pair;
    if (!p || !p.deviceId) return fail('NO_PAIRING', 'Get a pairing code first');
    // The 10-minute code life only matters until the code is entered: an AWAITING_HR request waits for HR (up to 72 h).
    if (p.status === 'EXPIRED' || (p.status === 'PENDING' && p.codeExpiresAt && this.now() > p.codeExpiresAt)) {
      p.status = 'EXPIRED';
      return fail('EXPIRED', 'This code has expired. Get a new code.');
    }
    this.clearPairTimer();
    let r: PairStatusResponse;
    try {
      r = await this.api.pairStatus(p.pairingToken);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        this.pairSessionExpired();
        return fail('PAIRING_SESSION_EXPIRED', 'Your sign-in expired. Sign in again to pair this device');
      }
      if (this.pair === p) this.schedulePairPoll(5);
      return fail('NETWORK', e instanceof ApiError ? e.message : String(e));
    }
    if (this.pair !== p) return ok();
    switch (r.status) {
      case 'APPROVED':
        this.completePairing(r);
        return ok();
      case 'AWAITING_HR':
        p.status = 'AWAITING_HR';
        this.schedulePairPoll(5);
        return manual ? fail('AWAITING_HR', 'Waiting for HR approval') : ok();
      case 'PENDING':
        p.status = 'PENDING';
        this.schedulePairPoll(3);
        return manual ? fail('NOT_APPROVED', 'Not approved yet') : ok();
      case 'REJECTED':
        p.status = 'REJECTED';
        p.error = 'The pairing request was rejected. Get a new code to try again.';
        return fail('REJECTED', p.error);
      default:
        p.status = 'EXPIRED';
        return fail('EXPIRED', 'This code has expired. Get a new code.');
    }
  }

  private completePairing(r: Extract<PairStatusResponse, { status: 'APPROVED' }>) {
    const p = this.pair!;
    this.clearPairTimer();
    const u = p.login.user;
    const creds: Credentials = {
      serverUrl: this.api.baseUrl,
      workspace: p.workspace,
      deviceId: r.deviceId ?? p.deviceId!,
      deviceToken: r.deviceToken,
      hostname: r.device?.hostname ?? this.identity.hostname,
      os: r.device?.os ?? this.identity.os,
      pairedAt: r.device?.pairedAt ?? new Date().toISOString(),
      mode: p.login.mode,
      modeMessage: p.login.modeMessage,
      user: { name: u.name, initials: u.initials, email: u.email, empCode: u.empCode, workMode: u.workMode, tenantName: u.tenantName },
    };
    this.pair = null;
    this.adoptCredentials(creds);
    this.log.add('Device paired');
    this.opts.shell.toast(`${creds.hostname} paired`);
  }

  /** Start working as `creds` (after pairing or "Switch account"): home screen, online loops, that person's data. */
  private adoptCredentials(creds: Credentials) {
    if (this.prefs.lastPairedEmail && this.prefs.lastPairedEmail !== creds.user.email) {
      // A different person on this PC: never replay someone else's queued time.
      this.store.clear();
      this.engine = this.makeEngine(null);
      this.cache = emptyCache();
    }
    this.prefs.lastPairedEmail = creds.user.email;
    this.savePrefs();
    this.forgetSessionReplies();
    this.local.writeCredentials(creds);
    this.creds = creds;
    this.api.token = creds.deviceToken;
    this.mode = creds.mode;
    this.modeMessage = creds.modeMessage;
    this.view = 'home';
    this.tab = 'track';
    this.loginForm = { ...this.loginForm, error: null, notice: null, notEligible: false };
    this.startOnline();
    this.saveCache();
    this.saveSnapshot();
  }

  /**
   * "Switch account" (a shared or borrowed PC): someone else signs in on this paired tracker without a
   * pairing code. Step 1 (not confirmed) checks the sign-in with the server and asks for confirmation
   * naming both people. Step 2 closes what the current person tracked (on break if punched in, as with
   * sign-out), syncs it, and the server moves the device to the new person, whose punch, summary and
   * tasks then load from the server.
   */
  private async switchAccount(cmd: { workspace: string; email: string; password: string; confirmed?: boolean }): Promise<CommandResult> {
    if (!this.creds) return this.login(cmd.workspace, cmd.email, cmd.password);
    const current = this.creds.user;
    if (cmd.email === current.email.toLowerCase()) return fail('ALREADY_SIGNED_IN', `You're already signed in as ${current.name}.`);
    if (this.unpairState.busy) return fail('BUSY', 'Please wait…');
    if (!this.isOnline()) return fail('OFFLINE', 'Connect to the internet to switch accounts.');
    const signIn = { workspace: cmd.workspace, email: cmd.email, password: cmd.password };
    const punchedIn = this.engine.status !== 'OUT';
    const monitorOnly = this.mode === 'MONITOR_ONLY';

    if (!cmd.confirmed) {
      // Check the password first, so the warning can name who will be signed in.
      const r = await this.api.switchAccount({ ...signIn, dryRun: true });
      return fail(CONFIRM_CODES.switchAccount, `${current.name} is already signed in on this tracker`, { current: current.name, next: r.user.name, punchedIn, monitorOnly });
    }
    return this.performSwitch((awayBreak) => this.api.switchAccount({ ...signIn, awayBreak }));
  }

  /**
   * lexisora-tracker://handover?t=<code>: someone signed in (or punched in) on the web portal on this PC.
   * The tracker follows them: it asks the server who that is (the code is not used up), and when it is
   * someone else than the person signed in here it opens and asks "switch the tracker to them?".
   * No password and no pairing code: the code proves their web session, this device is already paired.
   */
  async handleDeepLink(raw: string) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return;
    }
    if (url.protocol !== `${TRACKER_PROTOCOL}:` || (url.hostname || url.pathname.replace(/^\/+/, '')) !== 'handover') return;
    const token = url.searchParams.get('t') ?? '';
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) return;
    this.log.add('Web sign-in on this PC · checking who it is');
    if (!this.creds) {
      // Not paired yet: the normal sign-in + pairing applies (an unpaired PC is not a trusted device yet).
      this.loginForm = { ...this.loginForm, notice: 'Sign in here once to pair this PC. After that the tracker follows whoever signs in on the web on this PC.' };
      this.openMain('track');
      this.push();
      return;
    }
    if (this.unpairState.busy || this.handover?.busy) return;
    try {
      const r = await this.api.handover({ token, dryRun: true });
      // Working right now (tracking here, or punched in on the server): ask first — they go on break.
      const serverStatus = this.cache.today?.date === istDayKey(this.now()) ? this.cache.today.status : undefined;
      const punchedIn = this.engine.status !== 'OUT' || (serverStatus !== undefined && serverStatus !== 'OUT');
      if (!punchedIn) {
        // Nobody is working on this tracker: it simply follows the web sign-in, no question.
        const from = this.creds.user.name;
        this.log.add(`Web sign-in on this PC by ${r.user.name} · switching the tracker`);
        const res = await this.performSwitch((awayBreak) => this.api.handover({ token, awayBreak })).catch(toFailure);
        if (res.ok) {
          this.opts.shell.notify('Lexisora Tracker', `Tracker switched from ${from} to ${r.user.name} (signed in on the web portal on this PC)`);
          return;
        }
        // Didn't go through (e.g. sync pending): show the question with the reason, so they can retry.
        this.handover = { token, current: from, next: r.user.name, punchedIn: false, monitorOnly: this.mode === 'MONITOR_ONLY', busy: false, error: res.error ?? null };
        this.openMain('track');
        this.opts.shell.attention();
        return;
      }
      this.handover = {
        token,
        current: this.creds.user.name,
        next: r.user.name,
        punchedIn,
        monitorOnly: this.mode === 'MONITOR_ONLY',
        busy: false,
        error: null,
      };
      this.openMain('track');
      this.opts.shell.attention();
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      if (err?.code === 'ALREADY_SIGNED_IN') this.log.add(`Web sign-in on this PC · already ${this.creds.user.name}`);
      else {
        const msg = err?.message ?? "Couldn't switch the tracker to your web sign-in.";
        this.log.add(msg, 'warn');
        this.opts.shell.notify('Lexisora Tracker', msg);
      }
    } finally {
      this.push();
    }
  }

  private async answerHandover(accept: boolean): Promise<CommandResult> {
    const h = this.handover;
    if (!h) return ok();
    if (!accept) {
      this.handover = null;
      this.log.add(`Kept ${h.current} signed in (web sign-in by ${h.next} ignored)`);
      return ok();
    }
    h.busy = true;
    h.error = null;
    this.push();
    const r = await this.performSwitch((awayBreak) => this.api.handover({ token: h.token, awayBreak })).catch(toFailure);
    if (r.ok) this.handover = null;
    else Object.assign(h, { busy: false, error: r.error });
    return r;
  }

  /**
   * The switch itself ("Switch account" and the web hand-over): close what the current person tracked
   * (on break if punched in, as with sign-out), sync it, then `callServer` moves the device to the new
   * person, whose punch, summary and tasks load from the server.
   */
  private async performSwitch(callServer: (awayBreak: boolean) => Promise<TrackerSwitchResponse>): Promise<CommandResult> {
    if (!this.creds) return fail('NOT_PAIRED', 'Pair this device first');
    const current = this.creds.user;
    if (this.unpairState.busy) return fail('BUSY', 'Please wait…');
    if (this.engine.prompting) return fail('IDLE_UNRESOLVED', `Choose how to count ${current.name}'s idle time first`);
    const punchedIn = this.engine.status !== 'OUT';
    const monitorOnly = this.mode === 'MONITOR_ONLY';

    this.unpairState = { busy: true, progress: 'Switching account…' };
    this.push();
    try {
      if (punchedIn) {
        // Close what was tracked so far without punching out: the current person goes on break (as with
        // sign-out); a biometric (monitor-only) session just stops tracking here.
        const biometricSession = this.engine.attached && monitorOnly;
        this.handleOutput(this.engine.punchOut(this.now(), { detach: true }));
        this.cache.sessionStartedAt = null;
        this.cache.signOutBreak = !biometricSession;
        this.saveCache();
        this.log.add(`${current.name} · on break (account switched)`);
      }
      const awayBreak = !!this.cache.signOutBreak;
      if (this.store.queue.size) {
        this.unpairState = { busy: true, progress: `Syncing ${current.name}'s time…` };
        this.push();
        await this.sync.flush();
        const left = this.store.queue.size;
        if (left) return fail('SYNC_PENDING', `${plural(left, 'entry').replace('entrys', 'entries')} of ${current.name}'s time not synced yet. Check the connection and try again.`);
      }
      // The old device's socket closes first: the server revoking it must not sign the new person out here.
      this.stopOnline();
      let r: TrackerSwitchResponse;
      try {
        r = await callServer(awayBreak);
        if (!r.deviceToken || !r.deviceId) throw new ApiError(500, 'SWITCH_FAILED', 'The server did not finish the switch. Try again.');
      } catch (e) {
        this.startOnline(); // still the current person's tracker
        throw e;
      }
      this.sync.stop();
      this.update = null;
      if (this.upd?.stage !== 'installing') this.upd = null;
      this.lastShot = null;
      this.pendingSwitch = null;
      this.lastLocalPunchAt = 0;
      this.startPrompt = { open: false, dismissedAt: null, openedWindow: false };
      this.opts.shell.widgetClose();
      const workspace = r.workspace ?? this.creds.workspace;
      this.prefs.lastWorkspace = workspace;
      this.prefs.lastEmail = r.user.email;
      this.adoptCredentials({
        serverUrl: this.api.baseUrl,
        workspace,
        deviceId: r.deviceId,
        deviceToken: r.deviceToken,
        hostname: r.device?.hostname ?? this.creds.hostname,
        os: r.device?.os ?? this.creds.os,
        pairedAt: r.device?.pairedAt ?? iso(this.now()),
        mode: r.mode,
        modeMessage: r.modeMessage,
        user: r.user,
      });
      this.log.add(`Account switched · ${current.name} → ${r.user.name}`);
      this.opts.shell.toast(`Signed in as ${r.user.name}`);
      // "Switch account" here: the web portal in this PC's browser follows (signs out the previous person).
      if (r.webSignIn && /^https?:\/\//i.test(this.api.baseUrl)) {
        const url = `${this.api.baseUrl.replace(/\/+$/, '')}${TRACKER_WEB_SIGNIN_PATH}?t=${encodeURIComponent(r.webSignIn.token)}`;
        void electronShell.openExternal(url).catch(() => undefined);
        this.log.add(`Web portal opened as ${r.user.name}`);
      }
      return ok(`Signed in as ${r.user.name}`);
    } finally {
      this.unpairState = { busy: false, progress: null };
    }
  }

  private async newCode(): Promise<CommandResult> {
    if (!this.pair) return fail('NO_SESSION', 'Sign in again to pair this device');
    if (this.now() > this.pair.sessionExpiresAt) {
      this.pairSessionExpired();
      return fail('PAIRING_SESSION_EXPIRED', 'Your sign-in expired. Sign in again to pair this device');
    }
    await this.pairStart();
    return this.pair?.status === 'PENDING' ? ok('New code issued') : fail('PAIR_FAILED', this.pair?.error ?? 'Could not get a new code');
  }

  private async cancelPair(): Promise<CommandResult> {
    const p = this.pair;
    this.clearPairTimer();
    this.pair = null;
    this.view = 'login';
    if (p) void this.api.pairCancel(p.pairingToken).catch(() => undefined);
    return ok();
  }

  /** Device revoked by HR, token rejected, or unpaired from the web: back to sign-in, keep the queue for a re-pair. */
  private onRevoked(notice: string) {
    if (!this.creds) return;
    const now = this.now();
    if (this.engine.status !== 'OUT') this.handleOutput(this.engine.punchOut(now, { detach: true }));
    this.cache.sessionStartedAt = null;
    this.forgetSessionReplies();
    this.stopOnline();
    this.sync.stop();
    this.local.clearCredentials();
    this.creds = null;
    this.api.token = null;
    this.view = 'login';
    this.tab = 'track';
    this.loginForm = { ...this.loginForm, busy: false, error: null, notEligible: false, notice };
    this.opts.shell.widgetClose();
    this.opts.shell.notify('Lexisora Tracker', notice);
    this.log.add(notice, 'warn');
    this.saveSnapshot();
    this.saveCache();
    this.push();
  }

  private async signOut(cmd: { confirmed?: boolean; discard?: 'UNPAIR' }): Promise<CommandResult> {
    if (!this.creds) {
      this.view = 'login';
      return ok();
    }
    if (this.unpairState.busy) return fail('BUSY', 'Signing out…');
    // Punched in (here or on the web): signing out puts you on break — you stay punched in, the timer
    // pauses and the time until you're back (sign in again, punch, or the tracker works again) counts
    // as break on the server. Biometric sessions (monitor only) just stop tracking.
    const punchedIn = this.engine.status !== 'OUT';
    const biometricSession = punchedIn && this.engine.attached && this.mode === 'MONITOR_ONLY';
    if (punchedIn && !cmd.confirmed && !cmd.discard) return fail(CONFIRM_CODES.unpairPunchOut, 'Go on break and sign out?');
    if (this.engine.prompting) return fail('IDLE_UNRESOLVED', 'Choose how to count your idle time first');
    if (punchedIn) {
      // Close what was tracked so far without punching out (the server keeps the session open).
      this.handleOutput(this.engine.punchOut(this.now(), { detach: true }));
      this.cache.sessionStartedAt = null;
      // Kept until the sign-out finishes: a retry (entries had to sync first) still starts the break.
      this.cache.signOutBreak = !biometricSession;
      this.saveCache();
      this.log.add(biometricSession ? 'Tracking stopped (signed out)' : 'Signed out · on break until you are back');
    }
    // The server starts the break only if the session is still open, so a stale flag does nothing.
    const awayBreak = !!this.cache.signOutBreak;
    const queued = this.store.queue.size;
    if (queued > 0 && !cmd.discard) {
      if (!this.isOnline()) return fail(CONFIRM_CODES.unpairOffline, `${plural(queued, 'entry').replace('entrys', 'entries')} not synced — connect first`, { queued });
      this.unpairState = { busy: true, progress: `Syncing ${plural(queued, 'entry').replace('entrys', 'entries')}…` };
      this.push();
      await this.sync.flush();
      this.unpairState = { busy: false, progress: null };
      const left = this.store.queue.size;
      if (left > 0) return fail(CONFIRM_CODES.unpairOffline, `${plural(left, 'entry').replace('entrys', 'entries')} not synced — connect first`, { queued: left });
    }
    if (this.isOnline()) {
      this.unpairState = { busy: true, progress: 'Unpairing…' };
      this.push();
      try {
        await this.api.unpair(awayBreak);
      } catch {
        /* the credential is removed locally either way */
      }
    }
    this.finishSignOut(!!cmd.discard);
    return ok('Signed out · this device is unpaired');
  }

  private finishSignOut(discard: boolean) {
    this.forgetSessionReplies();
    this.stopOnline();
    this.sync.stop();
    if (discard) this.store.clear();
    this.local.clearCredentials();
    this.creds = null;
    this.api.token = null;
    this.engine = this.makeEngine(null);
    this.cache = emptyCache();
    this.update = null;
    if (this.upd?.stage !== 'installing') this.upd = null;
    this.lastShot = null;
    this.saveSnapshot();
    this.saveCache();
    this.opts.shell.widgetClose();
    this.view = 'login';
    this.tab = 'track';
    this.unpairState = { busy: false, progress: null };
    this.loginForm = { ...this.loginForm, busy: false, error: null, notEligible: false, notice: 'Signed out · this device is no longer paired.' };
    this.log.add(discard ? 'Unpaired · unsynced entries discarded' : 'Signed out & unpaired');
  }

  // ── tracking ─────────────────────────────────────────────────────────────
  private defaultTaskId(): string | null {
    return this.cache.tasks[0]?.id ?? null;
  }

  private punchBlocked(now: number): string | null {
    if (this.update?.mandatory) {
      if (this.upd && this.upd.version === this.update.version && this.upd.stage !== 'failed') return `Update required · v${this.update.version} is installing by itself, the tracker reopens in a moment`;
      return `Update required · install v${this.update.version} to punch in`;
    }
    const oldest = this.store.queue.oldestCreatedAt();
    return vm.offlineBlock({
      online: this.isOnline(),
      queued: this.store.queue.size,
      lastSyncAt: this.cache.lastSyncAt,
      oldestPendingAt: oldest,
      now,
      retentionDays: this.cache.policy?.offlineRetentionDays ?? 7,
    });
  }

  private async punchIn(): Promise<CommandResult> {
    if (this.view !== 'home') return fail('NOT_PAIRED', 'Pair this device first');
    if (this.mode === 'MONITOR_ONLY') return fail('PUNCH_NOT_ALLOWED', this.modeMessage ?? vm.MONITOR_ONLY_MESSAGE);
    if (this.engine.status !== 'OUT') return fail('ALREADY_PUNCHED_IN', 'You are already punched in');
    if (this.punchBusy) return fail('BUSY', 'One moment…');
    const now = this.now();
    const blocked = this.punchBlocked(now);
    if (blocked) return fail('PUNCH_BLOCKED', blocked);
    const snap = this.engine.snapshot();
    const prevStart = this.cache.sessionStartedAt;
    this.lastLocalPunchAt = now;
    const out = this.engine.punchIn(now, this.engine.activeTaskId ?? this.defaultTaskId());
    this.handleOutput(out, { punch: 'skip' });
    this.cache.sessionStartedAt = now;
    const ev = out.events.find(isPunchEvent);
    const r = ev ? await this.deliverPunch(ev) : ok();
    if (!r.ok) {
      this.engine = this.makeEngine(snap);
      this.cache.sessionStartedAt = prevStart;
      this.saveSnapshot();
      return r;
    }
    this.tab = 'track';
    this.log.add(r.message ? 'Punched in · desktop (offline)' : 'Punched in · desktop');
    if (this.prefs.showTrayWidget) this.opts.shell.widgetOpen();
    this.saveSnapshot();
    this.saveCache();
    return r;
  }

  private async punchOut(confirmed: boolean): Promise<CommandResult> {
    if (this.engine.status === 'OUT') return fail('NOT_PUNCHED_IN', 'You are not punched in');
    if (this.mode === 'MONITOR_ONLY' && this.engine.attached) return fail('PUNCH_NOT_ALLOWED', 'Office staff punch out with biometric.');
    if (this.engine.prompting) return fail('IDLE_UNRESOLVED', 'Choose how to count your idle time first');
    const now = this.now();
    if (!confirmed) {
      const t = this.cache.today && this.cache.today.date === istDayKey(now) ? this.cache.today : null;
      const q = vm.earlyPunchOutPrompt(now, this.cache.policy, t?.punchOutBy);
      if (q) return fail(CONFIRM_CODES.earlyPunchOut, q);
    }
    this.lastLocalPunchAt = now;
    const out = this.engine.punchOut(now);
    this.handleOutput(out, { punch: 'skip' });
    this.cache.sessionStartedAt = null;
    this.tab = 'summary';
    this.log.add('Punched out');
    this.opts.shell.widgetClose();
    const ev = out.events.find(isPunchEvent);
    const r = ev ? await this.deliverPunch(ev) : ok();
    void this.sync.flush();
    this.saveSnapshot();
    if (!r.ok) {
      this.log.add(`Punch out not recorded on the server: ${r.error}`, 'warn');
      return fail(r.code, `Punched out here, but the server said: ${r.error}`);
    }
    return r;
  }

  /** Online-first punch (keeps queued punches in order); falls back to the outbox when offline. */
  private async deliverPunch(ev: EngineEvent): Promise<CommandResult> {
    const input = punchInput(ev);
    const offlineMsg = `Punched ${input.direction === 'IN' ? 'in' : 'out'} offline · syncs when you reconnect`;
    if (!this.isOnline() || this.store.queue.nextPunch()) {
      this.store.append('punch', ev.clientId, input);
      this.sync.trigger(300);
      return ok(this.isOnline() ? undefined : offlineMsg);
    }
    this.punchBusy = true;
    this.push();
    const t0 = this.now();
    try {
      const r = await this.api.punch(input);
      this.punchBusy = false;
      this.applyToday(r.today, t0);
      return ok();
    } catch (e) {
      if (e instanceof ApiError && e.retryable) {
        this.store.append('punch', ev.clientId, input);
        this.sync.trigger(2000);
        return ok(offlineMsg);
      }
      return toFailure(e);
    } finally {
      this.punchBusy = false;
    }
  }

  /** A queued punch the server refused for good (e.g. PUNCH_NOT_ALLOWED, PUNCH_TOO_OLD). */
  private onPunchRejected(input: TrackerPunchInput, err: ApiError) {
    const msg = `Punch ${input.direction === 'IN' ? 'in' : 'out'} was not accepted: ${err.message}`;
    this.log.add(msg, 'warn');
    this.opts.shell.notify('Lexisora Tracker', msg);
    if (input.direction === 'IN' && this.engine.status !== 'OUT' && !this.engine.attached) {
      this.handleOutput(this.engine.punchOut(this.now(), { detach: true }));
      this.cache.sessionStartedAt = null;
    }
    this.push();
  }

  /**
   * Where this device's record of an open server session starts: the session's punch-in (so the
   * tracker's worked time matches the web clock), but after anything already tracked today on any
   * device, so the new segment never overlaps one the server already has.
   */
  private attachSince(t: TrackerToday, now: number): number {
    const start = t.punchedInAt ? Date.parse(t.punchedInAt) : NaN;
    if (!Number.isFinite(start) || start >= now) return now;
    const day = istDayKey(now);
    const ends: number[] = [];
    if (t.date === day) for (const x of t.timeline ?? []) ends.push(Date.parse(x.endAt));
    if (this.engine.dayKey === day) for (const s of this.engine.segments) ends.push(s.endedAt);
    const since = Math.min(Math.max(start, ...ends.filter(Number.isFinite)), now);
    // Not over a break the server has (signed out while punched in, a web break): that stays break.
    const clock = t.date === day ? t.clock : null;
    const b = this.cache.today;
    const offset = clock && b ? vm.serverOffsetMs(clock.serverNow, b.requestedAt, b.fetchedAt) : 0;
    return vm.attachFrom(since, now, clock, offset);
  }

  private async attach(): Promise<CommandResult> {
    if (this.engine.status !== 'OUT') return fail('ALREADY_TRACKING', 'Already tracking on this device');
    // Fresh server state first: a break started or ended since the last refresh decides where tracking starts.
    await this.refreshToday();
    if (this.engine.status !== 'OUT') return ok('Tracking continues on this device');
    const t = this.cache.today;
    if (!t || t.status === 'OUT') return fail('NO_SESSION', 'There is no open session to continue. Punch in instead.');
    const now = this.now();
    this.handleOutput(this.engine.punchIn(now, this.engine.activeTaskId ?? this.defaultTaskId(), { attached: true, since: this.attachSince(t, now) }));
    this.cache.sessionStartedAt = now;
    const src = vm.serverSessionView(t)?.label ?? 'Open session';
    this.log.add(`${src} · tracking continues here`);
    if (this.prefs.showTrayWidget) this.opts.shell.widgetOpen();
    this.saveSnapshot();
    return ok('Tracking continues on this device');
  }

  private toggleBreak(): CommandResult {
    if (this.engine.status === 'OUT') return fail('NOT_PUNCHED_IN', 'Punch in first');
    const wasBreak = this.engine.status === 'BREAK';
    this.handleOutput(this.engine.toggleBreak(this.now()));
    // Ending the break here also ends a sign-out break on the server (BREAK_END).
    this.cache.awayBreak = false;
    this.log.add(wasBreak ? 'Break ended' : 'Break started');
    return ok();
  }

  /**
   * Signed out of the web portal while punched in (START): the break starts here too, so tracking,
   * the timeline and the timer show a break. Signed in again (END): a break started that way ends.
   * A break the user started themselves is left alone.
   */
  private remoteBreak(p: TrackerBreakCommand | null) {
    if (!p || this.view !== 'home') return;
    // Not tracking here: the fresh break state still decides where "Continue tracking here" starts.
    this.scheduleTodayRefresh();
    if (this.engine.prompting) return;
    const now = this.remoteAt(p.at);
    if (p.action === 'START') {
      if (this.engine.status !== 'WORKING') return;
      this.handleOutput(this.engine.toggleBreak(now));
      this.cache.awayBreak = true;
      const msg = 'Signed out of the web portal · you are on break until you are back';
      this.log.add(msg);
      this.opts.shell.notify('Lexisora Tracker', msg, () => this.openMain('track'));
    } else {
      if (this.engine.status !== 'BREAK' || !this.cache.awayBreak) return;
      this.handleOutput(this.engine.toggleBreak(now));
      this.cache.awayBreak = false;
      this.log.add('Signed in again · break ended');
    }
    this.saveCache();
    this.saveSnapshot();
    this.push();
  }

  /**
   * When a remote break command took effect: the server's own second (`at`) when it is just before now —
   * the tracker follows the server's clock, so that is the same second the web stopped at — never before
   * the running segment began, never in the future. Anything else (old command, clock not aligned): now.
   */
  private remoteAt(at: string | undefined): number {
    const now = this.now();
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t) || t > now || now - t > 10_000) return now;
    return Math.max(t, this.engine.openSegment?.startedAt ?? t);
  }

  private switchTask(taskId: string): CommandResult {
    const t = this.taskList().find((x) => x.id === taskId);
    if (!t) return fail('UNKNOWN_TASK', 'That task is no longer assigned to you');
    if (taskId === this.engine.activeTaskId) return ok();
    this.handleOutput(this.engine.switchTask(this.now(), taskId));
    this.log.add(`Switched to ${t.key}`);
    return ok();
  }

  private resolveIdle(resolution: 'WORKING' | 'BREAK' | 'IDLE', note?: string, claimType?: 'WORKING' | 'IDLE'): CommandResult {
    if (!this.engine.prompting) return fail('NO_IDLE', 'There is no idle time to classify');
    if (resolution === 'WORKING' && this.cache.policy && !this.cache.policy.idleClaimsAllowed) return fail('CLAIMS_OFF', 'Idle claims are turned off by HR');
    const idleReason = resolution === 'WORKING' && claimType === 'IDLE';
    if (idleReason && !note?.trim()) return fail('REASON_REQUIRED', 'Type why you were idle');
    const out = this.engine.resolveIdle(this.now(), resolution, note || undefined, idleReason ? 'IDLE' : undefined);
    const idleMs = out.segments.filter((s) => s.resolution).reduce((sum, s) => sum + (s.endedAt - s.startedAt), 0);
    const mins = idleMs ? Math.max(1, Math.round(idleMs / 60_000)) : 0;
    this.handleOutput(out);
    if (this.pendingSwitch) {
      const cmd = this.pendingSwitch;
      this.pendingSwitch = null;
      void this.remoteSwitch(cmd);
    }
    const msg = idleReason
      ? `Idle reason submitted · ${mins} min counted as active time`
      : resolution === 'WORKING'
        ? `Submitted · ${mins} min counted as active time`
        : resolution === 'BREAK'
          ? 'Idle counted as break'
          : `Idle logged · ${mins} min deducted`;
    this.log.add(msg);
    return ok(msg);
  }

  /** Idle dialog "Internal meeting" picker: fetched fresh each time, falling back to the last list when offline. */
  private async idleCoworkers(): Promise<CommandResult> {
    if (!this.isOnline()) return this.coworkersCache ? { ok: true, data: this.coworkersCache } : fail('OFFLINE', 'Coworker list needs a connection');
    try {
      const list = await this.api.coworkers();
      this.coworkersCache = list;
      return { ok: true, data: list };
    } catch (e) {
      if (this.coworkersCache) return { ok: true, data: this.coworkersCache };
      return toFailure(e);
    }
  }

  private setTab(tab: TrackerTab): CommandResult {
    this.tab = tab;
    if (tab === 'settings') this.syncLoginItemPref();
    if (tab === 'summary') void this.refreshToday();
    return ok();
  }

  /** "Add to weekly timesheet": close the open segment, force a sync and confirm the day. */
  private async confirmDay(): Promise<CommandResult> {
    if (!this.creds) return fail('NOT_PAIRED', 'Pair this device first');
    const today = this.cache.today?.date === this.engine.dayKey ? this.cache.today : null;
    if (today?.weekSubmitted) return fail('WEEK_SUBMITTED', vm.WEEK_SUBMITTED_HINT);
    if (this.confirmBusy) return fail('BUSY', 'Syncing…');
    const now = this.now();
    const date = this.engine.dayKey;
    this.handleOutput(this.engine.checkpoint(now));
    const queueOffline = (): CommandResult => {
      const ev: TrackerEvent = { clientId: randomUUID(), type: 'SUMMARY_CONFIRMED', at: iso(now), taskId: null, payload: { date } };
      this.store.append('event', ev.clientId, ev);
      this.cache.pendingConfirm = date;
      this.saveCache();
      this.log.add('Summary queued (offline)');
      return ok('Summary queued (offline)');
    };
    if (!this.isOnline()) return queueOffline();
    this.confirmBusy = true;
    this.push();
    try {
      const r = await this.sync.flush();
      if (!r.ok) return queueOffline();
      const c = await this.api.confirmDay(date);
      this.cache.pendingConfirm = null;
      if (this.cache.today && this.cache.today.date === date) {
        this.cache.today.confirmedAt = c.confirmedAt;
        this.cache.today.weekSubmitted = c.weekSubmitted;
      }
      this.saveCache();
      this.log.add('Summary synced to timesheet');
      void this.refreshToday();
      return ok('Summary synced to timesheet');
    } catch (e) {
      if (e instanceof ApiError && e.retryable) return queueOffline();
      return toFailure(e);
    } finally {
      this.confirmBusy = false;
    }
  }

  private async confirmPending() {
    const date = this.cache.pendingConfirm;
    if (!date || !this.creds) return;
    try {
      const c = await this.api.confirmDay(date);
      this.cache.pendingConfirm = null;
      if (this.cache.today?.date === date) this.cache.today.confirmedAt = c.confirmedAt;
      this.log.add('Summary synced to timesheet');
      this.saveCache();
    } catch (e) {
      if (!(e instanceof ApiError && e.retryable)) {
        this.cache.pendingConfirm = null;
        this.log.add(`Summary not added: ${e instanceof Error ? e.message : String(e)}`, 'warn');
      }
    }
  }

  private setPref(key: 'launchAtStartup' | 'showTrayWidget' | 'breakReminders', value: boolean): CommandResult {
    if (key === 'breakReminders' && value && (this.cache.policy?.breakReminderMin ?? 120) <= 0) return fail('HR_POLICY', 'Break reminders are turned off in your attendance policy');
    this.prefs[key] = value;
    this.savePrefs();
    if (key === 'launchAtStartup') this.applyLoginItem();
    if (key === 'showTrayWidget') {
      if (value && this.engine.status !== 'OUT') this.opts.shell.widgetOpen();
      if (!value) this.opts.shell.widgetClose();
    }
    if (key === 'breakReminders') this.engine.setConfig(this.engineConfig());
    const label = key === 'launchAtStartup' ? 'Launch at Windows start-up' : key === 'showTrayWidget' ? 'Tray widget' : 'Break reminders';
    this.log.add(`${label} ${value ? 'on' : 'off'}`);
    return ok();
  }

  /** Registers / removes the Windows autostart entry (installed app only; starts hidden in the tray). */
  private applyLoginItem() {
    if (!app.isPackaged) return;
    try {
      app.setLoginItemSettings({ openAtLogin: this.prefs.launchAtStartup, args: ['--hidden'] });
    } catch (e) {
      this.log.add(`Could not update start-up setting: ${String(e)}`, 'warn');
    }
  }

  /** The user may delete the autostart entry outside the app — reflect the real OS state. */
  private syncLoginItemPref() {
    if (!app.isPackaged) return;
    try {
      const s = app.getLoginItemSettings({ args: ['--hidden'] });
      if (s.openAtLogin !== this.prefs.launchAtStartup) {
        this.prefs.launchAtStartup = s.openAtLogin;
        this.savePrefs();
      }
    } catch {
      /* ignore */
    }
  }

  // ── screenshots, idle prompt, reminders ─────────────────────────────────
  private async captureScreenshot() {
    // Never while the idle dialog is open or the PC is locked / asleep (spec T4 §5).
    if (this.capturing || this.engine.status === 'OUT' || this.engine.prompting || this.engine.away) return;
    this.capturing = true;
    const taskId = this.engine.activeTaskId;
    const taskKey = this.taskKey(taskId);
    try {
      const p = this.cache.policy as (typeof this.cache.policy & { screenshotAllMonitors?: boolean }) | null;
      const cap = await captureScreens({ allMonitors: p?.screenshotAllMonitors ?? true, blur: !!p?.blurScreenshots });
      const capturedAt = this.now();
      const clientId = randomUUID();
      const meta: ScreenshotMeta = { clientId, capturedAt: iso(capturedAt), taskId, monitorCount: Math.min(12, Math.max(1, cap.displays)), blurred: cap.blurred };
      this.store.putBlob(clientId, cap.jpeg);
      this.store.append('shot', clientId, meta);
      this.engine.shotTaken();
      this.lastShot = { at: capturedAt, taskKey };
      this.log.add(`Screenshot · ${taskKey}`);
      if (!this.opts.shell.widgetVisible()) {
        this.opts.shell.shotToast({ time: clock(capturedAt), taskKey, blurred: cap.blurred, thumb: cap.thumbDataUrl, audience: vm.SCREENSHOT_AUDIENCE });
      }
      this.sync.trigger(500);
      this.saveSnapshot();
    } catch (e) {
      this.log.add(`Screenshot failed: ${e instanceof Error ? e.message : String(e)}`, 'warn');
    } finally {
      this.capturing = false;
      this.push();
    }
  }

  private onIdleStarted() {
    const v = this.idleView(this.now());
    this.tab = 'track';
    this.log.add(v?.cause === 'NO_INPUT' ? `No input for ${this.cache.policy?.idleThresholdMin ?? 5} min → idle` : (v?.title ?? 'Idle'));
    this.opts.shell.attention();
    if (!this.opts.shell.mainFocused()) this.opts.shell.notify(v?.title ?? "You've been idle", 'Choose how to count this time in Lexisora Tracker or on the web portal.', () => this.openMain('track'));
    this.saveSnapshot();
  }

  private onBreakReminder() {
    if (!this.prefs.breakReminders) return;
    const min = this.cache.policy?.breakReminderMin ?? 120;
    const span = min % 60 === 0 ? plural(min / 60, 'hour') : `${min} minutes`;
    this.log.add('Break reminder');
    this.opts.shell.notify(`You've worked ${span} without a break`, 'Click to start a break.', () => {
      if (this.engine.status === 'WORKING' && !this.engine.prompting) void this.handle({ type: 'break.toggle' });
    });
  }

  /** The open idle dialog as sent with the heartbeat (the web shows the same dialog). */
  private idlePromptWire(): TrackerIdlePrompt | null {
    const st = this.engine.idleState;
    if (!this.engine.prompting || st.phase !== 'PROMPT') return null;
    const v = this.idleView(this.now());
    if (!v) return null;
    return { since: iso(st.since), title: v.title.slice(0, 200), body: v.body.slice(0, 400), claimsAllowed: v.claimsAllowed };
  }

  /**
   * The idle dialog was answered on the web: applied exactly like a click here, but only for the same
   * idle period (`since`) — an old answer never resolves a newer idle time.
   */
  private remoteIdleResolve(p: TrackerIdleResolveCommand | null) {
    const st = this.engine.idleState;
    if (!p || this.view !== 'home' || !this.engine.prompting || st.phase !== 'PROMPT') return;
    const since = Date.parse(p.since);
    if (!Number.isFinite(since) || Math.abs(since - st.since) > 2000) return;
    const r = this.resolveIdle(p.resolution, p.note, p.claimType);
    if (r.ok) {
      this.log.add('Idle answered on the web portal');
      this.opts.shell.toast(r.message ? `Answered on the web · ${r.message}` : 'Answered on the web');
    }
    void this.heartbeat();
    this.push();
  }

  private idleView(now: number) {
    const st = this.engine.idleState;
    if (st.phase !== 'PROMPT') return null;
    const threshold = this.cache.policy?.idleThresholdMin ?? Math.max(1, Math.round(this.engine.config.idleThresholdSec / 60));
    const until = st.cause === 'NO_INPUT' ? null : (st.inputAt ?? now);
    return vm.idleDialog(st.cause, st.since, until, threshold, this.cache.policy?.idleClaimsAllowed ?? true, this.cache.policy?.idleReasons);
  }

  // ── dev "prototype controls" ─────────────────────────────────────────────
  private async simulate(kind: Simulation): Promise<CommandResult> {
    if (!this.opts.isDev) return fail('NOT_AVAILABLE', 'Simulation is only available in development builds');
    const now = this.now();
    const working = this.engine.status === 'WORKING' && this.engine.idleState.phase === 'ACTIVE';
    const openStart = this.engine.openSegment?.startedAt ?? now;
    const back = Math.max(1, this.engine.config.idleThresholdSec) * 1000 + 60_000;
    switch (kind) {
      case 'idle':
        if (!working) return fail('NOT_WORKING', 'Idle ignored · not working');
        this.handleOutput(this.engine.simulateIdle(now));
        return ok();
      case 'screenshot':
        if (this.engine.status === 'OUT') return fail('NOT_PUNCHED_IN', 'Screenshots only while punched in');
        if (this.engine.prompting) return fail('IDLE_UNRESOLVED', 'Screenshots pause until the idle time is classified');
        await this.captureScreenshot();
        return ok();
      case 'offline':
        this.forcedOffline = !this.forcedOffline;
        this.api.forcedOffline = this.forcedOffline;
        this.conn.forceOffline(this.forcedOffline);
        if (this.forcedOffline) {
          this.rt?.stop();
          this.log.add('Connection lost · tracking locally', 'warn');
        } else {
          this.log.add('Reconnecting…');
          this.startRealtime();
          void this.heartbeat();
          if (this.creds) void this.refreshToday();
        }
        return ok();
      case 'lock': {
        if (!working) return fail('NOT_WORKING', 'Lock ignored · not working');
        const since = Math.max(openStart + 1000, now - back);
        this.handleOutput(this.engine.lock(since, 'LOCK', since));
        this.handleOutput(this.engine.unlock(now, 'UNLOCK'));
        return ok();
      }
      case 'appGap': {
        if (!working) return fail('NOT_WORKING', 'Gap ignored · not working');
        const since = Math.max(openStart + 1000, now - back);
        this.handleOutput(this.engine.appQuit(since));
        this.handleOutput(this.engine.recover(now));
        return ok();
      }
      case 'breakReminder':
        this.onBreakReminder();
        return ok();
      case 'clock': {
        // Like changing the Windows clock (which needs admin rights): back 2 h, then restore.
        const back = this.simClockSkewMs === 0;
        this.simClockSkewMs = back ? -2 * 3600_000 : 0;
        this.log.add(back ? 'Simulated: PC clock set back 2 h' : 'Simulated: PC clock restored');
        return ok(back ? 'PC clock set back 2 h (simulated)' : 'PC clock restored (simulated)');
      }
    }
  }

  // ── view model ───────────────────────────────────────────────────────────
  private taskKey(taskId: string | null): string {
    if (!taskId) return 'No task';
    return this.cache.known[taskId]?.key ?? this.cache.tasks.find((t) => t.id === taskId)?.key ?? 'Task';
  }

  private taskList(): TrackerTask[] {
    const list = [...this.cache.tasks];
    const active = this.engine.activeTaskId;
    if (active && !list.some((t) => t.id === active)) {
      const k = this.cache.known[active];
      if (k) list.unshift({ id: active, key: k.key, title: k.title, projectName: k.projectName ?? '' });
    }
    return list;
  }

  /** Server baseline (everything synced from any device) + this device's not-yet-counted segments + the live span. */
  private dayView(now: number): { totals: DayTotals; screenshots: number; bars: Bar[]; baseline: CacheDoc['today']; clockSec: number | null } {
    const live = this.engine.live(now);
    const b = this.cache.today && this.cache.today.date === this.engine.dayKey ? this.cache.today : null;
    const segs = this.engine.segments;
    const local: readonly Segment[] = b ? segs.filter((s) => this.store.queue.has(s.clientId) || s.clientId in this.cache.acks) : segs;
    const delta = computeTotals(local, live);
    const merged = b
      ? combine({ workedSeconds: b.workedSeconds, breakSeconds: b.breakSeconds, idleSeconds: b.idleSeconds, idlePendingSeconds: b.idlePendingSeconds, screenshots: b.screenshots, byTask: b.byTask }, delta)
      : delta;
    // Punched in and out on the web without the tracker: attendance counts that time as worked, so do we.
    const totals = b?.untrackedSeconds ? { ...merged, workedSec: merged.workedSec + b.untrackedSeconds } : merged;
    const day = this.engine.dayKey;
    const pendingShots = this.store.queue.pending('shot').filter((e) => istDayKey(Date.parse((e.payload as ScreenshotMeta).capturedAt)) === day).length;
    const ackedShots = Object.values(this.cache.acks).filter(([, shot]) => shot).length;
    const screenshots = b ? b.screenshots + pendingShots + ackedShots : Math.max(this.engine.shots, pendingShots);
    const serverSpans: TimelineSpan[] = b
      ? (b.timeline ?? []).map((x) => ({ kind: x.kind, label: x.kind === 'WORK' ? x.taskKey : null, from: Date.parse(x.startAt), to: Date.parse(x.endAt) }))
      : [];
    const bars = timelineFromSpans([...serverSpans, ...localSpans(local, live, (id) => this.taskKey(id))]);
    return { totals, screenshots, bars, baseline: b, clockSec: this.webClockSec(now, b, local, live) };
  }

  /**
   * The web's worked clock (same formula, same server numbers) whenever the server has an open session,
   * corrected for what only this device knows yet: break / idle not synced, a break started or ended
   * here (see vm.deviceClockSeconds). Null only without an open session (own totals then).
   */
  private webClockSec(now: number, b: CacheDoc['today'] | null, local: readonly Segment[], live: ReturnType<TrackerEngine['live']>): number | null {
    const c = b?.clock;
    if (!b || !c?.openSessionStart) return null;
    // Everything but work is deducted on the server, claimed idle too until its claim is approved (day-calc).
    const deducted = local.filter((s) => s.kind !== 'WORK');
    const breakEnds = local.filter((s) => s.kind === 'BREAK').map((s) => s.endedAt);
    return vm.deviceClockSeconds(c, now, vm.serverOffsetMs(c.serverNow, b.requestedAt, b.fetchedAt), {
      status: this.engine.status,
      unsyncedDeductedSec: deducted.reduce((t, s) => t + Math.max(0, (s.endedAt - s.startedAt) / 1000), 0),
      localBreakEndAt: breakEnds.length ? Math.max(...breakEnds) : null,
      openBreakAt: live.open?.kind === 'BREAK' ? live.open.startedAt : null,
      unsyncedSpans: deducted.map((s) => ({ from: s.startedAt, to: s.endedAt })),
      localOutAt: this.engine.lastOutAt,
      queuedPunches: this.store.queue
        .pending('punch')
        .map((e) => e.payload as TrackerPunchInput)
        .map((p) => ({ direction: p.direction, at: p.at ? Date.parse(p.at) : NaN }))
        .filter((p) => Number.isFinite(p.at)),
    });
  }

  /** Where the web clock's seconds turn, in local ms (null when the tracker shows its own totals). */
  private clockAnchor(): number | null {
    const b = this.cache.today;
    const c = b?.clock;
    if (!b || !c?.openSessionStart || this.engine.status === 'OUT') return null;
    const open = Date.parse(c.openSessionStart);
    return Number.isFinite(open) ? open - vm.serverOffsetMs(c.serverNow, b.requestedAt, b.fetchedAt) : null;
  }

  /** The 1-second loop, turning just after the web clock's second turns (so both show the same second). */
  private scheduleTick() {
    if (this.shuttingDown) return;
    const anchor = this.clockAnchor();
    const delay = anchor === null ? 1000 : vm.msToNextSecond(this.now(), anchor);
    this.tickTimer = setTimeout(() => {
      this.onTick();
      this.scheduleTick();
    }, delay);
  }

  private buildState(): ViewState {
    const now = this.now();
    const p = this.cache.policy;
    const status = this.engine.status;
    const prompting = this.engine.prompting;
    // Punched in some other way (button, web, task board) while the start pop-up was up: it's answered.
    if (this.startPrompt.open && status !== 'OUT') this.startPrompt = { ...this.startPrompt, open: false, openedWindow: false };
    // Punched out (button, web, biometric) or went on break while the shift pop-up was up: it's answered.
    if (this.shiftDone.open && status !== 'WORKING') this.shiftDone.open = false;
    if (this.shutdownAsk.open && status !== 'WORKING') {
      this.shutdownAsk.open = false;
      this.opts.shell.resetTitle?.();
    }
    const sv = vm.statusView(status, prompting);
    const day = this.dayView(now);
    const tasks = this.taskList();
    const activeId = this.engine.activeTaskId;
    const active = activeId ? (tasks.find((t) => t.id === activeId) ?? null) : null;
    const pair = this.pair;
    const pairStatus = pair && pair.status === 'PENDING' && pair.codeExpiresAt && now > pair.codeExpiresAt ? 'EXPIRED' : (pair?.status ?? 'IDLE');
    const code = pair?.code ?? '';
    const today = day.baseline;
    return {
      view: this.view,
      tab: this.tab,
      isDev: this.opts.isDev,
      appVersion: this.opts.appVersion,
      serverUrl: this.api.baseUrl,
      clock: clock(now),
      login: { ...this.loginForm },
      pair: {
        code: Array.from({ length: 6 }, (_, i) => code[i] ?? ''),
        expiresIn: pair?.codeExpiresAt ? vm.countdown(pair.codeExpiresAt - now) : null,
        status: pairStatus,
        deviceLine: `Device: ${this.identity.hostname} · ${this.identity.os}`,
        permissions: vm.permissionsLine(pair?.permissions),
        busy: pair?.busy ?? false,
        error: pair?.error ?? null,
        userName: pair?.login.user.name ?? null,
      },
      mode: this.mode,
      status,
      statusLabel: sv.label,
      statusTone: sv.tone,
      shiftLabel: vm.shiftLabel(p),
      // Same second as the web clock when in step with the server; own totals otherwise.
      workedSec: Math.floor(day.clockSec ?? day.totals.workedSec),
      worked: hm(day.clockSec ?? day.totals.workedSec),
      workedClock: hms(day.clockSec ?? day.totals.workedSec),
      breakTime: hm(day.totals.breakSec),
      idleTime: hm(day.totals.idleSec),
      idleClaimed: day.totals.claimedSec >= 60 ? hm(day.totals.claimedSec) : null,
      tasks: vm.taskRows(tasks, day.totals.perTask, activeId),
      showTaskSearch: tasks.length > 8,
      activeTask: active ? { id: active.id, key: active.key, title: active.title } : null,
      idle: this.idleView(now),
      startPrompt:
        this.startPrompt.open && status === 'OUT' && !prompting
          ? vm.startPromptView({ mode: this.mode, shiftLabel: vm.shiftLabel(p), blocked: this.punchBlocked(now), workedTodaySec: day.clockSec ?? day.totals.workedSec })
          : null,
      shiftDone:
        this.shiftDone.open && status === 'WORKING' && !prompting
          ? vm.shiftDoneView({ workedSec: day.clockSec ?? day.totals.workedSec, shiftLabel: vm.shiftLabel(p), canPunch: !(this.mode === 'MONITOR_ONLY' && this.engine.attached) })
          : null,
      shutdownAsk: this.shutdownAsk.open && status === 'WORKING' ? vm.shutdownAskView({ logoff: this.shutdownAsk.logoff, workedSec: day.clockSec ?? day.totals.workedSec }) : null,
      punch: { blocked: this.punchBlocked(now), helper: vm.punchHelper(p), busy: this.punchBusy },
      // Sessions this device follows on its own (web, mobile, biometric, its own) never show the card.
      serverSession: this.mode === 'PUNCH' && status === 'OUT' && !this.store.queue.nextPunch() && !this.punchBusy && !this.autoAttachable(today) ? vm.serverSessionView(today) : null,
      monitorNote: this.mode === 'MONITOR_ONLY' ? (this.modeMessage ?? vm.MONITOR_ONLY_MESSAGE) : null,
      nextShot: vm.nextShotLabel({ enabled: this.engine.config.screenshotsEnabled, status, paused: this.engine.shotsPaused, seconds: this.engine.nextShotInSec() }),
      lastInput: vm.lastInputLabel(this.lastIdleSec),
      summary: {
        title: vm.summaryTitle(status, day.totals.workedSec),
        byTask: vm.byTaskRows(tasks, day.totals.perTask, new Map(Object.entries(this.cache.known))),
        screenshots: day.screenshots,
        timeline: day.bars,
        canConfirm: !!this.creds && !today?.weekSubmitted && day.totals.workedSec >= 60 && !this.confirmBusy,
        confirmHint: today?.weekSubmitted ? vm.WEEK_SUBMITTED_HINT : null,
        confirmedAt: this.cache.pendingConfirm
          ? 'Queued · reaches your timesheet when you reconnect'
          : today?.confirmedAt
            ? `Added to your weekly timesheet at ${clock(Date.parse(today.confirmedAt))}`
            : null,
      },
      online: this.isOnline(),
      queued: this.store.queue.size,
      syncing: this.sync.busy || this.confirmBusy,
      lastSyncAt: this.cache.lastSyncAt ? clock(this.cache.lastSyncAt) : null,
      settings: vm.settingsRows({
        policy: p,
        prefs: this.prefs,
        mode: this.mode,
        device: this.creds ? { hostname: this.creds.hostname, pairedAt: this.creds.pairedAt } : null,
        appVersion: this.opts.appVersion,
        update: this.update ? { version: this.update.version, mandatory: !!this.update.mandatory, notes: this.update.notes ?? null, ...this.updView() } : null,
      }),
      account: this.creds ? { name: this.creds.user.name, email: this.creds.user.email } : null,
      handover:
        this.handover && this.creds
          ? { current: this.handover.current, next: this.handover.next, punchedIn: this.handover.punchedIn, monitorOnly: this.handover.monitorOnly, busy: this.handover.busy, error: this.handover.error }
          : null,
      prefs: { launchAtStartup: this.prefs.launchAtStartup, showTrayWidget: this.prefs.showTrayWidget, breakReminders: this.prefs.breakReminders },
      device: this.creds ? { hostname: this.creds.hostname, pairedAt: this.creds.pairedAt } : null,
      update: this.update
        ? { version: this.update.version, mandatory: !!this.update.mandatory, notes: this.update.notes ?? null, hasUrl: !!(this.update.url ?? this.update.downloadUrl), ...this.updView() }
        : null,
      unpair: { ...this.unpairState },
      widget: { open: this.opts.shell.widgetVisible(), lastShot: this.lastShot ? `Last shot ${clock(this.lastShot.at)} · ${this.lastShot.taskKey}` : null },
      log: this.log.recent(8),
    };
  }

  getState(): ViewState {
    return this.lastState ?? this.buildState();
  }

  /** Recompute the view model, push it to every window and refresh the tray. */
  push() {
    if (!this.ready) return;
    const s = this.buildState();
    this.lastState = s;
    this.opts.shell.broadcast(s);
    const dot = this.view === 'home' ? vm.statusView(s.status, !!s.idle).dot : 'OUT';
    const tip = this.view === 'home' ? vm.trayTooltip(s.statusLabel, s.status, s.worked, s.activeTask) : 'Lexisora Tracker · Sign in to start';
    const key = `${dot}|${tip}`;
    if (key !== this.lastTray) {
      this.lastTray = key;
      this.opts.shell.tray(dot, tip);
    }
  }

  private diagnostics() {
    const c = this.creds;
    return {
      app: 'Lexisora Tracker',
      version: this.opts.appVersion,
      electron: process.versions.electron,
      os: this.identity.os,
      server: this.api.baseUrl,
      workspace: c?.workspace ?? null,
      deviceId: c?.deviceId ?? null,
      hostname: c?.hostname ?? this.identity.hostname,
      pairedAt: c?.pairedAt ?? null,
      user: c?.user.email ?? null,
      mode: this.mode,
      online: this.isOnline(),
      realtime: this.rt?.connected ?? false,
      queue: this.store.queue.counts(),
      outboxBytes: this.store.fileSize(),
      corruptLines: this.store.corruptLines,
      lastSyncAt: this.cache.lastSyncAt ? iso(this.cache.lastSyncAt) : null,
      lastSyncError: this.sync.lastError,
      policyUpdatedAt: this.cache.policy?.updatedAt ?? null,
      clock: { adjusted: this.clock.adjusted, offsetSec: Math.round(this.clock.offsetMs / 1000), pcClock: iso(Date.now()) },
      engine: {
        status: this.engine.status,
        day: this.engine.dayKey,
        segments: this.engine.segments.length,
        screenshots: this.engine.shots,
        idle: this.engine.idleState.phase,
        activeTaskId: this.engine.activeTaskId,
      },
      log: this.log.recent(20),
    };
  }

  // ── persistence ──────────────────────────────────────────────────────────
  private saveSnapshot() {
    try {
      this.local.snapshot.write(this.engine.snapshot());
      this.lastSave = this.now();
    } catch (e) {
      this.log.add(`Could not save tracker state: ${String(e)}`, 'error');
    }
  }

  private saveCache() {
    try {
      this.local.cache.write(this.cache);
    } catch {
      /* next save retries */
    }
  }

  private savePrefs() {
    try {
      this.local.writePrefs(this.prefs);
    } catch {
      /* ignore */
    }
  }
}
