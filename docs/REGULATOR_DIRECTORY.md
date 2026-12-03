# Global regulator directory and regulator requests

The platform keeps a directory of financial regulators worldwide, separate
from the technical configuration that lets it monitor a regulator's
publications. A regulator can be listed, searchable and requestable long
before the platform can collect its publications.

## 1. Directory vs monitoring

| | Directory (who) | Monitoring (how) |
|---|---|---|
| Tables | `countries`, `regulators`, `regulator_jurisdictions`, `regulator_sources`, `regulator_requests` | `regulator_monitors`, `keyword_rules`; today still `src/config/regulators.config.ts` for the 16 production regulators |
| Holds | Official name, short name (only when a source states it), aliases, country, category and functions, website, verification | Feeds, listing pages and patterns, keyword lists, state file, flag colours, certificates, schedule |
| Visible to tenants | Yes (public fields only) | Never |
| Filled by | `npm run regulators:import`, admin approvals | Platform admins and developers |

`regulators.monitoring_status` links the two: `not_configured`, `configured`,
`testing`, `ready`, `failed`. Only the 16 regulators in
`regulators.config.ts` are `ready`. Nothing else is ever marked ready by the
importer.

**Subscription policy:** a tenant can subscribe to a regulator only when it is
`status = active` **and** `monitoring_status = ready`. Everything else is
searchable but shown as "not yet available", with a request button.

## 2. Keys

* The 16 existing keys never change: `ghana`, `kenya`, `uk`, `southafrica`, ...
* A country's central bank among the original countries keeps the bare country key; `nigeria` is the Central Bank of Nigeria.
* Every other regulator is `<country>-<abbreviation>`: `nigeria-sec`, `japan-fsa`, `japan-boj`, `uk-fca`, `uk-pra`, `uk-boe`.
  For the original countries the existing key is the prefix (`southafrica-sarb`, `uk-fca`); elsewhere it is the country name (`united-states-sec`).
  The abbreviation is the one a source gives in brackets, or the initials of the official name (`bo` + initials for "Bank of X").
  It is a key only; `short_name` is filled only when a source states the abbreviation.
* Regional bodies: `eu-esma`, `eu-ecb`, `cemac-cosumaf`, `waemu-amf-umoa`, `eccu-ecsrc`; `cameroon` (COBAC) stays as it was.
* `uk` remains the existing monitoring record covering both the PRA and the FCA (merged feeds). `uk-pra` and `uk-fca` are separate directory records.

Keys are written into `data/regulators/regulators.json` once and kept from then on: rebuilding the dataset re-derives them
only for new regulators, and the importer never renames a key.

## 3. Sources

Collected on 2 December 2026. Each regulator lists every source that names it (`regulator_sources`), with the name and
website exactly as that source gave them.

| Source id | Page | What it gave |
|---|---|---|
| `iosco-members` | IOSCO ordinary and associate members, https://www.iosco.org/about/?subsection=membership&memid=1 and `memid=2` | 168 securities regulators with websites (affiliate members, which are exchanges and SROs, were not used) |
| `bcbs-members` | Basel Committee members, observers and Basel Consultative Group, https://www.bis.org/bcbs/membership.htm | 99 banking supervisors and central banks; the BCG table gives names only |
| `bis-member-central-banks` | BIS member central banks, https://www.bis.org/about/organisation/members | 63 central banks with websites |
| `eba-competent-authorities` | EBA competent authorities, https://www.eba.europa.eu/activities/supervisory-convergence/supervisory-disclosure/competent-authorities | 31 EU/EEA banking supervisors |
| `egmont-group-members` | Egmont Group members, https://egmontgroup.org/members-by-region/ | 186 financial intelligence units |
| `fi-ee-foreign-authorities` | Finantsinspektsioon (Estonia), https://www.fi.ee/en/finantsinspektsioon/international-cooperation/financial-supervision-institutions-around-world | 151 supervisors and central banks; partly out of date |
| `fi-se-foreign-authorities` | Finansinspektionen (Sweden), https://www.fi.se/en/about-fi/what-we-do/fis-internationella-arbete/supervisory-authorities-in-other-countries/ | 72 entries; the page was last reviewed in 2017 |
| `existing-monitoring-config` | `src/config/regulators.config.ts` | The 16 production regulators |
| `platform-admin-request` | The platform admin | Central Bank of Nigeria (`nigeria`) |
| `website-check` | Automated HTTP check of each website (three passes) | Whether the site answered, final address, page title |

