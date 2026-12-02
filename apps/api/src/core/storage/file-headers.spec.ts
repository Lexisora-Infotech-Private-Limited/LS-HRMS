import { describe, expect, it } from 'vitest';
import { FILE_CSP, PDF_CSP, fileResponseHeaders, isInlineSafe } from './file-headers';

describe('stored file response headers', () => {
  it('serves photos, PDFs, videos and plain text inline', () => {
    for (const m of ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'application/pdf', 'video/mp4', 'video/webm', 'text/plain', 'text/plain; charset=utf-8', 'IMAGE/PNG']) {
      expect(isInlineSafe(m)).toBe(true);
    }
    const h = fileResponseHeaders('image/png', 'team photo.png');
    expect(h['Content-Type']).toBe('image/png');
    expect(h['Content-Disposition']).toBe('inline; filename="team%20photo.png"');
  });

  it('downloads SVG, HTML and every other type as an attachment', () => {
    for (const m of ['image/svg+xml', 'text/html', 'text/csv', 'application/zip', 'application/msword', 'application/xhtml+xml', '', null]) {
      expect(isInlineSafe(m)).toBe(false);
    }
    const svg = fileResponseHeaders('image/svg+xml', 'evil.svg');
    expect(svg['Content-Disposition']).toBe('attachment; filename="evil.svg"');
    expect(svg['Content-Type']).toBe('image/svg+xml');
    expect(fileResponseHeaders(null, 'x')['Content-Type']).toBe('application/octet-stream');
  });

  it('always sends nosniff and a script-blocking CSP (sandboxed except PDFs)', () => {
    for (const m of ['image/svg+xml', 'image/png', 'text/plain', 'application/zip']) {
      const h = fileResponseHeaders(m, 'f');
      expect(h['X-Content-Type-Options']).toBe('nosniff');
      expect(h['Content-Security-Policy']).toBe(FILE_CSP);
    }
    expect(FILE_CSP).toContain('sandbox');
    expect(FILE_CSP).toContain("default-src 'none'");
    const pdf = fileResponseHeaders('application/pdf', 'policy.pdf');
    expect(pdf['X-Content-Type-Options']).toBe('nosniff');
    expect(pdf['Content-Security-Policy']).toBe(PDF_CSP);
    expect(PDF_CSP).toContain("default-src 'none'");
    expect(PDF_CSP).not.toContain('sandbox');
  });

  it('keeps quotes and line breaks out of the filename header', () => {
    expect(fileResponseHeaders('text/csv', 'a"b\r\nc.csv')['Content-Disposition']).toBe('attachment; filename="a%22b%0D%0Ac.csv"');
  });
});
