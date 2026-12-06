import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { HttpClientService } from '../common/http-client.service';
import { escapeHtml } from '../common/text.utils';
import { AiService, sharedBriefingContext, UsageListener } from '../monitor/ai.service';
import { ContentService } from '../monitor/content.service';
import { Analysis } from '../monitor/item.types';
import { PdfService } from '../monitor/pdf.service';
import { DbRegulatorConfigSource } from '../monitoring/regulator-config.source';
import { toItem } from '../pipeline/processing.service';
import { createDb } from './database';

/** Price per million tokens (input, output), USD. Update when prices change. */
const PRICES: Record<string, [number, number]> = {
  'claude-haiku-4-5': [1, 5],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

interface Side {
  model: string;
  analysis: Analysis | null;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  costUsd: number | null;
}

/**
 * Phase 6: compares briefing quality between the current model and a candidate on
 * real publications already in the database. Reads only; sends nothing; writes an
 * HTML report for a person to judge side by side. Every run calls the Anthropic API
 * twice per publication, so it costs money: keep --limit small.
 *
 *   npm run models:compare -- --limit=5 [--regulator=ghana] [--baseline=claude-haiku-4-5] [--candidate=claude-opus-5-5]
 */
async function main() {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const limit = Math.min(Number(arg('limit') ?? 5), 25);
  const baseline = arg('baseline') ?? process.env.CLAUDE_MODEL ?? 'claude-haiku-4-5';
  const candidate = arg('candidate') ?? 'claude-opus-5-5';
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');

  const db = createDb(url);
  const configs = new DbRegulatorConfigSource(db);
  const content = new ContentService(new HttpClientService(), new PdfService());
  const ai = new AiService();
  try {
    const pubs = await db.publication.findMany({
      where: { status: 'relevant', ...(arg('regulator') ? { regulatorKey: arg('regulator') } : {}) },
      orderBy: { firstSeenAt: 'desc' },
      take: limit,
    });
    if (!pubs.length) throw new Error('No relevant publications in the database to compare on.');

    const rows: Array<{ title: string; link: string; regulator: string; sides: Side[] }> = [];
    for (const p of pubs) {
      const reg = await configs.get(p.regulatorKey);
      if (!reg) continue;
      const item = toItem(p);
      console.log(`${p.regulatorKey}: ${p.title.slice(0, 80)}`);
      const extracted = await content.getContent(item, reg);
      const sides: Side[] = [];
      for (const model of [baseline, candidate]) {
        let usage = { inputTokens: 0, outputTokens: 0 };
        const onUsage: UsageListener = (u) => (usage = { inputTokens: u.inputTokens, outputTokens: u.outputTokens });
        const started = Date.now();
        const analysis = await ai.forModel(model).analyse(item, extracted, reg, sharedBriefingContext(reg), onUsage);
        const price = PRICES[model];
        sides.push({
          model,
          analysis,
          ...usage,
          ms: Date.now() - started,
          costUsd: price ? (usage.inputTokens * price[0] + usage.outputTokens * price[1]) / 1e6 : null,
        });
      }
      rows.push({ title: p.title, link: p.link, regulator: p.regulatorKey, sides });
    }

    const out = path.resolve('model-comparison', `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.html`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, report(rows, baseline, candidate));
    for (const model of [baseline, candidate]) {
      const s = rows.flatMap((r) => r.sides.filter((x) => x.model === model));
      const cost = s.reduce((n, x) => n + (x.costUsd ?? 0), 0);
      const ms = s.reduce((n, x) => n + x.ms, 0) / Math.max(s.length, 1);
      console.log(`${model.padEnd(20)} ${s.filter((x) => x.analysis).length}/${s.length} briefings, ~$${cost.toFixed(4)}, avg ${Math.round(ms)} ms`);
    }
    console.log(`Report: ${out}`);
  } finally {
    await db.$disconnect();
  }
}

function block(s: Side): string {
  if (!s.analysis) return '<p><em>No briefing (no content, or the call failed).</em></p>';
  const list = (xs: string[]) => (xs.length ? `<ul>${xs.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '<p>-</p>');
  return `<p>${escapeHtml(s.analysis.summary)}</p><h4>Learning points</h4>${list(s.analysis.learning_points)}<h4>Call to action</h4>${list(s.analysis.call_to_action)}`;
}

function report(rows: Array<{ title: string; link: string; regulator: string; sides: Side[] }>, a: string, b: string): string {
  const meta = (s: Side) => `${s.inputTokens} in / ${s.outputTokens} out, ${s.ms} ms${s.costUsd !== null ? `, $${s.costUsd.toFixed(4)}` : ''}`;
  return `<!doctype html><meta charset="utf-8"><title>Model comparison</title>
<style>body{font:14px system-ui;margin:24px;max-width:1400px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:10px;vertical-align:top;width:50%}h3{margin:28px 0 6px}small{color:#666}</style>
<h1>Briefing comparison: ${escapeHtml(a)} vs ${escapeHtml(b)}</h1>
<p>Judge each pair on: facts and deadlines correct, nothing invented, obligations clear, actionable call to action.</p>
${rows
  .map(
    (r) => `<h3>[${escapeHtml(r.regulator)}] <a href="${escapeHtml(r.link)}">${escapeHtml(r.title)}</a></h3>
<table><tr>${r.sides.map((s) => `<th>${escapeHtml(s.model)}<br><small>${meta(s)}</small></th>`).join('')}</tr>
<tr>${r.sides.map((s) => `<td>${block(s)}</td>`).join('')}</tr></table>`,
  )
  .join('\n')}`;
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
