// Builds the regulator directory from candidates.json plus the existing records.
// Usage: node build.js <candidates.json> <existing.json> <outDir>
// Every value comes from a directory page or the existing configuration; nothing
// is invented. Where sources disagree or are weak the record is flagged instead.
const fs = require('fs');
const path = require('path');
const iso = require('i18n-iso-countries');

const [candFile, existingFile, outDir] = process.argv.slice(2);
const candidates = JSON.parse(fs.readFileSync(candFile, 'utf8'));
const existing = JSON.parse(fs.readFileSync(existingFile, 'utf8'));

// ================================================================ countries
const ALIAS = {
  'Bosnia and Herzegovina, Federation of': 'BA', 'Srpska, Republic of': 'BA', 'British Virgin Islands': 'VG', Brunei: 'BN',
  'Cabo Verde': 'CV', 'Cape Verde': 'CV', 'Chinese Taipei': 'TW', Columbia: 'CO', Czech: 'CZ', 'Côte D’Ivoire (Ivory Coast)': 'CI',
  'Holy See (Vatican City)': 'VA', 'Hong Kong SAR': 'HK', Hongkong: 'HK', Italia: 'IT', Korea: 'KR', 'Kyrgyz Republic': 'KG',
  'Lao PDR': 'LA', Macau: 'MO', Macedonia: 'MK', Moldavia: 'MD', Moldova: 'MD', 'Republic of South Africa': 'ZA',
  'Republic of Naoero': 'NR', 'Russia *Suspended*': 'RU', Sambia: 'ZM', 'Sint Maarten': 'SX', 'Slovak Republic': 'SK',
  Syria: 'SY', 'Timor-Leste (East Timor)': 'TL', 'Turks & Caicos': 'TC', 'United Arab Emirates (the)': 'AE',
  'United Kingdom (the)': 'GB', 'United States (the)': 'US', 'Viet Nam': 'VN', Kosovo: 'XK',
};
const SUBNATIONAL = {
  'AIFC, Astana': ['KZ', 'Astana International Financial Centre'], 'Abu Dhabi': ['AE', 'Abu Dhabi Global Market'],
  'DIFC, Dubai': ['AE', 'Dubai International Financial Centre'], Dubai: ['AE', 'Dubai International Financial Centre'],
  Labuan: ['MY', 'Labuan'], Alberta: ['CA', 'Alberta'], 'British Columbia': ['CA', 'British Columbia'],
  Ontario: ['CA', 'Ontario'], Quebec: ['CA', 'Quebec'],
  'Bosnia and Herzegovina, Federation of': ['BA', 'Federation of Bosnia and Herzegovina'], 'Srpska, Republic of': ['BA', 'Republika Srpska'],
};
const EU27 = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const EURO_AREA = ['AT', 'BE', 'BG', 'HR', 'CY', 'EE', 'FI', 'FR', 'DE', 'GR', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PT', 'SK', 'SI', 'ES'];
const CEMAC = ['CM', 'CF', 'TD', 'CG', 'GQ', 'GA'];
const WAEMU = ['BJ', 'BF', 'CI', 'GW', 'ML', 'NE', 'SN', 'TG'];
const ECCU = ['AI', 'AG', 'DM', 'GD', 'MS', 'KN', 'LC', 'VC'];
const REGIONAL = [
  { re: /european securities and markets authority/i, key: 'eu-esma', countries: EU27, shortName: 'ESMA', name: 'European Securities and Markets Authority' },
  { re: /european central bank/i, key: 'eu-ecb', countries: EURO_AREA, shortName: 'ECB', name: 'European Central Bank' },
  { re: /cosumaf|march[ée] financier de l'afrique centrale/i, key: 'cemac-cosumaf', countries: CEMAC, shortName: 'COSUMAF', name: "Commission de Surveillance du Marché Financier de l'Afrique Centrale" },
  { re: /march[ée]s financiers de l.umoa/i, key: 'waemu-amf-umoa', countries: WAEMU, shortName: 'AMF-UMOA', name: "Autorité des Marchés Financiers de l'UMOA" },
  { re: /eastern caribbean securities regulatory commission/i, key: 'eccu-ecsrc', countries: ECCU, shortName: 'ECSRC', name: 'Eastern Caribbean Securities Regulatory Commission' },
];
const NOT_REGULATORS = [/\bassociation of\b/i, /\bnational association\b/i,/asian development bank/i, /international bank for reconstruction/i, /international monetary fund/i, /^european commission$/i, /union of arab securities authorities/i];
// Directory entries that name two bodies in one line.
const SPLIT_ENTRY = {
  'BaFin and Bundesbank': ['Federal Financial Supervisory Authority (BaFin)', 'Deutsche Bundesbank'],
  'Croatian National Bank for credit institutions and Croatian Financial Services Supervisory Agency for investment firms': ['Croatian National Bank', 'Croatian Financial Services Supervisory Agency'],
};
// The same body listed under a former or translated name.
//   AE: SCA was renamed Capital Market Authority (sca.ae and sca.gov.ae both redirect to uaecma.gov.ae).
//   DO: SIV became SIMV (siv.gob.do redirects to simv.gob.do).
//   IT: ISVAP was replaced by IVASS (isvap.it redirects to ivass.it); 'ISVASS' is the Swedish list's spelling.
//   CL: 'Financial Markets Commission' is the English name of the CMF.
//   AE: Abu Dhabi Global Market is the financial centre whose regulator is the FSRA (website adgm.com).
//   CN: the NFRA replaced the CBIRC in 2023.
const MERGE = [
  { iso2: 'AE', into: /^capital market authority$/i, from: /^securities and commodities authority$/i },
  { iso2: 'DO', into: /superintendencia del mercado de valores/i, from: /superintendencia de valores de la rep/i },
  { iso2: 'IT', into: /istituto per la vigilanza sulle assicurazioni/i, from: /^isvass$/i },
  { iso2: 'CL', into: /comisi[oó]n para el mercado financiero/i, from: /^financial markets? commission$/i },
  { iso2: 'AE', into: /^financial services regulatory authority$/i, from: /^abu dhabi global market$/i },
  { iso2: 'CN', into: /national financial regulatory administration/i, from: /china banking and insurance regulatory commission/i },
];
// Readable keys where initials would be unclear.
const KEY_OVERRIDE = [
  { iso2: 'IT', re: /istituto per la vigilanza sulle assicurazioni/i, key: 'italy-ivass' },
  { iso2: 'IT', re: /commissione nazionale per le societ/i, key: 'italy-consob' },
  { iso2: 'NL', re: /nederlandsche bank/i, key: 'netherlands-dnb' },
  { iso2: 'CL', re: /comisi[oó]n para el mercado financiero/i, key: 'chile-cmf', name: 'Comisión para el Mercado Financiero' },
];
// Facts a reviewer should know about a record.
const NOTES = [
  { iso2: 'CL', re: /banking and financial institutions supervisory agency|superintendencia de valores y seguros/i, text: "Chile's SBIF and SVS were merged into the CMF (chile-cmf); confirm and set this record inactive." },
  { iso2: 'CN', re: /national financial regulatory administration/i, text: 'Listed by BCBS under its former name, China Banking and Insurance Regulatory Commission.' },
];

// Bodies that share a website with another body but are distinct.
const DISTINCT = [
  { iso2: 'GB', re: /^(the )?prudential regulation authority$/i, key: 'uk-pra' },
  { iso2: 'ZA', re: /^(the )?south african reserve bank$/i, key: 'southafrica-sarb' },
];

function toIso2(raw) {
  const jur = raw.replace(/ /g, ' ').trim();
  if (SUBNATIONAL[jur]) return SUBNATIONAL[jur][0];
  if (ALIAS[jur]) return ALIAS[jur];
  const clean = jur.replace(/^The /i, '').replace(/,? (Republic|Principality|Kingdom|Sultanate|State|Federal Republic|Islamic Republic) of$/i, '').trim();
  return iso.getAlpha2Code(jur, 'en') || iso.getAlpha2Code(clean, 'en') || null;
}
const COUNTRY_NAME = {
  BO: 'Bolivia', BN: 'Brunei', CN: 'China', CD: 'Democratic Republic of the Congo', CG: 'Republic of the Congo', CI: "Côte d'Ivoire",
  CZ: 'Czechia', FM: 'Micronesia', GB: 'United Kingdom', IR: 'Iran', KP: 'North Korea', KR: 'South Korea', LA: 'Laos',
  MD: 'Moldova', MK: 'North Macedonia', PS: 'Palestine', RU: 'Russia', SY: 'Syria', TW: 'Taiwan', TZ: 'Tanzania',
  US: 'United States', VA: 'Holy See', VE: 'Venezuela', VN: 'Vietnam', GM: 'Gambia', BS: 'Bahamas', TR: 'Türkiye',
  MO: 'Macao', HK: 'Hong Kong', VG: 'British Virgin Islands', SX: 'Sint Maarten', KN: 'Saint Kitts and Nevis', LC: 'Saint Lucia',
  VC: 'Saint Vincent and the Grenadines', SZ: 'Eswatini', CV: 'Cabo Verde', TL: 'Timor-Leste', XK: 'Kosovo', NL: 'Netherlands',
};
const countryName = (c) => COUNTRY_NAME[c] ?? iso.getName(c, 'en');
const countryIso3 = (c) => (c === 'XK' ? 'XKX' : iso.alpha2ToAlpha3(c));
const PREFIX = {
  GH: 'ghana', KE: 'kenya', BW: 'botswana', TZ: 'tanzania', GB: 'uk', MZ: 'mozambique', CD: 'drc', GN: 'guinea',
  ZA: 'southafrica', RW: 'rwanda', ZM: 'zambia', SL: 'sierraleone', GM: 'gambia', CM: 'cameroon', AO: 'angola', NA: 'namibia', NG: 'nigeria',
};
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const prefixOf = (c) => PREFIX[c] ?? slug(countryName(c));

// ================================================================ websites
function origin(url) {
  if (!url) return null;
  try {
    const u = new URL(url.trim());
    return `${u.protocol}//${u.hostname.toLowerCase()}`;
  } catch { return null; }
}
const hostOf = (o) => (o ? new URL(o).hostname.replace(/^www\d?\./, '') : null);
const SLD = new Set(['co', 'com', 'gov', 'org', 'ac', 'or', 'go', 'net', 'gob', 'gv', 'gouv', 'govt', 'edu', 'mil', 'nic', 'int']);
function registrable(host) {
  const p = host.split('.');
  return p.length >= 3 && SLD.has(p[p.length - 2]) ? p.slice(-3).join('.') : p.slice(-2).join('.');
}

// ================================================================ names and roles
const cleanName = (n) => n.replace(/ /g, ' ').replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();
const STOPW = /\b(the|of|and|de|du|des|la|le|for|del|di|da|do|y|et|und)\b/g;
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(STOPW, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s) => new Set(norm(s).split(' ').filter(Boolean));
function similar(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return false;
  const inter = [...A].filter((t) => B.has(t)).length;
  const jac = inter / new Set([...A, ...B]).size;
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  const contained = small.size >= 2 && [...small].every((t) => big.has(t));
  return jac >= 0.6 || contained;
}
const ROLE_PRIORITY = ['central_bank', 'prudential_authority', 'banking_supervisor', 'securities_regulator', 'insurance_regulator', 'pension_regulator', 'payments_regulator', 'deposit_insurer', 'microfinance_supervisor', 'financial_intelligence_unit', 'aml_supervisor', 'other_financial_supervisor', 'tax_authority'];
function isCentralBankName(n) {
  if (/development bank|deposit|intelligence|financial (analysis|monitoring)/i.test(n)) return false;
  return /central bank|national bank|banco nacional|banque nationale|banca nazionale|reserve bank|\bbank of\b|monetary (authority|agency)|banque centrale|banco central|banca d.italia|bundesbank|banque de france|banco de espa|banco de portugal|nederlandsche bank|nederlands bank|riksbank|norges bank|nationalbank|state bank of|bangko sentral|bank indonesia|bank negara|people.s bank of china|bank al-maghrib|banque du liban|narodowy bank|magyar nemzeti|banka slovenije|central reserve|latvijas banka|lietuvos bankas|eesti pank|suomen pankki|federal reserve/i.test(n);
}
function rolesFromName(n) {
  const r = new Set();
  if (isCentralBankName(n)) r.add('central_bank');
  if (/deposit (insurance|guarantee)/i.test(n)) r.add('deposit_insurer');
  else if (/insurance|assurance|insurers|seguros|assicurazion|ivass|isvass/i.test(n)) r.add('insurance_regulator');
  if (/pension/i.test(n)) r.add('pension_regulator');
  if (/prudential/i.test(n)) r.add('prudential_authority');
  if (/securities|capital market|valores|exchange commission|march[ée]s? financiers?|consob|stock exchange commission|financial markets? authority|commodit/i.test(n)) r.add('securities_regulator');
  if (/bank(ing)? (supervis|regulat|control)|superintendencia de banca|nacional de bancos|bancos y seguros|banking (and|&) financial|banking commission|commission bancaire|comptroller of the currency/i.test(n)) r.add('banking_supervisor');
  if (/financial (services|supervisory|supervision|market|conduct|regulatory|sector)|finanstilsyn|finansinspektionen|finanssivalvonta|finantsinspektsioon|bafin|finma|financial services agency|superintendencia financiera|supervisory (authority|agency|commission)/i.test(n)) r.add('other_financial_supervisor');
  return r;
}

const SOURCE_RANK = ['existing-monitoring-config', 'platform-admin-request', 'bis-member-central-banks', 'eba-competent-authorities', 'bcbs-members', 'iosco-members', 'egmont-group-members', 'fi-ee-foreign-authorities', 'fi-se-foreign-authorities'];
const CURRENT = new Set(SOURCE_RANK.slice(0, 7));
const rank = (s) => SOURCE_RANK.indexOf(s);

// ================================================================ hits
const report = { excluded: [], unmappedJurisdictions: [], mergedByName: [], mergedCentralBanks: [], nameOnlyUnmatched: [] };
const hits = [];
for (const e of existing) {
  hits.push({
    source: e.isNew ? 'platform-admin-request' : 'existing-monitoring-config',
    sourceUrl: null,
    note: e.isNew ? 'Requested by the platform admin for Nigerian tenants' : `src/config/regulators.config.ts key '${e.key}'; monitored in production`,
    jurisdiction: e.countryIso2 ?? 'REGIONAL', iso2: e.countryIso2, name: e.name, website: e.website, site: origin(e.website),
    role: null, existing: e,
  });
}
for (const c of candidates) {
  const names = SPLIT_ENTRY[c.name] ?? [c.name];
  for (const raw of names) {
    const name = cleanName(raw);
    if (NOT_REGULATORS.some((re) => re.test(name))) { report.excluded.push(`${c.jurisdiction} | ${name} (${c.source})`); continue; }
    const reg = REGIONAL.find((r) => r.re.test(name));
    const iso2 = reg ? null : toIso2(c.jurisdiction);
    if (!reg && !iso2) { report.unmappedJurisdictions.push(`${c.jurisdiction} | ${name} (${c.source})`); continue; }
    hits.push({ ...c, name, iso2, regional: reg ?? null, sub: SUBNATIONAL[c.jurisdiction.replace(/ /g, ' ')]?.[1] ?? null,
      site: names.length > 1 ? null : origin(c.website) });
  }
}

// ================================================================ grouping
const isFiu = (h) => h.source === 'egmont-group-members';
function groupKey(h) {
  if (h.existing) return `EX:${h.existing.key}`;
  if (h.regional) return `REG:${h.regional.key}`;
  const d = DISTINCT.find((x) => x.iso2 === h.iso2 && x.re.test(h.name));
  if (d) return `DIST:${d.key}`;
  const fam = isFiu(h) ? 'FIU' : 'REG';
  return h.site ? `${fam}|${h.iso2}|${hostOf(h.site)}` : `${fam}|${h.iso2}|name:${norm(h.name)}`;
}
const groups = new Map();
const newGroup = (id, h) => ({ id, iso2: h.iso2, fiu: isFiu(h), regional: h.regional ?? null, existing: h.existing ?? null, sub: h.sub ?? null, hits: [] });
// Existing records claim their website host first (except where told not to).
const hostOwner = new Map();
for (const h of hits) {
  const id = groupKey(h);
  if (!groups.has(id)) groups.set(id, newGroup(id, h));
  if (h.existing && !h.existing.noHostMatch) hostOwner.set(`REG|${h.iso2}|${hostOf(h.site)}`, id);
}
for (const h of hits) {
  let id = groupKey(h);
  if (hostOwner.has(id)) id = hostOwner.get(id);
  if (!groups.has(id)) groups.set(id, newGroup(id, h));
  if (!h.existing || id === `EX:${h.existing.key}`) groups.get(id).hits.push(h);
}
for (const [id, g] of groups) if (!g.hits.length) groups.delete(id);

const sameCountry = (a, b) => a !== b && a.iso2 && a.iso2 === b.iso2 && a.fiu === b.fiu && !a.regional && !b.regional;
const merge = (into, from, why) => { into.hits.push(...from.hits); groups.delete(from.id); if (why) why.push(`${into.id} <- ${from.id}`); };
const roleSet = (g) => { const r = new Set(); for (const h of g.hits) { if (h.role) r.add(h.role); if (h.existing) h.existing.functions.forEach((x) => r.add(x)); rolesFromName(h.name).forEach((x) => r.add(x)); } return r; };
const protectedGroup = (g) => g.id.startsWith('DIST:') || g.id === 'EX:uk' || g.id === 'EX:cameroon' || g.id === 'EX:southafrica';

// 1. Same normalised name, same country (domain moves, http/https, translations listed twice).
for (const g of [...groups.values()]) {
  if (!groups.has(g.id) || protectedGroup(g)) continue;
  const names = new Set(g.hits.map((h) => norm(h.name)));
  for (const o of [...groups.values()]) {
    if (!groups.has(o.id) || !sameCountry(g, o) || protectedGroup(o)) continue;
    if (o.hits.some((h) => names.has(norm(h.name)))) {
      const [into, from] = o.id.startsWith('EX:') || (!g.id.startsWith('EX:') && g.id.includes('name:')) ? [o, g] : [g, o];
      merge(into, from, report.mergedByName);
      if (from === g) break;
    }
  }
}
// 2. One central bank per country: merge every central-bank group in a country.
const byCountry = new Map();
for (const g of groups.values()) {
  if (g.fiu || g.regional || protectedGroup(g) || !g.iso2) continue;
  const r = roleSet(g);
  const cb = g.hits.some((h) => h.source === 'bis-member-central-banks') || (r.has('central_bank') && g.hits.every((h) => isCentralBankName(h.name) || h.existing));
  if (!cb) continue;
  if (!byCountry.has(g.iso2)) byCountry.set(g.iso2, []);
  byCountry.get(g.iso2).push(g);
}
for (const list of byCountry.values()) {
  if (list.length < 2) continue;
  list.sort((a, b) => Math.min(...a.hits.map((h) => rank(h.source))) - Math.min(...b.hits.map((h) => rank(h.source))) || (a.id.includes('name:') ? 1 : -1));
  for (const o of list.slice(1)) merge(list[0], o, report.mergedCentralBanks);
}
// 2b. Same body under a former or translated name, confirmed by a shared website
//     redirect or an official renaming (listed so the evidence is reviewable).
for (const m of MERGE) {
  const into = [...groups.values()].find((g) => g.iso2 === m.iso2 && g.hits.some((h) => m.into.test(h.name)));
  const from = [...groups.values()].find((g) => g !== into && g.iso2 === m.iso2 && g.hits.some((h) => m.from.test(h.name)));
  if (into && from) merge(into, from, report.mergedByName);
  else report.mergeRulesUnused = [...(report.mergeRulesUnused ?? []), `${m.iso2} ${m.from} -> ${m.into}`];
}

// 3. Name-only groups: join a same-country website group by fuzzy name match.
for (const g of [...groups.values()]) {
  if (!groups.has(g.id) || !g.id.includes('|name:')) continue;
  const target = [...groups.values()].find((o) => sameCountry(g, o) && !o.id.includes('|name:') && !protectedGroup(o) && o.hits.some((h) => g.hits.some((x) => similar(x.name, h.name))));
  if (target) merge(target, g, report.mergedByName);
  else report.nameOnlyUnmatched.push(`${g.iso2} | ${g.hits.map((h) => h.name).join(' / ')}`);
}

// ================================================================ records
const usedKeys = new Set(existing.map((e) => e.key));
const STOP = new Set(['of', 'the', 'and', 'for', 'de', 'du', 'des', 'la', 'le', 'del', 'di', 'da', 'do', 'y', 'et', 'und', 'l', 'd']);
function acronym(name) {
  const paren = name.match(/\(([A-Z][A-Za-z.&\-]{1,11})\)\s*$/);
  if (paren) return { abbr: paren[1].replace(/\./g, ''), fromSource: true };
  const bankOf = name.match(/^(?:the )?bank of (.+)$/i);
  if (bankOf) return { abbr: 'bo' + bankOf[1].split(/[^A-Za-z]+/).filter((w) => w && !STOP.has(w.toLowerCase())).map((w) => w[0]).join(''), fromSource: false };
  const words = name.replace(/\(.*?\)/g, ' ').normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^A-Za-z]+/).filter((w) => w && !STOP.has(w.toLowerCase()));
  // A one-word name ('Finansinspektionen') is clearer as the word itself than as one letter.
  if (words.length === 1) return { abbr: words[0].toLowerCase().slice(0, 24), fromSource: false };
  return { abbr: words.map((w) => w[0]).join(''), fromSource: false };
}
function uniqueKey(base) {
  let k = base.slice(0, 40).replace(/-+$/, ''), i = 2;
  while (usedKeys.has(k)) k = `${base.slice(0, 36).replace(/-+$/, '')}-${i++}`;
  usedKeys.add(k);
  return k;
}

