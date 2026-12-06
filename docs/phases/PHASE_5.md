# Phase 5: Tenant-aware monitoring pipeline

**Goal:** one shared pipeline serves many banks. Each publication is fetched,
classified and analysed **once per regulator**, then each subscribing bank gets
its own decision, recipients and email.

**Done when:** two banks on one regulator, with different rules and recipients,
each receive only their own briefings. A re-run sends nothing. A new subscriber
gets no back catalogue. A failed send is retried and never sent twice.

## Design: two stages

```
Stage A, ProcessingService (once per regulator)
  fetch -> de-duplicate against publications -> age/year filters
  -> keyword verdict, then AI relevance only if anyone subscribes
  -> insert publications -> AI analysis of relevant ones (once)

Stage B, DeliveryService (per subscription)
  pending publications since subscription.activeFrom with no decision yet
  -> bank's own keyword verdict -> decide()  (D2)
  -> bulk safeguard (D3) -> optional tailoring (Phase 6)
  -> one Delivery per subscription per run (D5) + SubscriptionPublication rows
  -> send: claim an attempt, resolve recipients, render, send, record
```

`PipelineService` wraps both stages with a run lock and chooses the mode per
regulator (`regulator_monitors.pipeline_mode`):

| Mode | What runs | Emails |
|---|---|---|
| `legacy` (default) | The original `MonitorService` | Legacy routing |
| `shadow` | Legacy, then the new pipeline writes decisions only, plus a JSON report in `SHADOW_REPORT_DIR/<key>/` | Legacy only |
| `database` | The new pipeline only | Per bank |

## Decisions (D1–D11, recommended defaults adopted)

| | Decision |
|---|---|
| D1 | Relevance is decided once at platform level. |
| D2 | A bank's rules can rescue a platform `noise`/`irrelevant` item (with an instrument keyword) or exclude a `relevant` one (`tenant_excluded`). They can never rescue `hard_excluded`, `not_required`, `aged_out` or `year_filtered`. |
| D3 | Bulk safeguard: review mode when the run as a whole is bulk, or when one subscription's batch exceeds `bulkThreshold`. |
| D4 | New recipient type `review`. A review batch goes to review recipients only; if there are none, to to/cc. |
| D5 | One email per subscription per run. |
| D6 | No AI calls for a regulator nobody subscribes to. |
| D7 | First run of a regulator: everything is stored as `baseline`, nothing is sent. |
| D8 | Send channel: Brevo or Power Automate (`BRIEFING_CHANNEL`). |
| D9 | Failed sends retried up to 5 attempts. A sent delivery is never sent again. |
| D10 | The subscription's entity name appears in the email. |
| D11 | `TEST_MODE=true` sends everything to `TEST_RECIPIENT`, with the real recipients shown in the subject. Without `TEST_RECIPIENT` it refuses to send. |

## Files

| File | Purpose |
|---|---|
| `src/pipeline/processing.service.ts` | Stage A |
| `src/pipeline/delivery.service.ts` | Stage B: `plan()`, `send()`, `MAX_ATTEMPTS = 5` |
| `src/pipeline/decisions.ts` | Pure rules: `decide`, `routeRecipients`, `isReviewMode` |
| `src/pipeline/pipeline.service.ts` | Modes, lock, run record, shadow report |
| `src/pipeline/run-lock.service.ts` | Lease lock in `run_locks`. Works through a connection pooler, which advisory locks do not. |
| `src/pipeline/briefing-sender.ts` | Channels and the test-mode redirect |
| `src/db/import-seen.ts` | Cut-over **M1**: `seen_*.json` becomes `baseline` publications (idempotent, `--dry-run`) |
| `src/db/import-legacy-tenant.ts` | Cut-over **M2**: today's single-bank configuration becomes tenant #1 (`--slug --name`, `--dry-run`) |
| `src/cli.ts` | Uses `PipelineService`; warns when a regulator still on GitHub Actions is already on `database` |
| `PUT /admin/monitors/:key/pipeline {mode}` | Cut-over switch, audited |

`import-legacy-tenant` takes the bank's name from the command line, not from code.
For each legacy regulator it creates one subscription, with entity = its
subsidiary. Recipients come from `SUBSIDIARY_MAILBOXES` (to), with `GROUP_RECIPIENTS`
as a fallback, plus `GROUP_CC` (cc) and `GROUP_REVIEW_RECIPIENTS` (review).
`activeFrom` is set to now, so nothing the legacy pipeline already sent is sent again.

## Tests

- `src/pipeline/pipeline.spec.ts` (unit, passing): D2 rules, routing, D3, test mode.
- `src/pipeline/pipeline.db.spec.ts` (needs a disposable DB, **not yet passing**: see the README): two banks with different rules,
  a re-run, a late subscriber, retry, dead letter, AI usage per bank, lock.

## Still to do (a person)

Apply the migrations, run the DB spec, then follow [CUTOVER_RUNBOOK.md](CUTOVER_RUNBOOK.md) M1–M5.
