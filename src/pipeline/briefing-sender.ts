import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { appConfig } from '../config/app.config';
import { EmailService } from '../common/email-service';


export interface OutgoingBriefing {
  to: string[];
  cc: string[];
  subject: string;
  html: string;
  senderName?: string;

  deliveryId?: string;
}

export interface BriefingChannel {
  readonly name: 'power_automate' | 'brevo';
  send(msg: OutgoingBriefing): Promise<void>;
}

export const BRIEFING_CHANNEL = Symbol('BRIEFING_CHANNEL');

export class PowerAutomateChannel implements BriefingChannel {
  readonly name = 'power_automate' as const;

  async send(msg: OutgoingBriefing): Promise<void> {
    const url = appConfig().powerAutomateUrl;
    if (!url) throw new Error('POWER_AUTOMATE_URL is not set');
    const res = await axios.post(
      url,
      { subject: msg.subject, body_html: msg.html, recipients: msg.to.join('; '), cc: msg.cc.join('; ') },
      { timeout: 30_000, validateStatus: () => true },
    );
    if (res.status >= 400) {
      const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      throw new Error(`Power Automate returned HTTP ${res.status}: ${String(text).slice(0, 200)}`);
    }
  }
}


export class BrevoChannel implements BriefingChannel {
  readonly name = 'brevo' as const;

  constructor(private readonly email: EmailService) {}

  async send(msg: OutgoingBriefing): Promise<void> {
    await this.email.sendMessage({
      to: msg.to,
      cc: msg.cc,
      subject: msg.subject,
      html: msg.html,
      senderName: msg.senderName,
      tags: msg.deliveryId ? [`delivery:${msg.deliveryId}`] : undefined,
    });
  }
}


export function createBriefingChannel(email: EmailService): BriefingChannel {
  const wanted = (process.env.BRIEFING_CHANNEL ?? '').trim().toLowerCase();
  if (wanted === 'power_automate') return new PowerAutomateChannel();
  if (wanted === 'brevo' || email.isConfigured()) return new BrevoChannel(email);
  return new PowerAutomateChannel();
}


@Injectable()
export class BriefingSender {
  private readonly log = new Logger('BriefingSender');

  constructor(private readonly channel: BriefingChannel) {}

  get channelName(): string {
    return this.channel.name;
  }

  async send(msg: OutgoingBriefing): Promise<{ to: string[]; cc: string[] }> {
    if (appConfig().testMode) {
      const test = (process.env.TEST_RECIPIENT ?? '').trim().toLowerCase();
      if (!test) throw new Error('TEST_MODE is on but TEST_RECIPIENT is not set; refusing to send to real recipients.');
      const routed = { ...msg, to: [test], cc: [], subject: `[TEST to: ${msg.to.join(', ')}] ${msg.subject}` };
      this.log.log(`TEST MODE: delivery ${msg.deliveryId ?? ''} redirected to ${test}`);
      await this.channel.send(routed);
      return { to: routed.to, cc: [] };
    }
    await this.channel.send(msg);
    return { to: msg.to, cc: msg.cc };
  }
}