Sources tried but not usable automatically:

* **IAIS members** (insurance supervisors): the member list is loaded by JavaScript and was not in the page or the rendered DOM. Insurance coverage is therefore thin.
* **IOPS members** (pension supervisors): blocked by a bot challenge. Pension coverage is therefore thin.
* **FATF**: members are jurisdictions, not agencies; the relevant national bodies come from Egmont (FIUs) and the other sources.
* **BIS "central bank websites" list**: the old page (`/cbanks.htm`) no longer exists.
* **IADI** (deposit insurers): the members page redirected to an unrelated page.

Not regulators, and excluded: Asian Development Bank, World Bank (IBRD), IMF, European Commission,
Union of Arab Securities Authorities, National Association of Insurance Commissioners (US association).

## 4. How records were built

`scripts/regulator-directory/` holds the pipeline. It needs the raw pages (re-download them) and, outside the project, `npm i i18n-iso-countries`.

1. `parse.js <rawDir> candidates.json`: one candidate per (source, name, website).
2. `build.js candidates.json existing.json <out>`:
   * jurisdiction names to ISO 3166-1 codes (sub-national ones such as Ontario or DIFC keep their country and record the sub-jurisdiction);
   * one record per regulator: same country and same website, the same normalised name, one central bank per country, and name-only
     entries (Basel Consultative Group) joined to a same-country record when the names clearly match;
   * financial intelligence units are never merged with another body, even when they share the central bank's website;
   * known distinct bodies on one website stay separate (PRA and Bank of England, Prudential Authority and SARB);
   * categories come only from evidence: the source's role (IOSCO = securities, BCBS/EBA = banking supervision, BIS = central bank,
     Egmont = FIU) and clear words in the official name. Insurance and pension roles are recorded only when the name says so.
3. `check.sh`: an HTTP check of each website (run three times; a site counts as answering on any HTTP response, including 403 from bot protection).
4. `finalize.js`: writes `data/regulators/countries.json` and `regulators.json`.

### Hand-verified records

Some records were verified against the regulator's own website and edited directly in
`data/regulators/regulators.json` (source `official-website`, with the page title and mandate quoted in the note).
If the dataset is ever rebuilt with the scripts, carry these over:

* Nigeria, 2 December 2026: `nigeria`, `nigeria-nfiu`, `nigeria-sec` (official-website sources; NFIU name, https website and
  verification; SEC short name and aliases) and the additions `nigeria-ndic`, `nigeria-naicom`, `nigeria-pencom`.

### Status rules

| Field | Rule |
|---|---|
| `status` | `active` when at least one current authoritative source (IOSCO, BCBS, BIS, EBA, Egmont, or the existing configuration) lists it; `draft` when only the out-of-date Estonian/Swedish lists do |
| `verification_status` | `verified` when listed by a current source, the website answered with 2xx/3xx, and nothing is doubtful; otherwise `needs_review`, with the reason in `review_note` |
| `monitoring_status` | `ready` for the 16 production regulators; `not_configured` for everything else |

## 5. Importing

```bash
npm run build
npm run regulators:import -- --dry-run   # what would change
npm run regulators:import                # write; report in data/regulators/import-report.json
```

Idempotent and additive: it never deletes. On an existing regulator,
`updated_by` decides what it may change:

| `updated_by` | Importer behaviour |
|---|---|
| `migration` | Placeholder from migration 2: replaced completely |
| `import` | Identity fields refreshed; `status` and `monitoring_status` left alone |
| an email | A person edited it: only empty fields are filled |

## 6. API

All routes also need the web app's `x-api-token`. User routes need `x-session-token`; the tenant always comes from the session.

