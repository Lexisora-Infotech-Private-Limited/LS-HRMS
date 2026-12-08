import type { Pdf } from '../../../core/pdf/pdf.service';

/** Brand palette of the Lexisora Employee of the Month certificate (company template). */
const C = {
  navy: '#16205c',
  gold: '#c9a227',
  goldDeep: '#a8771a',
  goldText: '#b07d1e',
  blue: '#0b4fa8',
  blueLight: '#2f8be6',
  pink: '#f0388f',
  pinkDeep: '#cc1670',
};

export type EotmCertificateInput = {
  /** Company name in the heading (legal name, e.g. "Lexisora Infotech Private Limited"). */
  company: string;
  holderName: string;
  /** "November 2026". */
  monthLabel: string;
  signatoryName: string;
  signatoryTitle: string;
  issuedOn: string;
  verifyCode: string;
  qr: Buffer;
  /** PNG / JPEG logo bytes (omitted when the workspace has none pdfkit can embed). */
  logo?: Buffer | null;
};

/**
 * India Employee of the Month certificate in the company's own design: gold double border,
 * blue (top right) and pink (bottom left) swooshes, a gold seal, the logo, a boxed title and
 * the standard recognition text. A small QR keeps it verifiable. A4 landscape.
 */
export function drawEotmCertificate(doc: Pdf, d: EotmCertificateInput) {
  const W = doc.page.width;
  const H = doc.page.height;
  const centre = (text: string, y: number, opts: PDFKit.Mixins.TextOptions = {}) => doc.text(text, 60, y, { width: W - 120, align: 'center', ...opts });

  // Gold double border.
  doc.save();
  doc.rect(20, 20, W - 40, H - 40).lineWidth(2.2).strokeColor(C.gold).stroke();
  doc.rect(28, 28, W - 56, H - 56).lineWidth(0.8).strokeColor(C.gold).stroke();
  doc.restore();

  // Top-right blue swoosh with a lighter inner wave and a gold edge.
  doc.save();
  const blue = doc.linearGradient(W - 300, 0, W, 260).stop(0, C.blueLight).stop(1, C.blue);
  doc.moveTo(W - 290, 0).bezierCurveTo(W - 160, 8, W - 55, 70, W, 250).lineTo(W, 0).closePath().fill(blue);
  doc.moveTo(W - 190, 0).bezierCurveTo(W - 100, 10, W - 35, 55, W, 150).lineTo(W, 0).closePath().fillOpacity(0.35).fill('#7cc4ff');
  doc.fillOpacity(1);
  doc.moveTo(W - 325, 0).bezierCurveTo(W - 180, 14, W - 62, 88, W, 290).lineWidth(2.6).strokeColor(C.gold).stroke();
  doc.restore();

  // Bottom-left pink swoosh with a gold edge.
  doc.save();
  const pink = doc.linearGradient(0, H - 260, 360, H).stop(0, C.pink).stop(1, C.pinkDeep);
  doc.moveTo(0, H - 245).bezierCurveTo(55, H - 110, 165, H - 30, 350, H).lineTo(0, H).closePath().fill(pink);
  doc.moveTo(0, H - 150).bezierCurveTo(40, H - 70, 110, H - 20, 220, H).lineTo(0, H).closePath().fillOpacity(0.3).fill('#ff8cc6');
  doc.fillOpacity(1);
  doc.moveTo(0, H - 282).bezierCurveTo(62, H - 128, 185, H - 38, 392, H).lineWidth(2.6).strokeColor(C.gold).stroke();
  doc.restore();

  drawSeal(doc, 108, 98);

  // Logo, company, title.
  let y = 40;
  if (d.logo) {
    try {
      doc.image(d.logo, W / 2 - 70, y, { fit: [140, 104], align: 'center', valign: 'center' });
    } catch {
      /* an unreadable logo just leaves the space empty */
    }
  }
  y = 150;
  doc.font('Times-Bold').fontSize(19).fillColor(C.navy);
  centre(d.company.toUpperCase(), y, { characterSpacing: 2.2 });
  doc.font('Times-Bold').fontSize(32).fillColor(C.goldText);
  centre('Certificate of Recognition', 178);

  // Boxed "EMPLOYEE OF THE MONTH".
  doc.save();
  doc.rect(W / 2 - 280, 226, 560, 62).lineWidth(1.5).strokeColor(C.gold).stroke();
  doc.restore();
  doc.font('Times-Bold').fontSize(38).fillColor(C.navy);
  centre('EMPLOYEE OF THE MONTH', 240);

  doc.font('Times-Italic').fontSize(15).fillColor(C.navy);
  centre('This certificate is proudly presented to', 308);
  doc.font('Times-BoldItalic').fontSize(42).fillColor(C.navy);
  centre(d.holderName, 328);
  doc.save();
  doc.moveTo(W / 2 - 185, 380).lineTo(W / 2 + 185, 380).lineWidth(1.2).strokeColor(C.gold).stroke();
  doc.restore();

  // Recognition text, with the month in bold italic.
  doc.fillColor(C.navy);
  centredRich(
    doc,
    [
      { text: 'In recognition of outstanding performance, dedication, and consistent excellence demonstrated during the month of', font: 'Times-Roman' },
      { text: d.monthLabel, font: 'Times-BoldItalic' },
      { text: `. Your hard work, positive attitude, and commitment to quality have made a valuable contribution to the success of ${d.company}. We proudly honour you as the Employee of the Month.`, font: 'Times-Roman', glue: true },
    ],
    { x: 95, y: 394, width: W - 190, size: 13.2, lineHeight: 19 },
  );

  // Signatory.
  doc.font('Times-Bold').fontSize(14).fillColor(C.navy);
  centre(d.signatoryName.toUpperCase(), 478, { characterSpacing: 0.5 });
  doc.font('Times-Roman').fontSize(9.5).fillColor(C.navy);
  centre(d.signatoryTitle.toUpperCase(), 498, { characterSpacing: 2 });

  doc.font('Times-Roman').fontSize(9.5).fillColor(C.navy);
  centre(`Issued ${d.issuedOn}  –  ${d.company}`, 530, { characterSpacing: 0.8 });

  // Verification QR, bottom right.
  doc.image(d.qr, W - 112, H - 126, { width: 58 });
  doc.font('Helvetica').fontSize(6.5).fillColor('#55607f').text(`Verify: ${d.verifyCode}`, W - 140, H - 64, { width: 114, align: 'center' });
}

