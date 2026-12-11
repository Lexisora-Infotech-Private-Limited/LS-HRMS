import { escapeHtml } from './reset-password-email';

/**
 * HTML part for a mail that only has plain text, so links arrive as clickable links instead of a
 * raw URL. The URL itself is not shown in the HTML (it stays in the plain-text part only):
 *   "Open the scorecard: https://…"  → link labelled "Open the scorecard"
 *   a line that is only a URL        → an "Open link" button
 *   a URL inside a sentence          → link labelled "this link"
 */
const ACCENT = '#1e4fd8';
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

const anchor = (href: string, label: string) =>
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="color:${ACCENT};font-weight:600;text-decoration:underline;">${label}</a>`;

const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 10px 0;"><tr><td bgcolor="${ACCENT}" style="border-radius:6px;background-color:${ACCENT};">` +
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="display:inline-block;padding:10px 24px;font-family:${FONT};font-size:14px;font-weight:bold;line-height:18px;color:#ffffff;text-decoration:none;border-radius:6px;">${label}</a>` +
  `</td></tr></table>`;

type Piece = { kind: 'text'; html: string } | { kind: 'button'; html: string };

function lineToPiece(line: string): Piece {
  const trimmed = line.trim();
  // The whole line is one URL → a button.
  if (/^https?:\/\/\S+$/.test(trimmed)) return { kind: 'button', html: button(trimmed, 'Open link') };
  // "Label: URL" at the end of a line → the label becomes the button.
  const labelled = /^(.*\S)\s*:\s*(https?:\/\/\S+)$/.exec(trimmed);
  if (labelled && !/https?:\/\//.test(labelled[1]!)) return { kind: 'button', html: button(labelled[2]!, escapeHtml(labelled[1]!)) };
  // A URL inside a sentence → "this link".
  let out = '';
  let last = 0;
  for (const m of line.matchAll(URL_RE)) {
    out += escapeHtml(line.slice(last, m.index)) + anchor(m[0], 'this link');
    last = m.index! + m[0].length;
  }
  return { kind: 'text', html: out + escapeHtml(line.slice(last)) };
}

export function textToHtml(text: string): string {
  const blocks: string[] = [];
  for (const para of text.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    let lines: string[] = [];
    const flush = () => {
      if (lines.length) blocks.push(`<p style="margin:0 0 14px 0;">${lines.join('<br/>')}</p>`);
      lines = [];
    };
    for (const line of para.split('\n')) {
      const piece = lineToPiece(line);
      if (piece.kind === 'button') {
        flush();
        blocks.push(piece.html);
      } else lines.push(piece.html);
    }
    flush();
  }
  return `<div style="font-family:${FONT};font-size:15px;line-height:23px;color:#2d2b2b;">${blocks.join('')}</div>`;
}
