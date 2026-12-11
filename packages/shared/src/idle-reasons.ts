import { z } from 'zod';

/**
 * Idle reasons: the buttons of the "You've been idle" popup (desktop tracker and web), set up by an admin
 * (Admin › Idle reasons). Two levels: a top-level button is either a GROUP that opens its options
 * (Meeting → Client meeting / Internal meeting) or an option itself (Others). Each option says how the
 * idle time counts, whether a note is asked, whether a coworker is picked, and which roles see it.
 *
 *   GET    /idle-reasons            settings list + roles  (settings.attendance)
 *   POST   /idle-reasons            idleReasonSchema       (settings.attendance)
 *   PATCH  /idle-reasons/:id        idleReasonSchema.partial()
 *   DELETE /idle-reasons/:id
 *   GET    /idle-reasons/me         IdleReasonNode[]       (the popup, filtered for my role)
 * The tracker gets the same tree in its policy (TrackerPolicyResponse.idleReasons).
 */
export const IDLE_REASON_KINDS = ['GROUP', 'WORK', 'BREAK', 'IDLE'] as const;
export type IdleReasonKind = (typeof IDLE_REASON_KINDS)[number];
export const IDLE_REASON_KIND_LABEL: Record<IdleReasonKind, string> = {
  GROUP: 'Group · opens its options',
  WORK: 'Counts as active time',
  BREAK: 'Break · not active time',
  IDLE: 'Idle · cut from worked time',
};
export const IDLE_REASON_NOTES = ['NONE', 'OPTIONAL', 'REQUIRED'] as const;
export type IdleReasonNoteMode = (typeof IDLE_REASON_NOTES)[number];
export const IDLE_REASON_NOTE_LABEL: Record<IdleReasonNoteMode, string> = { NONE: 'No note', OPTIONAL: 'Note optional', REQUIRED: 'Note required' };

/** One button of the popup, already filtered for the viewer (inactive and other roles' options removed). */
export type IdleReasonNode = {
  id: string;
  label: string;
  kind: IdleReasonKind;
  note: IdleReasonNoteMode;
  pickCoworker: boolean;
  children?: IdleReasonNode[];
};

/** Settings row (Admin › Idle reasons). Empty roleIds = every role. */
export type IdleReasonRow = {
  id: string;
  parentId: string | null;
  label: string;
  kind: IdleReasonKind;
  note: IdleReasonNoteMode;
  pickCoworker: boolean;
  roleIds: string[];
  sortOrder: number;
  active: boolean;
  isSystem: boolean;
};
export type IdleReasonsAdmin = { reasons: IdleReasonRow[]; roles: { id: string; name: string }[] };

export const idleReasonSchema = z
  .object({
    parentId: z.string().min(1).nullable().optional(),
    label: z.string().trim().min(1, 'Name is required').max(40),
    kind: z.enum(IDLE_REASON_KINDS),
    note: z.enum(IDLE_REASON_NOTES).default('NONE'),
    pickCoworker: z.boolean().default(false),
    roleIds: z.array(z.string().min(1)).max(100).default([]),
    sortOrder: z.coerce.number().int().min(0).max(999).default(0),
    active: z.boolean().default(true),
  })
  .refine((v) => !(v.kind === 'GROUP' && v.parentId), { message: 'A group can only be a top-level button', path: ['parentId'] });
export type IdleReasonInput = z.infer<typeof idleReasonSchema>;
export const idleReasonPatchSchema = z.object({
  parentId: z.string().min(1).nullable().optional(),
  label: z.string().trim().min(1).max(40).optional(),
  kind: z.enum(IDLE_REASON_KINDS).optional(),
  note: z.enum(IDLE_REASON_NOTES).optional(),
  pickCoworker: z.boolean().optional(),
  roleIds: z.array(z.string().min(1)).max(100).optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
  active: z.boolean().optional(),
});
export type IdleReasonPatch = z.infer<typeof idleReasonPatchSchema>;

/** What a new workspace starts with (also the tracker's fallback when the server sends none). */
export const DEFAULT_IDLE_REASONS: IdleReasonNode[] = [
  {
    id: 'meeting',
    label: 'Meeting',
    kind: 'GROUP',
    note: 'NONE',
    pickCoworker: false,
    children: [
      { id: 'client-meeting', label: 'Client meeting', kind: 'WORK', note: 'NONE', pickCoworker: false },
      { id: 'internal-meeting', label: 'Internal meeting', kind: 'WORK', note: 'NONE', pickCoworker: true },
    ],
  },
  {
    id: 'break',
    label: 'Break',
    kind: 'GROUP',
    note: 'NONE',
    pickCoworker: false,
    children: [
      { id: 'tea-break', label: 'Tea break', kind: 'BREAK', note: 'NONE', pickCoworker: false },
      { id: 'lunch-break', label: 'Lunch break', kind: 'BREAK', note: 'NONE', pickCoworker: false },
    ],
  },
  { id: 'others', label: 'Others', kind: 'WORK', note: 'REQUIRED', pickCoworker: false },
];

/** Tracker idle resolution for an option. */
export function idleReasonResolution(kind: IdleReasonKind): 'WORKING' | 'BREAK' | 'IDLE' {
  return kind === 'BREAK' ? 'BREAK' : kind === 'IDLE' ? 'IDLE' : 'WORKING';
}

/**
 * The note saved with the answer: "Client meeting", "Internal meeting with Arjun Mehta",
 * "Others · Waiting for a task", "Fun Friday · Quiz". Max 140 characters (the tracker's limit).
 */
export function idleReasonNote(option: Pick<IdleReasonNode, 'label'>, extra?: { coworker?: string | null; text?: string | null }): string {
  let s = option.label;
  if (extra?.coworker) s += ` with ${extra.coworker}`;
  const t = extra?.text?.trim();
  if (t) s += ` · ${t}`;
  return s.slice(0, 140);
}

/** Popup tree from settings rows for one role: active only, role-filtered, ordered; empty groups dropped. */
export function idleReasonTree(rows: IdleReasonRow[], roleId: string | null): IdleReasonNode[] {
  const visible = rows.filter((r) => r.active && (!r.roleIds.length || (!!roleId && r.roleIds.includes(roleId))));
  const order = (a: IdleReasonRow, b: IdleReasonRow) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label);
  const node = (r: IdleReasonRow): IdleReasonNode => ({ id: r.id, label: r.label, kind: r.kind, note: r.note, pickCoworker: r.pickCoworker });
  return visible
    .filter((r) => !r.parentId)
    .sort(order)
    .map((r) => (r.kind === 'GROUP' ? { ...node(r), children: visible.filter((c) => c.parentId === r.id && c.kind !== 'GROUP').sort(order).map(node) } : node(r)))
    .filter((n) => n.kind !== 'GROUP' || (n.children?.length ?? 0) > 0);
}
