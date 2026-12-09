import { z } from 'zod';
import { activeTimezone } from '../region';

/**
 * Workplace domain contracts: dashboard, notices, feed, kudos/EOTM, certificates, chat,
 * helpdesk, learning, rooms & visitors, policies, wellness games (pure generators shared by
 * web and API) and CCTV.
 */

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-09-30');
const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 11:00');
const optStr = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

// ── Audience rules (notices, policies, events, course assignments) ──────────
export const WP_AUDIENCE_TYPES = ['ALL', 'DEPARTMENT', 'PROJECT', 'BRANCH', 'EMPLOYEE', 'EMPLOYMENT_TYPE'] as const;
export type WpAudienceType = (typeof WP_AUDIENCE_TYPES)[number];
export const wpAudienceRuleSchema = z.object({
  type: z.enum(WP_AUDIENCE_TYPES),
  refId: z.string().optional().nullable(),
  label: z.string().optional().nullable(),
});
export type WpAudienceRule = z.infer<typeof wpAudienceRuleSchema>;

// ── Dashboard ──────────────────────────────────────────────────────────────
export const todoCreateSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  dueDate: dateStr.optional().nullable(),
  note: optStr(1000),
});
export type TodoCreateInput = z.infer<typeof todoCreateSchema>;
export const todoUpdateSchema = todoCreateSchema.partial();

export const dailyQuoteSchema = z.object({
  text: z.string().trim().min(3).max(280),
  author: optStr(80),
  scheduledFor: dateStr.optional().nullable(),
  active: z.boolean().default(true),
});
export type DailyQuoteInput = z.infer<typeof dailyQuoteSchema>;

export const WP_EVENT_KINDS = ['TOWN_HALL', 'CELEBRATION', 'TRAINING', 'OTHER'] as const;
export const companyEventSchema = z.object({
  title: z.string().trim().min(2).max(120),
  description: optStr(1000),
  kind: z.enum(WP_EVENT_KINDS).default('OTHER'),
  startsAt: z.string().min(10),
  endsAt: z.string().optional().nullable(),
  location: optStr(120),
});
export type CompanyEventInput = z.infer<typeof companyEventSchema>;

export type TodoSource = 'SYSTEM' | 'BOARD' | 'PERSONAL';
export type DashboardTodo = {
  id: string;
  source: TodoSource;
  text: string;
  due: string; // "Today", "Wed", "3 Oct", "Overdue"
  dueDate: string | null;
  overdue: boolean;
  link: string | null;
  checkable: boolean;
};
export type DashboardAnnouncement = { id: string; scope: 'Global' | 'Team'; title: string; body: string; date: string; read: boolean };
export type DashboardEvent = { id: string; kind: 'BIRTHDAY' | 'ANNIVERSARY' | 'EVENT'; what: string; when: string; date: string };
export type DashboardResponse = {
  greeting: { kicker: string; dayPart: 'morning' | 'afternoon' | 'evening'; firstName: string; title: string; localDate: string };
  quote: { text: string; author: string | null } | null;
  todos: DashboardTodo[];
  todosMore: number;
  approvals: { key: string; label: string; count: number; link: string }[] | null;
  announcements: DashboardAnnouncement[];
  events: DashboardEvent[];
  /** Sections that didn't load in time (slow / failed): the page says so instead of showing "empty". */
  failed?: ('todos' | 'approvals' | 'announcements' | 'events' | 'quote')[];
};

/** "Good morning" before 12:00, afternoon until 16:59, evening after (tenant zone: IST / UK time). */
export function dayPartFor(d: Date = new Date(), tz: string = activeTimezone()): 'morning' | 'afternoon' | 'evening' {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d));
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}

/** Deterministic quote index for a local date: daysSinceEpoch mod count. */
export function quoteIndexFor(localDate: string, count: number): number {
  if (count <= 0) return -1;
  const days = Math.floor(Date.UTC(+localDate.slice(0, 4), +localDate.slice(5, 7) - 1, +localDate.slice(8, 10)) / 86_400_000);
  return ((days % count) + count) % count;
}

export const dashboardQuery = z.object({ sections: z.string().max(200).optional() });
export type QuoteRow = { id: string; text: string; author: string | null; scheduledFor: string | null; active: boolean; sortOrder: number; isToday: boolean };
export type PersonalTodoRow = { id: string; title: string; note: string | null; dueDate: string | null; due: string; overdue: boolean; completedAt: string | null };
export type TodosResponse = { items: DashboardTodo[]; personal: PersonalTodoRow[] };
export const eventsQuery = z.object({
  from: dateStr.optional(),
  to: dateStr.optional(),
  days: z.coerce.number().int().min(1).max(366).optional(),
});
export type CompanyEventRow = {
  id: string;
  title: string;
  description: string | null;
  kind: (typeof WP_EVENT_KINDS)[number];
  startsAt: string;
  endsAt: string | null;
  location: string | null;
  /** "3 Oct, 5 pm" (IST) */
  when: string;
  date: string;
  cancelled: boolean;
  canManage: boolean;
};
export const WP_EVENT_KIND_LABEL: Record<(typeof WP_EVENT_KINDS)[number], string> = { TOWN_HALL: 'Town hall', CELEBRATION: 'Celebration', TRAINING: 'Training', OTHER: 'Event' };

// ── Notices ────────────────────────────────────────────────────────────────
export const noticeUpsertSchema = z
  .object({
    title: z.string().trim().min(5, 'Title needs at least 5 characters').max(150),
    visibility: z.enum(['GLOBAL', 'TEAM']),
    audiences: z.array(wpAudienceRuleSchema).max(20).default([]),
    bodyHtml: z.string().max(50_000).default(''),
    attachmentFileIds: z.array(z.string()).max(5, 'Up to 5 attachments').default([]),
    publishAt: z.string().optional().nullable(),
    expiresAt: z.string().optional().nullable(),
    pinned: z.boolean().default(false),
    emailRecipients: z.boolean().optional(),
    action: z.enum(['draft', 'publish']).default('publish'),
    force: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.visibility === 'TEAM' && !v.audiences.length) ctx.addIssue({ code: 'custom', path: ['audiences'], message: 'Pick at least one team' });
    if (v.visibility === 'GLOBAL' && v.audiences.length) ctx.addIssue({ code: 'custom', path: ['audiences'], message: 'Global notices reach everyone — remove the team' });
  });
