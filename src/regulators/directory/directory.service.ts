import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DB, Db } from '../../db/database';
import { Prisma } from '../../generated/prisma/client';
import { CATEGORY_LABEL, CountrySummary, DirectoryEntry, SearchQuery, SearchResult } from './directory.types';
import { Searchable, searchEntries, subscribable } from './directory-search';
import { fold } from './names';

const withCountries = {
  country: true,
  jurisdictions: { include: { country: true } },
} satisfies Prisma.RegulatorInclude;
type RegulatorRow = Prisma.RegulatorGetPayload<{ include: typeof withCountries }>;

export function toEntry(r: RegulatorRow): DirectoryEntry {
  return {
    key: r.key,
    name: r.name,
    nameEnglish: r.nameEnglish,
    shortName: r.shortName,
    country: r.country ? { iso2: r.country.iso2, name: r.country.name } : null,
    subJurisdiction: r.subJurisdiction,
    jurisdictionType: r.jurisdictionType,
    jurisdictions: r.jurisdictions
      .map((j) => ({ iso2: j.country.iso2, name: j.country.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    category: r.category,
    categoryLabel: CATEGORY_LABEL[r.category],
    functions: r.functions,
    website: r.website,
    monitoringStatus: r.monitoringStatus,
    subscribable: subscribable(r.status, r.monitoringStatus),
  };
}

/**
 * The tenant-facing regulator directory: search, details and subscriptions.
 * Only 'active' regulators are visible to tenants; only active regulators
 * whose monitoring is 'ready' can be subscribed to.
 */
@Injectable()
export class DirectoryService {
  constructor(@Inject(DB) private readonly maybeDb: Db | null) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  /** ISO alpha-2, alpha-3 or a country name -> alpha-2 (null if unknown). */
  async resolveCountry(raw: string): Promise<string | null> {
    const v = raw.trim();
    if (/^[A-Za-z]{2}$/.test(v)) return (await this.db.country.findUnique({ where: { iso2: v.toUpperCase() } }))?.iso2 ?? null;
    if (/^[A-Za-z]{3}$/.test(v)) return (await this.db.country.findUnique({ where: { iso3: v.toUpperCase() } }))?.iso2 ?? null;
    const all = await this.db.country.findMany({ select: { iso2: true, name: true } });
    return all.find((c) => fold(c.name) === fold(v))?.iso2 ?? null;
  }

  async search(query: SearchQuery, opts: { includeInactive?: boolean } = {}): Promise<SearchResult> {
    const where: Prisma.RegulatorWhereInput = {};
    if (!opts.includeInactive) where.status = 'active';
    if (query.category) where.functions = { has: query.category };
    if (query.monitoringStatus) where.monitoringStatus = query.monitoringStatus;
    if (query.subscribable === 'true') Object.assign(where, { status: 'active', monitoringStatus: 'ready' });
    if (query.country) {
      const iso2 = await this.resolveCountry(query.country);
      if (!iso2) return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
      where.jurisdictions = { some: { countryIso2: iso2 } };
    }
    const rows = await this.db.regulator.findMany({ where, include: withCountries });
    const searchable: Searchable[] = rows.map((r) => ({
      entry: toEntry(r),
      aliases: r.aliases,
      countryIso3: [r.country?.iso3, ...r.jurisdictions.map((j) => j.country.iso3)].filter((x): x is string => !!x),
    }));
    const found = searchEntries(searchable, query.q);
    const start = (query.page - 1) * query.pageSize;
    return {
      items: found.slice(start, start + query.pageSize).map((s) => s.entry),
      total: found.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async get(key: string, opts: { includeInactive?: boolean } = {}): Promise<DirectoryEntry> {
    const r = await this.db.regulator.findUnique({ where: { key }, include: withCountries });
    if (!r || (!opts.includeInactive && r.status !== 'active')) throw new NotFoundException(`No regulator '${key}' in the directory.`);
    return toEntry(r);
  }

  /** Countries that have at least one active regulator, with counts. */
  async countries(): Promise<CountrySummary[]> {
    const rows = await this.db.country.findMany({
      include: { _count: { select: { jurisdictions: { where: { regulator: { status: 'active' } } } } } },
      orderBy: { name: 'asc' },
    });
    return rows
      .filter((c) => c._count.jurisdictions > 0)
      .map((c) => ({ iso2: c.iso2, iso3: c.iso3, name: c.name, regulatorCount: c._count.jurisdictions }));
  }

  // ------------------------------------------------------------ subscriptions

  async listSubscriptions(tenantId: string) {
    const subs = await this.db.subscription.findMany({
      where: { tenantId },
      include: { regulator: { include: withCountries } },
      orderBy: { regulatorKey: 'asc' },
    });
    return subs.map((s) => ({
      regulatorKey: s.regulatorKey,
      active: s.active,
      entityName: s.entityName,
      briefingLanguage: s.briefingLanguage,
      createdAt: s.createdAt.toISOString(),
      regulator: toEntry(s.regulator),
    }));
  }

  /** Subscribes the session's tenant. Only active + monitoring-ready regulators are eligible. */
  async subscribe(tenantId: string, actor: string, input: { regulatorKey: string; entityName?: string; briefingLanguage?: string }) {
    const r = await this.db.regulator.findUnique({ where: { key: input.regulatorKey } });
    if (!r || r.status !== 'active') throw new NotFoundException(`No regulator '${input.regulatorKey}' in the directory.`);
    if (!subscribable(r.status, r.monitoringStatus)) {
      throw new UnprocessableEntityException(
        `${r.name} is in the directory but not yet available for subscription (monitoring: ${r.monitoringStatus}). ` +
          'You can request it from the regulator requests page.',
      );
    }
    try {
      await this.db.$transaction(async (tx) => {
        await tx.subscription.create({
          data: {
            tenantId,
            regulatorKey: r.key,
            entityName: input.entityName ?? null,
            ...(input.briefingLanguage ? { briefingLanguage: input.briefingLanguage } : {}),
          },
        });
        await tx.auditLog.create({ data: { actor, action: 'subscription.created', tenantId, details: { regulatorKey: r.key } } });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`You are already subscribed to ${r.name}.`);
      }
      throw e;
    }
    return this.listSubscriptions(tenantId);
  }

  async unsubscribe(tenantId: string, actor: string, regulatorKey: string) {
    await this.db.$transaction(async (tx) => {
      const res = await tx.subscription.deleteMany({ where: { tenantId, regulatorKey } });
      if (!res.count) throw new NotFoundException(`You are not subscribed to '${regulatorKey}'.`);
      await tx.auditLog.create({ data: { actor, action: 'subscription.removed', tenantId, details: { regulatorKey } } });
    });
    return this.listSubscriptions(tenantId);
  }
}
