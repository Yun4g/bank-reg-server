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
│   └── monitor/
│       ├── monitor.service.ts       ★ The run pipeline (steps 1–8)
│       ├── monitor.controller.ts    REST endpoints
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

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness check |
| GET | `/regulators` | List configured countries |
| POST | `/monitor/:regulator/run` | Run one regulator now; returns a summary (counts, status, titles sent) |

If `MONITOR_API_TOKEN` is set, `POST` requires the header `x-api-token: <token>`.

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
| `PORT`, `MONITOR_API_TOKEN` | HTTP server settings |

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
- **Extras:** an HTTP API, a summary object returned from each run, and a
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
