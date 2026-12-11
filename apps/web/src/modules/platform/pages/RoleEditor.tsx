import type { CSSProperties } from 'react';
import { PLAN_LABELS, groupBulkKeys, type RoleDto, type RolesResponse } from '@lexisora/shared';
import { Check } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { hueOf } from '@/components/premium';

type Group = RolesResponse['groups'][number];
export type RoleEditorAction = 'rename' | 'describe' | 'duplicate' | 'members' | 'delete';

/** Icon for a matrix row / permission group, picked from its label (shared with the roles matrix). */
const ICON_RULES: [RegExp, IconName][] = [
  [/mobile/i, 'phone'],
  [/timesheet|attendance|time/i, 'clock'],
  [/holiday|leave|calendar/i, 'calendar'],
  [/task|board|project|kanban|^work$/i, 'kanban'],
  [/payroll|ledger|finance|salary|invoice|purchase|gst|vat/i, 'wallet'],
  [/notice|announce|feed/i, 'megaphone'],
  [/recruit|job|candidate|interview/i, 'userPlus'],
  [/cctv|camera/i, 'video'],
  [/role|access|permission|security|audit/i, 'shield'],
  [/employee|people|member/i, 'users'],
  [/asset|device/i, 'laptop'],
  [/document|vault|filing|policy|policies/i, 'fileText'],
  [/appraisal|kudos|award/i, 'award'],
  [/learning|course/i, 'graduation'],
  [/branding|theme/i, 'palette'],
  [/billing|subscription|plan|saas/i, 'creditCard'],
  [/room|visitor|workplace/i, 'building'],
  [/helpdesk|support|ticket/i, 'lifebuoy'],
  [/setting|admin|region/i, 'settings'],
];
export const iconFor = (label: string): IconName => ICON_RULES.find(([re]) => re.test(label))?.[1] ?? 'layers';

/**
 * Per-role permission editor ("All permissions" focused on one role): the full catalogue grouped
 * like the sidebar, one card per group with a group-level "Turn all on / off".
 */
