# Phase 5 plan: tenant-aware monitoring

Draft for review, 5 December 2026. This is the core of the platform: the monitor stops working for Access Bank
alone and starts working from banks' subscriptions. We go through the decisions in section 4 together before
any code is written, then build it in the small steps of section 5, each reviewed before the next.

## 1. Goal

When a regulator publishes something, **every bank subscribed to that regulator receives it, judged against its
own rules, sent to its own recipients**, and nobody receives the same publication twice.

**Done when**

* two test banks subscribed to the same regulator, with different keyword rules and recipients, each receive
  only their own briefings;
* running the same regulator again sends nothing new;
* a bank that subscribes today never receives last month's publications;
* Access Bank receives exactly what it receives today (proved by a shadow run, section 6);
* no recipient comes from an environment variable any more (`GROUP_RECIPIENTS`, `GROUP_CC`,
  `GROUP_REVIEW_RECIPIENTS`, `SUBSIDIARY_MAILBOXES`).

## 2. Today vs. Phase 5

```
TODAY (one bank)                              PHASE 5 (many banks)
---------------------------------------       -----------------------------------------------------
fetch items                                    fetch items                                   (same)
seen_<key>.json says what is new        --->   publications table says what is new
age / year / keywords / AI per item            age / year / keywords / AI per item, ONCE  (shared)
read PDF + AI briefing per item                read PDF + AI briefing per item, ONCE      (shared)
one email to env-var recipients         --->   for each active subscription:
                                                 skip items first seen before it subscribed
                                                 apply the bank's own keyword rules
                                                 one email to that subscription's recipients
                                                 record a delivery (sent / failed) and the decisions
save seen_<key>.json                    --->   (nothing: the publications rows are the state)
```

The expensive parts (downloading PDFs, AI calls) happen **once per publication**, however many banks subscribe.
Only the cheap part (keyword rules, recipients) is per bank. The schema (migration 2) was designed for this.

## 3. The tables it uses (all exist already)

| Table | Role in Phase 5 |
|---|---|
| `publications` | One row per item ever seen per regulator. Replaces `seen_<key>.json`. Holds the platform decision (`status`, `status_reason`) and the shared AI analysis. |
| `subscription_publications` | One row per (subscription, publication): what was decided for that bank and why (`sent`, `review`, `tenant_excluded`, `not_relevant`, `before_subscription`). The per-bank "already processed" list. |
| `deliveries` | One row per email: which bank, recipients snapshot, subject, `pending` / `sent` / `failed`, attempts, error. |
| `runs` | One row per regulator run (shared by all banks); `deliveries_count`. The old `titles_sent`, `routing_to`, `routing_cc` stay empty. |
| `subscriptions`, `subscription_recipients` | Who wants what, and who receives it (Phase 3). |
| `keyword_rules` (tenant scope) | The bank's own rules (Phase 4). |

## 4. Decisions to make together

Each has a recommendation; the ones marked **(schema)** need a migration.

**D1. Where is relevance decided?**
Recommendation: platform-level, once per publication (regulator keywords, then the AI for ambiguous titles), then
each bank's rules adjust the result. Alternative: a separate AI relevance call per bank, which costs N times more
and gives inconsistent answers between banks.

**D2. Can a bank's rules bring back an item the platform dropped?**
Recommendation: a bank `instrument` rule can rescue items the platform dropped as `noise` or AI-`irrelevant`, but
not `hard_excluded`, `not_required`, `aged_out` or `year_filtered`. A rescued item then gets the shared AI analysis
(once, cached). A bank `hard_exclude` / `noise` rule can always drop an item for that bank.

**D3. Bulk safeguard: per regulator or per bank?**
Recommendation: per regulator. A burst of "new" items is a re-listing event on the regulator's site, the same for
everyone, so the whole batch goes to review for every bank.

**D4. Review recipients (schema).**
Bulk batches go to a reviewer, today `GROUP_REVIEW_RECIPIENTS`. Options:
(a) add `review` to `RecipientType`, so each subscription can name reviewers; with none, the batch goes to its TO
recipients with the review banner; (b) one review address per bank on `tenants`.
Recommendation: (a).

**D5. One email per subscription per run?**
Recommendation: yes, a batch email as today (several items in one email), one `deliveries` row each.

**D6. Regulators nobody subscribes to.**
If they stop running, the first run after a bank subscribes sees months of items as "new"; `activeFrom` and the
90-day look-back stop most of the flood, but not all. Recommendation: keep running every `ready` regulator on its
schedule, but skip PDF reading and AI analysis while it has no active subscriber (record keyword decisions only,
ambiguous items stay without analysis until someone needs them).

**D7. First run for a regulator.**
Recommendation: when a regulator has no `publications` rows yet, record everything as `baseline` and send nothing
(the current `silentFirstRun`, applied always on the database path). This is also how the state files get migrated
(section 6, step M1).

