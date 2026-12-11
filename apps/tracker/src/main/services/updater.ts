import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Automatic tracker update (Windows): download the new installer in the background, check it, then
 * install it silently and start the tracker again — only while the user is NOT punched in (at start-up,
 * or right after punch out), so tracking is never cut in the middle of work.
 *
 *   available → downloading → ready → installing (the app quits; the installer replaces it and the
 *   tracker starts again — the old version too, if the installer failed)
 */
export type UpdateStage = 'available' | 'downloading' | 'ready' | 'installing' | 'failed';

/** Installer file name for a version (same as the published one). */
export const installerName = (version: string) => `Lexisora-Tracker-Setup-${version}-x64.exe`;

/** May the downloaded update be installed now? Never while punched in (WORKING or on BREAK). */
export function canInstallNow(i: { signedIn: boolean; status: 'OUT' | 'WORKING' | 'BREAK'; shuttingDown: boolean }): boolean {
  if (i.shuttingDown) return false;
  return !i.signedIn || i.status === 'OUT';
}

/** Checks a downloaded installer: right size, a Windows program ("MZ"), and the server's SHA-256. */
export async function verifyInstaller(path: string, expect: { sizeBytes?: number | null; sha256?: string | null }): Promise<string | null> {
  if (!existsSync(path)) return 'The download is missing';
  const size = statSync(path).size;
  if (expect.sizeBytes && size !== expect.sizeBytes) return `The download is incomplete (${size} of ${expect.sizeBytes} bytes)`;
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(2);
    if (readSync(fd, b, 0, 2, 0) !== 2 || b.toString('latin1') !== 'MZ') return 'The download is not a Windows installer';
  } finally {
    closeSync(fd);
  }
  if (expect.sha256) {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
    if (h.digest('hex').toLowerCase() !== expect.sha256.toLowerCase()) return 'The download did not match the published installer';
  }
  return null;
}

/** The updates folder (created on demand); old installers in it are removed, keeping `keep`. */
export function updatesDir(userData: string, keep?: string): string {
  const dir = join(userData, 'updates');
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) {
    if (f === keep) continue;
    try {
      rmSync(join(dir, f), { force: true });
    } catch {
      /* in use — next time */
    }
  }
  return dir;
}

/**
 * The cmd.exe line that waits ~5 s (the tracker saves its time and quits), runs the installer silently,
 * then starts the tracker again. `--updated` tells the electron-builder installer it is an update; the
 * restart runs whether or not the installer succeeded, so a failed update never leaves the PC without
 * a tracker.
 */
export function installCommand(installer: string, appExe: string): string {
  const q = (p: string) => `"${p.replace(/"/g, '')}"`;
  return `"ping -n 6 127.0.0.1 >nul & ${q(installer)} /S --updated & start "" ${q(appExe)}"`;
}

/** Starts the silent install in a detached, hidden process (it outlives this app, which quits next). */
export function launchInstaller(installer: string, appExe: string): void {
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', installCommand(installer, appExe)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  child.unref();
}
