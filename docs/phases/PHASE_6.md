# Phase 6: Per-bank AI briefings and email branding

**Goal:** no bank's name or wording is hard-coded. The shared analysis is
bank-neutral. Each bank's email carries its own branding and, where needed, a
briefing rewritten for it. AI cost is tracked per bank.

## What was built

**Bank-neutral prompts** (`src/monitor/ai.service.ts`)
- `sharedBriefingContext(reg)` returns neutral analyst, audience and entity wording for the shared analysis.
- The legacy pipeline passes `legacyBriefingContext(reg)` from `app.config.ts`,
  which keeps today's wording. You can override it with `LEGACY_AI_ANALYST` and
  `LEGACY_AI_AUDIENCE`. Delete it at cut-over step M5.
- `tailor(shared, reg, ctx)` rewrites a briefing for one bank: name, audience,
  business context and language. It keeps every fact, and on any failure it
  falls back to the shared briefing. It runs for non-English banks always, and for
  every bank when `TAILOR_BRIEFINGS=true`.

**Branding** (`src/pipeline/briefing-email.builder.ts`)
- `effectiveBranding()` fills gaps with neutral platform defaults, never another
  bank's. It rejects colours that aren't hex and logos that aren't https.
- Subject: `[prefix] BoG: <title>`, or `BoG: N new publications for <entity>`, with a `[REVIEW REQUIRED]` prefix in review mode.
- Every value is HTML-escaped. A test checks that two banks render differently and that neither contains Access Bank wording.

**AI cost tracking**
- `ai_usage` table (migration `phase6_ai_usage`). `AiUsageRecorder` writes one row per call and never fails a run.
- Shared work (relevance, analysis) is recorded with `tenant_id = null`. Tailoring is recorded against the bank.
- `GET /admin/ai-usage?days=30` (platform admin) returns totals per bank, purpose and model.

**Model comparison** (new this session)
- `AiService.forModel(model)` returns a copy that calls another model.
  `maxTokens()` gives newer models room to think, because their thinking counts against
  `max_tokens`. `claude-haiku-4-5` keeps its original limits.
- `npm run models:compare -- --limit=5 [--regulator=] [--baseline=claude-haiku-4-5] [--candidate=claude-opus-5-5]`
  re-analyses recent relevant publications with both models and writes
  `model-comparison/<timestamp>.html` side by side, with tokens, time and an
  estimated cost. It only reads and sends nothing, but **it costs API money** (two
  calls per publication, capped at 25).
- The default model is unchanged (`CLAUDE_MODEL=claude-haiku-4-5`). Switching it is your decision after reading the report.

## Tests

`pipeline.spec.ts`: branding defaults, unsafe values, two-bank rendering, subjects.
`pipeline.db.spec.ts`: shared usage has no bank, and tailoring is recorded against the French bank.