type Run = { text: string; font: string; /** Join to the previous run without a space (punctuation). */ glue?: boolean };

/**
 * Word-wrapped, centred text mixing fonts. pdfkit's `continued` text mis-places runs on centred
 * lines, so this measures words itself and draws each line centred.
 */
function centredRich(doc: Pdf, runs: Run[], o: { x: number; y: number; width: number; size: number; lineHeight: number }) {
  doc.fontSize(o.size);
  type Word = { text: string; font: string; space: boolean };
  const words: Word[] = [];
  for (const r of runs) {
    r.text
      .split(/\s+/)
      .filter(Boolean)
      .forEach((t, i) => words.push({ text: t, font: r.font, space: !(i === 0 && r.glue) && words.length > 0 }));
  }
  const width = (w: Word) => doc.font(w.font).widthOfString(w.text);
  const spaceW = doc.font('Times-Roman').widthOfString(' ');
  const lines: Word[][] = [[]];
  let lineW = 0;
  for (const w of words) {
    const add = (lines[lines.length - 1]!.length && w.space ? spaceW : 0) + width(w);
    if (lineW + add > o.width && lines[lines.length - 1]!.length) {
      lines.push([{ ...w, space: false }]);
      lineW = width(w);
    } else {
      lines[lines.length - 1]!.push(w);
      lineW += add;
    }
  }
  lines.forEach((line, li) => {
    const total = line.reduce((s, w, i) => s + (i && w.space ? spaceW : 0) + width(w), 0);
    let x = o.x + (o.width - total) / 2;
    const y = o.y + li * o.lineHeight;
    line.forEach((w, i) => {
      if (i && w.space) x += spaceW;
      doc.font(w.font).text(w.text, x, y, { lineBreak: false });
      x += width(w);
    });
  });
}

/** Gold rosette seal with two ribbon tails. */
function drawSeal(doc: Pdf, x: number, y: number, scale = 0.8) {
  doc.save();
  // Drawn at full size around the origin, then scaled into place.
  doc.translate(x, y).scale(scale);
  const cx = 0;
  const cy = 0;
  // Ribbons.
  const rib = doc.linearGradient(cx - 30, cy, cx + 30, cy + 80).stop(0, '#f3d36b').stop(0.5, C.gold).stop(1, C.goldDeep);
  doc.polygon([cx - 14, cy + 20], [cx - 36, cy + 84], [cx - 24, cy + 76], [cx - 14, cy + 90], [cx + 2, cy + 26]).fill(rib);
  doc.polygon([cx + 14, cy + 20], [cx + 36, cy + 84], [cx + 24, cy + 76], [cx + 14, cy + 90], [cx - 2, cy + 26]).fill(rib);
  // Scalloped rosette.
  const pts: [number, number][] = [];
  const n = 28;
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 === 0 ? 46 : 41;
    const a = (Math.PI * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  const outer = doc.linearGradient(cx - 46, cy - 46, cx + 46, cy + 46).stop(0, '#f7dc7c').stop(0.5, '#c9971f').stop(1, '#f1cd5e');
  doc.polygon(...pts).fill(outer);
  // Medallion.
  const inner = doc.radialGradient(cx - 10, cy - 12, 4, cx, cy, 36).stop(0, '#fff4c2').stop(0.55, '#e6b93a').stop(1, '#a8771a');
  doc.circle(cx, cy, 35).fill(inner);
  doc.circle(cx, cy, 35).lineWidth(1.2).strokeColor('#fff1b8').stroke();
  doc.circle(cx, cy, 28).lineWidth(0.6).strokeColor('#b8861d').stroke();
  doc.restore();
}
