import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { appConfig } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { errMsg, parseModelJson } from '../common/text.utils';
import { Analysis, ExtractedContent, MonitorItem } from './item.types';

/**
 * The two Claude calls the monitor makes, via the official Anthropic SDK:
 *   isRelevant() - yes/no relevance for ambiguous titles only
 *   analyse()    - the briefing (summary, learning points, actions)
 * Both fail safe: an unreachable AI keeps the item rather than losing it.
 */
@Injectable()
export class AiService {
  private readonly log = new Logger('AI');
  private client: Anthropic | null = null;

  private anthropic(): Anthropic {
    this.client ??= new Anthropic({ apiKey: appConfig().anthropicApiKey || undefined });
    return this.client;
  }

  private static firstText(msg: Anthropic.Message): string {
    const block = msg.content.find((b): b is Anthropic.TextBlock => b.type === 'text');
    return (block?.text ?? '').trim();
  }

  /** Returns true when the item should be kept. Defaults to true on any failure. */
  async isRelevant(item: MonitorItem, reg: RegulatorConfig): Promise<boolean> {
    const prompt = `You are a banking compliance analyst at the group office of a Nigerian bank with subsidiaries across Africa. The ${reg.regulator} (${reg.country}) has published this item. Decide whether it is RELEVANT for the Group Internal Audit team monitoring ${reg.subsidiary}.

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
          model: appConfig().claudeModel,
          max_tokens: 256,
          messages: [{ role: 'user', content: prompt }],
        },
        { timeout: 30_000 },
      );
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
  async analyse(item: MonitorItem, content: ExtractedContent, reg: RegulatorConfig): Promise<Analysis> {
    // NO CONTENT, NO ANALYSIS. With only a title, the model would fill the
    // shape with fluent invented content that goes out under Internal Audit's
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
          `Review the document at the link below and assess the implications for ${reg.subsidiary} directly.`,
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
      ? '\n\n4. "title_english" — a faithful English translation of the document title only. ' +
        'One line, no commentary, no added words. If the title is already in English, return an empty string.'
      : '';

    const prompt = `You are a banking compliance analyst at the group office of a Nigerian bank. The ${reg.regulator} (${reg.country}) has published this item. Produce a professional briefing for the Group Internal Audit team, who oversee ${reg.subsidiary}.

ITEM TITLE: ${item.title}
DATE: ${item.dateStr || 'not stated'}

CONTENT:
${body}
${langNote}

Produce JSON with these fields:

1. "summary": 2 to 3 sentences explaining what this addresses and what it requires.

2. "learning_points": 3 to 5 bullets on practical implications, requirements, deadlines, or what the group and subsidiary teams should know.

3. "call_to_action": specific actions if the item requires any, otherwise an empty list [].${titleField}

WRITING RULES (strict):
- Do NOT use em dashes. Use commas, periods, semicolons, or parentheses.
- Do NOT use phrases like "Based on the title" or "This appears to be".
- Do NOT use emojis.
- Plain professional English.
- Be specific with actual deadlines, amounts, and obligations present in the source.
- Do not fabricate specifics. If content was unavailable, say the document should be reviewed directly.
- Where useful, note the implication for the subsidiary specifically.

Respond with ONLY this JSON, no code fences:
{"summary": "...", "learning_points": ["...", "...", "..."], "call_to_action": ["..."]${jsonExtra}}`;

    try {
      const msg = await this.anthropic().messages.create(
        {
          model: appConfig().claudeModel,
          max_tokens: 4096,
          messages: [
            {
              role: 'user',
              content: images.length ? [{ type: 'text', text: prompt }, ...images] : prompt,
            },
          ],
        },
        { timeout: images.length ? 180_000 : 90_000 },
      );
      const data = parseModelJson<Partial<Analysis>>(AiService.firstText(msg));
      const result: Analysis = {
        summary: data.summary ?? '',
        learning_points: data.learning_points ?? [],
        call_to_action: data.call_to_action ?? [],
        title_english: data.title_english ?? '',
      };
      this.log.log(
        `  Analysis complete: ${result.learning_points.length} points, ${result.call_to_action.length} actions`,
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
}
