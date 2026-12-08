import { describe, expect, it, vi } from 'vitest';
import { runWithContext, type RequestContext } from '../../../core/context/request-context';
import { VaultService } from './vault.service';

const employee = (userId: string, employeeId: string): RequestContext => ({ tenantId: 't1', userId, employeeId, permissions: new Set(['onboarding.self']) });
const hr: RequestContext = { tenantId: 't1', userId: 'u-hr', employeeId: 'e-hr', permissions: new Set(['employees.manage']) };

function makeVault(fileOwner: string | null) {
  const prisma = {
    fileObject: { findUnique: vi.fn(async () => ({ id: 'f1', mime: 'application/pdf', size: 1000, sha256: null, ownerUserId: fileOwner })) },
    employeeDocument: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async (a: { data: Record<string, unknown> }) => ({ id: 'd1', version: 1, ...a.data })),
      update: vi.fn(),
    },
    employee: { findUnique: vi.fn(async () => ({ fullName: 'Priya Sharma' })) },
  };
  const notify = { notify: vi.fn(), usersWithPermission: vi.fn(async () => []) };
  const svc = new VaultService(prisma as never, {} as never, { record: vi.fn() } as never, notify as never);
  return { svc, prisma };
}

describe('vault: filing a file id', () => {
  it('an employee can file their own upload', async () => {
    const { svc, prisma } = makeVault('u-priya');
    await runWithContext(employee('u-priya', 'e-priya'), () => svc.upload('e-priya', { docType: 'PASSPORT', fileId: 'f1' }));
    expect(prisma.employeeDocument.create).toHaveBeenCalledOnce();
  });

  it("an employee cannot file someone else's private file into their vault (would grant download access)", async () => {
    const { svc, prisma } = makeVault('u-hr');
    await expect(runWithContext(employee('u-priya', 'e-priya'), () => svc.upload('e-priya', { docType: 'PASSPORT', fileId: 'f1' }))).rejects.toMatchObject({ status: 403 });
    expect(prisma.employeeDocument.create).not.toHaveBeenCalled();
  });

  it('the onboarding self steps are covered too (they file through add with SELF_UPLOAD)', async () => {
    const { svc } = makeVault('u-other');
    await expect(runWithContext(employee('u-priya', 'e-priya'), () => svc.add('e-priya', { docType: 'OTHER', fileId: 'f1', title: 'P45', source: 'SELF_UPLOAD' }))).rejects.toMatchObject({ status: 403 });
  });

  it('HR can file a document on an employee profile whoever uploaded it', async () => {
    const { svc, prisma } = makeVault('u-priya');
    await runWithContext(hr, () => svc.upload('e-priya', { docType: 'PASSPORT', fileId: 'f1' }));
    expect(prisma.employeeDocument.create).toHaveBeenCalledOnce();
  });
});
