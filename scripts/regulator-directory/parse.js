// Parses downloaded directory pages (../raw) into candidate regulator records.
// Usage: node parse.js <rawDir> <outFile>
const fs = require('fs');
const path = require('path');

const [rawDir, outFile] = process.argv.slice(2);
const read = (f) => fs.readFileSync(path.join(rawDir, f), 'utf8');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? NAMED[n] ?? m);
}
// Common Latin-1 named entities used by these pages.
const NAMED = { eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', ccedil: 'ç',
  iacute: 'í', ocirc: 'ô', oacute: 'ó', otilde: 'õ', uacute: 'ú', ucirc: 'û', uuml: 'ü', ouml: 'ö', auml: 'ä',
  ntilde: 'ñ', Eacute: 'É', Ccedil: 'Ç', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', szlig: 'ß', aring: 'å', oslash: 'ø', aelig: 'æ', Aring: 'Å', Oslash: 'Ø' };
const text = (h) => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

const out = [];
const add = (r) => out.push({ ...r, name: r.name.trim(), jurisdiction: r.jurisdiction.trim() });

// --- IOSCO ordinary (m1) and associate (m2) members --------------------------
for (const f of fs.readdirSync(rawDir).filter((f) => /^iosco_m[12]_p\d+\.html$/.test(f))) {
  const s = read(f);
  const type = f.includes('_m1_') ? 'ordinary' : 'associate';
  const items = s.split('<li class="list-group-item').slice(1);
  for (const it of items) {
    const j = it.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    const n = it.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    const w = it.match(/Internet:<\/strong>\s*<a href="([^"]+)"/);
    if (!j || !n) continue;
    add({
      source: 'iosco-members', sourceUrl: `https://www.iosco.org/about/?subsection=membership&memid=${type === 'ordinary' ? 1 : 2}`,
      jurisdiction: text(j[1]), name: text(n[1]), website: w ? decode(w[1]) : null,
      role: 'securities_regulator', note: `IOSCO ${type} member`,
    });
  }
}

// --- Simple two-column tables: BCBS, BIS members, EBA -------------------------
function tableRows(s, startMarker) {
  const from = startMarker ? s.indexOf(startMarker) : 0;
  return [...s.slice(from).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]));
}
function linksIn(cell) {
  const links = [...cell.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ url: decode(m[1]), name: text(m[2]) }));
  if (links.length) return links;
  return cell.split(/<br\s*\/?>|<\/p>|<\/li>/i).map((part) => ({ url: null, name: text(part) })).filter((x) => x.name);
}
const tables = [
  { file: 'bis_members.html', source: 'bis-member-central-banks', url: 'https://www.bis.org/about/organisation/members', role: 'central_bank', note: 'BIS member central bank' },
  { file: 'eba_ca.html', source: 'eba-competent-authorities', url: 'https://www.eba.europa.eu/activities/supervisory-convergence/supervisory-disclosure/competent-authorities', role: 'banking_supervisor', note: 'EBA competent authority (credit institutions)', marker: 'Competent authority' },
];
for (const t of tables) {
  for (const row of tableRows(read(t.file), t.marker)) {
    if (row.length < 2) continue;
    const jur = text(row[0]);
    if (!jur || /^country/i.test(jur)) continue;
    for (const l of linksIn(row[1])) {
      if (!l.name) continue;
      add({ source: t.source, sourceUrl: t.url, jurisdiction: jur, name: l.name, website: l.url, role: t.role, note: t.note });
    }
  }
}

// BCBS: tables are [past chairs, members, observers, observers, BCG, BCG, international bodies].
{
  const chunks = read('bcbs_members.html').split('<table').slice(1);
  const notes = [null, 'Basel Committee member', 'Basel Committee observer', 'Basel Committee observer', 'Basel Consultative Group', 'Basel Consultative Group', null];
  chunks.forEach((chunk, i) => {
    if (!notes[i]) return;
    const html = '<table' + chunk.slice(0, chunk.indexOf('</table>'));
    for (const row of tableRows(html)) {
      if (row.length < 2) continue;
      const jur = text(row[0]);
      if (!jur || /^country/i.test(jur)) continue;
      for (const l of linksIn(row[1])) if (l.name) add({ source: 'bcbs-members', sourceUrl: 'https://www.bis.org/bcbs/membership.htm', jurisdiction: jur, name: l.name, website: l.url, role: 'banking_supervisor', note: notes[i] });
    }
  });
}

// --- Egmont Group (financial intelligence units), embedded JSON -------------
{
  const s = read('egmont.html');
  const re = /\{"name":"((?:[^"\\]|\\.)*)","link_label":"((?:[^"\\]|\\.)*)","website_link":"((?:[^"\\]|\\.)*)"/g;
  for (const m of s.matchAll(re)) {
    const j = JSON.parse(`"${m[1]}"`), label = JSON.parse(`"${m[2]}"`), web = JSON.parse(`"${m[3]}"`);
    add({ source: 'egmont-group-members', sourceUrl: 'https://egmontgroup.org/members-by-region/', jurisdiction: decode(j), name: decode(label).replace(/\t/g, ' '), website: web || null, role: 'financial_intelligence_unit', note: 'Egmont Group member FIU' });
  }
}

// --- Finantsinspektsioon (Estonia): h2 country + ul.link-list ---------------
{
  const s = read('fiee_world.html');
  const re = /<h2[^>]*>([^<]*)<\/h2>\s*<ul class="link-list">([\s\S]*?)<\/ul>/g;
  for (const m of s.matchAll(re)) {
    for (const l of linksIn(m[2])) add({ source: 'fi-ee-foreign-authorities', sourceUrl: 'https://www.fi.ee/en/finantsinspektsioon/international-cooperation/financial-supervision-institutions-around-world', jurisdiction: text(m[1]), name: l.name, website: l.url, role: null, note: 'Listed by Finantsinspektsioon (Estonia)' });
  }
}

// --- Finansinspektionen (Sweden): <p><strong>Country</strong></p> then <p><a>…</a></p>
{
  const s = read('fise_other.html');
  let country = null;
  for (const p of s.matchAll(/<p>([\s\S]*?)<\/p>/g)) {
    const strong = p[1].match(/^\s*<strong>([\s\S]*?)<\/strong>\s*$/);
    if (strong) { country = text(strong[1]); continue; }
    if (!country) continue;
    for (const l of [...p[1].matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]) {
      add({ source: 'fi-se-foreign-authorities', sourceUrl: 'https://www.fi.se/en/about-fi/what-we-do/fis-internationella-arbete/supervisory-authorities-in-other-countries/', jurisdiction: country, name: text(l[2]), website: decode(l[1]), role: null, note: 'Listed by Finansinspektionen (Sweden); page last reviewed 2017' });
    }
  }
}

fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
const by = {};
for (const r of out) by[r.source] = (by[r.source] ?? 0) + 1;
console.log(out.length, by);
