import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../../config/env';
import { textToHtml } from './templates/text-to-html';

export type MailAttachment = { filename: string; content: Buffer | string; contentType?: string };
export type MailInput = {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  cc?: string | string[];
  attachments?: MailAttachment[];
  /** Calendar invite (interviews, room bookings). */
  icalEvent?: { filename?: string; method?: 'REQUEST' | 'CANCEL'; content: string };
};

/** SMTP mail (Mailpit in dev at http://localhost:8025). Failures are logged, never thrown to callers. */
@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly transport: Transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });

  private failureHooks: ((subject: string, to: string, error: Error) => void)[] = [];
  /** Integrations page: hear about failed sends (recipient masked, never the body). */
  onFailure(hook: (subject: string, to: string, error: Error) => void) {
    this.failureHooks.push(hook);
  }

  async send(m: MailInput): Promise<boolean> {
    try {
      // Text-only mails get an HTML part too, so links are clickable instead of a raw URL.
      await this.transport.sendMail({ from: env.MAIL_FROM, ...m, html: m.html ?? textToHtml(m.text) });
      return true;
    } catch (e) {
      this.log.error(`Mail to ${m.to} failed: ${(e as Error).message}`);
      const to = (Array.isArray(m.to) ? m.to : [m.to]).map(maskEmail).join(', ');
      for (const h of this.failureHooks) {
        try {
          h(m.subject, to, e as Error);
        } catch {
          /* never let logging break mail */
        }
      }
      return false;
    }
  }
}

/** a***@example.com */
export function maskEmail(e: string): string {
  const [u, d] = e.split('@');
  return d ? `${(u ?? '').slice(0, 1)}***@${d}` : '***';
}
