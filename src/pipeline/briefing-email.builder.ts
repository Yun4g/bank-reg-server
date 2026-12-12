import { Injectable } from '@nestjs/common';
import { RegulatorConfig } from '../config/regulator.types';
import { escapeHtml, hostOf, longToday } from '../common/text.utils';
import { Deadline, MonitorItem } from '../monitor/item.types';


export interface EffectiveBranding {
  displayName: string;
  logoUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  footerText: string;
  subjectPrefix: string | null;
}

export const PLATFORM_NAME = 'Kovapage Finregis';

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

/* Palette shared with the web app (bank Regulator/src/app/globals.css). */
const C = {
  paper: '#f3f5f9',
  surface: '#ffffff',
  ink: '#0b1631',
  ink2: '#3a4560',
  ink3: '#5f6a80',
  line: '#eaeef4',
  signal: '#e8590c',
  signalSoft: '#fdeee4',
  warn: '#8a4f00',
  warnSoft: '#fdf1dc',
  muted: '#eef1f6',
  brandSoft: '#e9effc',
};
const FONT = "'Plus Jakarta Sans','Segoe UI',Helvetica,Arial,sans-serif";

const DAY_MS = 86_400_000;

/** "in 12 days", "today", "3 days ago"; empty for relative deadlines. */
function countdown(d: Deadline, now = new Date()): string {
  if (!d.iso) return '';
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((Date.parse(`${d.iso}T00:00:00Z`) - today) / DAY_MS);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1) return `in ${days} days`;
  return days === -1 ? 'yesterday' : `${-days} days ago`;
}

function isPast(d: Deadline, now = new Date()): boolean {
  return !!d.iso && Date.parse(`${d.iso}T23:59:59Z`) < now.getTime();
}


@Injectable()
export class BriefingEmailBuilder {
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
    const allDeadlines = items.flatMap((i) => (i.ai?.no_content ? [] : (i.ai?.deadlines ?? []).map((d) => ({ d, item: i }))));
    const upcoming = allDeadlines.filter((x) => !isPast(x.d));
    const next = upcoming.find((x) => x.d.iso);

    const preheader =
      `${count === 1 ? '1 new publication' : `${count} new publications`} from the ${reg.regulator}` +
      (next ? `. Next deadline: ${next.d.date}.` : '.');

    const accent = reg.flagColors?.length
      ? `<tr><td style="padding:0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>${reg.flagColors
          .map((c) => `<td style="background:${escapeHtml(c)};height:5px;line-height:5px;font-size:0;mso-line-height-rule:exactly;">&nbsp;</td>`)
          .join('')}</tr></table></td></tr>`
      : `<tr><td style="background:${primary};height:5px;line-height:5px;font-size:0;mso-line-height-rule:exactly;">&nbsp;</td></tr>`;

    const brand = b.logoUrl
      ? `<img src="${escapeHtml(b.logoUrl)}" alt="${escapeHtml(b.displayName)}" height="32" style="height:32px;max-width:180px;display:block;border:0;">`
      : `<span style="font-family:${FONT};font-size:15px;font-weight:700;color:${C.ink};">${escapeHtml(b.displayName)}</span>`;

    const banner = reviewMode
      ? `<tr><td style="padding:0 32px 8px 32px;">
           <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">
             <tr><td style="background:${C.warnSoft};border:1px solid #f3d9a8;border-radius:10px;padding:14px 16px;font-family:${FONT};font-size:14px;line-height:1.55;color:${C.warn};">
               <strong>REVIEW REQUIRED.</strong> An unusually large batch arrived in one run, which usually means the regulator
               re-listed older documents. Check these items and forward only those that are genuinely new.
             </td></tr>
           </table>
         </td></tr>`
      : '';

    const regarding = a.entityName ? `, relevant to ${escapeHtml(a.entityName)}` : '';
    const lead =
      count === 1
        ? `The ${escapeHtml(reg.regulator)} has published a new item${regarding}.`
        : `The ${escapeHtml(reg.regulator)} has published ${count} new items${regarding}.`;

