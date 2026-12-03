import { describe, expect, it } from 'vitest';
import { resetPasswordEmail } from './reset-password-email';

describe('resetPasswordEmail', () => {
  const url = 'http://hrms.example.com/reset-password?token=abc-DEF_123';
  const m = resetPasswordEmail({ name: 'Pradeesh <Kumar>', resetUrl: url, expiryMinutes: 60 });

  it('has a Reset Password button that opens the reset page', () => {
    expect(m.subject).toBe('Reset your Lexisora HRMS password');
    expect(m.html).toContain(`href="${url}"`);
    expect(m.html).toContain('>Reset Password</a>');
    expect(m.html).toContain('v:roundrect'); // Outlook desktop fallback
    expect(m.html).toContain('This link will expire in 1 hour.');
  });

  it('does not print the raw link as text in the HTML body', () => {
    expect(m.html).not.toContain(`>${url}<`);
  });

  it('escapes the name in HTML and keeps the link in the plain-text part', () => {
    expect(m.html).toContain('Hi Pradeesh &lt;Kumar&gt;,');
    expect(m.text).toContain(url);
    expect(m.text).toContain('Hi Pradeesh <Kumar>,');
  });
});