**D8. Send channel.**
Recommendation: keep the existing Power Automate flow for Phase 5, called once per delivery with that delivery's
recipients. Choosing a transactional email service is Phase 11.

**D9. Failed sends.**
Recommendation: a delivery that fails stays `failed` with the error and attempt count; the publication stays
processed (no re-classification). A retry step (next run, or `POST /admin/deliveries/:id/retry`) resends only
`failed` deliveries, up to 5 attempts. A `sent` delivery is never resent.

**D10. What banks see in Phase 5 emails.**
Recommendation: the email uses the subscription's `entityName` where it now says the Access subsidiary, and
nothing else changes yet. Prompts and branding per bank are Phase 6, so **no second bank goes live on real emails
before Phase 6**.

**D11. Test mode.**
Recommendation: `TEST_MODE` keeps its meaning (at most three items per run) and additionally sends every delivery
to one address from `TEST_RECIPIENT`, so nobody real is emailed during testing.

## 5. Work, step by step

Each step is a small, separately reviewed change with its own tests. Nothing sends real email until step 5.8.

| Step | Work | Tests |
|---|---|---|
| 5.1 | Migration for the decisions that need one (D4). | Migration applies to a fresh database. |
| 5.2 | **Publication store**: write new items to `publications`; read "already seen" from it. First run = baseline (D7). | Database: new vs seen, idempotent re-run, baseline. |
| 5.3 | **Platform classification**: age, year, regulator keywords, AI once; `status` + `status_reason` on the publication. Reuses `ClassifierService.explain` from Phase 4. | Unit: each status; AI called once per ambiguous item. |
| 5.4 | **Shared analysis**: content + AI briefing once per relevant publication, cached on `publications.analysis`. | Unit: analysed once even for many banks. |
| 5.5 | **Per-subscription decisions**: `activeFrom`, bank keyword rules (D2), bulk (D3); write `subscription_publications`. | Unit: every decision; two banks with different rules. |
| 5.6 | **Deliveries**: build one email per subscription (D5, D10), recipients from the database, write `deliveries` as `pending`. | Unit: recipients snapshot, review routing (D4). |
| 5.7 | **Sender + retry**: send pending deliveries; `sent` / `failed`; retry failed (D9). | Unit with a fake sender: failure, retry, never twice. |
| 5.8 | **Shadow mode**: `PIPELINE=shadow` runs the new path next to the old one, sends nothing, and writes a comparison report (old recipients/items vs new). | Compare on recorded fixtures. |
| 5.9 | **Run record + endpoints**: `runs.deliveries_count`; `GET /me/deliveries`, `GET /me/publications` (tenant-scoped; overlaps Phase 8). | Access tests: a bank sees only its own. |
| 5.10 | **Cut-over** (section 6), then remove the env-var recipients and `seen_*.json` writing. | Full suite; dry run per regulator. |

## 6. Migration and cut-over (no lost or duplicate emails)

| Step | What | Undo |
|---|---|---|
| M1 | Import every `seen_<key>.json` into `publications` as `baseline` (script, idempotent). Without this the first database run would treat history as new. | Delete baseline rows. |
| M2 | Make Access Bank a tenant: one subscription per production regulator (`entityName` = today's subsidiary), recipients from `SUBSIDIARY_MAILBOXES` + `GROUP_CC`, reviewers from `GROUP_REVIEW_RECIPIENTS` (script, idempotent). | Delete the tenant. |
| M3 | Shadow for two weeks: the Python workflows keep sending; the new path runs with `PIPELINE=shadow`; compare the daily reports. | Nothing to undo. |
| M4 | Cut over one regulator at a time: disable its GitHub workflow, switch that regulator to the new path. Start with a quiet one (Gambia), end with Ghana and the UK. | Re-enable the workflow. |
| M5 | When all 16 are on the new path: remove the env-var recipients and stop writing `seen_*.json` (keep the files as a read-only backup). Phase 9 then replaces the GitHub schedules with the in-app scheduler. | |

Important: **the Python workflows and the new path must never both send for the same regulator.** That is why M4
switches one regulator at a time and disables its workflow first.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Duplicate emails during cut-over | M1 baseline import, shadow comparison, one regulator at a time. |
| A send fails after the publication is recorded | Delivery rows with retry (D9); publications are never re-classified. |
| A new bank flooded with old items | `activeFrom` + baseline + 90-day look-back. |
| AI cost grows with banks | Relevance and analysis once per publication (D1); per bank only keyword rules. |
| A bank sees another bank's deliveries | Tenant id from the session only; isolation tests in 5.9. |

## 8. Needed before we start

* A disposable test database for `TEST_DATABASE_URL` (the database tests have not run yet).
* `npm run monitors:import` run on the real database (Phase 4).
* Your answers on D1 to D11.
