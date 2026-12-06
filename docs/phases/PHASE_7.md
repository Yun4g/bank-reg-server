# Phase 7: Central Bank of Nigeria (and more regulators)

**Goal:** add regulators that no single bank owns, configured as data and run
only on the database pipeline. The Central Bank of Nigeria (key `nigeria`) comes first.

## Research (2026-12-06)

The circulars page `https://www.cbn.gov.ng/Documents/circulars.html` is an empty
Kendo grid filled by `GET https://www.cbn.gov.ng/api/GetAllCirculars`. That feed is
JSON, about 1.2 MB, and holds the full archive (2,631 circulars) newest first:

```json
{"refNo":"TED/FEM/FPC/PUB/001/006",
 "title":"Circular on the Categorisation of the Foreign Exchange Authorised Dealers' Ecosystem",
 "keywords":"Categorisation, Foreign Exchange, FX, ...",
 "link":"/Out/2026/CCD/FX DEALERS CATEGORISATION 02122026.pdf",
 "documentDate":"02/12/2026"}
```

Two things the existing JSON fetcher could not handle are now supported:

- **Links with spaces.** `linkTemplate: '{link}'` URL-quotes the path and keeps the slashes.
- **`dd/mm/yyyy` dates.** The new `dateFormat: 'dmy' | 'mdy'` option on a JSON source
  (`slashDate()` in `json.fetcher.ts`) handles them. Without the option, slash dates
  are left unparsed as before, so no existing regulator changes behaviour.

A live check against the real feed found 2,631 items, all dated, with correct PDF links.
On the first 150 titles the keyword rules gave 65 keep, 83 ambiguous (to the AI) and 2 drop.

## What was built

| File | Purpose |
|---|---|
| `src/config/platform-monitors.ts` | `PLATFORM_MONITORS.nigeria`: feed, keywords, flag, `silentFirstRun`, `daysLookback: 60` |
| `src/db/seed-platform-monitors.ts` | `npm run monitors:seed-platform [-- --dry-run]` |
| `json.fetcher.ts`, `regulator.types.ts`, `monitor-config.schema.ts` | `dateFormat` option |
| `json.fetcher.spec.ts` | dmy, mdy and invalid dates |

The seed script validates the config, imports it through `importMonitors`, and then:
- sets `pipeline_mode = database` (there is no legacy run for Nigeria),
- sets the schedule to weekdays 07:00 and 15:00 `Africa/Lagos`,
- sets the regulator's `monitoring_status = testing`, **never `ready`**. Banks can only
  subscribe to active, ready regulators, so nobody receives CBN briefings until a
  platform admin promotes it.

Keyword notes: procurement adverts are hard-excluded ("tender document", "tender
notice" and similar). A bare "tender" is deliberately not excluded, because CBN
publishes legal-tender circulars that matter.

## To go live (a person)

1. `npm run monitors:seed-platform -- --dry-run`, then without `--dry-run`.
2. `POST /admin/monitors/nigeria/dry-run` and read the classification.
3. Let the scheduler run it (Phase 9) for about a week. The first run is a silent baseline.
4. Set `monitoring_status = 'ready'` on the `nigeria` regulator. Banks can then subscribe.

## Follow-ups

Other Nigerian regulators can be added to `PLATFORM_MONITORS` the same way:
SEC Nigeria, NDIC, NAICOM, PenCom and the NFIU. Each needs its own source research first.
