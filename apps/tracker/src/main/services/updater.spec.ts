import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { canInstallNow, installCommand, installerName, updatesDir, verifyInstaller } from './updater';

const dir = mkdtempSync(join(tmpdir(), 'lx-upd-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('automatic update', () => {
  it('installs only when the user is not punched in', () => {
    expect(canInstallNow({ signedIn: true, status: 'OUT', shuttingDown: false })).toBe(true);
    expect(canInstallNow({ signedIn: true, status: 'WORKING', shuttingDown: false })).toBe(false);
    expect(canInstallNow({ signedIn: true, status: 'BREAK', shuttingDown: false })).toBe(false);
    expect(canInstallNow({ signedIn: false, status: 'WORKING', shuttingDown: false })).toBe(true); // signed out: nothing to cut
    expect(canInstallNow({ signedIn: true, status: 'OUT', shuttingDown: true })).toBe(false);
  });

  it('checks the download: size, Windows program, SHA-256', async () => {
    const good = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(5000, 3)]);
    const sha = createHash('sha256').update(good).digest('hex');
    const p = join(dir, installerName('1.5.8'));
    writeFileSync(p, good);
    expect(await verifyInstaller(p, { sizeBytes: good.length, sha256: sha })).toBeNull();
    expect(await verifyInstaller(p, { sizeBytes: good.length + 1, sha256: sha })).toMatch(/incomplete/);
    expect(await verifyInstaller(p, { sizeBytes: good.length, sha256: sha.replace(/^./, sha[0] === 'a' ? 'b' : 'a') })).toMatch(/did not match/);
    writeFileSync(p, Buffer.from('<html>not an installer</html>'));
    expect(await verifyInstaller(p, {})).toMatch(/not a Windows installer/);
    expect(await verifyInstaller(join(dir, 'missing.exe'), {})).toMatch(/missing/);
  });

  it('silent install, then the tracker starts again (even if the installer failed)', () => {
    const cmd = installCommand('C:\\Users\\A B\\AppData\\Roaming\\Lexisora Tracker\\updates\\Setup.exe', 'C:\\Users\\A B\\AppData\\Local\\Programs\\Lexisora Tracker\\Lexisora Tracker.exe');
    expect(cmd).toBe(
      '"ping -n 6 127.0.0.1 >nul & "C:\\Users\\A B\\AppData\\Roaming\\Lexisora Tracker\\updates\\Setup.exe" /S --updated & start "" "C:\\Users\\A B\\AppData\\Local\\Programs\\Lexisora Tracker\\Lexisora Tracker.exe""',
    );
    // "&" (run next regardless), not "&&": a failed install still reopens the old tracker
    expect(cmd).not.toContain('&&');
  });

  it('keeps only the current installer in the updates folder', () => {
    const d = updatesDir(dir);
    writeFileSync(join(d, installerName('1.5.7')), 'old');
    writeFileSync(join(d, `${installerName('1.5.8')}.part`), 'half');
    writeFileSync(join(d, installerName('1.5.8')), 'new');
    updatesDir(dir, installerName('1.5.8'));
    expect(existsSync(join(d, installerName('1.5.8')))).toBe(true);
    expect(existsSync(join(d, installerName('1.5.7')))).toBe(false);
    expect(existsSync(join(d, `${installerName('1.5.8')}.part`))).toBe(false);
  });
});
