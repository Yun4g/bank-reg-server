# How the app works, end to end

A guide to the whole backend: what starts it, what happens inside a run, where
data is kept, and how the web app's sign-in and tenants fit around it. File
paths are relative to `nest-backend/`.

---

## 1. What the app does, in one paragraph

Each African subsidiary of the bank is supervised by a central bank or
regulator (Bank of Ghana, Central Bank of Kenya, the FCA in the UK, ...). This
app watches each regulator's website for new publications. When something new
and relevant appears (a circular, a directive, a guideline), it reads the
document, has Claude write a short briefing, and emails it to the right
internal audit team. A **run** is one pass of that for one regulator. Every run
is recorded so the web app can show what happened.

```
 Regulator website ──▶ fetch ──▶ new? ──▶ recent? ──▶ relevant? ──▶ read + AI brief ──▶ email
                                   │          │            │
                                   └──────────┴────────────┴──▶ marked "seen", never emailed
```

---

## 2. The two ways the app is started

The same code is started in two different ways. They share one Nest module
tree (`src/app.module.ts`) and the same `MonitorService`.

```
            ┌──────────────────────────────┐        ┌───────────────────────────────┐
            │  A. CLI (one-shot)           │        │  B. HTTP server               │
            │  src/cli.ts                  │        │  src/main.ts                  │
            │  node dist/cli.js ghana      │        │  node dist/main.js            │
            │                              │        │                               │
            │  used by: scheduled GitHub   │        │  used by: the web console     │
            │  Actions jobs (twice a day)  │        │  (sign-in, admin, "Run now")  │
            └──────────────┬───────────────┘        └───────────────┬───────────────┘
                           │                                        │
                           ▼                                        ▼
                 createApplicationContext                   NestFactory.create
                 (no HTTP, no controllers)                  + listen(PORT)
                           │                                        │
                           └──────────────┬─────────────────────────┘
                                          ▼
                                 MonitorService.run(key)
```

### A. CLI: `src/cli.ts`

1. Loads `.env` (`dotenv/config`).
2. Builds the Nest app **without** an HTTP server.
3. Calls `MonitorService.run(key, { triggeredBy: 'scheduler' })`, where the key
   comes from `argv[2]` or `REGULATOR`.
4. Closes the app. If the run threw, the process exits with code 1, so the CI
   job shows as failed.

Needs only: `ANTHROPIC_API_KEY`, `POWER_AUTOMATE_URL`, `GROUP_RECIPIENTS`.
`DATABASE_URL` is optional (without it, history goes to `runs.json`).

> Today the workflows in `../.github/workflows/*_monitor.yml` still run the
> Python script (`python group_monitor.py`). The README section "Switching a
> GitHub Actions workflow over" shows the Node replacement. The seen-list
> format is identical, so switching doesn't re-send old items.

### B. HTTP server: `src/main.ts`

`bootstrap()` refuses to start unless it is configured safely:

1. `MONITOR_API_TOKEN` must be set (a warning if it is under 32 characters).
2. `DATABASE_URL` must be set (tenants, users, sessions and history need it).
3. Unless `MIGRATE_ON_START=false`, applies database migrations
   (`src/db/migrate-runner.ts`, see section 7).
4. Starts Nest and listens on `PORT` (default 3000).

---

## 3. How the Nest app is wired

`src/app.module.ts` imports five modules and installs one global guard:

| Module | File | Provides |
|---|---|---|
| `DatabaseModule` (global) | `src/db/database.module.ts` | `DB`: a Prisma client, or `null` if there is no `DATABASE_URL` |
| `AuthModule` | `src/auth/` | Magic-link sign-in and sessions (`/auth/*`) |
| `HistoryModule` (global) | `src/history/history.module.ts` | `RUN_HISTORY`: the Postgres store if `DB` exists, otherwise the `runs.json` file store |
| `MonitorModule` | `src/monitor/monitor.module.ts` | The run pipeline and its controllers (`/health`, `/monitor`, `/regulators`, `/runs`) |
| `TenantsModule` | `src/tenants/` | Admin endpoints for tenants and users (`/admin/*`) |
| `ApiTokenGuard` (global guard) | `src/security/api-token.guard.ts` | Every request needs the `x-api-token` header, except `GET /health` |

