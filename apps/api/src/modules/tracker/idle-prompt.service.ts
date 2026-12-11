import { Injectable } from '@nestjs/common';
import {
  TRACKER_IDLE_PROMPT_EVENT,
  TRACKER_SOCKET_EVENTS,
  type TrackerIdleAnswer,
  type TrackerIdlePrompt,
  type TrackerIdlePromptView,
  type TrackerIdleResolveCommand,
} from '@lexisora/shared';
import { PrismaService } from '../../core/prisma/prisma.service';
import { RealtimeGateway } from '../../core/realtime/realtime.gateway';
import { currentTenantId } from '../../core/context/request-context';
import { AppError, conflict } from '../../core/http/errors';

/** A prompt not refreshed by a heartbeat for this long is treated as gone (tracker closed / offline). */
const STALE_MS = 150_000;

type Entry = { deviceId: string; prompt: TrackerIdlePrompt; seenAt: number };

/**
 * Mirrors the tracker's idle dialog on the web. The tracker reports the open dialog with every
 * heartbeat (and right away when it opens / closes); the web shows the same three choices and the
 * answer is relayed to that tracker, which resolves it exactly as a click there would. The web
 * popup closes when the tracker reports the dialog gone. Kept in memory: a restart is healed by the
 * next heartbeat (≤ 60 s).
 */
@Injectable()
export class IdlePromptService {
  private readonly prompts = new Map<string, Entry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
  ) {}

  private key(employeeId: string) {
    return `${currentTenantId()}:${employeeId}`;
  }

  /** From a heartbeat. undefined = older tracker that doesn't report it (leave as is). */
  async report(employeeId: string, deviceId: string, prompt: TrackerIdlePrompt | null | undefined) {
    if (prompt === undefined) return;
    const k = this.key(employeeId);
    const cur = this.prompts.get(k);
    if (prompt) {
      this.prompts.set(k, { deviceId, prompt, seenAt: Date.now() });
      const changed = !cur || cur.prompt.since !== prompt.since || cur.prompt.title !== prompt.title || cur.deviceId !== deviceId || this.stale(cur);
      if (changed) await this.emit(employeeId, { ...prompt, deviceId });
    } else if (cur && cur.deviceId === deviceId) {
      this.prompts.delete(k);
      await this.emit(employeeId, null);
    }
  }

  private stale(e: Entry) {
    return Date.now() - e.seenAt > STALE_MS;
  }

  /** The idle dialog open in this employee's tracker right now, if any. */
  current(employeeId: string): TrackerIdlePromptView | null {
    const k = this.key(employeeId);
    const e = this.prompts.get(k);
    if (!e) return null;
    if (this.stale(e)) {
      this.prompts.delete(k);
      return null;
    }
    return { ...e.prompt, deviceId: e.deviceId };
  }

  /** Answer from the web: sent to the tracker that shows the dialog. */
  answer(employeeId: string, input: TrackerIdleAnswer): { ok: true; deviceId: string } {
    const cur = this.current(employeeId);
    if (!cur) throw new AppError(409, 'NO_IDLE_PROMPT', 'The tracker is not asking about idle time any more (answered already, or the tracker is closed)');
    if (cur.since !== input.since) throw conflict('This idle time was already answered in the tracker', 'IDLE_PROMPT_CHANGED');
    if (input.resolution === 'WORKING' && !cur.claimsAllowed) throw conflict('Idle claims are turned off by HR', 'CLAIMS_OFF');
    const cmd: TrackerIdleResolveCommand = {
      since: input.since,
      resolution: input.resolution,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      ...(input.claimType ? { claimType: input.claimType } : {}),
    };
    this.realtime.toRoom(`d:${cur.deviceId}`, TRACKER_SOCKET_EVENTS.idleResolve, cmd);
    return { ok: true, deviceId: cur.deviceId };
  }

  private async emit(employeeId: string, view: TrackerIdlePromptView | null) {
    const e = await this.prisma.employee.findUnique({ where: { id: employeeId }, select: { userId: true } });
    if (e?.userId) this.realtime.toUser(e.userId, TRACKER_IDLE_PROMPT_EVENT, view);
  }
}
