/**
 * Unit coverage for the Device Pairing + Single Active Session rules (§ 11 of the spec):
 *   - Login payload shape: force flag is optional and off by default.
 *   - Strong password: rejects every weak category with a specific message.
 *   - sha256 is a pure, stable identity function — the "current session" check in listSessions
 *     and the "not-this-session" guard in revokeOtherSessions both depend on exact hash equality.
 *   - Single-device invariant: MAX_ACTIVE_DEVICES stays at 1 so pairing logic cannot silently drift.
 *
 * Scenarios that need a live Postgres (force-login race, attendance continuity across devices,
 * cross-tenant isolation) are covered by the API integration suite; this file is the regression
 * net for the primitives those scenarios compose.
 */
import { describe, expect, it } from 'vitest';
import { loginSchema, strongPassword } from '@lexisora/shared';
import { sha256 } from './token.service';
import { MAX_ACTIVE_DEVICES } from '../../modules/tracker/tracker.rules';

describe('loginSchema — force flag', () => {
  const base = { workspace: 'acme', email: 'user@acme.test', password: 'hunter2hunter2' };

  it('accepts a login without force (first-time sign in)', () => {
    const parsed = loginSchema.parse(base);
    expect(parsed.force).toBeUndefined();
    expect(parsed.client).toBe('web');
  });

  it('accepts force=true (user confirmed "Sign in anyway")', () => {
    const parsed = loginSchema.parse({ ...base, force: true });
    expect(parsed.force).toBe(true);
  });

  it('rejects force on a non-boolean (prevents stray strings bypassing the dialog)', () => {
    expect(() => loginSchema.parse({ ...base, force: 'yes' as unknown as boolean })).toThrow();
  });
});

describe('strongPassword — change-password rules', () => {
  it('accepts a password meeting every rule', () => {
    expect(() => strongPassword.parse('Lex!sora42')).not.toThrow();
  });

  it.each([
    ['Sh0rt!', /8 characters/i],
    ['alllower1!', /uppercase/i],
    ['ALLUPPER1!', /lowercase/i],
    ['NoDigits!!', /number/i],
    ['NoSymbol12', /symbol/i],
  ])('rejects %s with a readable message', (value, pattern) => {
    const result = strongPassword.safeParse(value);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((i) => i.message).join(' ')).toMatch(pattern);
    }
  });
});

describe('sha256 — session identity', () => {
  it('produces the same digest for the same token (current-session marker)', () => {
    const token = 'rt_abcdefghijklmnop';
    expect(sha256(token)).toBe(sha256(token));
  });

  it('produces different digests for different tokens (cannot alias into another session)', () => {
    expect(sha256('rt_aaa')).not.toBe(sha256('rt_bbb'));
  });

  it('is case-sensitive (prevents cookie-case collisions)', () => {
    expect(sha256('AAAA')).not.toBe(sha256('aaaa'));
  });
});

describe('MAX_ACTIVE_DEVICES — single device invariant', () => {
  it('stays at 1 so pairing auto-revokes any older device', () => {
    expect(MAX_ACTIVE_DEVICES).toBe(1);
  });
});
