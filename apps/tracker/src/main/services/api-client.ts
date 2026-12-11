import type {
  PairStartInput,
  PairStartResponse,
  PairStatusResponse,
  ScreenshotMeta,
  ScreenshotUploadResult,
  TrackerBatch,
  TrackerBatchResult,
  TrackerConfirmResult,
  TrackerCoworker,
  TrackerHeartbeatInput,
  TrackerHeartbeatResult,
  TrackerLoginInput,
  TrackerLoginResponse,
  TrackerPolicyResponse,
  TrackerPunchInput,
  TrackerPunchResult,
  TrackerHandoverInput,
  TrackerSwitchInput,
  TrackerSwitchResponse,
  TrackerTask,
  TrackerToday,
} from '@lexisora/shared';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';

/**
 * Thin fetch wrapper for the tracker endpoints (all under /api/v1, contract in
 * packages/shared/src/tracker.ts). The device token lives only here in main; it is
 * never handed to the renderer.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly network = false,
    public readonly details?: unknown,
  ) {
    super(message);
  }
  /** Network failure, 5xx, 408 or 429 — worth retrying later. */
  get retryable() {
    return this.network || this.status >= 500 || this.status === 429 || this.status === 408;
  }
  /** The device credential is no longer valid (revoked / unpaired / token unknown). */
  get authLost() {
    return this.status === 401 || (this.status === 403 && /REVOKED|DEVICE_TOKEN|NOT_PAIRED/i.test(this.code));
  }
}

/** Optional server endpoint (not part of the core contract): GET /tracker/releases/latest. */
export type LatestRelease = { version: string; url?: string; downloadUrl?: string; notes?: string; mandatory?: boolean; sizeBytes?: number; sha256?: string | null };

type RequestOpts = {
  token?: string | null;
  timeoutMs?: number;
  form?: FormData;
  /** A 401 here is about the request (e.g. a wrong password), not this device's credential. */
  keepAuthOn401?: boolean;
};

export class ApiClient {
  baseUrl: string;
  token: string | null = null;
  /** Dev "Go offline" switch: every request fails like a dropped connection. */
  forcedOffline = false;
  /** Called on 401 for a request made with the device token → the device was revoked / token invalid. */
  onUnauthorized: ((err: ApiError) => void) | null = null;
  /** Reachability signal after every request: true = the server answered (< 500), false = network error / 5xx. */
  onOutcome: ((reachable: boolean) => void) | null = null;
  /** The server's clock (HTTP Date header) at the last response — lets server deadlines be turned into local ones. */
  lastServerDate: number | null = null;

  constructor(
    serverUrl: string,
    private readonly userAgent = 'LexisoraTracker',
  ) {
    this.baseUrl = normalizeServerUrl(serverUrl);
  }

  setServer(url: string) {
    this.baseUrl = normalizeServerUrl(url);
  }

