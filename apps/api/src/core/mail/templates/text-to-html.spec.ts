import { describe, expect, it } from 'vitest';
import { textToHtml } from './text-to-html';

const URL = 'https://hrms.example.com/board?task=AB-12&x=1';

describe('textToHtml', () => {
  it('"Label: URL" becomes a button with the label, never the raw URL as text', () => {
    const html = textToHtml(`Hi Ana,\n\nTask assigned\n\nOpen in Lexisora HRMS: ${URL}\n\n— Lexisora HRMS`);
    expect(html).toContain('href="https://hrms.example.com/board?task=AB-12&amp;x=1"');
    expect(html).toContain('>Open in Lexisora HRMS</a>');
    expect(html).not.toMatch(/>https?:\/\//);
  });

  it('a line that is only a URL becomes an "Open link" button', () => {
    const html = textToHtml(`Set your password here:\n${URL}`);
    expect(html).toContain('>Open link</a>');
    expect(html).not.toMatch(/>https?:\/\//);
    expect(html).not.toMatch(/<p[^>]*>(?:(?!<\/p>)[^])*<table/); // a button is never inside a paragraph
  });

  it('a URL inside a sentence becomes "this link"; text is escaped', () => {
    const html = textToHtml(`See ${URL} for <details>.`);
    expect(html).toContain('>this link</a> for &lt;details&gt;.');
  });
});
