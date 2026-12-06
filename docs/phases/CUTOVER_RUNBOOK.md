# Cut-over runbook: GitHub Actions to the platform pipeline

Each regulator moves on its own. At every step the previous state is one command away.
Steps M1–M2 are done once. M3–M4 are repeated per regulator. M5 is done once at the end.

**Before starting:**
- The four Phase 5–11 migrations are applied (the API applies them at start-up, or run `npm run migrate`).
- `npm run monitors:import` has run, so every legacy regulator has a `regulator_monitors` row.
- Build first (`npm run build`); the `npm run x` scripts below use `dist/`. Each has a `:dev` variant that uses ts-node.
- Every script supports `--dry-run`. Always run that first and read the output.

## M1: import the seen lists

The legacy pipeline remembers what it saw in `seen_<key>.json`. GitHub Actions
keeps the newest copy in its cache, not in the repository.

1. For each regulator, download the newest `seen-<key>-...` cache from the workflow's
   latest successful run (Actions, then the run, then Artifacts/Caches) into one folder.
2. `npm run seen:import -- --dir=<folder> --dry-run`, check the counts, then run it without `--dry-run`.

Every id becomes a `baseline` publication, so the database pipeline never treats
history as new. It is safe to run again: existing ids are skipped.

## M2: create tenant #1 from today's configuration

```
npm run legacy-tenant:import -- --slug=<slug> --name="<Bank name>" [--legal-name=...] [--hq=NG] \
  [--admin=<first admin email>] [--primary=#RRGGBB] [--footer="..."] --dry-run
```

This creates one subscription per legacy regulator (entity = the subsidiary) with
recipients from `SUBSIDIARY_MAILBOXES` (to; `GROUP_RECIPIENTS` if none), `GROUP_CC`
(cc) and `GROUP_REVIEW_RECIPIENTS` (review). It needs those env vars as they are in
production. A subscription without a `to` address is created **paused**. Every
subscription starts now, so nothing already sent is sent again. Check the
printed table, then run without `--dry-run`. The admin, if given, is invited and must accept by email.

## M3: shadow one regulator

```
PUT /admin/monitors/<key>/pipeline   {"mode":"shadow"}
```

The legacy pipeline keeps sending. After each run the new pipeline records what it
*would* have done and writes `shadow-reports/<key>/<timestamp>.json`. Watch a few runs:

- Its relevant items match what legacy sent.
- No `tenant_excluded` decisions you didn't expect.
- No errors in the report.

Shadow writes decisions only. It creates no deliveries and sends nothing.

## M4: switch to the database pipeline and retire the workflow

Do both together, so the regulator is never run by both or by neither:

1. `PUT /admin/monitors/<key>/pipeline {"mode":"database"}`
2. Disable `.github/workflows/<key>_monitor.yml`: comment out the `schedule:` trigger, or
   disable the workflow in the GitHub UI, and commit.
3. Check that `SCHEDULER_ENABLED=true` on the worker and that the monitor has a `schedule_cron`.
   Within 10 minutes the worker log shows `Scheduled <key>: ...`.
4. Optional, for safety: set `TEST_MODE=true` with `TEST_RECIPIENT` for the first run or two.
   Every briefing then goes to that address, and the real recipients appear in the subject.
5. Watch the first scheduled run: `GET /runs?regulator=<key>`, `GET /admin/deliveries`.

If the workflow still runs (step 2 was missed), `cli.ts` prints a warning that the
regulator is on the database pipeline. The run lock stops two runs at the same time.
Publications are de-duplicated, so the worst case is one legacy email.

### Rollback

`PUT /admin/monitors/<key>/pipeline {"mode":"legacy"}` and re-enable the workflow.
Items the database pipeline already handled are in `publications` but **not** in
the legacy `seen_<key>.json`, so legacy may resend them once. To avoid that,
before re-enabling, add their `external_id`s to the cached seen file:

```sql
select external_id from publications where regulator_key = '<key>' and first_seen_at > '<switch time>';
```

## M5: clean-up, once every regulator is on `database`

- Delete `legacyBriefingContext`, `SUBSIDIARY_MAILBOXES` and `GROUP_*` handling
  from `app.config.ts`, the legacy `MonitorService` send path, `mailer.service.ts`,
  `state.service.ts` and the `legacy` and `shadow` modes.
- Delete the `.github/workflows/*_monitor.yml` files and the `seen_*.json` caches.
- Remove `LEGACY_AI_*`, `GROUP_*`, `SUBSIDIARY_ROUTING` and `POWER_AUTOMATE_URL` (if Brevo is used) from the environment.
