# Group Central Bank Monitor (NestJS)

A NestJS/TypeScript port of `../group_monitor.py`. It watches the central banks
and regulators of Access Bank's 16 subsidiary countries. When a regulator
publishes a new circular, directive, guideline or notice, it:

1. reads the document,
2. writes a short English briefing with Claude, and
3. emails it (through a Power Automate flow) to that subsidiary's internal-audit
   mailbox, copying Group Internal Audit.

The port keeps the Python version's behaviour: the same sources, keyword
lists, filters, safeguards, prompts, email layout and state-file format. The
Python script and its workflows are left as they are, so you can run both
side by side before switching over.

---

## 1. What the code does

### The idea: one engine driven by configuration

There is no per-country script. A single engine runs everywhere, and each
country is an entry in `src/config/regulators.config.ts`. The entry says where
the regulator publishes, how to read its website, which words mark a real
instrument, and which words mark noise. To add a country you add an entry;
you don't write new code.

Countries covered: Ghana, Kenya, Botswana, Tanzania, United Kingdom (PRA + FCA),
Mozambique, DR Congo, Guinea, South Africa, Rwanda, Zambia, Sierra Leone,
The Gambia, Cameroon (COBAC), Angola and Namibia.

### One run, step by step

Each run handles **one** regulator (`REGULATOR=ghana`). `MonitorService.run()`
does the following:

```
 ┌─────────────┐   ┌──────────────┐   ┌────────────┐   ┌─────────────┐
 │ 1. Fetch    │──▶│ 2. Drop items │──▶│ 3. Age &   │──▶│ 4. Classify │
 │ publications│   │ already seen  │   │ year filter│   │ (rules → AI)│
 └─────────────┘   └──────────────┘   └────────────┘   └──────┬──────┘
                                                              ▼
 ┌─────────────┐   ┌──────────────┐   ┌────────────┐   ┌─────────────┐
 │ 8. Save the │◀──│ 7. Email via │◀──│ 6. Read +  │◀──│ 5. Bulk     │
 │ seen list   │   │ Power Automate│   │ AI briefing│   │ safeguard   │
 └─────────────┘   └──────────────┘   └────────────┘   └─────────────┘
```   

**1. Fetch** (`fetchers/`). Regulators publish in very different ways, so
there are several readers. `ItemFetcherService` picks one based on the
config:

| Source type | Reader | Used by |
|---|---|---|
| JSON data feed behind the website (GET, POST search, or Drupal JSON:API) | `json.fetcher.ts` | South Africa, Rwanda, Zambia, Angola |
| RSS feed(s): first that works, or all merged (`combineFeeds`) | `feed.fetcher.ts` | Ghana, Guinea, UK |
| HTML listing page(s), in one of four scraping modes | `listing.fetcher.ts` | everyone else, and Ghana as a fallback |

The four listing modes:

- **block**: each item is its own HTML element containing a link, title and date (Mozambique, DR Congo)
- **table**: one item per table row; the date comes from a `<time>` tag, the filename (`20260806…pdf`) or a text cell (Botswana press releases, Tanzania)
- **anchor**: PDF links whose link text is the title (Kenya, Sierra Leone, Gambia, Cameroon, Namibia)
- **plain**: links matched by a pattern, with the title built from the URL slug (Ghana fallback)

Each publication becomes a `MonitorItem` (`id`, `title`, `link`, `date`,
`categories`). The `id` is the link without a trailing slash.

**2. Drop what's been seen.** `StateService` keeps `seen_<country>.json`, a
list of every ID already handled.

- **Silent first run** (`silentFirstRun`): sites that list years of undated
  back catalogue (Kenya has about 150 circulars going back to 2008) would flood
  the inbox at go-live. On the first run everything is recorded as seen and
  no email is sent.

**3. Age and year filters**, applied on every run, not just the first:

- Items dated more than **90 days** ago are dropped and marked seen.
- `yearLookback` (Kenya): sources with no dates have the year read from the
  title ("… of 2026"). Older items are dropped. A title with no year is
  always **kept**, because losing a real circular is worse than an extra email.

**4. Classify** (`classifier.service.ts`). Deterministic rules run first, in
this order, and the AI is asked only about the items still undecided:

| # | Rule | Result |
|---|---|---|
| 1 | `requireKeywords` (UK only): title lacks a supervisory keyword | drop |
| 2 | `hardExcludeKeywords`: procurement, scholarships, tenders… | drop |
| 3 | `instrumentKeywords`: "circular", "directive", "aviso", "instruction"… | **keep, no AI call** |
| 4 | `noiseKeywords`: gold-coin prices, auction results, speeches… | drop |
| 5 | anything left | ask Claude; if the call fails, **keep** |

