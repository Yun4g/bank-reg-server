# Phase 4: Monitoring configuration in the database

**Goal:** the monitor reads regulators and keywords from the database instead of
`src/config/regulators.config.ts`, so a regulator can be configured and tested
without a code change.

## What exists

The code was written before this session. This session only finished and checked it.

| Piece | File |
|---|---|
| Monitor settings (source, filters, schedule) per regulator | `regulator_monitors` table; `src/monitoring/monitor-config.schema.ts` validates it |
| Keyword rules in three layers: global, regulator, tenant | `keyword_rules`; `src/monitoring/keyword-resolver.ts` |
| Reading a `RegulatorConfig` from the DB | `src/monitoring/regulator-config.source.ts` (`DbRegulatorConfigSource`) |
| Code file to DB seed (idempotent, never overwrites an admin's edit) | `src/db/import-monitors.ts`, `npm run monitors:import` |
| Admin API | `src/monitoring/monitoring-admin.controller.ts` |
| Reference | `docs/MONITORING_CONFIG.md` |

Admin endpoints (all need a platform-admin session):

- `GET /admin/monitors`, `GET /admin/monitors/:key`, `PUT /admin/monitors/:key`, `DELETE /admin/monitors/:key`
- `POST /admin/monitors/:key/dry-run` fetches and classifies, and sends nothing.
- `GET /admin/monitors/:key/keywords` returns the resolved keyword layers.
- `/admin/keyword-rules` (global and regulator rules) and `/me/keyword-rules` (a bank's own rules)

## Changes this session

- `src/db/migrate-runner.ts`: migrations retry after 2, 5 and 10 seconds when the
  database can't be reached (P1001 / DatabaseNotReachable). This fixed start-up
  failures caused by brief network drops to the Supabase pooler.
- `monitoring-admin.controller.ts`: removed a leftover `@Public()` import after
  the temporary guard bypass used for testing was reverted.
- JSON sources gained `dateFormat: 'dmy' | 'mdy'` (see Phase 7). Schema and type were updated together.

## Still to do (a person)

1. Run `monitoring.db.spec.ts` against a disposable database.
2. Commit.
3. `npm run monitors:import -- --dry-run`, check the output, then `npm run monitors:import` on production.
4. Sign in as a platform admin and check that `GET /admin/monitors` lists all 16, and that a dry run works.
