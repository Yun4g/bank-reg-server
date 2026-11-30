import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';
import * as tls from 'tls';
import { RegulatorConfig } from '../config/regulator.types';
import { errMsg } from './text.utils';

export interface HttpResult {
  status: number;
  contentType: string;
  body: Buffer;
  /** Body decoded with the right character set. */
  text: string;
}

/**
 * HTTP access for every regulator request.
 *
 * CERTIFICATE CHAIN HANDLING (port of resolve_verify)
 * Some regulator sites serve an incomplete chain (Bank of Ghana omits a
 * DigiCert intermediate). The fix is to trust Node's normal root store PLUS
 * the missing intermediate from the "caBundle" config key. Verification is
 * never disabled anywhere: rejectUnauthorized is always true.
 */
@Injectable()
export class HttpClientService {
  private readonly log = new Logger('Http');
  private readonly agents = new Map<string, https.Agent | undefined>();

  agentFor(reg?: RegulatorConfig): https.Agent | undefined {
    const extra = reg?.caBundle;
    if (!extra) return undefined;
    if (this.agents.has(extra)) return this.agents.get(extra);

    const file = path.resolve(process.cwd(), extra);
    let agent: https.Agent | undefined;
    if (!fs.existsSync(file)) {
      this.log.error(`Configured caBundle not found: ${extra}`);
      this.log.error(
        'Falling back to the default trust store only. Requests to this regulator will ' +
          'likely fail with SSL errors, which is the safe outcome.',
      );
    } else {
      try {
        const pem = fs.readFileSync(file, 'utf-8');
        agent = new https.Agent({
          ca: [...tls.rootCertificates, pem],
          rejectUnauthorized: true,
          keepAlive: true,
        });
        this.log.log(`CA bundle: default roots plus ${extra}`);
      } catch (e) {
        this.log.error(`Could not build combined CA bundle: ${errMsg(e)}`);
        this.log.error('Falling back to the default trust store only.');
      }
    }
    this.agents.set(extra, agent);
    return agent;
  }

  async get(
    url: string,
    opts: { headers?: Record<string, string>; timeoutMs?: number; reg?: RegulatorConfig } = {},
  ): Promise<HttpResult> {
    const res = await axios.get<ArrayBuffer>(url, {
      headers: opts.headers,
      timeout: opts.timeoutMs ?? 30_000,
      httpsAgent: this.agentFor(opts.reg),
      responseType: 'arraybuffer',
      maxRedirects: 10,
      validateStatus: () => true,
    });
    return this.wrap(res.status, res.headers['content-type'], res.data);
  }

  async postJson(
    url: string,
    body: unknown,
    opts: { headers?: Record<string, string>; timeoutMs?: number; reg?: RegulatorConfig } = {},
  ): Promise<HttpResult> {
    const res = await axios.post<ArrayBuffer>(url, body, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
      timeout: opts.timeoutMs ?? 30_000,
      httpsAgent: this.agentFor(opts.reg),
      responseType: 'arraybuffer',
      maxRedirects: 10,
      validateStatus: () => true,
    });
    return this.wrap(res.status, res.headers['content-type'], res.data);
  }

  private wrap(status: number, contentType: unknown, data: ArrayBuffer): HttpResult {
    const body = Buffer.from(data ?? new ArrayBuffer(0));
    const ct = typeof contentType === 'string' ? contentType : '';
    return { status, contentType: ct, body, text: decodeBody(body, ct) };
  }
}

/**
 * Character encoding. Python's requests guesses ISO-8859-1 whenever a server
 * omits the charset, which turns "POSIÇÃO" into "POSIÃ‡ÃƒO" in every email.
 * The original fix was to sniff the real encoding; the same is done here:
 * trust a declared charset, otherwise try strict UTF-8, then a <meta charset>,
 * then Windows-1252.
 */
export function decodeBody(buf: Buffer, contentType: string): string {
  const declared = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().replace(/["']/g, '').toLowerCase();
  if (declared && declared !== 'iso-8859-1') {
    try {
      return new TextDecoder(declared).decode(buf);
    } catch {
      /* unknown label: fall through to sniffing */
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    /* not valid UTF-8 */
  }
  const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1'));
  if (meta) {
    try {
      return new TextDecoder(meta[1]).decode(buf);
    } catch {
      /* ignore */
    }
  }
  return new TextDecoder('windows-1252').decode(buf);
}
