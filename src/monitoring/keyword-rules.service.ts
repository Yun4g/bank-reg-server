import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DB, Db, Tx } from '../db/database';
import { KeywordRule, Prisma } from '../generated/prisma/client';
import {
  CreateKeywordRuleDto,
  CreateTenantKeywordRuleDto,
  KeywordRuleView,
  ListKeywordRulesQuery,
  UpdateKeywordRuleDto,
} from './keyword-rules.dto';
import { EffectiveKeywords, KeywordRuleLike, resolveKeywords } from './keyword-resolver';

export function toRuleView(r: KeywordRule): KeywordRuleView {
  return {
    id: r.id,
    scope: r.scope,
    regulatorKey: r.regulatorKey,
    tenantId: r.tenantId,
    kind: r.kind,
    effect: r.effect,
    keyword: r.keyword,
    match: r.match,
    note: r.note,
    active: r.active,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
  };
}


@Injectable()
export class KeywordRulesService {
  constructor(@Inject(DB) private readonly maybeDb: Db | null) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }


  async list(q: ListKeywordRulesQuery): Promise<KeywordRuleView[]> {
    const rows = await this.db.keywordRule.findMany({
      where: { scope: q.scope, regulatorKey: q.regulatorKey, tenantId: q.tenantId, kind: q.kind },
      orderBy: [{ scope: 'asc' }, { regulatorKey: 'asc' }, { kind: 'asc' }, { keyword: 'asc' }],
    });
    return rows.map(toRuleView);
  }

  async create(input: CreateKeywordRuleDto, actor: string): Promise<KeywordRuleView> {
    if (input.regulatorKey) await this.requireRegulator(input.regulatorKey);
    if (input.tenantId && !(await this.db.tenant.findUnique({ where: { id: input.tenantId }, select: { id: true } }))) {
      throw new NotFoundException('Tenant not found.');
    }
    return this.insert(
      {
        scope: input.scope,
        regulatorKey: input.regulatorKey ?? null,
        tenantId: input.tenantId ?? null,
        kind: input.kind,
        effect: input.effect,
        keyword: input.keyword,
        match: input.match,
        note: input.note ?? null,
      },
      actor,
    );
  }

  async update(id: string, input: UpdateKeywordRuleDto, actor: string): Promise<KeywordRuleView> {
    return this.db.$transaction(async (tx) => {
      const rule = await tx.keywordRule.findUnique({ where: { id } });
      if (!rule) throw new NotFoundException('Keyword rule not found.');
      const updated = await tx.keywordRule.update({ where: { id }, data: input });
      await this.afterChange(tx, rule, actor, 'keyword_rule.updated', { changes: input });
      return toRuleView(updated);
    });
  }

  async remove(id: string, actor: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const rule = await tx.keywordRule.findUnique({ where: { id } });
      if (!rule) throw new NotFoundException('Keyword rule not found.');
      await tx.keywordRule.delete({ where: { id } });
      await this.afterChange(tx, rule, actor, 'keyword_rule.removed', {});
    });
  }

  async effective(regulatorKey: string, tenantId?: string): Promise<EffectiveKeywords> {
    const monitor = await this.db.regulatorMonitor.findUnique({ where: { regulatorKey }, select: { useGlobalKeywords: true } });
    if (!monitor) throw new NotFoundException(`'${regulatorKey}' has no monitoring configuration.`);
    const rules = await this.db.keywordRule.findMany({
      where: {
        active: true,
        OR: [
          { scope: 'global' },
          { scope: 'regulator', regulatorKey },
          ...(tenantId ? [{ scope: 'tenant' as const, tenantId }] : []),
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
    return resolveKeywords(rules as KeywordRuleLike[], { regulatorKey, tenantId, useGlobalKeywords: monitor.useGlobalKeywords });
  }

  // ------------------------------------------------------------------- tenant

  async listForTenant(tenantId: string): Promise<KeywordRuleView[]> {
    const rows = await this.db.keywordRule.findMany({
      where: { scope: 'tenant', tenantId },
      orderBy: [{ kind: 'asc' }, { keyword: 'asc' }],
    });
    return rows.map(toRuleView);
  }

  async createForTenant(tenantId: string, actor: string, input: CreateTenantKeywordRuleDto): Promise<KeywordRuleView> {
    if (input.regulatorKey) {
      const sub = await this.db.subscription.findUnique({
        where: { tenantId_regulatorKey: { tenantId, regulatorKey: input.regulatorKey } },
        select: { id: true },
      });
      if (!sub) throw new UnprocessableEntityException(`You are not subscribed to '${input.regulatorKey}'.`);
    }
    return this.insert(
      {
        scope: 'tenant',
        regulatorKey: input.regulatorKey ?? null,
        tenantId,
        kind: input.kind,
        effect: input.effect,
        keyword: input.keyword,
        match: input.match,
        note: input.note ?? null,
      },
      actor,
    );
  }

  async removeForTenant(tenantId: string, actor: string, id: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const rule = await tx.keywordRule.findFirst({ where: { id, scope: 'tenant', tenantId } });
      if (!rule) throw new NotFoundException('Keyword rule not found.');
      await tx.keywordRule.delete({ where: { id } });
      await this.afterChange(tx, rule, actor, 'keyword_rule.removed', {});
    });
  }

  // ------------------------------------------------------------------ helpers

  private async requireRegulator(key: string) {
    const r = await this.db.regulator.findUnique({ where: { key }, select: { key: true } });
    if (!r) throw new NotFoundException(`No regulator '${key}'.`);
  }

  private async insert(
    data: Omit<Prisma.KeywordRuleUncheckedCreateInput, 'createdBy'>,
    actor: string,
  ): Promise<KeywordRuleView> {
    return this.db.$transaction(async (tx) => {
      const dup = await tx.keywordRule.findFirst({
        where: {
          scope: data.scope,
          regulatorKey: data.regulatorKey ?? null,
          tenantId: data.tenantId ?? null,
          kind: data.kind,
          keyword: data.keyword,
          effect: data.effect,
        },
        select: { id: true },
      });
      if (dup) throw new ConflictException(`That rule already exists (id ${dup.id}).`);
      const rule = await tx.keywordRule.create({ data: { ...data, createdBy: actor } });
      await this.afterChange(tx, rule, actor, 'keyword_rule.created', {});
      return toRuleView(rule);
    });
  }

  private async afterChange(tx: Tx, rule: KeywordRule, actor: string, action: string, extra: Record<string, unknown>) {
    if (rule.scope === 'regulator' && rule.regulatorKey) {
      await tx.regulatorMonitor.updateMany({ where: { regulatorKey: rule.regulatorKey }, data: { updatedBy: actor } });
    }
    await tx.auditLog.create({
      data: {
        actor,
        action,
        tenantId: rule.tenantId,
        details: {
          ruleId: rule.id,
          scope: rule.scope,
          regulatorKey: rule.regulatorKey,
          kind: rule.kind,
          effect: rule.effect,
          keyword: rule.keyword,
          ...extra,
        } as Prisma.InputJsonValue,
      },
    });
  }
}
