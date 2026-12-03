import { Injectable, Logger } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { errMsg } from '../common/text.utils';

/**
 * pdfjs-dist ships as an ES module only. This project compiles to CommonJS,
 * where TypeScript would turn `import()` into `require()`, so the native
 * dynamic import is reached through Function to keep it a real import().
 */
const esmImport = new Function('s', 'return import(s)') as (s: string) => Promise<unknown>;

/** The small part of the pdfjs-dist API this service uses. */
interface PdfViewport {
  width: number;
  height: number;
}
interface PdfPage {
  getTextContent(): Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>;
  getViewport(opts: { scale: number }): PdfViewport;
  render(params: { canvasContext: unknown; canvas: unknown; viewport: PdfViewport }): { promise: Promise<void> };
  cleanup(): void;
}
interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy(): Promise<void>;
}
interface PdfJs {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocument> };
}

let pdfjsPromise: Promise<PdfJs> | null = null;
function pdfjs(): Promise<PdfJs> {
  pdfjsPromise ??= esmImport('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfJs>;
  return pdfjsPromise;
}

/**
 * PDF handling: text extraction (replaces pypdf) and page rendering for
 * scanned documents (replaces pypdfium2 + Pillow).
 *
 * pdfjs-dist + @napi-rs/canvas were chosen for the same reason pypdfium2 was:
 * both install as self-contained prebuilt packages, so no system libraries
 * (poppler, cairo) need installing on the CI runner.
 */
@Injectable()
export class PdfService {
  private readonly log = new Logger('Pdf');

  /** All text, pages joined by newlines. Throws on a malformed PDF. */
  async extractText(buf: Buffer): Promise<string> {
    const lib = await pdfjs();
    const doc = await lib.getDocument({
      data: new Uint8Array(buf),
      disableFontFace: true,
      useSystemFonts: false,
      isEvalSupported: false,
      verbosity: 0,
    }).promise;
    try {
      const pages: string[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        let text = '';
        for (const item of content.items) {
          if (typeof item.str !== 'string') continue;
          text += item.str + (item.hasEOL ? '\n' : ' ');
        }
        pages.push(text);
        page.cleanup();
      }
      return pages.join('\n').trim();
    } finally {
      await doc.destroy();
    }
  }

  /**
   * Render a scanned PDF into JPEG image blocks Claude can read.
   *
   * Some regulators publish every instrument as a photograph of paper with no
   * text layer (BCC, BCRG, several Bank of Botswana circulars). Cost control:
   * pages are capped and resolution is held at the point beyond which the
   * vision model gains nothing. Returns [] if rendering fails, in which case
   * the item is reported as unread.
   */
  async renderPages(
    buf: Buffer,
    maxPages: number,
    longEdge: number,
  ): Promise<Anthropic.ImageBlockParam[]> {
    let canvasLib: typeof import('@napi-rs/canvas');
    try {
      canvasLib = await import('@napi-rs/canvas');
    } catch {
      this.log.error('  @napi-rs/canvas is not installed, cannot read scanned documents.');
      return [];
    }

    try {
      const lib = await pdfjs();
      const doc = await lib.getDocument({
        data: new Uint8Array(buf),
        disableFontFace: true,
        isEvalSupported: false,
        verbosity: 0,
      }).promise;
      try {
        const total: number = doc.numPages;
        if (total > maxPages) {
          this.log.log(`  Scanned document has ${total} pages, reading the first ${maxPages} to control cost`);
        }
        const blocks: Anthropic.ImageBlockParam[] = [];
        for (let n = 1; n <= Math.min(total, maxPages); n++) {
          const page = await doc.getPage(n);
          // 200 dpi, then scaled down so the long edge is at most `longEdge`.
          let scale = 200 / 72;
          const base = page.getViewport({ scale });
          const longest = Math.max(base.width, base.height);
          if (longest > longEdge) scale *= longEdge / longest;
          const viewport = page.getViewport({ scale });

          const canvas = canvasLib.createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, canvas, viewport }).promise;
          const jpeg = await canvas.encode('jpeg', 80);
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') },
          });
          page.cleanup();
        }
        this.log.log(`  Rendered ${blocks.length} page(s) as images for reading`);
        return blocks;
      } finally {
        await doc.destroy();
      }
    } catch (e) {
      this.log.error(`  Could not render scanned document: ${errMsg(e)}`);
      return [];
    }
  }
}
