import { Injectable } from '@nestjs/common';
import { appConfig, FONT } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { escapeHtml, hostOf, longToday } from '../common/text.utils';
import { MonitorItem } from './item.types';

/**
 * Builds the HTML email (port of build_block / build_email).
 *
 * Layout is table-based where it matters because Outlook's Word rendering
 * engine handles table widths reliably and div percentages unreliably.
 * Text from the regulator and the AI is HTML-escaped before insertion.
 */
@Injectable()
export class EmailBuilderService {
  /** One card per item. */
  buildBlock(item: MonitorItem, reg: RegulatorConfig): string {
    const primary = appConfig().primaryColor;
    const ai = item.ai ?? { summary: '', learning_points: [], call_to_action: [] };

    // Unread items are labelled explicitly and shown in neutral grey, so a
    // reader can tell at a glance which entries were actually read.
    const unread = !!ai.no_content;
    const summaryLabel = unread ? 'DOCUMENT NOT ANALYSED' : 'SUMMARY';
    const summaryBg = unread ? '#f3f4f6' : '#f1f5f9';
    const summaryEdge = unread ? '#9ca3af' : primary;
    const summaryTextColor = unread ? '#4b5563' : primary;
    const pointsLabel = unread ? 'WHAT THIS MEANS FOR YOU' : 'KEY LEARNING POINTS';
    const pointsBg = unread ? '#f3f4f6' : '#fef3c7';
    const pointsEdge = unread ? '#9ca3af' : '#ca8a04';
    const pointsTextColor = unread ? '#4b5563' : '#92400e';

    const dateLine = item.dateStr
      ? `Date: ${item.dateStr}`
      : "Publication date not confirmed, recently published on the regulator's portal";

    const li = (text: string) =>
      `<li style="margin:6px 0; color:#374151; font-family:${FONT}; font-size:12pt; ` +
      `line-height:1.6; text-align:justify;">${escapeHtml(text)}</li>`;

    const learning = (ai.learning_points ?? []).map(li).join('');

    let cta = '';
    if (ai.call_to_action?.length) {
      cta = `
        <div style="background:#fee2e2; border-left:4px solid #b91c1c;
                    padding:14px 16px; margin:14px 0; border-radius:4px;">
            <p style="margin:0 0 8px 0; font-family:${FONT}; font-weight:bold;
                      color:#b91c1c; font-size:11pt;">CALL FOR ACTION</p>
            <ul style="margin:0; padding-left:20px;">${ai.call_to_action.map(li).join('')}</ul>
        </div>`;
    }

    // English translation beneath the original title for non-English
    // regulators. The official title stays first and unaltered.
    const titleEn = (ai.title_english ?? '').trim();
    let translated = '';
    if (titleEn && titleEn.toLowerCase() !== item.title.trim().toLowerCase()) {
      translated =
        `<p style="margin:2px 0 0 0; color:#6b7280; font-family:${FONT}; ` +
        `font-size:11pt; line-height:1.4; font-style:italic;">${escapeHtml(titleEn)}</p>`;
    }

    const host = hostOf(item.link) || hostOf(reg.baseUrl);

    return `
    <div style="margin:0 0 24px 0; padding:20px; background:#fff;
                border:1px solid #e5e7eb; border-radius:10px; font-family:${FONT};">
        <h3 style="margin:0 0 2px 0; color:#0f172a; font-family:${FONT};
                   font-size:14pt; line-height:1.4; font-weight:bold;">${escapeHtml(item.title)}</h3>
        ${translated}
        <p style="margin:8px 0 14px 0; color:#6b7280; font-family:${FONT}; font-size:11pt;">
            ${dateLine}
        </p>

        <div style="background:${summaryBg}; border-left:4px solid ${summaryEdge};
                    padding:14px 16px; margin:14px 0; border-radius:4px;">
            <p style="margin:0 0 6px 0; font-family:${FONT}; font-weight:bold;
                      color:${summaryTextColor}; font-size:11pt;">${summaryLabel}</p>
            <p style="margin:0; color:#374151; font-family:${FONT}; font-size:12pt;
                      line-height:1.6; text-align:justify;">${escapeHtml(ai.summary ?? '')}</p>
        </div>

        <div style="background:${pointsBg}; border-left:4px solid ${pointsEdge};
                    padding:14px 16px; margin:14px 0; border-radius:4px;">
            <p style="margin:0 0 8px 0; font-family:${FONT}; font-weight:bold;
                      color:${pointsTextColor}; font-size:11pt;">${pointsLabel}</p>
            <ul style="margin:0; padding-left:20px;">${learning}</ul>
        </div>

        ${cta}

        <p style="margin:14px 0 0 0; font-family:${FONT};">
            <a href="${escapeHtml(item.link)}" style="color:${primary}; font-family:${FONT};
               font-weight:bold; font-size:12pt; text-decoration:none;">
               View full document on ${escapeHtml(host)}
            </a>
        </p>
    </div>`;
  }