The instrument check runs before the noise check so that a labelled directive
is never lost to a broad noise word.

**5. Bulk safeguard.** More than **5** relevant items in one run usually
means the regulator re-listed its archive rather than published new
material. That batch goes to the reviewer (`GROUP_REVIEW_RECIPIENTS`) under a
`[REVIEW REQUIRED]` banner instead of to the subsidiary.

**6. Read and analyse** (`content.service.ts`, `pdf.service.ts`, `ai.service.ts`):

- `ContentService` gets the document's text. If the link is a PDF it reads
  that. If it is a web page, it finds the PDF on the page, or the PDF inside
  a JavaScript flipbook (Guinea). If there is no PDF, it uses the page text,
  except where `noPageFallback` is set because the page is only site
  furniture (DR Congo, Guinea).
- **Scanned PDFs** have no text layer. Where `readScanned` is set, up to 8
  pages are rendered to JPEG (no larger than 1568 px) and sent to Claude as
  images.
- **No content means no analysis.** If nothing could be read, Claude is not
  called. The email says plainly "DOCUMENT NOT ANALYSED" in grey and links to
  the source. This stops a summary being invented from the title alone.
- `AiService.analyse()` asks Claude for JSON with `summary`,
  `learning_points` and `call_to_action`. For Portuguese and French sources
  it also asks for `title_english`. The briefing is in English, while the
  original title is shown unchanged so it matches the regulator's site.

**7. Email** (`email-builder.service.ts`, `mailer.service.ts`). This is HTML
that renders in Outlook. It has a stripe in the national flag colours, a
"CROSS BORDER SUBSIDIARY MONITORING" ribbon, one card per item (summary in
blue, learning points in amber, actions in red), and a footer. The subject
line leads with the country: `Ghana | Bank of Ghana Update: …`. It is
POSTed as `{subject, body_html, recipients, cc}` to the Power Automate flow.

Routing:

| Case | TO | CC |
|---|---|---|
| Bulk batch (review) | `GROUP_REVIEW_RECIPIENTS` | none |
| `SUBSIDIARY_ROUTING=true` (default) | the country's mailbox in `SUBSIDIARY_MAILBOXES`, or `GROUP_RECIPIENTS` if blank | `GROUP_CC` |
| `SUBSIDIARY_ROUTING=false` | `GROUP_RECIPIENTS` | none |

**8. Save state**, but only after the email is accepted. If sending fails,
the run fails loudly and the same items are retried next time, so nothing is
lost.

### Safety properties

- **TLS verification is never turned off.** Bank of Ghana serves an
  incomplete certificate chain. Instead of disabling checks,
  `HttpClientService` trusts Node's normal root store plus the missing
  DigiCert intermediate in `certs/bog_intermediate.pem` (`caBundle` in the
  config).
- **Fail-safe defaults.** If the AI is unreachable, the item is kept and gets
  a generic "please review" briefing. If every source fails, the run aborts
  and the state file is not touched.
- **Character sets are detected**, so Portuguese and French accents don't
  turn into mojibake in emails.
- **Text is HTML-escaped** before it is put into the email.
- **One run per regulator at a time.** An overlapping HTTP trigger gets a 409.

---

## 2. Project layout

```
nest-backend/
├── certs/bog_intermediate.pem       Missing Bank of Ghana intermediate certificate
├── src/
│   ├── main.ts                      HTTP server entry point
│   ├── cli.ts                       One-shot run (replaces `python group_monitor.py`)
│   ├── app.module.ts
│   ├── config/
│   │   ├── regulators.config.ts     ★ The 16 countries: sources, keywords, flags
│   │   ├── regulator.types.ts       Typed shape of a regulator entry
│   │   └── app.config.ts            Env settings, thresholds, colours, mailboxes
│   ├── common/
│   │   ├── http-client.service.ts   HTTP + certificate handling + charset detection
│   │   ├── text.utils.ts            Python-compatible urljoin/quote/dates/regex helpers
│   │   └── file-logger.ts           Logs to console and group_monitor.log
│   ├── security/api-token.guard.ts  x-api-token check on every route but /health
│   ├── db/                          Prisma client factory, migration runner, `npm run migrate`
│   ├── generated/prisma/            Generated Prisma client (git-ignored; `npm install` creates it)
│   ├── history/                     Run history stores (Postgres / runs.json)
│   ├── regulators/                  /regulators and /runs endpoints, config summaries
│   ├── tenants/                     Tenants, users, audit; /admin
│   ├── auth/                        Magic-link sign-in and sessions; /auth
│   └── monitor/
│       ├── monitor.service.ts       ★ The run pipeline (steps 1–8) + run recording
│       ├── monitor.controller.ts    /health and POST /monitor/:regulator/run
│       ├── monitor.module.ts
│       ├── item.types.ts            MonitorItem, Analysis, RunResult
│       ├── fetchers/
│       │   ├── item-fetcher.service.ts  Chooses JSON / RSS / listing sources
│       │   ├── json.fetcher.ts
│       │   ├── feed.fetcher.ts
│       │   ├── listing.fetcher.ts       block / table / anchor / plain modes
│       │   └── make-item.ts
│       ├── classifier.service.ts    Keyword rules, then AI
│       ├── content.service.ts       Finds and reads the document
│       ├── pdf.service.ts           PDF text extraction + scanned-page rendering
│       ├── ai.service.ts            Claude prompts (classify + briefing)
│       ├── email-builder.service.ts HTML email and subject line
│       ├── mailer.service.ts        Power Automate POST + routing
│       └── state.service.ts         seen_<country>.json
```

