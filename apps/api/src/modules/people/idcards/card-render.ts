import sharp from 'sharp';
import QRCode from 'qrcode';
import { applyTextCase, fillIdCardText, idCardShapePath,idCardBgPlacement, idCardFontAvg, idCardFontCss, idCardDrawOrder, idCardShrinks, idCardPhotoPlacement, layoutIdCardText, DEFAULT_ID_CARD_BG_FIT, DEFAULT_ID_CARD_PHOTO_FRAME, type IdCardBgFit, type IdCardElement } from '@lexisora/shared';

/**
 * Card rendering shared by ID cards and visiting cards: template elements (mm) → SVG →
 * PNG (sharp, 300 DPI) → PDF pages (pdfkit embeds the PNG). One renderer keeps the
 * designer preview, PNG downloads and print PDFs consistent.
 */

export const PX_PER_MM_300DPI = 300 / 25.4;
export const PT_PER_MM = 72 / 25.4;

export type CardImages = { /** a styled QR for particular QR elements, by element id */ qrStyled?: Record<string, string | null>; photo?: string | null; photoSize?: { w: number; h: number } | null; qr?: string | null; logo?: string | null; bg?: string | null; /** the background picture's own size and how it sits on the card */ bgSize?: { w: number; h: number } | null; bgFit?: IdCardBgFit | null; /** uploaded pictures by file id, for IMAGE elements */ custom?: Record<string, string | null> };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

// Arial and Times New Roman (Liberation on the server has identical letter widths), so the designer and the printed card agree.
const FAMILY = { serif: "'Times New Roman', 'Liberation Serif', Times, serif", sans: "Arial, 'Liberation Sans', Helvetica, sans-serif" };

/** Rough text width in mm for auto-shrinking long names (avg glyph ≈ 0.52 em). */
export function estimateTextWidthMm(text: string, sizePt: number): number {
  return text.length * sizePt * 0.52 * (25.4 / 72);
}

export function fitFontSize(text: string, sizePt: number, widthMm: number): number {
  const w = estimateTextWidthMm(text, sizePt);
  if (w <= widthMm || !text) return sizePt;
  return Math.max(5, Math.floor((sizePt * widthMm) / w * 10) / 10);
}

