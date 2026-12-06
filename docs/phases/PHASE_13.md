# Phase 13: Pilot, migration and go-live

This phase is mostly people's work. The backend parts are done, and the documents are below.

## Documents written

| Document | For |
|---|---|
| [CUTOVER_RUNBOOK.md](CUTOVER_RUNBOOK.md) | Moving each regulator from GitHub Actions to the platform (M1–M5), and rolling back |
| [OPERATIONS_RUNBOOK.md](OPERATIONS_RUNBOOK.md) | Alerts, failed deliveries, bounces, adding a regulator, onboarding a bank |
| [../guides/ARCHITECTURE.md](../guides/ARCHITECTURE.md) | How the system fits together |
| [../guides/API_REFERENCE.md](../guides/API_REFERENCE.md) | Every endpoint, by audience |
| [../guides/ADMIN_GUIDE.md](../guides/ADMIN_GUIDE.md) | Platform administrators |
| [../guides/TENANT_GUIDE.md](../guides/TENANT_GUIDE.md) | Bank administrators and viewers |

## Suggested pilot plan

1. **Week 0, preparation.** Apply the migrations, run the DB tests on a disposable
   database, run `monitors:import`, `seen:import` and `legacy-tenant:import` (M1, M2).
2. **Weeks 1–2, shadow.** Put 2–3 regulators on `shadow`. Compare `shadow-reports/` with
   what the legacy pipeline sent: the same items should be chosen.
3. **Week 3, first database regulator.** Choose a low-volume one. Switch it to `database`
   and disable its workflow (M3, M4). Run `TEST_MODE=true` with `TEST_RECIPIENT` for
   one or two runs first, then turn test mode off.
4. **Weeks 4–6.** Move the remaining regulators a few at a time.
   Onboard a second, pilot bank on a shared regulator.
5. **Go-live.** All regulators are on `database`, all workflows are disabled, and M5 cleanup is done.
   Nigeria (Phase 7) is promoted to `ready`.

## Go-live checklist

- [ ] The four new migrations are applied in production
- [ ] `TEST_DATABASE_URL` suites pass, and CI is green
- [ ] `SCHEDULER_ENABLED=true` on exactly one worker
- [ ] `BREVO_WEBHOOK_SECRET` is set and the Brevo webhook is configured
- [ ] `PLATFORM_ADMIN_EMAILS` reaches people who read alerts
- [ ] The web app forwards `x-client-ip`
- [ ] Retention purge is scheduled
- [ ] `TEST_MODE=false` in production
- [ ] Each legacy workflow is disabled when its regulator moves to `database`
