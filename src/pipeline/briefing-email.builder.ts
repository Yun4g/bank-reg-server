import { Injectable } from '@nestjs/common';
import { FONT } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { escapeHtml, longToday } from '../common/text.utils';
import { EmailBuilderService } from '../monitor/email-builder.service';
import { MonitorItem } from '../monitor/item.types';


export interface EffectiveBranding {
  displayName: string;
  logoUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  footerText: string;
  subjectPrefix: string | null;
}

export const PLATFORM_BRANDING = {
  primaryColor: '#1F3A5F',
  secondaryColor: '#E2E8F0',
  footerText: 'This is an automated regulatory notification from the Regulatory Intelligence Platform.',
} as const;


export function effectiveBranding(
  tenantName: string,
  row: {
    displayName: string | null;
    logoUrl: string | null;
    primaryColor: string | null;
    secondaryColor: string | null;
    footerText: string | null;
    subjectPrefix: string | null;
  } | null,
): EffectiveBranding {
  const hex = (c: string | null | undefined) => (c && /^#[0-9A-Fa-f]{6}$/.test(c) ? c : null);
  const https = (u: string | null | undefined) => (u && u.startsWith('https://') ? u : null);
  return {
    displayName: row?.displayName || tenantName,
    logoUrl: https(row?.logoUrl),
    primaryColor: hex(row?.primaryColor) ?? PLATFORM_BRANDING.primaryColor,
    secondaryColor: hex(row?.secondaryColor) ?? PLATFORM_BRANDING.secondaryColor,
    footerText: row?.footerText || PLATFORM_BRANDING.footerText,
    subjectPrefix: row?.subjectPrefix || null,
  };
}


export interface BriefingAudience {
  entityName: string | null;
}


@Injectable()
export class BriefingEmailBuilder {
  constructor(private readonly cards: EmailBuilderService) {}

  subject(items: MonitorItem[], reg: RegulatorConfig, b: EffectiveBranding, a: BriefingAudience, reviewMode: boolean): string {
    const who = a.entityName ? ` for ${a.entityName}` : '';
    let body: string;
    if (items.length === 1) {
      const t = items[0].title;
      body = `${reg.shortName}: ${t.length <= 70 ? t : t.slice(0, 67) + '...'}`;
    } else {
      body = `${reg.shortName}: ${items.length} new publications${who}`;
    }
    const prefix = b.subjectPrefix ? `${b.subjectPrefix} ` : '';
    return `${reviewMode ? '[REVIEW REQUIRED] ' : ''}${prefix}${body}`;
  }

  html(items: MonitorItem[], reg: RegulatorConfig, b: EffectiveBranding, a: BriefingAudience, reviewMode: boolean): string {
    const primary = b.primaryColor;
    const count = items.length;
    const intro = count === 1 ? 'a newly published item' : `${count} newly published items`;
    const regarding = a.entityName ? `, relevant to ${escapeHtml(a.entityName)},` : '';
    const blocks = items.map((i) => this.cards.buildBlock(i, reg, primary)).join('');
    const flag = reg.flagColors?.length ? reg.flagColors : [];
    const flagStrip = flag.length
      ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
        'style="border-collapse:collapse; width:100%;"><tr>' +
        flag
          .map(
            (c) =>
              `<td width="${Math.round((100 / flag.length) * 100) / 100}%" style="background:${escapeHtml(c)}; ` +
              'height:8px; line-height:8px; font-size:0; mso-line-height-rule:exactly;">&nbsp;</td>',
          )
          .join('') +
        '</tr></table>'
      : '';
    const logo = b.logoUrl
      ? `<img src="${escapeHtml(b.logoUrl)}" alt="${escapeHtml(b.displayName)}" height="40" ` +
        'style="height:40px; max-width:200px; display:block; margin:0 auto 10px auto; border:0;">'
      : '';
    const banner = reviewMode
      ? '<div style="background:#b45309; color:#ffffff; padding:14px 18px; ' +
        `font-family:${FONT}; font-size:12pt; line-height:1.6;">` +
        'REVIEW REQUIRED: an unusually large batch was detected in one run, which usually means the regulator ' +
        're-listed old documents. Please check these items and forward only those that are genuinely new.</div>'
      : '';

    return `
    <html><body style="font-family:${FONT}; background:#f3f4f6; padding:0; margin:0;">
      <div style="width:100%; margin:0;">
        ${banner}
        ${flagStrip}
        <div style="background:${primary}; padding:24px 28px; text-align:center;">
            ${logo}
            <h2 style="margin:0; color:#fff; font-family:${FONT}; font-size:18pt; font-weight:bold;">
                ${escapeHtml(reg.regulator)} Regulatory Notification
            </h2>
            <p style="margin:8px 0 0 0; color:${b.secondaryColor}; font-family:${FONT}; font-size:11pt;">
                ${escapeHtml(b.displayName)} | ${longToday()}
            </p>
        </div>
        <div style="background:#fff; padding:24px 28px; border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            <p style="margin:0; color:#0f172a; font-family:${FONT}; font-size:12pt; line-height:1.6;">
                Dear Team,<br><br>
                This is a regulatory update from the ${escapeHtml(reg.regulator)} (${escapeHtml(reg.country)})${regarding}
                regarding ${intro}. Details are below.
            </p>
        </div>
        <div style="background:#f9fafb; padding:14px 28px; border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            ${blocks}
        </div>
        <div style="background:${primary}; padding:18px 28px; color:#ffffff; font-family:${FONT};
                    font-size:10pt; text-align:center; line-height:1.6;">
            ${escapeHtml(b.footerText)}
        </div>
      </div>
    </body></html>`;
  }
}
