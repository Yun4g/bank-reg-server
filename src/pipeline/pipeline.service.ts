import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { appConfig } from '../config/app.config';
import { DB, Db } from '../db/database';
import { countsFrom, RUN_HISTORY, RunHistoryStore, RunRecord, statusFor } from '../history/run-record';
import { RunResult } from '../monitor/item.types';
import { MonitorService } from '../monitor/monitor.service';
import { REGULATOR_CONFIG, RegulatorConfigSource } from '../monitoring/regulator-config.source';
import { DeliveryService, PlannedDelivery } from './delivery.service';
import { ProcessingService, ProcessResult } from './processing.service';
import { RunLockService } from './run-lock.service';

export type PipelineMode = 'legacy' | 'shadow' | 'database';

export interface RunOptions {
  triggeredBy?: string;
  runId?: string;
  trigger?: 'schedule' | 'manual' | 'cli';
  triggeredByTenantId?: string | null;
}

/** What POST /monitor/:key/run returns. The legacy fields stay so existing callers keep working. */
export interface PipelineRunResult extends RunResult {
  pipeline: PipelineMode;
  deliveriesCount: number;
  deliveries: Array<Pick<PlannedDelivery, 'tenantName' | 'entityName' | 'reviewMode' | 'titles'> & { status: string }>;
}

/**
 * Entry point for every run (API, CLI, scheduler). Chooses the pipeline from
 * regulator_monitors.pipeline_mode and holds the regulator's run lock:
 *
 *   legacy    the single-bank MonitorService (seen_<key>.json, env-var recipients)
 *   shadow    legacy sends; the database path records publications and decisions,
 *             sends nothing, and writes a comparison report (cut-over step M3)
 *   database  Stage A (ProcessingService) then Stage B (DeliveryService)
 */
@Injectable()
export class PipelineService {
  private readonly log = new Logger('Pipeline');

  constructor(
    @Inject(DB) private readonly db: Db | null,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
    @Inject(RUN_HISTORY) private readonly history: RunHistoryStore,
    private readonly legacy: MonitorService,
    private readonly processing: ProcessingService,
    private readonly deliveries: DeliveryService,
    private readonly locks: RunLockService,
  ) {}

  async modeOf(key: string): Promise<PipelineMode> {
    if (!this.db) return 'legacy';
    const row = await this.db.regulatorMonitor.findUnique({ where: { regulatorKey: key }, select: { pipelineMode: true } });
    return row?.pipelineMode ?? 'legacy';
  }

  isRunning(key: string): Promise<boolean> {
    return this.locks.isLocked(key);
  }

  async run(rawKey: string, opts: RunOptions = {}): Promise<PipelineRunResult> {
    const key = (rawKey ?? '').trim().toLowerCase();
    const reg = await this.configs.get(key);
    if (!reg) throw new NotFoundException(`Unknown regulator '${key}'`);
    const release = await this.locks.acquire(key);
    if (!release) throw new ConflictException(`A run for '${key}' is already in progress`);
    const runId = opts.runId ?? randomUUID();
    try {
      const mode = await this.modeOf(key);
      if (mode === 'database') return await this.runDatabase(key, runId, opts);

      const legacy = await this.legacy.run(key, { ...opts, runId, pipeline: mode === 'shadow' ? 'shadow' : 'legacy' });
      const result: PipelineRunResult = { ...legacy, pipeline: mode, deliveriesCount: 0, deliveries: [] };
      if (mode === 'shadow') await this.shadow(key, legacy);
      return result;
    } finally {
      await release();
    }
  }

  private async runDatabase(key: string, runId: string, opts: RunOptions): Promise<PipelineRunResult> {
    const reg = (await this.configs.get(key))!;
    const startedAt = new Date();
    let processed: ProcessResult | null = null;
    let planned: PlannedDelivery[] = [];
    try {
      processed = await this.processing.process(key, reg);
      if (processed.status !== 'no-items') {
        planned = await this.deliveries.plan(key, reg, { runBulk: processed.bulk, shadow: false });
        await this.deliveries.send({ regulatorKey: key });
      }
    } catch (e) {
      await this.record(key, runId, startedAt, opts, processed, planned, e);
      throw e;
    }
    const result = await this.record(key, runId, startedAt, opts, processed, planned, null);
    const statuses = new Map(
      (await this.db!.delivery.findMany({
        where: { id: { in: planned.map((p) => p.deliveryId).filter((x): x is string => !!x) } },
        select: { id: true, status: true },
      })).map((d) => [d.id, d.status]),
    );
    return {
      ...result,
      deliveries: planned
        .filter((p) => p.deliveryId)
        .map((p) => ({ tenantName: p.tenantName, entityName: p.entityName, reviewMode: p.reviewMode, titles: p.titles, status: statuses.get(p.deliveryId!) ?? 'pending' })),
    };
  }