export type NoticeUpsertInput = z.infer<typeof noticeUpsertSchema>;
export const noticeListQuery = z.object({
  tab: z.enum(['all', 'global', 'teams', 'drafts']).default('all'),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type NoticeRow = {
  id: string;
  title: string;
  visibility: 'GLOBAL' | 'TEAM';
  status: string;
  audienceLabel: string;
  publishedAt: string | null;
  publishAt: string | null;
  expiresAt: string | null;
  pinned: boolean;
  hasAttachment: boolean;
  canManage: boolean;
  recipientCount: number;
  readCount: number;
  myRead: boolean | null;
  authorName: string;
};
export type NoticeDetail = NoticeRow & {
  bodyHtml: string;
  attachments: { fileId: string; name: string; sizeBytes: number; mime: string }[];
  audiences: WpAudienceRule[];
  authorEmployeeId: string;
  authorTitle: string | null;
  editedAt: string | null;
  emailRecipients: boolean;
};
export type NoticeTab = 'all' | 'global' | 'teams' | 'drafts';
export type NoticeListResponse = { items: NoticeRow[]; total: number; page: number; pageSize: number; counts: Record<NoticeTab, number> };
export type NoticeReceipt = { employeeId: string; name: string; initials: string; department: string | null; readAt: string | null; exited: boolean };
export type NoticeReceipts = { recipientCount: number; readCount: number; read: NoticeReceipt[]; unread: NoticeReceipt[]; canRemind: boolean; lastRemindedAt: string | null };
export type NoticeAudienceOptions = {
  canGlobal: boolean;
  canTeam: boolean;
  /** May target any department/project (HR/Admin); otherwise only teams the user leads or manages. */
  anyTeam: boolean;
  canPin: boolean;
  departments: { value: string; label: string }[];
  projects: { value: string; label: string }[];
};
/** "Read" column: `read / recipients` for the author and moderators, else my own state. */
export function noticeReadLabel(r: Pick<NoticeRow, 'canManage' | 'readCount' | 'recipientCount' | 'myRead' | 'status'>): { text: string; tone: 'accent' | 'outline' | 'neutral' | 'plain' } {
  if (r.status === 'DRAFT' || r.status === 'SCHEDULED') return { text: '—', tone: 'plain' };
  if (r.canManage) return { text: `${r.readCount} / ${r.recipientCount}`, tone: 'plain' };
  if (r.myRead === null) return { text: '—', tone: 'plain' };
  return r.myRead ? { text: 'Read', tone: 'accent' } : { text: 'New', tone: 'outline' };
}

// ── Feed ───────────────────────────────────────────────────────────────────
export const FEED_EDITOR_TOOLS = ['B', 'I', 'H2', 'Link', 'Image', 'List'] as const;
export const POLL_MAX_OPTIONS = 6;
export const postUpsertSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(150),
  kind: z.enum(['BLOG', 'MILESTONE', 'UPDATE', 'POLL']).default('BLOG'),
  bodyHtml: z.string().max(100_000).default(''),
  coverFileId: z.string().optional().nullable(),
  action: z.enum(['draft', 'publish', 'submit']).default('draft'),
  /** POLL only: the choices (2–6 when publishing). Ignored once people have voted. */
  pollOptions: z.array(z.string().trim().max(100)).max(POLL_MAX_OPTIONS).optional(),
  /** POLL only: ISO date-time when voting closes (null = open). */
  pollClosesAt: z.string().datetime({ offset: true }).optional().nullable(),
});
/** Emoji reactions besides Like (❤️ is the existing like). */
export const FEED_REACTIONS = ['CLAP', 'CELEBRATE', 'INSIGHT'] as const;
export type FeedReaction = (typeof FEED_REACTIONS)[number];
export const FEED_REACTION_EMOJI: Record<FeedReaction, string> = { CLAP: '👏', CELEBRATE: '🎉', INSIGHT: '💡' };
export const FEED_REACTION_LABEL: Record<FeedReaction, string> = { CLAP: 'Applaud', CELEBRATE: 'Celebrate', INSIGHT: 'Insightful' };
export const pollVoteSchema = z.object({ optionId: z.string().min(1) });
export type FeedPoll = {
  options: { id: string; label: string; votes: number }[];
  totalVotes: number;
  /** The option I voted for (null = not voted). */
  myVote: string | null;
  closesAt: string | null;
  closed: boolean;
};
export type PostUpsertInput = z.infer<typeof postUpsertSchema>;
export const postCommentSchema = z.object({
  body: z.string().trim().min(1, 'Write a comment').max(2000),
  parentId: z.string().optional().nullable(),
});
export const returnPostSchema = z.object({ note: z.string().trim().min(3, 'Tell the author what to change').max(500) });
export type FeedPost = {
  id: string;
  kind: string;
  status: string;
  title: string;
  bodyHtml: string;
  excerpt: string;
  author: { employeeId: string; name: string; initials: string; meta: string };
  publishedAt: string | null;
  pinned: boolean;
  likeCount: number;
  liked: boolean;
  /** Counts of 👏 🎉 💡 (zero when none). */
  reactions: Record<FeedReaction, number>;
  myReactions: FeedReaction[];
  /** POLL posts only. */
  poll: FeedPoll | null;
  /** WELCOME posts: the new joiner. */
  welcome: { employeeId: string; name: string; designation: string | null; department: string | null } | null;
  /** BIRTHDAY / ANNIVERSARY posts (India): whose day it is; `years` for anniversaries. */
  celebration?: { employeeId: string; name: string; designation: string | null; department: string | null; photoFileId: string | null; years: number | null } | null;
  commentCount: number;
  certificateId: string | null;
  canModerate: boolean;
  isMine: boolean;
};
export type FeedComment = { id: string; parentId: string | null; body: string; authorName: string; initials: string; createdAt: string; canDelete: boolean; deleted: boolean };
export type FeedSidebar = {
  /** This month's Employee of the month (null until HR announces it). */
  eotm: { month: string; name: string; citation: string; certificateId: string | null; photoFileId?: string | null; designation?: string | null } | null;
  /** The most recent earlier award, shown small under "Not announced yet this month". */
  lastEotm: { month: string; name: string } | null;
  /**
   * India: winners before the one in `eotm` (newest first, up to two). India workspaces announce a
   * month's winner early the next month, so `eotm` is the latest award there, not this month's.
   */
  previousEotm?: { month: string; name: string; photoFileId?: string | null }[];
  /** Kudos given since Monday 00:00 IST (calendar week). Always empty in India (no kudos). */
  kudosThisWeek: { id: string; text: string }[];
};
export const FEED_KINDS = ['BLOG', 'MILESTONE', 'UPDATE', 'EOTM', 'KUDOS', 'POLL', 'WELCOME', 'BIRTHDAY', 'ANNIVERSARY'] as const;
export const FEED_KIND_LABEL: Record<(typeof FEED_KINDS)[number], string> = {
  BLOG: 'Blog',
  MILESTONE: 'Milestone',
  UPDATE: 'Update',
  EOTM: 'EOTM',
  KUDOS: 'Kudos',
  POLL: 'Poll',
  WELCOME: 'Welcome',
  BIRTHDAY: 'Birthday',
  ANNIVERSARY: 'Work anniversary',
};
export const feedListQuery = z.object({
  kind: z.enum(FEED_KINDS).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
export type FeedListResponse = {
  items: FeedPostView[];
  total: number;
  page: number;
  pageSize: number;
  canPublish: boolean;
  drafts: number;
  /** India: employees without `feed.publish` can write posts that HR reviews before they go live. */
  canContribute?: boolean;
  /** Publishers: employee posts waiting for review. */
  pendingReview?: number;
  /** Contributors: my posts that are in review or were sent back. */
  myOpen?: number;
};
/** Kinds an employee can write (polls, EOTM and system posts stay with HR). */
export const CONTRIB_KINDS = ['BLOG', 'UPDATE', 'MILESTONE'] as const;
export const contributionSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(150),
  kind: z.enum(CONTRIB_KINDS).default('UPDATE'),
  bodyHtml: z.string().max(100_000).default(''),
  coverFileId: z.string().optional().nullable(),
  /** draft = keep it to myself; submit = send to HR for review. */
  action: z.enum(['draft', 'submit']).default('draft'),
});
export type ContributionInput = z.infer<typeof contributionSchema>;
/** My post's state as the author sees it (RETURNED = sent back by HR with a note). */
export type MyPostState = 'DRAFT' | 'IN_REVIEW' | 'RETURNED' | 'LIVE' | 'ARCHIVED';
export type MyFeedPostRow = {
  id: string;
  title: string;
  kind: string;
  kindLabel: string;
  state: MyPostState;
  excerpt: string;
  reviewNote: string | null;
  reviewer: string | null;
  updatedAt: string;
  submittedAt: string | null;
  publishedAt: string | null;
  likeCount: number;
  commentCount: number;
};
/** A post waiting in HR's review queue. */
export type FeedReviewItem = FeedPostView & { submittedAt: string | null; authorPhotoFileId: string | null; authorDepartment: string | null };
/** A feed post as rendered on the card (FeedPost + presentation fields). */
export type FeedPostView = FeedPost & {
  kindLabel: string;
  coverFileId: string | null;
  editedAt: string | null;
  canEdit: boolean;
  canComment: boolean;
  /** KUDOS posts: badge + recipient for the compact card. */
  kudos: { badge: string; recipient: string; recipientEmployeeId: string } | null;
};
export type FeedDraftRow = { id: string; title: string; kind: string; updatedAt: string; excerpt: string };
export const feedPinSchema = z.object({ pinned: z.boolean() });

/** "Chief Executive Officer" → "CEO", "HR Manager" → "HR"; other designations unchanged. */
export function designationShort(name: string | null | undefined): string {
  const n = (name ?? '').trim();
  if (!n) return 'Employee';
  const chief = /^chief\s+(\w+)\s+officer$/i.exec(n);
  if (chief) return `C${chief[1]![0]!.toUpperCase()}O`;
  if (/^(hr|human resources)\b/i.test(n)) return 'HR';
  return n;
}

/** "@Priya" / "@Priya Sharma" tokens → candidate names (resolved to employees server-side). */
export function mentionTokens(body: string): string[] {
  const out = new Set<string>();
  for (const m of (body ?? '').matchAll(/(^|[\s(])@([A-Za-z][A-Za-z.'-]*(?:\s[A-Z][A-Za-z.'-]*)?)/g)) out.add(m[2]!.trim());
  return [...out];
}