/** A date as dd/mm/yyyy for the card (from a yyyy-mm-dd key). */
export function cardDate(dateKey: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateKey ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/** A mobile number without the India country code: "+91 98250 14525" and "919825014525" become "98250 14525" and "9825014525". */
export function cardMobile(phone: string | null | undefined): string | null {
  const t = (phone ?? '').trim();
  if (!t) return null;
  const stripped = t.replace(/^(\+|00)\s*91[\s-]*/, '');
  if (stripped !== t) return stripped || null;
  const digits = t.replace(/\D/g, '');
  return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : t;
}

/** Resolve an element's display text: `text` acts as a label prefix for bound fields. */
export function elementText(el: IdCardElement, data: Record<string, string | null | undefined>): string {
  const t = rawElementText(el, data);
  return el.type === 'TEXT' || el.type === 'STATIC' ? applyTextCase(t, el.textCase) : t;
}

function rawElementText(el: IdCardElement, data: Record<string, string | null | undefined>): string {
  if (el.type === 'STATIC') return fillIdCardText(el.text ?? '', data);
  if (el.type === 'SIGNATURE') return el.text || 'Authorised signatory';
  if (el.binding) {
    const v = data[el.binding];
    return v ? `${fillIdCardText(el.text ?? '', data)}${v}` : '';
  }
  return fillIdCardText(el.text ?? '', data);
}

export function renderCardSvg(
  side: { widthMm: number; heightMm: number; elements: IdCardElement[] },
  data: Record<string, string | null | undefined>,
  images: CardImages,
  pxPerMm = PX_PER_MM_300DPI,
): string {
  const W = Math.round(side.widthMm * pxPerMm);
  const H = Math.round(side.heightMm * pxPerMm);
  const m = (v: number) => (v * pxPerMm).toFixed(2);
  const parts: string[] = [`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`];
  if (images.bg) {
    if (images.bgSize) {
      const r = idCardBgPlacement(images.bgSize, { w: side.widthMm, h: side.heightMm }, images.bgFit ?? DEFAULT_ID_CARD_BG_FIT);
      parts.push(`<image href="${images.bg}" x="${m(r.x)}" y="${m(r.y)}" width="${m(r.w)}" height="${m(r.h)}" preserveAspectRatio="none"/>`);
    } else parts.push(`<image href="${images.bg}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`);
  }
  const els = idCardDrawOrder(side.elements);
  for (const el of els) {
    const x = el.xMm;
    const y = el.yMm;
    const w = el.wMm;
    const h = el.hMm;
    switch (el.type) {
      case 'SHAPE': {
        // Plain rectangle (as before), or a rounded rectangle / polygon, filled flat or with a diagonal gradient.
        if (!el.points?.length && !el.radius && !el.fill2) {
          parts.push(`<rect x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}" fill="${el.fill ?? '#b68235'}"/>`);
          break;
        }
        let fill = el.fill ?? '#b68235';
        if (el.fill2) {
          const gid = `sg-${el.id.replace(/[^A-Za-z0-9_-]/g, '')}`;
          parts.push(`<defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${fill}"/><stop offset="1" stop-color="${el.fill2}"/></linearGradient></defs>`);
          fill = `url(#${gid})`;
        }
        parts.push(`<path transform="translate(${m(x)} ${m(y)})" d="${idCardShapePath(el, w * pxPerMm, h * pxPerMm, (el.radius ?? 0) * pxPerMm)}" fill="${fill}"/>`);
        break;
      }
      case 'PHOTO':
        if (images.photo && images.photoSize) {
          const r = idCardPhotoPlacement(images.photoSize, { w, h }, el.photo ?? DEFAULT_ID_CARD_PHOTO_FRAME);
          const cid = `ph-${el.id.replace(/[^A-Za-z0-9_-]/g, '')}`;
          parts.push(`<clipPath id="${cid}"><rect x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}"/></clipPath>`);
          parts.push(`<image href="${images.photo}" x="${m(x + r.x)}" y="${m(y + r.y)}" width="${m(r.w)}" height="${m(r.h)}" preserveAspectRatio="none" clip-path="url(#${cid})"/>`);
        } else if (images.photo) {
          parts.push(`<image href="${images.photo}" x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}" preserveAspectRatio="xMidYMid slice"/>`);
        } else {
          parts.push(`<rect x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}" fill="none" stroke="#9a9696" stroke-dasharray="6 5" stroke-width="2"/>`);
          parts.push(`<text x="${m(x + w / 2)}" y="${m(y + h / 2)}" font-family="${FAMILY.sans}" font-size="${m(2.6)}" fill="#9a9696" text-anchor="middle" dominant-baseline="middle">Photo</text>`);
        }
        break;
      case 'QR':
        if (images.qrStyled?.[el.id] ?? images.qr) parts.push(`<image href="${images.qrStyled?.[el.id] ?? images.qr}" x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}"/>`);
        else parts.push(`<rect x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}" fill="none" stroke="#9a9696" stroke-dasharray="6 5" stroke-width="2"/>`);
        break;
      case 'IMAGE': {
        const src = el.fileId ? images.custom?.[el.fileId] : null;
        if (src) parts.push(`<image href="${src}" x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}" preserveAspectRatio="xMidYMid meet"/>`);
        break;
      }
      case 'LOGO':
        if (images.logo) {
          parts.push(`<image href="${images.logo}" x="${m(x)}" y="${m(y)}" width="${m(w)}" height="${m(h)}" preserveAspectRatio="xMidYMid meet"/>`);
          break;
        }
      // falls through: no logo uploaded → tenant name as text
      // eslint-disable-next-line no-fallthrough
      case 'TEXT':
      case 'STATIC':
      case 'SIGNATURE': {
        const font = { size: 10, weight: 'normal', color: '#201f1d', align: 'center', family: 'sans', ...(el.font ?? {}) } as Required<NonNullable<IdCardElement['font']>>;
        const raw = el.type === 'LOGO' ? (data['tenant.name'] ?? '') : elementText(el, data);
        if (el.type === 'SIGNATURE') {
          parts.push(`<line x1="${m(x)}" y1="${m(y)}" x2="${m(x + w)}" y2="${m(y)}" stroke="#d7d3d3" stroke-width="2"/>`);
        }
        if (!raw) break;
        const { lines, sizePt } = layoutIdCardText(raw, font.size, w, h, idCardShrinks(el), idCardFontAvg(font.family));
        const sizeMm = sizePt * (25.4 / 72);
        const anchor = font.align === 'left' ? 'start' : font.align === 'right' ? 'end' : 'middle';
        const tx = font.align === 'left' ? x : font.align === 'right' ? x + w : x + w / 2;
        const lineH = sizeMm * 1.25;
        const va = el.valign ?? 'MIDDLE';
        const top = el.type === 'SIGNATURE' ? y + 1 : va === 'TOP' ? y + lineH / 2 : va === 'BOTTOM' ? y + h - lineH / 2 - lineH * (lines.length - 1) : y + h / 2 - (lineH * (lines.length - 1)) / 2;
        lines.forEach((ln, i) => {
          const ty = top + i * lineH;
          parts.push(
            `<text x="${m(tx)}" y="${m(ty)}" font-family="${idCardFontCss(font.family)}" font-size="${m(sizeMm)}" font-weight="${font.weight}" fill="${font.color}" text-anchor="${anchor}" dominant-baseline="${el.type === 'SIGNATURE' ? 'hanging' : 'middle'}">${esc(ln)}</text>`,
          );
        });
        break;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
}

export async function svgToPng(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: 72 }).png().toBuffer();
}

/** Pixel size of an image given as a data URL (null if it can't be read). */
export async function dataUrlSize(url: string | null): Promise<{ w: number; h: number } | null> {
  if (!url) return null;
  try {
    const meta = await sharp(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')).metadata();
    return meta.width && meta.height ? { w: meta.width, h: meta.height } : null;
  } catch {
    return null;
  }
}

export async function qrDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, { margin: 0, width: 360, errorCorrectionLevel: 'M', color: { dark: '#201f1dff', light: '#ffffffff' } });
}

/** A colour made darker (0 to 1, lower = darker) so a QR drawn in it keeps enough contrast to scan. */
export function darkenHex(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * factor))).toString(16).padStart(2, '0');
  return `#${ch(n >> 16)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

/**
 * A QR in the company colours: square modules in a diagonal gradient (`from` top-left to `to` bottom-right) on a white rounded tile
 * with its own clear margin, and a white rounded spot in the centre that holds the logo. Error correction is Q (25%), the centre
 * covers about 6% of the code, so it still scans. Returns a PNG data URL.
 */
export async function brandedQrDataUrl(text: string, o: { from: string; to: string; logo?: string | null }): Promise<string> {
  const q = QRCode.create(text, { errorCorrectionLevel: 'Q' });
  const n = q.modules.size;
  const margin = 4;
  const total = n + margin * 2;
  const box = Math.max(7, Math.round(n * 0.26));
  const c0 = Math.floor((n - box) / 2);
  const inBox = (r: number, c: number) => r >= c0 && r < c0 + box && c >= c0 && c < c0 + box;
  let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.modules.get(r, c) && !inBox(r, c)) path += `M${c + margin} ${r + margin}h1v1h-1z`;
  const u = 20;
  const spot = c0 + margin;
  const logo = o.logo ? `<image href="${o.logo}" x="${spot + 0.6}" y="${spot + 0.6}" width="${box - 1.2}" height="${box - 1.2}" preserveAspectRatio="xMidYMid meet"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${total * u}" height="${total * u}" viewBox="0 0 ${total} ${total}"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${margin}" y1="${margin}" x2="${margin + n}" y2="${margin + n}"><stop offset="0" stop-color="${o.from}"/><stop offset="1" stop-color="${o.to}"/></linearGradient></defs><rect width="${total}" height="${total}" rx="${margin * 0.7}" fill="#ffffff"/><path d="${path}" fill="url(#g)" shape-rendering="crispEdges"/><rect x="${spot}" y="${spot}" width="${box}" height="${box}" rx="1.6" fill="#ffffff"/>${logo}</svg>`;
  const png = await sharp(Buffer.from(svg), { density: 72 }).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Image bytes → data URL (resized so SVGs stay small). */
export async function toDataUrl(buf: Buffer, maxPx = 700): Promise<string | null> {
  try {
    const out = await sharp(buf).rotate().resize(maxPx, maxPx, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return `data:image/png;base64,${out.toString('base64')}`;
  } catch {
    return null;
  }
}

// ── Seeded ID card templates ──────────────────────────────────────────────

type El = IdCardElement;
const t = (id: string, binding: El['binding'], x: number, y: number, w: number, h: number, size: number, extra: Partial<El> = {}, font: Partial<NonNullable<El['font']>> = {}): El => ({
  id,
  type: 'TEXT',
  binding,
  xMm: x,
  yMm: y,
  wMm: w,
  hMm: h,
  z: 1,
  font: { size, weight: 'normal', color: '#201f1d', align: 'center', family: 'sans', ...font },
  ...extra,
});

export function classicPortrait(): { front: El[]; back: El[] } {
  return {
    front: [
      t('company', 'tenant.name', 2, 2.5, 49.98, 7, 13, { label: 'Company name' }, { family: 'serif' }),
      { id: 'rule', type: 'SHAPE', label: 'Accent rule', xMm: 0, yMm: 10.6, wMm: 53.98, hMm: 0.6, fill: '#b68235', z: 0 },
      { id: 'photo', type: 'PHOTO', label: 'Photo', binding: 'employee.photo', xMm: 16, yMm: 16.5, wMm: 22, hMm: 25.6, z: 1 },
      t('name', 'employee.full_name', 2, 44.5, 49.98, 8, 22, { label: 'Full name' }, { family: 'serif' }),
      t('designation', 'employee.designation', 2, 52, 49.98, 5, 9, { label: 'Designation' }, { color: '#605d5d' }),
      t('code', 'employee.code_blood', 2, 58.5, 49.98, 5, 9, { label: 'Employee ID · Blood group' }),
      { id: 'bar', type: 'SHAPE', label: 'Footer bar', xMm: 0, yMm: 83.3, wMm: 53.98, hMm: 2.3, fill: '#e3c79a', z: 0 },
    ],
    back: [
      { id: 'qr', type: 'QR', label: 'QR code', binding: 'qr.verify_url', xMm: 16.5, yMm: 6, wMm: 21, hMm: 21, z: 1 },
      t('found', null, 3, 31, 47.98, 4, 7.5, { type: 'STATIC', text: 'If found, please return to', label: 'Return note' }),
      t('return', 'settings.return_address', 3, 37, 47.98, 8, 7.5, { label: 'Return address' }),
      t('emergency', 'settings.emergency_line', 3, 47, 47.98, 4, 7.5, { text: 'Emergency: ', label: 'Emergency contact' }),
      t('sign', null, 5, 76, 43.98, 5, 7.5, { type: 'SIGNATURE', text: 'Authorised signatory', label: 'Signature' }),
    ],
  };
}

/** A polygon over a box (default: the whole portrait card), points in % of the box, optional diagonal gradient. */
const poly = (id: string, label: string, points: [number, number][], fill: string, fill2: string | null = null, z = 0, box: [number, number, number, number] = [0, 0, 53.98, 85.6]): El => ({
  id,
  type: 'SHAPE',
  label,
  xMm: box[0],
  yMm: box[1],
  wMm: box[2],
  hMm: box[3],
  points,
  fill,
  fill2,
  z,
});

/** Brand colours of the "Brand diagonal" card: magenta, cyan and a deep plum shade. */
const PINK = '#ef4fb4';
const PINK_DEEP = '#d6268f';
const PLUM = '#4a1f3d';
const CYAN = '#3cc3da';
const CYAN_DEEP = '#1494b5';

/**
 * Portrait card in the company style: magenta and cyan diagonal bands on white, logo top left, photo, the name on a white
 * ribbon, the designation on a magenta tab and a branded QR. Back: personal details in cyan / magenta and the company
 * name and address on a magenta band.
 */
export function brandDiagonal(): { front: El[]; back: El[] } {
  const label = (id: string, text: string, y: number): El => t(id, null, 4, y, 18.3, 4.5, 7, { type: 'STATIC', text, label: `${text} label`, shrink: true }, { align: 'left', color: CYAN_DEEP, weight: 'bold', family: 'montserrat' });
  const colon = (id: string, y: number): El => t(id, null, 22.6, y, 1.6, 4.5, 7, { type: 'STATIC', text: ':', label: 'Colon' }, { align: 'left', color: CYAN_DEEP, weight: 'bold', family: 'montserrat' });
  const value = (id: string, binding: El['binding'], y: number, h = 4.5, extra: Partial<El> = {}): El => t(id, binding, 25, y, 24, h, 7.5, { label: `${id} value`, ...extra }, { align: 'left', color: PINK_DEEP, weight: 'bold', family: 'montserrat' });
  return {
    front: [
      poly('sweep', 'Magenta sweep', [[47, 0], [100, 0], [100, 100], [92, 100]], PINK, PLUM),
      poly('band', 'Cyan band', [[30, 16], [44, 16], [100, 72], [100, 88]], CYAN, CYAN_DEEP),
      poly('shade', 'Plum shade', [[100, 60], [100, 100], [56, 100]], PINK_DEEP, PLUM),
      poly('foot-band', 'Cyan foot stripe', [[0, 84], [62, 70], [60, 74.5], [0, 90]], CYAN, CYAN_DEEP),
      poly('foot', 'Magenta foot', [[0, 90], [60, 74.5], [46, 100], [0, 100]], PINK, PLUM),
      { id: 'logo', type: 'LOGO', label: 'Logo', binding: 'tenant.logo', xMm: 3, yMm: 3, wMm: 28, hMm: 14, z: 1, font: { size: 11, weight: 'bold', color: PINK_DEEP, align: 'left', family: 'montserrat' } },
      { id: 'photo', type: 'PHOTO', label: 'Photo', binding: 'employee.photo', xMm: 5, yMm: 19, wMm: 29, hMm: 35, z: 1 },
      { id: 'ribbon-shadow', type: 'SHAPE', label: 'Name ribbon shadow', xMm: -2, yMm: 54.9, wMm: 50, hMm: 7.6, fill: '#d9dbe3', radius: 1.6, z: 2 },
      { id: 'ribbon', type: 'SHAPE', label: 'Name ribbon', xMm: -2, yMm: 54.3, wMm: 50, hMm: 7.6, fill: '#ffffff', radius: 1.6, z: 2 },
      t('name', 'employee.full_name', 2, 54.6, 43, 7, 13, { label: 'Full name', textCase: 'UPPER', z: 3 }, { color: PINK_DEEP, weight: 'bold', family: 'montserrat' }),
      poly('tab', 'Designation tab', [[0, 0], [100, 0], [86, 100], [0, 100]], PINK, PINK_DEEP, 2, [0, 63, 40, 6.2]),
      t('designation', 'employee.designation', 3, 63, 29, 6.2, 7.5, { label: 'Designation', textCase: 'UPPER', z: 3 }, { color: '#ffffff', weight: 'bold', align: 'left', family: 'montserrat' }),
      t('code', 'employee.emp_code', 3, 70, 30, 4, 7, { text: 'ID  ', label: 'Employee ID', z: 3 }, { color: PLUM, weight: 'bold', align: 'left', family: 'montserrat' }),
      { id: 'qr', type: 'QR', label: 'QR code', binding: 'qr.verify_url', qrStyle: 'BRANDED', xMm: 36.5, yMm: 67, wMm: 15.5, hMm: 15.5, z: 3 },
    ],
    back: [
      poly('top-sweep', 'Magenta corner', [[66, 0], [100, 0], [100, 30]], PINK, PLUM),
      poly('top-band', 'Cyan corner band', [[52, 0], [60, 0], [100, 40], [100, 48]], CYAN, CYAN_DEEP),
      { id: 'logo', type: 'LOGO', label: 'Logo', binding: 'tenant.logo', xMm: 3, yMm: 4, wMm: 27, hMm: 13, z: 1, font: { size: 11, weight: 'bold', color: PINK_DEEP, align: 'left', family: 'montserrat' } },
      label('l-blood', 'BLOOD', 22),
      colon('c-blood', 22),
      value('blood', 'employee.blood_group', 22),
      label('l-dob', 'D.O.B', 27.5),
      colon('c-dob', 27.5),
      value('dob', 'employee.dob', 27.5),
      label('l-address', 'ADDRESS', 33),
      colon('c-address', 33),
      value('address', 'employee.address', 33, 11, { valign: 'TOP', textCase: 'UPPER' }),
      label('l-mobile', 'MOBILE NO', 45),
      colon('c-mobile', 45),
      value('mobile', 'employee.mobile', 45),
      label('l-code', 'EMPLOYEE ID', 50.5),
      colon('c-code', 50.5),
      value('code', 'employee.emp_code', 50.5),
      t('emergency', 'settings.emergency_line', 4, 56.5, 46, 4, 6.5, { text: 'Emergency: ', label: 'Emergency contact' }, { align: 'left', color: PLUM, family: 'montserrat' }),
      poly('foot-band', 'Cyan stripe', [[0, 76], [100, 66], [100, 71], [0, 81]], CYAN, CYAN_DEEP),
      poly('foot', 'Magenta band', [[0, 81], [100, 71], [100, 100], [0, 100]], PINK, PLUM),
      t('company', 'tenant.name', 3, 70.5, 47.98, 5, 9, { label: 'Company name', textCase: 'UPPER', z: 1 }, { color: '#ffffff', weight: 'bold', family: 'montserrat' }),
      t('company-address', 'tenant.address', 4, 75.5, 45.98, 8, 6.5, { label: 'Company address', textCase: 'UPPER', z: 1 }, { color: '#ffffff', family: 'montserrat' }),
    ],
  };
}

export function landscapeMinimal(): { front: El[]; back: El[] } {
  return {
    front: [
      t('company', 'tenant.name', 4, 3, 77.6, 6, 11, { label: 'Company name' }, { family: 'serif', align: 'left' }),
      { id: 'rule', type: 'SHAPE', label: 'Accent rule', xMm: 4, yMm: 10, wMm: 77.6, hMm: 0.4, fill: '#b68235', z: 0 },
      { id: 'photo', type: 'PHOTO', label: 'Photo', binding: 'employee.photo', xMm: 4, yMm: 14, wMm: 24, hMm: 28, z: 1 },
      t('name', 'employee.full_name', 32, 16, 50, 8, 16, { label: 'Full name' }, { family: 'serif', align: 'left' }),
      t('designation', 'employee.designation', 32, 25, 50, 5, 9, { label: 'Designation' }, { align: 'left', color: '#605d5d' }),
      t('department', 'employee.department', 32, 30.5, 50, 5, 8, { label: 'Department' }, { align: 'left', color: '#605d5d' }),
      t('code', 'employee.code_blood', 32, 37, 50, 5, 9, { label: 'Employee ID · Blood group' }, { align: 'left' }),
    ],
    back: [
      { id: 'qr', type: 'QR', label: 'QR code', binding: 'qr.verify_url', xMm: 4, yMm: 12, wMm: 26, hMm: 26, z: 1 },
      t('found', null, 34, 12, 48, 4, 7.5, { type: 'STATIC', text: 'If found, please return to', label: 'Return note' }, { align: 'left' }),
      t('return', 'settings.return_address', 34, 17, 48, 8, 7.5, { label: 'Return address' }, { align: 'left' }),
      t('emergency', 'settings.emergency_line', 34, 27, 48, 4, 7.5, { text: 'Emergency: ', label: 'Emergency contact' }, { align: 'left' }),
      t('sign', null, 34, 42, 44, 5, 7, { type: 'SIGNATURE', text: 'Authorised signatory', label: 'Signature' }, { align: 'left' }),
    ],
  };
}