Every service is created once by Nest's dependency injection and passed to
the constructors that ask for it. That is why `MonitorService` simply lists
`StateService`, `ItemFetcherService` and the rest in its constructor.

---

## 4. One HTTP request, from arrival to response

```
 Web app ──HTTP──▶ ApiTokenGuard ──▶ Controller ──▶ zod validation ──▶ Service ──▶ JSON response
                   (x-api-token)                   (parseOr400 /       │
                    401 if wrong                    regulatorOr404)     └─▶ Prisma / files / outside APIs
```

1. **Guard** (`security/api-token.guard.ts`): compares `x-api-token` with
   `MONITOR_API_TOKEN` in constant time. Routes marked `@Public()` skip the
   check (only `/health`).
2. **Controller**: maps the URL to a method.
3. **Validation** (`common/validation.ts`): `parseOr400(schema, input)` turns
   bad input into a 400. `regulatorOr404(key)` gives a 404 for an unknown
   regulator.
4. **Service**: does the work and returns plain objects, which Nest sends
   as JSON.

The API token proves the caller is **the web app**. Which person is using the
web app is a separate question, answered by the session (section 8).

---

## 5. The run, step by step

Everything in this section is in `src/monitor/monitor.service.ts`.

### 5.1 `run(key, opts)`: the wrapper (lines 42-78)

```
run(key)
 ├─ already running for this key?  → 409 Conflict      (in-memory Set `running`)
 ├─ add key to `running`
 ├─ result = RunResult with all counts at 0
 ├─ try:     final = runOnce(key, result)
 │           record(final)                ← history entry (skipped for unknown regulator)
 │           return final
 ├─ catch:   record(result, error)        ← history entry with outcome "error"
 │           rethrow
 └─ finally: remove key from `running`
```

The lock is a `Set` in memory, so it only stops overlapping runs **inside one
process**. A CLI run and the HTTP server are separate processes and don't see
each other's lock.

### 5.2 `runOnce(key, result)`: the pipeline (lines 103-244)

| # | Lines | Step | Code it calls | If it ends here, outcome is |
|---|---|---|---|---|
| 1 | 105-109 | Look up `REGULATORS[key]` | `config/regulators.config.ts` | `unknown-regulator` |
| 2 | 114-116 | Load the seen list | `StateService.load` | |
| 3 | 118-123 | **Fetch** every item the site lists | `ItemFetcherService.fetchItems` | `no-items` (counts as failed) |
| 4 | 127-136 | First run + `silentFirstRun`: mark all as seen, send nothing | `StateService.save` | `silent-first-run` |
| 5 | 138 | **New** = id not in seen list | | |
| 6 | 144-158 | **Age filter**: dated more than 90 days ago → seen, skipped | `ageInDays` | |
| 7 | 161-178 | **Year filter** (if `yearLookback`): year in title too old → seen, skipped | `yearFromTitle` | |
| 8 | 182-186 | Nothing left | `StateService.save` | `nothing-new` |
| 9 | 188-191 | `TEST_MODE`: keep only 3 items | | |
| 10 | 195-210 | **Classify** each item | `ClassifierService.classify` | `nothing-relevant` |
| 11 | 214 | **Bulk safeguard**: more than 5 relevant → review mode | | |
| 12 | 224-227 | **Read** each relevant item, then **analyse** it | `ContentService.getContent`, `AiService.analyse` | |
| 13 | 230-232 | **Send** the email, then save the seen list | `MailerService.send`, `StateService.save` | `sent` or `review-sent` |

Two rules run through the whole pipeline:

- **Anything decided is marked seen.** Skipped, filtered, irrelevant and sent
  items all go into `seen`, so they are never looked at again.
- **The seen list is saved only after the email succeeds.** If sending throws,
  nothing is saved and the same items are retried on the next run. Nothing is
  lost.

### 5.3 The data that flows through

`src/monitor/item.types.ts`:

```
MonitorItem  { id, title, link, date, dateStr, categories, ai? }
                 │                                        └─ filled in at step 12 (Analysis)
                 └─ id = the link without a trailing slash; this is what "seen" stores

RunResult    { runId, regulator, status, retrieved, alreadySeen, newItems, agedOut,
               yearFiltered, classified, relevant, sentTitles, routing, testMode }
```

---

## 6. Inside each step

### 6.1 Regulator config: `src/config/`

