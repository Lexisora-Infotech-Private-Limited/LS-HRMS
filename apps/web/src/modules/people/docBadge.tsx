import { useId } from 'react';

/*
 * Document badges: a small "paper" tile per document type (Aadhaar, PAN, Passport, marksheets, offer letter…) with its own
 * colour, emblem and short code, so each document is recognisable at a glance. Drawn in-house (no official logos).
 */
type Glyph = string[];
type Visual = { code: string; c1: string; c2: string; glyph: Glyph };

const G = {
  fingerprint: ['M6 10.5a6 6 0 0 1 10.4-4.1', 'M18 10.5v1.5', 'M9 11a3 3 0 0 1 6 0v1.5a9 9 0 0 1-1 4', 'M12 11.5v2a7 7 0 0 1-1.8 4.7', 'M6.2 13.5v.5a10 10 0 0 1-.9 3.8', 'M17.6 15a14 14 0 0 1-1.4 4.3', 'M9.1 15.2a10 10 0 0 1-1.6 4.3'],
  card: ['M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5z', 'M5.5 9.5h4v3h-4z', 'M12 10h6.5', 'M12 12.5h4', 'M5.5 15h13'],
  passport: ['M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z', 'M12 7.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z', 'M8.5 11h7', 'M12 7.5c-1.3 1.2-1.3 5.8 0 7', 'M12 7.5c1.3 1.2 1.3 5.8 0 7', 'M9.5 17.5h5'],
  sheet: ['M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z', 'M8.5 7.5h7', 'M8.5 11h7', 'M8.5 14.5h3', 'M13 16l1.5 1.5 2.5-3'],
  cap: ['M2.5 9.5L12 5l9.5 4.5L12 14z', 'M6.5 11.5v4.5c3 2.2 8 2.2 11 0v-4.5', 'M21.5 9.5v5'],
  envelope: ['M4.5 6h15A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5v-9A1.5 1.5 0 0 1 4.5 6z', 'M3.5 7l8.5 6 8.5-6'],
  shieldLock: ['M12 3l7 2.8v5.2c0 4.6-3 8.2-7 10-4-1.8-7-5.4-7-10V5.8z', 'M9.5 11.5h5v4h-5z', 'M10.5 11.5V10a1.5 1.5 0 0 1 3 0v1.5'],
  shieldCheck: ['M12 3l7 2.8v5.2c0 4.6-3 8.2-7 10-4-1.8-7-5.4-7-10V5.8z', 'M9 12l2 2 4-4'],
  pie: ['M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12z', 'M15 3.6a8.5 8.5 0 0 1 5.4 5.4H15z'],
  briefcase: ['M4.5 8h15A1.5 1.5 0 0 1 21 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-9A1.5 1.5 0 0 1 4.5 8z', 'M9 8V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2', 'M3 13.5h18'],
  cheque: ['M3.5 7h17A1.5 1.5 0 0 1 22 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 15.5v-7A1.5 1.5 0 0 1 3.5 7z', 'M5 10.5h6', 'M5 13.5h3.5', 'M7 19L11 5', 'M10.5 19L14.5 5'],
  profile: ['M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z', 'M12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M8.5 16a3.5 3.5 0 0 1 7 0', 'M9 18.5h6'],
  rosette: ['M12 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z', 'M9 13.8L7.5 21l4.5-2.4 4.5 2.4-1.5-7.2', 'M10 9l1.5 1.5L14.5 7.5'],
  policy: ['M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z', 'M8.5 7.5h7', 'M9 13l2 2 4-4'],
  file: ['M7 3h7l4.5 4.5v12A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z', 'M14 3v4.5h4.5', 'M8.5 12.5h7', 'M8.5 16h5'],
  percent: ['M7 3h10a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 17 21H7a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 7 3z', 'M9.5 8.5a1.2 1.2 0 1 0 0 .01', 'M14.5 15a1.2 1.2 0 1 0 0 .01', 'M15 8l-6 8'],
  house: ['M4 11l8-7 8 7', 'M6 9.5V20h12V9.5', 'M10 20v-5h4v5'],
  photoId: ['M4 6.5h16a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 16V8A1.5 1.5 0 0 1 4 6.5z', 'M8.5 9a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'M5.5 15.5a3 3 0 0 1 6 0', 'M14 10h5', 'M14 13h3.5'],
} satisfies Record<string, Glyph>;

const V = (code: string, c1: string, c2: string, glyph: Glyph): Visual => ({ code, c1, c2, glyph });
const VISUALS: Record<string, Visual> = {
  AADHAAR: V('AADHAAR', '#f97316', '#15803d', G.fingerprint),
  PAN: V('PAN', '#1d4ed8', '#0ea5e9', G.card),
  AADHAAR_BACK: V('AADHAAR', '#f97316', '#15803d', G.fingerprint),
  PAN_BACK: V('PAN', '#1d4ed8', '#0ea5e9', G.card),
  PASSPORT: V('PASSPORT', '#1e3a8a', '#312e81', G.passport),
  MARKSHEET_10: V('10TH', '#0891b2', '#0e7490', G.sheet),
  MARKSHEET_12: V('12TH', '#0e7490', '#155e75', G.sheet),
  DEGREE: V('DEGREE', '#7c3aed', '#4c1d95', G.cap),
  OFFER_LETTER: V('OFFER', '#2563eb', '#4338ca', G.envelope),
  NDA: V('NDA', '#475569', '#0f172a', G.shieldLock),
  COMPENSATION_BREAKDOWN: V('PAY', '#059669', '#065f46', G.pie),
  PREV_EMPLOYMENT: V('EMPLOY', '#d97706', '#92400e', G.briefcase),
  EXPERIENCE_LETTER: V('EXP', '#ea580c', '#9a3412', G.briefcase),
  RELIEVING_LETTER: V('RELIEVE', '#b45309', '#78350f', G.briefcase),
  CANCELLED_CHEQUE: V('CHEQUE', '#0d9488', '#115e59', G.cheque),
  RESUME: V('CV', '#0284c7', '#075985', G.profile),
  POLICY_ACK: V('POLICY', '#4f46e5', '#3730a3', G.policy),
  CERTIFICATE: V('CERT', '#ca8a04', '#a16207', G.rosette),
  OTHER: V('DOC', '#64748b', '#334155', G.file),
  // UK uploads stored as OTHER, told apart by their title / upload key
  RTW_PROOF: V('RTW', '#16a34a', '#166534', G.shieldCheck),
  P45: V('P45', '#dc2626', '#991b1b', G.percent),
  ADDRESS: V('ADDRESS', '#ea580c', '#c2410c', G.house),
  PHOTO_ID: V('PHOTO ID', '#9333ea', '#6b21a8', G.photoId),
};

/** Visual key for a document: its type, or for "Other" uploads a UK title match (Right to work proof, P45…). */
export function docVisualKey(docType: string, title?: string | null): string {
  if (docType === 'OTHER' && title) {
    if (/right to work|share code|evisa|brp/i.test(title)) return 'RTW_PROOF';
    if (/\bp45\b/i.test(title)) return 'P45';
    if (/address/i.test(title)) return 'ADDRESS';
    if (/photo id/i.test(title)) return 'PHOTO_ID';
  }
  return VISUALS[docType] ? docType : 'OTHER';
}

/** Paper tile with a folded corner, gradient, emblem and short code. */
export function DocBadge({ type, title, size = 40 }: { type: string; title?: string | null; size?: number }) {
  const v = VISUALS[docVisualKey(type, title)] ?? VISUALS.OTHER!;
  const gid = `db${useId().replace(/:/g, '')}`;
  return (
    <svg className="doc-badge" width={size} height={size * 1.2} viewBox="0 0 40 48" aria-hidden="true">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={v.c1} />
          <stop offset="1" stopColor={v.c2} />
        </linearGradient>
      </defs>
      <path d="M5 0h23l12 12v31a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5V5a5 5 0 0 1 5-5z" fill={`url(#${gid})`} />
      <path d="M28 0l12 12h-8a4 4 0 0 1-4-4z" fill="#fff" opacity=".35" />
      <path d="M0 30h40v13a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5z" fill="#000" opacity=".14" />
      <g transform="translate(9 6.5) scale(.92)" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {v.glyph.map((d, i) => <path key={i} d={d} />)}
      </g>
      <text x="20" y="41.5" textAnchor="middle" fill="#fff" fontSize={v.code.length > 6 ? 5.6 : 6.6} fontWeight="800" letterSpacing=".04em" fontFamily="Inter, system-ui, sans-serif">
        {v.code}
      </text>
    </svg>
  );
}
