import { Logger, NotFoundException } from '@nestjs/common';
import { RegulatorConfig } from '../config/regulator.types';
import { REGULATORS } from '../config/regulators.config';
import { Db } from '../db/database';
import { KeywordRuleLike, resolveKeywords } from './keyword-resolver';
import { MonitorRow, monitorToConfig } from './monitor-mapping';

export const REGULATOR_CONFIG = Symbol('REGULATOR_CONFIG');


export interface RegulatorConfigSource {
  readonly kind: 'database' | 'file';
  get(key: string): Promise<RegulatorConfig | null>;
  keys(): Promise<string[]>;
}

export class DbRegulatorConfigSource implements RegulatorConfigSource {
  readonly kind = 'database' as const;
  constructor(private readonly db: Db) {}

  async get(key: string): Promise<RegulatorConfig | null> {
    const row = await this.db.regulatorMonitor.findUnique({ where: { regulatorKey: key } });
    if (!row) return null;
    
    const rules = await this.db.keywordRule.findMany({
      where: { active: true, OR: [{ scope: 'global' }, { scope: 'regulator', regulatorKey: key }] },
      orderBy: { createdAt: 'asc' },
    });

    
    const keywords = resolveKeywords(rules as KeywordRuleLike[], { regulatorKey: key, useGlobalKeywords: row.useGlobalKeywords });
    return monitorToConfig(row as MonitorRow, keywords);
  }

  async keys(): Promise<string[]> {
    const rows = await this.db.regulatorMonitor.findMany({ select: { regulatorKey: true }, orderBy: { regulatorKey: 'asc' } });
    return rows.map((r) => r.regulatorKey);
  }
}

export class FileRegulatorConfigSource implements RegulatorConfigSource {
  readonly kind = 'file' as const;

  async get(key: string): Promise<RegulatorConfig | null> {
    return Object.prototype.hasOwnProperty.call(REGULATORS, key) ? REGULATORS[key] : null;
  }

  async keys(): Promise<string[]> {
    return Object.keys(REGULATORS).sort();
  }
}

export function createRegulatorConfigSource(db: Db | null): RegulatorConfigSource {
  if (db) return new DbRegulatorConfigSource(db);
  new Logger('RegulatorConfig').warn(
    'No DATABASE_URL: regulator configuration comes from src/config/regulators.config.ts.',
  );
  return new FileRegulatorConfigSource();
}

export async function configOr404(source: RegulatorConfigSource, raw: string): Promise<{ key: string; reg: RegulatorConfig }> {
  const key = String(raw ?? '').trim().toLowerCase();
  const reg = /^[a-z0-9][a-z0-9-]{0,39}$/.test(key) ? await source.get(key) : null;
  if (!reg) {
    throw new NotFoundException(`Unknown regulator '${key}'. Configured: ${(await source.keys()).join(', ')}`);
  }
  return { key, reg };
}
