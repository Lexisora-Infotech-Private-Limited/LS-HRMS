import { Injectable, Logger } from '@nestjs/common';
import type { Post, Prisma } from '@prisma/client';
import {
  CONTRIB_KINDS,
  FEED_KIND_LABEL,
  FEED_REACTIONS,
  initialsOf,
  type ContributionInput,
  type FeedReviewItem,
  type MyFeedPostRow,
  type FeedComment,
  type FeedDraftRow,
  type FeedListResponse,
  type FeedPoll,
  type FeedPostView,
  type FeedReaction,
  type FeedSidebar,
  type PostUpsertInput,
} from '@lexisora/shared';
import { z } from 'zod';
import { feedListQuery } from '@lexisora/shared';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AuditService } from '../../../core/audit/audit.service';
import { NotificationsService } from '../../../core/notifications/notifications.service';
import { EventsService } from '../../../core/registry/events.service';
import { RealtimeGateway } from '../../../core/realtime/realtime.gateway';
import { hasPerm } from '../../../core/auth/decorators';
import { currentTenantId, requireContext } from '../../../core/context/request-context';
import { badRequest, conflict, forbidden, notFound } from '../../../core/http/errors';
import { AudienceService } from '../common/audience';
import { excerptOf, htmlToText, imageFileIds, sanitizeHtml } from '../common/html';
import { addDaysKey, istInstant, monthLabel, todayKey, weekStartKey } from '../common/dates';
import { ALERT_BATCH_MS, canEditPost, contributionsEnabled, MAX_IN_REVIEW, myPostState,FEED_IMAGE_MAX_BYTES, FEED_ORDER_BY, isFeedImageType, MAX_PINNED, postMeta, postUsesFile, resolveMentions, threadParent } from './feed.rules';
import { kudosEnabled, shortName } from '../kudos/kudos.rules';
import { currentRegion } from '../../../core/region/region-cache';
import { celebrationsWithin } from '../dashboard/dashboard.rules';

type ListQuery = z.infer<typeof feedListQuery>;
type Viewer = { me: string | null; publisher: boolean; userId: string | null };

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/**
 * Company feed (spec §3): HR/Admin (`feed.publish`) write Blog / Milestone / Update posts in a
 * small rich-text composer (sanitised server-side), save drafts and publish; everyone with
 * `feed.view` likes and comments (one level of replies, @mentions). EOTM and KUDOS posts are
 * created by the system (§4). Pinned posts first (max 3), then newest.
 */
