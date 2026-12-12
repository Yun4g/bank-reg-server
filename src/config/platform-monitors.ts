import { RegulatorConfig } from './regulator.types';


export const PLATFORM_MONITORS: Record<string, RegulatorConfig> = {
  nigeria: {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'Central Bank of Nigeria',
    shortName: 'CBN',
    baseUrl: 'https://www.cbn.gov.ng',
    feeds: [],

    // The same JSON the CBN website's own Circulars and Press Releases pages read.
    jsonSources: [
      {
        url: 'https://www.cbn.gov.ng/api/GetAllCirculars',
        title: 'title',
        linkTemplate: '{link}',
        date: 'documentDate',
        dateFormat: 'dmy',
        categories: 'keywords',
      },
      {
        url: 'https://www.cbn.gov.ng/api/GetAllPressReleases',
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
      // Export-trade administration: inspection agents and terminal allocations.
      'pre-shipment inspection', 'pre- shipment inspection', 'crude oil terminal',
    ],
    instrumentKeywords: [
      'circular', 'directive', 'guideline', 'guidelines', 'framework', 'regulation',
      'regulations', 'exposure draft', 'policy', 'prudential', 'aml', 'cft',
      'sanction', 'licen', 'revocation', 'capital',
      'guidance', 'requirements', 'cybersecurity', 'enforcement',
    ],
    regulatorRole: 'central bank and banking supervisor',
  },

  'nigeria-sec': {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'Securities and Exchange Commission, Nigeria',
    shortName: 'SEC Nigeria',
    baseUrl: 'https://www.sec.gov.ng',
    // Circulars carry rules, guidelines, sanctions designations and notices to
    // operators; news carries enforcement and public notices. Both feeds' links
    // point at http://localhost (a CMS misconfiguration): the feed fetcher moves
    // them onto baseUrl. Rules/guidelines pages have no feed and are announced
    // by circular, so the circulars feed covers them.
    feeds: ['https://www.sec.gov.ng/feeds/circulars.rss', 'https://www.sec.gov.ng/feeds/news.rss'],
    combineFeeds: true,
    language: 'English',
    stateFile: 'seen_nigeria_sec.json',
    flagColors: ['#008751', '#FFFFFF', '#008751'],
    silentFirstRun: true,
    daysLookback: 60,
    hardExcludeKeywords: [
      'invitation to bid', 'invitation for bid', 'expression of interest',
      'request for proposal', 'request for quotation', 'tender notice', 'procurement',
    ],
    noiseKeywords: [
      'vacancy', 'recruitment', 'webinar', 'pre-registration training', 'new sec nigeria website',
      'service level agreement', 'fintech clinic', 'capital market conference',
    ],
    instrumentKeywords: [
      'circular', { keyword: 'rule', match: 'word' }, { keyword: 'rules', match: 'word' },
      'regulation', 'guideline', 'directive', 'framework', 'exposure draft', 'amendment',
      'sanction', 'designation', 'designated individuals', 'de-listing', 'nigsac',
      { keyword: 'aml', match: 'word' }, { keyword: 'cft', match: 'word' },
      'cybersecurity', 'digital asset', 'virtual asset', 'minimum capital', 'capital requirement',
      'suspension', 'revocation', 'compliance', 'mandatory', 'submission of',
      'fatf', 'high-risk jurisdictions', 'ifrs', 'settlement cycle', 'fraudulent', 'e-registration',
    ],
    regulatorRole: 'capital market regulator',
  },

  'nigeria-pencom': {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'National Pension Commission',
    shortName: 'PenCom',
    baseUrl: 'https://www.pencom.gov.ng',
    // WordPress category feeds: the parent category covers its Circulars, Codes,
    // Frameworks, Guidelines and Regulations sub-categories; the media centre
    // carries press releases (and monthly reports, filtered as noise below).
    feeds: [
      'https://www.pencom.gov.ng/category/regulations-guidelines-circulars-frameworks/feed/',
      'https://www.pencom.gov.ng/category/news-events/media-center/feed/',
    ],
    combineFeeds: true,
    language: 'English',
    stateFile: 'seen_nigeria_pencom.json',
    flagColors: ['#008751', '#FFFFFF', '#008751'],
    silentFirstRun: true,
    daysLookback: 60,
    hardExcludeKeywords: [
      'invitation to bid', 'invitation for bid', 'expression of interest',
      'request for proposal', 'request for quotation', 'tender notice', 'procurement',
    ],
    noiseKeywords: [
      'monthly report', 'quarterly report', 'annual report', 'annual accounts', 'magazine',
      'chronicles', 'vacancy', 'recruitment', 'condolence', 'dashboard', 'quarter report',
    ],
    instrumentKeywords: [
      'circular', 'guideline', 'regulation', 'framework', 'code of', 'directive', 'forbearance',
      'exposure draft', 'amendment', { keyword: 'pfa', match: 'word' }, { keyword: 'pfas', match: 'word' },
      { keyword: 'pfc', match: 'word' }, { keyword: 'pfcs', match: 'word' }, 'custodial', 'investment of pension',
    ],
    regulatorRole: 'pension industry regulator',
  },

  'nigeria-naicom': {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'National Insurance Commission',
    shortName: 'NAICOM',
    // The bare domain: www.naicom.gov.ng fails (certificate name mismatch).
    baseUrl: 'https://naicom.gov.ng',
    // WordPress category feeds. Circular and directive items link straight to the
    // PDF, often as a relative /wp-content/... path: the feed fetcher resolves it.
    feeds: [
      'https://naicom.gov.ng/category/circulars/feed/',
      'https://naicom.gov.ng/category/directives/feed/',
      'https://naicom.gov.ng/category/news/feed/',
    ],
    combineFeeds: true,
    language: 'English',
    stateFile: 'seen_nigeria_naicom.json',
    flagColors: ['#008751', '#FFFFFF', '#008751'],
    silentFirstRun: true,
    daysLookback: 60,
    hardExcludeKeywords: [
      'invitation to bid', 'invitation for bid', 'expression of interest',
      'request for proposal', 'request for quotation', 'tender notice', 'procurement',
    ],
    noiseKeywords: [
      'mourns', 'condolence', 'passing of', 'conference', 'award', 'birthday', 'courtesy visit',
      'vacancy', 'recruitment', 'charges insurance directors', 'emerges', 'inducted', 'faces at',
      'l–r:', 'l-r:', 'forum', 'service charter',
    ],
    instrumentKeywords: [
      'circular', 'directive', 'guideline', 'guidance note', 'regulation', 'framework',
      'exposure draft', 'risk-based capital', 'recapitali', 'takaful', 'reinsurance placement',
      'levy', 'data submission', 'mandatory', 'approval of the commission', 'local content',
      'minimum capital', 'implementation of',
    ],
    regulatorRole: 'insurance industry regulator',
  },

  'nigeria-ndic': {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'Nigeria Deposit Insurance Corporation',
    shortName: 'NDIC',
    baseUrl: 'https://ndic.gov.ng',
    feeds: [],
    // No feed. Press releases and announcements are server-rendered cards
    // (<a class="md-news-card"> with an h3 title and "October 2, 2026" date);
    // policy frameworks are <article class="pub-card"> with a title and only a year.
    listingPages: [
      {
        listingPage: 'https://ndic.gov.ng/news/press-releases',
        listingBlockPattern: String.raw`<a\s+href="([^"]+)"\s+class="md-news-card"[^>]*>(.*?)</a>`,
        listingBlockTitlePattern: String.raw`<h3 class="md-news-title">(.*?)</h3>`,
        listingBlockDatePattern: String.raw`<p class="md-news-date">(.*?)</p>`,
      },
      {
        listingPage: 'https://ndic.gov.ng/news/announcements',
        listingBlockPattern: String.raw`<a\s+href="([^"]+)"\s+class="md-news-card"[^>]*>(.*?)</a>`,
        listingBlockTitlePattern: String.raw`<h3 class="md-news-title">(.*?)</h3>`,
        listingBlockDatePattern: String.raw`<p class="md-news-date">(.*?)</p>`,
      },
      {
        listingPage: 'https://ndic.gov.ng/publications?category=policy-frameworks',
        listingBlockPattern: String.raw`<article class="pub-card">(.*?)</article>`,
        listingBlockTitlePattern: String.raw`<h3 class="pub-card-title">(.*?)</h3>`,
      },
    ],
    language: 'English',
    stateFile: 'seen_nigeria_ndic.json',
    flagColors: ['#008751', '#FFFFFF', '#008751'],
    silentFirstRun: true,
    daysLookback: 60,
    hardExcludeKeywords: [
      'public auction', 'competitive bid', 'sale of assets', 'sales of chattels', 'disposal of',
      'invitation to bid', 'expression of interest', 'request for proposal', 'tender notice',
    ],
    noiseKeywords: [
      'award', 'commends', 'celebrates', "women's day", 'students', 'trade fair', 'immersion',
      'servicom', 'hosts', 'scorecard', 'strengthen partnership', 'benchmark', 'service charter',
    ],
    instrumentKeywords: [
      'liquidation', 'revocation', 'deposit insurance coverage', 'maximum deposit', 'premium',
      'framework', 'guideline', 'regulation', 'circular', 'reimbursement', 'closure of',
      'notice to depositors', 'notice to creditors',
    ],
    regulatorRole: 'deposit insurer and co-supervisor of banks',
  },

  'nigeria-nfiu': {
    country: 'Nigeria',
    subsidiary: 'Banks in Nigeria',
    regulator: 'Nigerian Financial Intelligence Unit',
    shortName: 'NFIU',
    baseUrl: 'https://www.nfiu.gov.ng',
    feeds: [],
    // No feed. Both pages are one <tr> per document: title in an <a title>, a hidden
    // upload date in US order (12/17/2024 3:39:19 PM), and a download link through
    // the site's PreviewFile handler (no .pdf in the URL, so not table mode).
    listingPages: [
      {
        listingPage: 'https://www.nfiu.gov.ng/AdvisoryAndGuidance',
        listingBlockPattern: String.raw`<tr\b[^>]*>(.*?)</tr>`,
        listingBlockTitlePattern: String.raw`<a title="([^"]+)"`,
        listingBlockDatePattern: String.raw`<td style="display:none;">\s*<a[^>]*>\s*(\d{1,2}/\d{1,2}/20\d{2})`,
        listingBlockDateFormat: 'mdy',
      },
      {
        listingPage: 'https://www.nfiu.gov.ng/LawsAndRegulations',
        listingBlockPattern: String.raw`<tr\b[^>]*>(.*?)</tr>`,
        listingBlockTitlePattern: String.raw`<a title="([^"]+)"`,
        listingBlockDatePattern: String.raw`<td style="display:none;">\s*<a[^>]*>\s*(\d{1,2}/\d{1,2}/20\d{2})`,
        listingBlockDateFormat: 'mdy',
      },
      {
        // Typology reports (e.g. "ML/TF Typologies on Environmental Crimes - June 2026"); no dates in the markup.
        listingPage: 'https://www.nfiu.gov.ng/Trendstypo',
        listingBlockPattern: String.raw`<tr\b[^>]*>(.*?)</tr>`,
        listingBlockTitlePattern: String.raw`<a title="([^"]+)"`,
      },
      {
        // Other documents; same table layout, no dates.
        listingPage: 'https://www.nfiu.gov.ng/Odocuments',
        listingBlockPattern: String.raw`<tr\b[^>]*>(.*?)</tr>`,
        listingBlockTitlePattern: String.raw`<a title="([^"]+)"`,
      },
    ],
    language: 'English',
    stateFile: 'seen_nigeria_nfiu.json',
    flagColors: ['#008751', '#FFFFFF', '#008751'],
    silentFirstRun: true,
    daysLookback: 60,
    hardExcludeKeywords: [
      'invitation to bid', 'invitation for bid', 'expression of interest',
      'request for proposal', 'request for quotation', 'tender notice', 'procurement',
    ],
    noiseKeywords: [],
    instrumentKeywords: [
      'advisory', 'guideline', 'guidance', 'regulation', { keyword: 'act', match: 'word' },
      'typolog', 'fatf', 'grey-list', 'increased monitoring', { keyword: 'str', match: 'word' },
      'suspicious transaction', { keyword: 'aml', match: 'word' }, { keyword: 'cft', match: 'word' },
      { keyword: 'cpf', match: 'word' }, 'proliferation', 'sanction', 'money laundering',
      'terrorist financing', 'framework',
    ],
    regulatorRole: 'financial intelligence unit (AML/CFT)',
  },

  'niger-centif': {
    country: 'Niger',
    subsidiary: 'Banks in Niger',
    regulator: 'Cellule Nationale de Traitement des Informations Financières (CENTIF Niger)',
    shortName: 'CENTIF Niger',
    baseUrl: 'https://centif.ne',
    feeds: [],
    // A WordPress site whose news posts are rare; its decrees, laws, instructions,
    // FATF notices and reports are published as uploaded PDFs. The WordPress media
    // API lists those uploads newest first, each with a direct link to the PDF.
    jsonSources: [
      {
        url: 'https://centif.ne/wp-json/wp/v2/media?mime_type=application/pdf&per_page=50&orderby=date&order=desc&_fields=date,source_url,title',
        title: 'title.rendered',
        link: 'source_url',
        date: 'date',
      },
    ],
    language: 'French',
    stateFile: 'seen_niger_centif.json',
    flagColors: ['#E05206', '#FFFFFF', '#0DB02B'],
    silentFirstRun: true,
    daysLookback: 90,
    readScanned: true,
    hardExcludeKeywords: [
      "appel d'offres", 'avis de recrutement', 'recrutement', 'galerie', 'photo',
    ],
    noiseKeywords: [
      'statistiques', 'tableau recapitulatif', 'tableau récapitulatif', 'symposium', 'atelier', 'visite',
    ],
    instrumentKeywords: [
      'décret', 'decret', { keyword: 'loi', match: 'word' }, 'ordonnance', 'instruction', 'circulaire', 'directive', 'règlement',
      'reglement', 'décision', 'decision', 'arrêté', 'arrete', 'liste grise', 'gafi', 'giaba',
      'sanction', { keyword: 'gel', match: 'word' }, 'blanchiment', 'financement du terrorisme', 'lbc', 'seuil', 'assujettis',
      'epnfd', 'psav', 'obnl', 'déclaration de soupçon', 'declaration de soupcon', 'rapport annuel',
    ],
    regulatorRole: 'financial intelligence unit (AML/CFT) of Niger',
  },
};