  private async request<T>(method: string, path: string, body?: unknown, opts: RequestOpts = {}): Promise<T> {
    if (this.forcedOffline) {
      this.onOutcome?.(false);
      throw new ApiError(0, 'OFFLINE', "You're offline. Tracking continues locally.", true);
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 15_000);
    const token = opts.token === undefined ? this.token : opts.token;
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Client': this.userAgent };
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload: FormData | string | undefined;
    if (opts.form) payload = opts.form;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/v1${path}`, { method, headers, body: payload, signal: ctl.signal });
    } catch (e) {
      this.onOutcome?.(false);
      throw new ApiError(0, 'NETWORK', "Can't reach the server. Check your connection.", true, String(e));
    } finally {
      clearTimeout(timer);
    }
    this.onOutcome?.(res.status < 500);
    const serverDate = Date.parse(res.headers.get('date') ?? '');
    if (Number.isFinite(serverDate)) this.lastServerDate = serverDate;
    const text = await res.text().catch(() => '');
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = new ApiError(
        res.status,
        json?.code ?? `HTTP_${res.status}`,
        json?.message ?? (res.status >= 500 ? 'The server had a problem. Retrying shortly.' : `Request failed (${res.status})`),
        false,
        json?.details,
      );
      if (res.status === 401 && token && token === this.token && !(opts.keepAuthOn401 && err.code === 'INVALID_CREDENTIALS')) this.onUnauthorized?.(err);
      throw err;
    }
    return json as T;
  }

  // ── sign-in & pairing (pairing-session token) ──────────────────────────
  login(input: TrackerLoginInput) {
    return this.request<TrackerLoginResponse>('POST', '/tracker/auth/login', input, { token: null });
  }

  pairStart(pairingToken: string, input: PairStartInput) {
    return this.request<PairStartResponse>('POST', '/tracker/pair/start', input, { token: pairingToken });
  }

  pairStatus(pairingToken: string) {
    return this.request<PairStatusResponse>('GET', '/tracker/pair/status', undefined, { token: pairingToken, timeoutMs: 10_000 });
  }

  pairCancel(pairingToken: string) {
    return this.request<{ ok: true }>('POST', '/tracker/pair/cancel', {}, { token: pairingToken, timeoutMs: 5_000 });
  }

  // ── device-token endpoints ──────────────────────────────────────────────
  policy() {
    return this.request<TrackerPolicyResponse>('GET', '/tracker/policy');
  }

  async tasks(): Promise<TrackerTask[]> {
    const r = await this.request<TrackerTask[] | { items: TrackerTask[] }>('GET', '/tracker/tasks');
    return Array.isArray(r) ? r : (r?.items ?? []);
  }

  /** Idle dialog "Internal meeting" picker. */
  coworkers() {
    return this.request<TrackerCoworker[]>('GET', '/tracker/coworkers');
  }

  today() {
    return this.request<TrackerToday>('GET', '/tracker/today');
  }

  punch(input: TrackerPunchInput) {
    return this.request<TrackerPunchResult>('POST', '/tracker/punch', input);
  }

  sync(batch: TrackerBatch) {
    return this.request<TrackerBatchResult>('POST', '/tracker/sync', batch, { timeoutMs: 30_000 });
  }

  /** multipart: file=<jpeg>, meta=<JSON ScreenshotMeta>. */
  uploadScreenshot(meta: ScreenshotMeta, jpeg: Buffer) {
    const form = new FormData();
    form.set('meta', JSON.stringify(meta));
    form.set('file', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), `${meta.clientId}.jpg`);
    return this.request<ScreenshotUploadResult>('POST', '/tracker/screenshots', undefined, { form, timeoutMs: 60_000 });
  }

  heartbeat(input: TrackerHeartbeatInput) {
    return this.request<TrackerHeartbeatResult>('POST', '/tracker/heartbeat', input, { timeoutMs: 10_000 });
  }

  /** "Add to weekly timesheet". */
  confirmDay(date: string) {
    return this.request<TrackerConfirmResult>('POST', `/tracker/days/${encodeURIComponent(date)}/confirm`, {});
  }

  /** "Sign out & unpair". `awayBreak`: signed out while punched in → on break until back (the session stays open). */
  unpair(awayBreak = false) {
    return this.request<{ ok: true }>('POST', '/tracker/unpair', awayBreak ? { awayBreak: true } : {}, { timeoutMs: 8_000 });
  }

  /** "Switch account": another employee takes this paired device over (no pairing code). Uses the current device token. */
  switchAccount(input: TrackerSwitchInput) {
    // A wrong password answers 401 INVALID_CREDENTIALS: that must not sign the current person out.
    return this.request<TrackerSwitchResponse>('POST', '/tracker/device/switch', input, { timeoutMs: 20_000, keepAuthOn401: true });
  }

  /** Web hand-over: move this paired device to whoever signed in on the web on this PC (one-time code). */
  handover(input: TrackerHandoverInput) {
    return this.request<TrackerSwitchResponse>('POST', '/tracker/device/handover', input, { timeoutMs: 20_000 });
  }

  /** Optional endpoint; resolves null when the server doesn't provide it (404/405/501). */
  async latestRelease(): Promise<LatestRelease | null> {
    try {
      const r = await this.request<LatestRelease | null>('GET', '/tracker/releases/latest', undefined, { timeoutMs: 8_000 });
      return r && typeof r.version === 'string' ? r : null;
    } catch (e) {
      if (e instanceof ApiError && [404, 405, 501].includes(e.status)) return null;
      throw e;
    }
  }

  /**
   * Automatic update: streams the Windows installer from THIS tracker's server (never a URL from a
   * response) into `dest`, reporting progress. Gives up after 2 min without a byte.
   */
  async downloadInstaller(dest: string, onProgress: (received: number, total: number | null) => void): Promise<void> {
    if (this.forcedOffline) throw new ApiError(0, 'OFFLINE', "You're offline", true);
    const ctl = new AbortController();
    let stall = setTimeout(() => ctl.abort(), 120_000);
    const out = createWriteStream(dest);
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/tracker/releases/win/download`, { headers: { 'X-Client': this.userAgent }, signal: ctl.signal });
      if (!res.ok || !res.body) throw new ApiError(res.status, `HTTP_${res.status}`, `Download failed (${res.status})`, res.status >= 500);
      const total = Number(res.headers.get('content-length')) || null;
      let received = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        clearTimeout(stall);
        stall = setTimeout(() => ctl.abort(), 120_000);
        received += value.byteLength;
        if (!out.write(value)) await once(out, 'drain');
        onProgress(received, total);
      }
      out.end();
      await once(out, 'finish');
    } catch (e) {
      out.destroy();
      throw e instanceof ApiError ? e : new ApiError(0, 'NETWORK', "Couldn't download the update", true, String(e));
    } finally {
      clearTimeout(stall);
    }
  }
}

/** True for http://localhost / 127.x / [::1] — "this computer", which is never the server for an employee's laptop. */
export function isLoopback(url: string): boolean {
  try {
    const host = new URL(normalizeServerUrl(url)).hostname.toLowerCase();
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127\./.test(host);
  } catch {
    return false;
  }
}

/** "localhost:4000/" → "http://localhost:4000"; keeps https. */
export function normalizeServerUrl(url: string): string {
  let u = url.trim();
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u.replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
}
