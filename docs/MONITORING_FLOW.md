# How monitoring works today

A walkthrough of one monitoring run as the code stands on `feature/web-console`,
before the move to multi-tenant monitoring. Paths are relative to `nest-backend/`.
For the wider picture (sign-in, tenants, deployment) see `FLOW.md`.

---

## 1. The pipeline at a glance

One **run** = one regulator, one pass. Everything happens inside
`MonitorService.runOnce()` (`src/monitor/monitor.service.ts`).

```
 trigger (CLI / POST /monitor/:regulator/run)
   │
   ▼
 MonitorService.run(key)            lock per regulator, record history at the end
   │
   ▼
 runOnce(key)
   1. load config        REGULATORS[key]                 src/config/regulators.config.ts
   2. load seen list     seen_<regulator>.json           StateService
   3. fetch              JSON / RSS / listing pages      ItemFetcherService
   4. silent first run?  mark everything seen, stop
   5. drop seen          new = all − seen
   6. age filter         older than 90 days → seen
   7. year filter        title year too old → seen       (undated sources only)
   8. test mode          cap at 3 items
   9. classify           keywords, then Claude           ClassifierService
  10. bulk check         > 5 relevant → review mode
  11. read + analyse     PDF / scan / page → Claude      ContentService, AiService
  12. email              build HTML → Power Automate     EmailBuilderService, MailerService
  13. save seen list
   │
   ▼
 record()                runs table or runs.json         RUN_HISTORY store
```

---

## 2. Entry points

| Trigger | File | `triggeredBy` |
|---|---|---|
| GitHub Actions cron → `node dist/cli.js ghana` | `src/cli.ts` | `scheduler` |
| Web console "Run now" → `POST /monitor/:regulator/run` | `src/monitor/monitor.controller.ts` | email from `x-triggered-by`, else `api` |

The HTTP endpoint has two modes:
- `?wait=true` (default): runs inline and returns the `RunResult`.
- `?wait=false`: returns `202 { runId, status: 'started' }` and runs in the background.

`MonitorService.run()` keeps an in-memory `Set` of running keys, so a second run
of the same regulator gets `409 Conflict`. The lock is per process only; two
server instances would not see each other's locks.

---

## 3. Step by step

### 3.1 Configuration — `REGULATORS[key]`

Everything about a regulator comes from one `RegulatorConfig` object in
`src/config/regulators.config.ts` (type in `src/config/regulator.types.ts`):

| Group | Fields |
|---|---|
| Identity | `country`, `regulator`, `shortName`, `subsidiary`, `language` |
| Where to read | `baseUrl`, `feeds`, `combineFeeds`, `listingPage(s)` + listing patterns, `jsonSources` |
| Behaviour | `silentFirstRun`, `yearLookback`, `readScanned`, `noPageFallback`, `maxPdfChars`, `scannedMaxPages`, `caBundle` |
| Keyword lists | `requireKeywords`, `hardExcludeKeywords`, `instrumentKeywords`, `noiseKeywords` |
| Email | `flagColors`, `regulatorRole`, `footerNote`, `subsidiaryBranding` |
| State | `stateFile` (e.g. `seen_ghana.json`) |

**The `regulators` table in the database is not read by a run.** The directory
(`Regulator`, `RegulatorSource`) and `RegulatorMonitor` exist, but
`MonitorService` still reads only this file.

### 3.2 Seen list — `StateService`

`src/monitor/state.service.ts` loads `<STATE_DIR>/seen_<regulator>.json`, a
sorted array of item IDs, into a `Set`. An item's ID is its link without a
trailing slash (`fetchers/make-item.ts`).

- Empty file or no file → `isFirstRun = true`.
- The list is shared by everyone: there is one per regulator, not one per bank.

### 3.3 Fetch — `ItemFetcherService`

`src/monitor/fetchers/item-fetcher.service.ts` picks the source in this order:

1. `jsonSources` → read every JSON feed and merge (South Africa, Rwanda, Zambia, Angola, Mozambique).
2. `feeds` with `combineFeeds` → read every RSS feed and merge (UK: PRA + FCA).
   Plain `feeds` → try each in turn, the first that returns items wins.
3. `listingPages` → scrape every page and merge (each page can override listing settings).
4. `listingPage` → scrape the single page.

Merges remove duplicates by ID. The result is `MonitorItem[]`:
`{ id, title, link, date, dateStr, categories }`.

If nothing comes back, the run stops with status **`no-items`** and **does not
touch the seen list**. A site that is down is never recorded as "nothing new".

### 3.4 Silent first run

If the seen list is empty and `silentFirstRun` is set, every fetched item is
marked seen, nothing is emailed, and the status is **`silent-first-run`**. This
stops go-live from emailing a regulator's entire back catalogue.

### 3.5 New items

`newItems = allItems − seen`.

### 3.6 Age filter (every run)

New items dated more than `daysLookback` (90) days ago are marked seen and
skipped. It runs on every run, not just the first: some sources re-list old
material as if it were new (the NAICOM lesson). Undated items are kept.

### 3.7 Year filter (undated sources)

If `yearLookback` is set, a four-digit year in the title older than
`currentYear − yearLookback` → marked seen and skipped. No year in the title → kept.

If nothing is left: status **`nothing-new`**, seen list saved.

### 3.8 Test mode

`TEST_MODE=true` keeps only the first 3 items. Note: the other items are not
marked seen, so they come back on the next run.

### 3.9 Classify — `ClassifierService`

`src/monitor/classifier.service.ts`. Each title goes through these checks in
order and stops at the first one that decides:

