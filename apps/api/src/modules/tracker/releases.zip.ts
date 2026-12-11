import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

/**
 * A one-file .zip of the tracker installer (the web portal's download): browsers and mail filters treat a
 * bare .exe as risky, a zip holding it is the usual way to hand it out. The installer is already
 * compressed, so the entry is STORED (no deflate) — the zip is the installer plus ~150 bytes of headers.
 * Plain ZIP (no ZIP64): fine up to 4 GB, far above the 300 MB upload limit.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32Update(crc: number, buf: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS date / time of a zip entry (local time, 2-second steps). */
function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** The zip's header bytes around the stored data (exported for the unit test). */
export function zipParts(entryName: string, size: number, crc: number, mtime: Date): { local: Buffer; central: Buffer } {
  const name = Buffer.from(entryName, 'utf8');
  const { time, date } = dosDateTime(mtime);
  const FLAG_UTF8 = 0x0800;

  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0); // local file header
  local.writeUInt16LE(20, 4); // version needed (2.0)
  local.writeUInt16LE(FLAG_UTF8, 6);
  local.writeUInt16LE(0, 8); // method: stored
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(size, 18); // compressed size
  local.writeUInt32LE(size, 22); // uncompressed size
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28); // extra length
  name.copy(local, 30);

  const cd = Buffer.alloc(46 + name.length);
  cd.writeUInt32LE(0x02014b50, 0); // central directory header
  cd.writeUInt16LE(20, 4); // version made by
  cd.writeUInt16LE(20, 6); // version needed
  cd.writeUInt16LE(FLAG_UTF8, 8);
  cd.writeUInt16LE(0, 10);
  cd.writeUInt16LE(time, 12);
  cd.writeUInt16LE(date, 14);
  cd.writeUInt32LE(crc, 16);
  cd.writeUInt32LE(size, 20);
  cd.writeUInt32LE(size, 24);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt16LE(0, 30); // extra
  cd.writeUInt16LE(0, 32); // comment
  cd.writeUInt16LE(0, 34); // disk
  cd.writeUInt16LE(0, 36); // internal attrs
  cd.writeUInt32LE(0, 38); // external attrs
  cd.writeUInt32LE(0, 42); // offset of the local header
  name.copy(cd, 46);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(1, 8); // entries on this disk
  end.writeUInt16LE(1, 10); // entries in total
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(local.length + size, 16); // central directory offset
  end.writeUInt16LE(0, 20);

  return { local, central: Buffer.concat([cd, end]) };
}

async function fileCrc32(path: string): Promise<number> {
  let crc = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) crc = crc32Update(crc, chunk as Buffer);
  return crc;
}

/** Writes `dest` (a zip holding `src` as `entryName`) via a temp file, so a half-written zip is never served. */
export async function zipOneFile(src: string, entryName: string, dest: string): Promise<void> {
  const st = statSync(src);
  if (st.size > 0xffffffff) throw new Error('Installer too large for a plain zip');
  const crc = await fileCrc32(src);
  const { local, central } = zipParts(entryName, st.size, crc, st.mtime);
  const tmp = `${dest}.tmp`;
  const out = createWriteStream(tmp);
  try {
    out.write(local);
    for await (const chunk of createReadStream(src, { highWaterMark: 1 << 20 })) {
      if (!out.write(chunk)) await once(out, 'drain');
    }
    out.end(central);
    await once(out, 'finish');
    renameSync(tmp, dest);
  } catch (e) {
    out.destroy();
    if (existsSync(tmp)) rmSync(tmp, { force: true });
    throw e;
  }
}

const hashes = new Map<string, { key: string; sha: Promise<string> }>();

/**
 * SHA-256 (hex) of the installer, for the installed tracker's automatic update: it checks the download
 * against this before running it. Hashed once per file version (path + size + mtime) and cached.
 */
export function installerSha256(path: string): Promise<string> {
  const st = statSync(path);
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = hashes.get(path);
  if (hit && hit.key === key) return hit.sha;
  const sha = (async () => {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer);
    return h.digest('hex');
  })();
  sha.catch(() => hashes.delete(path));
  hashes.set(path, { key, sha });
  return sha;
}

const building = new Map<string, Promise<void>>();

/** The zip next to the installer, built once (concurrent first downloads share one build). */
export async function ensureZip(src: string, entryName: string, dest: string): Promise<void> {
  if (existsSync(dest) && statSync(dest).mtimeMs >= statSync(src).mtimeMs) return;
  let p = building.get(dest);
  if (!p) {
    p = zipOneFile(src, entryName, dest).finally(() => building.delete(dest));
    building.set(dest, p);
  }
  await p;
}