// ── Kudos & EOTM ───────────────────────────────────────────────────────────
export const kudosCreateSchema = z.object({
  recipientEmployeeId: z.string().min(1, 'Pick an employee'),
  badgeId: z.string().min(1, 'Pick a badge'),
  message: z.string().trim().min(10, 'Message needs at least 10 characters').max(500),
});
export type KudosCreateInput = z.infer<typeof kudosCreateSchema>;
export const eotmCreateSchema = z.object({
  employeeId: z.string().min(1, 'Pick an employee'),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  citation: z.string().trim().min(20, 'Citation needs at least 20 characters').max(600),
});
export type EotmCreateInput = z.infer<typeof eotmCreateSchema>;
export type KudosRow = { id: string; employee: string; employeeId: string; badge: string; from: string; message: string; date: string; isEotm: boolean; certificateId: string | null; canRevoke: boolean };
export const KUDOS_TABS = ['all', 'given', 'received'] as const;
export type KudosTab = (typeof KUDOS_TABS)[number];
export const kudosListQuery = z.object({
  tab: z.enum(KUDOS_TABS).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type KudosListResponse = {
  items: KudosRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<KudosTab, number>;
  kpis: { thisMonth: number; topBadge: string | null; topBadgeCount: number; eotm: { name: string; month: string } | null };
};
export const kudosRevokeSchema = z.object({ reason: optStr(300) });
export const badgeUpsertSchema = z.object({
  name: z.string().trim().min(2, 'Name needs at least 2 characters').max(40),
  icon: z.string().trim().max(30).default('star'),
  description: optStr(200),
  active: z.boolean().default(true),
});
export type BadgeUpsertInput = z.infer<typeof badgeUpsertSchema>;
export type BadgeRow = { id: string; name: string; icon: string; description: string | null; system: boolean; active: boolean; uses: number };
export type EmployeeBadge = { badgeId: string; name: string; icon: string; count: number; lastAt: string };
export type EotmRow = {
  id: string;
  month: string;
  monthLabel: string;
  employeeId: string;
  name: string;
  /** Winner's profile / ID-card photo (null when none is uploaded). */
  photoFileId?: string | null;
  designation?: string | null;
  citation: string;
  announcedBy: string;
  announcedAt: string;
  postId: string | null;
  certificateId: string | null;
  certificateStatus: string | null;
  revoked: boolean;
};
export type EotmOptions = { months: { value: string; label: string; taken: boolean }[]; current: EotmRow | null };
export const eotmRevokeSchema = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(300) });
/** Kudos anti-spam: same badge to the same person once per 7 days; 10 kudos per giver per 7 days. */
export const KUDOS_LIMITS = { sameBadgeDays: 7, windowDays: 7, maxPerWindow: 10 } as const;

// ── Certificates ───────────────────────────────────────────────────────────
export type CertificateVerify = { valid: boolean; status: string; holderName: string; title: string; subtitle: string | null; issuedAt: string; issuer: string; code: string; revokedAt: string | null };
export type CertificateRow = { id: string; type: string; title: string; subtitle: string | null; holderName: string; issuedAt: string; status: string; code: string };
export const certificateRevokeSchema = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(300) });

// ── Chat ───────────────────────────────────────────────────────────────────
export const channelCreateSchema = z.object({
  name: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,59}$/, 'Use lowercase letters, numbers and dashes'),
  topic: optStr(200),
  kind: z.enum(['PUBLIC', 'PRIVATE']).default('PUBLIC'),
  memberUserIds: z.array(z.string()).max(500).default([]),
  /** Audience link: members follow the department / project automatically. */
  linkedType: z.enum(['DEPARTMENT', 'PROJECT']).optional().nullable(),
  linkedId: z.string().optional().nullable(),
});
export type ChannelCreateInput = z.infer<typeof channelCreateSchema>;
export const dmCreateSchema = z.object({ userIds: z.array(z.string()).min(1).max(8) });
export const chatAttachmentSchema = z.object({ fileId: z.string(), name: z.string().max(200), mime: z.string().max(100), size: z.number().int().nonnegative() });
export const messageSendSchema = z
  .object({
    channelId: z.string().min(1),
    body: z.string().max(4000).default(''),
    clientMsgId: z.string().min(6).max(64),
    attachments: z.array(chatAttachmentSchema).max(10).default([]),
    replyToId: z.string().optional().nullable(),
  })
  .refine((m) => m.body.trim().length > 0 || m.attachments.length > 0, { message: 'Type a message', path: ['body'] });
export type MessageSendInput = z.infer<typeof messageSendSchema>;
export const messageEditSchema = z.object({ body: z.string().trim().min(1).max(4000) });
export const messagesQuery = z.object({
  beforeSeq: z.coerce.number().int().optional(),
  afterSeq: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const callStartSchema = z.object({ kind: z.enum(['AUDIO', 'VIDEO', 'SCREEN']) });
export type ChatChannelRow = {
  id: string;
  kind: string;
  name: string;
  label: string;
  topic: string | null;
  unread: number;
  muted: boolean;
  canPost: boolean;
  postingNote: string | null;
  memberCount: number;
  lastMessageAt: string | null;
  dmUserId: string | null;
  /** DM: the other person's profile photo (null when none is uploaded). */
  dmPhotoFileId?: string | null;
  /** What the channel is tied to (COMPANY_GENERAL, COMPANY_ANNOUNCEMENTS, DEPARTMENT, PROJECT) — picks its icon. */
  linkedType?: string | null;
  /** Audience-managed membership (department / project / company): mute only, cannot leave. */
  managed: boolean;
  canManage: boolean;
  online: boolean | null;
  lastSeq: number;
  lastReadSeq: number;
  liveCall: { callId: string; kind: string } | null;
  /** Archived channel: history stays readable, nobody can post; channel managers can unarchive. */
  archived: boolean;
  /** May archive / unarchive: channel managers, except on #general and #announcements (never archived). */
  canArchive: boolean;
  /** May start a new call (rings every member): in #general / #announcements only HR/Admin. Joining a live call is always allowed. */
  canStartCall?: boolean;
};
export type ChatAttachment = { fileId: string; name: string; mime: string; size: number };
export type ChatMessageRow = {
  id: string;
  channelId: string;
  seq: number;
  kind: string;
  senderUserId: string | null;
  who: string;
  init: string;
  /** Sender's profile photo (null when none is uploaded). */
  photoFileId?: string | null;
  t: string;
  body: string | null;
  attachments: ChatAttachment[];
  mentions: string[];
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  mine: boolean;
  canEdit: boolean;
  canDelete: boolean;
  replyTo: { id: string; who: string; body: string | null } | null;
};
export type CallJoin = { callId: string; roomName: string; kind: string; provider: 'livekit' | 'local'; url: string | null; token: string | null; recording: boolean; notice: string | null; channelId: string; channelLabel: string; startedAt: string; participants: { userId: string; name: string; initials: string }[]; canRecord: boolean };
export type ChatPerson = { userId: string; employeeId: string | null; name: string; initials: string; title: string | null; online: boolean };
export type ChatChannelsResponse = {
  channels: ChatChannelRow[];
  dms: ChatChannelRow[];
  /** Archived channels I'm a member of (read-only history). */
  archived: ChatChannelRow[];
  canCreate: boolean;
  userId: string;
  /** False until LiveKit is configured: call buttons are off and nobody is rung. */
  callsEnabled: boolean;
};
export type ChatBrowseRow = { id: string; name: string; label: string; topic: string | null; memberCount: number; joined: boolean; kind: string };
export type ChatMessagesPage = { items: ChatMessageRow[]; hasMore: boolean; lastReadSeq: number; lastSeq: number };
export type ChatMemberRow = { userId: string; name: string; initials: string; photoFileId?: string | null; title: string | null; role: string; managed: boolean; online: boolean };
export type ChatSearchHit = { messageId: string; channelId: string; channelLabel: string; seq: number; who: string; t: string; date: string; body: string };
export const channelReadSchema = z.object({ seq: z.number().int().min(0) });
export const channelMeSchema = z.object({ muted: z.boolean() });
export const channelMembersSchema = z.object({ userIds: z.array(z.string()).min(1).max(200) });
export const chatSearchQuery = z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(100), channelId: z.string().optional() });
export const callRecordingSchema = z.object({ on: z.boolean() });
export const CHAT_EDIT_WINDOW_MIN = 15;
export const CALLS_NEED_LIVEKIT = 'Calls need LiveKit configured';
export const CALLS_NOT_SET_UP = 'Calls are not set up yet. Ask your admin to configure LiveKit.';

