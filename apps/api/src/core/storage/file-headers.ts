/**
 * Response headers for stored files. Files are served from the app origin, so anything a user
 * uploaded must never run as a page there (stored XSS via SVG / HTML):
 * - only types browsers render without running script are served inline; everything else
 *   (SVG, CSV, Office files, zip, …) is a download (`Content-Disposition: attachment`);
 * - `nosniff` stops the browser guessing HTML out of a "text/plain" or image body;
 * - the CSP blocks scripts even if a file is opened directly. PDFs skip `sandbox` because the
 *   browsers' built-in PDF viewers refuse to render inside a sandboxed document (policies and
 *   bills are shown in iframes); PDF viewers do not run page script on our origin anyway.
 *
 * Images loaded through <img> / CSS ignore both Content-Disposition and the CSP, so photos,
 * chat thumbnails, feed and notice images still display (an SVG logo too).
 */
export const INLINE_SAFE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'video/mp4',
  'video/webm',
  'text/plain',
]);

export const FILE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
export const PDF_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'";

/** The bare MIME ("Image/SVG+XML; charset=utf-8" → "image/svg+xml"). */
export function baseMime(mime: string | null | undefined): string {
  return (mime ?? '').split(';')[0]!.trim().toLowerCase();
}

export function isInlineSafe(mime: string | null | undefined): boolean {
  return INLINE_SAFE_MIME.has(baseMime(mime));
}

export function fileResponseHeaders(mime: string | null | undefined, filename: string): Record<string, string> {
  const inline = isInlineSafe(mime);
  const pdf = baseMime(mime) === 'application/pdf';
  return {
    // Unknown / unsafe types download as raw bytes: never let the stored MIME turn into a page.
    'Content-Type': inline ? (mime as string) : baseMime(mime) || 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(filename)}"`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': pdf ? PDF_CSP : FILE_CSP,
  };
}
