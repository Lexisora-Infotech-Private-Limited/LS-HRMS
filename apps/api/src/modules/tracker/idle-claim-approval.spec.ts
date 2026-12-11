import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_IDLE_REASONS, idleReasonNote, idleReasonResolution, idleReasonTree, TRACKER_IDLE_PROMPT_EVENT, TRACKER_SOCKET_EVENTS, trackerIdleAnswerSchema, type IdleReasonRow } from '@lexisora/shared';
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

describe('idleReasonTree — the idle popup from Admin › Idle reasons', () => {
  const r = (o: Partial<IdleReasonRow> & Pick<IdleReasonRow, 'id' | 'label' | 'kind'>): IdleReasonRow => ({ parentId: null, note: 'NONE', pickCoworker: false, roleIds: [], sortOrder: 0, active: true, isSystem: false, ...o });
  const rows: IdleReasonRow[] = [
    r({ id: 'm', label: 'Meeting', kind: 'GROUP', sortOrder: 10 }),
    r({ id: 'cm', label: 'Client meeting', kind: 'WORK', parentId: 'm', sortOrder: 10 }),
    r({ id: 'im', label: 'Internal meeting', kind: 'WORK', parentId: 'm', sortOrder: 20, pickCoworker: true }),
    r({ id: 'b', label: 'Break', kind: 'GROUP', sortOrder: 20 }),
    r({ id: 'tb', label: 'Tea break', kind: 'BREAK', parentId: 'b' }),
    r({ id: 'a', label: 'Activity', kind: 'GROUP', sortOrder: 25 }),
    r({ id: 'ff', label: 'Fun Friday', kind: 'WORK', parentId: 'a', roleIds: ['role-dev'] }),
    r({ id: 'o', label: 'Others', kind: 'WORK', note: 'REQUIRED', sortOrder: 30 }),
    r({ id: 'x', label: 'Hidden', kind: 'WORK', active: false, sortOrder: 40 }),
  ];

  it('a new section shows only for the roles it is given; empty groups and hidden buttons are left out', () => {
    expect(idleReasonTree(rows, 'role-dev').map((n) => n.label)).toEqual(['Meeting', 'Break', 'Activity', 'Others']);
    expect(idleReasonTree(rows, 'role-dev')[2]!.children!.map((c) => c.label)).toEqual(['Fun Friday']);
    expect(idleReasonTree(rows, 'role-hr').map((n) => n.label)).toEqual(['Meeting', 'Break', 'Others']);
    expect(idleReasonTree(rows, null)[0]!.children!.map((c) => c.label)).toEqual(['Client meeting', 'Internal meeting']);
  });

  it('the saved note and how it counts', () => {
    expect(idleReasonNote({ label: 'Internal meeting' }, { coworker: 'Arjun Mehta · LS0002' })).toBe('Internal meeting with Arjun Mehta · LS0002');
    expect(idleReasonNote({ label: 'Others' }, { text: ' Waiting for a task ' })).toBe('Others · Waiting for a task');
    expect(idleReasonResolution('WORK')).toBe('WORKING');
    expect(idleReasonResolution('BREAK')).toBe('BREAK');
    expect(idleReasonResolution('IDLE')).toBe('IDLE');
  });

  it('defaults: Meeting › Client / Internal, Break › Tea / Lunch, Others (reason required)', () => {
    expect(DEFAULT_IDLE_REASONS.map((n) => n.label)).toEqual(['Meeting', 'Break', 'Others']);
    expect(DEFAULT_IDLE_REASONS[2]!.note).toBe('REQUIRED');
  });
});
