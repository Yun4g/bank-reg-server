import { RegulatorConfig } from './regulator.types';

/**
 * Monitors added for the multi-bank platform (Phase 7). Unlike REGULATORS these are
 * not tied to one bank: there is no legacy subsidiary, no GitHub workflow and no
 * seen_*.json; they run only on the database pipeline. Seeded with
 * `npm run monitors:seed-platform`, which leaves them in 'testing' until a platform
 * admin has checked a few real runs and marks them 'ready'.
 */
export const PLATFORM_MONITORS: Record<string, RegulatorConfig> = {
  nigeria: {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'Central Bank of Nigeria',
    shortName: 'CBN',
    baseUrl: 'https://www.cbn.gov.ng',
    feeds: [],

    jsonSources: [
      {
        url: 'https://www.cbn.gov.ng/api/GetAllCirculars',
        title: 'title',
        linkTemplate: '{link}',
        date: 'documentDate',
        dateFormat: 'dmy',
        categories: 'keywords',
      },
    ],
    language: 'English',
    stateFile: 'seen_nigeria.json',
    flagColors: ['#008751', '#FFFFFF', '#008751'],
    silentFirstRun: true,
    daysLookback: 60,
    hardExcludeKeywords: [
      'invitation to bid', 'invitation for bid',
      'expression of interest',
      'request for proposal', 'request for quotation',
      'prequalification', 'pre-qualification',
      'tender document', 'tender notice', 'tenders for',
    ],
    noiseKeywords: [
      'exchange rate', 'treasury bill', 'auction result', 'omo auction',
      'recruitment', 'vacancy', 'job advert',
    ],
    instrumentKeywords: [
      'circular', 'directive', 'guideline', 'guidelines', 'framework', 'regulation',
      'regulations', 'exposure draft', 'policy', 'prudential', 'aml', 'cft',
      'sanction', 'licen', 'revocation', 'capital',
    ],
    regulatorRole: 'central bank and banking supervisor',
  },
};
