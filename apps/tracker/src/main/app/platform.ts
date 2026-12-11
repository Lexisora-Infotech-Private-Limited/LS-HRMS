import { hostname, release, type } from 'node:os';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** "Windows 11 (build 26200)" — builds ≥ 22000 are Windows 11 even though the kernel still says 10.0. */
export function osLabel(platform: string = process.platform, rel: string = release()): string {
  if (platform === 'win32') {
    const build = Number(rel.split('.')[2] ?? 0);
    const name = build >= 22000 ? 'Windows 11' : 'Windows 10';
    return build ? `${name} (build ${build})` : name;
  }
  if (platform === 'darwin') return `macOS (Darwin ${rel})`;
  return `${type()} ${rel}`;
}

export function deviceIdentity(): { hostname: string; os: string } {
  const host = (hostname() || 'THIS-PC').trim().toUpperCase().slice(0, 120);
  return { hostname: host, os: osLabel().slice(0, 120) };
}

/**
 * A stable device UUID written once to the Tracker's userData directory. Survives app updates
 * and reinstalls as long as the OS profile keeps that directory. This is what the server stores
 * as `TrackerDevice.deviceUuid`, and what the loopback bridge hands to the browser so the same
 * physical machine appears as one device across clients.
 */
export function persistentDeviceUuid(userData: string): string {
  const dir = join(userData, 'identity');
  const file = join(dir, 'device-id.json');
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { uuid?: unknown };
      if (typeof parsed.uuid === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.uuid)) return parsed.uuid;
    }
  } catch {
    /* fall through to write a fresh one */
  }
  const uuid = randomUUID();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ uuid, createdAt: new Date().toISOString() }, null, 2), { encoding: 'utf8' });
  } catch {
    /* best effort; even if we can't persist, this process will still send a consistent id */
  }
  return uuid;
}
