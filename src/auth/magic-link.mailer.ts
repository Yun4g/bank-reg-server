import { Injectable, Logger } from '@nestjs/common';
import { encode } from 'he';
import { EmailService } from '../common/email-service';

export interface LinkForEmail {
  url: string;
  label: string;
}

const button = (url: string, text: string) =>
  `<a href="${encode(url)}" style="display:inline-block;background:#f97316;color:#fff;
    text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${encode(text)}</a>`;

@Injectable()
export class MagicLinkMailer {
  private readonly log = new Logger('Auth');

  constructor(private readonly emailService: EmailService) {}

  async send(to: string, links: LinkForEmail[], ttlMinutes: number): Promise<void> {
    const subject = 'Your Regulatory Monitor sign-in link';
    const items = links
      .map(
        (l) => `
        <p style="margin:24px 0 8px;font-size:14px;color:#334155">${encode(l.label)}</p>
        <p style="margin:0">${button(l.url, 'Sign in')}</p>`,
      )
      .join('');

    const body_html = `
      <div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px">
        <h2 style="font-size:18px;color:#0f172a">Sign in to Regulatory Monitor</h2>
        <p style="font-size:14px;color:#334155">Use the button below to sign in. The link works once and
          expires in ${ttlMinutes} minutes.
          </p>
           ${items}
        <p style="margin-top:32px;font-size:12px;color:#64748b">If you did not ask to sign in, you can ignore this
          email. Nobody can sign in without the link.</p>
      </div>`;

    await this.post(to, subject, body_html, links);
    this.log.log(`Sign-in link sent to ${to}`);
  }

  async sendInvitation(to: string, tenantName: string, url: string, ttlHours: number): Promise<void> {
    const subject = `You're invited to ${tenantName} on Regulatory Monitor`;
    const body_html = `
      <div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px">
        <h2 style="font-size:18px;color:#0f172a">You're invited to ${encode(tenantName)}</h2>
        <p style="font-size:14px;color:#334155">You have been added to ${encode(tenantName)} on Regulatory
          Monitor. Use the button below to accept the invitation and set up your organisation.
          The link works once and expires in ${ttlHours} hours.</p>
        <p style="margin:24px 0 0">${button(url, 'Accept invitation')}</p>
        <p style="margin-top:32px;font-size:12px;color:#64748b">If you were not expecting this, you can ignore
          this email.</p>
      </div>`;

   await this.post(to, subject, body_html, [{ label: `Invitation to ${tenantName}`, url }]);

      this.log.log(`Invitation sent to ${to}`);
    
  }
   
 
  

  private async post(to: string, subject: string, body_html: string, links: LinkForEmail[]): Promise<void> {
    if (!this.emailService.isConfigured()) {
      this.log.warn(`BREVO_API_KEY / BREVO_SENDER_EMAIL not set, so no email was sent. Link(s) for ${to}:`);
      for (const l of links) this.log.warn(`  ${l.label}: ${l.url}`);
      return;
    }
    await this.emailService.sendEmail(to, subject, body_html);
  }
}