- `regulator.types.ts`: the shape of one regulator (`RegulatorConfig`).
- `regulators.config.ts`: the 16 regulators (ghana, kenya, botswana,
  tanzania, uk, mozambique, drc, guinea, southafrica, rwanda, zambia,
  sierraleone, gambia, cameroon, angola, namibia). Each entry says **where to
  fetch from**, **which keywords mean what**, and options such as
  `silentFirstRun`, `yearLookback`, `readScanned` and `noPageFallback`.
- `app.config.ts`: settings from environment variables (API keys, recipients,
  `TEST_MODE`, `CLAUDE_MODEL`) and fixed values (90-day lookback, bulk
  threshold 5, 20,000 PDF characters). `SUBSIDIARY_MAILBOXES` maps each
  regulator to its subsidiary's audit mailbox.

Adding a regulator is mostly a matter of adding a config entry. The pipeline
code stays the same.

### 6.2 Seen list: `src/monitor/state.service.ts`

One JSON file per regulator (`seen_ghana.json`, ...) in `STATE_DIR`, holding
a sorted array of item ids. In GitHub Actions this file is restored from and
saved to the Actions cache around each run.

### 6.3 Fetch: `src/monitor/fetchers/`

`ItemFetcherService.fetchItems(reg)` picks the source, in this order:

```
jsonSources set?   ──yes──▶ JsonFetcher on each, merged          (South Africa, Rwanda, Zambia, Angola)
      │no
combineFeeds?      ──yes──▶ FeedFetcher on every RSS feed, merged (UK: BoE + FCA)
      │no                   └─ if all are empty, fall through
RSS feeds          ──────▶ first feed that returns items wins     (Ghana, Guinea)
      │all empty
listingPages set?  ──yes──▶ ListingFetcher on each page, merged
      │no
listingPage        ──────▶ ListingFetcher on the one page         (everyone else)
```

- `json.fetcher.ts` reads the JSON API the regulator's own site uses
  (GET, POST search or Drupal JSON:API).
- `feed.fetcher.ts` parses RSS.
- `listing.fetcher.ts` scrapes HTML in one of four modes (plain link regex,
  anchor regex, table rows, or blocks).