// ── Helpdesk ───────────────────────────────────────────────────────────────
export const HELPDESK_PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export const HELPDESK_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED', 'CANCELLED'] as const;
export type HelpdeskTicketStatus = (typeof HELPDESK_STATUSES)[number];
export const ticketCreateSchema = z.object({
  categoryId: z.string().min(1, 'Pick a category'),
  priority: z.enum(HELPDESK_PRIORITIES).default('MEDIUM'),
  subject: z.string().trim().min(5, 'Subject needs at least 5 characters').max(150),
  description: z.string().trim().min(10, 'Describe the issue (at least 10 characters)').max(5000),
  attachmentFileIds: z.array(z.string()).max(5).default([]),
});
export type TicketCreateInput = z.infer<typeof ticketCreateSchema>;
export const ticketUpdateSchema = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'WAITING']).optional(),
  priority: z.enum(HELPDESK_PRIORITIES).optional(),
  assigneeEmployeeId: z.string().nullable().optional(),
  categoryId: z.string().optional(),
});
export const ticketCommentSchema = z.object({
  body: z.string().trim().min(1, 'Write a reply').max(5000),
  visibility: z.enum(['PUBLIC', 'INTERNAL']).default('PUBLIC'),
  fileIds: z.array(z.string()).max(5).default([]),
});
export const ticketResolveSchema = z.object({ note: z.string().trim().min(3, 'Add a resolution note').max(2000) });
export const ticketCsatSchema = z.object({ score: z.number().int().min(1).max(5), comment: optStr(500) });
export const ticketListQuery = z.object({
  tab: z.enum(['mine', 'assigned', 'all', 'escalations']).default('mine'),
  status: z.string().optional(),
  categoryId: z.string().optional(),
  priority: z.string().optional(),
  sla: z.string().optional(),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type TicketRow = { id: string; code: string; subject: string; category: string; priority: string; assignee: string; status: string; slaState: string; slaLabel: string; updatedAt: string; restricted: boolean; requester: string; escalationLevel: number; unassigned: boolean };
export type TicketTab = z.infer<typeof ticketListQuery>['tab'];
export type TicketListResponse = { items: TicketRow[]; total: number; page: number; pageSize: number; counts: Record<TicketTab, number> };
export const HELPDESK_STATUS_LABEL: Record<HelpdeskTicketStatus, string> = { OPEN: 'Open', IN_PROGRESS: 'In progress', WAITING: 'Waiting', RESOLVED: 'Resolved', CLOSED: 'Closed', CANCELLED: 'Cancelled' };
export const HELPDESK_PRIORITY_LABEL: Record<(typeof HELPDESK_PRIORITIES)[number], string> = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };
export const SLA_STATE_LABEL: Record<string, string> = { ON_TRACK: 'On track', AT_RISK: 'At risk', BREACHED: 'Breached', MET: 'Met' };
export type TicketFile = { fileId: string; name: string; size: number; mime: string };
export type TicketCommentRow = { id: string; kind: string; visibility: 'PUBLIC' | 'INTERNAL'; body: string; authorName: string; initials: string; createdAt: string; mine: boolean; files: TicketFile[] };
export type TicketDetail = {
  id: string;
  code: string;
  subject: string;
  description: string;
  status: HelpdeskTicketStatus;
  priority: (typeof HELPDESK_PRIORITIES)[number];
  categoryId: string;
  category: string;
  groupId: string;
  group: string;
  restricted: boolean;
  requester: { employeeId: string; name: string; initials: string };
  assigneeEmployeeId: string | null;
  assignee: string;
  createdAt: string;
  updatedAt: string;
  firstResponseDueAt: string;
  resolutionDueAt: string;
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  pausedMins: number;
  paused: boolean;
  slaState: string;
  slaLabel: string;
  elapsedMins: number;
  resolutionMins: number;
  escalationLevel: number;
  escalatedTo: string[];
  resolutionNote: string | null;
  csat: number | null;
  reopenCount: number;
  attachments: TicketFile[];
  /** null when the viewer only sees the header (restricted ticket, escalation target). */
  comments: TicketCommentRow[] | null;
  headerOnly: boolean;
  can: { work: boolean; comment: boolean; internal: boolean; resolve: boolean; reopen: boolean; cancel: boolean; close: boolean; escalate: boolean; csat: boolean };
  assignees: { value: string; label: string }[];
};
export type HelpdeskMeta = {
  categories: { value: string; label: string; group: string; restricted: boolean }[];
  canWork: boolean;
  canAdmin: boolean;
  sla: { priority: string; firstResponseMins: number; resolutionMins: number }[];
};
export type HelpdeskSettings = {
  groups: { id: string; name: string; leadEmployeeId: string | null; lead: string | null; memberEmployeeIds: string[]; members: string[]; active: boolean; roundRobin: boolean; openTickets: number }[];
  categories: { id: string; name: string; groupId: string; group: string; restricted: boolean; active: boolean; sortOrder: number; openTickets: number }[];
  sla: { priority: string; firstResponseMins: number; resolutionMins: number }[];
  autoCloseDays: number;
};
export const supportGroupSchema = z.object({
  name: z.string().trim().min(2, 'Name needs at least 2 characters').max(60),
  leadEmployeeId: z.string().nullable().optional(),
  memberEmployeeIds: z.array(z.string()).max(50).default([]),
  active: z.boolean().default(true),
  /** Auto-assign new tickets to the member with the fewest open tickets. */
  roundRobin: z.boolean().default(false),
});
export type SupportGroupInput = z.infer<typeof supportGroupSchema>;
export const ticketCategorySchema = z.object({
  name: z.string().trim().min(2, 'Name needs at least 2 characters').max(60),
  groupId: z.string().min(1, 'Pick a support group'),
  restricted: z.boolean().default(false),
  active: z.boolean().default(true),
});
export type TicketCategoryInput = z.infer<typeof ticketCategorySchema>;
export const slaPolicySchema = z.object({
  firstResponseMins: z.number().int().min(15).max(10_080),
  resolutionMins: z.number().int().min(30).max(43_200),
});
export const ticketEscalateSchema = z.object({ note: optStr(500) });
/** Default SLA (business minutes; Mon–Fri 09:30–18:30 IST): High 8 h, Medium 24 h, Low 72 h to resolve. */
export const DEFAULT_SLA: Record<(typeof HELPDESK_PRIORITIES)[number], { firstResponseMins: number; resolutionMins: number }> = {
  HIGH: { firstResponseMins: 60, resolutionMins: 480 },
  MEDIUM: { firstResponseMins: 240, resolutionMins: 1440 },
  LOW: { firstResponseMins: 480, resolutionMins: 4320 },
};
/** "1 h 20 m" / "45 m" / "2 d 3 h" (business-hour durations: 1 d = 9 h). */
export function formatBizMinutes(mins: number): string {
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m} m`;
  if (m < 540) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} m` : ''}`;
  const d = Math.floor(m / 540);
  const h = Math.floor((m % 540) / 60);
  return `${d} d${h ? ` ${h} h` : ''}`;
}

// ── Learning ───────────────────────────────────────────────────────────────
export const courseCreateSchema = z.object({
  title: z.string().trim().min(3).max(150),
  description: optStr(2000),
  category: z.enum(['REQUIRED', 'OPTIONAL', 'ONBOARDING']).default('REQUIRED'),
  certificateOnCompletion: z.boolean().default(true),
  videoFileId: z.string().optional().nullable(),
  lessonTitle: optStr(150),
  durationMin: z.number().int().min(1).max(600).default(10),
  assignTo: wpAudienceRuleSchema.extend({ type: z.enum([...WP_AUDIENCE_TYPES, 'NEW_JOINERS']) }).optional().nullable(),
  dueInDays: z.number().int().min(1).max(365).optional().nullable(),
  publish: z.boolean().default(true),
});
export type CourseCreateInput = z.infer<typeof courseCreateSchema>;
export const lessonCreateSchema = z.object({
  title: z.string().trim().min(2).max(150),
  type: z.enum(['VIDEO', 'DOCUMENT']).default('VIDEO'),
  fileId: z.string().optional().nullable(),
  durationMin: z.number().int().min(1).max(600).default(5),
  content: optStr(5000),
});
export const courseAssignmentSchema = z.object({
  audienceType: z.enum([...WP_AUDIENCE_TYPES, 'NEW_JOINERS']),
  refId: z.string().optional().nullable(),
  label: z.string().optional().nullable(),
  required: z.boolean().default(true),
  dueInDays: z.number().int().min(1).max(365).optional().nullable(),
});
export const lessonProgressSchema = z.object({ positionSec: z.number().min(0), playbackRate: z.number().min(0.5).max(2).default(1) });
export const courseUpdateSchema = z.object({
  title: z.string().trim().min(3).max(150).optional(),
  description: optStr(2000),
  category: z.enum(['REQUIRED', 'OPTIONAL', 'ONBOARDING']).optional(),
  certificateOnCompletion: z.boolean().optional(),
});
export const lessonUpdateSchema = z.object({ title: z.string().trim().min(2).max(150).optional(), content: optStr(5000), durationMin: z.number().int().min(1).max(600).optional() });
export const lessonReorderSchema = z.object({ lessonIds: z.array(z.string()).min(1).max(200) });
export const lmsListQuery = z.object({ tab: z.enum(['my', 'catalogue', 'certificates']).default('my') });
export type CourseTile = {
  courseId: string;
  enrollmentId: string | null;
  kicker: string;
  title: string;
  status: string;
  statusLine: string;
  cta: 'Start' | 'Continue' | 'Download certificate' | 'Review' | 'Enroll';
  lessonsDone: number;
  lessonsTotal: number;
  progressPct: number;
  dueLabel: string | null;
  overdue: boolean;
  certificateId: string | null;
  category: string;
  required: boolean;
  media: string;
  description: string | null;
};
export type LmsTilesResponse = { items: CourseTile[]; counts: { my: number; catalogue: number; certificates: number }; canManage: boolean };
export type LessonRow = { id: string; order: number; title: string; type: 'VIDEO' | 'DOCUMENT'; fileId: string | null; durationSec: number; durationLabel: string; content: string | null; done: boolean; positionSec: number; watchedPct: number };
export type CourseAssignmentRow = { id: string; audienceType: string; label: string; required: boolean; dueInDays: number | null; enrolled: number };
export type CourseDetail = {
  id: string;
  title: string;
  description: string | null;
  category: string;
  kicker: string;
  status: string;
  certificateOnCompletion: boolean;
  durationLabel: string;
  lessons: LessonRow[];
  enrollment: { id: string; status: string; progressPct: number; lessonsDone: number; dueLabel: string | null; overdue: boolean; certificateId: string | null; completedAt: string | null; required: boolean } | null;
  nextLessonId: string | null;
  canManage: boolean;
  canEnroll: boolean;
  assignments: CourseAssignmentRow[];
};
export type LessonProgressResult = { lessonId: string; done: boolean; watchedPct: number; progressPct: number; lessonsDone: number; courseCompleted: boolean; certificateId: string | null };
export type ManageCourseRow = { id: string; title: string; category: string; categoryLabel: string; lessons: number; durationLabel: string; assignedTo: string; enrolled: number; completedPct: number; overdue: number; status: string };
export type CourseReportRow = { enrollmentId: string; employeeId: string; name: string; initials: string; department: string | null; status: string; progressPct: number; lessonsDone: number; lessonsTotal: number; dueLabel: string | null; overdue: boolean; completedAt: string | null; required: boolean; source: string };
export const WP_COURSE_CATEGORY_LABEL: Record<'REQUIRED' | 'OPTIONAL' | 'ONBOARDING', string> = { REQUIRED: 'Required', OPTIONAL: 'Optional', ONBOARDING: 'Onboarding' };
/** "40 min" / "1h 10m" / "2h" */
export function courseDurationLabel(totalSec: number): string {
  const mins = Math.max(1, Math.round(totalSec / 60));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// ── Rooms & visitors ───────────────────────────────────────────────────────
export const bookingCreateSchema = z.object({
  roomId: z.string().min(1, 'Pick a room'),
  date: dateStr,
  from: timeStr,
  to: timeStr,
  purpose: z.string().trim().min(2, 'Purpose is required').max(120),
  attendeeEmployeeIds: z.array(z.string()).max(50).default([]),
});
export type BookingCreateInput = z.infer<typeof bookingCreateSchema>;
export const bookingUpdateSchema = z.object({ date: dateStr, from: timeStr, to: timeStr });
export const wpCancelSchema = z.object({ reason: optStr(300) });
export const roomUpsertSchema = z.object({
  name: z.string().trim().min(2).max(60),
  capacity: z.number().int().min(1).max(500).default(4),
  amenities: z.array(z.string()).default([]),
  branchId: z.string().optional().nullable(),
  active: z.boolean().default(true),
});
export const visitorCreateSchema = z.object({
  name: z.string().trim().min(2, 'Visitor name is required').max(100),
  company: optStr(100),
  hostEmployeeId: z.string().optional().nullable(),
  date: dateStr,
  expectedTime: timeStr.default('10:00'),
  phone: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v ? v.replace(/[\s-]/g, '') : null))
    .refine((v) => !v || /^(\+91)?[6-9]\d{9}$/.test(v), 'Enter a valid Indian mobile number'),
  email: z.string().trim().email().optional().nullable().or(z.literal('').transform(() => null)),
  purpose: z.string().trim().min(2).max(160).default('Visit'),
  sendVia: z.enum(['WHATSAPP', 'EMAIL', 'BOTH']).default('WHATSAPP'),
  /** Front desk walk-in: register and check in at once. */
  walkIn: z.boolean().default(false),
});
export type VisitorCreateInput = z.infer<typeof visitorCreateSchema>;
export const visitorLookupSchema = z.object({ code: z.string().trim().min(4).max(400) });
export type FacilityRow = {
  id: string;
  kind: 'booking' | 'visitor';
  name: string;
  date: string;
  dateKey: string;
  time: string;
  host: string;
  hostEmployeeId: string;
  purpose: string;
  status: string;
  statusLabel: string;
  tone: 'accent' | 'outline' | 'neutral';
  canCancel: boolean;
  canEdit: boolean;
  canCheckIn: boolean;
  canCheckOut: boolean;
  canResend: boolean;
  passLink?: string | null;
  waLink?: string | null;
  shortCode?: string | null;
  roomId?: string | null;
  from?: string | null;
  to?: string | null;
  company?: string | null;
};
export const facilityListQuery = z.object({
  tab: z.enum(['bookings', 'visitors']).default('bookings'),
  scope: z.enum(['mine', 'all']).default('all'),
  date: dateStr.optional(),
  roomId: z.string().optional(),
  upcoming: z.coerce.boolean().default(false),
});
export type FacilityListResponse = { items: FacilityRow[]; counts: { bookings: number; visitors: number }; canManage: boolean };
export type RoomRow = { id: string; name: string; capacity: number; amenities: string[]; branchId: string | null; branch: string | null; active: boolean; openFrom: string; openTo: string; maxBookingMins: number; upcoming: number };
export type RoomBusy = { bookingId: string; from: string; to: string; host: string; purpose: string; mine: boolean };
export type RoomAvailability = { date: string; rooms: { id: string; name: string; capacity: number; openFrom: string; openTo: string; busy: RoomBusy[] }[] };
export const availabilityQuery = z.object({ date: dateStr });
export const bookingCheckQuery = z.object({ roomId: z.string().min(1), date: dateStr, from: timeStr, to: timeStr, excludeId: z.string().optional() });
export type BookingCheck = { ok: boolean; message: string | null };
export type VisitorPassResult = { row: FacilityRow; passUrl: string; waLink: string | null; delivered: string[]; toast: string };
export type FrontDeskCard = { id: string; name: string; company: string | null; host: string; date: string; expectedTime: string; status: string; statusLabel: string; checkedInAt: string | null; checkedOutAt: string | null; shortCode: string; validNow: boolean; reason: string | null };
export const VISITOR_STATUS_LABEL: Record<string, string> = { REGISTERED: 'Registered', PASS_SENT: 'E-pass sent', CHECKED_IN: 'Checked in', CHECKED_OUT: 'Checked out', NO_SHOW: 'No show', CANCELLED: 'Cancelled' };
export const BOOKING_STATUS_LABEL: Record<string, string> = { BOOKED: 'Booked', CANCELLED: 'Cancelled', COMPLETED: 'Completed' };

// ── Policies ───────────────────────────────────────────────────────────────
export const WP_POLICY_CATEGORIES = ['HANDBOOK', 'HR', 'LEAVE_ATTENDANCE', 'IT_SECURITY', 'POSH', 'HOLIDAY_LIST', 'COMPLIANCE', 'OTHER'] as const;
export const policyCreateSchema = z.object({
  title: z.string().trim().min(3).max(150),
  fileId: z.string().min(1, 'Attach the policy PDF'),
  requiresAck: z.boolean().default(true),
  category: z.enum(WP_POLICY_CATEGORIES).default('HR'),
  ackDueDays: z.number().int().min(1).max(90).default(7),
  effectiveFrom: dateStr.optional().nullable(),
  changeSummary: optStr(1000),
  /** Who must read / acknowledge it (same rules as notices). Empty = everyone. */
  audiences: z.array(wpAudienceRuleSchema).max(20).default([]),
});
export type PolicyCreateInput = z.infer<typeof policyCreateSchema>;
export const policyVersionSchema = z.object({
  fileId: z.string().min(1, 'Attach the policy PDF'),
  effectiveFrom: dateStr.optional().nullable(),
  changeSummary: optStr(1000),
  requiresReack: z.boolean().default(true),
  /** Omit to keep the current audience; [] = everyone. */
  audiences: z.array(wpAudienceRuleSchema).max(20).optional(),
});
/** Change who a policy applies to without publishing a new version. */
export const policyAudienceSchema = z.object({ audiences: z.array(wpAudienceRuleSchema).max(20) });
/** POST /policies/versions/:id/open — the server notes the first open; the ack must wait minReadSeconds from it. */
export type PolicyOpenResult = { openedAt: string | null; minReadSeconds: number; remainingSeconds: number };
export const policyAckSchema = z.object({ versionId: z.string().min(1), readSeconds: z.number().int().min(0).max(86_400).default(0) });
export type PolicyRow = { id: string; title: string; category: string; updated: string; requiresAck: boolean; myState: 'ACKNOWLEDGED' | 'PENDING' | 'NA'; acknowledgedAt: string | null; versionId: string | null; version: number; fileId: string | null; compliance: string | null; isHolidayList: boolean; dueAt: string | null; overdue: boolean; status: string };
export const WP_POLICY_CATEGORY_LABEL: Record<(typeof WP_POLICY_CATEGORIES)[number], string> = {
  HANDBOOK: 'Handbook',
  HR: 'HR policy',
  LEAVE_ATTENDANCE: 'Leave & attendance',
  IT_SECURITY: 'IT & security',
  POSH: 'POSH',
  HOLIDAY_LIST: 'Holiday list',
  COMPLIANCE: 'Compliance',
  OTHER: 'Other',
};
export const policyListQuery = z.object({ tab: z.enum(['all', 'pending', 'archived']).default('all') });
/** complianceScope: 'all' = HR (whole organisation), 'team' = a manager (their direct + indirect reports), null = no compliance view. */
export type PolicyListResponse = { items: PolicyRow[]; counts: { all: number; pending: number; archived: number }; canManage: boolean; complianceScope: 'all' | 'team' | null };
export type PolicyVersionRow = { id: string; version: number; effectiveFrom: string; changeSummary: string | null; fileId: string | null; publishedAt: string | null; publishedBy: string | null; isCurrent: boolean; requiresReack: boolean };
export type PolicyDetail = PolicyRow & { versions: PolicyVersionRow[]; minReadSeconds: number; ackDueDays: number; changeSummary: string | null; effectiveFrom: string | null; audiences: WpAudienceRule[]; audienceLabel: string };
export type PolicyComplianceRow = { id: string; title: string; category: string; version: number; required: number; acknowledged: number; pending: number; overdue: number; pct: number };
export type PolicyCompliancePerson = { employeeId: string; name: string; initials: string; department: string | null; dueAt: string; acknowledgedAt: string | null; overdue: boolean; lastRemindedAt: string | null };
export const policyComplianceQuery = z.object({ state: z.enum(['pending', 'done', 'overdue', 'all']).default('pending') });
export const wpHolidaysQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
export type WpHolidayRow = { id: string; date: string; day: string; name: string; type: string; typeLabel: string; location: string; past: boolean };
export type WpHolidayList = { year: number; items: WpHolidayRow[]; years: number[] };
/** Reader gating: the Acknowledge checkbox unlocks after max(10 s, pages × 3 s). */
export function minReadSecondsFor(pages: number | null | undefined): number {
  return Math.max(10, Math.round((pages ?? 0) * 3));
}

// ── Wellness ───────────────────────────────────────────────────────────────
export const GAME_KEYS = ['queens', 'sudoku6', 'wordladder'] as const;
export type GameKey = (typeof GAME_KEYS)[number];
export const gameCompleteSchema = z.object({
  startToken: z.string().min(8),
  solution: z.unknown(),
  /** Ignored: hints are counted server-side by POST /wellness/:game/hint. Kept for older clients. */
  hintsUsed: z.number().int().min(0).max(2).default(0),
  moves: z.number().int().min(0).max(10_000).optional(),
  revealed: z.boolean().default(false),
});
/** Ask the server for one hint. `state` is the board as the player has it now (queens: 0/1/2 cells; sudoku: digits; ladder: words). */
export const gameHintSchema = z.object({
  startToken: z.string().min(8),
  state: z.unknown(),
  selected: z.tuple([z.number().int().min(0).max(9), z.number().int().min(0).max(9)]).optional(),
});
/** One server-computed hint. queens: put a queen at row/col; sudoku: value at row/col; ladder: keep `keep` words then add `word`. */
export type GameHint =
  | { game: 'queens'; row: number; col: number; hintsUsed: number }
  | { game: 'sudoku6'; row: number; col: number; value: number; hintsUsed: number }
  | { game: 'wordladder'; keep: number; word: string; hintsUsed: number };
/** The puzzle the player sees: no solution / example path (those stay on the server until the game is finished). */
export type QueensBoardView = Omit<QueensPuzzle, 'solution'>;
export type SudokuBoardView = Omit<SudokuPuzzle, 'solution'>;
export type LadderBoardView = Omit<LadderPuzzle, 'example'>;
/** The answer, sent only once the game is finished (solved or revealed). */
export type GameAnswer = { queens?: number[]; sudoku?: number[][]; ladder?: string[] };
export const GAME_INFO: Record<GameKey, { title: string; kicker: string; sub: string }> = {
  queens: { title: 'Queens', kicker: 'Daily · 3 min', sub: 'Place one queen per row, column and colour region.' },
  sudoku6: { title: 'Mini Sudoku', kicker: 'Daily · 5 min', sub: 'A 6×6 grid.' },
  wordladder: { title: 'Word ladder', kicker: 'Daily · 2 min', sub: 'Change one letter at a time.' },
};
export type WellnessTile = { key: GameKey | 'leaderboard'; kicker: string; title: string; sub: string; cta: string; state: 'NEW' | 'STARTED' | 'SOLVED' | 'REVEALED' | 'BOARD'; points: number | null; elapsedSec: number | null };
export type WellnessToday = { date: string; dateLabel: string; nextUnlockLabel: string; tiles: WellnessTile[]; streak: number; weekPoints: number };
export type GameResult = { points: number; elapsedSec: number; hintsUsed: number; revealed: boolean; moves: number | null; rank: number; players: number };
export type GameStart = {
  game: GameKey;
  puzzleDate: string;
  startToken: string;
  startedAt: string;
  serverNow: string;
  queens?: QueensBoardView;
  sudoku?: SudokuBoardView;
  ladder?: LadderBoardView;
  /** Hints already taken in this session (server count). */
  hintsUsed: number;
  result: GameResult | null;
  /** Only once `result` is set. */
  answer: GameAnswer | null;
};
export const leaderboardQuery = z.object({ week: z.enum(['current', 'last']).default('current') });
export type LeaderboardTeamRow = { departmentId: string; department: string; players: number; headcount: number; points: number; scorePerMember: number; rank: number | null; mine: boolean };
export type LeaderboardPersonRow = { rank: number; employeeId: string; name: string; initials: string; department: string | null; points: number; games: number; mine: boolean };
export type LeaderboardResponse = { week: 'current' | 'last'; weekStart: string; weekEnd: string; label: string; teams: LeaderboardTeamRow[]; people: LeaderboardPersonRow[]; leader: string | null };
/** "2:14" */
export function formatGameClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** Reveal unlocks after 10 minutes of play. */
export const GAME_REVEAL_AFTER_SEC = 600;
export const GAME_MAX_HINTS = 2;

// ── CCTV ───────────────────────────────────────────────────────────────────
export const cameraUpsertSchema = z.object({
  name: z.string().trim().min(2).max(60),
  location: z.string().trim().min(2).max(80),
  branchId: z.string().optional().nullable(),
  rtspUrl: z.string().trim().regex(/^rtsps?:\/\//, 'RTSP URL must start with rtsp://').optional().nullable(),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
});
export const cameraUpdateSchema = cameraUpsertSchema.partial();
export type CameraRow = { id: string; name: string; location: string; status: string; lastSeen: string | null; enabled: boolean; rtspMasked: string | null; hlsUrl: string | null; sortOrder: number; kicker: string; meta: string; live: boolean };
export type CctvListResponse = { items: CameraRow[]; locations: string[]; mode: 'gateway' | 'stub'; canManage: boolean; gatewayDown: boolean };
export type CctvView = { sessionId: string; hlsUrl: string | null; mode: 'gateway' | 'stub'; expiresAt: string };
export type CctvSessionRow = { id: string; camera: string; user: string; startedAt: string; endedAt: string | null; minutes: number };

// ═════════════════════════════════════════════════════════════════════════
// Wellness puzzle generators (pure, deterministic; identical on web and API)
// ═════════════════════════════════════════════════════════════════════════

/** cyrb128 string hash → four 32-bit seeds. */
function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703,
    h2 = 3144134277,
    h3 = 1013904242,
    h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** sfc32 PRNG seeded from a string; returns floats in [0,1). */
export function seededRng(seed: string): () => number {
  let [a, b, c, d] = cyrb128(seed);
  return () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export const puzzleSeed = (tenantId: string, game: GameKey, date: string, attempt = 0) => `${tenantId}:${game}:${date}:${attempt}`;

// ── Queens ────────────────────────────────────────────────────────────────
export type QueensPuzzle = { n: number; regions: number[][]; solution: number[] /* col per row */; unique: boolean };

/** Counts solutions (stops at `limit`): one queen per row, column and region; no two touching. */
export function countQueensSolutions(regions: number[][], limit = 2): number {
  const n = regions.length;
  const cols = new Array<boolean>(n).fill(false);
  const regs = new Array<boolean>(n).fill(false);
  let count = 0;
  const place: number[] = [];
  const rec = (r: number) => {
    if (count >= limit) return;
    if (r === n) {
      count++;
      return;
    }
    for (let c = 0; c < n; c++) {
      const g = regions[r]![c]!;
      if (cols[c] || regs[g]) continue;
      if (r > 0 && Math.abs(place[r - 1]! - c) <= 1) continue;
      cols[c] = regs[g] = true;
      place[r] = c;
      rec(r + 1);
      cols[c] = regs[g] = false;
    }
  };
  rec(0);
  return count;
}

export function validateQueens(regions: number[][], cols: unknown): boolean {
  const n = regions.length;
  if (!Array.isArray(cols) || cols.length !== n) return false;
  const usedC = new Set<number>();
  const usedR = new Set<number>();
  for (let r = 0; r < n; r++) {
    const c = cols[r];
    if (typeof c !== 'number' || !Number.isInteger(c) || c < 0 || c >= n) return false;
    if (usedC.has(c)) return false;
    const g = regions[r]![c]!;
    if (usedR.has(g)) return false;
    if (r > 0 && Math.abs((cols[r - 1] as number) - c) <= 1) return false;
    usedC.add(c);
    usedR.add(g);
  }
  return true;
}

function generateQueensAttempt(rnd: () => number, n: number): QueensPuzzle | null {
  // 1. Place queens: one per row/col, no touching (seeded backtracking).
  const sol: number[] = [];
  const used = new Array<boolean>(n).fill(false);
  const rec = (r: number): boolean => {
    if (r === n) return true;
    for (const c of shuffle([...Array(n).keys()], rnd)) {
      if (used[c] || (r > 0 && Math.abs(sol[r - 1]! - c) <= 1)) continue;
      used[c] = true;
      sol[r] = c;
      if (rec(r + 1)) return true;
      used[c] = false;
    }
    return false;
  };
  if (!rec(0)) return null;
  // 2. Grow regions from each queen, always extending one of the smallest regions.
  const reg: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(-1));
  const sizes = new Array<number>(n).fill(1);
  sol.forEach((c, r) => (reg[r]![c] = r));
  let filled = n;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  while (filled < n * n) {
    const order = [...Array(n).keys()].sort((a, b) => sizes[a]! - sizes[b]! || rnd() - 0.5);
    let grew = false;
    for (const g of order) {
      const frontier: [number, number][] = [];
      for (let r = 0; r < n; r++)
        for (let c = 0; c < n; c++)
          if (reg[r]![c] === g)
            for (const [dr, dc] of dirs) {
              const rr = r + dr!,
                cc = c + dc!;
              if (rr >= 0 && rr < n && cc >= 0 && cc < n && reg[rr]![cc] === -1) frontier.push([rr, cc]);
            }
      if (!frontier.length) continue;
      const [rr, cc] = frontier[Math.floor(rnd() * frontier.length)]!;
      reg[rr]![cc] = g;
      sizes[g]!++;
      filled++;
      grew = true;
      if (rnd() < 0.55) break; // bias towards growing the smallest region
    }
    if (!grew) return null;
  }
  // 3. Refine: while another solution exists, move one of its queen cells into a neighbouring
  //    region (keeping every region contiguous). The planted solution always stays valid.
  for (let iter = 0; iter < 400; iter++) {
    const other = findOtherQueens(reg, sol);
    if (!other) return { n, regions: reg, solution: sol, unique: true };
    const rows = shuffle([...Array(n).keys()].filter((r) => other[r] !== sol[r]), rnd);
    let moved = false;
    for (const r of rows) {
      const c = other[r]!;
      const from = reg[r]![c]!;
      const nbRegions = shuffle(
        dirs
          .map(([dr, dc]) => [r + dr!, c + dc!] as const)
          .filter(([rr, cc]) => rr >= 0 && rr < n && cc >= 0 && cc < n && reg[rr]![cc] !== from)
          .map(([rr, cc]) => reg[rr]![cc]!),
        rnd,
      );
      for (const to of nbRegions) {
        reg[r]![c] = to;
        if (regionConnected(reg, from)) {
          moved = true;
          break;
        }
        reg[r]![c] = from;
      }
      if (moved) break;
    }
    if (!moved) break;
  }
  return { n, regions: reg, solution: sol, unique: countQueensSolutions(reg, 2) === 1 };
}

function findOtherQueens(regions: number[][], planted: number[]): number[] | null {
  const n = regions.length;
  const cols = new Array<boolean>(n).fill(false);
  const regs = new Array<boolean>(n).fill(false);
  const place: number[] = [];
  let found: number[] | null = null;
  const rec = (r: number) => {
    if (found) return;
    if (r === n) {
      if (place.some((c, i) => c !== planted[i])) found = place.slice();
      return;
    }
    for (let c = 0; c < n && !found; c++) {
      const g = regions[r]![c]!;
      if (cols[c] || regs[g] || (r > 0 && Math.abs(place[r - 1]! - c) <= 1)) continue;
      cols[c] = regs[g] = true;
      place[r] = c;
      rec(r + 1);
      cols[c] = regs[g] = false;
    }
  };
  rec(0);
  return found;
}

function regionConnected(regions: number[][], g: number): boolean {
  const n = regions.length;
  const cells: [number, number][] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (regions[r]![c] === g) cells.push([r, c]);
  if (!cells.length) return false;
  const seen = new Set<number>([cells[0]![0] * n + cells[0]![1]]);
  const q = [cells[0]!];
  while (q.length) {
    const [r, c] = q.shift()!;
    for (const [dr, dc] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const rr = r + dr!,
        cc = c + dc!;
      if (rr >= 0 && rr < n && cc >= 0 && cc < n && regions[rr]![cc] === g && !seen.has(rr * n + cc)) {
        seen.add(rr * n + cc);
        q.push([rr, cc]);
      }
    }
  }
  return seen.size === cells.length;
}

/** Daily Queens board. Tries up to 60 seeded attempts for a unique solution. */
export function generateQueens(tenantId: string, date: string, n = 7): QueensPuzzle {
  let fallback: QueensPuzzle | null = null;
  for (let attempt = 0; attempt < 60; attempt++) {
    const p = generateQueensAttempt(seededRng(puzzleSeed(tenantId, 'queens', date, attempt)), n);
    if (!p) continue;
    if (p.unique) return p;
    fallback ??= p;
  }
  return fallback!;
}

// ── Mini Sudoku 6×6 (boxes 2 rows × 3 cols) ────────────────────────────────
export type SudokuPuzzle = { size: 6; givens: number[][] /* 0 = empty */; solution: number[][] };

function sudokuCandidates(g: number[][], r: number, c: number): number[] {
  const used = new Set<number>();
  for (let i = 0; i < 6; i++) {
    used.add(g[r]![i]!);
    used.add(g[i]![c]!);
  }
  const br = Math.floor(r / 2) * 2,
    bc = Math.floor(c / 3) * 3;
  for (let i = br; i < br + 2; i++) for (let j = bc; j < bc + 3; j++) used.add(g[i]![j]!);
  return [1, 2, 3, 4, 5, 6].filter((d) => !used.has(d));
}

export function countSudokuSolutions(grid: number[][], limit = 2): number {
  const g = grid.map((r) => r.slice());
  let count = 0;
  const rec = (): void => {
    if (count >= limit) return;
    let best: [number, number, number[]] | null = null;
    for (let r = 0; r < 6; r++)
      for (let c = 0; c < 6; c++)
        if (!g[r]![c]) {
          const cand = sudokuCandidates(g, r, c);
          if (!best || cand.length < best[2].length) best = [r, c, cand];
        }
    if (!best) {
      count++;
      return;
    }
    const [r, c, cand] = best;
    for (const d of cand) {
      g[r]![c] = d;
      rec();
      g[r]![c] = 0;
      if (count >= limit) return;
    }
  };
  rec();
  return count;
}

export function validateSudoku(givens: number[][], sol: unknown): boolean {
  if (!Array.isArray(sol) || sol.length !== 6) return false;
  for (let r = 0; r < 6; r++) {
    const row = sol[r];
    if (!Array.isArray(row) || row.length !== 6) return false;
    for (let c = 0; c < 6; c++) {
      const v = row[c];
      if (typeof v !== 'number' || v < 1 || v > 6) return false;
      if (givens[r]![c] && givens[r]![c] !== v) return false;
    }
  }
  const g = sol as number[][];
  for (let i = 0; i < 6; i++) {
    const row = new Set(g[i]);
    const col = new Set(g.map((r) => r[i]));
    if (row.size !== 6 || col.size !== 6) return false;
  }
  for (let br = 0; br < 6; br += 2)
    for (let bc = 0; bc < 6; bc += 3) {
      const s = new Set<number>();
      for (let i = br; i < br + 2; i++) for (let j = bc; j < bc + 3; j++) s.add(g[i]![j]!);
      if (s.size !== 6) return false;
    }
  return true;
}

export function generateSudoku(tenantId: string, date: string): SudokuPuzzle {
  const rnd = seededRng(puzzleSeed(tenantId, 'sudoku6', date));
  const g: number[][] = Array.from({ length: 6 }, () => new Array<number>(6).fill(0));
  const fill = (i: number): boolean => {
    if (i === 36) return true;
    const r = Math.floor(i / 6),
      c = i % 6;
    for (const d of shuffle(sudokuCandidates(g, r, c), rnd)) {
      g[r]![c] = d;
      if (fill(i + 1)) return true;
      g[r]![c] = 0;
    }
    return false;
  };
  fill(0);
  const solution = g.map((r) => r.slice());
  const givens = g.map((r) => r.slice());
  let count = 36;
  for (const i of shuffle([...Array(36).keys()], rnd)) {
    if (count <= 14) break;
    const r = Math.floor(i / 6),
      c = i % 6;
    const keep = givens[r]![c]!;
    givens[r]![c] = 0;
    if (countSudokuSolutions(givens, 2) !== 1) givens[r]![c] = keep;
    else count--;
  }
  return { size: 6, givens, solution };
}

// ── Word ladder ───────────────────────────────────────────────────────────
const WORDS_RAW = `able acid aged also area army away baby back bake ball band bank bare bark barn base bath bead beak beam bean bear beat beef been beer bell belt bend best bike bill bind bird bite blow blue boat body bold bolt bone book boot bore born boss both bowl bulk bull burn bush busy cake calm came camp cane card care cart case cash cast cave cell chat chin chip city clap clay clip club coal coat code coin cold come cone cook cool cope copy cord core corn cost crew crop cube cure curl cute damp dare dark dart dash data date dawn deal dear debt deck deep deer desk dial dice diet dime dine dirt dish dive dock dome done door dose dove down drag draw drew drip drop drum duck dull dune dust duty each earn ease east easy edge even ever exam face fact fade fail fair fake fall fame farm fast fate fear feed feel feet fell felt file fill film find fine fire firm fish fist five flag flat fled flew flip flow foam fold folk fond food fool foot ford fork form fort four free frog from fuel full fund gain game gate gave gaze gear gift girl give glad glow glue goal goat gold golf gone good gown grab gray grew grid grin grip grow gulf hail hair half hall halt hand hang hard hare harm have hawk head heal heap hear heat heel held helm help herb herd here hero hide high hike hill hint hire hold hole home hood hook hope horn hose host hour huge hull hung hunt hurt idea inch into iron item jazz join joke jump just keen keep kept kick kind king kite knee knew knit knot know lace lack lady laid lake lamb lamp land lane last late lawn lazy lead leaf lean leap left lend lens less lick life lift like lime line link lion list live load loaf loan lock loft long look loop lord lose loss lost loud love luck lump lung made mail main make male mall many mark mask mass mast mate maze meal mean meat meet melt memo menu mere mesh mild mile milk mill mind mine mint miss mist mode mold mole mood moon more most move much mule must name navy near neat neck need nest news next nice nine node none noon nose note oath obey odds once only onto open oven over pace pack page paid pain pair pale palm pane park part pass past path peak pear peel pest pick pier pile pill pine pink pipe plan play plot plug plum plus poem poet pole poll pond pony pool poor pore pork port pose post pour pray pull pump pure push race rack rage rail rain rake ramp rang rank rare rate read real rear rely rent rest rice rich ride ring rise risk road roam roar robe rock rode role roll roof room root rope rose ruby rude rule rush rust safe sage said sail sake sale salt same sand sang save seal seat seed seek seem seen self sell send sent shed ship shoe shop shot show shut sick side sign silk sing sink site size skin slip slow snap snow soap sock soft soil sold sole some song soon sort soul soup sour spin spot star stay stem step stir stop such suit sung sunk sure swim tail take tale talk tall tame tank tape task team tear tell tend tent term test text than that them then they thin this tide tidy tile till time tiny tire toad told toll tone took tool tour town trap tray tree trim trip true tube tuck tune turn twin type unit upon used user vast verb very vest view vote wade wage wait wake walk wall want ward warm warn wash wave weak wear weed week well went were west what when wide wife wild will wind wine wing wink wipe wire wise wish with wolf wood wool word wore work worm worn wrap yard yarn year yell your zero zone bold bolt boil coil foil soil toil tail mail nail pail rail sail wail bail fail hail jail hale kale pale sale tale vale bale gale male mane cane lane pane sane vane wane bane dane`;
export const LADDER_WORDS: readonly string[] = [...new Set(WORDS_RAW.split(/\s+/).filter((w) => /^[a-z]{4}$/.test(w)))].sort();
const WORD_SET = new Set(LADDER_WORDS);

export const isLadderWord = (w: string) => WORD_SET.has(w.toLowerCase());
export const oneLetterApart = (a: string, b: string) => a.length === b.length && [...a].filter((ch, i) => ch !== b[i]).length === 1;

function neighbours(w: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < 4; i++)
    for (let k = 97; k <= 122; k++) {
      const ch = String.fromCharCode(k);
      if (ch === w[i]) continue;
      const cand = w.slice(0, i) + ch + w.slice(i + 1);
      if (WORD_SET.has(cand)) out.push(cand);
    }
  return out;
}

/** BFS shortest path between two words (null if unreachable). */
export function ladderPath(from: string, to: string): string[] | null {
  const prev = new Map<string, string | null>([[from, null]]);
  const q = [from];
  while (q.length) {
    const w = q.shift()!;
    if (w === to) {
      const path: string[] = [];
      for (let x: string | null = w; x; x = prev.get(x) ?? null) path.unshift(x);
      return path;
    }
    for (const nb of neighbours(w)) if (!prev.has(nb)) {
      prev.set(nb, w);
      q.push(nb);
    }
  }
  return null;
}

export type LadderPuzzle = { start: string; target: string; par: number /* moves */; example: string[] };

export function generateLadder(tenantId: string, date: string): LadderPuzzle {
  const rnd = seededRng(puzzleSeed(tenantId, 'wordladder', date));
  const starts = shuffle([...LADDER_WORDS], rnd);
  for (const start of starts.slice(0, 80)) {
    // BFS distances from start.
    const dist = new Map<string, number>([[start, 0]]);
    const q = [start];
    while (q.length) {
      const w = q.shift()!;
      const d = dist.get(w)!;
      if (d >= 6) continue;
      for (const nb of neighbours(w)) if (!dist.has(nb)) {
        dist.set(nb, d + 1);
        q.push(nb);
      }
    }
    const targets = [...dist.entries()].filter(([, d]) => d >= 4 && d <= 6).map(([w]) => w).sort();
    if (targets.length) {
      const target = targets[Math.floor(rnd() * targets.length)]!;
      const example = ladderPath(start, target)!;
      return { start, target, par: example.length - 1, example };
    }
  }
  const example = ladderPath('cold', 'warm')!;
  return { start: 'cold', target: 'warm', par: example.length - 1, example };
}

/** Valid ladder: starts at start, ends at target, every step changes one letter to a dictionary word. */
export function validateLadder(p: Pick<LadderPuzzle, 'start' | 'target'>, words: unknown): boolean {
  if (!Array.isArray(words) || words.length < 2 || words.length > 40) return false;
  const w = words.map((x) => String(x).toLowerCase());
  if (w[0] !== p.start || w[w.length - 1] !== p.target) return false;
  for (let i = 1; i < w.length; i++) if (!isLadderWord(w[i]!) || !oneLetterApart(w[i - 1]!, w[i]!)) return false;
  return true;
}

// ── Scoring ───────────────────────────────────────────────────────────────
export const GAME_STEP_SEC: Record<GameKey, number> = { queens: 20, sudoku6: 30, wordladder: 12 };

/** points = revealed ? 0 : 10 + speedBonus − 3 × hints (floor 2); ladder ±par adjustment. */
export function scoreGame(game: GameKey, p: { elapsedSec: number; hintsUsed: number; revealed: boolean; steps?: number; par?: number }): number {
  if (p.revealed) return 0;
  const speed = Math.max(0, 10 - Math.floor(p.elapsedSec / GAME_STEP_SEC[game]));
  let pts = 10 + speed - 3 * p.hintsUsed;
  if (game === 'wordladder' && p.steps !== undefined && p.par !== undefined) pts += p.steps <= p.par ? 3 : -(p.steps - p.par);
  return Math.max(2, pts);
}

/** The puzzle date: today (IST) once past the unlock time (default 00:00). */
export function puzzleDateFor(now: Date = new Date(), unlock = '00:00'): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  const today = `${g('year')}-${g('month')}-${g('day')}`;
  const hm = `${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}`;
  if (hm >= unlock) return today;
  const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10)) - 86_400_000);
  return d.toISOString().slice(0, 10);
}
