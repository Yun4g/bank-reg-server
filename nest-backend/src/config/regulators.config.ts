import { RegulatorConfig } from './regulator.types';

/**
 * REGULATOR CONFIGURATION
 * -----------------------
 * One entry per subsidiary country. Adding a new country means adding an entry
 * here, not writing new code. This is a field-for-field port of the REGULATORS
 * dict in group_monitor.py; the reasoning behind each keyword list is kept in
 * the comments so nobody "simplifies" a hard-won rule away.
 *
 * Regex patterns are written with String.raw so they read exactly as they did
 * in the Python raw strings. They are compiled with the `s` and `i` flags
 * (Python re.S | re.I).
 */
export const REGULATORS: Record<string, RegulatorConfig> = {
  ghana: {
    country: 'Ghana',
    subsidiary: 'Access Bank Ghana Plc',
    regulator: 'Bank of Ghana',
    shortName: 'BoG',
    baseUrl: 'https://www.bog.gov.gh',
    // Ordered list of sources to try. First one that yields items wins.
    feeds: ['https://www.bog.gov.gh/notice/feed/', 'https://www.bog.gov.gh/feed/'],
    // Fallback if no feed responds: scrape the notices listing.
    listingPage: 'https://www.bog.gov.gh/notice/',
    listingLinkPattern: String.raw`href=["'](https?://www\.bog\.gov\.gh/notice/[^"']+)["']`,
    language: 'English',
    stateFile: 'seen_ghana.json',
    flagColors: ['#CE1126', '#FCD116', '#006B3F'],
    subsidiaryBranding: true,
    // Bank of Ghana serves an INCOMPLETE certificate chain (the DigiCert Global
    // G2 TLS RSA SHA256 2020 CA1 intermediate is missing). This file supplies it;
    // verification stays fully on. WATCH ITEM: the BoG leaf certificate expires
    // 24 August 2026; if they renew onto a different intermediate, replace it.
    caBundle: 'certs/bog_intermediate.pem',
    // Procurement adverts are titled "Notice" just like directives, so they are
    // excluded before the instrument check. Never add bare "supply" or "tender".
    // Scam alerts are deliberately NOT excluded (fraud read-across value).
    hardExcludeKeywords: [
      'competitive tendering',
      'invitation to bid', 'invitation for bid',
      'expression of interest',
      'request for proposal', 'request for quotation',
      'procurement and supply', 'procurement of',
      'prequalification', 'pre-qualification',
      'tender document',
    ],
    // Routine high-volume publications. Keep phrases specific: a bare "pricing"
    // would swallow "Prohibition of Pricing ... in Foreign Currency".
    noiseKeywords: [
      'gold coin', 'gold-coin',
      'treasury bill', 't-bill auction', 'bills results',
      'auction result', 'auction results',
      'exchange rate', 'interbank rate', 'daily interbank',
      'weekly bulletin', 'daily rate',
    ],
    instrumentKeywords: [
      'notice', 'directive', 'guideline', 'circular', 'regulation',
      'framework', 'licence', 'license', 'revocation', 'prohibition',
      'capital requirement', 'aml', 'cft', 'supervis',
    ],
  },

  kenya: {
    country: 'Kenya',
    // CONFIRM THE LEGAL ENTITY NAME with Group Office before go-live.
    subsidiary: 'Access Bank Kenya Plc',
    regulator: 'Central Bank of Kenya',
    shortName: 'CBK Kenya',
    baseUrl: 'https://www.centralbank.go.ke',
    // No usable feed: the site RSS carries surveys and job adverts, not circulars.
    feeds: [],
    listingPage:
      'https://www.centralbank.go.ke/policy-procedures/legislation-and-guidelines/circulars/',
    // Anchor mode. The /uploads/banking_circulars/ prefix excludes sidebar PDFs.
    listingAnchorPattern: String.raw`<a\b[^>]*href=["'](/uploads/banking_circulars/[^"']+)["'][^>]*>(.*?)</a>`,
    language: 'English',
    stateFile: 'seen_kenya.json',
    flagColors: ['#000000', '#BB0000', '#006600'],
    subsidiaryBranding: true,
    // ~150 undated documents back to 2008: silent first run, plus a year filter
    // read from the title ("... of 2026") on EVERY run. Titles without a year are kept.
    silentFirstRun: true,
    yearLookback: 1,
    noiseKeywords: [],
    instrumentKeywords: [
      'circular', 'directive', 'guideline', 'regulation', 'notice',
      'prudential', 'aml', 'cft', 'licence', 'license', 'revocation',
      'capital', 'supervis',
    ],
  },

  botswana: {
    country: 'Botswana',
    subsidiary: 'Access Bank Botswana Limited',
    regulator: 'Bank of Botswana',
    shortName: 'BoB',
    baseUrl: 'https://www.bankofbotswana.bw',
    feeds: [],
    // Two sources: the (nearly dormant) circulars page and the press releases
    // page, where public notices with regulatory weight are now published.
    listingPages: [
      {
        listingPage: 'https://www.bankofbotswana.bw/index.php/content/circulars-and-directives',
        listingAnchorPattern: String.raw`<a\b[^>]*href=["']([^"']+\.pdf[^"']*)["'][^>]*>(.*?)</a>`,
        listingTableMode: false,
      },
      {
        // Table mode: ISO <time> date, title, English PDF, Setswana PDF.
        // Only the first PDF per row is taken so the translation is not a duplicate.
        listingPage: 'https://www.bankofbotswana.bw/index.php/press-releases',
        listingTableMode: true,
        listingTitleCellMarker: 'views-field-title',
        listingAnchorPattern: '',
      },
    ],
    language: 'English',
    stateFile: 'seen_botswana.json',
    flagColors: ['#75AADB', '#000000', '#FFFFFF'],
    subsidiaryBranding: true,
    readScanned: true,
    noiseKeywords: [
      'monetary policy committee', 'monetary policy statement',
      'credit rating', 's&p global', 'moody', 'fitch',
      'governor participated', 'governor attended', 'speech',
      'exchange rate', 'pula exchange', 'monthly financial position',
      'economic and financial statistics', 'statistics bulletin',
      'business expectations survey', 'public perception',
      'vacancy', 'vacancies', 'tender', 'procurement',
      'annual report', 'quarterly report',
    ],
    instrumentKeywords: [
      'circular', 'directive', 'guideline', 'regulation',
      'public notice', 'notice to banks', 'determination',
      'prudential', 'aml', 'cft', 'licence', 'license', 'revocation',
      'capital adequacy', 'supervis', 'basel', 'ifrs',
    ],
  },

  tanzania: {
    country: 'Tanzania',
    subsidiary: 'Access Bank Tanzania Limited',
    regulator: 'Bank of Tanzania',
    shortName: 'BoT',
    baseUrl: 'https://www.bot.go.tz',
    feeds: [],
    // Only the regulatory publication categories are fetched at all.
    listingPages: [
      { listingPage: 'https://www.bot.go.tz/Publications/Filter/39' }, // Circulars
      { listingPage: 'https://www.bot.go.tz/Publications/Filter/38' }, // Regulations
      { listingPage: 'https://www.bot.go.tz/Publications/Filter/40' }, // Guidelines
      { listingPage: 'https://www.bot.go.tz/PressRelease' }, // Public Notices
    ],
    listingTableMode: true,
    titleFromAnchor: true,
    // Files are named YYYYMMDD+timestamp.pdf; this avoids the 8/6/2026
    // month-first vs day-first ambiguity in the displayed dates.
    dateFromFilename: true,
    titleStripSuffixes: [
      'Circulars', 'Regulations', 'Guidelines', 'Acts', 'Rules',
      'Frameworks', 'Procedures',
    ],
    language: 'English',
    stateFile: 'seen_tanzania.json',
    flagColors: ['#1EB53A', '#000000', '#00A3DD'],
    subsidiaryBranding: true,
    // BoT labels scholarships, scrap auctions and calendars like directives.
    // Never add "fees and charges", "licence" or "supervision" here.
    hardExcludeKeywords: [
      'scholarship', 'memorial lecture', 'memorial masters',
      'vacancy', 'vacancies', 'aptitude test', 'internship',
      'mnada', // Swahili: public auction
      'issuance calendar', 'issuance calender',
      'mortgage market update',
      'nanenane', // agricultural exhibition
      'commemorative coin', 'commemorative coins',
    ],
    noiseKeywords: [
      // Swahili duplicates of English documents
      'kanuni za', 'tangazo', 'mwongozo', 'waraka', 'taarifa kwa umma',
      // Monetary policy, markets and statistics
      'monetary policy committee', 'monetary policy statement',
      'issuance calendar', 'auction', 'treasury bill', 'treasury bond',
      'yield curve', 'exchange rate', 'economic bulletin',
      'financial position', 'communiqu',
      // Recruitment, scholarships and internal administration
      'scholarship', 'vacancy', 'vacancies', 'recruitment', 'internship',
      'memorial', 'tender', 'procurement', 'expression of interest',
      // Project documentation, not regulatory instruments
      'stakeholder engagement plan', 'environment and social management',
      'p500471', 'survey of companies', 'public holidays',
    ],
    instrumentKeywords: [
      'circular', 'directive', 'guideline', 'regulation', 'notice',
      'framework', 'licence', 'license', 'revocation', 'prudential',
      'aml', 'cft', 'supervis', 'capital', 'basel', 'compliance',
    ],
  },

  uk: {
    country: 'United Kingdom',
    subsidiary: 'The Access Bank UK Limited',
    // Two regulators: PRA (prudential) and FCA (conduct). Both feeds are merged.
    regulator: 'PRA and FCA',
    shortName: 'PRA/FCA',
    baseUrl: 'https://www.bankofengland.co.uk',
    feeds: ['https://www.bankofengland.co.uk/rss/news', 'https://www.fca.org.uk/news/rss.xml'],
    combineFeeds: true,
    language: 'English',
    stateFile: 'seen_uk.json',
    flagColors: ['#C8102E', '#FFFFFF', '#012169'],
    subsidiaryBranding: true,
    // REQUIRED KEYWORDS: the UK inverts the usual logic. A title must contain
    // one of these to pass at all, because most BoE/FCA output is not
    // supervisory. Announcement vocabulary was added after live testing.
    requireKeywords: [
      // Formal instruments and the regulators themselves
      'pra ', 'prudential', 'supervis', 'capital requirement',
      'consultation paper', 'consultation', 'policy statement',
      'supervisory statement', 'statement of policy', 'joint statement',
      'rulebook', 'handbook', 'memorandum of understanding',
      'directive', 'regulation', 'rules', 'regime', 'reforms',
      // Financial crime
      'aml', 'money laundering', 'financial crime', 'sanctions',
      // Operational and technology risk
      'operational resilience', 'resilience', 'cyber',
      'critical third part', 'outsourcing', 'third party risk',
      // Reporting and conduct
      'reporting requirement', 'transaction reporting',
      'consumer duty', 'senior manager', 'smcr',
      // Prudential and market infrastructure
      'basel', 'liquidity', 'stress test', 'resolution',
      'authorisation', 'authorised firm', 'annex 1',
      'settlement', 'tokenis', 'market transparency',
      'ring-fence', 'ring fence',
    ],
    hardExcludeKeywords: [
      'minutes of the', 'committee minutes', 'record –', 'record -',
      'letter from the governor', 'letter to the governor',
      'speech', 'appoints', 'appointment of chair',
      'weekly report', 'quarterly report', 'annual report',
      "agents' summary", 'decision maker panel',
      'market participants survey', 'turnover survey',
      'podcast', 'blog', 'media library', 'events',
      'monetary policy summary', 'monetary policy report',
      'bank rate', 'asset purchase facility',
    ],
    // Enforcement against named third parties is news, not an obligation.
    noiseKeywords: [
      'enters administration', 'fines ', 'bans ', 'banned',
      'censures', 'tribunal upholds', 'charged with',
      'convicted', 'sentenced', 'prosecut',
    ],
    // "handbook" deliberately removed (it auto-kept a developer blog post).
    instrumentKeywords: [
      'policy statement', 'supervisory statement', 'consultation paper',
      'statement of policy', 'directive', 'rulebook',
      'prudential', 'capital requirement', 'regime',
    ],
  },

  mozambique: {
    country: 'Mozambique',
    subsidiary: 'Access Bank Mozambique',
    regulator: 'Banco de Moçambique',
    shortName: 'BM',
    baseUrl: 'https://www.bancomoc.mz',
    feeds: [],
    // Only Avisos and Circulares. PAGINATION: page=N is one page of five, it
    // does NOT accumulate, so pages 1 and 2 of each category are fetched.
    listingPages: [
      { listingPage: 'https://www.bancomoc.mz/pt/o-banco/normativos/?category=Avisos&page=1' },
      { listingPage: 'https://www.bancomoc.mz/pt/o-banco/normativos/?category=Avisos&page=2' },
      { listingPage: 'https://www.bancomoc.mz/pt/o-banco/normativos/?category=Circulares&page=1' },
      { listingPage: 'https://www.bancomoc.mz/pt/o-banco/normativos/?category=Circulares&page=2' },
    ],
    // Block mode: <div class="download"> holding link, date and title.
    listingBlockPattern: String.raw`<div class="download">(.*?)</div>`,
    listingBlockTitlePattern: String.raw`<p class="download__title">(.*?)</p>`,
    listingBlockDatePattern: String.raw`<p class="download__date">(.*?)</p>`,
    language: 'Portuguese',
    stateFile: 'seen_mozambique.json',
    flagColors: ['#009739', '#000000', '#D21034'],
    subsidiaryBranding: true,
    noiseKeywords: [],
    instrumentKeywords: [
      'aviso', 'circular', 'decreto', 'lei ', 'regulament',
      'despacho', 'norma', 'instru',
      'notice', 'directive', 'regulation', 'guideline',
    ],
  },

  drc: {
    country: 'Democratic Republic of Congo',
    subsidiary: 'Access Bank D.R. Congo',
    regulator: 'Banque Centrale du Congo',
    shortName: 'BCC',
    baseUrl: 'https://www.bcc.cd',
    // The /feed.xml RSS carries ceremonial news, not instruments.
    feeds: [],
    listingPages: [
      { listingPage: 'https://www.bcc.cd/intermediaires-financiers/reglementation/textes-reglementaires/banques' },
      { listingPage: 'https://www.bcc.cd/intermediaires-financiers/reglementation/textes-reglementaires/affacturage' },
    ],
    // Each item is an anchor wrapping an <article>; href then block.
    listingBlockPattern: String.raw`<a[^>]+href="(/intermediaires-financiers/reglementation/textes-reglementaires/[a-z0-9\-]+/[a-z0-9\-]+)"[^>]*>(.*?)</article>`,
    listingBlockTitlePattern: String.raw`<h3[^>]*>(.*?)</h3>`,
    // "INSTRUCTION N°63" + subject => "INSTRUCTION N°63: Relative au ..."
    listingBlockSubjectPattern: String.raw`<div class="truncate[^"]*"[^>]*>(.*?)</div>`,
    language: 'French',
    stateFile: 'seen_drc.json',
    flagColors: ['#007FFF', '#CE1021', '#F7D618'],
    subsidiaryBranding: true,
    silentFirstRun: true,
    // The page around each instruction is an exchange-rate ticker.
    noPageFallback: true,
    // Every document tested is a scanned image.
    readScanned: true,
    noiseKeywords: [],
    instrumentKeywords: [
      'instruction', 'addendum', 'circulaire', 'directive',
      'règlement', 'reglement', 'arrêté', 'arrete', 'annexe',
      'avis', 'décret', 'decret', 'loi ',
      'notice', 'regulation', 'guideline',
    ],
  },

  guinea: {
    country: 'Guinea',
    subsidiary: 'Access Bank Guinea S.A.',
    regulator: 'Banque Centrale de la République de Guinée',
    shortName: 'BCRG',
    baseUrl: 'https://www.bcrg-guinee.org',
    feeds: ['https://www.bcrg-guinee.org/feed/'],
    language: 'French',
    stateFile: 'seen_guinea.json',
    flagColors: ['#CE1126', '#FCD116', '#009460'],
    subsidiaryBranding: true,
    // Documents sit in a dflip flipbook JS config, not an anchor. The only PDF
    // anchors on the page are sidebar furniture.
    pdfInScriptPattern: String.raw`"source"\s*:\s*"([^"]+?\.pdf)"`,
    noPageFallback: true,
    readScanned: true,
    hardExcludeKeywords: ['discours', 'allocution'],
    noiseKeywords: [
      'discours', 'intervention du gouverneur', 'participation',
      'table ronde', 'mission du fmi', 'article iv',
      'distinction', 'mérite', 'merite', 'nomination',
      'obligations du trésor', 'obligations du tresor',
      'emission des obligations', 'bons du trésor', 'bons du tresor',
      'rapport annuel', "rapport de l'auditeur", 'enquête', 'enquete',
      'recrutement', "appel d'offres", "appels d'offres",
      'séminaire', 'seminaire', 'atelier', 'formation',
      'politique monétaire', 'politique monetaire',
    ],
    instrumentKeywords: [
      'communiqué', 'communique', 'instruction', 'circulaire',
      'règlement', 'reglement', 'décision', 'decision', 'avis',
      'directive', 'arrêté', 'arrete', 'loi ',
      'notice', 'regulation', 'guideline',
    ],
  },

  southafrica: {
    country: 'South Africa',
    subsidiary: 'Access Bank (South Africa) Limited',
    regulator: 'South African Reserve Bank (Prudential Authority)',
    shortName: 'PA',
    baseUrl: 'https://www.resbank.co.za',
    // The SARB site is built from a Solr search feed, read directly here.
    jsonSources: [
      {
        // Everything the Prudential Authority publishes.
        url:
          'https://www.resbank.co.za/bin/sarb/solr/searchForPublication' +
          '?operator=none&tagsListAuthored=SARB%3APublications%2Fprudential-authority' +
          '&childTagSelected=&parentTag=&rows=25&start=0&year=&sort=publishDate_desc',
        listKey: 'solrDocumentList',
        title: 'title',
        link: 'url',
        date: 'publishDate',
        categories: 'categories',
        // Insurer-only material: Access Bank South Africa is a bank.
        excludeCategories: [
          'insurance sector data', 'pa post insurance',
          'pa insurers', 'pa statistics', 'selected trends',
        ],
      },
      {
        // SARB circulars, mainly Exchange Control (banks as authorised dealers).
        url:
          'https://www.resbank.co.za/bin/sarb/solr/searchForPublication' +
          '?operator=none&tagsListAuthored=SARB%3APublications%2Fcirculars' +
          '&childTagSelected=&parentTag=&rows=25&start=0&year=&sort=publishDate_desc',
        listKey: 'solrDocumentList',
        title: 'title',
        link: 'url',
        date: 'publishDate',
        categories: 'categories',
      },
    ],
    feeds: [],
    language: 'English',
    stateFile: 'seen_southafrica.json',
    flagColors: ['#007749', '#FFB81C', '#DE3831'],
    subsidiaryBranding: true,
    silentFirstRun: true,
    hardExcludeKeywords: [
      'assurance limited', 'insurance limited',
      'life limited', 'life (pty)', 'microinsurance', 'insurer',
    ],
    noiseKeywords: [
      'risk free rate', 'equity symmetric', 'banking sector trends',
      'speech', 'address by', 'annual report', 'survey',
    ],
    instrumentKeywords: [
      'circular', 'directive', 'guidance note', 'prudential standard',
      'joint standard', 'communication', 'notice', 'sanction',
      'regulation', 'exchange control',
    ],
  },

  rwanda: {
    country: 'Rwanda',
    subsidiary: 'Access Bank (Rwanda) Plc',
    regulator: 'National Bank of Rwanda',
    shortName: 'BNR',
    baseUrl: 'https://www.bnr.rw',
    jsonSources: [
      { url: 'https://www.bnr.rw/banking_laws', title: 'name', link: 'file', date: 'date_last_modified' },
      { url: 'https://www.bnr.rw/regulatoryframeworks', title: 'name', link: 'file', date: 'date_last_modified' },
      { url: 'https://www.bnr.rw/regulatory_digest_laws', title: 'name', link: 'file', date: 'date_last_modified' },
    ],
    feeds: [],
    language: 'English',
    stateFile: 'seen_rwanda.json',
    flagColors: ['#00A1DE', '#FAD201', '#20603D'],
    subsidiaryBranding: true,
    readScanned: true,
    // Gazette texts are trilingual (Kinyarwanda first); read far enough to reach English.
    maxPdfChars: 60000,
    silentFirstRun: true,
    hardExcludeKeywords: [
      'insurers', 'insurance business', 'insurance sector',
      'pension', 'microfinance', 'dtmi',
    ],
    noiseKeywords: [],
    instrumentKeywords: [
      'regulation', 'directive', 'guideline', 'instruction', 'circular',
      'law n', 'law no', 'notice',
    ],
  },

  zambia: {
    country: 'Zambia',
    subsidiary: 'Access Bank Zambia Limited',
    regulator: 'Bank of Zambia',
    shortName: 'BoZ',
    baseUrl: 'https://www.boz.zm',
    // Drupal JSON:API, newest first, PDF joined in from the file records.
    jsonSources: [
      {
        url:
          'https://www.boz.zm/jsonapi/node/regulatory_framework' +
          '?sort=-created&page[limit]=30&include=field_regulatory_file',
        jsonapi: true,
        fileRelationship: 'field_regulatory_file',
        // "created" = when BoZ put it on the site, which is what makes it new.
        title: 'title',
        link: '_file_url',
        date: 'created',
      },
    ],
    feeds: [],
    language: 'English',
    stateFile: 'seen_zambia.json',
    flagColors: ['#198A00', '#DE2010', '#000000'],
    subsidiaryBranding: true,
    readScanned: true,
    silentFirstRun: true,
    hardExcludeKeywords: ['decision tree'],
    noiseKeywords: [],
    // Whole phrases only: a bare "act" or "order" would match "impact"/"border".
    instrumentKeywords: [
      'circular', 'directive', 'regulation', 'guideline', 'rules',
      'order no', 'statutory instrument', 'framework',
    ],
  },

  sierraleone: {
    country: 'Sierra Leone',
    subsidiary: 'Access Bank Sierra Leone Limited',
    regulator: 'Bank of Sierra Leone',
    shortName: 'BSL',
    // The bare domain. www.bsl.gov.sl does not resolve.
    baseUrl: 'https://bsl.gov.sl/',
    feeds: [],
    listingPages: [
      { listingPage: 'https://bsl.gov.sl/' },
      { listingPage: 'https://bsl.gov.sl/Banking_Supervision.html' },
      { listingPage: 'https://bsl.gov.sl/Archive.html' },
    ],
    listingAnchorPattern: String.raw`<a\b[^>]*href=["']([^"']+\.pdf)["'][^>]*>(.*?)</a>`,
    silentFirstRun: true,
    readScanned: true,
    language: 'English',
    stateFile: 'seen_sierraleone.json',
    flagColors: ['#1EB53A', '#FFFFFF', '#0072C6'],
    subsidiaryBranding: true,
    hardExcludeKeywords: [
      'bidding doc', 'procurement', 'expression of interest', 'reoi',
      'supply and installation', 'supply of', 'lot 1', 'lot 2', 'tender',
      'request for proposal', 'rfp', 'auction calendar', 'mpc calendar',
      'annual report', 'monetary policy report', 'monetary policy statement',
      'organogram', 'managing directors', 'heads of commercial banks',
      'security features', 'mapping report', 'frequently asked', 'faq',
      'template', 'questionnaire', 'assessment criteria',
      'financial stability report', 'new generation currency',
    ],
    noiseKeywords: ['press release', 'speech', 'statement by'],
    instrumentKeywords: [
      'directive', 'guideline', 'regulation', 'circular', 'notice',
      'framework', 'act ', 'policy',
    ],
  },

  gambia: {
    country: 'The Gambia',
    subsidiary: 'Access Bank (Gambia) Limited',
    regulator: 'Central Bank of The Gambia',
    shortName: 'CBG',
    baseUrl: 'https://www.cbg.gm',
    feeds: [],
    listingPage: 'https://www.cbg.gm/banking-supervision',
    // Only the text before the first nested <div> is the title.
    listingAnchorPattern: String.raw`<a class="brochure download" href="(/downloads-file/[^"]+)"[^>]*>(?:\s*<span[^>]*></span>)?(.*?)<div`,
    silentFirstRun: true,
    readScanned: true,
    language: 'English',
    stateFile: 'seen_gambia.json',
    flagColors: ['#CE1126', '#0C1C8C', '#3A7728'],
    subsidiaryBranding: true,
    noiseKeywords: [],
    instrumentKeywords: [
      'guideline', 'directive', 'regulation', 'act,', 'act ', 'circular',
      'notice', 'manual',
    ],
  },

  cameroon: {
    country: 'Cameroon',
    subsidiary: 'Access Bank Cameroon PLC',
    regulator: "Commission Bancaire de l'Afrique Centrale (COBAC)",
    shortName: 'COBAC',
    baseUrl: 'https://www.beac.int',
    feeds: [],
    // COBAC publishes late and irregularly via BEAC; this catches what BEAC posts.
    listingPages: [
      { listingPage: 'https://www.beac.int/supervision-bancaire/reglements-de-cobac/' },
      { listingPage: 'https://www.beac.int/supervision-bancaire/instructions-de-cobac/' },
    ],
    // Only links inside the document tables (the sidebar repeats old documents).
    listingAnchorPattern: String.raw`<td>\s*<a href="([^"]+\.pdf)" title="T[^"]*">(.*?)</a>`,
    silentFirstRun: true,
    readScanned: true,
    language: 'French',
    stateFile: 'seen_cameroon.json',
    flagColors: ['#007A5E', '#CE1126', '#FCD116'],
    subsidiaryBranding: true,
    noiseKeywords: ['rapport annuel', 'communiqué de presse', 'communique de presse'],
    instrumentKeywords: [
      'règlement', 'reglement', 'instruction', 'lettre circulaire',
      'décision', 'decision', 'circulaire',
    ],
  },

  angola: {
    country: 'Angola',
    subsidiary: 'Access Bank Angola S.A.',
    regulator: 'Banco Nacional de Angola',
    shortName: 'BNA',
    baseUrl: 'https://www.bna.ao',
    // SharePoint search service behind the site ("Normas" list), POST query.
    jsonSources: [
      {
        url: 'https://www.bna.ao/service/rest/generic/sharepoint/v2/search',
        postBody: {
          url: 'Normas',
          parameters: {
            $top: 30,
            $orderby: 'DataDePublicacao desc',
            $filter: "Visualizar eq 1 and Idioma eq 'Português'",
            $select: '*,FileLeafRef',
          },
        },
        titleTemplate: '{Title}: {Assunto}',
        linkTemplate: 'https://www.bna.ao/service/rest/file/getImg/v2?url=Normas/{FileLeafRef}',
        date: 'DataDePublicacao',
        categories: 'Instrumento',
      },
    ],
    feeds: [],
    language: 'Portuguese',
    stateFile: 'seen_angola.json',
    flagColors: ['#CC092F', '#000000', '#FFCB00'],
    subsidiaryBranding: true,
    readScanned: true,
    silentFirstRun: true,
    noiseKeywords: [],
    instrumentKeywords: [
      'aviso', 'directiva', 'diretiva', 'instrutivo', 'lei ', 'decreto',
      'regulamento', 'circular',
    ],
  },

  namibia: {
    country: 'Namibia',
    subsidiary: 'Access Bank Namibia Limited',
    regulator: 'Bank of Namibia',
    shortName: 'BoN',
    baseUrl: 'https://www.bon.com.na',
    feeds: [],
    // Kentico site; documents served from /getattachment/<id>/.aspx.
    listingPages: [
      { listingPage: 'https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Circulars.aspx' },
      { listingPage: 'https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Determinations.aspx' },
      { listingPage: 'https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Guidelines.aspx' },
      { listingPage: 'https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Regulations.aspx' },
      { listingPage: 'https://www.bon.com.na/Regulations/Banking-Institutions-Act-2023.aspx' },
      { listingPage: 'https://www.bon.com.na/Regulations/Payment-System-Management-Act-2003/Determinations.aspx' },
      { listingPage: 'https://www.bon.com.na/Regulations/Payment-System-Management-Act-2003/Directives.aspx' },
      { listingPage: 'https://www.bon.com.na/Bank/Exchange-Control/Exchange-Control-Circulars.aspx' },
    ],
    listingAnchorPattern: String.raw`<a\b[^>]*href=["']([^"']*getattachment/[^"']+)["'][^>]*>(.*?)</a>`,
    silentFirstRun: true,
    readScanned: true,
    language: 'English',
    stateFile: 'seen_namibia.json',
    flagColors: ['#003580', '#D21034', '#009543'],
    subsidiaryBranding: true,
    // "BID" = Banking Institutions Determination: never use "bid " as a tender filter here.
    hardExcludeKeywords: ['vacanc', 'tender', 'procurement'],
    noiseKeywords: ['travel information'],
    instrumentKeywords: [
      'circular', 'determination', 'guideline', 'regulation', 'directive',
      'bia ', 'big-', 'psd-', 'notice', 'act ',
    ],
  },
  // Future countries slot in here. Countries with a correctly served
  // certificate chain simply omit "caBundle".
};