- `make-item.ts` builds `MonitorItem`s and de-duplicates by id.
- All HTTP goes through `common/http-client.service.ts`, which also adds extra
  CA certificates (`caBundle`, e.g. Bank of Ghana's incomplete chain).

### 6.4 Classify: `src/monitor/classifier.service.ts`

Looks at the **title only**. Rules apply in this order, and the first match
decides:

1. `requireKeywords` (UK only): no supervisory keyword → drop.
2. `hardExcludeKeywords` (procurement, scholarships...) → drop.
3. `instrumentKeywords` ("circular", "directive"...) → **keep**, no AI call.
4. `noiseKeywords` (exchange rates, auction results...) → drop.
5. Anything else → `AiService.isRelevant` asks Claude. If Claude fails, the
   item is **kept** (missing a directive is worse than one extra email).

Instrument comes before noise on purpose: a labelled directive must never be
thrown away by a broad noise word.

### 6.5 Read: `src/monitor/content.service.ts` (+ `pdf.service.ts`)

`getContent(item, reg)` returns `{ text, source, images }`:

```
link ends in .pdf ─────────────▶ download → text layer? → text   (source: pdf)
                                             └ scanned + readScanned → page images (source: scan)
link is a page ─▶ fetch page ─▶ bytes are a PDF? → as above
                              └▶ find a PDF link in the page → as above
                                   └ none / unreadable → page text (source: page)
                                                         unless noPageFallback → nothing (source: none)
```

### 6.6 Analyse: `src/monitor/ai.service.ts`

`analyse(item, content, reg)` sends the text (or page images) to Claude
(`CLAUDE_MODEL`, default `claude-haiku-4-5`) and gets JSON back:
`summary`, `learning_points`, `call_to_action`, `title_english` (for French or
Portuguese sources). If the call fails, a generic "please review the
document" briefing is used instead, so the email still goes out.

### 6.7 Email: `src/monitor/mailer.service.ts` (+ `email-builder.service.ts`)

`EmailBuilderService` builds the subject and HTML (with flag colours and
branding). `MailerService.send` picks the recipients:

| Situation | To | CC |
|---|---|---|
| Review mode (bulk batch) | `GROUP_REVIEW_RECIPIENTS` | none |
| `SUBSIDIARY_ROUTING=false` | `GROUP_RECIPIENTS` | none |
| Normal (routing on) | that subsidiary's mailbox (or `GROUP_RECIPIENTS` if it has none) | `GROUP_CC` |

It POSTs `{ subject, body_html, recipients, cc }` to `POWER_AUTOMATE_URL`. The
Power Automate flow sends the actual email. A 4xx/5xx response throws, so the
run fails and the seen list is not saved.

### 6.8 Record: `src/history/`

`MonitorService.record()` turns the `RunResult` into a `RunRecord`
(`run-record.ts`) and appends it to the store:

- `statusFor(outcome)` maps outcomes to three statuses:
  `review-sent` → **review**; `no-items`, `error`, `unknown-regulator` →
  **failed**; everything else → **success**.
- `postgres-run-history.store.ts` writes to the `runs` table.
  `file-run-history.store.ts` writes `runs.json` atomically (temp file, fsync,
  rename).
- Only the newest 500 runs are kept. A history write failure is logged and
  never fails the run.

---

## 7. The database

Prisma with PostgreSQL. The schema is `prisma/schema.prisma` and the
generated client is `src/generated/prisma` (made by `prisma generate`, which
runs on install and before build).

| Table | Model | Used for |
|---|---|---|
| `tenants` | `Tenant` | An organisation using the web app (active / suspended) |
| `tenant_users` | `TenantUser` | A person in a tenant, role `admin` or `viewer` |
| `tenant_regulators` | `TenantRegulator` | Which regulators a tenant subscribes to |
| `runs` | `Run` | Run history (section 6.8) |
| `audit_log` | `AuditLog` | Who changed what in tenant admin |
| `login_tokens` | `LoginToken` | One-time sign-in links (hash only) |
| `sessions` | `Session` | Signed-in sessions (hash only) |

The seen lists are **not** in the database. They stay as JSON files, which
keeps them compatible with the Python version and the Actions cache.

**Migrations** (`prisma/migrations/`: `0_init`, `1_magic_link_auth`):
`migrate-runner.ts` runs `prisma migrate deploy` using `prisma.config.ts`. One
special case: a database first created by the older Kysely migrations already
has the `0_init` tables, so `0_init` is marked as applied instead of being run
again.

---

## 8. Sign-in and tenants (the web console)

### 8.1 Magic-link sign-in: `src/auth/`

No passwords. The web app calls these endpoints on the person's behalf (still
with the API token):

```
1. POST /auth/magic-link { email, kind: 'tenant' | 'platform' }
      → always 202 (doesn't reveal whether the email exists)
      → rate limit: 5 links per email per 15 minutes
      → platform: email must be in PLATFORM_ADMIN_EMAILS
        tenant:   one link per active tenant the email belongs to
      → stores sha256(token) in login_tokens, emails the link
        (magic-link.mailer.ts) → WEB_APP_URL/signin/verify?token=...

2. POST /auth/verify { token }
      → in one transaction: marks the link used (single use, 15 min expiry)
        and creates a session (8 h)
      → returns { sessionToken, expiresAt, kind }

3. GET /auth/session   header x-session-token
      → { status: 'ok', viewer } or { status: 'denied', reason }
        viewer = { email, name, role, isPlatformAdmin, canRun, tenant, regulators }
        - platform admin: role platform_admin, canRun, regulators 'all'
        - tenant admin:   canRun = true, regulators = the tenant's subscriptions
        - tenant viewer:  canRun = false

4. POST /auth/logout   header x-session-token → deletes the session
```

Only SHA-256 hashes of tokens are stored. The raw tokens exist only in the
email and in the browser.

### 8.2 Tenant admin: `src/tenants/`

`/admin/*` endpoints for platform admins: list, create and update tenants,
set their regulators, add, change and remove users, and read the audit log.
Every change runs in a transaction and writes an `audit_log` row. The service
won't let you remove or demote a tenant's last admin.

### 8.3 Who enforces what

- **Backend:** the API token (is this our web app?) and session lookup (who
  is this, and what are their role, tenant and regulators?).
- **Web app:** uses `viewer.canRun` and `viewer.regulators` to decide what to
  show and allow. Endpoints such as `/runs` and `/monitor/:regulator/run` take
  no session, so they trust the web app to call them only for permitted
  regulators.

