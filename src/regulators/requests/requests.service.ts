import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DB, Db, Tx } from '../../db/database';
import { Prisma, RegulatorRequest, RegulatorRequestStatus } from '../../generated/prisma/client';
import { subscribable } from '../directory/directory-search';
import { initials, normaliseName, similarNames } from '../directory/names';
import {
  AdminRequestView,
  ApproveInput,
  CreateRequestInput,
  NewRegulatorInput,
  TenantRequestView,
} from './requests.types';

const OPEN: RegulatorRequestStatus[] = ['pending', 'investigating'];

function tenantView(r: RegulatorRequest): TenantRequestView {
  return {
    id: r.id,
    countryIso2: r.countryIso2,
    requestedName: r.requestedName,
    requestedWebsite: r.requestedWebsite,
    requestedCategory: r.requestedCategory,
    description: r.description,
    status: r.status,
    adminNotes: r.adminNotes,
    regulatorKey: r.regulatorKey,
    requestedBy: r.requestedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/**
 * Regulator requests. Tenants ask for regulators that are missing (or not yet
 * available); platform admins investigate, approve, reject or mark them as
 * already existing. A regulator is created in the directory at most once:
 * approval links every open request for the same regulator to that record.
 */
@Injectable()
export class RegulatorRequestsService {
  constructor(@Inject(DB) private readonly maybeDb: Db | null) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  /** Directory regulators in a country whose name, alias or initials match. */
  async findDirectoryMatches(countryIso2: string, name: string) {
    const rows = await this.db.regulator.findMany({
      where: { jurisdictions: { some: { countryIso2 } } },
      select: { key: true, name: true, nameEnglish: true, shortName: true, aliases: true, status: true, monitoringStatus: true },
    });
    const wanted = normaliseName(name);
    const wantedCompact = wanted.replace(/ /g, '');
    return rows.filter((r) => {
      const names = [r.name, r.nameEnglish, ...r.aliases].filter((x): x is string => !!x);
      return (
        names.some((n) => similarNames(n, name)) ||
        (!!r.shortName && normaliseName(r.shortName).replace(/ /g, '') === wantedCompact) ||
        (wantedCompact.length >= 2 && names.some((n) => initials(n) === wantedCompact))
      );
    });
  }

  // ---------------------------------------------------------------- tenant side

  async create(tenantId: string, requestedBy: string, input: CreateRequestInput) {
    const country = await this.db.country.findUnique({ where: { iso2: input.countryIso2 } });
    if (!country) throw new BadRequestException(`Unknown country code '${input.countryIso2}'.`);
    const normalizedName = normaliseName(input.requestedName);
    if (normalizedName.length < 2) throw new BadRequestException('requestedName: give the regulator\'s name.');

    let regulatorKey = input.regulatorKey ?? null;
    if (regulatorKey) {
      const reg = await this.db.regulator.findUnique({ where: { key: regulatorKey } });
      if (!reg) throw new BadRequestException(`Unknown regulator '${regulatorKey}'.`);
      if (subscribable(reg.status, reg.monitoringStatus)) {
        throw new ConflictException({ message: `${reg.name} is already available: subscribe to it instead.`, regulatorKey: reg.key });
      }
    } else {
      const matches = await this.findDirectoryMatches(country.iso2, input.requestedName);
      const available = matches.find((m) => subscribable(m.status, m.monitoringStatus));
      if (available) {
        throw new ConflictException({ message: `${available.name} is already available: subscribe to it instead.`, regulatorKey: available.key });
      }
      // In the directory but not yet monitored: the request is for monitoring it.
      if (matches.length === 1) regulatorKey = matches[0].key;
    }

    const duplicate = await this.db.regulatorRequest.findFirst({
      where: {
        tenantId,
        status: { in: OPEN },
        OR: [{ countryIso2: country.iso2, normalizedName }, ...(regulatorKey ? [{ regulatorKey }] : [])],
      },
    });
    if (duplicate) {
      throw new ConflictException({ message: 'Your organisation has already requested this regulator.', requestId: duplicate.id });
    }

    const created = await this.db.$transaction(async (tx) => {
      const r = await tx.regulatorRequest.create({
        data: {
          tenantId,
          requestedBy,
          countryIso2: country.iso2,
          requestedName: input.requestedName,
          normalizedName,
          requestedWebsite: input.requestedWebsite ?? null,
          requestedCategory: input.requestedCategory ?? null,
          description: input.description ?? null,
          regulatorKey,
        },
      });
      await tx.auditLog.create({
        data: { actor: requestedBy, action: 'regulator_request.created', tenantId, details: { requestId: r.id, name: input.requestedName, country: country.iso2 } },
      });
      return r;
    });
    return tenantView(created);
  }

  async listForTenant(tenantId: string, status?: RegulatorRequestStatus): Promise<TenantRequestView[]> {
    const rows = await this.db.regulatorRequest.findMany({
      where: { tenantId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(tenantView);
  }

  /** 404 (not 403) for another tenant's request, so its existence is not revealed. */
  async getForTenant(tenantId: string, id: string): Promise<TenantRequestView> {
    const r = await this.db.regulatorRequest.findFirst({ where: { id, tenantId } });
    if (!r) throw new NotFoundException('Request not found.');
    return tenantView(r);
  }

  // ---------------------------------------------------------------- admin side

  private async adminView(r: RegulatorRequest & { tenant: { id: string; name: string; slug: string } }): Promise<AdminRequestView> {
    const similarOpenRequests = await this.db.regulatorRequest.count({
      where: {
        id: { not: r.id },
        status: { in: OPEN },
        OR: [{ countryIso2: r.countryIso2, normalizedName: r.normalizedName }, ...(r.regulatorKey ? [{ regulatorKey: r.regulatorKey }] : [])],
      },
    });
    return {
      ...tenantView(r),
      tenant: r.tenant,
      reviewedBy: r.reviewedBy,
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
      discovery: r.discovery,
      similarOpenRequests,
    };
  }

  async list(status: RegulatorRequestStatus | undefined, page: number, pageSize: number) {
    const where = status ? { status } : {};
    const [rows, total] = await Promise.all([
      this.db.regulatorRequest.findMany({
        where,
        include: { tenant: { select: { id: true, name: true, slug: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.regulatorRequest.count({ where }),
    ]);
    return { items: await Promise.all(rows.map((r) => this.adminView(r))), total, page, pageSize };
  }

  async get(id: string): Promise<AdminRequestView> {
    const r = await this.db.regulatorRequest.findUnique({ where: { id }, include: { tenant: { select: { id: true, name: true, slug: true } } } });
    if (!r) throw new NotFoundException('Request not found.');
    return this.adminView(r);
  }

  private async openRequest(tx: Tx, id: string) {
    const r = await tx.regulatorRequest.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Request not found.');
    if (!OPEN.includes(r.status)) throw new ConflictException(`This request is already ${r.status.replace('_', ' ')}.`);
    return r;
  }

  private audit(tx: Tx, actor: string, action: string, r: RegulatorRequest, details: object = {}) {
    return tx.auditLog.create({ data: { actor, action, tenantId: r.tenantId, details: { requestId: r.id, ...details } } });
  }

  async investigate(id: string, actor: string, notes?: string) {
    await this.db.$transaction(async (tx) => {
      const r = await this.openRequest(tx, id);
      await tx.regulatorRequest.update({
        where: { id },
        data: { status: 'investigating', reviewedBy: actor, reviewedAt: new Date(), ...(notes !== undefined ? { adminNotes: notes } : {}) },
      });
      await this.audit(tx, actor, 'regulator_request.investigating', r);
    });
    return this.get(id);
  }

  async reject(id: string, actor: string, reason: string) {
    await this.db.$transaction(async (tx) => {
      const r = await this.openRequest(tx, id);
      await tx.regulatorRequest.update({
        where: { id },
        data: { status: 'rejected', adminNotes: reason, reviewedBy: actor, reviewedAt: new Date() },
      });
      await this.audit(tx, actor, 'regulator_request.rejected', r, { reason });
    });
    return this.get(id);
  }

  async markExisting(id: string, actor: string, regulatorKey: string, notes?: string) {
    await this.db.$transaction(async (tx) => {
      const r = await this.openRequest(tx, id);
      const reg = await tx.regulator.findUnique({ where: { key: regulatorKey } });
      if (!reg) throw new BadRequestException(`Unknown regulator '${regulatorKey}'.`);
      await tx.regulatorRequest.update({
        where: { id },
        data: {
          status: 'already_exists',
          regulatorKey,
          adminNotes: notes ?? `Already in the directory as ${reg.name}.`,
          reviewedBy: actor,
          reviewedAt: new Date(),
        },
      });
      await this.audit(tx, actor, 'regulator_request.already_exists', r, { regulatorKey });
    });
    return this.get(id);
  }

  /**
   * Approves a request: links an existing directory regulator, or creates a
   * new one (never a duplicate), then resolves every other open request for
   * the same regulator. The new regulator is listed but NOT monitoring-ready.
   */
  async approve(id: string, actor: string, input: ApproveInput) {
    await this.db.$transaction(async (tx) => {
      const r = await this.openRequest(tx, id);
      let key: string;
      if ('regulatorKey' in input) {
        const reg = await tx.regulator.findUnique({ where: { key: input.regulatorKey } });
        if (!reg) throw new BadRequestException(`Unknown regulator '${input.regulatorKey}'.`);
        key = reg.key;
      } else {
        key = await this.createRegulator(tx, actor, r, input.regulator);
      }
      const notes = input.notes ?? null;
      const siblings = await tx.regulatorRequest.findMany({
        where: {
          status: { in: OPEN },
          OR: [{ id }, { countryIso2: r.countryIso2, normalizedName: r.normalizedName }, { regulatorKey: key }],
        },
      });
      for (const s of siblings) {
        await tx.regulatorRequest.update({
          where: { id: s.id },
          data: { status: 'approved', regulatorKey: key, adminNotes: notes, reviewedBy: actor, reviewedAt: new Date() },
        });
        await this.audit(tx, actor, 'regulator_request.approved', s, { regulatorKey: key, viaRequest: s.id === id ? undefined : id });
      }
    });
    return this.get(id);
  }

  private async createRegulator(tx: Tx, actor: string, req: RegulatorRequest, input: NewRegulatorInput): Promise<string> {
    const countryIso2 = input.jurisdictionType === 'national' ? (input.countryIso2 ?? req.countryIso2) : (input.countryIso2 ?? null);
    const jurisdictions = input.jurisdictionType === 'national' ? [countryIso2 as string] : (input.jurisdictions ?? []);
    if (!jurisdictions.length) throw new BadRequestException('regulator.jurisdictions: list the countries a regional or international body covers.');
    const known = await tx.country.findMany({ where: { iso2: { in: jurisdictions } }, select: { iso2: true } });
    const missing = jurisdictions.filter((j) => !known.some((k) => k.iso2 === j));
    if (missing.length) throw new BadRequestException(`Unknown country code(s): ${missing.join(', ')}.`);

    if (await tx.regulator.findUnique({ where: { key: input.key } })) {
      throw new ConflictException(`A regulator with key '${input.key}' already exists. Use it (approve with regulatorKey) or choose another key.`);
    }
    // Same body under another key? Refuse rather than create a duplicate.
    const sameCountry = await tx.regulator.findMany({
      where: { jurisdictions: { some: { countryIso2: { in: jurisdictions } } } },
      select: { key: true, name: true, nameEnglish: true, aliases: true },
    });
    const dup = sameCountry.find((x) =>
      [x.name, x.nameEnglish, ...x.aliases].some((n) => !!n && (similarNames(n, input.name) || (!!input.nameEnglish && similarNames(n, input.nameEnglish)))),
    );
    if (dup) {
      throw new ConflictException({
        message: `This looks like ${dup.name} ('${dup.key}'), already in the directory. Approve with regulatorKey '${dup.key}' or mark the request as already existing.`,
        regulatorKey: dup.key,
      });
    }

    const functions = [...new Set([input.category, ...(input.functions ?? [])])];
    const now = new Date();
    await tx.regulator.create({
      data: {
        key: input.key,
        name: input.name,
        nameEnglish: input.nameEnglish ?? null,
        shortName: input.shortName ?? null,
        aliases: req.requestedName !== input.name ? [req.requestedName] : [],
        countryIso2,
        jurisdictionType: input.jurisdictionType,
        category: input.category,
        functions,
        website: input.website ? new URL(input.website).origin : null,
        description: input.description ?? null,
        publicationLanguage: input.publicationLanguage ?? null,
        status: 'active',
        monitoringStatus: 'not_configured',
        verificationStatus: 'verified',
        lastVerifiedAt: now,
        updatedBy: actor,
        jurisdictions: { create: jurisdictions.map((countryIso2) => ({ countryIso2 })) },
        sources: {
          create: [
            {
              sourceName: 'regulator-request',
              note: `Requested by a tenant (request ${req.id}); approved by ${actor}`,
              listedAs: [req.requestedName],
              listedWebsite: req.requestedWebsite,
              verifiedAt: now,
            },
          ],
        },
      },
    });
    await tx.auditLog.create({
      data: { actor, action: 'regulator.created', tenantId: null, details: { key: input.key, name: input.name, fromRequest: req.id } as Prisma.InputJsonObject },
    });
    return input.key;
  }

  async saveDiscovery(id: string, actor: string, discovery: Prisma.InputJsonValue) {
    await this.db.$transaction(async (tx) => {
      const r = await tx.regulatorRequest.findUnique({ where: { id } });
      if (!r) throw new NotFoundException('Request not found.');
      await tx.regulatorRequest.update({
        where: { id },
        data: { discovery, ...(r.status === 'pending' ? { status: 'investigating', reviewedBy: actor, reviewedAt: new Date() } : {}) },
      });
      await this.audit(tx, actor, 'regulator_request.discovery_run', r);
    });
    return this.get(id);
  }

  async raw(id: string) {
    const r = await this.db.regulatorRequest.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Request not found.');
    return r;
  }
}
