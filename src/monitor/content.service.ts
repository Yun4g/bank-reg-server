import { Injectable, Logger } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { appConfig, HEADERS } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { HttpClientService } from '../common/http-client.service';
import { cleanHtml, errMsg, findAll, isPdfUrl, search, unescapeHtml, urljoin } from '../common/text.utils';
import { ExtractedContent, MonitorItem } from './item.types';
import { PdfService } from './pdf.service';

const isPdfBytes = (b: Buffer) => b.subarray(0, 4).toString('latin1') === '%PDF';

/**
 * Gets the actual text of a publication (port of get_content).
 *
 *  - Link is a PDF            -> read it (text, or page images if scanned).
 *  - Link returns PDF bytes   -> same (Gambia's /downloads-file/<id>).
 *  - Link is a web page       -> find the PDF on it and read that; if there is
 *                                none, or it can't be read, use the page text
 *                                unless the regulator sets noPageFallback.
 */
@Injectable()
export class ContentService {
  private readonly log = new Logger('Content');

  constructor(
    private readonly http: HttpClientService,
    private readonly pdf: PdfService,
  ) {}

  async getContent(item: MonitorItem, reg: RegulatorConfig): Promise<ExtractedContent> {
    const none: ExtractedContent = { text: '', source: 'none', images: [] };

    if (isPdfUrl(item.link)) {
      return (await this.fromPdf(await this.downloadPdf(item.link, reg), reg)) ?? none;
    }

    let page: string;
    let body: Buffer;
    try {
      this.log.log(`  Fetching page: ${item.link.slice(0, 70)}`);
      const res = await this.http.get(item.link, { headers: HEADERS, timeoutMs: 30_000, reg });
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      page = res.text;
      body = res.body;
    } catch (e) {
      this.log.error(`  Page fetch failed: ${errMsg(e, 110)}`);
      return none;
    }

    // Some sites serve documents from addresses with no .pdf ending.
    if (body.subarray(0, 5).toString('latin1') === '%PDF-') {
      return (await this.fromPdf(body, reg)) ?? none;
    }

    const pdfUrl = this.findPdfInPage(page, reg);
    if (pdfUrl) {
      const fromPdf = await this.fromPdf(await this.downloadPdf(pdfUrl, reg), reg);
      if (fromPdf) return fromPdf;
      // Whether to fall back to the page text is opt-out per regulator. For
      // most (an FCA press release) the page IS the publication. For others
      // (BCC, BCRG) the page is only site furniture, and analysing it would
      // produce confident, invented output.
      if (reg.noPageFallback) {
        this.log.log(
          "  PDF found but unreadable. Not falling back to page text, which is site furniture on this regulator's site.",
        );
        return none;
      }
      this.log.log('  PDF found but unreadable. Falling back to page text.');
    }

    const stripped = page.replace(/<(script|style|nav|header|footer)[^>]*>.*?<\/\1>/gis, ' ');
    const text = cleanHtml(stripped).slice(0, 20000);
    if (text.length > 200) return { text, source: 'page', images: [] };
    return none;
  }

  private async downloadPdf(url: string, reg: RegulatorConfig): Promise<Buffer | null> {
    try {
      this.log.log(`  Downloading PDF: ...${url.slice(-55)}`);
      const res = await this.http.get(url, { headers: HEADERS, timeoutMs: 60_000, reg });
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      return isPdfBytes(res.body) ? res.body : null;
    } catch (e) {
      this.log.error(`  PDF failed: ${errMsg(e, 110)}`);
      return null;
    }
  }

  /**
   * Text if the PDF has a text layer; rendered page images if it is a scan
   * and the regulator sets readScanned; otherwise null (unread).
   */
  private async fromPdf(buf: Buffer | null, reg: RegulatorConfig): Promise<ExtractedContent | null> {
    if (!buf) return null;
    const cfg = appConfig();
    try {
      const txt = await this.pdf.extractText(buf);
      if (txt.length >= 150) {
        return { text: txt.slice(0, reg.maxPdfChars ?? cfg.maxPdfChars), source: 'pdf', images: [] };
      }
    } catch (e) {
      this.log.error(`  PDF failed: ${errMsg(e, 110)}`);
      return null;
    }

    this.log.log('  PDF appears scanned (no extractable text layer)');
    if (!reg.readScanned) return null;
    const images: Anthropic.ImageBlockParam[] = await this.pdf.renderPages(
      buf,
      reg.scannedMaxPages ?? cfg.scannedMaxPages,
      cfg.scannedImageLongEdge,
    );
    return images.length ? { text: '', source: 'scan', images } : null;
  }

  /** Port of find_pdf_in_page. */
  private findPdfInPage(pageHtml: string, reg: RegulatorConfig): string {
    if (reg.pdfInScriptPattern) {
      // Guinea's dflip flipbook keeps the path in a JS config, not an anchor.
      const m = search(reg.pdfInScriptPattern, pageHtml, 'i');
      if (m) return urljoin(reg.baseUrl, unescapeHtml(m[1].replace(/\\\//g, '/')));
    }
    let pdfs = findAll(String.raw`href=["']([^"']*wp-content/uploads/[^"']*\.pdf[^"']*)["']`, pageHtml, 'i');
    if (!pdfs.length) pdfs = findAll(String.raw`href=["']([^"']+\.pdf[^"']*)["']`, pageHtml, 'i');
    return pdfs.length ? urljoin(reg.baseUrl, pdfs[0][0]) : '';
  }
}
