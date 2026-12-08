import { useState, type CSSProperties } from 'react';
import { dayMonthYear, type RoleDto, type RoleMemberDto } from '@lexisora/shared';
import { ConfirmDialog, StatusTag } from '@/components/ui';
import { Icon } from '@/components/icons';
import { hueOf } from '@/components/premium';
import { RC_DLG, RcAvatar, RcDlgTitle, RcEmpty } from '@/modules/people/recruit-ui';
import { DataTable, type Column } from '@/components/table';
import { FormModal } from '@/components/form';
import { useAction } from '@/lib/query';
import { qk, rolesApi, useAssignable, useRoleMembers } from '../api';

/** Members tab: role picker → members table, "Add members", remove (moves the person to Employee). */
export function RoleMembers({ roles, roleId, onRoleId }: { roles: RoleDto[]; roleId: string | null; onRoleId: (id: string) => void }) {
  const role = roles.find((r) => r.id === roleId) ?? roles[0];
  const members = useRoleMembers(role?.id ?? null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<RoleMemberDto | null>(null);
  const assignable = useAssignable(adding);

  const add = useAction((ids: string[]) => rolesApi.addMembers(role!.id, ids), {
    success: (_r, ids) => `${ids.length === 1 ? '1 person' : `${ids.length} people`} added to ${role?.name}`,
    invalidate: [qk.roles],
  });
  const remove = useAction((m: RoleMemberDto) => rolesApi.removeMember(role!.id, m.userId), {
    success: (_r, m) => `${m.name} moved to Employee`,
    invalidate: [qk.roles],
  });

  if (!role) return null;
  const canRemove = !(role.isSystem && role.key === 'employee');

  const columns: Column<RoleMemberDto>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (m) => (
        <span className="ro-person">
          <RcAvatar name={m.name} size={34} />
          <span className="ro-person-text">
            <b>{m.name}</b>
            <small>{m.email}</small>
          </span>
        </span>
      ),
    },
    { key: 'emp', header: 'Emp ID', render: (m) => (m.empCode ? <span className="em-code tnum">{m.empCode}</span> : <span className="faint">—</span>) },
    { key: 'dept', header: 'Department', render: (m) => (m.department ? <span className="ro-dept" style={{ '--h': hueOf(m.department) } as CSSProperties}><i aria-hidden="true" />{m.department}</span> : <span className="faint">—</span>) },
    { key: 'since', header: 'Assigned on', render: (m) => <span className="pf-when ro-date"><Icon name="calendar" size={12} />{dayMonthYear(m.since)}</span> },
    { key: 'by', header: 'Assigned by', render: (m) => (m.assignedBy ? <span className="ro-by"><RcAvatar name={m.assignedBy} size={22} />{m.assignedBy}</span> : <span className="ro-setup"><Icon name="settings" size={12} />At setup</span>) },
    { key: 'status', header: 'Status', render: (m) => <StatusTag status={m.status} /> },
    {
      key: 'act',
      header: '',
      render: (m) =>
        canRemove ? (
          <button className="btn btn-ghost btn-sm ro-act ro-act-danger" onClick={() => setRemoving(m)}>
            <Icon name="logout" size={14} />
            Remove
          </button>
        ) : null,
    },
  ];

  const options = (assignable.data ?? []).filter((u) => u.roleName !== role.name).map((u) => ({ value: u.value, label: u.label }));

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="ro-rolepick" role="tablist" aria-label="Role">
        {roles.map((r) => (
          <button
            key={r.id}
            type="button"
            role="tab"
            aria-selected={r.id === role.id}
            className={`ro-rolechip${r.id === role.id ? ' on' : ''}`}
            style={{ '--h': hueOf(r.name) } as CSSProperties}
            onClick={() => onRoleId(r.id)}
          >
            <span className="ro-role-tile sm" aria-hidden="true">{r.shortName.slice(0, 1).toUpperCase()}</span>
            {r.shortName}
            <span className="ro-rolechip-n tnum">{r.memberCount}</span>
          </button>
        ))}
      </div>
      <div className="ro-editor-head" style={{ '--h': hueOf(role.name) } as CSSProperties}>
        <span className="ro-role-tile lg" aria-hidden="true">{role.shortName.split(/[\s/&·]+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase()}</span>
        <div className="ro-editor-text">
          <div className="ro-editor-name">
            {role.name}
            {role.isSystem ? <span className="ro-kind sys"><Icon name="shield" size={12} />System role</span> : <span className="ro-kind"><Icon name="sparkle" size={12} />Custom role</span>}
          </div>
          {role.description && <div className="ro-editor-desc">{role.description}</div>}
          <div className="ro-editor-stats">
            <span><Icon name="listChecks" size={13} /><b className="tnum">{role.permissions.length}</b> permissions</span>
            <span><Icon name="users" size={13} /><b className="tnum">{role.memberCount}</b> {role.memberCount === 1 ? 'member' : 'members'}</span>
          </div>
        </div>
        <div className="ro-editor-acts">
          <button className="btn btn-primary ro-add" onClick={() => setAdding(true)}><Icon name="userPlus" size={15} />Add members</button>
        </div>
      </div>
      {!members.isLoading && members.data && members.data.length === 0 ? (
        <RcEmpty icon="users" title="No members yet">{`No one has the ${role.name} role yet.`}</RcEmpty>
      ) : (
        <div className="rc-table em-table ro-table">
          <DataTable columns={columns} rows={members.data} rowKey={(m) => m.userId} loading={members.isLoading} empty={`No one has the ${role.name} role yet.`} />
        </div>
      )}
      {!canRemove && <div className="ro-foot"><Icon name="alert" size={14} />Everyone needs a role. To change someone’s role, add them to another role.</div>}

      {adding && (
        <FormModal
          title={<RcDlgTitle icon="userPlus" sub="Each person has one role; adding them here moves them out of their current role">{`Add members · ${role.name}`}</RcDlgTitle>}
          className={RC_DLG}
          fields={[
            {
              name: 'userIds',
              label: 'People',
              type: 'multiselect',
              span: 2,
              required: true,
              options,
              hint: assignable.isLoading ? 'Loading people…' : 'Each person has one role; adding them here moves them out of their current role.',
            },
          ]}
          onSubmit={(v) => add.mutateAsync(v.userIds as string[])}
          onClose={() => setAdding(false)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name} from ${role.name}?`}
          body={`${removing.name} moves to the Employee role and loses ${role.name} permissions immediately.`}
          confirmLabel="Remove"
          danger
          busy={remove.isPending}
          onClose={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing, { onSuccess: () => setRemoving(null) })}
        />
      )}
    </div>
  );
}
