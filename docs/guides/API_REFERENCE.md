# API reference

Every request needs `x-api-token: <MONITOR_API_TOKEN>`, except routes marked
**public**. Requests from the web app should also send `x-client-ip: <user IP>`.
Bodies are JSON and validated: invalid input returns 400 with the reasons.
"Session" means the `rm_session` cookie.

## Sign-in (rate limited: 10/min per client)

| | Route | Notes |
|---|---|---|
| POST | `/auth/magic-link` `{email, kind: platform\|tenant}` | 202. Always succeeds, so it never reveals whether an address exists |
| POST | `/auth/verify` `{token}` | Sets the session cookie |
| GET | `/auth/session` | Who is signed in |
| POST | `/auth/logout` | Clears the cookie |
| POST | `/auth/invitations/preview` `{token}`, `/auth/invitations/accept` | Accepting an invitation signs the user in |

## Anyone signed in

| | Route |
|---|---|
| GET | `/health`, `/health/ready` (public) |
| POST | `/monitor/:regulator/run?wait=true\|false`. Platform admin: any regulator. Bank admin: subscribed regulators, once per 15 min (429). 6/min per client |
| GET | `/runs?regulator=&limit=`, `/runs/:id`. Banks see their subscribed regulators only, without other banks' detail |
| GET | `/directory/regulators?q=&country=`, `/directory/regulators/:key`, `/directory/countries` |

## Bank users (session with a tenant). Admin-only routes are marked (A)

| | Route |
|---|---|
| GET/PATCH | `/tenant/profile` (PATCH: A) |
| GET/PUT, POST | `/tenant/branding`, `/tenant/branding/logo` (A) |
| GET, POST | `/me/subscriptions` (POST: A). Only to `active` and `ready` regulators |
| GET, PATCH, DELETE | `/me/subscriptions/:key` (A to change) |
| GET, POST, PUT | `/me/subscriptions/:key/recipients` (A). `type`: `to`, `cc` or `review`. The view shows `invalidAt` and `invalidReason` |
| PATCH, DELETE | `/me/subscriptions/:key/recipients/:id` (A) |
| POST | `/me/recipients/:id/revalidate` (A). Re-enable a bounced address |
| GET, POST, DELETE | `/me/keyword-rules` (A to change). The bank's own rules |
| GET | `/me/deliveries?regulator=&status=&limit=`, `/me/deliveries/:id` |
| GET | `/me/publications?regulator=&q=&limit=`. Briefing archive |
| POST, GET | `/me/regulator-requests` (A). Ask for a new regulator |
| GET | `/me/export` (A). All of the bank's data as JSON |

## Platform admins

| | Route |
|---|---|
| GET, POST, PATCH | `/admin/tenants`, `/admin/tenants/:id` |
| PUT | `/admin/tenants/:id/regulators` |
| POST, PATCH, DELETE | `/admin/tenants/:id/users[/:userId]`, `POST .../invitation` (resend) |
| GET | `/admin/tenants/:id/export` |
| GET | `/admin/audit` |
| GET, PATCH | `/admin/directory/regulators[/:key]`. Including `status` and `monitoringStatus` |
| GET, POST | `/admin/regulator-requests[/:id]`, plus `/investigate`, `/discover`, `/approve`, `/reject`, `/mark-existing` |
| GET, PUT, DELETE | `/admin/monitors[/:key]` |
| POST | `/admin/monitors/:key/dry-run`. Fetch and classify, nothing sent |
| GET | `/admin/monitors/:key/keywords` |
| PUT | `/admin/monitors/:key/pipeline` `{mode: legacy\|shadow\|database}` |
| GET, POST, PATCH, DELETE | `/admin/keyword-rules[/:id]` |
| GET | `/regulators`, `/regulators/:key`, `/regulators/:key/status` |
| GET | `/admin/deliveries?tenantId=&status=&dead=true&limit=` |
| POST | `/admin/deliveries/:id/retry`. Never resends a sent delivery |
| POST | `/admin/recipients/:id/revalidate` |
| GET | `/admin/ai-usage?days=30`, `/admin/metrics` |

## Webhooks

| | Route |
|---|---|
| POST | `/webhooks/brevo` (**public**; header `Authorization: Bearer <BREVO_WEBHOOK_TOKEN>`). 503 if not configured, 401 if the secret is wrong |

## Errors

400 invalid input · 401 no or expired session, or bad token · 403 not allowed ·
404 not found (also returned for another bank's data, so its existence isn't revealed) ·
409 a run is already in progress · 429 rate limit or run window · 503 not configured.
