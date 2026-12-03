// Combines built.json with the website checks into data/regulators/*.json.
// Usage: node finalize.js <outDir(build)> <checked.tsv>... --date YYYY-MM-DD --to <data/regulators>
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const date = args[args.indexOf('--date') + 1];
const toDir = args[args.indexOf('--to') + 1];
const buildDir = args[0];
const checkFiles = args.slice(1, args.indexOf('--date'));

const records = JSON.parse(fs.readFileSync(path.join(buildDir, 'built.json'), 'utf8'));
const countries = JSON.parse(fs.readFileSync(path.join(buildDir, 'countries.json'), 'utf8'));

// Best result per key across passes: a 2xx/3xx answer beats 4xx/5xx, which beats no answer.
const best = new Map();
const quality = (code) => (/^[23]/.test(code) ? 3 : /^[45]/.test(code) ? 2 : 1);
for (const f of checkFiles) {
  for (const line of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const [, tried, code, finalUrl, title] = line.split('\t');
    // Keyed by host, not record key: keys can change when records are merged.
    let host;
    try { host = new URL(tried).hostname.toLowerCase(); } catch { continue; }
    const cur = best.get(host);
    if (!cur || quality(code) > quality(cur.code)) best.set(host, { tried, code, finalUrl, title: (title || '').trim() });
  }
}

const SLD = new Set(['co', 'com', 'gov', 'org', 'ac', 'or', 'go', 'net', 'gob', 'gv', 'gouv', 'govt', 'edu', 'mil', 'nic', 'int']);
const registrable = (host) => { const p = host.replace(/^www\d?\./, '').split('.'); return p.length >= 3 && SLD.has(p[p.length - 2]) ? p.slice(-3).join('.') : p.slice(-2).join('.'); };
const originOf = (u) => { try { const x = new URL(u); return `${x.protocol}//${x.hostname.toLowerCase()}`; } catch { return null; } };
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&#8211;|&ndash;/g, '–').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d));

const CURRENT = new Set(['existing-monitoring-config', 'platform-admin-request', 'bis-member-central-banks', 'eba-competent-authorities', 'bcbs-members', 'iosco-members', 'egmont-group-members']);
const LABEL = {
  central_bank: 'Central bank', banking_supervisor: 'Banking supervisor', prudential_authority: 'Prudential authority',
  securities_regulator: 'Securities regulator', insurance_regulator: 'Insurance regulator', pension_regulator: 'Pension regulator',
  financial_intelligence_unit: 'Financial intelligence unit', aml_supervisor: 'AML/CFT supervisor', payments_regulator: 'Payments regulator',
  deposit_insurer: 'Deposit insurer', microfinance_supervisor: 'Microfinance supervisor', other_financial_supervisor: 'Financial supervisor', tax_authority: 'Tax authority',
};
const SOURCE_LABEL = {
  'iosco-members': 'IOSCO member', 'bcbs-members': 'Basel Committee member or BCG institution', 'bis-member-central-banks': 'BIS member central bank',
  'eba-competent-authorities': 'EBA competent authority', 'egmont-group-members': 'Egmont Group member FIU',
  'fi-ee-foreign-authorities': 'listed by Finantsinspektsioon (Estonia)', 'fi-se-foreign-authorities': 'listed by Finansinspektionen (Sweden)',
};
const countryName = new Map(countries.map((c) => [c.iso2, c.name]));