  /** The whole email. */
  buildEmail(items: MonitorItem[], reg: RegulatorConfig): string {
    const cfg = appConfig();
    const today = longToday();
    const primary = cfg.primaryColor;
    const blocks = items.map((i) => this.buildBlock(i, reg)).join('');
    const count = items.length;
    const intro = count === 1 ? 'a newly published item' : `${count} newly published items`;

    // Flag strip and subsidiary ribbon: only for cross-border subsidiary
    // monitors. Home-country (Nigerian) regulators keep the plain navy header.
    let flagStrip = '';
    let ribbon = '';
    if (reg.subsidiaryBranding) {
      const flag = reg.flagColors?.length ? reg.flagColors : [primary, primary, primary];
      const width = Math.round((100 / flag.length) * 100) / 100;
      // font-size:0 and an exact line-height stop Outlook adding phantom space.
      const cells = flag
        .map(
          (c) =>
            `<td width="${width}%" style="background:${c}; height:10px; line-height:10px; ` +
            `font-size:0; mso-line-height-rule:exactly;">&nbsp;</td>`,
        )
        .join('');
      flagStrip =
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ' +
        'border="0" style="border-collapse:collapse; width:100%;">' +
        `<tr>${cells}</tr></table>`;

      ribbon = `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
               border="0" style="border-collapse:collapse; width:100%;">
          <tr>
            <td style="background:#eef2f7; border-left:5px solid ${flag[0]};
                       border-right:1px solid #e5e7eb; border-bottom:1px solid #e5e7eb;
                       padding:12px 24px; font-family:${FONT}; font-size:11pt;">
                <span style="color:${primary}; font-weight:bold;">
                    CROSS BORDER SUBSIDIARY MONITORING
                </span>
                <span style="color:#6b7280;">
                    &nbsp;|&nbsp; ${escapeHtml(reg.country)} &nbsp;|&nbsp; ${escapeHtml(reg.subsidiary)}
                </span>
            </td>
          </tr>
        </table>`;
    }

    // Subsidiary emails carry the country in the ribbon, so the header shows the date alone.
    const subtitle = reg.subsidiaryBranding ? today : `${escapeHtml(reg.subsidiary)} | ${today}`;
    // Rounded header corners only when nothing sits above the header.
    const headerRadius = reg.subsidiaryBranding ? '' : 'border-radius:10px 10px 0 0;';
    const role = reg.regulatorRole ?? 'the primary regulator of';
    const footerNote =
      reg.footerNote ??
      'Note:  This is an automated notification from the Internal Audit Regulatory Circular Monitoring System.';

    return `
    <html><body style="font-family:${FONT}; background:#f3f4f6; padding:0; margin:0;">
      <div style="width:100%; margin:0;">

        ${flagStrip}

        <div style="background:${primary}; padding:24px 28px; ${headerRadius} text-align:center;">
            <h2 style="margin:0; color:#fff; font-family:${FONT};
                       font-size:18pt; font-weight:bold;">
                ${escapeHtml(reg.regulator)} Regulatory Notification
            </h2>
            <p style="margin:8px 0 0 0; color:${cfg.primaryLight};
                      font-family:${FONT}; font-size:11pt;">
                ${subtitle}
            </p>
        </div>

        ${ribbon}

        <div style="background:#fff; padding:24px 28px;
                    border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            <p style="margin:0; color:#0f172a; font-family:${FONT};
                      font-size:12pt; line-height:1.6; text-align:justify;">
                Dear Team,<br><br>
                This is a regulatory update from the ${escapeHtml(reg.regulator)} (${escapeHtml(reg.country)}),
                ${role} ${escapeHtml(reg.subsidiary)}, regarding ${intro}. Details are below.
            </p>
        </div>

        <div style="background:#f9fafb; padding:14px 28px;
                    border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            ${blocks}
        </div>

        <div style="background:#fff; padding:24px 28px;
                    border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            <p style="margin:0; color:#0f172a; font-family:${FONT};
                      font-size:12pt; line-height:1.6;">Best regards.</p>
        </div>

        <div style="background:${cfg.footerBg}; padding:20px 28px;
                    color:${cfg.footerText};
                    font-family:${FONT}; font-size:11pt; text-align:center; line-height:1.6;">
            ${footerNote}
        </div>

        <!-- Credit band, full width, Access orange, on every subsidiary email. -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
               style="border-collapse:collapse;">
          <tr><td bgcolor="#EF7D00" style="background:#EF7D00; padding:3px 28px;
                 border-radius:0 0 10px 10px; text-align:center; font-family:${FONT};
                 font-size:9pt; line-height:1.2; color:#ffffff; letter-spacing:0.3px;">
            Developed by <b>James Orji</b>
          </td></tr>
        </table>

      </div>
    </body></html>
    `;
  }

  /** Country-first subject line, e.g. "Ghana | Bank of Ghana Update: ...". */
  buildSubject(items: MonitorItem[], reg: RegulatorConfig, reviewMode: boolean): string {
    const prefix = reg.subsidiaryBranding ? `${reg.country} | ${reg.regulator}` : `New ${reg.shortName}`;
    let subject: string;
    if (items.length === 1) {
      const title = items[0].title;
      subject = `${prefix} Update: ` + (title.length <= 70 ? title : title.slice(0, 67) + '...');
    } else {
      subject = `${prefix} Updates: ${items.length} New Items`;
    }
    return reviewMode ? `[REVIEW REQUIRED] ${subject}` : subject;
  }

  /** Amber banner placed above a held (bulk) batch. */
  reviewBanner(): string {
    return (
      '<div style="background:#b45309; color:#ffffff; padding:14px 18px; ' +
      `font-family:${FONT}; font-size:12pt; line-height:1.6; text-align:justify;">` +
      'REVIEW REQUIRED: An unusually large batch was detected in a single run, which ' +
      'normally indicates a re-listing on the regulator portal rather than genuine new ' +
      'publications. These items have NOT been sent to the group distribution list. ' +
      'Please review and forward only those that are genuinely new and relevant.' +
      '</div>'
    );
  }
}
