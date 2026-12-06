# Phases 4–13: what was built

One file per phase. Each says what was built, where it lives, the decisions taken,
how it was tested, and what a person still has to do. Phase 10 (web app screens)
was out of scope for this backend work.

Status as of 2026-12-06. Nothing here has been committed, deployed or migrated
into the production database, and no real email was sent.

| Phase | Title | Code | Still to do (by a person) |
|---|---|---|---|
| [4](PHASE_4.md) | Monitoring configuration in the database | Done | Run DB tests, commit, `monitors:import` on prod |
| [5](PHASE_5.md) | Tenant-aware pipeline | Done | Apply migrations, M1–M5 cut-over ([runbook](CUTOVER_RUNBOOK.md)) |
| [6](PHASE_6.md) | Per-bank AI briefings and branding | Done | Optional: run `models:compare` and choose a model |
| [7](PHASE_7.md) | Central Bank of Nigeria | Done (testing) | Seed, watch real runs, mark `ready` |
| [8](PHASE_8.md) | Tenant-scoped runs and deliveries | Done | None |
| 9 ([doc](PHASE_9.md)) | In-app scheduler | Done | Enable on one worker, retire workflows per regulator |
| 10 | Web app screens | **Excluded** | Separate web app work |
| [11](PHASE_11.md) | Email delivery hardening | Done | Configure the Brevo webhook |
| [12](PHASE_12.md) | Security, compliance, operations | Done | Web app forwards `x-client-ip`; schedule the purge |
| [13](PHASE_13.md) | Pilot, migration, go-live | Docs done | Execute the runbook |

Reference documents written in Phase 13:

- [CUTOVER_RUNBOOK.md](CUTOVER_RUNBOOK.md): moving one regulator from GitHub Actions to the platform, and back.
- [OPERATIONS_RUNBOOK.md](OPERATIONS_RUNBOOK.md): day-to-day tasks, alerts and incidents.
- [../guides/ARCHITECTURE.md](../guides/ARCHITECTURE.md), [../guides/API_REFERENCE.md](../guides/API_REFERENCE.md),
  [../guides/ADMIN_GUIDE.md](../guides/ADMIN_GUIDE.md), [../guides/TENANT_GUIDE.md](../guides/TENANT_GUIDE.md).

## Verification at hand-over

| Check | Result |
|---|---|
| `tsc --noEmit -p tsconfig.spec.json` | clean |
| `eslint src` | clean |
| `jest` with the DB suites skipped | 14 suites, 175 tests pass; 6 DB suites (69 tests) skipped |
| DB suites (`*.db.spec.ts`) | **Not verified.** See below. |

The DB suites need `TEST_DATABASE_URL` pointing at a disposable database: they
truncate every table. During this work `.env` gained a `TEST_DATABASE_URL` for a
second Supabase project, separate from production. The suites ran against it
by accident (the test setup loads `.env`) and failed with Prisma request errors
before any assertions ran, most likely because that database has none of the
new migrations. They were not run again. Once you confirm that project is
throwaway, run `npx jest --runInBand src/**/*.db.spec.ts` and fix what fails.
`src/pipeline/pipeline.db.spec.ts` (Phase 5) has never passed yet. CI
(`.github/workflows/backend-ci.yml`) runs every suite against a throwaway
Postgres container.

## New migrations (not applied anywhere yet)

| Migration | Phase | Change |
|---|---|---|
| `20261206100000_phase5_tenant_pipeline` | 5 | `review` recipient type; `PipelineMode` enum; `regulator_monitors.pipeline_mode` (default `legacy`) |
| `20261206110000_phase6_ai_usage` | 6 | `ai_usage` table |
| `20261206120000_phase9_run_locks` | 9 | `run_locks` table |
| `20261206130000_phase11_recipient_health` | 11 | `subscription_recipients.invalid_at`, `invalid_reason` |

All four only add things. Existing rows keep working, and every regulator stays
on the `legacy` pipeline until someone switches it. The API applies them at
start-up (`MIGRATE_ON_START`), or you can run `npm run migrate`.