@Injectable()
export class FeedService {
  private readonly log = new Logger('Feed');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audience: AudienceService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly realtime: RealtimeGateway,
  ) {}

  private viewer(): Viewer {
    const ctx = requireContext();
    return { me: ctx.employeeId ?? null, publisher: hasPerm(ctx, 'feed.publish'), userId: ctx.userId ?? null };
  }

  // ── Read ─────────────────────────────────────────────────────────────────

  async list(q: ListQuery): Promise<FeedListResponse> {
    const v = this.viewer();
    // India has no kudos: its kudos posts (e.g. from before the switch) stay off the feed.
    const where: Prisma.PostWhereInput = {
      status: 'PUBLISHED',
      deletedAt: null,
      ...(q.kind ? { kind: q.kind } : {}),
      ...(kudosEnabled(currentRegion()) ? {} : { NOT: { kind: 'KUDOS' } }),
    };
    const contrib = contributionsEnabled(currentRegion());
    const canContribute = contrib && !v.publisher && !!v.me;
    const [rows, total, drafts, pendingReview, myOpen] = await Promise.all([
      this.prisma.post.findMany({ where, orderBy: [...FEED_ORDER_BY], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.post.count({ where }),
      v.publisher && v.me ? this.prisma.post.count({ where: { status: 'DRAFT', deletedAt: null, authorEmployeeId: v.me } }) : Promise.resolve(0),
      contrib && v.publisher ? this.prisma.post.count({ where: { status: 'PENDING_REVIEW', deletedAt: null } }) : Promise.resolve(0),
      canContribute
        ? this.prisma.post.count({ where: { authorEmployeeId: v.me!, deletedAt: null, OR: [{ status: 'PENDING_REVIEW' }, { status: 'DRAFT', reviewNote: { not: null } }] } })
        : Promise.resolve(0),
    ]);
    return { items: await this.views(rows, v), total, page: q.page, pageSize: q.pageSize, canPublish: v.publisher, drafts, canContribute, pendingReview, myOpen };
  }

  async get(id: string): Promise<FeedPostView> {
    const v = this.viewer();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw notFound('Post');
    const mine = !!v.me && p.authorEmployeeId === v.me;
    const mineUnpublished = (p.status === 'DRAFT' || p.status === 'PENDING_REVIEW') && mine;
    const reviewing = v.publisher && (p.status === 'ARCHIVED' || p.status === 'PENDING_REVIEW');
    if (p.status !== 'PUBLISHED' && !mineUnpublished && !reviewing) throw notFound('Post');
    return (await this.views([p], v))[0]!;
  }

  async drafts(): Promise<FeedDraftRow[]> {
    const v = this.viewer();
    if (!v.me) return [];
    const rows = await this.prisma.post.findMany({ where: { status: 'DRAFT', deletedAt: null, authorEmployeeId: v.me }, orderBy: { updatedAt: 'desc' }, take: 20 });
    return rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, updatedAt: r.updatedAt.toISOString(), excerpt: r.excerpt }));
  }

  private async views(rows: Post[], v: Viewer): Promise<FeedPostView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [authors, liked, awards, kudos] = await Promise.all([
      this.audience.briefs(rows.map((r) => r.authorEmployeeId)),
      v.me ? this.prisma.postLike.findMany({ where: { postId: { in: ids }, employeeId: v.me }, select: { postId: true } }) : Promise.resolve([] as { postId: string }[]),
      this.prisma.eotmAward.findMany({ where: { id: { in: rows.map((r) => r.eotmAwardId).filter((x): x is string => !!x) } } }),
      this.prisma.kudos.findMany({ where: { id: { in: rows.map((r) => r.kudosId).filter((x): x is string => !!x) } }, include: { badge: true } }),
    ]);
    const pollIds = rows.filter((r) => r.kind === 'POLL').map((r) => r.id);
    const [recipients, reactionCounts, mine, options, voteCounts, myVotes] = await Promise.all([
      this.audience.briefs([...kudos.map((k) => k.recipientEmployeeId), ...rows.map((r) => r.welcomeEmployeeId), ...rows.map((r) => r.celebrationEmployeeId)]),
      this.prisma.postReaction.groupBy({ by: ['postId', 'reaction'], where: { postId: { in: ids } }, _count: { _all: true } }),
      v.me ? this.prisma.postReaction.findMany({ where: { postId: { in: ids }, employeeId: v.me }, select: { postId: true, reaction: true } }) : Promise.resolve([] as { postId: string; reaction: string }[]),
      pollIds.length ? this.prisma.postPollOption.findMany({ where: { postId: { in: pollIds } }, orderBy: { position: 'asc' } }) : Promise.resolve([]),
      pollIds.length ? this.prisma.postPollVote.groupBy({ by: ['optionId'], where: { postId: { in: pollIds } }, _count: { _all: true } }) : Promise.resolve([] as { optionId: string; _count: { _all: number } }[]),
      v.me && pollIds.length ? this.prisma.postPollVote.findMany({ where: { postId: { in: pollIds }, employeeId: v.me }, select: { postId: true, optionId: true } }) : Promise.resolve([] as { postId: string; optionId: string }[]),
    ]);
    const likedSet = new Set(liked.map((l) => l.postId));
    const votesOf = new Map(voteCounts.map((c) => [c.optionId, c._count._all]));
    const now = Date.now();
    const reactionsOf = (postId: string) => {
      const out = Object.fromEntries(FEED_REACTIONS.map((r) => [r, 0])) as Record<FeedReaction, number>;
      for (const c of reactionCounts) if (c.postId === postId && (FEED_REACTIONS as readonly string[]).includes(c.reaction)) out[c.reaction as FeedReaction] = c._count._all;
      return out;
    };
    const pollOf = (p: Post): FeedPoll | null => {
      if (p.kind !== 'POLL') return null;
      const opts = options.filter((o) => o.postId === p.id).map((o) => ({ id: o.id, label: o.label, votes: votesOf.get(o.id) ?? 0 }));
      return {
        options: opts,
        totalVotes: opts.reduce((s, o) => s + o.votes, 0),
        myVote: myVotes.find((x) => x.postId === p.id)?.optionId ?? null,
        closesAt: iso(p.pollClosesAt),
        closed: p.status !== 'PUBLISHED' || (!!p.pollClosesAt && p.pollClosesAt.getTime() <= now),
      };
    };
    return rows.map((p) => {
      const a = authors.get(p.authorEmployeeId);
      const award = p.eotmAwardId ? awards.find((x) => x.id === p.eotmAwardId) : undefined;
      const k = p.kudosId ? kudos.find((x) => x.id === p.kudosId) : undefined;
      const w = p.welcomeEmployeeId ? recipients.get(p.welcomeEmployeeId) : undefined;
      const cel = p.celebrationEmployeeId ? recipients.get(p.celebrationEmployeeId) : undefined;
      const isMine = !!v.me && p.authorEmployeeId === v.me;
      return {
        id: p.id,
        kind: p.kind,
        kindLabel: FEED_KIND_LABEL[p.kind],
        status: p.status,
        title: p.title,
        bodyHtml: p.bodyHtml,
        excerpt: p.excerpt,
        coverFileId: p.coverFileId,
        author: { employeeId: p.authorEmployeeId, name: a?.name ?? 'Former employee', initials: a?.initials ?? '—', meta: postMeta(a?.designation ?? null, p.publishedAt, !a || a.status === 'EXITED') },
        publishedAt: iso(p.publishedAt),
        editedAt: iso(p.editedAt),
        pinned: p.pinned,
        likeCount: p.likeCount,
        liked: likedSet.has(p.id),
        reactions: reactionsOf(p.id),
        myReactions: mine.filter((m) => m.postId === p.id).map((m) => m.reaction as FeedReaction),
        poll: pollOf(p),
        welcome: p.welcomeEmployeeId ? { employeeId: p.welcomeEmployeeId, name: w?.name ?? '—', designation: w?.designation ?? null, department: w?.department ?? null } : null,
        celebration: p.celebrationEmployeeId
          ? {
              employeeId: p.celebrationEmployeeId,
              name: cel?.name ?? '—',
              designation: cel?.designation ?? null,
              department: cel?.department ?? null,
              photoFileId: cel?.photoFileId ?? null,
              years: p.celebrationYears,
            }
          : null,
        commentCount: p.commentCount,
        certificateId: award && !award.revokedAt ? award.certificateId : null,
        canModerate: v.publisher,
        canEdit: canEditPost(p, v.me, v.publisher),
        canComment: p.status === 'PUBLISHED',
        isMine,
        kudos: k ? { badge: k.badge.name, recipient: recipients.get(k.recipientEmployeeId)?.name ?? '—', recipientEmployeeId: k.recipientEmployeeId } : null,
      };
    });
  }

  // ── Write (feed.publish) ─────────────────────────────────────────────────

  private clean(dto: Pick<PostUpsertInput, 'bodyHtml' | 'title'>, publishing: boolean, kind?: string) {
    const bodyHtml = sanitizeHtml(dto.bodyHtml ?? '');
    // A poll's question is its title; the description is optional.
    if (publishing && kind !== 'POLL' && htmlToText(bodyHtml).length < 3 && !imageFileIds(bodyHtml).length) throw badRequest('Write something before publishing', 'FEED_EMPTY');
    return { bodyHtml, excerpt: excerptOf(bodyHtml, 300) };
  }

  /** Poll choices from the form (trimmed, blanks dropped) and the closing time, validated when publishing. */
  private pollInput(dto: PostUpsertInput, publishing: boolean) {
    if (dto.kind !== 'POLL') return { labels: null as string[] | null, closesAt: null as Date | null };
    const labels = (dto.pollOptions ?? []).map((x) => x.trim()).filter(Boolean);
    if (new Set(labels.map((x) => x.toLowerCase())).size !== labels.length) throw badRequest('Each choice must be different', 'FEED_POLL_DUPLICATE');
    if (publishing && labels.length < 2) throw badRequest('Add at least two choices to the poll', 'FEED_POLL_OPTIONS');
    const closesAt = dto.pollClosesAt ? new Date(dto.pollClosesAt) : null;
    if (publishing && closesAt && closesAt.getTime() <= Date.now()) throw badRequest('The closing time must be in the future', 'FEED_POLL_CLOSES');
    return { labels, closesAt };
  }

  /** Replace a poll's choices — only while nobody has voted (votes would point at old choices). */
  private async savePollOptions(postId: string, labels: string[] | null) {
    if (!labels) return;
    const voted = await this.prisma.postPollVote.count({ where: { postId } });
    if (voted) return;
    const tenantId = currentTenantId();
    await this.prisma.$transaction([
      this.prisma.postPollOption.deleteMany({ where: { postId } }),
      this.prisma.postPollOption.createMany({ data: labels.map((label, position) => ({ tenantId, postId, label, position })) }),
    ]);
  }

  private async checkImages(bodyHtml: string, coverFileId: string | null | undefined) {
    const ids = [...new Set([...imageFileIds(bodyHtml), ...(coverFileId ? [coverFileId] : [])])];
    if (!ids.length) return;
    const files = await this.prisma.fileObject.findMany({ where: { id: { in: ids } }, select: { id: true, mime: true, size: true } });
    if (files.length !== ids.length) throw badRequest('One of the images could not be found — upload it again', 'FEED_IMAGE');
    for (const f of files) {
      if (!isFeedImageType(f.mime)) throw badRequest('Images must be PNG, JPG or WebP', 'FEED_IMAGE_TYPE');
      if (f.size > FEED_IMAGE_MAX_BYTES) throw badRequest('Images can be up to 5 MB', 'FEED_IMAGE_SIZE');
    }
  }

  async create(dto: PostUpsertInput): Promise<FeedPostView> {
    const v = this.viewer();
    if (!v.publisher || !v.me) throw forbidden('Only HR and Admin can post on the company feed');
    const publishing = dto.action !== 'draft';
    const body = this.clean(dto, publishing, dto.kind);
    const poll = this.pollInput(dto, publishing);
    await this.checkImages(body.bodyHtml, dto.coverFileId);
    const now = new Date();
    const p = await this.prisma.post.create({
      data: {
        kind: dto.kind,
        status: publishing ? 'PUBLISHED' : 'DRAFT',
        title: dto.title,
        ...body,
        coverFileId: dto.coverFileId ?? null,
        authorEmployeeId: v.me,
        publishedAt: publishing ? now : null,
        publishedByEmployeeId: publishing ? v.me : null,
        pollClosesAt: poll.closesAt,
      } as Prisma.PostUncheckedCreateInput,
    });
    await this.savePollOptions(p.id, poll.labels);
    if (publishing) await this.afterPublish(p);
    return this.get(p.id);
  }

  async update(id: string, dto: PostUpsertInput): Promise<FeedPostView> {
    const v = this.viewer();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw notFound('Post');
    if (!canEditPost(p, v.me, v.publisher)) throw forbidden('You cannot edit this post');
    // A published poll stays a poll and other posts can't turn into one (votes are tied to the post).
    if (p.status === 'PUBLISHED' && (p.kind === 'POLL') !== (dto.kind === 'POLL')) throw badRequest('A published post cannot be switched to or from a poll', 'FEED_POLL_KIND');
    const publishing = p.status === 'PUBLISHED' || dto.action !== 'draft';
    const body = this.clean(dto, publishing, dto.kind);
    const poll = this.pollInput(dto, publishing && !(p.status === 'PUBLISHED' && (await this.prisma.postPollVote.count({ where: { postId: id } })) > 0));
    await this.checkImages(body.bodyHtml, dto.coverFileId);
    const now = new Date();
    const goingLive = p.status === 'DRAFT' && dto.action !== 'draft';
    const updated = await this.prisma.post.update({
      where: { id },
      data: {
        title: dto.title,
        kind: dto.kind,
        ...body,
        coverFileId: dto.coverFileId ?? null,
        pollClosesAt: dto.kind === 'POLL' ? poll.closesAt : null,
        ...(p.status === 'PUBLISHED' ? { editedAt: now } : {}),
        ...(goingLive ? { status: 'PUBLISHED', publishedAt: now, publishedByEmployeeId: v.me } : {}),
      },
    });
    if (dto.kind === 'POLL') await this.savePollOptions(id, poll.labels);
    else if (p.kind === 'POLL') await this.prisma.postPollOption.deleteMany({ where: { postId: id } });
    if (goingLive) await this.afterPublish(updated);
    else if (p.status === 'PUBLISHED') await this.audit.record({ action: 'feed.post.edit', entity: 'Post', entityId: id, meta: { title: dto.title } });
    return this.get(id);
  }

  async publish(id: string): Promise<FeedPostView> {
    const v = this.viewer();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw notFound('Post');
    if (p.status === 'PUBLISHED') return this.get(id);
    if (p.status !== 'DRAFT' && p.status !== 'PENDING_REVIEW') throw conflict('Archived posts cannot be published again', 'FEED_ARCHIVED');
    if (!v.publisher) throw forbidden();
    this.clean(p, true, p.kind);
    if (p.kind === 'POLL' && (await this.prisma.postPollOption.count({ where: { postId: id } })) < 2) throw badRequest('Add at least two choices to the poll', 'FEED_POLL_OPTIONS');
    const updated = await this.prisma.post.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedByEmployeeId: v.me } });
    await this.afterPublish(updated);
    return this.get(id);
  }

  /** In-app alert (batched: one per 15 minutes), realtime feed:new, audit. */
  async afterPublish(p: Post, opts: { notify?: boolean } = {}) {
    await this.audit.record({ action: 'feed.post.publish', entity: 'Post', entityId: p.id, meta: { kind: p.kind, title: p.title } });
    this.realtime.toTenant(currentTenantId(), 'feed:new', { postId: p.id });
    this.events.emit('feed.postPublished', { postId: p.id, kind: p.kind });
    if (opts.notify === false || p.kind === 'KUDOS' || p.kind === 'EOTM') return;
    const recent = await this.prisma.post.count({ where: { id: { not: p.id }, status: 'PUBLISHED', kind: { in: ['BLOG', 'MILESTONE', 'UPDATE', 'POLL', 'WELCOME'] }, publishedAt: { gte: new Date(Date.now() - ALERT_BATCH_MS) } } });
    if (recent) return; // an alert for the feed went out in the last 15 minutes
    const users = await this.prisma.user.findMany({ where: { status: 'ACTIVE', employee: { isNot: null } }, select: { id: true } }).catch(() => [] as { id: string }[]);
    const author = (await this.audience.briefs([p.authorEmployeeId])).get(p.authorEmployeeId);
    const ids = users.map((u) => u.id).filter((id) => id !== author?.userId);
    await this.notifications.notify({ userIds: ids, type: 'feed.post.published', title: `${author?.name ?? 'HR'} posted: ${p.title}`, body: p.excerpt.slice(0, 160), link: `/feed?post=${p.id}`, from: author?.name ?? 'Company feed' });
  }

  async archive(id: string) {
    const v = this.viewer();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw notFound('Post');
    if (!v.publisher) throw forbidden();
    await this.prisma.post.update({ where: { id }, data: { status: 'ARCHIVED', pinned: false } });
    await this.audit.record({ action: 'feed.post.archive', entity: 'Post', entityId: id, meta: { title: p.title } });
    this.realtime.toTenant(currentTenantId(), 'feed:new', { postId: id });
    return { ok: true as const };
  }

  async removeDraft(id: string) {
    const v = this.viewer();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw notFound('Post');
    if (p.status !== 'DRAFT' || p.authorEmployeeId !== v.me) throw forbidden('Only your own drafts can be deleted');
    await this.prisma.post.update({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true as const };
  }

  async setPinned(id: string, pinned: boolean) {
    const v = this.viewer();
    if (!v.publisher) throw forbidden();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null, status: 'PUBLISHED' } });
    if (!p) throw notFound('Post');
    if (pinned && !p.pinned) {
      const n = await this.prisma.post.count({ where: { pinned: true, status: 'PUBLISHED', deletedAt: null } });
      if (n >= MAX_PINNED) throw conflict(`Up to ${MAX_PINNED} posts can be pinned — unpin one first`, 'FEED_PIN_LIMIT');
    }
    await this.prisma.post.update({ where: { id }, data: { pinned } });
    await this.audit.record({ action: 'feed.post.pin', entity: 'Post', entityId: id, meta: { pinned } });
    this.realtime.toTenant(currentTenantId(), 'feed:new', { postId: id });
    return { ok: true as const, pinned };
  }

  // ── Likes ────────────────────────────────────────────────────────────────

  async like(id: string, on: boolean): Promise<{ liked: boolean; likeCount: number }> {
    const v = this.viewer();
    if (!v.me) throw forbidden('Only employees can like posts');
    const me = v.me;
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null, status: 'PUBLISHED' }, select: { id: true } });
    if (!p) throw notFound('Post');
    const tenantId = currentTenantId();
    const likeCount = await this.prisma.$transaction(async (tx) => {
      if (on) {
        const r = await tx.postLike.createMany({ data: [{ tenantId, postId: id, employeeId: me }], skipDuplicates: true });
        if (r.count) return (await tx.post.update({ where: { id }, data: { likeCount: { increment: 1 } }, select: { likeCount: true } })).likeCount;
      } else {
        const r = await tx.postLike.deleteMany({ where: { postId: id, employeeId: me } });
        if (r.count) return (await tx.post.update({ where: { id }, data: { likeCount: { decrement: 1 } }, select: { likeCount: true } })).likeCount;
      }
      return (await tx.post.findUniqueOrThrow({ where: { id }, select: { likeCount: true } })).likeCount;
    });
    this.realtime.toTenant(tenantId, 'feed:like', { postId: id, likeCount });
    return { liked: on, likeCount: Math.max(0, likeCount) };
  }

  // ── Reactions (👏 🎉 💡; ❤️ is the like above) ─────────────────────────────

  async react(id: string, reaction: string, on: boolean): Promise<{ reactions: Record<FeedReaction, number>; myReactions: FeedReaction[] }> {
    const v = this.viewer();
    if (!v.me) throw forbidden('Only employees can react to posts');
    if (!(FEED_REACTIONS as readonly string[]).includes(reaction)) throw badRequest('Unknown reaction', 'FEED_REACTION');
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null, status: 'PUBLISHED' }, select: { id: true } });
    if (!p) throw notFound('Post');
    if (on) await this.prisma.postReaction.createMany({ data: [{ tenantId: currentTenantId(), postId: id, employeeId: v.me, reaction }], skipDuplicates: true });
    else await this.prisma.postReaction.deleteMany({ where: { postId: id, employeeId: v.me, reaction } });
    const view = (await this.views([await this.prisma.post.findFirstOrThrow({ where: { id } })], v))[0]!;
    this.realtime.toTenant(currentTenantId(), 'feed:react', { postId: id, reactions: view.reactions });
    return { reactions: view.reactions, myReactions: view.myReactions };
  }

  // ── Polls ────────────────────────────────────────────────────────────────

  /** Vote (or change my vote) on an open poll; returns the poll with fresh counts. */
  async vote(id: string, optionId: string): Promise<FeedPoll> {
    const v = this.viewer();
    if (!v.me) throw forbidden('Only employees can vote');
    const me = v.me;
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null, status: 'PUBLISHED', kind: 'POLL' } });
    if (!p) throw notFound('Poll');
    if (p.pollClosesAt && p.pollClosesAt.getTime() <= Date.now()) throw conflict('This poll is closed', 'FEED_POLL_CLOSED');
    const option = await this.prisma.postPollOption.findFirst({ where: { id: optionId, postId: id } });
    if (!option) throw badRequest('That choice is not on this poll', 'FEED_POLL_OPTION');
    await this.prisma.postPollVote.upsert({
      where: { postId_employeeId: { postId: id, employeeId: me } },
      create: { tenantId: currentTenantId(), postId: id, optionId, employeeId: me },
      update: { optionId },
    });
    const poll = (await this.views([p], v))[0]!.poll!;
    this.realtime.toTenant(currentTenantId(), 'feed:poll', { postId: id });
    return poll;
  }

  // ── New-joiner welcome post (employee.created) ───────────────────────────

  /**
   * One "Welcome to the team" post per new employee, written in the name of whoever added them
   * (HR), or their manager when there's no one in the request. Idempotent: a second call does nothing.
   */
  async welcomeNewJoiner(employeeId: string): Promise<void> {
    const exists = await this.prisma.post.count({ where: { welcomeEmployeeId: employeeId } });
    if (exists) return;
    const e = await this.prisma.employee.findFirst({
      where: { id: employeeId },
      select: { id: true, fullName: true, firstName: true, managerId: true, status: true, joiningDate: true, designation: { select: { name: true } }, department: { select: { name: true } } },
    });
    if (!e || e.status === 'EXITED') return;
    const ctx = requireContext();
    const authorId = (ctx.employeeId && ctx.employeeId !== e.id ? ctx.employeeId : null) ?? e.managerId ?? e.id;
    const manager = e.managerId ? (await this.audience.briefs([e.managerId])).get(e.managerId) : undefined;
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
    const role = [e.designation?.name, e.department?.name].filter(Boolean).join(' · ');
    const bodyHtml = sanitizeHtml(
      `<p><strong>${esc(e.fullName)}</strong> joins us${role ? ` as <strong>${esc(role)}</strong>` : ''}${manager ? `, working with ${esc(manager.name)}` : ''}.</p><p>Say hello and help them feel at home — drop a welcome in the comments!</p>`,
    );
    const now = new Date();
    const p = await this.prisma.post.create({
      data: {
        kind: 'WELCOME',
        status: 'PUBLISHED',
        title: `Welcome to the team, ${e.firstName}!`,
        bodyHtml,
        excerpt: excerptOf(bodyHtml, 300),
        authorEmployeeId: authorId,
        publishedAt: now,
        publishedByEmployeeId: authorId,
        welcomeEmployeeId: e.id,
      } as Prisma.PostUncheckedCreateInput,
    });
    await this.afterPublish(p);
  }

  // ── Employee posts with HR review (India) ────────────────────────────────

  /** The employee writing (India only, not a publisher — publishers post directly). */
  private contributor(): string {
    const v = this.viewer();
    if (!contributionsEnabled(currentRegion())) throw forbidden('Employee posts are not enabled for this workspace');
    if (!v.me) throw forbidden('Only employees can write posts');
    return v.me;
  }

  private async myPost(id: string, me: string) {
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null, authorEmployeeId: me } });
    if (!p) throw notFound('Post');
    return p;
  }

  private async checkReviewLimit(me: string, exceptId?: string) {
    const open = await this.prisma.post.count({ where: { authorEmployeeId: me, status: 'PENDING_REVIEW', deletedAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (open >= MAX_IN_REVIEW) throw conflict(`You already have ${MAX_IN_REVIEW} posts waiting for review — wait for HR to go through them`, 'FEED_REVIEW_LIMIT');
  }

  /** Live refresh: review queues, counts and "My posts" re-fetch (no content in the event). */
  private reviewChanged() {
    this.realtime.toTenant(currentTenantId(), 'feed:review', {});
  }

  /** Tell everyone who can publish that a post is waiting (not the author, if they could). */
  private async alertReviewers(p: Post) {
    const author = (await this.audience.briefs([p.authorEmployeeId])).get(p.authorEmployeeId);
    const users = new Set(await this.notifications.usersWithPermission('feed.publish'));
    if (author?.userId) users.delete(author.userId);
    if (!users.size) return;
    await this.notifications.notify({
      userIds: [...users],
      type: 'feed.post.submitted',
      title: `${author?.name ?? 'An employee'} submitted a post for review`,
      body: p.title,
      link: `/feed?review=${p.id}`,
      from: author?.name ?? 'Company feed',
    });
  }

  /** My posts, newest first, with where each one stands. */
  async myPosts(): Promise<MyFeedPostRow[]> {
    const me = this.contributor();
    const rows = await this.prisma.post.findMany({
      where: { authorEmployeeId: me, deletedAt: null, kind: { in: [...CONTRIB_KINDS] } },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    const reviewers = await this.audience.briefs(rows.map((r) => r.reviewedByEmployeeId));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      kindLabel: FEED_KIND_LABEL[r.kind],
      state: myPostState(r),
      excerpt: r.excerpt,
      reviewNote: r.reviewNote,
      reviewer: r.reviewedByEmployeeId ? (reviewers.get(r.reviewedByEmployeeId)?.name ?? null) : null,
      updatedAt: r.updatedAt.toISOString(),
      submittedAt: iso(r.submittedAt),
      publishedAt: iso(r.publishedAt),
      likeCount: r.likeCount,
      commentCount: r.commentCount,
    }));
  }

  /** Write a post: keep it as a draft, or send it to HR for review. */
  async contribute(dto: ContributionInput): Promise<FeedPostView> {
    const me = this.contributor();
    const submitting = dto.action === 'submit';
    const body = this.clean(dto, submitting, dto.kind);
    await this.checkImages(body.bodyHtml, dto.coverFileId);
    if (submitting) await this.checkReviewLimit(me);
    const p = await this.prisma.post.create({
      data: {
        kind: dto.kind,
        status: submitting ? 'PENDING_REVIEW' : 'DRAFT',
        title: dto.title,
        ...body,
        coverFileId: dto.coverFileId ?? null,
        authorEmployeeId: me,
        submittedAt: submitting ? new Date() : null,
      } as Prisma.PostUncheckedCreateInput,
    });
    if (submitting) {
      await this.audit.record({ action: 'feed.post.submit', entity: 'Post', entityId: p.id, meta: { title: p.title } });
      await this.alertReviewers(p);
      this.reviewChanged();
    }
    return this.get(p.id);
  }

  /** Edit my draft, sent-back or in-review post; `submit` (re)sends it for review. */
  async editContribution(id: string, dto: ContributionInput): Promise<FeedPostView> {
    const me = this.contributor();
    const p = await this.myPost(id, me);
    if (p.status !== 'DRAFT' && p.status !== 'PENDING_REVIEW') throw conflict('This post is already live — ask HR if it needs a change', 'FEED_POST_LIVE');
    const submitting = dto.action === 'submit' || p.status === 'PENDING_REVIEW';
    const body = this.clean(dto, submitting, dto.kind);
    await this.checkImages(body.bodyHtml, dto.coverFileId);
    const newlySubmitted = submitting && p.status === 'DRAFT';
    if (newlySubmitted) await this.checkReviewLimit(me, id);
    const updated = await this.prisma.post.update({
      where: { id },
      data: {
        title: dto.title,
        kind: dto.kind,
        ...body,
        coverFileId: dto.coverFileId ?? null,
        ...(newlySubmitted ? { status: 'PENDING_REVIEW', submittedAt: new Date() } : {}),
      },
    });
    if (newlySubmitted) {
      await this.audit.record({ action: 'feed.post.submit', entity: 'Post', entityId: id, meta: { title: updated.title, resubmitted: !!p.reviewNote } });
      await this.alertReviewers(updated);
      this.reviewChanged();
    }
    return this.get(id);
  }

  /** Take my post back out of review (it becomes a draft again). */
  async withdraw(id: string): Promise<{ ok: true }> {
    const me = this.contributor();
    const p = await this.myPost(id, me);
    if (p.status !== 'PENDING_REVIEW') throw conflict('Only a post waiting for review can be withdrawn', 'FEED_NOT_IN_REVIEW');
    await this.prisma.post.updateMany({ where: { id, status: 'PENDING_REVIEW' }, data: { status: 'DRAFT', submittedAt: null } });
    this.reviewChanged();
    return { ok: true };
  }

  /** Delete my draft / in-review post (a live post stays; HR archives those). */
  async deleteContribution(id: string): Promise<{ ok: true }> {
    const me = this.contributor();
    const p = await this.myPost(id, me);
    if (p.status !== 'DRAFT' && p.status !== 'PENDING_REVIEW') throw conflict('A live post can only be removed by HR', 'FEED_POST_LIVE');
    await this.prisma.post.update({ where: { id }, data: { deletedAt: new Date() } });
    if (p.status === 'PENDING_REVIEW') this.reviewChanged();
    return { ok: true };
  }

  /** HR's queue: employee posts waiting for review, oldest first. */
  async reviewQueue(): Promise<FeedReviewItem[]> {
    const v = this.viewer();
    if (!v.publisher) throw forbidden();
    const rows = await this.prisma.post.findMany({ where: { status: 'PENDING_REVIEW', deletedAt: null }, orderBy: { submittedAt: 'asc' }, take: 50 });
    const [views, people] = await Promise.all([this.views(rows, v), this.audience.briefs(rows.map((r) => r.authorEmployeeId))]);
    return views.map((view, i) => {
      const a = people.get(rows[i]!.authorEmployeeId);
      return { ...view, submittedAt: iso(rows[i]!.submittedAt), authorPhotoFileId: a?.photoFileId ?? null, authorDepartment: a?.department ?? null };
    });
  }

  private async pendingPost(id: string) {
    const v = this.viewer();
    if (!v.publisher || !v.me) throw forbidden();
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw notFound('Post');
    if (p.status !== 'PENDING_REVIEW') throw conflict(p.status === 'PUBLISHED' ? 'This post is already live' : 'The author took this post back', 'FEED_NOT_IN_REVIEW');
    return { p, me: v.me };
  }

  /** Approve: the post goes live under the author's name; the author and the company are told. */
  async approve(id: string): Promise<FeedPostView> {
    const { p, me } = await this.pendingPost(id);
    this.clean(p, true, p.kind);
    const now = new Date();
    const r = await this.prisma.post.updateMany({
      where: { id, status: 'PENDING_REVIEW' },
      data: { status: 'PUBLISHED', publishedAt: now, publishedByEmployeeId: me, reviewedByEmployeeId: me, reviewNote: null },
    });
    if (r.count !== 1) throw conflict('Someone else already reviewed this post', 'FEED_NOT_IN_REVIEW');
    const updated = await this.prisma.post.findUniqueOrThrow({ where: { id } });
    await this.audit.record({ action: 'feed.post.approve', entity: 'Post', entityId: id, meta: { title: p.title, author: p.authorEmployeeId } });
    const reviewer = (await this.audience.briefs([me])).get(me);
    await this.notifications.notify({
      userIds: await this.audience.userIds([p.authorEmployeeId]),
      type: 'feed.post.approved',
      title: `Your post “${p.title}” is live on the company feed`,
      body: reviewer ? `Approved by ${reviewer.name}` : undefined,
      link: `/feed?post=${id}`,
      from: reviewer?.name ?? 'Company feed',
    });
    await this.afterPublish(updated);
    this.reviewChanged();
    return this.get(id);
  }

  /** Send back: the post returns to the author as a draft with HR's note. */
  async sendBack(id: string, note: string): Promise<{ ok: true }> {
    const { p, me } = await this.pendingPost(id);
    const r = await this.prisma.post.updateMany({ where: { id, status: 'PENDING_REVIEW' }, data: { status: 'DRAFT', reviewNote: note, reviewedByEmployeeId: me } });
    if (r.count !== 1) throw conflict('Someone else already reviewed this post', 'FEED_NOT_IN_REVIEW');
    await this.audit.record({ action: 'feed.post.return', entity: 'Post', entityId: id, meta: { title: p.title, note } });
    const reviewer = (await this.audience.briefs([me])).get(me);
    await this.notifications.notify({
      userIds: await this.audience.userIds([p.authorEmployeeId]),
      type: 'feed.post.returned',
      title: `${reviewer?.name ?? 'HR'} sent back your post “${p.title}”`,
      body: note.slice(0, 160),
      link: `/feed?mine=${id}`,
      from: reviewer?.name ?? 'Company feed',
    });
    this.reviewChanged();
    return { ok: true };
  }

  /** Count for the dashboard's "Awaiting your approval" card. */
  async pendingReviewCount(): Promise<number> {
    if (!contributionsEnabled(currentRegion())) return 0;
    return this.prisma.post.count({ where: { status: 'PENDING_REVIEW', deletedAt: null } });
  }

  // ── Birthday / work-anniversary posts (India, daily job) ─────────────────

  /**
   * India workspaces: one "Happy birthday" / "Happy work anniversary" post per person whose day is
   * today (IST), written in the name of HR (else the first admin). Idempotent through
   * `celebrationKey`, so the hourly catch-up never posts twice. Returns "KIND:employeeId" → post id
   * for today's celebrations (new or already posted), so the alerts can link to the post.
   */
  async celebrationPosts(today = todayKey()): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (currentRegion() !== 'IN') return out;
    const people = await this.prisma.employee.findMany({
      where: { status: { in: ['ACTIVE', 'NOTICE_PERIOD'] } },
      select: { id: true, fullName: true, firstName: true, dateOfBirth: true, joiningDate: true },
    });
    const due = celebrationsWithin(
      people.map((p) => ({ id: p.id, name: p.fullName, dob: p.dateOfBirth, joined: p.joiningDate })),
      today,
      0,
    );
    if (!due.length) return out;
    const year = today.slice(0, 4);
    const author = await this.celebrationAuthor();
    if (!author) return out;
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
    for (const c of due) {
      const [tag, employeeId] = c.id.split(':') as [string, string];
      const p = people.find((x) => x.id === employeeId);
      if (!p) continue;
      const kind = tag === 'bday' ? 'BIRTHDAY' : 'ANNIVERSARY';
      const key = `${kind}:${p.id}:${year}`;
      const existing = await this.prisma.post.findFirst({ where: { celebrationKey: key }, select: { id: true } });
      if (existing) {
        out.set(`${kind}:${p.id}`, existing.id);
        continue;
      }
      const years = kind === 'ANNIVERSARY' && p.joiningDate ? +year - p.joiningDate.getUTCFullYear() : null;
      const name = esc(p.fullName);
      const html =
        kind === 'BIRTHDAY'
          ? `<p>Wishing <strong>${name}</strong> a very happy birthday! 🎂</p><p>May the year ahead bring you joy, good health and success. Team — drop your wishes in the comments!</p>`
          : `<p>Today <strong>${name}</strong> completes <strong>${years} year${years === 1 ? '' : 's'}</strong> with us. 🎉</p><p>Thank you for your hard work and everything you bring to the team. Join us in congratulating ${esc(p.firstName)} in the comments!</p>`;
      const bodyHtml = sanitizeHtml(html);
      const now = new Date();
      try {
        const post = await this.prisma.post.create({
          data: {
            kind,
            status: 'PUBLISHED',
            title: kind === 'BIRTHDAY' ? `Happy birthday, ${p.firstName}!` : `Happy work anniversary, ${p.firstName}!`,
            bodyHtml,
            excerpt: excerptOf(bodyHtml, 300),
            authorEmployeeId: author,
            publishedAt: now,
            publishedByEmployeeId: author,
            celebrationEmployeeId: p.id,
            celebrationKey: key,
            celebrationYears: years,
          } as Prisma.PostUncheckedCreateInput,
        });
        out.set(`${kind}:${p.id}`, post.id);
        // The 07:00 celebration alerts already tell teammates, so no separate "new post" alert.
        await this.afterPublish(post, { notify: false });
      } catch (e) {
        // Another run created it first (unique celebrationKey).
        const again = await this.prisma.post.findFirst({ where: { celebrationKey: key }, select: { id: true } });
        if (again) out.set(`${kind}:${p.id}`, again.id);
        else this.log.warn(`Celebration post failed for ${p.id}: ${(e as Error).message}`);
      }
    }
    return out;
  }

  /** Who celebration posts are written by: the longest-serving active HR, else admin. */
  private async celebrationAuthor(): Promise<string | null> {
    for (const role of ['hr', 'admin']) {
      const e = await this.prisma.employee.findFirst({
        where: { status: 'ACTIVE', user: { role: { key: role } } },
        orderBy: { joiningDate: 'asc' },
        select: { id: true },
      });
      if (e) return e.id;
    }
    return null;
  }

  // ── Comments ─────────────────────────────────────────────────────────────

  async comments(id: string): Promise<FeedComment[]> {
    const v = this.viewer();
    await this.get(id);
    const rows = await this.prisma.postComment.findMany({ where: { postId: id }, orderBy: { createdAt: 'asc' }, take: 500 });
    const people = await this.audience.briefs(rows.map((r) => r.authorEmployeeId));
    // Deleted comments stay as a placeholder only when they have replies.
    const hasReplies = new Set(rows.filter((r) => r.parentId && !r.deletedAt).map((r) => r.parentId!));
    return rows
      .filter((r) => !r.deletedAt || hasReplies.has(r.id))
      .map((r) => {
        const a = people.get(r.authorEmployeeId);
        return {
          id: r.id,
          parentId: r.parentId,
          body: r.deletedAt ? 'Comment deleted' : r.body,
          authorName: a?.name ?? 'Former employee',
          initials: a?.initials ?? initialsOf(a?.name ?? '?'),
          createdAt: r.createdAt.toISOString(),
          canDelete: !r.deletedAt && (v.publisher || (!!v.me && r.authorEmployeeId === v.me)),
          deleted: !!r.deletedAt,
        };
      });
  }

  async addComment(id: string, body: string, parentId: string | null | undefined): Promise<FeedComment[]> {
    const v = this.viewer();
    if (!v.me) throw forbidden('Only employees can comment');
    const p = await this.prisma.post.findFirst({ where: { id, deletedAt: null } });
    if (!p || (p.status !== 'PUBLISHED' && p.status !== 'ARCHIVED')) throw notFound('Post');
    if (p.status === 'ARCHIVED') throw conflict('This post is archived — comments are closed', 'FEED_ARCHIVED');
    // A reply to a deleted comment is rejected (its thread is closed; it only lingers as a placeholder).
    const parent = parentId ? await this.prisma.postComment.findFirst({ where: { id: parentId, postId: id, deletedAt: null } }) : null;
    if (parentId && !parent) throw badRequest('The comment you replied to was removed', 'FEED_PARENT');
    const people = await this.prisma.employee.findMany({ where: { status: { in: ['ACTIVE', 'NOTICE_PERIOD'] } }, select: { id: true, fullName: true, firstName: true } });
    const mentions = resolveMentions(body, people).filter((x) => x !== v.me);
    const tenantId = currentTenantId();
    const me = v.me;
    const commentCount = await this.prisma.$transaction(async (tx) => {
      await tx.postComment.create({ data: { tenantId, postId: id, authorEmployeeId: me, parentId: threadParent(parent), body, mentions } });
      return (await tx.post.update({ where: { id }, data: { commentCount: { increment: 1 } }, select: { commentCount: true } })).commentCount;
    });
    this.realtime.toTenant(tenantId, 'feed:comment', { postId: id, commentCount });
    const author = (await this.audience.briefs([me])).get(me);
    if (mentions.length) {
      await this.notifications.notify({ userIds: await this.audience.userIds(mentions), type: 'feed.comment.mention', title: `${author?.name ?? 'Someone'} mentioned you on “${p.title}”`, body: body.slice(0, 160), link: `/feed?post=${id}`, from: author?.name ?? 'Company feed' });
    }
    const notifyAuthor = p.authorEmployeeId !== me && !mentions.includes(p.authorEmployeeId);
    const notifyParent = parent && parent.authorEmployeeId !== me && parent.authorEmployeeId !== p.authorEmployeeId && !mentions.includes(parent.authorEmployeeId) ? parent.authorEmployeeId : null;
    const targets = [notifyAuthor ? p.authorEmployeeId : null, notifyParent].filter((x): x is string => !!x);
    if (targets.length) {
      await this.notifications.notify({ userIds: await this.audience.userIds(targets), type: 'feed.comment.onMyPost', title: `${author?.name ?? 'Someone'} commented on “${p.title}”`, body: body.slice(0, 160), link: `/feed?post=${id}`, from: author?.name ?? 'Company feed' });
    }
    return this.comments(id);
  }

  async deleteComment(commentId: string): Promise<{ ok: true; commentCount: number }> {
    const v = this.viewer();
    const c = await this.prisma.postComment.findFirst({ where: { id: commentId, deletedAt: null } });
    if (!c) throw notFound('Comment');
    const mine = !!v.me && c.authorEmployeeId === v.me;
    if (!mine && !v.publisher) throw forbidden('Only the author or HR can delete this comment');
    const commentCount = await this.prisma.$transaction(async (tx) => {
      // Two deletes racing (author + HR, or a double click): only the one that flips deletedAt decrements.
      const r = await tx.postComment.updateMany({ where: { id: commentId, deletedAt: null }, data: { deletedAt: new Date() } });
      if (r.count === 1) return (await tx.post.update({ where: { id: c.postId }, data: { commentCount: { decrement: 1 } }, select: { commentCount: true } })).commentCount;
      return (await tx.post.findUniqueOrThrow({ where: { id: c.postId }, select: { commentCount: true } })).commentCount;
    });
    if (!mine) await this.audit.record({ action: 'feed.comment.delete', entity: 'PostComment', entityId: commentId, meta: { postId: c.postId } });
    this.realtime.toTenant(currentTenantId(), 'feed:comment', { postId: c.postId, commentCount });
    return { ok: true, commentCount: Math.max(0, commentCount) };
  }

  // ── Sidebar ──────────────────────────────────────────────────────────────

  async sidebar(): Promise<FeedSidebar> {
    const today = todayKey();
    const month = today.slice(0, 7);
    if (!kudosEnabled(currentRegion())) {
      // India: a month's winner is announced early the next month, so the card shows the latest
      // award (not only this month's) with the two before it.
      const recent = await this.prisma.eotmAward.findMany({ where: { revokedAt: null, month: { lte: month } }, orderBy: { month: 'desc' }, take: 3 });
      const names = await this.audience.briefs(recent.map((a) => a.employeeId));
      const [top, ...rest] = recent;
      return {
        eotm: top
          ? {
              month: monthLabel(top.month),
              name: names.get(top.employeeId)?.name ?? '—',
              citation: top.citation,
              certificateId: top.certificateId,
              photoFileId: names.get(top.employeeId)?.photoFileId ?? null,
              designation: names.get(top.employeeId)?.designation ?? null,
            }
          : null,
        lastEotm: null,
        previousEotm: rest.map((a) => ({ month: monthLabel(a.month), name: names.get(a.employeeId)?.name ?? '—', photoFileId: names.get(a.employeeId)?.photoFileId ?? null })),
        kudosThisWeek: [],
      };
    }
    const awards = await this.prisma.eotmAward.findMany({ where: { revokedAt: null, month: { lte: month } }, orderBy: { month: 'desc' }, take: 1 });
    // "Employee of the month" is this month's award only; an older one is shown as "Last: …" (L3).
    const latest = awards[0] ?? null;
    const award = latest?.month === month ? latest : null;
    const last = latest && !award ? latest : null;
    // "Kudos this week" = since Monday 00:00 IST, not a rolling 7 days (L4).
    const since = istInstant(weekStartKey(today), '00:00');
    const kudos = await this.prisma.kudos.findMany({ where: { revokedAt: null, createdAt: { gte: since }, badge: { system: false } }, include: { badge: true }, orderBy: { createdAt: 'desc' }, take: 5 });
    const people = await this.audience.briefs([latest?.employeeId, ...kudos.map((k) => k.recipientEmployeeId)]);
    return {
      eotm: award ? { month: monthLabel(award.month), name: people.get(award.employeeId)?.name ?? '—', citation: award.citation, certificateId: award.certificateId } : null,
      lastEotm: last ? { month: monthLabel(last.month), name: people.get(last.employeeId)?.name ?? '—' } : null,
      kudosThisWeek: kudos.map((k) => ({ id: k.id, text: `${k.badge.name} → ${shortName(people.get(k.recipientEmployeeId)?.name ?? '—')}` })),
    };
  }

  // ── Registry hooks ───────────────────────────────────────────────────────

  /**
   * Images and covers of published posts are visible to everyone in the tenant (and an author
   * sees those of their own drafts). Only a real cover / <img src="/api/v1/files/:id"> reference
   * counts (not a text mention or a longer id that merely contains this one), and only for a
   * file of the type checkImages accepts — so a post can't be used to expose a payslip or ID.
   */
  async canOpenFile(fileId: string): Promise<boolean> {
    const ctx = requireContext();
    if (!hasPerm(ctx, 'feed.view')) return false;
    const rows = await this.prisma.post.findMany({
      where: {
        deletedAt: null,
        // Reviewers see the images of posts waiting for review.
        OR: [{ status: 'PUBLISHED' }, { authorEmployeeId: ctx.employeeId ?? '__none__' }, ...(hasPerm(ctx, 'feed.publish') ? [{ status: 'PENDING_REVIEW' as const }] : [])],
        AND: [{ OR: [{ coverFileId: fileId }, { bodyHtml: { contains: `/api/v1/files/${fileId}` } }] }],
      },
      select: { coverFileId: true, bodyHtml: true },
      take: 20,
    });
    if (!rows.some((p) => postUsesFile(p, fileId))) return false;
    const f = await this.prisma.fileObject.findFirst({ where: { id: fileId }, select: { mime: true, size: true } });
    return !!f && isFeedImageType(f.mime) && f.size <= FEED_IMAGE_MAX_BYTES;
  }

  async search(q: string) {
    const rows = await this.prisma.post.findMany({ where: { status: 'PUBLISHED', deletedAt: null, ...(kudosEnabled(currentRegion()) ? {} : { NOT: { kind: 'KUDOS' } }), OR: [{ title: { contains: q, mode: 'insensitive' } }, { excerpt: { contains: q, mode: 'insensitive' } }] }, orderBy: { publishedAt: 'desc' }, take: 6 });
    return rows.map((p) => ({ type: 'Feed', id: p.id, title: p.title, subtitle: FEED_KIND_LABEL[p.kind], link: `/feed?post=${p.id}` }));
  }
}