const records = [];
for (const g of groups.values()) {
  g.hits.sort((a, b) => rank(a.source) - rank(b.source));
  const ex = g.existing;
  const best = g.hits[0];
  const sources = new Map();
  for (const h of g.hits) {
    const cur = sources.get(h.source);
    if (!cur) sources.set(h.source, { sourceName: h.source, sourceUrl: h.sourceUrl ?? null, note: h.note, listedAs: [h.name], listedWebsite: h.website ?? null });
    else if (!cur.listedAs.includes(h.name)) cur.listedAs.push(h.name);
  }
  let roles = roleSet(g);
  if (g.fiu) roles = new Set(['financial_intelligence_unit']);
  if (ex) ex.functions.forEach((f) => roles.add(f));
  if (!roles.size) roles.add('other_financial_supervisor');
  const functions = ROLE_PRIORITY.filter((r) => roles.has(r));
  const category = ex?.category ?? functions[0];
  const reg = g.regional;
  const nameOverride = KEY_OVERRIDE.find((k) => k.name && k.iso2 === g.iso2 && g.hits.some((h) => k.re.test(h.name)));
  const name = ex?.name ?? reg?.name ?? nameOverride?.name ?? best.name;
  const allNames = [...new Set([...(ex?.aliases ?? []), ...g.hits.map((h) => h.name)])].filter((n) => n !== name);
  const website = ex?.website ?? g.hits.find((h) => h.site)?.site ?? null;
  const regs = [...new Set(g.hits.map((h) => h.site).filter(Boolean).map((s) => registrable(hostOf(s))))];
  const flags = [];
  if (g.hits.every((h) => !CURRENT.has(h.source))) flags.push('Found only in the Estonian/Swedish foreign-authority lists, which are not kept current: confirm the authority still exists under this name.');
  if (!ex && regs.length > 1) flags.push(`Sources give different websites: ${regs.join(', ')}.`);
  if (!website) flags.push('No source gives a website.');
  if (g.hits.some((h) => /suspended/i.test(h.jurisdiction))) flags.push('Egmont Group membership is listed as suspended.');
  if (g.id.includes('|name:')) flags.push('Listed by name only; could be a translated name of another record in the same country.');

  const note = NOTES.find((n) => n.iso2 === g.iso2 && g.hits.some((h) => n.re.test(h.name)));
  if (note) flags.push(note.text);

  const { abbr, fromSource } = acronym(name);
  const override = KEY_OVERRIDE.find((k) => k.iso2 === g.iso2 && g.hits.some((h) => k.re.test(h.name)));
  const key = ex ? ex.key
    : g.id.startsWith('DIST:') ? uniqueKey(g.id.slice(5))
    : reg ? uniqueKey(reg.key)
    : override ? uniqueKey(override.key)
    : uniqueKey(`${prefixOf(g.iso2)}-${slug(abbr) || 'regulator'}`);
  records.push({
    key, name, nameEnglish: ex?.nameEnglish ?? null,
    shortName: ex?.shortName ?? reg?.shortName ?? override?.shortName ?? (fromSource ? abbr : null),
    aliases: allNames,
    countryIso2: ex ? ex.countryIso2 : reg ? null : g.iso2,
    subJurisdiction: g.sub,
    jurisdictionType: ex?.jurisdictionType ?? (reg ? 'regional' : 'national'),
    jurisdictions: ex?.jurisdictions ?? reg?.countries ?? null,
    category, functions, website,
    publicationLanguage: ex?.publicationLanguage ?? null,
    sources: [...sources.values()],
    flags,
    existing: !!ex && !ex.isNew,
  });
}
records.sort((a, b) => a.key.localeCompare(b.key));

const countries = new Map();
for (const r of records) for (const c of r.countryIso2 ? [r.countryIso2] : r.jurisdictions) countries.set(c, { iso2: c, iso3: countryIso3(c), name: countryName(c) });

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'built.json'), JSON.stringify(records, null, 1));
fs.writeFileSync(path.join(outDir, 'countries.json'), JSON.stringify([...countries.values()].sort((a, b) => a.name.localeCompare(b.name)), null, 1));
fs.writeFileSync(path.join(outDir, 'build-report.json'), JSON.stringify(report, null, 1));
const cat = {}; records.forEach((r) => (cat[r.category] = (cat[r.category] ?? 0) + 1));
console.log(`records ${records.length}; countries ${countries.size}; excluded ${report.excluded.length}; unmapped ${report.unmappedJurisdictions.length}; ` +
  `mergedByName ${report.mergedByName.length}; mergedCentralBanks ${report.mergedCentralBanks.length}; nameOnlyUnmatched ${report.nameOnlyUnmatched.length}`);
console.log(cat);