export function RoleEditor({
  role,
  groups,
  filter,
  pending,
  labelOf,
  onKey,
  onGroup,
  onAction,
}: {
  role: RoleDto;
  groups: Group[];
  filter: string;
  pending: Set<string>;
  labelOf: (k: string) => string;
  onKey: (key: string, enabled: boolean) => void;
  onGroup: (group: string, keys: string[], enabled: boolean) => void;
  onAction: (a: RoleEditorAction) => void;
}) {
  const held = new Set(role.permissions);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const inCatalogue = groups.reduce((n, g) => n + g.items.filter((i) => held.has(i.key)).length, 0);
  const f = filter.trim().toLowerCase();

  const pct = total ? Math.round((inCatalogue / total) * 100) : 0;

  return (
    <div className="stack" style={{ gap: 14 }} data-role-editor={role.key}>
      <div className="ro-editor-head" style={{ '--h': hueOf(role.name) } as CSSProperties}>
        <span className="ro-role-tile lg" aria-hidden="true">{role.shortName.split(/[\s/&·]+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase()}</span>
        <div className="ro-editor-text">
          <div className="ro-editor-name">
            {role.name}
            {role.isSystem ? <span className="ro-kind sys"><Icon name="shield" size={12} />System role</span> : <span className="ro-kind"><Icon name="sparkle" size={12} />Custom role</span>}
            {role.isMine && <span className="ro-you">You</span>}
          </div>
          <div className="ro-editor-desc">{role.description ?? (role.isSystem ? 'Seeded with every workspace. It can be renamed and edited, not deleted.' : 'Created in this workspace.')}</div>
          <div className="ro-editor-stats">
            <span><Icon name="listChecks" size={13} /><b className="tnum">{inCatalogue}</b> of {total} permissions</span>
            <span><Icon name="users" size={13} /><b className="tnum">{role.memberCount}</b> {role.memberCount === 1 ? 'member' : 'members'}</span>
            <span className="ro-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
          </div>
        </div>
        <div className="ro-editor-acts">
          <button className="btn btn-ghost btn-sm ro-act" onClick={() => onAction('rename')}><Icon name="pen" size={14} />Rename</button>
          <button className="btn btn-ghost btn-sm ro-act" onClick={() => onAction('describe')}><Icon name="fileText" size={14} />Description</button>
          <button className="btn btn-ghost btn-sm ro-act" onClick={() => onAction('duplicate')}><Icon name="layers" size={14} />Duplicate</button>
          <button className="btn btn-secondary btn-sm ro-act" onClick={() => onAction('members')}><Icon name="users" size={14} />Members · {role.memberCount}</button>
          {!role.isSystem && role.memberCount === 0 && (
            <button className="btn btn-ghost btn-sm ro-act ro-act-danger" onClick={() => onAction('delete')}><Icon name="trash" size={14} />Delete</button>
          )}
        </div>
      </div>

      <div className="pf-perm-groups ro-groups">
        {groups.map((g) => {
          const shown = g.items.filter((i) => !f || i.label.toLowerCase().includes(f) || i.key.includes(f) || g.group.toLowerCase().includes(f));
          if (!shown.length) return null;
          const on = g.items.filter((i) => held.has(i.key)).length;
          const bulk = groupBulkKeys(role, g.items);
          const busy = pending.has(`${role.id}|bulk:${g.group}`);
          const gp = g.items.length ? Math.round((on / g.items.length) * 100) : 0;
          return (
            <section className={`pf-perm-card ro-gcard${on === g.items.length ? ' is-full' : on === 0 ? ' is-none' : ''}`} key={g.group}>
              <header className="ro-gcard-head">
                <span className="ro-mod-ic" aria-hidden="true"><Icon name={iconFor(g.group)} size={15} /></span>
                <span className="ro-gcard-title">{g.group}</span>
                <span className={`ro-gcard-n tnum${on === g.items.length ? ' full' : on === 0 ? ' none' : ''}`}>
                  {on}/{g.items.length}
                </span>
                <button
                  className={`btn btn-sm ro-bulk${bulk.allOn ? ' off' : ''}`}
                  disabled={busy || !bulk.keys.length}
                  title={!bulk.keys.length ? 'Nothing to change in this group' : undefined}
                  onClick={() => onGroup(g.group, bulk.keys, !bulk.allOn)}
                >
                  <Icon name={bulk.allOn ? 'xCircle' : 'checkCircle'} size={13} />
                  {bulk.allOn ? 'Turn all off' : 'Turn all on'}
                </button>
              </header>
              <span className="ro-bar thin" aria-hidden="true"><i style={{ width: `${gp}%` }} /></span>
              {shown.map((i) => {
                const isOn = held.has(i.key);
                const selfLock = i.key === 'roles.manage' && role.isMine && isOn;
                const lockedOff = i.locked && !isOn;
                return (
                  <div className={`pf-perm-item ro-item${isOn ? ' on' : ''}${lockedOff ? ' locked' : ''}`} key={i.key}>
                    <span title={selfLock ? 'You can’t remove Roles & access from your own role' : lockedOff ? `Needs the ${PLAN_LABELS[i.minPlan ?? 'GROWTH']} plan` : undefined}>
                      <Check checked={isOn} label={i.label} disabled={lockedOff || selfLock || busy || pending.has(`${role.id}|key:${i.key}`)} onChange={(v) => onKey(i.key, v)} />
                    </span>
                    <div className="pf-perm-label">
                      <span>
                        {i.label}
                        {i.locked && i.minPlan && <span className="pf-lock ro-plan-tag" style={{ marginLeft: 8 }}><Icon name="lock" size={11} />{PLAN_LABELS[i.minPlan]}</span>}
                        {i.highRisk && <span className="pf-lock ro-risk" style={{ marginLeft: 8 }} title="Asks for confirmation"><Icon name="alert" size={11} />High risk</span>}
                      </span>
                      <small>
                        <span className="pf-key">{i.key}</span>
                        {i.requires.length > 0 && ` · needs ${i.requires.map(labelOf).join(', ')}`}
                      </small>
                    </div>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
