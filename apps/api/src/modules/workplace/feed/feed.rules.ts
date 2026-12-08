import { designationShort, mentionTokens } from '@lexisora/shared';
import { dayMonth } from '../common/dates';
import { imageFileIds } from '../common/html';

/** Company feed rules (spec §3.5). Pure — unit tested. */

export const MAX_PINNED = 3;
export const FEED_PAGE = 10;
/** Posts published within this window share one "new posts" alert. */
export const ALERT_BATCH_MS = 15 * 60_000;

export type Person = { id: string; fullName: string; firstName: string };

/** Employee posts with HR review: India workspaces only. */
export const contributionsEnabled = (region: string) => region === 'IN';
/** An author can have at most this many posts waiting for review at once. */
export const MAX_IN_REVIEW = 5;

/** How the author sees their post: a draft HR sent back carries a review note. */
export function myPostState(p: { status: string; reviewNote: string | null }): 'DRAFT' | 'IN_REVIEW' | 'RETURNED' | 'LIVE' | 'ARCHIVED' {
  if (p.status === 'PENDING_REVIEW') return 'IN_REVIEW';
  if (p.status === 'PUBLISHED') return 'LIVE';
  if (p.status === 'ARCHIVED') return 'ARCHIVED';
  return p.reviewNote ? 'RETURNED' : 'DRAFT';
}

/**
 * Resolves "@Priya" / "@Priya Sharma" mentions to employee ids: an exact full-name match
 * wins, else a first name that only one person has.
 */
export function resolveMentions(body: string, people: Person[]): string[] {
  const out = new Set<string>();
  for (const token of mentionTokens(body)) {
    const t = token.toLowerCase();
    const full = people.filter((p) => p.fullName.toLowerCase() === t);
    if (full.length === 1) {
      out.add(full[0]!.id);
      continue;
    }
    const first = t.split(' ')[0]!;
    const byFirst = people.filter((p) => p.firstName.toLowerCase() === first);
    if (byFirst.length === 1) out.add(byFirst[0]!.id);
  }
  return [...out];
}

/** Card meta line: "CEO · 1 Sep", "Former employee · 20 Sep". */
export function postMeta(designation: string | null, publishedAt: Date | null, exited: boolean): string {
  const who = exited ? 'Former employee' : designationShort(designation);
  return publishedAt ? `${who} · ${dayMonth(publishedAt)}` : `${who} · Draft`;
}

export type PostState = { status: string; authorEmployeeId: string; kind: string };

/** Authors edit their drafts; publishers edit published posts (sets editedAt). System posts are not editable. */
export function canEditPost(p: PostState, me: string | null, publisher: boolean): boolean {
  // System posts (EOTM, Kudos, new-joiner Welcome) are generated, not edited; HR can still archive them.
  if (p.kind === 'EOTM' || p.kind === 'KUDOS' || p.kind === 'WELCOME' || p.kind === 'BIRTHDAY' || p.kind === 'ANNIVERSARY') return false;
  if (p.status === 'DRAFT') return !!me && p.authorEmployeeId === me && publisher;
  if (p.status === 'PUBLISHED') return publisher;
  return false;
}

/** Comments thread one level deep: a reply to a reply attaches to the top-level comment. */
export function threadParent(parent: { id: string; parentId: string | null } | null): string | null {
  if (!parent) return null;
  return parent.parentId ?? parent.id;
}

/**
 * Feed order: pinned first, then newest, then id (descending) so posts published in the same
 * millisecond keep a stable order and page 2 never repeats or skips one of page 1.
 * Must match FEED_ORDER_BY (the database order the list endpoint pages over).
 */
export function feedOrder<T extends { id: string; pinned: boolean; publishedAt: Date | null }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

export const FEED_ORDER_BY = [{ pinned: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }] as const;

/** What checkImages accepts for an inline image or cover: PNG/JPG/WebP/GIF up to 5 MB. */
export const FEED_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export function isFeedImageType(mime: string): boolean {
  return /^image\/(png|jpe?g|webp|gif)$/.test(mime);
}

/** True when the post uses `fileId` as its cover or as an inline image (exact id, not a prefix or text mention). */
export function postUsesFile(p: { coverFileId: string | null; bodyHtml: string }, fileId: string): boolean {
  return p.coverFileId === fileId || imageFileIds(p.bodyHtml).includes(fileId);
}
