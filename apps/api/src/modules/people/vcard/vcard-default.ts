import type { IdCardElement } from '@lexisora/shared';

/** 3.5 × 2 in visiting card (88.9 × 50.8 mm); PNG 1050 × 600 px at 300 DPI. */
export const W_MM = 88.9;
export const H_MM = 50.8;

const PINK = '#ef4fb4';
const PINK_DEEP = '#d6268f';
const PLUM = '#4a1f3d';
const CYAN = '#3cc3da';
const CYAN_DEEP = '#1494b5';
type El = IdCardElement;
const box: [number, number, number, number] = [0, 0, W_MM, H_MM];
const poly = (id: string, label: string, points: [number, number][], fill: string, fill2: string | null, z = 0, b = box): El => ({ id, type: 'SHAPE', label, xMm: b[0], yMm: b[1], wMm: b[2], hMm: b[3], points, fill, fill2, z });
const txt = (id: string, label: string, x: number, y: number, w: number, h: number, font: Partial<NonNullable<El['font']>>, extra: Partial<El> = {}): El => ({
  id,
  type: 'TEXT',
  label,
  xMm: x,
  yMm: y,
  wMm: w,
  hMm: h,
  z: 1,
  font: { size: 8, weight: 'normal', color: PLUM, align: 'left', family: 'montserrat', ...font },
  ...extra,
});

/**
 * Visiting card in the company style (matches the "Brand diagonal" ID card): white front with a magenta / plum panel and a
 * cyan band on the right holding the QR; name in magenta, designation on a magenta tab, email and mobile with cyan labels.
 * Back: magenta-to-plum with cyan corners, the logo on a white tile, company name and address.
 */
export function brandVisiting(): { front: El[]; back: El[] } {
  return {
    front: [
      poly('panel', 'Magenta panel', [[66, 0], [100, 0], [100, 100], [56, 100]], PINK, PLUM),
      poly('band', 'Cyan band', [[58, 0], [63.5, 0], [53.5, 100], [48, 100]], CYAN, CYAN_DEEP),
      { id: 'logo', type: 'LOGO', label: 'Logo', binding: 'tenant.logo', xMm: 5, yMm: 3.5, wMm: 30, hMm: 11, z: 1, font: { size: 11, weight: 'bold', color: PINK_DEEP, align: 'left', family: 'montserrat' } },
      txt('name', 'Full name', 5, 16.5, 40, 8, { size: 15, weight: 'bold', color: PINK_DEEP }, { binding: 'employee.full_name', textCase: 'UPPER' }),
      poly('tab', 'Designation tab', [[0, 0], [100, 0], [90, 100], [0, 100]], PINK, PINK_DEEP, 1, [0, 25.5, 40, 5.5]),
      txt('designation', 'Designation', 5, 25.5, 31, 5.5, { size: 7.5, weight: 'bold', color: '#ffffff' }, { binding: 'employee.designation', textCase: 'UPPER', z: 2 }),
      txt('department', 'Department', 5, 31.5, 38, 4, { size: 7, color: PLUM }, { binding: 'employee.department' }),
      { id: 'l-email', type: 'STATIC', label: 'Email label', text: 'EMAIL', xMm: 5, yMm: 37.5, wMm: 11, hMm: 4, z: 1, font: { size: 6, weight: 'bold', color: CYAN_DEEP, align: 'left', family: 'montserrat' } },
      txt('email', 'Email', 15.5, 37.5, 28.5, 4, { size: 7, weight: 'bold' }, { binding: 'employee.email' }),
      { id: 'l-mobile', type: 'STATIC', label: 'Mobile label', text: 'MOBILE', xMm: 5, yMm: 42.5, wMm: 11, hMm: 4, z: 1, font: { size: 6, weight: 'bold', color: CYAN_DEEP, align: 'left', family: 'montserrat' } },
      txt('mobile', 'Mobile', 15.5, 42.5, 26, 4, { size: 7, weight: 'bold' }, { binding: 'employee.mobile' }),
      { id: 'qr-tile', type: 'SHAPE', label: 'QR tile', xMm: 66.5, yMm: 12, wMm: 19, hMm: 19, fill: '#ffffff', radius: 1.6, z: 1 },
      { id: 'qr', type: 'QR', label: 'QR code', binding: 'qr.verify_url', xMm: 68, yMm: 13.5, wMm: 16, hMm: 16, z: 2 },
      { id: 'scan', type: 'STATIC', label: 'Scan note', text: 'SCAN TO SAVE CONTACT', xMm: 64, yMm: 32.5, wMm: 24, hMm: 4, z: 2, shrink: true, font: { size: 5, weight: 'bold', color: '#ffffff', align: 'center', family: 'montserrat' } },
    ],
    back: [
      { id: 'bg', type: 'SHAPE', label: 'Background', xMm: 0, yMm: 0, wMm: W_MM, hMm: H_MM, fill: PINK, fill2: PLUM, z: 0 },
      poly('corner-a', 'Cyan corner', [[0, 0], [24, 0], [0, 46]], CYAN, CYAN_DEEP),
      poly('corner-b', 'Cyan corner', [[100, 56], [100, 100], [76, 100]], CYAN, CYAN_DEEP),
      { id: 'logo-tile', type: 'SHAPE', label: 'Logo tile', xMm: 29.45, yMm: 6, wMm: 30, hMm: 19, fill: '#ffffff', radius: 2, z: 1 },
      { id: 'logo', type: 'LOGO', label: 'Logo', binding: 'tenant.logo', xMm: 31, yMm: 7, wMm: 27, hMm: 17, z: 2, font: { size: 10, weight: 'bold', color: PINK_DEEP, align: 'center', family: 'montserrat' } },
      txt('company', 'Company name', 4.45, 28, 80, 6, { size: 11, weight: 'bold', color: '#ffffff', align: 'center' }, { binding: 'tenant.name', textCase: 'UPPER' }),
      txt('address', 'Company address', 10, 34.5, 68.9, 9, { size: 6.5, color: '#ffffff', align: 'center' }, { binding: 'tenant.address', textCase: 'UPPER' }),
    ],
  };
}

