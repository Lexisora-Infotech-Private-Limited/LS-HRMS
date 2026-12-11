import { Body, Controller, Get, Header, HttpCode, NotFoundException, Param, Post, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { diskStorage } from 'multer';
import { z } from 'zod';
import { env } from '../../config/env';
import { PlatformOnly, Public } from '../../core/auth/decorators';
import { badRequest } from '../../core/http/errors';
import { httpUrl, releaseServerUrl } from './releases.logic';
import { ensureZip, installerSha256 } from './releases.zip';

/**
 * Desktop tracker installer distribution, one release per platform (no tenant data — public on purpose).
 *
 *   GET  /tracker/releases/:platform/latest    → { version, sha256, downloadUrl, fileName, sizeBytes, serverUrl, notes, mandatory, publishedAt }
 *   GET  /tracker/releases/:platform/download  → the installer file
 *   POST /tracker/releases/:platform           → platform admin uploads a new installer (multipart: file, notes?, mandatory?)
 *   GET  /tracker/releases/latest, /download    → same as the "win" platform, kept for the installed app's own update check and old links.
 *
 * :platform is one of "win" | "linux" | "mac". Files live in <STORAGE_DIR>/tracker-releases/<platform>/
 * (latest.json + the installer). `deploy\publish-tracker.ps1 -Platform <platform>` builds the installer
 * and uploads it here. Until something is published for a platform, both GETs 404 for it, which the web
 * portal treats as "no release yet for this platform" (and shows no download button for it).
 * `serverUrl` is the server the installer was built to connect to (sent by the publish script). It is
 * never derived from the request: behind a dev proxy or on this PC that would be "localhost", which is
 * not what the installed app uses. Loopback addresses are never reported.
 */
type Platform = 'win' | 'linux' | 'mac';
const PLATFORMS: Platform[] = ['win', 'linux', 'mac'];

const PLATFORM_SPEC: Record<Platform, { re: RegExp; mime: string; magic?: (path: string) => boolean }> = {
  win: { re: /^Lexisora-Tracker-Setup-(\d+\.\d+\.\d+)-x64\.exe$/, mime: 'application/vnd.microsoft.portable-executable', magic: startsWithMZ },
  linux: { re: /^Lexisora-Tracker-(\d+\.\d+\.\d+)-x86_64\.AppImage$/, mime: 'application/x-executable', magic: startsWithELF },
  mac: { re: /^Lexisora-Tracker-(\d+\.\d+\.\d+)-(?:x64|arm64)\.dmg$/, mime: 'application/x-apple-diskimage' },
};

const ZIP_OS: Record<Platform, string> = { win: 'Windows', linux: 'Linux', mac: 'macOS' };
/** "Lexisora-Tracker-1.5.6-Windows.zip" — the portal download holding the installer. */
const zipName = (platform: Platform, version: string) => `Lexisora-Tracker-${version}-${ZIP_OS[platform]}.zip`;

function isPlatform(v: string): v is Platform {
  return (PLATFORMS as string[]).includes(v);
}

const MAX_BYTES = 300 * 1024 * 1024;

const manifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  file: z.string().min(1),
  serverUrl: z.string().nullish(),
  notes: z.string().nullish(),
  mandatory: z.boolean().optional(),
  publishedAt: z.string().nullish(),
});
type Manifest = z.infer<typeof manifestSchema>;

const uploadSchema = z.object({
  serverUrl: httpUrl.optional(),
  notes: z.string().trim().max(500).optional(),
  mandatory: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
});

const releaseDir = (platform: Platform) => resolve(env.STORAGE_DIR, 'tracker-releases', platform);
/** Pre-multi-platform layout: <STORAGE_DIR>/tracker-releases/latest.json + the .exe, directly. Windows only. */
const legacyWinDir = () => resolve(env.STORAGE_DIR, 'tracker-releases');

function readManifestFrom(dir: string): { manifest: Manifest; path: string; size: number } | null {
  try {
    const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8').replace(/^﻿/, '')));
    // basename() keeps a hand-edited manifest from pointing outside the release folder.
    const path = join(dir, basename(manifest.file));
    return { manifest, path, size: statSync(path).size };
  } catch {
    return null;
  }
}

function readManifest(platform: Platform) {
  return readManifestFrom(releaseDir(platform)) ?? (platform === 'win' ? readManifestFrom(legacyWinDir()) : null);
}

/** Windows executables start with "MZ". */
function startsWithMZ(path: string): boolean {
  return startsWithBytes(path, Buffer.from('MZ', 'latin1'));
}

/** Linux ELF binaries (AppImage is a self-contained ELF executable) start with 0x7F 'ELF'. */
function startsWithELF(path: string): boolean {
  return startsWithBytes(path, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
}

function startsWithBytes(path: string, magic: Buffer): boolean {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(magic.length);
    return readSync(fd, b, 0, magic.length, 0) === magic.length && b.equals(magic);
  } finally {
    closeSync(fd);
  }
}

/** This server's address as the caller sees it — only used for the download link. */
function publicOrigin(req: Request): string {
  return `${req.protocol}://${req.get('host') ?? 'localhost'}`;
}

@Controller('tracker/releases')
export class TrackerReleasesController {
  @Public()
  @Get('latest')
  @Header('Cache-Control', 'no-store')
  latestDefault(@Req() req: Request) {
    return this.latest('win', req);
  }

  @Public()
  @Get('download')
  downloadDefault() {
    return this.download('win');
  }

