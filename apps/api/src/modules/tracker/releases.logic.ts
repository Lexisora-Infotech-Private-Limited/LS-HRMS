import { z } from 'zod';

/** An http(s) server address, normalised: no trailing slash, no "/api/v1" suffix. */
export const httpUrl = z
  .string()
  .trim()
  .max(300)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'Must be an http(s) address')
  .transform((u) => u.replace(/\/+$/, '').replace(/\/api\/v1$/i, ''));

/** localhost / 127.x / ::1 / 0.0.0.0 — an address that only means "this PC". */
export function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0' || /^127\./.test(h);
  } catch {
    return true;
  }
}

/** The server built into the published installer, or null when unknown or loopback. */
export function releaseServerUrl(stored: string | null | undefined): string | null {
  const parsed = httpUrl.safeParse(stored ?? '');
  return parsed.success && !isLoopbackUrl(parsed.data) ? parsed.data : null;
}
