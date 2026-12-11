/**
 * Indian identity numbers (PAN, Aadhaar): input formatting and validation shared by the web forms and the API,
 * so both give the same, specific error messages.
 */

// ── Verhoeff checksum (Aadhaar's last digit) ────────────────────────────────
const VD = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VP = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function verhoeffValid(num: string): boolean {
  if (!/^\d+$/.test(num)) return false;
  let c = 0;
  const digits = num.split('').reverse().map(Number);
  for (let i = 0; i < digits.length; i++) c = VD[c]![VP[i % 8]![digits[i]!]!]!;
  return c === 0;
}

/** The Verhoeff check digit to append to `num` (tests / seed build valid Aadhaar numbers with it). */
export function verhoeffDigit(num: string): number {
  const inv = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
  let c = 0;
  const digits = num.split('').reverse().map(Number);
  for (let i = 0; i < digits.length; i++) c = VD[c]![VP[(i + 1) % 8]![digits[i]!]!]!;
  return inv[c]!;
}

// ── Aadhaar ─────────────────────────────────────────────────────────────────

/** While typing: digits only, at most 12, grouped as "1234 5678 9012". */
export function formatAadhaarInput(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 12);
  return d.replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** Why an Aadhaar number is invalid, or null when it is valid. Spaces are ignored. */
export function aadhaarError(raw: string): string | null {
  const a = raw.replace(/\s+/g, '');
  if (!a) return 'Enter the Aadhaar number';
  if (!/^\d+$/.test(a)) return 'Aadhaar number has digits only';
  if (a.length !== 12) return `Aadhaar number has 12 digits (you entered ${a.length})`;
  if (/^[01]/.test(a)) return 'Aadhaar number cannot start with 0 or 1';
  if (/^(\d)\1{11}$/.test(a)) return 'Enter the real Aadhaar number, not repeated digits';
  if (!verhoeffValid(a)) return 'This Aadhaar number is not valid: check for a mistyped digit';
  return null;
}

export const isValidAadhaar = (raw: string): boolean => aadhaarError(raw) === null;

// ── PAN ─────────────────────────────────────────────────────────────────────

/** While typing: capitals and digits only, at most 10 characters. */
export function formatPanInput(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

/**
 * Why a PAN is invalid, or null when it is valid. Format: 5 letters, 4 digits, 1 letter (ABCPE1234F);
 * employees are individuals, so the 4th letter (holder type) must be P.
 */
export function panError(raw: string): string | null {
  const p = raw.replace(/\s+/g, '').toUpperCase();
  if (!p) return 'Enter the PAN';
  if (p.length !== 10) return `PAN has 10 characters (you entered ${p.length})`;
  if (!/^[A-Z]{5}/.test(p)) return 'The first 5 characters of a PAN are letters';
  if (!/^[A-Z]{5}\d{4}/.test(p)) return 'Characters 6 to 9 of a PAN are digits';
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(p)) return 'The last character of a PAN is a letter';
  if (p[3] !== 'P') return `The 4th letter of a personal PAN is P (this one has ${p[3]}, which is not an individual's PAN)`;
  if (p.slice(5, 9) === '0000') return 'Characters 6 to 9 of a PAN cannot be 0000';
  return null;
}

export const isValidPan = (raw: string): boolean => panError(raw) === null;

// ── Masking (one format everywhere: profile, salary, payslip, onboarding) ──────
// Only the last 4 characters are ever shown, so no two screens together reveal more of the number.

const last4Of = (raw: string | null | undefined): string => (raw ?? '').replace(/\s+/g, '').slice(-4);

/** PAN → "••••••821K" (full PAN or just its last 4). Null when there is none. */
export function maskPan(raw: string | null | undefined): string | null {
  const l = last4Of(raw);
  return l ? `••••••${l.toUpperCase()}` : null;
}

/** Aadhaar → "•••• •••• 4821" (full number or just its last 4). Null when there is none. */
export function maskAadhaar(raw: string | null | undefined): string | null {
  const l = last4Of(raw);
  return l ? `•••• •••• ${l}` : null;
}

/** Bank account → "••••••4321" (full number or just its last 4). Null when there is none. */
export function maskBankAccount(raw: string | null | undefined): string | null {
  const l = last4Of(raw);
  return l ? `••••••${l}` : null;
}
