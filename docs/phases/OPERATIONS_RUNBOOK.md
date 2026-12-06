# Operations runbook

All `/admin/*` calls need a platform-admin session (cookie `rm_session`) and the
`x-api-token` header. Platform admins are the addresses in `PLATFORM_ADMIN_EMAILS`.

## Processes

| Process | Settings |
|---|---|
| API replicas | `SCHEDULER_ENABLED=false` |
| Worker (exactly one) | `SCHEDULER_ENABLED=true`. Runs scheduled regulators, retries deliveries, sends alerts |
| Monthly job | `npm run retention:purge -- --apply` |

Health: `GET /health` (process is up) and `GET /health/ready` (database reachable).

## Alert: "<key>: needs attention"

**Three runs in a row failed.** Look at the error in the email and in `GET /runs?regulator=<key>`.
- Network or TLS errors: check the site in a browser. For certificate-chain problems, see `caBundle` in `docs/MONITORING_CONFIG.md`.
- Database unreachable: start-up retries 3 times. Check Supabase status and the pooler.

**Five runs in a row retrieved nothing.** The site layout or feed probably changed.
1. `POST /admin/monitors/<key>/dry-run` shows what the fetcher sees now.
2. Fix the source (`PUT /admin/monitors/<key>`) and dry-run again. No deploy is needed.

Alerts repeat at most once a day per regulator, and each is in `GET /admin/audit` as `monitor.alert`.

## A bank didn't get a briefing

1. `GET /admin/deliveries?tenantId=<id>` gives the status, attempts and error.
2. `failed` below 5 attempts: the worker retries it every 30 minutes.
3. Dead letter (`?dead=true`): fix the cause, then `POST /admin/deliveries/:id/retry`.
4. No delivery at all: look at the bank's decisions. The item may be `tenant_excluded` by
   the bank's own rules, `not_relevant`, from before the subscription's `activeFrom`, or the
   subscription may be paused.
5. A recipient may be marked invalid (bounce). See below.

## Bounces

Brevo reports hard bounces, blocks, spam complaints and unsubscribes to `POST /webhooks/brevo`.
The address is skipped from then on, and the bank's admins are emailed. After the
address is fixed: `POST /admin/recipients/:id/revalidate`. A bank admin can do this
for their own recipients with `/me/recipients/:id/revalidate`.

## Adding a regulator

1. Research its publication source (feed, JSON API or listing page).
2. `PUT /admin/monitors/<key>` with the source and keywords (`docs/MONITORING_CONFIG.md`), or add it to
   `src/config/platform-monitors.ts` and run `npm run monitors:seed-platform`.
3. Dry-run until the classification looks right.
4. Set `pipeline` to `database` and add a `schedule_cron`. The first run is a silent baseline.
5. After about a week of healthy runs, set the regulator's `monitoring_status` to `ready`
   (`PATCH /admin/directory/regulators/<key>`). Banks can then subscribe.

## Onboarding a bank

1. `POST /admin/tenants`, then `POST /admin/tenants/:id/users` with role `admin`. They receive an invitation.
2. The bank admin sets branding (`/tenant/branding`), profile and subscriptions with recipients (`/me/subscriptions`).
3. Optional: the bank's own keyword rules (`/me/keyword-rules`).

## Cost

`GET /admin/ai-usage?days=30` gives tokens by bank, purpose and model. Shared work
(relevance, the shared analysis) is not tied to a bank. To compare models before
changing `CLAUDE_MODEL`, use `npm run models:compare` (costs API money).

## Data requests

- A bank's full data: `GET /admin/tenants/:id/export`, or the bank admin's `GET /me/export`.
- Retention: `npm run retention:purge` (dry run) shows what would be removed.

## Incidents

- **Wrong email sent:** set `TEST_MODE=true` with `TEST_RECIPIENT` on the worker to stop real
  sends at once, or switch the regulator's pipeline back to `legacy` (that does nothing if its workflow is disabled).
- **Stuck run:** the run lock expires after 30 minutes. `GET /regulators/<key>/status` shows `inProgress`.
