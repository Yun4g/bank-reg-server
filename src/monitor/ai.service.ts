import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { appConfig } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { errMsg, parseModelJson } from '../common/text.utils';
import { Analysis, cleanDeadlines, ExtractedContent, MonitorItem } from './item.types';



export interface BriefingContext {
  /** Who is analysing: 'a banking compliance analyst'. */
  analyst: string;
  /** Who reads the briefing: 'the compliance team'. */
  audience: string;
  /** The supervised entity the briefing is about: 'Access Bank Ghana Plc', or a neutral phrase. */
  entity: string;
}

/** Bank-neutral context for work shared by every subscriber of a regulator. */
export function sharedBriefingContext(reg: RegulatorConfig): BriefingContext {
  return {
    analyst: 'a banking compliance analyst',
    audience: 'compliance, risk and internal audit teams at banks',
    entity: `banks and financial institutions supervised by the ${reg.regulator}`,
  };
}

/** Options for a per-bank rewrite of the shared analysis. */
export interface TailorContext {
  bankName: string;
  entityName: string | null;
  audience: string | null;
  businessContext: string | null;
  /** ISO 639-1, e.g. 'en', 'fr', 'pt'. */
  language: string;
}

export type AiPurpose = 'relevance' | 'analysis' | 'tailoring';

/** Reported after every successful model call (Phase 6 cost tracking). */
export type UsageListener = (u: { purpose: AiPurpose; model: string; inputTokens: number; outputTokens: number }) => void;

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  fr: 'French',
  pt: 'Portuguese',
  es: 'Spanish',
  ar: 'Arabic',
  sw: 'Swahili',
  de: 'German',
};
export const languageName = (code: string) => LANGUAGE_NAMES[code.toLowerCase()] ?? code;


@Injectable()
export class AiService {
  private readonly log = new Logger('AI');
  private client: Anthropic | null = null;
  private modelOverride: string | null = null;

  /** A copy that calls another model (used by the model comparison script). */
  forModel(model: string): AiService {
    const copy = new AiService();
    copy.modelOverride = model;
    return copy;
  }

  private model(): string {
    return this.modelOverride ?? appConfig().claudeModel;
  }

 
  private maxTokens(n: number): number {
    return /^claude-(haiku|sonnet|opus)-4-5|^claude-3/.test(this.model()) ? n : Math.max(n, 16_000);
  }

  private anthropic(): Anthropic {
    this.client ??= new Anthropic({ apiKey: appConfig().anthropicApiKey || undefined });
    return this.client;
  }

  private report(msg: Anthropic.Message, purpose: AiPurpose, onUsage?: UsageListener) {
    if (!onUsage) return;
    try {
      onUsage({
        purpose,
        model: msg.model ?? this.model(),
        inputTokens: msg.usage?.input_tokens ?? 0,
        outputTokens: msg.usage?.output_tokens ?? 0,
      });
    } catch {
      /* usage tracking must never break a run */
    }
  }

  private static firstText(msg: Anthropic.Message): string {
    const block = msg.content.find((b): b is Anthropic.TextBlock => b.type === 'text');
    return (block?.text ?? '').trim();
  }


  async isRelevant(
    item: MonitorItem,
    reg: RegulatorConfig,
    ctx: BriefingContext = sharedBriefingContext(reg),
    onUsage?: UsageListener,
  ): Promise<boolean> {
    const prompt = `You are ${ctx.analyst}. The ${reg.regulator} (${reg.country}) has published this item. Decide whether it is RELEVANT for ${ctx.audience} monitoring ${ctx.entity}.

ITEM TITLE: ${item.title}
CATEGORIES: ${item.categories.length ? item.categories.join(', ') : 'none'}

RELEVANT: directives, circulars, notices, guidelines, frameworks, regulations, licensing or revocation actions, capital or prudential requirements, AML/CFT matters, supervisory or enforcement actions, anything imposing an obligation on banks.

NOT RELEVANT: routine market data (exchange rates, treasury bill results, gold coin pricing), ceremonial news, appointments, conferences, speeches, staff matters.

When in doubt, answer true. Missing a real directive is far worse than an extra notification.

Respond with ONLY this JSON, no other text:
{"is_relevant": true or false, "reason": "one short sentence"}`;

    try {
      const msg = await this.anthropic().messages.create(
        {
          model: this.model(),
          max_tokens: this.maxTokens(256),
          messages: [{ role: 'user', content: prompt }],
        },
        { timeout: 30_000 },
      );
      this.report(msg, 'relevance', onUsage);
      const result = parseModelJson<{ is_relevant?: unknown; reason?: string }>(AiService.firstText(msg));
      const keep = result.is_relevant === undefined ? true : Boolean(result.is_relevant);
      this.log.log(`  ${keep ? 'RELEVANT' : 'SKIP'}: ${(result.reason ?? '').slice(0, 90)}`);
      return keep;
    } catch (e) {
      this.log.error(`  Classification failed: ${errMsg(e)}. Defaulting to relevant (safer).`);
      return true;
    }
  }

