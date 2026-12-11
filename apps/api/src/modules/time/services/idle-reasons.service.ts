import { Injectable } from '@nestjs/common';
import type { IdleReason } from '@prisma/client';
import {
  DEFAULT_IDLE_REASONS,
  idleReasonTree,
  type IdleReasonInput,
  type IdleReasonNode,
  type IdleReasonPatch,
  type IdleReasonRow,
  type IdleReasonsAdmin,
} from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AuditService } from '../../../core/audit/audit.service';
import { EventsService } from '../../../core/registry/events.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { currentTenantId, requireContext } from '../../../core/context/request-context';
import { AppError, badRequest, notFound } from '../../../core/http/errors';

const toRow = (r: IdleReason): IdleReasonRow => ({
  id: r.id,
  parentId: r.parentId,
  label: r.label,
  kind: r.kind as IdleReasonRow['kind'],
  note: r.note as IdleReasonRow['note'],
  pickCoworker: r.pickCoworker,
  roleIds: r.roleIds,
  sortOrder: r.sortOrder,
  active: r.active,
  isSystem: r.isSystem,
});

/**
 * Admin › Idle reasons: the buttons of the idle popup (tracker + web). A workspace starts with
 * Meeting (Client / Internal), Break (Tea / Lunch) and Others; admins add, rename, hide, reorder and
 * limit them to roles. Every change is pushed to trackers (policy refetch) and web tabs.
 */
@Injectable()
export class IdleReasonsService {
  private seeding = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /** Creates the default buttons the first time a workspace needs them. */
  private async ensureDefaults() {
    const tenantId = currentTenantId();
    if (await this.prisma.idleReason.count()) return;
    let p = this.seeding.get(tenantId);
    if (!p) {
      p = (async () => {
        if (await this.prisma.idleReason.count()) return;
        let order = 0;
        for (const top of DEFAULT_IDLE_REASONS) {
          order += 10;
          const parent = await this.prisma.idleReason.create({
            data: { label: top.label, kind: top.kind, note: top.note, pickCoworker: top.pickCoworker, sortOrder: order, isSystem: true } as any,
          });
          let sub = 0;
          for (const c of top.children ?? []) {
            sub += 10;
            await this.prisma.idleReason.create({
              data: { parentId: parent.id, label: c.label, kind: c.kind, note: c.note, pickCoworker: c.pickCoworker, sortOrder: sub, isSystem: true } as any,
            });
          }
        }
      })().finally(() => this.seeding.delete(tenantId));
      this.seeding.set(tenantId, p);
    }
    await p;
  }

  async rows(): Promise<IdleReasonRow[]> {
    await this.ensureDefaults();
    const rows = await this.prisma.idleReason.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] });
    return rows.map(toRow);
  }

  async admin(): Promise<IdleReasonsAdmin> {
    const [reasons, roles] = await Promise.all([this.rows(), this.prisma.role.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } })]);
    return { reasons, roles };
  }

  /** The popup for a signed-in user (their role's buttons). */
  async treeForUser(userId: string | null | undefined): Promise<IdleReasonNode[]> {
    const roleId = userId ? ((await this.prisma.user.findUnique({ where: { id: userId }, select: { roleId: true } }))?.roleId ?? null) : null;
    return idleReasonTree(await this.rows(), roleId);
  }

  private async checkParent(parentId: string | null | undefined, selfId?: string) {
    if (!parentId) return;
    if (parentId === selfId) throw badRequest('An option cannot be inside itself');
    const p = await this.prisma.idleReason.findFirst({ where: { id: parentId } });
    if (!p) throw notFound('Group');
    if (p.kind !== 'GROUP') throw badRequest('Options can only go inside a group');
  }

  async create(input: IdleReasonInput): Promise<IdleReasonRow> {
    await this.ensureDefaults();
    await this.checkParent(input.parentId);
    const r = await this.prisma.idleReason.create({
      data: {
        parentId: input.parentId ?? null,
        label: input.label,
        kind: input.kind,
        note: input.kind === 'GROUP' ? 'NONE' : input.note,
        pickCoworker: input.kind === 'GROUP' ? false : input.pickCoworker,
        roleIds: input.roleIds,
        sortOrder: input.sortOrder,
        active: input.active,
      } as any,
    });
    await this.changed('idle_reason.created', r.id, { label: r.label, kind: r.kind });
    return toRow(r);
  }

  async update(id: string, patch: IdleReasonPatch): Promise<IdleReasonRow> {
    const cur = await this.prisma.idleReason.findFirst({ where: { id } });
    if (!cur) throw notFound('Idle reason');
    const kind = patch.kind ?? cur.kind;
    const parentId = patch.parentId === undefined ? cur.parentId : patch.parentId;
    if (kind === 'GROUP' && parentId) throw badRequest('A group can only be a top-level button');
    if (cur.kind === 'GROUP' && kind !== 'GROUP' && (await this.prisma.idleReason.count({ where: { parentId: id } }))) {
      throw new AppError(409, 'HAS_OPTIONS', 'Move or delete the options inside this group first');
    }
    await this.checkParent(parentId, id);
    const r = await this.prisma.idleReason.update({
      where: { id },
      data: {
        ...patch,
        parentId,
        ...(kind === 'GROUP' ? { note: 'NONE', pickCoworker: false } : {}),
      },
    });
    await this.changed('idle_reason.updated', id, { patch });
    return toRow(r);
  }

  async remove(id: string) {
    const cur = await this.prisma.idleReason.findFirst({ where: { id } });
    if (!cur) throw notFound('Idle reason');
    if (cur.isSystem) throw new AppError(409, 'SYSTEM_REASON', 'Built-in buttons can be hidden (switch off) or renamed, not deleted');
    if (await this.prisma.idleReason.count({ where: { parentId: id } })) throw new AppError(409, 'HAS_OPTIONS', 'Move or delete the options inside this group first');
    await this.prisma.idleReason.delete({ where: { id } });
    await this.changed('idle_reason.deleted', id, { label: cur.label });
    return { ok: true as const };
  }

  private async changed(action: string, id: string, meta: Record<string, unknown>) {
    await this.audit.record({ action, entity: 'IdleReason', entityId: id, meta: meta as any });
    const ctx = requireContext();
    // Trackers refetch their policy (it carries the popup); web tabs refetch the popup.
    this.events.emit('attendance.policyUpdated', { updatedAt: new Date().toISOString() });
    this.realtime.toTenant(ctx.tenantId, 'idleReasons.updated', {});
  }
}
