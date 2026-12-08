/**
 * "Your workspace is ready" email, sent by Lexisora to a new tenant's administrator.
 * Same build as the reset-password email: table layout and inline styles (Outlook, Gmail and
 * phone mail apps), a bulletproof button with a VML fallback for Outlook desktop, and the full
 * link under the button as a clickable fallback for mail apps that strip buttons.
 */
import { escapeHtml } from './reset-password-email';

export type WorkspaceInviteEmailInput = {
  name: string;
  company: string;
  /** Full workspace domain, e.g. ridex.hrms.app. */
  domain: string;
  email: string;
  /** e.g. "Growth · yearly". */
  plan: string;
  /** Purchased seats on a paid plan; null on Free. */
  seats: number | null;
  inviteUrl: string;
  loginUrl: string;
  validDays: number;
  /** Already formatted, e.g. "15 Dec 2026". */
  validUntil: string;
};

const BRAND = 'Lexisora HRMS';
const ACCENT = '#9a6a24';
const INK = '#2d2b2b';
const MUTED = '#6b6764';
const LINE = '#eee8e0';
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function workspaceInviteEmail(i: WorkspaceInviteEmailInput) {
  const subject = `Your ${i.company} workspace on ${BRAND} is ready`;
  const who = escapeHtml(i.name.trim() || 'there');
  const company = escapeHtml(i.company);
  const invite = escapeHtml(i.inviteUrl);
  const login = escapeHtml(i.loginUrl);
  const planText = i.seats ? `${i.plan} · ${i.seats} users` : i.plan;
  const year = new Date().getFullYear();

  const row = (label: string, value: string, last = false) => `
              <tr>
                <td style="padding:10px 16px;${last ? '' : `border-bottom:1px solid ${LINE};`}font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED};width:38%;">${label}</td>
                <td style="padding:10px 16px;${last ? '' : `border-bottom:1px solid ${LINE};`}font-family:${FONT};font-size:14px;line-height:20px;color:${INK};font-weight:600;">${value}</td>
              </tr>`;
  const step = (n: number, title: string, body: string) => `
              <tr>
                <td valign="top" width="28" style="padding:0 0 14px 0;">
                  <div style="width:22px;height:22px;line-height:22px;border-radius:11px;background-color:#f4ead9;color:${ACCENT};font-family:${FONT};font-size:12px;font-weight:bold;text-align:center;">${n}</div>
                </td>
                <td style="padding:0 0 14px 8px;font-family:${FONT};font-size:14px;line-height:22px;color:${INK};"><b>${title}</b><br><span style="color:${MUTED};">${body}</span></td>
              </tr>`;

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${escapeHtml(subject)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
</head>
<body style="margin:0;padding:0;background-color:#f4f1ec;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f4f1ec;">${company} is set up on ${BRAND}. Set your password to sign in. The link is valid for ${i.validDays} days.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f1ec;">
  <tr>
    <td align="center" style="padding:32px 16px;">
      <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border:1px solid #e6e0d8;border-radius:8px;">
        <tr>
          <td style="padding:28px 40px 20px 40px;border-bottom:3px solid ${ACCENT};">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td width="36" height="36" align="center" valign="middle" bgcolor="${INK}" style="width:36px;height:36px;background-color:${INK};border-radius:6px;font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:bold;color:#ffffff;">L</td>
                <td style="padding-left:12px;font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:bold;color:${INK};">${BRAND}</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:32px 40px 8px 40px;font-family:${FONT};color:${INK};">
            <h1 style="margin:0 0 20px 0;font-size:22px;line-height:30px;font-weight:600;color:${INK};">Your ${company} workspace is ready</h1>
            <p style="margin:0 0 16px 0;font-size:15px;line-height:24px;">Hi ${who},</p>
            <p style="margin:0 0 24px 0;font-size:15px;line-height:24px;">Lexisora has set up <b>${company}</b> on ${BRAND}, and you are its administrator. Set your password to sign in.</p>
          </td>
        </tr>
        <tr>
          <td style="padding:0 40px 28px 40px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:6px;background-color:#fbf9f6;">${row('Company', company)}${row('Workspace', escapeHtml(i.domain))}${row('Plan', escapeHtml(planText))}${row('Your login email', escapeHtml(i.email))}${row('Link valid until', `${escapeHtml(i.validUntil)} (${i.validDays} days)`, true)}
            </table>
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:0 40px 16px 40px;">
            <!--[if mso]>
            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${invite}" style="height:48px;v-text-anchor:middle;width:280px;" arcsize="12%" stroke="f" fillcolor="${ACCENT}">
              <w:anchorlock/>
              <center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">Set password &amp; sign in</center>
            </v:roundrect>
            <![endif]-->
            <!--[if !mso]><!-->
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" bgcolor="${ACCENT}" style="border-radius:6px;background-color:${ACCENT};">
                  <a href="${invite}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 40px;font-family:${FONT};font-size:16px;font-weight:bold;line-height:20px;color:#ffffff;text-decoration:none;border-radius:6px;background-color:${ACCENT};border:1px solid ${ACCENT};">Set password &amp; sign in</a>
                </td>
              </tr>
            </table>
            <!--<![endif]-->
          </td>
        </tr>
        <tr>
          <td style="padding:0 40px 28px 40px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};text-align:center;">
            Button not working? Open this link:<br>
            <a href="${invite}" target="_blank" rel="noopener" style="color:${ACCENT};word-break:break-all;">${invite}</a>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 40px 12px 40px;border-top:1px solid ${LINE};font-family:${FONT};">
            <p style="margin:0 0 16px 0;font-size:15px;line-height:22px;font-weight:600;color:${INK};">Next steps</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${step(1, 'Set your password', 'Use the button above. You are signed in straight away.')}${step(2, 'Invite your team', 'People → Employees → Add employee. Each person gets their own invite.')}${step(3, 'Add your brand', 'SaaS → Branding: your logo and colours.')}
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:16px 40px 28px 40px;border-top:1px solid ${LINE};font-family:${FONT};">
            <p style="margin:0;font-size:13px;line-height:20px;color:${MUTED};">To sign in later, go to <a href="${login}" target="_blank" rel="noopener" style="color:${ACCENT};">${login}</a> with workspace <b style="color:${INK};">${escapeHtml(i.domain)}</b> and your email. Not expecting this email? You can ignore it.</p>
          </td>
        </tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
        <tr>
          <td align="center" style="padding:20px 16px 0 16px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED};">&copy; ${year} Lexisora Infotech &middot; This is an automated message, please do not reply.</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  const text = [
    `Hi ${i.name.trim() || 'there'},`,
    '',
    `Lexisora has set up ${i.company} on ${BRAND}, and you are its administrator.`,
    '',
    `Company:          ${i.company}`,
    `Workspace:        ${i.domain}`,
    `Plan:             ${planText}`,
    `Your login email: ${i.email}`,
    `Link valid until: ${i.validUntil} (${i.validDays} days)`,
    '',
    'Set your password and sign in:',
    i.inviteUrl,
    '',
    'Next steps',
    '1. Set your password using the link above. You are signed in straight away.',
    '2. Invite your team: People → Employees → Add employee.',
    '3. Add your brand: SaaS → Branding.',
    '',
    `To sign in later: ${i.loginUrl} (workspace ${i.domain}).`,
    '',
    `© ${year} Lexisora Infotech`,
  ].join('\n');

  return { subject, html, text };
}
