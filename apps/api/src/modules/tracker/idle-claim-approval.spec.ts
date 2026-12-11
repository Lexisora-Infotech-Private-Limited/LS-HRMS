import { describe, expect, it, vi } from 'vitest';
import { TRACKER_IDLE_PROMPT_EVENT, TRACKER_SOCKET_EVENTS, trackerIdleAnswerSchema } from '@lexisora/shared';
import { runAsTenant } from '../../core/context/request-context';
import { IdlePromptService } from './idle-prompt.service';
import { pickClaimReviewer } from './tracker.rules';

describe('pickClaimReviewer — "Idle claims approved by" (attendance policy)', () => {
  const base = { employeeId: 'emp', projectLeadId: 'pl', projectIsInternal: false, managerId: 'tl' };

  it('MANAGER: always the reporting manager / team lead, even on a client project', () => {
    expect(pickClaimReviewer({ ...base, mode: 'MANAGER' })).toBe('tl');
    expect(pickClaimReviewer({ ...base, projectLeadId: null, mode: 'MANAGER' })).toBe('tl');
  });

  it('PROJECT_LEAD: the project lead; a task with no project / an internal project goes to the manager', () => {
    expect(pickClaimReviewer({ ...base, mode: 'PROJECT_LEAD' })).toBe('pl');
    expect(pickClaimReviewer({ ...base, projectLeadId: null, mode: 'PROJECT_LEAD' })).toBe('tl');
    expect(pickClaimReviewer({ ...base, projectIsInternal: true, mode: 'PROJECT_LEAD' })).toBe('tl');
    expect(pickClaimReviewer({ ...base, projectLeadId: 'emp', mode: 'PROJECT_LEAD' })).toBe('tl');
  });

  it('HR, or nobody above (e.g. the CEO): null → the HR team decides', () => {
    expect(pickClaimReviewer({ ...base, mode: 'HR' })).toBeNull();
    expect(pickClaimReviewer({ ...base, managerId: null, mode: 'MANAGER' })).toBeNull();
    expect(pickClaimReviewer({ ...base, managerId: 'emp', mode: 'MANAGER' })).toBeNull();
  });

  it('no mode keeps the old rule (project lead first)', () => {
    expect(pickClaimReviewer(base)).toBe('pl');
  });
});

describe('IdlePromptService — the tracker idle dialog mirrored on the web', () => {
  const since = '2026-12-11T05:00:00.000Z';
  const prompt = { since, title: "You've been idle for 5 minutes", body: 'No keyboard or mouse input since 10:30.', claimsAllowed: true };
  const make = () => {
    const realtime = { toUser: vi.fn(), toRoom: vi.fn() };
    const prisma = { employee: { findUnique: vi.fn().mockResolvedValue({ userId: 'u1' }) } };
    return { svc: new IdlePromptService(prisma as any, realtime as any), realtime };
  };

  it('a prompt from the heartbeat reaches the web once; closing it clears the web popup', async () => {
    const { svc, realtime } = make();
    await runAsTenant('t1', async () => {
      await svc.report('e1', 'd1', prompt);
      await svc.report('e1', 'd1', prompt); // same idle period → no second push
      expect(realtime.toUser).toHaveBeenCalledTimes(1);
      expect(realtime.toUser).toHaveBeenCalledWith('u1', TRACKER_IDLE_PROMPT_EVENT, { ...prompt, deviceId: 'd1' });
      expect(svc.current('e1')).toEqual({ ...prompt, deviceId: 'd1' });
      await svc.report('e1', 'd1', null);
      expect(realtime.toUser).toHaveBeenLastCalledWith('u1', TRACKER_IDLE_PROMPT_EVENT, null);
      expect(svc.current('e1')).toBeNull();
    });
  });

  it('an older tracker (no idlePrompt in the heartbeat) changes nothing', async () => {
    const { svc, realtime } = make();
    await runAsTenant('t1', async () => {
      await svc.report('e1', 'd1', prompt);
      await svc.report('e1', 'd1', undefined);
      expect(svc.current('e1')).not.toBeNull();
      expect(realtime.toUser).toHaveBeenCalledTimes(1);
    });
  });

  it('the web answer goes to the device showing the dialog, only for the same idle period', async () => {
    const { svc, realtime } = make();
    await runAsTenant('t1', async () => {
      await svc.report('e1', 'd1', prompt);
      expect(() => svc.answer('e1', { since: '2026-12-11T04:00:00.000Z', resolution: 'BREAK' })).toThrow(/already answered/);
      expect(svc.answer('e1', { since, resolution: 'WORKING', claimType: 'IDLE', note: ' Power cut ' })).toEqual({ ok: true, deviceId: 'd1' });
      expect(realtime.toRoom).toHaveBeenCalledWith('d:d1', TRACKER_SOCKET_EVENTS.idleResolve, { since, resolution: 'WORKING', claimType: 'IDLE', note: 'Power cut' });
    });
  });

  it('no open dialog (answered in the tracker / tracker closed) → refused', async () => {
    const { svc } = make();
    await runAsTenant('t1', async () => {
      expect(() => svc.answer('e1', { since, resolution: 'IDLE' })).toThrow(/not asking/);
    });
  });

  it('tenants never see each other’s prompts', async () => {
    const { svc } = make();
    await runAsTenant('t1', () => svc.report('e1', 'd1', prompt));
    expect(runAsTenant('t2', () => svc.current('e1'))).toBeNull();
  });

  it('"Mark as idle" with a reason needs the reason', () => {
    expect(trackerIdleAnswerSchema.safeParse({ since, resolution: 'WORKING', claimType: 'IDLE' }).success).toBe(false);
    expect(trackerIdleAnswerSchema.safeParse({ since, resolution: 'WORKING', claimType: 'IDLE', note: 'Power cut' }).success).toBe(true);
    expect(trackerIdleAnswerSchema.safeParse({ since, resolution: 'WORKING' }).success).toBe(true);
  });
});