  /** Produce the briefing for one item (port of analyse). */
  async analyse(
    item: MonitorItem,
    content: ExtractedContent,
    reg: RegulatorConfig,
    ctx: BriefingContext = sharedBriefingContext(reg),
    onUsage?: UsageListener,
  ): Promise<Analysis> {
    // NO CONTENT, NO ANALYSIS. With only a title, the model would fill the
    // shape with fluent invented content that goes out under the bank's
    // name. So a deterministic "not analysed" block is returned instead, with
    // no AI call: nothing can be fabricated and no tokens are spent.
    const images = content.images ?? [];
    if ((content.source === 'none' || !content.text) && !images.length) {
      this.log.log(
        '  NO CONTENT EXTRACTED: sending title and link only, no AI analysis. ' +
          'The document is most likely a scanned image.',
      );
      return {
        summary:
          'The full text of this publication could not be read automatically, so no summary is provided. ' +
          'This usually means the document is a scanned image rather than searchable text. ' +
          'Please open the document directly using the link below.',
        learning_points: [
          'This item is listed here so that it is not missed, but its contents have not been analysed.',
          `Review the document at the link below and assess the implications for ${ctx.entity} directly.`,
        ],
        call_to_action: [],
        no_content: true,
      };
    }

    let body: string;
    let note: string;
    if (images.length) {
      // Telling the model where the content is prevents it inventing a summary from the title.
      body =
        'The full document is attached as page images. Read them and base your entire response on ' +
        'what they actually say. If a page is illegible, say so rather than guessing.';
      note = `scanned, ${images.length} page image(s)`;
    } else {
      body = content.text;
      note = content.source;
    }
    this.log.log(`  Analysing (${note})`);

    // Non-English sources: briefing in English, plus a separate translated
    // title so the official title stays exactly as the regulator published it.
    const isForeign = (reg.language || 'English') !== 'English';
    const jsonExtra = isForeign ? ', "title_english": "..."' : '';
    const langNote = isForeign
      ? `\nThe source document is in ${reg.language}. Write your entire response in English. ` +
        'Do NOT translate the document title in the "title_english" field into anything other than English, ' +
        'and do not restate the original title there.'
      : '';
    const titleField = isForeign
      ? '\n\n5. "title_english" — a faithful English translation of the document title only. ' +
        'One line, no commentary, no added words. If the title is already in English, return an empty string.'
      : '';

    const prompt = `You are ${ctx.analyst}. The ${reg.regulator} (${reg.country}) has published this item. Produce a professional briefing for ${ctx.audience}, who oversee ${ctx.entity}.

ITEM TITLE: ${item.title}
DATE: ${item.dateStr || 'not stated'}

CONTENT:
${body}
${langNote}

Produce JSON with these fields:

1. "summary": 2 to 3 sentences explaining what this addresses and what it requires.

2. "learning_points": 3 to 5 bullets on practical implications, requirements, deadlines, or what the affected teams should know.

3. "call_to_action": specific actions if the item requires any, otherwise an empty list [].

4. "deadlines": every date the document itself sets for compliance, submission, comments, reporting, transition or entry into force. Each entry is {"date": the date exactly as the document states it, "iso": "YYYY-MM-DD" only when the document gives an exact calendar date (omit it for relative dates such as "within 90 days"), "what": one short sentence on what is due or takes effect}. Never infer or calculate a date that is not written in the source. If the document sets no dates, return [].${titleField}

WRITING RULES (strict):
- Do NOT use em dashes. Use commas, periods, semicolons, or parentheses.
- Do NOT use phrases like "Based on the title" or "This appears to be".
- Do NOT use emojis.
- Plain professional English.
- Be specific with actual deadlines, amounts, and obligations present in the source.
- Do not fabricate specifics. If content was unavailable, say the document should be reviewed directly.
- Where useful, note the implication for ${ctx.entity} specifically.

Respond with ONLY this JSON, no code fences:
{"summary": "...", "learning_points": ["...", "...", "..."], "call_to_action": ["..."], "deadlines": [{"date": "...", "iso": "YYYY-MM-DD", "what": "..."}]${jsonExtra}}`;

    try {
      const msg = await this.anthropic().messages.create(
        {
          model: this.model(),
          max_tokens: this.maxTokens(4096),
          messages: [
            {
              role: 'user',
              content: images.length ? [{ type: 'text', text: prompt }, ...images] : prompt,
            },
          ],
        },
        { timeout: images.length ? 180_000 : 90_000 },
      );
      this.report(msg, 'analysis', onUsage);
      const data = parseModelJson<Partial<Analysis>>(AiService.firstText(msg));
      const result: Analysis = {
        summary: data.summary ?? '',
        learning_points: data.learning_points ?? [],
        call_to_action: data.call_to_action ?? [],
        deadlines: cleanDeadlines(data.deadlines),
        title_english: data.title_english ?? '',
      };
      this.log.log(
        `  Analysis complete: ${result.learning_points.length} points, ${result.call_to_action.length} actions, ` +
          `${result.deadlines!.length} deadlines`,
      );
      return result;
    } catch (e) {
      this.log.error(`  Analysis failed: ${errMsg(e)}`);
      return {
        summary:
          `A new publication has been issued by the ${reg.regulator}. ` +
          'Please access the full document via the link below for complete details.',
        learning_points: ['Review the full document at the link below'],
        call_to_action: [],
      };
    }
  }

