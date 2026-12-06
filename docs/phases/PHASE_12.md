# Phase 12: Security, compliance and operations

## Rate limiting (`src/security/rate-limit.ts`, `@nestjs/throttler` 6.8)

| Scope | Default per client per minute | Env |
|---|---|---|
| Every route | 300 | `RATE_LIMIT_PER_MINUTE` |
| `/auth/*`, `/auth/invitations/*` | 10 | `AUTH_RATE_LIMIT_PER_MINUTE` |
| `POST /monitor/:key/run` | 6 (banks are also limited to once per 15 min per regulator) | `RUN_RATE_LIMIT_PER_MINUTE` |

The web app calls the API from its server, so every request would otherwise
share one IP. The web app must therefore forward the end user's IP in
**`x-client-ip`**. That header is trusted **only** on requests that also carry
the valid `x-api-token`, so nobody else can use it to dodge the limit. Other
requests are keyed on the connection IP. `RATE_LIMIT_DISABLED=true` turns limiting
off, for load tests only. Over the limit, the API returns 429.

Tests in `api.spec.ts`: the third request from one user returns 429, and a different user is unaffected.

## Structured logs

`LOG_FORMAT=json` makes the console logger print one JSON object per line
(Nest 11's built-in `json` option) for log collectors. The log file keeps its text format.

## Retention purge (`src/db/purge-retention.ts`)

`npm run retention:purge` is a **dry run** that prints counts. Add `-- --apply` to delete.

| Data | Default | Env |
|---|---|---|
| Runs | 730 days | `RETENTION_RUNS_DAYS` |
| AI usage | 400 days | `RETENTION_AI_USAGE_DAYS` |
| Audit log | 2555 days (7 years) | `RETENTION_AUDIT_DAYS` |
| Used sign-in tokens | once expired | n/a |
| Delivery recipient lists (blanked, not deleted) | keep (0) | `RETENTION_DELIVERY_RECIPIENTS_DAYS` |

The purge never deletes publications (re-runs depend on them), deliveries and
decisions (each bank's archive), tenants, users or subscriptions. Every applied
purge writes a `retention.purge` audit entry. `0` means keep forever.

## Tenant data export (`src/tenants/tenant-export.ts`)

- `GET /me/export` (bank admin) and `GET /admin/tenants/:id/export` (platform admin).
- One JSON document (`exportVersion: 1`) containing the tenant, branding, users,
  subscriptions with recipients, keyword rules, deliveries, decisions (with the
  publication title, link and analysis), AI usage, audit log and regulator requests.
  Only that bank's rows. Each export is audited.

## CI (`.github/workflows/backend-ci.yml`)

Runs on pushes to `main` and on pull requests: `npm ci`, typecheck, lint, then
Jest. DB suites run against a **throwaway Postgres 16 service container**, with
`TEST_MODE=true` and the scheduler off. CI has no secrets and sends no email.

## Still to do (a person)

- Web app: send `x-client-ip` on every API call.
- Schedule `npm run retention:purge -- --apply` monthly on the worker. A cron job or the host's scheduler is enough.
- Decide whether the retention defaults match your bank clients' contracts.
