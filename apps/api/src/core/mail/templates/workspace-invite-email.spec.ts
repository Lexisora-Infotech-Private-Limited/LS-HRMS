import { describe, expect, it } from 'vitest';
import { workspaceInviteEmail } from './workspace-invite-email';

describe('workspaceInviteEmail', () => {
  const inviteUrl = 'https://app.hrms.app/accept-invite?token=Zw5-5TUg_Q';
  const base = {
    name: 'RideX <Admin>',
    company: 'RideX',
    domain: 'ridex.hrms.app',
    email: 'admin@ridex.test',
    plan: 'Growth · yearly',
    seats: 20,
    inviteUrl,
    loginUrl: 'https://app.hrms.app/login?workspace=ridex.hrms.app',
    validDays: 7,
    validUntil: '15 Dec 2026',
  };
  const m = workspaceInviteEmail(base);

  it('has a button and a clickable fallback link to the invite', () => {
    expect(m.subject).toBe('Your RideX workspace on Lexisora HRMS is ready');
    expect(m.html).toContain(`href="${inviteUrl}"`);
    expect(m.html).toContain('>Set password &amp; sign in</a>');
    expect(m.html).toContain('v:roundrect');
    expect(m.html).toContain(`>${inviteUrl}</a>`);
  });

  it('lists the workspace details, with seats on a paid plan', () => {
    for (const s of ['ridex.hrms.app', 'Growth · yearly · 20 users', 'admin@ridex.test', '15 Dec 2026 (7 days)']) {
      expect(m.html).toContain(s);
      expect(m.text).toContain(s);
    }
    expect(workspaceInviteEmail({ ...base, plan: 'Free', seats: null }).text).toContain('Plan:             Free\n');
  });

  it('escapes names in HTML and keeps the raw link in the text part', () => {
    expect(m.html).toContain('Hi RideX &lt;Admin&gt;,');
    expect(m.text).toContain('Hi RideX <Admin>,');
    expect(m.text).toContain(inviteUrl);
  });
});
