import type { ComplianceItem } from '@lexisora/shared';
import type { PrismaService } from '../../core/prisma/prisma.service';

/**
 * Workplace part of the Compliance centre: policy acknowledgements and assigned training that
 * are past their due date (current policy versions and published courses only, people still
 * employed). Counts are per person, so one employee overdue on two policies counts twice.
 */
export async function workplaceComplianceItems(prisma: PrismaService, now = new Date()): Promise<ComplianceItem[]> {
  const exited = new Set((await prisma.employee.findMany({ where: { OR: [{ status: 'EXITED' }, { deletedAt: { not: null } }] }, select: { id: true } })).map((e) => e.id));
  const items: ComplianceItem[] = [];

  const acks = await prisma.policyAck.findMany({ where: { acknowledgedAt: null, dueAt: { lt: now } }, select: { employeeId: true, dueAt: true, policyVersionId: true, version: { select: { policy: { select: { status: true, currentVersionId: true } } } } } });
  const overdueAcks = acks.filter((a) => !exited.has(a.employeeId) && a.version.policy.status === 'PUBLISHED' && a.version.policy.currentVersionId === a.policyVersionId);
  if (overdueAcks.length) {
    const first = overdueAcks.map((a) => a.dueAt.toISOString().slice(0, 10)).sort()[0]!;
    const people = new Set(overdueAcks.map((a) => a.employeeId)).size;
    items.push({ key: 'policies.overdue', area: 'Policies', title: `${overdueAcks.length} policy acknowledgement${overdueAcks.length === 1 ? '' : 's'} overdue`, severity: 'overdue', count: overdueAcks.length, detail: `${people} ${people === 1 ? 'person' : 'people'}. Send reminders from each policy's compliance view.`, dueDate: first, link: '/policies' });
  }

  const enrol = await prisma.enrollment.findMany({ where: { status: { not: 'COMPLETED' }, dueAt: { not: null, lt: now } }, select: { employeeId: true, dueAt: true, course: { select: { status: true } } } });
  const overdueTraining = enrol.filter((e) => !exited.has(e.employeeId) && e.course.status === 'PUBLISHED');
  if (overdueTraining.length) {
    const first = overdueTraining.map((e) => e.dueAt!.toISOString().slice(0, 10)).sort()[0]!;
    items.push({ key: 'training.overdue', area: 'Training', title: `${overdueTraining.length} assigned course${overdueTraining.length === 1 ? '' : 's'} overdue`, severity: 'overdue', count: overdueTraining.length, detail: null, dueDate: first, link: '/learning' });
  }
  return items;
}