| # | Check | List | Result |
|---|---|---|---|
| 1 | Has a required keyword? | `requireKeywords` (UK only) | none → **drop** |
| 2 | Hard exclusion | `hardExcludeKeywords` | match → **drop** |
| 3 | Obvious instrument | `instrumentKeywords` | match → **keep**, no AI call |
| 4 | Routine noise | `noiseKeywords` | match → **drop** |
| 5 | Still unsure | — | ask Claude (`AiService.isRelevant`); on error, **keep** |

Matching is a plain lower-case `includes` on the title.
Check 3 comes before check 4 on purpose: a title that says "directive" is never
lost because it also contains a broad noise word.

Dropped items are marked seen. If none are relevant: status
**`nothing-relevant`**, seen list saved.

### 3.10 Bulk safeguard

More than `bulkThreshold` (5) relevant items in one run is treated as a
re-listing of old documents. The email still goes out, but to
`GROUP_REVIEW_RECIPIENTS` only, with a warning banner (**`review-sent`**).

### 3.11 Read and analyse — `ContentService`, `AiService`

For each relevant item:

1. `ContentService.getContent()` gets the document text:
   - link is a PDF, or returns PDF bytes → extract text;
   - web page → look for a PDF link on it and read that;
   - scanned PDF (no text layer) → render pages to images if `readScanned`, otherwise unread;
   - no PDF or unreadable → use the page text, unless `noPageFallback`.
2. `AiService.analyse()` sends the content to Claude and gets back
   `{ summary, learning_points[], call_to_action[], title_english? }`.
   With no content it does **not** call the model; it writes a "review the
   document at the link" placeholder, so nothing is invented from the title alone.

The analysis is put on the item (`item.ai`) and only exists in memory; it is not saved.

### 3.12 Email — `EmailBuilderService`, `MailerService`

`EmailBuilderService` builds one HTML email for all relevant items, with the
regulator's flag colours and the bank's branding (`primaryColor` etc. in
`app.config.ts`, plus the hardcoded orange Access credit band).

`MailerService.send()` picks recipients:

| Case | TO | CC |
|---|---|---|
| Review mode | `GROUP_REVIEW_RECIPIENTS` | — |
| `SUBSIDIARY_ROUTING=true` (default) | `SUBSIDIARY_MAILBOXES[key]`, else `GROUP_RECIPIENTS` | `GROUP_CC` |
| Routing off | `GROUP_RECIPIENTS` | — |

It POSTs `{ subject, body_html, recipients, cc }` to `POWER_AUTOMATE_URL`, and
Power Automate sends the mail. HTTP 4xx/5xx → throws.

### 3.13 Save the seen list

Only **after** a successful send are all the items processed in this run
marked seen and the file saved. If the send throws, the seen list is not saved,
so the same items are tried again on the next run. Items dropped by the age,
year and classifier filters are also retried in that case, because they were
only marked seen in memory.

### 3.14 Record the run — `record()`

Whatever happens (except an unknown key), one history row is written through
the `RUN_HISTORY` store (`src/history/`):
- Postgres `runs` table when `DATABASE_URL` is set,
- otherwise `runs.json`.

It stores the counts (`retrieved`, `alreadySeen`, `newItems`, `agedOut`,
`yearFiltered`, `classified`, `relevant`), `outcome`, `titlesSent`, `routing`,
`triggeredBy`, and the error message. A failure to write history is logged and
never fails the run.

---

## 4. Run outcomes

| `status` | Meaning | Seen list saved? |
|---|---|---|
| `unknown-regulator` | key not in `REGULATORS` | — (not recorded) |
| `no-items` | every source returned nothing | **no** |
| `silent-first-run` | back catalogue recorded | yes |
| `nothing-new` | nothing left after the seen/age/year filters | yes |
| `nothing-relevant` | everything dropped by the classifier | yes |
| `sent` | email sent to the subsidiary | yes |
| `review-sent` | bulk batch sent to reviewers | yes |
| (thrown) | e.g. Power Automate failed | **no** |

---

## 5. What is single-bank today

Everything below assumes one organisation, and is what multi-tenant monitoring has to change:

| Area | Today | Where it should come from |
|---|---|---|
| Regulator config | `REGULATORS` in `regulators.config.ts` | `Regulator` + `RegulatorMonitor` (`source` JSON, flags) |
| Keyword lists | arrays on each config entry | `KeywordRule` (global / regulator / tenant, `add` / `suppress`); `RegulatorMonitor.useGlobalKeywords` already exists |
| Seen list | `seen_<regulator>.json`, shared | `Publication` (global) + `SubscriptionPublication` (per subscription) |
| Who gets it | one email per run, to one mailbox | one `Delivery` per active `Subscription`, recipients from `SubscriptionRecipient` |
| Recipients | `SUBSIDIARY_MAILBOXES`, `GROUP_*` env vars | `SubscriptionRecipient` (`to` / `cc`) |
| AI prompts | "a Nigerian bank", "Group Internal Audit", `reg.subsidiary` | `Tenant` profile |
| AI analysis | in memory, thrown away | `Publication.analysis` (shared), optional `tailoredAnalysis` per bank |
| Branding | `app.config.ts` colours, Access orange band | `TenantBranding` |
| Bulk / age limits | `appConfig()` constants | `RegulatorMonitor.bulkThreshold`, `daysLookback` |
| Scheduling | one GitHub Actions workflow per regulator | in-app scheduler using `RegulatorMonitor.scheduleCron` |
| Run lock | in-memory `Set` | a DB-level lock if more than one instance runs |

The fetch, content and classifier logic itself (steps 3.3–3.11) does not need
to change: it only needs to be given its configuration from the database
instead of from the file.
