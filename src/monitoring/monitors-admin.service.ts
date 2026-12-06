import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DB, Db } from '../db/database';
import { MonitoringStatus, Prisma, RegulatorMonitor } from '../generated/prisma/client';
import { DryRunReport } from '../monitor/dry-run.types';
import { MonitorService } from '../monitor/monitor.service';
import { KeywordRulesService, toRuleView } from './keyword-rules.service';
import { KeywordRuleView } from './keyword-rules.dto';
import { EffectiveKeywords } from './keyword-resolver';
import { DryRunInput, MonitorSettings, MonitorSource, SaveMonitorInput } from './monitor-config.schema';
import { REGULATOR_CONFIG, RegulatorConfigSource } from './regulator-config.source';

export interface MonitorSummaryView {
  regulatorKey: string;
  regulatorName: string;
  status: string;
  monitoringStatus: MonitoringStatus;
  sourceType: 'json' | 'rss' | 'listing';
  scheduleCron: string | null;
  activeSubscriptions: number;
  regulatorRules: number;
  updatedBy: string;
  updatedAt: string;
}

export interface MonitorDetailView {
  regulatorKey: string;
  regulator: { name: string; status: string; monitoringStatus: MonitoringStatus };
  source: MonitorSource;
  settings: MonitorSettings;
  rules: KeywordRuleView[];
  effectiveKeywords: EffectiveKeywords;
  activeSubscriptions: number;
  updatedBy: string;
  updatedAt: string;
}

function settingsOf(m: RegulatorMonitor): MonitorSettings {
  return {
    silentFirstRun: m.silentFirstRun,
    yearLookback: m.yearLookback,
    daysLookback: m.daysLookback,
    readScanned: m.readScanned,
    noPageFallback: m.noPageFallback,
    maxPdfChars: m.maxPdfChars,
    scannedMaxPages: m.scannedMaxPages,
    bulkThreshold: m.bulkThreshold,
    useGlobalKeywords: m.useGlobalKeywords,
    scheduleCron: m.scheduleCron,
    scheduleTimezone: m.scheduleTimezone,
    regulatorRole: m.regulatorRole,
    flagColors: m.flagColors,
    footerNote: m.footerNote,
    legacyStateFile: m.legacyStateFile,
  };
}

function sourceType(s: MonitorSource): MonitorSummaryView['sourceType'] {
  if (s.jsonSources?.length) return 'json';
  if (s.feeds?.length) return 'rss';
  return 'listing';
}


@Injectable()
export class MonitorsAdminService {
  constructor(
    @Inject(DB) private readonly maybeDb: Db | null,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
    private readonly monitor: MonitorService,
    private readonly keywords: KeywordRulesService,
  ) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  async list(): Promise<MonitorSummaryView[]> {
    const rows = await this.db.regulatorMonitor.findMany({
      include: {
        regulator: {
          select: {
            name: true,
            status: true,
            monitoringStatus: true,
            _count: { select: { subscriptions: { where: { active: true } }, keywordRules: { where: { scope: 'regulator' } } } },
          },
        },
      },
      orderBy: { regulatorKey: 'asc' },
    });
    return rows.map((m) => ({
      regulatorKey: m.regulatorKey,
      regulatorName: m.regulator.name,
      status: m.regulator.status,
      monitoringStatus: m.regulator.monitoringStatus,
      sourceType: sourceType(m.source as MonitorSource),
      scheduleCron: m.scheduleCron,
      activeSubscriptions: m.regulator._count.subscriptions,
      regulatorRules: m.regulator._count.keywordRules,
      updatedBy: m.updatedBy,
      updatedAt: m.updatedAt.toISOString(),
    }));
  }

  async get(key: string): Promise<MonitorDetailView> {
    const m = await this.db.regulatorMonitor.findUnique({
      where: { regulatorKey: key },
      include: { regulator: { select: { name: true, status: true, monitoringStatus: true } } },
    });
    if (!m) throw new NotFoundException(`'${key}' has no monitoring configuration.`);
    const [rules, activeSubscriptions, effectiveKeywords] = await Promise.all([
      this.db.keywordRule.findMany({
        where: { scope: 'regulator', regulatorKey: key },
        orderBy: [{ kind: 'asc' }, { keyword: 'asc' }],
      }),
      this.db.subscription.count({ where: { regulatorKey: key, active: true } }),
      this.keywords.effective(key),
    ]);
    return {
      regulatorKey: key,
      regulator: m.regulator,
      source: m.source as MonitorSource,
      settings: settingsOf(m),
      rules: rules.map(toRuleView),
      effectiveKeywords,
      activeSubscriptions,
      updatedBy: m.updatedBy,
      updatedAt: m.updatedAt.toISOString(),
    };
  }

 
  async save(key: string, input: SaveMonitorInput, actor: string): Promise<MonitorDetailView> {
    await this.db.$transaction(async (tx) => {
      const r = await tx.regulator.findUnique({ where: { key }, select: { monitoringStatus: true } });
      if (!r) throw new NotFoundException(`No regulator '${key}' in the directory.`);
      const existed = await tx.regulatorMonitor.findUnique({ where: { regulatorKey: key }, select: { regulatorKey: true } });
      const data = { ...input.settings, source: input.source as Prisma.InputJsonValue, updatedBy: actor };
      await tx.regulatorMonitor.upsert({ where: { regulatorKey: key }, create: { regulatorKey: key, ...data }, update: data });
      if (r.monitoringStatus === 'not_configured') {
        await tx.regulator.update({ where: { key }, data: { monitoringStatus: 'configured', updatedBy: actor } });
      }
      await tx.auditLog.create({
        data: { actor, action: existed ? 'monitor.updated' : 'monitor.created', tenantId: null, details: { regulatorKey: key } },
      });
    });
    return this.get(key);
  }

  
  async remove(key: string, actor: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const m = await tx.regulatorMonitor.findUnique({ where: { regulatorKey: key }, select: { regulatorKey: true } });
      if (!m) throw new NotFoundException(`'${key}' has no monitoring configuration.`);
      const subs = await tx.subscription.count({ where: { regulatorKey: key, active: true } });
      if (subs) {
        throw new ConflictException(
          `${subs} bank(s) are subscribed to '${key}'. Set its monitoring status to 'failed' or pause it instead.`,
        );
      }
      await tx.regulatorMonitor.delete({ where: { regulatorKey: key } });
      await tx.regulator.update({ where: { key }, data: { monitoringStatus: 'not_configured', updatedBy: actor } });
      await tx.auditLog.create({ data: { actor, action: 'monitor.removed', tenantId: null, details: { regulatorKey: key } } });
    });
  }

  async dryRun(key: string, input: DryRunInput, actor: string): Promise<DryRunReport> {
    const reg = await this.configs.get(key);
    if (!reg) throw new NotFoundException(`'${key}' has no monitoring configuration.`);
    const report = await this.monitor.dryRun(key, reg, input);
    await this.db.auditLog.create({
      data: {
        actor,
        action: 'monitor.dry_run',
        tenantId: null,
        details: { regulatorKey: key, ok: report.ok, retrieved: report.retrieved, counts: report.counts },
      },
    });
    return report;
  }
}
