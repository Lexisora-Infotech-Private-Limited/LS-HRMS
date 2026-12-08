import { describe, expect, it } from 'vitest';
import { aadhaarError, formatAadhaarInput, formatPanInput, isValidAadhaar, isValidPan, maskAadhaar, maskBankAccount, maskPan, panError, verhoeffDigit } from './identity';

describe('masking', () => {
  it('shows only the last 4 characters', () => {
    expect(maskPan('ABCPK4821K')).toBe('••••••821K');
    expect(maskPan('821k')).toBe('••••••821K');
    expect(maskAadhaar('2345 6789 4821')).toBe('•••• •••• 4821');
    expect(maskAadhaar('4821')).toBe('•••• •••• 4821');
    expect(maskBankAccount('50100234567890')).toBe('••••••7890');
  });
  it('is null when nothing is on file', () => {
    expect(maskPan(null)).toBeNull();
    expect(maskAadhaar('')).toBeNull();
    expect(maskBankAccount(undefined)).toBeNull();
  });
});

const validAadhaar = (base11: string) => base11 + verhoeffDigit(base11);

describe('Aadhaar', () => {
  const good = validAadhaar('23456789012');

  it('formats while typing: digits only, grouped, at most 12', () => {
    expect(formatAadhaarInput('2345')).toBe('2345');
    expect(formatAadhaarInput('23456')).toBe('2345 6');
    expect(formatAadhaarInput('2345-6789 01a2 3456 99')).toBe('2345 6789 0123');
  });

  it('accepts a valid number, with or without spaces', () => {
    expect(aadhaarError(good)).toBeNull();
    expect(aadhaarError(formatAadhaarInput(good))).toBeNull();
    expect(isValidAadhaar(good)).toBe(true);
  });

  it('says what is wrong', () => {
    expect(aadhaarError('')).toBe('Enter the Aadhaar number');
    expect(aadhaarError('2345 6789 01')).toBe('Aadhaar number has 12 digits (you entered 10)');
    expect(aadhaarError('2345 6789 01ab')).toBe('Aadhaar number has digits only');
    expect(aadhaarError('1' + good.slice(1))).toBe('Aadhaar number cannot start with 0 or 1');
    expect(aadhaarError('222222222222')).toBe('Enter the real Aadhaar number, not repeated digits');
    const wrongCheck = good.slice(0, 11) + ((Number(good[11]) + 1) % 10);
    expect(aadhaarError(wrongCheck)).toBe('This Aadhaar number is not valid: check for a mistyped digit');
  });

  it('catches a swapped pair of digits (Verhoeff)', () => {
    const swapped = good[1]! + good[0]! + good.slice(2);
    expect(isValidAadhaar(swapped)).toBe(false);
  });
});

describe('PAN', () => {
  it('formats while typing: capitals and digits only, at most 10', () => {
    expect(formatPanInput('abcpe1234f')).toBe('ABCPE1234F');
    expect(formatPanInput('ab cp-e1234fxyz')).toBe('ABCPE1234F');
  });

  it('accepts a personal PAN', () => {
    expect(panError('ABCPE1234F')).toBeNull();
    expect(panError('abcpe1234f')).toBeNull();
    expect(isValidPan('ABCPS1234K')).toBe(true);
  });

  it('says what is wrong', () => {
    expect(panError('')).toBe('Enter the PAN');
    expect(panError('ABCPE123')).toBe('PAN has 10 characters (you entered 8)');
    expect(panError('ABC1E1234F')).toBe('The first 5 characters of a PAN are letters');
    expect(panError('ABCPE12X4F')).toBe('Characters 6 to 9 of a PAN are digits');
    expect(panError('ABCPE12345')).toBe('The last character of a PAN is a letter');
    expect(panError('ABCCE1234F')).toBe("The 4th letter of a personal PAN is P (this one has C, which is not an individual's PAN)");
    expect(panError('ABCPE0000F')).toBe('Characters 6 to 9 of a PAN cannot be 0000');
  });
});