    const deadlinePanel = upcoming.length
      ? `<tr><td style="padding:8px 32px 8px 32px;">
           <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;background:${C.signalSoft};border-radius:12px;">
             <tr><td style="padding:18px 20px 6px 20px;font-family:${FONT};font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:${C.signal};">
               Deadlines
             </td></tr>
             ${upcoming
               .map(
                 (x) => `<tr><td style="padding:6px 20px;">${this.deadlineRow(x.d, count > 1 ? x.item.title : null)}</td></tr>`,
               )
               .join('')}
             <tr><td style="height:12px;line-height:12px;font-size:0;">&nbsp;</td></tr>
           </table>
         </td></tr>`
      : '';

    // With one item the top panel already lists its deadlines, so the card leaves them out.
    const cards = items.map((i, n) => this.card(i, reg, primary, n === items.length - 1, count > 1 || !upcoming.length)).join('');

    return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${escapeHtml(reg.regulator)} briefing</title>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  a{color:${primary};}
  @media (max-width:620px){ .px{padding-left:20px !important;padding-right:20px !important;} .h1{font-size:22px !important;} }
</style>
</head>
<body style="margin:0;padding:0;background:${C.paper};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.paper};border-collapse:collapse;">
<tr><td align="center" style="padding:28px 12px;">
  <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;border-collapse:separate;background:${C.surface};border:1px solid ${C.line};border-radius:16px;overflow:hidden;">
    ${accent}
    <tr><td class="px" style="padding:22px 32px 0 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="left" valign="middle">${brand}</td>
        <td align="right" valign="middle" style="font-family:${FONT};font-size:12px;color:${C.ink3};white-space:nowrap;">${longToday()}</td>
      </tr></table>
    </td></tr>
    <tr><td class="px" style="padding:26px 32px 6px 32px;font-family:${FONT};">
      <div style="font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:${primary};">Regulatory briefing &middot; ${escapeHtml(reg.country)}</div>
      <h1 class="h1" style="margin:8px 0 0 0;font-family:${FONT};font-size:26px;line-height:1.25;font-weight:700;color:${C.ink};">${escapeHtml(reg.regulator)}</h1>
      <p style="margin:10px 0 0 0;font-family:${FONT};font-size:15px;line-height:1.6;color:${C.ink2};">${lead}</p>
    </td></tr>
    ${banner}
    ${deadlinePanel}
    ${cards}
    <tr><td class="px" style="padding:8px 32px 28px 32px;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.ink3};border-top:1px solid ${C.line};">
      <p style="margin:18px 0 6px 0;">${escapeHtml(b.footerText)}</p>
      <p style="margin:0;">Sent by <strong style="color:${C.ink2};">${PLATFORM_NAME}</strong> on behalf of ${escapeHtml(b.displayName)}. Summaries are generated automatically from the regulator's documents; always confirm requirements against the source.</p>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`;
  }

  /** One deadline: date pill, what is due, and (in multi-item emails) which item it comes from. */
  private deadlineRow(d: Deadline, from: string | null): string {
    const when = countdown(d);
    const past = isPast(d);
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;"><tr>
      <td valign="top" width="150" style="width:150px;padding:0 14px 0 0;">
        <div style="display:inline-block;background:${past ? C.muted : C.surface};border:1px solid ${past ? C.line : '#f6c7a8'};border-radius:8px;padding:7px 10px;font-family:${FONT};font-size:13px;font-weight:700;line-height:1.3;color:${past ? C.ink3 : C.ink};">
          ${escapeHtml(d.date)}${when ? `<div style="font-size:11px;font-weight:600;color:${past ? C.ink3 : C.signal};margin-top:2px;">${when}</div>` : ''}
        </div>
      </td>
      <td valign="top" style="font-family:${FONT};font-size:14px;line-height:1.55;color:${C.ink2};padding-top:4px;">
        ${escapeHtml(d.what)}${from ? `<div style="font-size:12px;color:${C.ink3};margin-top:3px;">${escapeHtml(from)}</div>` : ''}
      </td>
    </tr></table>`;
  }


  private card(item: MonitorItem, reg: RegulatorConfig, primary: string, last: boolean, showDeadlines: boolean): string {
    const ai = item.ai ?? { summary: '', learning_points: [], call_to_action: [] };
    const unread = !!ai.no_content;
    const deadlines = unread || !showDeadlines ? [] : (ai.deadlines ?? []);
    const host = hostOf(item.link) || hostOf(reg.baseUrl);
    const titleEn = (ai.title_english ?? '').trim();
    const translated =
      titleEn && titleEn.toLowerCase() !== item.title.trim().toLowerCase()
        ? `<p style="margin:4px 0 0 0;font-family:${FONT};font-size:13px;font-style:italic;color:${C.ink3};">${escapeHtml(titleEn)}</p>`
        : '';
    const meta = item.dateStr ? `Published ${escapeHtml(item.dateStr)}` : 'Recently published';
    const tag = unread
      ? `&nbsp;&nbsp;<span style="display:inline-block;background:${C.muted};border:1px solid ${C.line};border-radius:999px;padding:2px 9px;font-size:10px;letter-spacing:0.8px;color:${C.ink3};">NOT ANALYSED</span>`
      : '';

    // Each part of the briefing carries a coloured label tag: Summary, Deadlines, Key points, Action required.
    const label = (text: string, color: string, bg: string, top = 20) =>
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:${top}px 0 10px 0;"><tr>` +
      `<td style="background:${bg};border-radius:6px;padding:4px 10px;font-family:${FONT};font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${color};">${text}</td>` +
      `</tr></table>`;
    const section = (text: string, color: string, bg: string, inner: string) => label(text, color, bg) + inner;

    const bullets = (ai.learning_points ?? [])
      .map(
        (t) => `<tr><td valign="top" width="18" style="width:18px;padding:9px 0 0 2px;"><div style="width:6px;height:6px;border-radius:3px;background:${primary};font-size:0;line-height:0;">&nbsp;</div></td>
          <td style="padding:2px 0 6px 0;font-family:${FONT};font-size:14px;line-height:1.6;color:${C.ink2};">${escapeHtml(t)}</td></tr>`,
      )
      .join('');
    const actions = (ai.call_to_action ?? [])
      .map(
        (t, i) => `<tr><td valign="top" width="30" style="width:30px;padding:2px 0 0 0;"><div style="width:22px;height:22px;border-radius:11px;background:#fdecea;color:#b42318;font-family:${FONT};font-size:12px;font-weight:700;line-height:22px;text-align:center;">${i + 1}</div></td>
          <td style="padding:2px 0 8px 0;font-family:${FONT};font-size:14px;line-height:1.6;color:${C.ink2};">${escapeHtml(t)}</td></tr>`,
      )
      .join('');
    const table = (rows: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>`;

    const body = unread
      ? `<p style="margin:12px 0 0 0;font-family:${FONT};font-size:14px;line-height:1.6;color:${C.ink3};">${escapeHtml(ai.summary ?? '')}</p>`
      : label('Summary', primary, C.brandSoft, 16) +
        `<p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.65;color:${C.ink};">${escapeHtml(ai.summary ?? '')}</p>` +
        (deadlines.length
          ? section('Deadlines', C.signal, C.signalSoft, deadlines.map((d) => `<div style="padding:4px 0;">${this.deadlineRow(d, null)}</div>`).join(''))
          : '') +
        (bullets ? section('Key points', C.ink2, C.muted, table(bullets)) : '') +
        (actions ? section('Action required', '#b42318', '#fdecea', table(actions)) : '');

    return `<tr><td class="px" style="padding:12px 32px ${last ? '24px' : '8px'} 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border:1px solid ${C.line};border-radius:14px;">
        <tr><td style="padding:22px 22px 22px 22px;">
          <div style="font-family:${FONT};font-size:12px;color:${C.ink3};">${meta}${tag}</div>
          <h2 style="margin:6px 0 0 0;font-family:${FONT};font-size:19px;line-height:1.35;font-weight:700;color:${C.ink};">${escapeHtml(item.title)}</h2>
          ${translated}
          ${body}
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;"><tr>
            <td style="background:${primary};border-radius:8px;">
              <a href="${escapeHtml(item.link)}" style="display:inline-block;padding:11px 18px;font-family:${FONT};font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">Read the source document &rarr;</a>
            </td>
            <td style="padding-left:12px;font-family:${FONT};font-size:12px;color:${C.ink3};">${escapeHtml(host)}</td>
          </tr></table>
        </td></tr>
      </table>
    </td></tr>`;
  }
}
