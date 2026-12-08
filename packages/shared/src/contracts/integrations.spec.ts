import { describe, expect, it } from 'vitest';
import { isPrivateHost, isPrivateIp, webhookBody, webhookUrlError, webhookUrlHint, WEBHOOK_EVENTS } from './integrations';

describe('webhookUrlError', () => {
  it('accepts real Slack and Teams webhook hosts', () => {
    expect(webhookUrlError('SLACK', 'https://hooks.slack.com/services/T0/B0/abc')).toBeNull();
    expect(webhookUrlError('TEAMS', 'https://prod-12.westeurope.logic.azure.com/workflows/abc')).toBeNull();
    expect(webhookUrlError('TEAMS', 'https://contoso.webhook.office.com/webhookb2/abc')).toBeNull();
    expect(webhookUrlError('GENERIC', 'https://example.com/hooks/hrms')).toBeNull();
  });
  it('requires https', () => {
    expect(webhookUrlError('GENERIC', 'http://example.com/hook')).toMatch(/https/);
  });
  it('refuses lookalike hosts for Slack and Teams', () => {
    expect(webhookUrlError('SLACK', 'https://hooks.slack.com.evil.io/x')).toMatch(/hooks\.slack\.com/);
    expect(webhookUrlError('TEAMS', 'https://example.com/webhook.office.com')).toMatch(/Teams/);
  });
  it('refuses local and private targets and embedded credentials', () => {
    expect(webhookUrlError('GENERIC', 'https://localhost/x')).toMatch(/private/);
    expect(webhookUrlError('GENERIC', 'https://10.0.0.5/x')).toMatch(/private/);
    expect(webhookUrlError('GENERIC', 'https://[::1]/x')).toMatch(/private/);
    expect(webhookUrlError('GENERIC', 'https://169.254.169.254/latest/meta-data')).toMatch(/private/);
    expect(webhookUrlError('GENERIC', 'https://user:pw@example.com/x')).toMatch(/password/);
  });
  it('rejects text that is not an address', () => {
    expect(webhookUrlError('GENERIC', 'not a url')).toMatch(/https/);
  });
});

describe('isPrivateIp / isPrivateHost', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.0.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1'])('%s is private', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });
  it.each(['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111'])('%s is public', (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
  it('treats local names as private', () => {
    expect(isPrivateHost('printer.local')).toBe(true);
    expect(isPrivateHost('db.internal')).toBe(true);
    expect(isPrivateHost('hooks.slack.com')).toBe(false);
  });
});

describe('webhookUrlHint', () => {
  it('never shows the secret part of the address', () => {
    const hint = webhookUrlHint('https://hooks.slack.com/services/T000/B000/SECRETTOKEN123');
    expect(hint).toBe('hooks.slack.com/…KEN123');
    expect(hint).not.toContain('SECRETTOKEN');
  });
});

describe('webhookBody', () => {
  const m = { event: 'leave.requested' as const, text: 'A time-off request is waiting for approval.', link: 'https://app.example/inbox', data: { requestId: 'r1' } };
  it('Slack gets plain text with the link', () => {
    expect(webhookBody('SLACK', m, '2026-12-07T10:00:00Z')).toEqual({ text: `${m.text}\n${m.link}` });
  });
  it('Teams gets an Adaptive Card with an open button', () => {
    const b = webhookBody('TEAMS', m, '2026-12-07T10:00:00Z') as any;
    expect(b.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(b.attachments[0].content.body[0].text).toBe(m.text);
    expect(b.attachments[0].content.actions[0].url).toBe(m.link);
  });
  it('generic receivers get the event, time, ids and text', () => {
    expect(webhookBody('GENERIC', m, '2026-12-07T10:00:00Z')).toEqual({ event: 'leave.requested', occurredAt: '2026-12-07T10:00:00Z', text: m.text, link: m.link, data: { requestId: 'r1' } });
  });
});

describe('event catalogue privacy', () => {
  it('only celebrations name a person', () => {
    const naming = Object.entries(WEBHOOK_EVENTS)
      .filter(([, v]) => v.namesPerson)
      .map(([k]) => k)
      .sort();
    expect(naming).toEqual(['employee.welcome', 'eotm.announced', 'kudos.given']);
  });
});