### Python → NestJS map

| Python (`group_monitor.py`) | NestJS |
|---|---|
| `REGULATORS` | `config/regulators.config.ts` |
| `CONFIG`, `SUBSIDIARY_MAILBOXES`, `HEADERS` | `config/app.config.ts` |
| `resolve_verify` | `HttpClientService.agentFor` |
| `load_seen` / `save_seen` | `StateService` |
| `fetch_from_feed` | `FeedFetcher` |
| `fetch_from_listing` | `ListingFetcher` |
| `fetch_from_json`, `parse_any_date` | `JsonFetcher`, `text.utils.parseAnyDate` |
| `fetch_items` | `ItemFetcherService` |
| `passes_required_keywords`, `is_hard_excluded`, `is_noise`, `is_obvious_instrument`, `classify_item` | `ClassifierService` (+ `AiService.isRelevant`) |
| `render_pdf_pages` (pypdfium2) and `PdfReader` (pypdf) | `PdfService` (pdfjs-dist + @napi-rs/canvas) |
| `find_pdf_in_page`, `get_content` | `ContentService` |
| `analyse` | `AiService.analyse` |
| `build_block`, `build_email` | `EmailBuilderService` |
| `send` | `MailerService` |
| `main` | `MonitorService.run` |

---

## 3. Running it

Requires **Node.js 20.16+** (tested on Node 24).

```bash
cd nest-backend
npm install
npm run build
cp .env.example .env        # then fill in the values
```

### One-shot run (what the scheduler uses)

```bash
REGULATOR=ghana node dist/cli.js     # same as: REGULATOR=ghana python group_monitor.py
node dist/cli.js kenya               # or pass the key as an argument
```

The exit code is non-zero if the run throws (for example, the email could not
be sent), so a CI job shows as failed.

### As an HTTP service

```bash
npm start                            # listens on $PORT (default 3000)
```

The HTTP server **refuses to start** unless both `MONITOR_API_TOKEN` and
`DATABASE_URL` are set. It applies pending database migrations before it
starts listening (set `MIGRATE_ON_START=false` to skip that and run
`npm run migrate` yourself). The CLI needs neither variable.

#### Database (Prisma)

