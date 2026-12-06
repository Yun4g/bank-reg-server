# Phase 8: Tenant-scoped access to runs and deliveries

**Goal:** a bank sees only its own deliveries and only runs of regulators it
subscribes to. Who triggered a run comes from the session, never from a header.

## What was built

| Endpoint | Access | Behaviour |
|---|---|---|
| `POST /monitor/:regulator/run` | signed in | Platform admins can run any regulator. A bank admin can run only a regulator the bank actively subscribes to, at most once per 15 minutes per bank (otherwise 429). Bank viewers get 403. The old `x-triggered-by` header is ignored. |
| `GET /runs`, `GET /runs/:id` | signed in | Banks see only runs of their subscribed regulators, stripped of titles, routing, error detail and other banks' triggers (`forTenant()`). Another regulator's run returns 404. |
| `GET /me/deliveries`, `GET /me/deliveries/:id` | tenant | Own deliveries only. Another bank's id returns 404. |
| `GET /me/publications?q=` | tenant | Archive of briefings sent to the bank, with search. |
| `GET /admin/deliveries` (`?dead=true`) | platform admin | All banks. Dead letters are failed deliveries at 5 attempts. |
| `POST /admin/deliveries/:id/retry` | platform admin | Forces a send. Never resends a sent delivery. Audited. |
| `GET /admin/metrics` | platform admin | Counts for runs, deliveries and failures. |
| `/regulators/*` status endpoints | platform admin | Report the pipeline mode and an in-progress flag from the lock. |

Files: `src/monitor/monitor.controller.ts`, `src/regulators/runs.controller.ts`,
`src/regulators/regulators.controller.ts`, `src/pipeline/deliveries.service.ts`,
`src/pipeline/deliveries.controller.ts`.

## Tests

`src/api.spec.ts` uses fake sessions (platform, bank-viewer, bank-admin) to check
each rule above, including 401 without a session and 403 for an unsubscribed regulator.