  @Public()
  @Get(':platform/latest')
  @Header('Cache-Control', 'no-store')
  async latest(@Param('platform') platformParam: string, @Req() req: Request) {
    if (!isPlatform(platformParam)) throw badRequest('Unknown platform', 'VALIDATION_FAILED');
    const r = readManifest(platformParam);
    if (!r) throw new NotFoundException({ code: 'NO_RELEASE', message: 'No tracker installer has been published yet' });
    const origin = publicOrigin(req);
    // The installed tracker verifies its automatic-update download against this before running it.
    const sha256 = await installerSha256(r.path).catch(() => null);
    return {
      sha256,
      version: r.manifest.version,
      downloadUrl: `${origin}/api/v1/tracker/releases/${platformParam}/download`,
      fileName: basename(r.manifest.file),
      zipUrl: `${origin}/api/v1/tracker/releases/${platformParam}/download-zip`,
      zipFileName: zipName(platformParam, r.manifest.version),
      sizeBytes: r.size,
      serverUrl: releaseServerUrl(r.manifest.serverUrl),
      notes: r.manifest.notes ?? null,
      mandatory: !!r.manifest.mandatory,
      publishedAt: r.manifest.publishedAt ?? null,
    };
  }

  @Public()
  @Get(':platform/download')
  download(@Param('platform') platformParam: string) {
    if (!isPlatform(platformParam)) throw badRequest('Unknown platform', 'VALIDATION_FAILED');
    const r = readManifest(platformParam);
    if (!r) throw new NotFoundException({ code: 'NO_RELEASE', message: 'No tracker installer has been published yet' });
    return new StreamableFile(createReadStream(r.path), {
      type: PLATFORM_SPEC[platformParam].mime,
      disposition: `attachment; filename="${basename(r.manifest.file)}"`,
      length: r.size,
    });
  }

  /**
   * The web portal's download: a .zip holding the same installer (browsers / mail filters flag a bare
   * .exe). Built once next to the installer and reused. The installed app's own update keeps using /download.
   */
  @Public()
  @Get(':platform/download-zip')
  async downloadZip(@Param('platform') platformParam: string) {
    if (!isPlatform(platformParam)) throw badRequest('Unknown platform', 'VALIDATION_FAILED');
    const r = readManifest(platformParam);
    if (!r) throw new NotFoundException({ code: 'NO_RELEASE', message: 'No tracker installer has been published yet' });
    const name = zipName(platformParam, r.manifest.version);
    const zip = join(dirname(r.path), name);
    await ensureZip(r.path, basename(r.manifest.file), zip);
    return new StreamableFile(createReadStream(zip), {
      type: 'application/zip',
      disposition: `attachment; filename="${name}"`,
      length: statSync(zip).size,
    });
  }

  /** Publish a new installer for one platform (Lexisora platform admin). Replaces that platform's previous one. */
  @PlatformOnly()
  @Post(':platform')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (req, _file, cb) => {
          const platformParam = (req.params as Record<string, string>).platform;
          const dir = join(resolve(env.STORAGE_DIR, 'tracker-releases'), '.incoming');
          mkdirSync(dir, { recursive: true });
          cb(isPlatform(platformParam) ? null : new Error('Unknown platform'), dir);
        },
        filename: (_req, _file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}.part`),
      }),
      limits: { fileSize: MAX_BYTES, files: 1 },
    }),
  )
  publish(@Param('platform') platformParam: string, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown, @Req() req: Request) {
    const cleanup = () => file?.path && rmSync(file.path, { force: true });
    try {
      if (!isPlatform(platformParam)) throw badRequest('Unknown platform', 'VALIDATION_FAILED');
      const spec = PLATFORM_SPEC[platformParam];
      if (!file) throw badRequest('Attach the installer as "file"', 'FILE_REQUIRED');
      const name = basename(file.originalname ?? '');
      const m = spec.re.exec(name);
      if (!m) throw badRequest(`The file name doesn't match the expected pattern for ${platformParam}`, 'FILE_NAME');
      if (spec.magic && !spec.magic(file.path)) throw badRequest('That file is not the expected installer type', 'FILE_TYPE');
      const opts = uploadSchema.safeParse(body ?? {});
      if (!opts.success) throw badRequest(opts.error.issues[0]?.message ?? 'Invalid options', 'VALIDATION_FAILED');

      const dir = releaseDir(platformParam);
      mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(dir)) if (f !== 'latest.json') rmSync(join(dir, f), { force: true });
      renameSync(file.path, join(dir, name));
      const manifest: Manifest = {
        version: m[1]!,
        file: name,
        serverUrl: opts.data.serverUrl ?? null,
        notes: opts.data.notes || null,
        mandatory: opts.data.mandatory === true || opts.data.mandatory === 'true',
        publishedAt: new Date().toISOString(),
      };
      writeFileSync(join(dir, 'latest.json.tmp'), JSON.stringify(manifest, null, 2));
      renameSync(join(dir, 'latest.json.tmp'), join(dir, 'latest.json'));
      // Build the portal's .zip now, so the first person to download doesn't wait for it.
      void ensureZip(join(dir, name), name, join(dir, zipName(platformParam, manifest.version))).catch(() => undefined);
      return this.latest(platformParam, req);
    } catch (e) {
      cleanup();
      throw e;
    } finally {
      const incoming = join(resolve(env.STORAGE_DIR, 'tracker-releases'), '.incoming');
      if (existsSync(incoming) && !readdirSync(incoming).length) rmSync(incoming, { recursive: true, force: true });
    }
  }
}
