import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { authConfig } from '../auth/auth.config';
import { EmailService } from '../common/email-service';
import { errMsg, escapeHtml } from '../common/text.utils';
import { DB, Db } from '../db/database';
import { DeliveryService } from './delivery.service';
import { PipelineService } from './pipeline.service';

/** Waits before re-trying a failed scheduled run (Phase 9). */
export const RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];
/** Alert after this many failed runs in a row... */
export const FAILURE_ALERT_AFTER = 3;
/** ...or this many successful runs in a row that retrieved nothing (the site may have changed). */
export const ZERO_ITEMS_ALERT_AFTER = 5;
/** Never alert about the same regulator more than once in this window. */
export const ALERT_COOLDOWN_MS = 24 * 3_600_000;
/** How often the job list is reloaded from regulator_monitors, and failed deliveries retried. */
const RECONCILE_MS = 10 * 60_000;
const DELIVERY_RETRY_MS = 30 * 60_000;

const PREFIX = 'monitor:';

export function schedulerEnabled(env = process.env): boolean {
  return env.SCHEDULER_ENABLED === 'true';
}

/**
 * The in-app scheduler (Phase 9). Replaces one GitHub Actions workflow per
 * regulator for regulators on the database pipeline. Off unless
 * SCHEDULER_ENABLED=true, so only one instance (the worker) runs it.
 *
 *  - One cron job per database-mode monitor, from schedule_cron / schedule_timezone.
 *  - Monitors whose regulator is inactive are skipped; the list is reloaded every 10 minutes.
 *  - A failed run is retried after 1, 5 and 15 minutes.
 *  - Platform admins are emailed after repeated failures or repeated empty fetches.
 *  - Failed deliveries are re-sent every 30 minutes (up to MAX_ATTEMPTS).
 *
 * Legacy and shadow regulators keep running from GitHub Actions until cut-over.
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Scheduler');
  private readonly crons = new Map<string, string>();
  private readonly lastAlert = new Map<string, number>();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly pipeline: PipelineService,
    private readonly deliveries: DeliveryService,
    private readonly registry: SchedulerRegistry,
    @Optional() private readonly email?: EmailService,
  ) {}

  async onApplicationBootstrap() {
    if (!schedulerEnabled()) {
      this.log.log('SCHEDULER_ENABLED is not true: no scheduled runs in this process.');
      return;
    }
    await this.reconcile();
    this.every(RECONCILE_MS, () => this.reconcile());
    this.every(DELIVERY_RETRY_MS, () => this.retryDeliveries());
  }

  onApplicationShutdown() {
    for (const t of this.timers) clearInterval(t);
    for (const key of [...this.crons.keys()]) this.remove(key);
  }

  private every(ms: number, fn: () => Promise<unknown>) {
    const t = setInterval(() => void fn().catch((e) => this.log.error(errMsg(e))), ms);
    t.unref?.();
    this.timers.add(t);
  }

  /** Adds, updates and removes cron jobs to match the database. Returns the active keys. */
  async reconcile(): Promise<string[]> {
    const rows = await this.db.regulatorMonitor.findMany({
      where: { pipelineMode: 'database', scheduleCron: { not: null }, regulator: { status: { not: 'inactive' } } },
      select: { regulatorKey: true, scheduleCron: true, scheduleTimezone: true },
    });
    const wanted = new Map(rows.map((r) => [r.regulatorKey, `${r.scheduleCron}|${r.scheduleTimezone}`]));
    for (const key of [...this.crons.keys()]) if (wanted.get(key) !== this.crons.get(key)) this.remove(key);
    for (const r of rows) {
      if (this.crons.has(r.regulatorKey)) continue;
      try {
        const job = CronJob.from({
          cronTime: r.scheduleCron!,
          timeZone: r.scheduleTimezone || 'UTC',
          onTick: () => void this.tick(r.regulatorKey),
          start: true,
        });
        this.registry.addCronJob(PREFIX + r.regulatorKey, job);
        this.crons.set(r.regulatorKey, wanted.get(r.regulatorKey)!);
        this.log.log(`Scheduled ${r.regulatorKey}: ${r.scheduleCron} (${r.scheduleTimezone})`);
      } catch (e) {
        this.log.error(`Bad schedule for ${r.regulatorKey} ('${r.scheduleCron}'): ${errMsg(e)}`);
      }
    }
    return [...this.crons.keys()];
  }

  private remove(key: string) {
    try {
      this.registry.deleteCronJob(PREFIX + key);
    } catch {
      /* already gone */
    }
    this.crons.delete(key);
  }

  /** One scheduled run, with retries. Never throws. */
  async tick(key: string, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        // 'no-items' is not retried: the site answered, it just listed nothing (checkHealth watches for that).
        await this.pipeline.run(key, { trigger: 'schedule', triggeredBy: 'scheduler' });
        break;
      } catch (e) {
        const msg = errMsg(e);
        if (/already in progress/.test(msg)) {
          this.log.log(`${key}: previous run still in progress; skipping this tick.`);
          return;
        }
        if (attempt >= RETRY_BACKOFF_MS.length) {
          this.log.error(`${key}: run failed after ${attempt + 1} attempts: ${msg}`);
          break;
        }
        this.log.warn(`${key}: run failed (${msg}); retrying in ${RETRY_BACKOFF_MS[attempt] / 1000}s.`);
        await sleep(RETRY_BACKOFF_MS[attempt]);
      }
    }
    await this.checkHealth(key).catch((e) => this.log.error(`${key}: health check failed: ${errMsg(e)}`));
  }

  /** Looks at the latest runs and emails platform admins when a regulator needs attention. */
  async checkHealth(key: string, now = Date.now()): Promise<string | null> {
    const runs = await this.db.run.findMany({
      where: { regulator: key },
      orderBy: { startedAt: 'desc' },
      take: Math.max(FAILURE_ALERT_AFTER, ZERO_ITEMS_ALERT_AFTER),
      select: { status: true, retrieved: true, error: true, outcome: true, startedAt: true },
    });
    const failedStreak = runs.slice(0, FAILURE_ALERT_AFTER);
    const emptyStreak = runs.slice(0, ZERO_ITEMS_ALERT_AFTER);
    let problem: string | null = null;
    if (failedStreak.length === FAILURE_ALERT_AFTER && failedStreak.every((r) => r.status === 'failed')) {
      problem = `${FAILURE_ALERT_AFTER} runs in a row failed. Latest error: ${failedStreak[0].error ?? failedStreak[0].outcome}`;
    } else if (emptyStreak.length === ZERO_ITEMS_ALERT_AFTER && emptyStreak.every((r) => r.retrieved === 0)) {
      problem = `${ZERO_ITEMS_ALERT_AFTER} runs in a row retrieved no items. The website or feed may have changed.`;
    }
    if (!problem) return null;
    const last = this.lastAlert.get(key) ?? 0;
    if (now - last < ALERT_COOLDOWN_MS) return problem;
    this.lastAlert.set(key, now);
    await this.alert(key, problem);
    return problem;
  }

  private async alert(key: string, problem: string) {
    const to = authConfig().platformAdmins;
    this.log.error(`ALERT ${key}: ${problem}`);
    await this.db.auditLog.create({ data: { actor: 'scheduler', action: 'monitor.alert', details: { key, problem } } });
    if (!to.length || !this.email) return;
    try {
      await this.email.sendMessage({
        to,
        subject: `[Monitor alert] ${key}: needs attention`,
        html: `<p>The monitor for <b>${escapeHtml(key)}</b> needs attention.</p><p>${escapeHtml(problem)}</p><p>Check GET /admin/monitors/${escapeHtml(key)} and the latest runs.</p>`,
        tags: ['monitor-alert'],
      });
    } catch (e) {
      this.log.error(`Could not email the alert for ${key}: ${errMsg(e)}`);
    }
  }

  private async retryDeliveries() {
    const s = await this.deliveries.send({});
    if (s.sent || s.failed) this.log.log(`Delivery retry: ${s.sent} sent, ${s.failed} failed.`);
  }
}