---

## 9. Every endpoint at a glance

| Method | Path | Controller | Does |
|---|---|---|---|
| GET | `/health` | `monitor.controller.ts` | Liveness check (no token needed) |
| POST | `/monitor/:regulator/run` | `monitor.controller.ts` | Start a run (`?wait=false` → 202 + `runId`) |
| GET | `/regulators` | `regulators.controller.ts` | All regulators (summaries) |
| GET | `/regulators/:key` | `regulators.controller.ts` | One regulator |
| GET | `/regulators/:key/status` | `regulators.controller.ts` | `inProgress`, `lastRun`, `seenCount`, `testMode` |
| GET | `/runs` | `runs.controller.ts` | Run history (`regulator`, `regulators`, `limit`) |
| GET | `/runs/:id` | `runs.controller.ts` | One run |
| POST | `/auth/magic-link` | `auth.controller.ts` | Email a sign-in link |
| POST | `/auth/verify` | `auth.controller.ts` | Exchange the link for a session |
| GET | `/auth/session` | `auth.controller.ts` | Who is signed in |
| POST | `/auth/logout` | `auth.controller.ts` | End the session |
| GET/POST | `/admin/tenants` | `tenants.controller.ts` | List / create tenants |
| GET/PATCH | `/admin/tenants/:id` | `tenants.controller.ts` | Read / rename or suspend |
| PUT | `/admin/tenants/:id/regulators` | `tenants.controller.ts` | Set subscriptions |
| POST | `/admin/tenants/:id/users` | `tenants.controller.ts` | Add a user |
| PATCH/DELETE | `/admin/tenants/:id/users/:userId` | `tenants.controller.ts` | Change / remove a user |
| GET | `/admin/audit` | `tenants.controller.ts` | Audit log |

All routes except `/health` need `x-api-token`.

---

## 10. A complete example: "Run now" in the web console

1. A tenant admin, signed in, clicks **Run now** for Ghana.
2. The web app checks `viewer.canRun` and that `ghana` is in
   `viewer.regulators`, then calls
   `POST /monitor/ghana/run?wait=false` with `x-api-token` and
   `x-triggered-by: admin@tenant.com`.
3. `ApiTokenGuard` accepts the token. The controller validates the key and
   the email, checks that no Ghana run is in progress, generates a `runId`,
   starts `MonitorService.run` without awaiting it, and returns **202**
   `{ runId, status: 'started' }`.
4. The web app polls `GET /regulators/ghana/status`, which shows
   `inProgress: true`.
5. In the background, the pipeline runs (section 5): it fetches the Bank of
   Ghana RSS feed, finds 2 new items, both are recent, one is a "Directive"
   (kept without AI) and one is an exchange-rate notice (noise, dropped). It
   downloads the directive's PDF, Claude writes the briefing, and the email
   goes via Power Automate to `ghanainternalaudit@...`, CC Group Internal
   Audit. Both ids are saved to `seen_ghana.json`.
6. `record()` writes the history row: outcome `sent`, status `success`,
   triggered by `admin@tenant.com`.
7. The next status poll shows `inProgress: false`, and `lastRun` is the new
   record. `GET /runs?regulator=ghana` lists it first.

---

## 11. Suggested reading order

1. `src/monitor/item.types.ts`: the data shapes.
2. `src/config/regulator.types.ts`, then one entry in `regulators.config.ts`.
3. `src/cli.ts`: the simplest entry point.
4. `src/monitor/monitor.service.ts`: the whole pipeline (most of your time).
5. One fetcher (`fetchers/feed.fetcher.ts` is the shortest), then
   `classifier.service.ts`, `content.service.ts`, `ai.service.ts`,
   `mailer.service.ts`.
6. `src/history/run-record.ts` and `history.module.ts`.
7. `src/main.ts`, `app.module.ts`, `security/api-token.guard.ts`.
8. `src/auth/auth.service.ts`, then `src/tenants/tenants.service.ts`.
9. `prisma/schema.prisma` and `src/db/`.

To see it live:
`$env:TEST_MODE="true"; npm run build; node dist/cli.js ghana`. Match each log
line to the `this.log.log(...)` call in `runOnce`. This still sends a real
email if `POWER_AUTOMATE_URL` is set, so point it at a test flow first.