The database is accessed with [Prisma](https://www.prisma.io/) 7 through the
`pg` driver adapter. The tables are defined in `prisma/schema.prisma`; the
SQL that creates them lives in `prisma/migrations/`. `npm install` and
`npm run build` generate the typed client into `src/generated/prisma`.

| Command | What it does |
|---|---|
| `npm run migrate` | Apply pending migrations to `DATABASE_URL` (`prisma migrate deploy`) |
| `npm run migrate:dev -- --name <change>` | After editing `schema.prisma`: write a new migration and apply it to a development database |
| `npm run db:generate` | Regenerate the client after editing `schema.prisma` |
| `npm run db:studio` | Browse the data in Prisma Studio |

A database created before the move to Prisma (it has a `kysely_migration`
table) already has the `0_init` schema. The migration runner marks `0_init`
as applied there instead of running it, so there is nothing to do by hand.
Never edit a migration that has shipped; add a new one.

**Token rule:** every endpoint except `GET /health` requires the header
`x-api-token: <MONITOR_API_TOKEN>` and returns **401** without it. Tokens
are compared in constant time. The web app (`../web`) is the only intended
caller: its server adds the header, and browsers never call this API.

#### Monitoring endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness check (no token) |
| GET | `/regulators` | All 16 regulators with a read-only config summary (source type and URLs, flags, keyword counts, masked mailbox) |
| GET | `/regulators/:key` | One regulator's summary |
| GET | `/regulators/:key/status` | `{ inProgress, lastRun, seenCount, testMode }` |
| GET | `/runs?regulator=ghana&limit=50` | Run history, newest first. `regulator` is optional; `regulators=ghana,kenya` filters to several. `limit` defaults to 50, maximum 200 |
| GET | `/runs/:id` | One run |
| POST | `/monitor/:regulator/run` | Run one regulator. Waits and returns the summary (200). With `?wait=false` it starts the run and returns `{ runId }` at once (**202**); follow it with `/regulators/:key/status`. **409** if a run for that regulator is already in progress. Send `x-triggered-by: <email>` to record who asked |

Unknown regulator keys return **404**. Invalid query values (for example
`limit=0`, `limit=500`, `wait=maybe`, a malformed run id or `x-triggered-by`)
return **400**.

#### Tenant administration endpoints (used by the web app's platform console)

| Method | Path | Purpose |
|---|---|---|
| POST | `/auth/magic-link` | `{email, kind}` with kind `tenant` or `platform`. Emails a one-time sign-in link if the address has access through that screen. Always 202, so it never reveals who is registered |
| POST | `/auth/verify` | `{token}` from the link -> `{sessionToken, expiresAt, kind}`. Each link works once (401 if used or expired) |
| GET | `/auth/session` | Header `x-session-token`. Who the session belongs to and what they may see, re-checked on every call (401 = not signed in) |
| POST | `/auth/logout` | Header `x-session-token`. Ends the session |
| GET / POST | `/admin/tenants` | List tenants / onboard one (name, slug, regulators, first admins) in one transaction |
| GET / PATCH | `/admin/tenants/:id` | Details / rename, suspend or re-activate |
| PUT | `/admin/tenants/:id/regulators` | Set the regulators a tenant can see |
| POST / PATCH / DELETE | `/admin/tenants/:id/users[/:userId]` | Add a user, change their role (admin/viewer), remove them. A tenant always keeps at least one admin (409) |
| GET | `/admin/audit?limit=&tenantId=` | Audit log of every change above |

Every write needs `x-actor: <email>`, which is stored in the audit log.
Duplicate slugs return **409**.

### Run history

Every run, from the CLI or over HTTP, is recorded after it finishes:

| Field | Meaning |
|---|---|
| `id`, `regulator` | Run id (also returned as `runId` by the API) and regulator key |
| `startedAt`, `finishedAt` | ISO timestamps |
| `status` | `success`, `failed` or `review` (bulk batch held for review) |
| `outcome` | The pipeline's own result: `sent`, `review-sent`, `nothing-new`, `nothing-relevant`, `silent-first-run`, `no-items`, `error` |
| `counts` | retrieved, alreadySeen, newItems, agedOut, yearFiltered, classified, relevant |
| `titlesSent` | Titles in the email (empty if none was sent) |
| `routing` | `{ to, cc }` actually used, or `null` if no email was sent |
| `testMode` | Whether `TEST_MODE` capped the run at 3 items |
| `triggeredBy` | The signed-in user's email for web runs, `scheduler` for CLI runs, `api` for other HTTP callers |
| `error` | The error message if the run threw |

Where it is stored:

- **With `DATABASE_URL`**: the `runs` table in PostgreSQL (always the case
  for the HTTP server).
- **Without it** (e.g. a CLI run with no database): `runs.json` in
  `STATE_DIR`. The file is written to a temporary file, fsynced, then
  renamed over `runs.json`, so a crash never leaves a broken file.

Only the latest **500** runs are kept in either store. A failure to write the
history is logged and never fails the run itself.

To have the scheduled GitHub Actions runs appear in the web app, give those
jobs `DATABASE_URL` (as a secret) so the CLI writes to the same database.
Without it they keep working exactly as before and write `runs.json` on the
runner, which is discarded afterwards.

> `seenCount` and "in progress" describe **this server**: its own
> `seen_<country>.json` files and the runs it is executing. Scheduled runs on
> GitHub Actions keep their seen files in the Actions cache.

### Tests

```bash
npm run lint
npm run typecheck
npm test                                                        # unit + endpoint tests
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/monitor_test npm test   # also the Postgres tests
```

The Postgres tests **wipe** the database named by `TEST_DATABASE_URL`;
never point it at real data. Without it they are skipped.

### Environment variables

| Variable | Meaning |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key |
| `CLAUDE_MODEL` | Model for classification and briefings (default `claude-haiku-4-5`, the same as the Python version) |
| `POWER_AUTOMATE_URL` | Flow that sends the email |
| `GROUP_RECIPIENTS` | Group Internal Audit list |
| `GROUP_REVIEW_RECIPIENTS` | Reviewer for held bulk batches (defaults to `GROUP_RECIPIENTS`) |
| `SUBSIDIARY_ROUTING` | `true` (default): send to the subsidiary mailbox with `GROUP_CC` in copy |
| `GROUP_CC` | CC address when routing is on |
| `TEST_MODE` | `true` caps each run at 3 items |
| `REGULATOR` | Which country the CLI runs |
| `STATE_DIR` | Folder for `seen_*.json` (default: current directory) |
| `LOG_FILE` | Log file path (default `group_monitor.log`) |
| `PORT` | HTTP port (default 3000) |
| `MONITOR_API_TOKEN` | **Required for the HTTP server.** Every endpoint except `/health` needs it as `x-api-token`. Not used by the CLI |
| `DATABASE_URL` | PostgreSQL connection string. **Required for the HTTP server** (tenants, users, run history). Optional for the CLI: with it, CLI runs are recorded in the database; without it, in `runs.json` |
| `MIGRATE_ON_START` | `false` to stop the HTTP server applying migrations at start-up (then run `npm run migrate`) |

### Switching a GitHub Actions workflow over

In a workflow such as `.github/workflows/ghana_monitor.yml`, replace the
Python steps with the following. Keep the cache restore/save steps exactly as
they are: the per-run cache key is what stops duplicate emails.

```yaml
      - name: Set up Node
        uses: actions/setup-node@v4
        with:
          node-version: "22"

      - name: Install and build
        working-directory: nest-backend
        run: npm ci && npm run build

      # (Restore seen cache step unchanged)

      - name: Run Ghana monitor
        working-directory: nest-backend
        env:
          REGULATOR: ghana
          STATE_DIR: ${{ github.workspace }}     # seen_ghana.json stays where the cache step expects it
          ANTHROPIC_API_KEY:       ${{ secrets.ANTHROPIC_API_KEY }}
          POWER_AUTOMATE_URL:      ${{ secrets.POWER_AUTOMATE_URL }}
          GROUP_RECIPIENTS:        ${{ secrets.GROUP_RECIPIENTS }}
          GROUP_REVIEW_RECIPIENTS: ${{ secrets.GROUP_REVIEW_RECIPIENTS }}
          TEST_MODE:               "false"
        run: node dist/cli.js

      # (Save seen cache step unchanged)
```

Commit `package-lock.json` so that `npm ci` works. The Ghana workflow's
certificate check should point at `nest-backend/certs/bog_intermediate.pem`.

**State compatibility:** `urljoin`, `quote` and the ID rules copy Python's
behaviour exactly, and the `seen_*.json` format is unchanged. A cache written
by the Python monitor is picked up as-is, so switching does not re-send old
circulars.

---

## 4. Differences from the Python version

- **PDF libraries:** pypdf and pypdfium2 are replaced by `pdfjs-dist` and
  `@napi-rs/canvas`. Both are prebuilt packages, so no system libraries are
  needed on the runner. Extracted text can differ slightly in spacing.
- **Claude:** calls go through the official `@anthropic-ai/sdk` instead of raw
  HTTP. That adds automatic retries on 429/5xx errors. `max_tokens` for the
  briefing is 4096 (it was 1500) so long JSON answers are not cut off and lost.
  The model is configurable with `CLAUDE_MODEL`.
- **Email:** regulator and AI text is HTML-escaped. It looks the same, but a
  `<` or `&` in a title can no longer break the layout.
- **Extras:** an HTTP API (token-protected), run history, multi-tenant access
  data in PostgreSQL (via Prisma) for the web console, a summary object returned from each run, and a
  guard against overlapping runs.

## 5. Things noticed while testing (live, read-only, no emails sent)

- **Kenya:** the newest CBK circular (No. 1 of 2026) is a scanned PDF. Kenya's
  config doesn't set `readScanned`, so it would arrive as "DOCUMENT NOT
  ANALYSED". The Python version behaves the same way. To have it read, add
  `readScanned: true` to the Kenya entry.
- **Ghana:** procurement notices such as *"Notice No.47 – Purchase of Asset
  Tagging Printers"* still pass, because "notice" marks an instrument and
  "purchase of" is not on the hard-exclusion list. Consider adding it.
- **DR Congo:** the BCC server reset the PDF download during the test (a
  problem on the site's side). The item correctly fell back to "not analysed".
