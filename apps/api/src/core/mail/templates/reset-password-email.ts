/**
 * "Reset your password" email. Table layout + inline styles only, so it renders the same in
 * Outlook (desktop + web), Gmail and phone mail apps. The button is a "bulletproof" link button
 * with a VML fallback for Outlook desktop (Word renderer ignores padding/border-radius on <a>).
 * The raw link only appears in the plain-text part (for mail apps that block HTML).
 */
export type ResetPasswordEmailInput = { name: string; resetUrl: string; expiryMinutes: number };

const BRAND = 'Lexisora HRMS';
const ACCENT = '#9a6a24'; // brand gold, darkened so white button text stays readable
const INK = '#2d2b2b';
const MUTED = '#6b6764';
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const expiryText = (min: number) => (min % 60 === 0 ? `${min / 60} hour${min === 60 ? '' : 's'}` : `${min} minutes`);

export function resetPasswordEmail({ name, resetUrl, expiryMinutes }: ResetPasswordEmailInput) {
  const subject = 'Reset your Lexisora HRMS password';
  const expiry = expiryText(expiryMinutes);
  const who = escapeHtml(name.trim() || 'there');
  const url = escapeHtml(resetUrl);
  const year = new Date().getFullYear();

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${subject}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
</head>
<body style="margin:0;padding:0;background-color:#f4f1ec;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f4f1ec;">Set a new password for your ${BRAND} account. This link expires in ${expiry}.</div>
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
            <h1 style="margin:0 0 20px 0;font-size:22px;line-height:30px;font-weight:600;color:${INK};">Reset your password</h1>
            <p style="margin:0 0 16px 0;font-size:15px;line-height:24px;">Hi ${who},</p>
            <p style="margin:0 0 28px 0;font-size:15px;line-height:24px;">We received a request to reset the password for your ${BRAND} account. Click the button below to set a new password. This link will expire in ${expiry}.</p>
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:0 40px 28px 40px;">
            <!--[if mso]>
            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${url}" style="height:48px;v-text-anchor:middle;width:240px;" arcsize="12%" stroke="f" fillcolor="${ACCENT}">
              <w:anchorlock/>
              <center style="color:#ffffff;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">Reset Password</center>
            </v:roundrect>
            <![endif]-->
            <!--[if !mso]><!-->
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" bgcolor="${ACCENT}" style="border-radius:6px;background-color:${ACCENT};">
                  <a href="${url}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 40px;font-family:${FONT};font-size:16px;font-weight:bold;line-height:20px;color:#ffffff;text-decoration:none;border-radius:6px;background-color:${ACCENT};border:1px solid ${ACCENT};">Reset Password</a>
                </td>
              </tr>
            </table>
            <!--<![endif]-->
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px 28px 40px;border-top:1px solid #eee8e0;font-family:${FONT};">
            <p style="margin:0;font-size:13px;line-height:20px;color:${MUTED};">If you did not request this, you can safely ignore this email. Your password will not change.</p>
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
    `Hi ${name.trim() || 'there'},`,
    '',
    `We received a request to reset the password for your ${BRAND} account.`,
    `Open the link below to set a new password. This link will expire in ${expiry}.`,
    '',
    resetUrl,
    '',
    'If you did not request this, you can safely ignore this email. Your password will not change.',
    '',
    `© ${year} Lexisora Infotech`,
  ].join('\n');

  return { subject, html, text };
}
