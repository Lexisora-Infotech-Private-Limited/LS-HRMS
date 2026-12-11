import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { crc32Update, ensureZip, installerSha256, zipOneFile } from './releases.zip';

const dir = mkdtempSync(join(tmpdir(), 'lx-zip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('tracker installer .zip (portal download)', () => {
  it('computes the standard CRC-32', () => {
    const buf = Buffer.from('MZ installer bytes '.repeat(1000));
    expect(crc32Update(0, buf)).toBe(crc32(buf));
    // in chunks, as the file is streamed
    expect(crc32Update(crc32Update(0, buf.subarray(0, 777)), buf.subarray(777))).toBe(crc32(buf));
  });

  it('stores the installer unchanged under its own name, with valid headers', async () => {
    const data = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(70_000, 7)]);
    const src = join(dir, 'Lexisora-Tracker-Setup-1.5.6-x64.exe');
    writeFileSync(src, data);
    const dest = join(dir, 'Lexisora-Tracker-1.5.6-Windows.zip');
    await zipOneFile(src, 'Lexisora-Tracker-Setup-1.5.6-x64.exe', dest);
    const z = readFileSync(dest);
    const name = 'Lexisora-Tracker-Setup-1.5.6-x64.exe';
    expect(z.readUInt32LE(0)).toBe(0x04034b50);
    expect(z.readUInt16LE(8)).toBe(0); // stored
    expect(z.readUInt32LE(14)).toBe(crc32(data));
    expect(z.readUInt32LE(22)).toBe(data.length);
    expect(z.subarray(30, 30 + name.length).toString()).toBe(name);
    expect(z.subarray(30 + name.length, 30 + name.length + data.length).equals(data)).toBe(true);
    const end = z.subarray(z.length - 22);
    expect(end.readUInt32LE(0)).toBe(0x06054b50);
    expect(end.readUInt16LE(10)).toBe(1);
    expect(z.readUInt32LE(end.readUInt32LE(16))).toBe(0x02014b50); // central directory where the end record says
  });

  it('builds once and reuses it', async () => {
    const src = join(dir, 'a.exe');
    writeFileSync(src, Buffer.from('MZabc'));
    const dest = join(dir, 'a.zip');
    await Promise.all([ensureZip(src, 'a.exe', dest), ensureZip(src, 'a.exe', dest)]);
    const first = readFileSync(dest);
    await ensureZip(src, 'a.exe', dest);
    expect(readFileSync(dest).equals(first)).toBe(true);
  });

  it('installer SHA-256 (auto-update check): correct, and re-hashed when the file changes', async () => {
    const src = join(dir, 'b.exe');
    writeFileSync(src, Buffer.from('MZ one'));
    expect(await installerSha256(src)).toBe(createHash('sha256').update('MZ one').digest('hex'));
    writeFileSync(src, Buffer.from('MZ two, longer'));
    expect(await installerSha256(src)).toBe(createHash('sha256').update('MZ two, longer').digest('hex'));
  });
});
