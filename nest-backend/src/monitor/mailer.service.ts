import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { appConfig, SUBSIDIARY_MAILBOXES } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { EmailRouting, MonitorItem } from './item.types';
import { EmailBuilderService } from './email-builder.service';

/**
 * Sends the email by posting it to a Power Automate flow (port of send).
 *
 * Routing rules:
 *   Review emails -> review list only, no CC.
 *   Routing OFF   -> GROUP_RECIPIENTS only, no CC.
 *   Routing ON    -> TO the subsidiary's own list, CC Group Internal Audit.
 */
@Injectable()
export class MailerService {
  private readonly log = new Logger('Mailer');

  constructor(private readonly builder: EmailBuilderService) {}

  async send(key: string, items: MonitorItem[], reg: RegulatorConfig, reviewMode = false): Promise<EmailRouting> {
    const cfg = appConfig();
    const subject = this.builder.buildSubject(items, reg, reviewMode);
    let body = this.builder.buildEmail(items, reg);
    if (reviewMode) body = this.builder.reviewBanner() + body;

    let to: string;
    let cc: string;

    if (reviewMode) {
      [to, cc] = [cfg.reviewRecipients, ''];
    } else if (cfg.subsidiaryRouting) {
      to = SUBSIDIARY_MAILBOXES[key] || cfg.recipients;
      cc = cfg.groupCc;
    } else {
      [to, cc] = [cfg.recipients, ''];
    }

    const payload = { subject, body_html: body, recipients: to, cc };
    this.log.log(
      `Sending to Power Automate (${reviewMode ? 'REVIEW' : 'group'}) | TO: ${to} | CC: ${cc || 'none'}`,
    );
    const res = await axios.post(cfg.powerAutomateUrl, payload, {
      timeout: 30_000,
      validateStatus: () => true,
    });
    if (res.status === 200 || res.status === 202) {
      this.log.log(`Power Automate accepted the request (status ${res.status})`);
      return { to, cc };
    }
    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    this.log.error(`Power Automate error ${res.status}: ${String(text).slice(0, 250)}`);
    // Like requests' raise_for_status(): only 4xx/5xx abort the run.
    if (res.status >= 400) throw new Error(`Power Automate returned HTTP ${res.status}`);
    return { to, cc };
  }
}
