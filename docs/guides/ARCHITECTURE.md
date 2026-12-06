# Architecture

A NestJS 11 API on PostgreSQL (Prisma 7 with the `pg` adapter). It watches
regulators' websites and emails each subscribing bank a briefing about new
regulatory publications.

```
             regulator websites (RSS, JSON feeds, listing pages)
                               |
            +------------------v------------------+
            | Stage A: ProcessingService          |   once per regulator
            | fetch -> de-dup -> filters          |   (publications table)
            | -> keywords -> AI relevance         |
            | -> AI analysis (shared, neutral)    |
            +------------------+------------------+
                               |
        +----------------------+----------------------+
        |                      |                      |
+-------v-------+      +-------v-------+      +-------v-------+
| Stage B: Bank |      | Stage B: Bank |      |      ...      |  per subscription
| own rules     |      | own rules     |      |               |  (subscription_publications,
| tailoring     |      | tailoring     |      |               |   deliveries)
| branding      |      | branding      |      |               |
+-------+-------+      +-------+-------+      +---------------+
        |                      |
   Brevo / Power Automate  ->  each bank's recipients
```

## Data

| Area | Tables |
|---|---|
| Catalogue (platform) | `countries`, `regulators`, `regulator_monitors`, `keyword_rules` (global and regulator) |
| Tenants | `tenants`, `tenant_branding`, `tenant_users`, `subscriptions`, `subscription_recipients`, `keyword_rules` (tenant) |
| Processing | `runs`, `publications`, `run_locks`, `ai_usage` |
| Delivery | `deliveries`, `subscription_publications` |
| Security | `audit_log`, `consumed_tokens` |

A publication is unique per `(regulator, external_id)`. That is how a re-run
knows what it has already seen. A delivery is one email to one subscription. Its
`attempts` counter is claimed optimistically, so two processes never send the same delivery.

## Requests

1. `ApiTokenGuard` (global): every route except `@Public()` routes needs `x-api-token` (the web app's token).
2. `ClientThrottlerGuard` (global): rate limits, keyed on `x-client-ip` when the token is valid.
3. `SessionGuard` (`@RequireSession(...)`): the `rm_session` JWT cookie from a magic link.
   The access levels are `signed-in`, `tenant`, `tenant-admin` and `platform-admin`. The bank is
   always taken from the session, never from the request.

## Modules

| Module | Holds |
|---|---|
| `auth` | Magic links, invitations, sessions |
| `tenants` | Tenants, users, branding, profile, export |
| `regulators` | Directory, regulator requests, run history, status |
| `subscriptions` | A bank's subscriptions and recipients |
| `monitoring` | Monitor configuration and keyword rules in the DB |
| `monitor` | Fetchers, classifier, content/PDF extraction, AI, the legacy pipeline |
| `pipeline` | Processing, delivery, decisions, lock, scheduler, webhook, delivery queries |

## Running

- API: `npm run build && npm start`. It migrates at start-up unless `MIGRATE_ON_START=false`.
- Worker: the same build with `SCHEDULER_ENABLED=true`.
- CLI (legacy GitHub Actions): `npm run monitor -- <key>`.
- See `.env.example` for every setting.
