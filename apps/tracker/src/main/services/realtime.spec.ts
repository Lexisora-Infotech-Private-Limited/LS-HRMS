import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECT_TIMEOUT_MS, RealtimeClient } from './realtime';

/** Scripted stand-in for Node's global WebSocket; every instance is recorded in `sockets`. */
class FakeWs {
  static sockets: FakeWs[] = [];
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeWs.sockets.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.closed = true;
  }
  /** Server side: Engine.IO open, then the Socket.IO connect ack. */
  accept() {
    this.onmessage?.({ data: '0{"sid":"x","pingInterval":25000,"pingTimeout":20000}' });
    this.onmessage?.({ data: '40{"sid":"y"}' });
  }
}

const last = () => FakeWs.sockets[FakeWs.sockets.length - 1]!;

describe('RealtimeClient reconnect', () => {
  let rt: RealtimeClient;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // no jitter: backoff 2 s, 4 s, 8 s…
    FakeWs.sockets = [];
    (globalThis as any).WebSocket = FakeWs;
    rt = new RealtimeClient('http://localhost:5173', 'tok');
  });
  afterEach(() => {
    rt.stop();
    delete (globalThis as any).WebSocket;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('connects over ws:// to /socket.io/ and sends the token', () => {
    rt.start();
    expect(last().url).toBe('ws://localhost:5173/socket.io/?EIO=4&transport=websocket');
    last().accept();
    expect(last().sent[0]).toBe('40{"token":"tok"}');
    expect(rt.connected).toBe(true);
  });

  it('reconnects when a failed handshake fires only `error` (no `close`) — e.g. a 502 while the API restarts', () => {
    rt.start();
    last().accept();
    last().onclose?.({ code: 1005 }); // server went down
    expect(rt.connected).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(FakeWs.sockets).toHaveLength(2);
    last().onerror?.({ message: 'Received network error or non-101 status code.' }); // and no close event
    vi.advanceTimersByTime(4_000);
    expect(FakeWs.sockets).toHaveLength(3);
    last().accept();
    expect(rt.connected).toBe(true);
  });

  it('abandons a handshake that never opens and retries', () => {
    rt.start();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    expect(FakeWs.sockets[0]!.closed).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(FakeWs.sockets).toHaveLength(2);
  });

  it('a late event from a dropped socket does not schedule a second reconnect', () => {
    const onStatus = vi.fn();
    rt.onStatus = onStatus;
    rt.start();
    const first = last();
    first.accept();
    first.onerror?.({});
    first.onclose?.({}); // handlers were detached by drop(); calling a stale copy is harmless too
    vi.advanceTimersByTime(2_000);
    expect(FakeWs.sockets).toHaveLength(2);
    expect(onStatus.mock.calls).toEqual([[true], [false]]);
  });

  it('kick() skips the backoff when idle, but leaves an in-flight handshake alone', () => {
    rt.start();
    last().onerror?.({});
    rt.kick(); // waiting on the 2 s backoff → connect now
    expect(FakeWs.sockets).toHaveLength(2);
    rt.kick(); // handshake in flight → nothing new
    expect(FakeWs.sockets).toHaveLength(2);
    last().accept();
    rt.kick(); // connected → nothing
    expect(FakeWs.sockets).toHaveLength(2);
  });

  it('delivers server events to handlers', () => {
    const fn = vi.fn();
    rt.on('command.switchTask', fn);
    rt.start();
    last().accept();
    last().onmessage?.({ data: '42["command.switchTask",{"taskId":"t1"}]' });
    expect(fn).toHaveBeenCalledWith({ taskId: 't1' });
  });

  it('stop() ends the socket and never reconnects', () => {
    rt.start();
    last().accept();
    rt.stop();
    vi.advanceTimersByTime(600_000);
    expect(FakeWs.sockets).toHaveLength(1);
    expect(rt.connected).toBe(false);
  });
});