/** The corporate layout a company starts with, until HR changes it in the visiting card designer. */
export function defaultVisitingFront(): IdCardElement[] {
  const f = (size: number, extra: Partial<NonNullable<IdCardElement['font']>> = {}) => ({ size, weight: 'normal' as const, color: '#201f1d', align: 'left' as const, family: 'sans' as const, ...extra });
  return [
    { id: 'company', type: 'TEXT', label: 'Company name', binding: 'tenant.name', xMm: 6.5, yMm: 5, wMm: 55, hMm: 7, z: 1, font: f(12, { family: 'serif' }) },
    { id: 'qr', type: 'QR', label: 'QR code', binding: 'qr.verify_url', xMm: 67, yMm: 5, wMm: 15.5, hMm: 15.5, z: 1 },
    { id: 'name', type: 'TEXT', label: 'Full name', binding: 'employee.full_name', xMm: 6.5, yMm: 21, wMm: 76, hMm: 9, z: 1, font: f(20, { family: 'serif' }) },
    { id: 'title', type: 'STATIC', label: 'Designation', text: '{{employee.designation}} · {{employee.department}}', shrink: true, xMm: 6.5, yMm: 29, wMm: 76, hMm: 5, z: 1, font: f(9, { color: '#8a6326' }) },
    { id: 'rule', type: 'SHAPE', label: 'Line', xMm: 6.5, yMm: 38.5, wMm: 76, hMm: 0.3, fill: '#d7d3d3', z: 0 },
    { id: 'email', type: 'TEXT', label: 'Email', binding: 'employee.email', xMm: 6.5, yMm: 40, wMm: 45, hMm: 5, z: 1, font: f(8) },
    { id: 'phone', type: 'TEXT', label: 'Mobile', binding: 'employee.mobile', xMm: 46, yMm: 40, wMm: 36.5, hMm: 5, z: 1, font: f(8, { align: 'right' }) },
  ];
}
