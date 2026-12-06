# Phase 9: In-app scheduler and retiring GitHub Actions

**Goal:** the platform runs its own regulators on schedule, retries failures and
alerts people, replacing one GitHub Actions workflow per regulator.

## What was built

`src/pipeline/scheduler.service.ts` (`SchedulerService`), using `@nestjs/schedule` 6.1 and `cron`.

| Behaviour | Detail |
|---|---|
| Off by default | Runs only when `SCHEDULER_ENABLED=true`. Turn it on in **one** process (the worker), not every API replica. The run lock also prevents overlaps if two instances run it. |
| What it runs | Monitors with `pipeline_mode = database`, a `schedule_cron`, and a regulator that isn't `inactive`. It uses `schedule_timezone`. Legacy and shadow regulators keep running from GitHub Actions. |
| Picks up changes | Reloads the job list every 10 minutes: new, changed and removed schedules. |
| Retries | A failed run is retried after 1, 5 and 15 minutes. If the previous run still holds the lock, the tick is skipped and not retried. An empty listing (`no-items`) is not retried. |
| Alerts | Emails `PLATFORM_ADMIN_EMAILS` after **3 failed runs in a row**, or **5 runs in a row with 0 items retrieved** (the site probably changed). At most once per 24 hours per regulator. Every alert is also written to the audit log as `monitor.alert`. |
| Delivery retries | Every 30 minutes, re-sends failed deliveries that are below `MAX_ATTEMPTS`. |
| Lock | `run_locks` lease (Phase 5), 30-minute TTL. A crashed run frees the lock by itself. |

**Version note:** `@nestjs/schedule` 12 is ESM-only and won't load in this CommonJS
build (Jest failed with "Must use import to load ES Module"). Version 6.1.3 supports
Nest 11 and is CommonJS, so 6.1.3 is installed.

## Tests

`src/pipeline/scheduler.spec.ts` (7 tests): off by default, the failure alert and
its cooldown, the empty-fetch alert, staying quiet when healthy, back-off then giving
up, no retry on a held lock, and success on a retry.

## Retiring a workflow (a person, per regulator)

See [CUTOVER_RUNBOOK.md](CUTOVER_RUNBOOK.md) step M4. In short: switch the regulator to
`database`, and in the same change disable `.github/workflows/<key>_monitor.yml`.
`cli.ts` prints a warning if the workflow still runs a regulator that is already on `database`.
