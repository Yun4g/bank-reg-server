# Phase 11: Email delivery hardening

**Goal:** stop sending to dead addresses, tell the bank, and make failed sends visible and recoverable.

## What was built

**Recipient health** (migration `phase11_recipient_health`): `subscription_recipients`
gained `invalid_at` and `invalid_reason`. `routeRecipients()` skips invalid
recipients at send time.

**Brevo webhook** in `src/pipeline/recipient-health.ts`:

- `POST /webhooks/brevo`. It is public (no API token), because Brevo calls it, and it is authenticated by a shared secret:
  header `x-webhook-secret: <BREVO_WEBHOOK_SECRET>`, or `?token=<secret>` when a header
  can't be set. The comparison is constant-time. With no secret configured it answers **503**, never accept.
- Events that invalidate an address: `hard_bounce`, `invalid_email`, `blocked`, `spam`,
  `unsubscribed`. Soft bounces and every other event are ignored. A batch (array) is accepted.
- The address is marked invalid on every subscription, in every bank, that uses it.
  Each affected bank's active admins get one email naming only their own
  subscriptions, and an audit entry is written per bank. A repeat event changes nothing and sends nothing.

**Re-enabling a fixed address:**
- `POST /me/recipients/:id/revalidate` (bank admin, own recipients only: another bank's id returns 404)
- `POST /admin/recipients/:id/revalidate` (platform admin)

The recipient view (`GET /me/subscriptions...`) now shows `invalidAt` and `invalidReason`.

**Failed sends** (Phase 5 and 9): up to 5 attempts, retried every 30 minutes by
the scheduler. After that a delivery is a dead letter (`GET /admin/deliveries?dead=true`),
and a platform admin can force it with `POST /admin/deliveries/:id/retry`. A sent delivery is never sent again.

## Tests

`src/pipeline/recipient-health.spec.ts`: secret checks, cross-bank invalidation
with per-bank notices, idempotence, soft bounces ignored, a wrong or missing secret refused.

## To configure (a person)

1. Set `BREVO_WEBHOOK_SECRET` to a long random value.
2. In Brevo, go to Transactional, then Settings, then Webhook. Set the URL to `https://<api>/webhooks/brevo`, add the
   header (or `?token=`), and choose the events listed above.
3. Bounces of mail sent through the **Power Automate** channel are not reported to
   this webhook. Use the Brevo channel to get recipient health.
