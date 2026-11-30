/**
 * GENERAL CONFIGURATION (port of CONFIG and SUBSIDIARY_MAILBOXES).
 *
 * Read lazily, so that `dotenv/config` (imported first in main.ts / cli.ts)
 * has populated process.env before anything is read.
 */

/**
 * Each subsidiary's own mailing list. With subsidiary routing on, that
 * country's emails go TO this address with Group Internal Audit in CC.
 * A blank entry falls back to GROUP_RECIPIENTS (still with the CC).
 */
export const SUBSIDIARY_MAILBOXES: Record<string, string> = {
  angola: 'dai@ACCESSBANKPLC.com',
  botswana: 'botswanainternalaudit@accessbankplc.com',
  cameroon: 'Cameroon_Internal_Audit@ACCESSBANKPLC.com',
  drc:
    'Samuel.Gatundo@ACCESSBANKPLC.com; Georges.Methens@ACCESSBANKPLC.com; ' +
    'Patricia.Kalangu@ACCESSBANKPLC.com; Glody.Moussa@ACCESSBANKPLC.com',
  gambia:
    'Aminata.Jaiteh@ACCESSBANKPLC.com; Aminata.Gibba@ACCESSBANKPLC.com; ' +
    'Victor.Mendy@ACCESSBANKPLC.com',
  ghana: 'ghanainternalaudit@accessbankplc.com',
  guinea: 'SaaIsaac.Leno@ACCESSBANKPLC.com; safiatou.soumah@ACCESSBANKPLC.com',
  kenya: 'kenyainternalaudit@accessbankplc.com',
  mozambique: 'internalauditmoz@accessbankplc.com',
  rwanda:
    'Alice.Umulisa@ACCESSBANKPLC.com; Jackline.Mutesi@ACCESSBANKPLC.com; ' +
    'Jeannette.Gahunga@ACCESSBANKPLC.com',
  sierraleone: 'sierraleoneinternalaudit@accessbankplc.com',
  southafrica:
    'internalauditsouthafrica@accessbankplc.com; Halima.Dambha@ACCESSBANKPLC.com; ' +
    'Seelan.Chetty@ACCESSBANKPLC.com; EdwardB@accessbankplc.com; ' +
    'Siyabonga.Nhlapo@Accessbankplc.com; Bohtle.Sibindane@Accessbankplc.com; ' +
    'Mogie.Govender@Accessbankplc.com; Andile.Lose@AccessBankplc.com; ' +
    'Silindile.Dhlamini@AccessBankplc.com; Hendrieka.Noah@AccessBankplc.com; ' +
    'Megan.Lapan@AccessBankplc.com; Thandeka.Sibanyoni@AccessBankplc.com; ' +
    'Nhlakanipho.Kunene@AccessBankplc.com; RobertsS@AccessBankplc.com; ' +
    'Beulah.Zwane@AccessBankplc.com; Basetsana.Motitsoe@AccessBankplc.com; ' +
    'Yolande.Myburgh@AccessBankplc.com',
  tanzania: 'internalaudittanzania@accessbankplc.com',
  zambia: 'ZambiaInternalAudit2@ACCESSBANKPLC.com',
  namibia: 'Henriette.Kido@ACCESSBANK.na; Jason.Shaanika@accessbank.na',
  // No subsidiary list supplied yet: falls back to GROUP_RECIPIENTS.
  uk: '',
};

export interface AppConfig {
  anthropicApiKey: string;
  powerAutomateUrl: string;
  recipients: string;
  reviewRecipients: string;
  subsidiaryRouting: boolean;
  groupCc: string;
  testMode: boolean;
  claudeModel: string;
  daysLookback: number;
  maxPdfChars: number;
  bulkThreshold: number;
  scannedMaxPages: number;
  scannedImageLongEdge: number;
  stateDir: string;
  logFile: string;
  primaryColor: string;
  primaryLight: string;
  footerBg: string;
  footerText: string;
}

let cached: AppConfig | null = null;

export function appConfig(): AppConfig {
  if (cached) return cached;
  const env = process.env;
  cached = {
    anthropicApiKey: env.ANTHROPIC_API_KEY ?? '',
    powerAutomateUrl: env.POWER_AUTOMATE_URL ?? '',
    recipients: env.GROUP_RECIPIENTS ?? '',
    reviewRecipients: env.GROUP_REVIEW_RECIPIENTS || env.GROUP_RECIPIENTS || '',
    // ON from handover (October 2026). Set SUBSIDIARY_ROUTING=false to send
    // everything to GROUP_RECIPIENTS only.
    subsidiaryRouting: (env.SUBSIDIARY_ROUTING ?? 'true').toLowerCase() === 'true',
    groupCc: env.GROUP_CC ?? 'InternalAudit@ACCESSBANKPLC.com',
    testMode: (env.TEST_MODE ?? 'false').toLowerCase() === 'true',
    claudeModel: env.CLAUDE_MODEL || 'claude-haiku-4-5',
    daysLookback: 90,
    maxPdfChars: 20000,
    bulkThreshold: 5,
    // Scanned reading: pages are capped and rendered no larger than 1568px on
    // the long edge, beyond which the vision model gains no further detail.
    scannedMaxPages: 8,
    scannedImageLongEdge: 1568,
    stateDir: env.STATE_DIR || '.',
    logFile: env.LOG_FILE || 'group_monitor.log',
    // Brand colours, consistent with the Nigerian monitors
    primaryColor: '#003E7E',
    primaryLight: '#dbeafe',
    footerBg: '#1e3a5f',
    footerText: '#cfd8e3',
  };
  return cached;
}

export const HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export const RSS_HEADERS: Record<string, string> = {
  ...HEADERS,
  Accept: 'application/rss+xml, application/xml, text/xml, */*',
};

export const FONT = 'Arial, sans-serif';

/** Tests only: forget the cached config so changed env vars are read again. */
export function resetAppConfig(): void {
  cached = null;
}
