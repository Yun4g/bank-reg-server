# Platform administrator guide

You run the platform: regulators, monitors, banks, and keeping delivery healthy.
You sign in at the admin sign-in page with an address listed in `PLATFORM_ADMIN_EMAILS`.

## Your responsibilities

1. **Regulators.** The directory (`/admin/directory/regulators`) lists every regulator banks can
   search. A regulator is subscribable only when `status = active` **and** `monitoringStatus = ready`.
2. **Monitors.** How each regulator's website is read (`/admin/monitors`). Test every change
   with a dry run before relying on it. See `docs/MONITORING_CONFIG.md` for the fields.
3. **Keyword rules.** Global and per-regulator rules decide relevance for every bank. Prefer
   precise phrases. A broad exclusion such as "tender" can hide real directives ("legal tender").
4. **Banks.** Create tenants and their first admin. Banks manage everything else themselves.
5. **Regulator requests.** Banks ask for regulators that are missing. Investigate, then approve
   (which creates the regulator), reject, or mark as existing.
6. **Delivery health.** Read the alert emails. Check dead letters (`/admin/deliveries?dead=true`) weekly.
7. **Cost.** `/admin/ai-usage` monthly.

## Moving a regulator to the new pipeline

Follow `docs/phases/CUTOVER_RUNBOOK.md`: legacy, then shadow, then database, and disable its GitHub workflow in the same change.

## Safe testing

- A dry run never sends.
- `TEST_MODE=true` together with `TEST_RECIPIENT` redirects every briefing to one address.
- Never point `TEST_DATABASE_URL` at production. The integration tests erase every table.

## Everything you change is audited

`GET /admin/audit` shows each pipeline switch, retry, export, revalidation, purge and alert, with who did it.