  /** Writes the run row, then links this run's publications and deliveries to it. */
  private async record(
    key: string,
    runId: string,
    startedAt: Date,
    opts: RunOptions,
    p: ProcessResult | null,
    planned: PlannedDelivery[],
    error: unknown,
  ): Promise<PipelineRunResult> {
    const withMail = planned.filter((d) => d.deliveryId);
    const anyReview = withMail.some((d) => d.reviewMode);
    let status: RunResult['status'];
    if (!p) status = 'no-items';
    else if (withMail.length) status = anyReview ? 'review-sent' : 'sent';
    else if (p.status === 'processed') status = p.newItems ? 'nothing-relevant' : 'nothing-new';
    else status = p.status;
    const result: PipelineRunResult = {
      runId,
      regulator: key,
      status,
      retrieved: p?.retrieved ?? 0,
      alreadySeen: p?.alreadySeen ?? 0,
      newItems: p?.newItems ?? 0,
      agedOut: p?.agedOut ?? 0,
      yearFiltered: p?.yearFiltered ?? 0,
      classified: p?.classified ?? 0,
      relevant: p?.relevant ?? 0,
      sentTitles: [...new Set(withMail.flatMap((d) => d.titles))],
      routing: null,
      testMode: appConfig().testMode,
      pipeline: 'database',
      deliveriesCount: withMail.length,
      deliveries: [],
    };
    const outcome = error ? 'error' : status;
    const record: RunRecord = {
      id: runId,
      regulator: key,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      status: statusFor(outcome as RunResult['status'] | 'error'),
      outcome,
      counts: countsFrom(result),
      titlesSent: [],
      routing: null,
      testMode: result.testMode,
      triggeredBy: opts.triggeredBy || 'api',
      error: error ? String((error as Error)?.message ?? error).slice(0, 1000) : null,
      deliveriesCount: withMail.length,
      ...(opts.trigger ? { trigger: opts.trigger } : {}),
      triggeredByTenantId: opts.triggeredByTenantId ?? null,
      pipeline: 'database',
    };
    try {
      await this.history.append(record);
      if (this.db) {
        if (p?.insertedIds.length) {
          await this.db.publication.updateMany({ where: { id: { in: p.insertedIds } }, data: { firstSeenRunId: runId } });
        }
        const ids = withMail.map((d) => d.deliveryId!);
        if (ids.length) await this.db.delivery.updateMany({ where: { id: { in: ids } }, data: { runId } });
      }
    } catch (e) {
      this.log.error(`Could not record run ${runId}: ${(e as Error).message}`);
    }
    return result;
  }

  /**
   * Shadow run (cut-over step M3): the legacy pipeline has just sent. Run the database
   * path without sending and write what it WOULD have done next to what legacy did.
   * Never throws: a shadow failure must not affect the real run.
   */
  private async shadow(key: string, legacy: RunResult): Promise<void> {
    try {
      const reg = (await this.configs.get(key))!;
      const processed = await this.processing.process(key, reg);
      const planned = processed.status === 'no-items' ? [] : await this.deliveries.plan(key, reg, { runBulk: processed.bulk, shadow: true });
      const legacyTitles = legacy.sentTitles;
      const newTitles = [...new Set(planned.flatMap((d) => d.titles))];
      const report = {
        regulator: key,
        runId: legacy.runId,
        at: new Date().toISOString(),
        legacy: { status: legacy.status, titles: legacyTitles, routing: legacy.routing },
        database: {
          status: processed.status,
          relevant: processed.relevant,
          bulk: processed.bulk,
          deliveries: planned.map((d) => ({ bank: d.tenantName, entity: d.entityName, reviewMode: d.reviewMode, to: d.to, cc: d.cc, titles: d.titles })),
        },
        differences: {
          onlyLegacy: legacyTitles.filter((t) => !newTitles.includes(t)),
          onlyDatabase: newTitles.filter((t) => !legacyTitles.includes(t)),
        },
      };
      const dir = path.resolve(process.env.SHADOW_REPORT_DIR || 'shadow-reports', key);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${report.at.replace(/[:.]/g, '-')}_${legacy.runId}.json`), JSON.stringify(report, null, 2));
      const same = !report.differences.onlyLegacy.length && !report.differences.onlyDatabase.length;
      this.log.log(`SHADOW ${key}: ${same ? 'same items as legacy' : `DIFFERENT (only legacy ${report.differences.onlyLegacy.length}, only database ${report.differences.onlyDatabase.length})`}.`);
    } catch (e) {
      this.log.error(`SHADOW ${key} failed (the real run is unaffected): ${(e as Error)?.message ?? String(e)}`);
    }
  }
}
