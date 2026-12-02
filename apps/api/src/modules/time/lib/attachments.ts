/**
 * Uploaded-file checks for time attachments (attendance-correction documents, ID-check photos).
 * Same rule as leave's supporting document (LeaveRequestsService.checkAttachment): the file must be one
 * the current user uploaded themselves, of an allowed type and size. Otherwise anyone could attach
 * another user's private file and the file-access rules (who may open a correction's attachment / an
 * ID-check photo) would hand it to the approver or the checked employee.
 */
import { LEAVE_ATTACHMENT_ACCEPT, LEAVE_ATTACHMENT_MAX_BYTES } from '@lexisora/shared';

export type UploadedFileLike = { ownerUserId: string | null; mime: string; size: number } | null;
export type AttachmentRule = { accept: string[]; maxBytes: number; typesLabel: string };

/** Correction documents: PDF or image, up to 10 MB (as leave documents). */
export const CORRECTION_ATTACHMENT: AttachmentRule = { accept: LEAVE_ATTACHMENT_ACCEPT.split(','), maxBytes: LEAVE_ATTACHMENT_MAX_BYTES, typesLabel: 'a PDF or an image (PNG, JPG, WebP)' };
/** ID-check photos: images only (the desk camera / upload). */
export const IDCHECK_PHOTO: AttachmentRule = { accept: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: LEAVE_ATTACHMENT_MAX_BYTES, typesLabel: 'an image (PNG, JPG, WebP)' };

/** The user-facing error, or null when the file may be attached. */
export function attachmentError(f: UploadedFileLike, userId: string | null | undefined, rule: AttachmentRule): string | null {
  if (!f || !userId || f.ownerUserId !== userId) return 'The attached file was not found · upload it again';
  if (!rule.accept.includes(f.mime)) return `Attach the file as ${rule.typesLabel}`;
  if (f.size > rule.maxBytes) return `The file is larger than ${Math.round(rule.maxBytes / 1024 / 1024)} MB`;
  return null;
}
