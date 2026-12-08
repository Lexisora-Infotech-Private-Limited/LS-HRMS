import { describe, expect, it, vi } from 'vitest';
import { deletedRetentionSchema } from '@lexisora/shared';
import { EmployeeEraseService, eraseOnDate } from './erase.service';

describe('eraseOnDate (Deleted tab auto-erase)', () => {
  const deleted = new Date('2026-12-03T10:00:00Z');
  it('deleted date + the tenant days', () => {
    expect(eraseOnDate(deleted, 30)?.toISOString()).toBe('2027-01-02T10:00:00.000Z');
    expect(eraseOnDate(deleted, 7)?.toISOString()).toBe('2026-12-10T10:00:00.000Z');
  });
  it('no date when auto-erase is off or the record is not deleted', () => {
    expect(eraseOnDate(deleted, null)).toBeNull();
    expect(eraseOnDate(null, 30)).toBeNull();
  });
});

describe('EmployeeEraseService.sweep (nightly auto-erase)', () => {
  const make = (days: number | null, due: { id: string; empCode: string }[]) => {
    const findMany = vi.fn().mockResolvedValue(due);
    const svc = new EmployeeEraseService({ employee: { findMany } } as never, { get: vi.fn().mockResolvedValue({ autoEraseDays: days }) } as never, {} as never);
    const erase = vi.spyOn(svc, 'erase').mockResolvedValue({ ok: true, mode: 'REMOVED' });
    return { svc, findMany, erase };
  };

  it('erases records deleted before now − N days, using the tenant setting', async () => {
    const { svc, findMany, erase } = make(10, [{ id: 'a', empCode: 'LX-1' }, { id: 'b', empCode: 'LX-2' }]);
    const now = new Date('2026-12-20T00:00:00Z');
    expect(await svc.sweep(now)).toBe(2);
    expect(findMany.mock.calls[0][0].where).toEqual({ deletedAt: { lte: new Date('2026-12-10T00:00:00Z') }, erasedAt: null });
    expect(erase).toHaveBeenCalledWith('a', 'Auto-erase (10 days after delete)');
  });

  it('does nothing when auto-erase is off', async () => {
    const { svc, findMany } = make(null, [{ id: 'a', empCode: 'LX-1' }]);
    expect(await svc.sweep()).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('one failure does not stop the rest', async () => {
    const { svc, erase } = make(30, [{ id: 'a', empCode: 'LX-1' }, { id: 'b', empCode: 'LX-2' }]);
    erase.mockRejectedValueOnce(new Error('boom'));
    expect(await svc.sweep()).toBe(1);
  });
});

describe('deletedRetentionSchema', () => {
  it('days between 1 and 3650, or null for off', () => {
    expect(deletedRetentionSchema.safeParse({ autoEraseDays: 30 }).success).toBe(true);
    expect(deletedRetentionSchema.safeParse({ autoEraseDays: null }).success).toBe(true);
    expect(deletedRetentionSchema.safeParse({ autoEraseDays: 0 }).success).toBe(false);
    expect(deletedRetentionSchema.safeParse({ autoEraseDays: 2.5 }).success).toBe(false);
  });
});