const out = [];
const stats = { answered: 0, blocked: 0, unreachable: 0, noWebsite: 0, crossDomainRedirect: 0 };
for (const r of records) {
  const notes = [...r.flags];
  const sources = r.sources.map((s) => ({
    sourceName: s.sourceName, sourceUrl: s.sourceUrl ?? null, listedAs: s.listedAs ?? [], listedWebsite: s.listedWebsite ?? null,
    verifiedAt: CURRENT.has(s.sourceName) && s.sourceName !== 'existing-monitoring-config' && s.sourceName !== 'platform-admin-request' ? date : null,
    note: s.note ?? null,
  }));
  let website = r.website ? originOf(r.website) : null;
  let answered = false;
  const chk = website ? best.get(new URL(website).hostname.toLowerCase()) : undefined;
  if (!website) stats.noWebsite++;
  else if (chk) {
    const code = chk.code;
    if (/^[23]/.test(code) && /perfdrive\.com/i.test(chk.finalUrl)) {
      // Radware bot-protection page, not a real move.
      answered = true; stats.blocked++;
      notes.push('The website sent the automated check to a bot-protection page; open it in a browser to confirm.');
    } else if (/^[23]/.test(code)) {
      answered = true; stats.answered++;
      const fin = originOf(chk.finalUrl);
      if (fin && registrable(new URL(fin).hostname) === registrable(new URL(website).hostname)) website = fin;
      else if (fin) { stats.crossDomainRedirect++; notes.push(`The website redirects to ${new URL(fin).hostname}; confirm which address is official.`); }
    } else if (/^[45]/.test(code)) {
      answered = true; stats.blocked++;
      if (/^(401|403|429|503)$/.test(code)) notes.push(`The website answered HTTP ${code} to the automated check (likely bot protection); open it in a browser to confirm.`);
      else notes.push(`The website answered HTTP ${code}; check the address.`);
    } else {
      stats.unreachable++;
      notes.push(`The website did not answer the automated check on ${date} (three attempts); confirm the address.`);
    }
    sources.push({
      sourceName: 'website-check', sourceUrl: null, listedAs: [], listedWebsite: chk.finalUrl || chk.tried,
      verifiedAt: answered ? date : null,
      note: `Automated check ${date}: HTTP ${chk.code}${chk.title ? `; page title "${decode(chk.title).slice(0, 100)}"` : ''}`,
    });
  }
  const existing = sources.some((s) => s.sourceName === 'existing-monitoring-config');
  const hasCurrent = r.sources.some((s) => CURRENT.has(s.sourceName));
  const isNewAdmin = sources.some((s) => s.sourceName === 'platform-admin-request');
  const clean = notes.length === 0;
  const verified = (existing || isNewAdmin) ? true : hasCurrent && answered && /^[23]/.test(chk?.code ?? '') && clean;
  const jurisdictions = r.countryIso2 ? [r.countryIso2] : r.jurisdictions;
  const where = r.countryIso2 ? (countryName.get(r.countryIso2) ?? r.countryIso2) : `${jurisdictions.length} countries`;
  const listedBy = [...new Set(r.sources.map((s) => SOURCE_LABEL[s.sourceName]).filter(Boolean))];
  out.push({
    key: r.key,
    name: r.name,
    nameEnglish: r.nameEnglish ?? null,
    shortName: r.shortName ?? null,
    aliases: r.aliases.filter((a) => a !== r.name),
    countryIso2: r.countryIso2,
    subJurisdiction: r.subJurisdiction ?? null,
    jurisdictionType: r.jurisdictionType,
    jurisdictions,
    category: r.category,
    functions: r.functions.includes(r.category) ? r.functions : [r.category, ...r.functions],
    description: `${LABEL[r.category]} (${r.jurisdictionType === 'national' ? where + (r.subJurisdiction ? `, ${r.subJurisdiction}` : '') : `regional: ${where}`}).` +
      (listedBy.length ? ` ${listedBy.join('; ')}.` : ''),
    website,
    publicationLanguage: r.publicationLanguage ?? null,
    status: existing ? 'active' : hasCurrent ? 'active' : 'draft',
    monitoringStatus: existing ? 'ready' : 'not_configured',
    verificationStatus: verified ? 'verified' : 'needs_review',
    lastVerifiedAt: verified || answered ? date : null,
    reviewNote: notes.length ? notes.join(' ') : null,
    sources,
  });
}
// Records that need review must say why.
for (const r of out) if (r.verificationStatus === 'needs_review' && !r.reviewNote) r.reviewNote = 'Website not confirmed by the automated check.';

fs.mkdirSync(toDir, { recursive: true });
const meta = {
  datasetVersion: date,
  description: 'Global financial regulator directory: identity only (no monitoring configuration). Built from the sources listed in docs/REGULATOR_DIRECTORY.md; do not edit by hand without updating the sources.',
};
fs.writeFileSync(path.join(toDir, 'regulators.json'), JSON.stringify({ ...meta, regulators: out }, null, 1) + '\n');
fs.writeFileSync(path.join(toDir, 'countries.json'), JSON.stringify({ description: 'ISO 3166-1 countries referenced by regulators.json.', countries }, null, 1) + '\n');
const cnt = (f) => out.reduce((m, r) => ((m[f(r)] = (m[f(r)] ?? 0) + 1), m), {});
console.log({ regulators: out.length, countries: countries.length, ...stats, status: cnt((r) => r.status), verification: cnt((r) => r.verificationStatus) });