| Route | Who | Does |
|---|---|---|
| `GET /directory/regulators?q=&country=&category=&monitoringStatus=&subscribable=&page=&pageSize=` | Any signed-in user | Search active regulators (name, short name, initials, aliases, country, category words) |
| `GET /directory/regulators/:key` | Any signed-in user | One regulator (public fields) |
| `GET /directory/countries` | Any signed-in user | Countries with active regulators, with counts |
| `GET /me/subscriptions` | Tenant user | The tenant's subscriptions |
| `POST /me/subscriptions` `{ regulatorKey, entityName?, briefingLanguage? }` | Tenant admin | Subscribe; 422 unless active and monitoring-ready |
| `DELETE /me/subscriptions/:key` | Tenant admin | Unsubscribe |
| `POST /me/regulator-requests` `{ countryIso2, requestedName, requestedWebsite?, requestedCategory?, description?, regulatorKey? }` | Tenant admin | Request a missing regulator; 409 if already available or already requested by the tenant |
| `GET /me/regulator-requests`, `GET /me/regulator-requests/:id` | Tenant user | The tenant's own requests only (another tenant's request is 404) |
| `GET /admin/regulator-requests?status=`, `GET /admin/regulator-requests/:id` | Platform admin | All requests, with tenant and similar open requests |
| `POST /admin/regulator-requests/:id/investigate` `{ notes? }` | Platform admin | Mark as being investigated |
| `POST /admin/regulator-requests/:id/discover` | Platform admin | Assisted discovery (below) |
| `POST /admin/regulator-requests/:id/approve` `{ regulatorKey }` or `{ regulator: {...} }` | Platform admin | Link an existing regulator, or create it once (refused if it duplicates one). Resolves every open request for the same regulator |
| `POST /admin/regulator-requests/:id/reject` `{ reason }` | Platform admin | Reject; the reason is shown to the tenant |
| `POST /admin/regulator-requests/:id/mark-existing` `{ regulatorKey, notes? }` | Platform admin | Already in the directory |
| `GET /admin/directory/regulators`, `GET/PATCH /admin/directory/regulators/:key` | Platform admin | Full directory including drafts; edit status, monitoring status, verification, names, website |

## 7. Assisted discovery

`POST /admin/regulator-requests/:id/discover` collects evidence and stores it on the request (`discovery`); it never
approves, creates a regulator or configures monitoring:

* directory regulators in the same country with a similar name, short name or initials;
* the website the tenant gave: HTTP status, final address, title, RSS/Atom feeds and publication-like links.

Fetching a tenant-supplied URL is protected against server-side request forgery: only http(s), no credentials in the URL,
no internal host names, and every address (including after each redirect, checked at connection time) must be public.

External web search is not built in. To add it, choose a search API (for example Bing Web Search or Google Programmable
Search), put its key in an environment variable such as `REGULATOR_DISCOVERY_SEARCH_KEY`, and add the query
"<name> <country> official site" to `RegulatorDiscoveryService.discover`. Treat its results as suggestions for the admin only.

## 8. Tests

* `src/regulators/directory/directory.spec.ts`: name matching, search ranking, the dataset's own checks (no database).
* `src/regulators/requests/discovery.spec.ts`: SSRF protection and page analysis (no database).
* `src/regulators/regulator-access.spec.ts`: every route's authorization through the real guards (fake sessions, no database).
* `src/regulators/regulators.db.spec.ts`: import idempotency, preserved edits, search, subscriptions, the request workflow and
  tenant isolation. Needs `TEST_DATABASE_URL` pointing at a **separate, disposable database**: the tests truncate tables.
  A `schema=` or `search_path` option on the production URL is not isolation (the Prisma driver adapter ignores it), and
  `openTestDb()` refuses to run when the test URL names the same database as `DATABASE_URL`.

## 9. Known gaps

* Insurance and pension supervisors are under-represented (IAIS and IOPS lists unavailable); deposit insurers and
  microfinance supervisors are largely missing.
* Central banks are complete only where BIS, BCBS, the existing configuration or the Estonian/Swedish lists name them;
  many smaller jurisdictions have only their FIU (from Egmont) and securities regulator (from IOSCO).
* Payments and e-money regulators are not separated out: most are central banks.
* Functions reflect the sources, not a full legal analysis: an integrated supervisor such as Japan's FSA is recorded as banking and
  securities supervisor (from BCBS and IOSCO), not yet as insurance supervisor.
* Records marked `needs_review` must be checked by a person (see `review_note`).