  /**
   * Rewrites the shared analysis for one bank: its name, legal entity, audience and
   * business context, in its briefing language. A short call on an existing summary,
   * not a re-read of the document, so it costs far less than analyse(). On any failure
   * the shared analysis is returned unchanged.
   */
  async tailor(
    shared: Analysis,
    reg: RegulatorConfig,
    ctx: TailorContext,
    onUsage?: UsageListener,
  ): Promise<Analysis> {
    if (shared.no_content) return shared;
    const language = languageName(ctx.language);
    const who = [ctx.audience || 'the compliance team', ctx.entityName ? `at ${ctx.entityName}` : `at ${ctx.bankName}`]
      .join(' ');
    const prompt = `Rewrite this regulatory briefing from the ${reg.regulator} (${reg.country}) for ${who}.${
      ctx.businessContext ? `\nAbout the bank: ${ctx.businessContext}` : ''
    }
Write the whole response in ${language}. Keep every fact, deadline, amount and obligation exactly as given. Do not add facts that are not in the briefing. Do not use em dashes or emojis. In "deadlines", keep each "iso" value unchanged and keep the same entries; only rewrite "date" and "what" into ${language}.

BRIEFING (JSON):
${JSON.stringify({ summary: shared.summary, learning_points: shared.learning_points, call_to_action: shared.call_to_action, deadlines: shared.deadlines ?? [] })}

Respond with ONLY this JSON, no code fences:
{"summary": "...", "learning_points": ["..."], "call_to_action": ["..."], "deadlines": [{"date": "...", "iso": "YYYY-MM-DD", "what": "..."}]}`;
    try {
      const msg = await this.anthropic().messages.create(
        { model: this.model(), max_tokens: this.maxTokens(2048), messages: [{ role: 'user', content: prompt }] },
        { timeout: 60_000 },
      );
      this.report(msg, 'tailoring', onUsage);
      const data = parseModelJson<Partial<Analysis>>(AiService.firstText(msg));
      if (!data.summary) return shared;
      return {
        ...shared,
        summary: data.summary,
        learning_points: data.learning_points ?? shared.learning_points,
        call_to_action: data.call_to_action ?? shared.call_to_action,
        // The tailored copy may translate the wording, but never adds or drops a date.
        deadlines: (() => {
          const t = cleanDeadlines(data.deadlines);
          return t.length === (shared.deadlines ?? []).length ? t : shared.deadlines;
        })(),
      };
    } catch (e) {
      this.log.error(`  Tailoring failed: ${errMsg(e)}. Using the shared briefing.`);
      return shared;
    }
  }
}
