import { Body, Controller, Get, Header, HttpCode, NotFoundException, Post, Req, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { diskStorage } from 'multer';
import { z } from 'zod';
import { env } from '../../config/env';
import { PlatformOnly, Public } from '../../core/auth/decorators';
import { badRequest } from '../../core/http/errors';
import { httpUrl, releaseServerUrl } from './releases.logic';

/**
 * Desktop tracker installer distribution (no tenant data — the download is public on purpose).
 *
 *   GET  /tracker/releases/latest    → { version, downloadUrl, fileName, sizeBytes, serverUrl, notes, mandatory, publishedAt }
 *   GET  /tracker/releases/download  → the installer .exe
 *   POST /tracker/releases           → platform admin uploads a new installer (multipart: file, notes?, mandatory?)
 *
 * Files live in <STORAGE_DIR>/tracker-releases (latest.json + the .exe). `deploy\publish-tracker.ps1`
 * builds the installer on Windows and uploads it here. Until something is published both GETs 404,
 * which the tracker app and the web portal treat as "no release yet".
 * `serverUrl` is the server the installer was built to connect to (sent by the publish script). It is
 * never derived from the request: behind a dev proxy or on this PC that would be "localhost", which is
 * not what the installed app uses. Loopback addresses are never reported.
 */
const FILE_RE = /^Lexisora-Tracker-Setup-(\d+\.\d+\.\d+)-x64\.exe$/;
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

const releaseDir = () => resolve(env.STORAGE_DIR, 'tracker-releases');

function readManifest(): { manifest: Manifest; path: string; size: number } | null {
  try {
    const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(releaseDir(), 'latest.json'), 'utf8').replace(/^﻿/, '')));
    // basename() keeps a hand-edited manifest from pointing outside the release folder.
    const path = join(releaseDir(), basename(manifest.file));
    return { manifest, path, size: statSync(path).size };
  } catch {
    return null;
  }
}

/** Windows executables start with "MZ". */
function startsWithMZ(path: string): boolean {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(2);
    return readSync(fd, b, 0, 2, 0) === 2 && b.toString('latin1') === 'MZ';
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
  latest(@Req() req: Request) {
    const r = readManifest();
    if (!r) throw new NotFoundException({ code: 'NO_RELEASE', message: 'No tracker installer has been published yet' });
    const origin = publicOrigin(req);
    return {
      version: r.manifest.version,
      downloadUrl: `${origin}/api/v1/tracker/releases/download`,
      fileName: basename(r.manifest.file),
      sizeBytes: r.size,
      serverUrl: releaseServerUrl(r.manifest.serverUrl),
      notes: r.manifest.notes ?? null,
      mandatory: !!r.manifest.mandatory,
      publishedAt: r.manifest.publishedAt ?? null,
    };
  }

  @Public()
  @Get('download')
  download() {
    const r = readManifest();
    if (!r) throw new NotFoundException({ code: 'NO_RELEASE', message: 'No tracker installer has been published yet' });
    return new StreamableFile(createReadStream(r.path), {
      type: 'application/vnd.microsoft.portable-executable',
      disposition: `attachment; filename="${basename(r.manifest.file)}"`,
      length: r.size,
    });
  }

  /** Publish a new installer (Lexisora platform admin). Replaces the previous one. */
  @PlatformOnly()
  @Post()
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dir = join(releaseDir(), '.incoming');
          mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, _file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}.part`),
      }),
      limits: { fileSize: MAX_BYTES, files: 1 },
    }),
  )
  publish(@UploadedFile() file: Express.Multer.File | undefined, @Body() body: unknown, @Req() req: Request) {
    const cleanup = () => file?.path && rmSync(file.path, { force: true });
    try {
      if (!file) throw badRequest('Attach the installer as "file"', 'FILE_REQUIRED');
      const name = basename(file.originalname ?? '');
      const m = FILE_RE.exec(name);
      if (!m) throw badRequest('The file must be named Lexisora-Tracker-Setup-<version>-x64.exe', 'FILE_NAME');
      if (!startsWithMZ(file.path)) throw badRequest('That is not a Windows installer (.exe)', 'FILE_TYPE');
      const opts = uploadSchema.safeParse(body ?? {});
      if (!opts.success) throw badRequest(opts.error.issues[0]?.message ?? 'Invalid options', 'VALIDATION_FAILED');

      const dir = releaseDir();
      for (const f of readdirSync(dir)) if (f.endsWith('.exe')) rmSync(join(dir, f), { force: true });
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
      return this.latest(req);
    } catch (e) {
      cleanup();
      throw e;
    } finally {
      const incoming = join(releaseDir(), '.incoming');
      if (existsSync(incoming) && !readdirSync(incoming).length) rmSync(incoming, { recursive: true, force: true });
    }
  }
}
