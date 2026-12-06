# Monitoring configuration (Phase 4)

How the platform reads each regulator's website now lives in the database, not in
`src/config/regulators.config.ts`. Platform admins can configure, test and switch on a
regulator without a code change or redeploy.

## 1. Where things are

| What | Table | Who sets it |
|---|---|---|
| Where and how to fetch: feeds, listing pages, patterns, JSON feeds, certificate, the names used in emails | `regulator_monitors.source` (JSON) | Platform admin |
| Run behaviour: look-back, scanned PDFs, bulk threshold, schedule, flag colours | `regulator_monitors` columns | Platform admin |
| Classification keywords | `keyword_rules` | Platform admin (global, regulator); bank admin (its own) |
| Whether banks can subscribe | `regulators.monitoring_status` | Platform admin |

The monitor (`MonitorService`), `GET /regulators`, `/runs` and `POST /monitor/:key/run` read through
`REGULATOR_CONFIG` (`src/monitoring/regulator-config.source.ts`):

* **with `DATABASE_URL`**: `regulator_monitors` + `keyword_rules`;
* **without** (local CLI only): the code file, with a warning in the log.

`regulators.config.ts` is now only the seed for the import below, and the reference the parity tests compare against.

## 2. Deploying this change

```bash
npm run build
npm run monitors:import -- --dry-run   # shows what would be created
npm run monitors:import                # writes the 16 production regulators
```

**Run the import once, right after deploying.** Until then `regulator_monitors` is empty and every run answers
"unknown regulator"; the server logs an error at start-up while the table is empty.

The import is idempotent. It also copies each regulator's schedule from `.github/workflows/<key>_monitor.yml`
into `schedule_cron` (UTC) for the in-app scheduler (Phase 9). A regulator an admin has edited (its monitor or its
own keyword rules; `regulator_monitors.updated_by` is then the admin's email) is never overwritten.

The imported regulators get `use_global_keywords = false`: their keyword lists were tuned against live data and a
new platform-wide keyword must not change them silently. New regulators default to `true`.

## 3. Keywords

Four kinds, applied in this order (unchanged from the original monitor):

1. `require`: the title must contain one, or the item is dropped (UK only today).
2. `hard_exclude`: dropped (procurement, vacancies, ...).
3. `instrument`: kept without asking the AI (circular, directive, ...).
4. `noise`: dropped (exchange rates, auction results, ...).
5. Anything left: the AI decides.

Rules come in three layers; each layer adds, then suppresses:

| Scope | Applies to | Example |
|---|---|---|
| `global` | Every regulator with `use_global_keywords` | noise: `scholarship` |
| `regulator` | One regulator | Ghana noise: `gold coin` |
| `tenant` | One bank: all its regulators, or one (`regulatorKey`) | Bank A suppresses noise `exchange rate` |

`match` is `contains` (anywhere in the title, as before) or `word` (whole words only). Imported keywords keep their
exact text: a trailing space such as `'act '` is a crude word end, so prefer `word` for new rules
(`'act '` still matches "imp**act** assessment"; `word` does not).

Bank rules are stored and shown now, but only take effect once classification is per subscription (Phase 5).
A bank cannot add `require` rules.

## 4. Admin tools (platform admins)

| Route | Does |
|---|---|
| `GET /admin/monitors` | Every configured regulator: source type, schedule, status, subscribers, rule count |
| `GET /admin/monitors/:key` | Full configuration, its own rules, and the effective keyword lists |
| `PUT /admin/monitors/:key` `{ source, settings? }` | Create or replace. `not_configured` becomes `configured` |
| `DELETE /admin/monitors/:key` | Remove; status back to `not_configured`. Refused while banks are subscribed |
| `POST /admin/monitors/:key/dry-run` `{ useAi?, aiLimit? }` | Fetch and classify now; sends nothing, saves nothing, records no run |
| `GET /admin/monitors/:key/keywords?tenantId=` | Effective keywords, optionally as one bank will see them |
| `GET/POST /admin/keyword-rules`, `PATCH/DELETE /admin/keyword-rules/:id` | Global, regulator and tenant keyword rules |
| `PATCH /admin/directory/regulators/:key` `{ monitoringStatus }` | Move through the lifecycle (below) |

Bank admins: `GET/POST /me/keyword-rules`, `DELETE /me/keyword-rules/:id` (their own rules only).

Every change is in the audit log (`monitor.*`, `keyword_rule.*`).

### Monitoring status lifecycle

```
not_configured --PUT config--> configured --admin--> testing --admin--> ready
                                     \_____________________________\--> failed
```

* Anything other than `not_configured` needs a configuration (422 otherwise).
* `ready` needs the regulator to be `active`. `ready` is what lets banks subscribe.
* Going back to `not_configured` is done by deleting the configuration.

### Onboarding a regulator (example: CBN)

1. `PUT /admin/monitors/nigeria` with the source (listing page, patterns, names) and settings (schedule).
2. `POST /admin/monitors/nigeria/dry-run`: read the items and their decisions; adjust patterns and keywords;
   repeat. Use `{ "useAi": true }` once the keywords look right, to see how the AI handles the rest.
3. `PATCH /admin/directory/regulators/nigeria { "monitoringStatus": "testing" }`, watch real runs for a while.
4. `PATCH ... { "monitoringStatus": "ready" }`: banks can now subscribe.

## 5. Tests

* `src/monitoring/monitoring.spec.ts` (no database): all 16 regulators round-trip code file → database form →
  config unchanged; keyword layering; whole-word matching; admin input validation.
* `src/monitor/monitor.service.spec.ts`: the dry run classifies like a live run and never sends, saves or records.
* `src/regulators/regulator-access.spec.ts`: admin tools are platform-admin only; bank keyword rules are per bank.
* `src/monitoring/monitoring.db.spec.ts` (needs `TEST_DATABASE_URL`, a disposable database): import idempotency,
  parity through the database for all 16, admin edits survive re-import, lifecycle rules, bank isolation.
