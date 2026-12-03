import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { promises as dns } from 'dns';
import { isIP } from 'net';
import { Prisma } from '../../generated/prisma/client';
import { RegulatorRequestsService } from './requests.service';



const MAX_BYTES = 2_000_000;
const PUBLICATION_WORDS = /circular|regulation|guideline|directive|notice|publication|press|news|policy|law|rule|instruction|circulaire|reglement|r[eè]glement|normativ|aviso|comunicado|bekanntmachung|rundschreiben/i;


export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}

/** Throws unless the URL is http(s) on a public host. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only http and https URLs are allowed');
  if (u.username || u.password) throw new Error('URLs with credentials are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('internal host names are not allowed');
  }
  const addresses = isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error('the host resolves to a non-public address');
  return u;
}


async function safeLookup(hostname: string): Promise<{ address: string; family: number }> {
  const addrs = await dns.lookup(hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('host resolves to a non-public address');
  return addrs[0];
}

export interface WebsiteProbe {
  requestedUrl: string;
  finalUrl: string | null;
  httpStatus: number | null;
  title: string | null;
  feeds: string[];
  publicationPages: Array<{ text: string; url: string }>;
  error: string | null;
}

const decode = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ');
const text = (h: string) => decode(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

export function analysePage(html: string, baseUrl: string): Pick<WebsiteProbe, 'title' | 'feeds' | 'publicationPages'> {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const abs = (href: string) => {
    try {
      return new URL(decode(href), baseUrl).toString();
    } catch {
      return null;
    }
  };
  const feeds = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => /type=["']application\/(rss|atom)\+xml["']/i.test(tag))
    .map((tag) => tag.match(/href=["']([^"']+)["']/i)?.[1])
    .map((h) => (h ? abs(h) : null))
    .filter((x): x is string => !!x);
  const seen = new Set<string>();
  const publicationPages: Array<{ text: string; url: string }> = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = abs(m[1]);
    const label = text(m[2]).slice(0, 100);
    if (!url || seen.has(url) || !/^https?:/.test(url)) continue;
    if (!PUBLICATION_WORDS.test(label) && !PUBLICATION_WORDS.test(url)) continue;
    seen.add(url);
    publicationPages.push({ text: label, url });
    if (publicationPages.length >= 25) break;
  }
  return { title: title ? text(title).slice(0, 200) : null, feeds: [...new Set(feeds)].slice(0, 10), publicationPages };
}

@Injectable()
export class RegulatorDiscoveryService {
  private readonly log = new Logger('RegulatorDiscovery');

  constructor(private readonly requests: RegulatorRequestsService) {}

  async probe(url: string): Promise<WebsiteProbe> {
    const out: WebsiteProbe = { requestedUrl: url, finalUrl: null, httpStatus: null, title: null, feeds: [], publicationPages: [], error: null };
    try {
      await assertPublicUrl(url);
      const res = await axios.get<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        timeout: 20_000,
        maxContentLength: MAX_BYTES,
        maxRedirects: 5,
        validateStatus: () => true,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; RegulatoryDirectoryBot/1.0)', accept: 'text/html,*/*;q=0.5' },
        // Checked at connection time, for the first request and every redirect,
        // so a host cannot resolve to a public address once and a private one later.
        lookup: safeLookup,
        beforeRedirect: (options: Record<string, unknown>) => {
          const host = String(options.hostname ?? '');
          if (isIP(host) && isPrivateAddress(host)) throw new Error('redirect to a non-public address');
          if (host === 'localhost' || host.endsWith('.internal') || host.endsWith('.local')) throw new Error('redirect to an internal host');
        },
      });
      const finalUrl = (res.request as { res?: { responseUrl?: string } })?.res?.responseUrl ?? url;
      await assertPublicUrl(finalUrl);
      out.httpStatus = res.status;
      out.finalUrl = finalUrl;
      const html = Buffer.from(res.data).toString('utf-8');
      Object.assign(out, analysePage(html, finalUrl));
    } catch (e) {
      out.error = (e as Error).message.slice(0, 300);
    }
    return out;
  }

  /** Runs discovery for a request and stores the findings on it for review. */
  async discover(requestId: string, actor: string) {
    const req = await this.requests.raw(requestId);
    const matches = await this.requests.findDirectoryMatches(req.countryIso2, req.requestedName);
    const website = req.requestedWebsite ? await this.probe(req.requestedWebsite) : null;
    const notes: string[] = [];
    if (!req.requestedWebsite) notes.push('No website was given with the request; find the official site and record it when approving.');
    if (website?.error) notes.push(`The website could not be checked: ${website.error}.`);
    if (website && !website.error && website.httpStatus && website.httpStatus >= 400) notes.push(`The website answered HTTP ${website.httpStatus}.`);
    if (matches.length) notes.push('Similar regulators are already in the directory: consider "already exists" instead of creating a new record.');
    notes.push('External web search is not configured; directory sources (IOSCO, BCBS, Egmont, EBA, BIS) were checked at import time only.');
    const findings = {
      ranAt: new Date().toISOString(),
      ranBy: actor,
      directoryMatches: matches.map((m) => ({ key: m.key, name: m.name, status: m.status, monitoringStatus: m.monitoringStatus })),
      website,
      notes,
      reviewRequired: true,
    };
    this.log.log(`Discovery for request ${requestId}: ${matches.length} directory match(es), website ${website?.httpStatus ?? 'n/a'}`);
    return this.requests.saveDiscovery(requestId, actor, findings as unknown as Prisma.InputJsonValue);
  }
}
