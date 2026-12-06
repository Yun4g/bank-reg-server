import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DB, Db } from '../db/database';
import { Prisma } from '../generated/prisma/client';
import { subscribable } from '../regulators/directory/directory-search';
import { toEntry, withCountries } from '../regulators/directory/directory.service';
import {
  AddRecipientDto,
  CreateSubscriptionDto,
  MAX_RECIPIENTS,
  ReplaceRecipientsDto,
  SubscriptionIssue,
  SubscriptionRecipientView,
  SubscriptionView,
  UpdateRecipientDto,
  UpdateSubscriptionDto,
} from './dto/subscription.dto';

type Tx = Prisma.TransactionClient;
type RecipientRow = {
  id: string;
  email: string;
  type: 'to' | 'cc' | 'review';
  label: string | null;
  invalidAt: Date | null;
  invalidReason: string | null;
  createdAt: Date;
};

const recipientOrder = [{ type: 'asc' }, { email: 'asc' }] satisfies Prisma.SubscriptionRecipientOrderByWithRelationInput[];

const NEED_PRIMARY =
  'An active subscription needs at least one "to" recipient. Add another "to" recipient first, or pause the subscription.';


const subscriptionInclude = {
  regulator: { include: withCountries },
  recipients: { orderBy: recipientOrder },
  tenant: { select: { defaultAudience: true } },
} satisfies Prisma.SubscriptionInclude;

type SubscriptionRow = Prisma.SubscriptionGetPayload<{ include: typeof subscriptionInclude }>;


@Injectable()
export class SubscriptionsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async listSubscriptions(tenantId: string): Promise<SubscriptionView[]> {
    const subs = await this.db.subscription.findMany({
      where: { tenantId },
      include: subscriptionInclude,
      orderBy: { regulatorKey: 'asc' },
    });
    return subs.map(toView);
  }


  async getSubscription(tenantId: string, regulatorKey: string): Promise<SubscriptionView> {
    const s = await this.db.subscription.findUnique({
      where: { tenantId_regulatorKey: { tenantId, regulatorKey } },
      include: subscriptionInclude,
    });
    if (!s) throw notSubscribed(regulatorKey);
    return toView(s);
  }

  
  async updateSubscription(
    tenantId: string,
    actor: string,
    regulatorKey: string,
    input: UpdateSubscriptionDto,
  ): Promise<SubscriptionView> {
    await this.db.$transaction(async (tx) => {
      const sub = await findOwn(tx, tenantId, regulatorKey);
      if (input.active === true && !sub.active) {
        const primaries = await tx.subscriptionRecipient.count({ where: { subscriptionId: sub.id, type: 'to' } });
        if (!primaries) throw new UnprocessableEntityException('Add a "to" recipient before resuming this subscription.');
      }
      await tx.subscription.update({
        where: { id: sub.id },
        data: {
          ...(input.entityName !== undefined ? { entityName: input.entityName } : {}),
          ...(input.briefingLanguage !== undefined ? { briefingLanguage: input.briefingLanguage } : {}),
          ...(input.audience !== undefined ? { audience: input.audience } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
        },
      });
      await tx.auditLog.create({
        data: { actor, action: 'subscription.updated', tenantId, details: { regulatorKey, changes: input } },
      });
    });
    return this.getSubscription(tenantId, regulatorKey);
  }


  async listRecipients(tenantId: string, regulatorKey: string): Promise<SubscriptionRecipientView[]> {
    const sub = await findOwn(this.db, tenantId, regulatorKey);
    return recipientsOf(this.db, sub.id);
  }

  async addRecipient(
    tenantId: string,
    actor: string,
    regulatorKey: string,
    input: AddRecipientDto,
  ): Promise<SubscriptionRecipientView[]> {
    const subscriptionId = await this.db.$transaction(async (tx) => {
      const sub = await findOwn(tx, tenantId, regulatorKey);
      const count = await tx.subscriptionRecipient.count({ where: { subscriptionId: sub.id } });
      if (count >= MAX_RECIPIENTS) {
        throw new UnprocessableEntityException(`A subscription can have at most ${MAX_RECIPIENTS} recipients.`);
      }
      try {
        await tx.subscriptionRecipient.create({
          data: { subscriptionId: sub.id, email: input.email, type: input.type, label: input.label ?? null },
        });
      } catch (e) {
        if (isUniqueViolation(e)) throw new ConflictException(`${input.email} already receives these briefings.`);
        throw e;
      }
      await tx.auditLog.create({
        data: { actor, action: 'subscription.recipient_added', tenantId, details: { regulatorKey, email: input.email, type: input.type } },
      });
      return sub.id;
    });
    return recipientsOf(this.db, subscriptionId);
  }

  async updateRecipient(
    tenantId: string,
    actor: string,
    regulatorKey: string,
    recipientId: string,
    input: UpdateRecipientDto,
  ): Promise<SubscriptionRecipientView[]> {
    const subscriptionId = await this.db.$transaction(async (tx) => {
      const { sub, recipient } = await findOwnRecipient(tx, tenantId, regulatorKey, recipientId);
      if (input.type === 'cc' && recipient.type === 'to') await assertNotLastPrimary(tx, sub);
      await tx.subscriptionRecipient.update({
        where: { id: recipient.id },
        data: {
          ...(input.type !== undefined ? { type: input.type } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
        },
      });
      await tx.auditLog.create({
        data: { actor, action: 'subscription.recipient_updated', tenantId, details: { regulatorKey, email: recipient.email, changes: input } },
      });
      return sub.id;
    });
    return recipientsOf(this.db, subscriptionId);
  }

  async removeRecipient(
    tenantId: string,
    actor: string,
    regulatorKey: string,
    recipientId: string,
  ): Promise<SubscriptionRecipientView[]> {
    const subscriptionId = await this.db.$transaction(async (tx) => {
      const { sub, recipient } = await findOwnRecipient(tx, tenantId, regulatorKey, recipientId);
      if (recipient.type === 'to') await assertNotLastPrimary(tx, sub);
      await tx.subscriptionRecipient.delete({ where: { id: recipient.id } });
      await tx.auditLog.create({
        data: { actor, action: 'subscription.recipient_removed', tenantId, details: { regulatorKey, email: recipient.email } },
      });
      return sub.id;
    });
    return recipientsOf(this.db, subscriptionId);
  }

  async replaceRecipients(
    tenantId: string,
    actor: string,
    regulatorKey: string,
    input: ReplaceRecipientsDto,
  ): Promise<SubscriptionRecipientView[]> {
    const subscriptionId = await this.db.$transaction(async (tx) => {
      const sub = await findOwn(tx, tenantId, regulatorKey);
      await tx.subscriptionRecipient.deleteMany({ where: { subscriptionId: sub.id } });
      await tx.subscriptionRecipient.createMany({
        data: input.recipients.map((r) => ({ subscriptionId: sub.id, email: r.email, type: r.type, label: r.label ?? null })),
      });
      await tx.auditLog.create({
        data: {
          actor,
          action: 'subscription.recipients_replaced',
          tenantId,
          details: { regulatorKey, recipients: input.recipients.map((r) => `${r.type}:${r.email}`) },
        },
      });
      return sub.id;
    });
    return recipientsOf(this.db, subscriptionId);
  }

 
  async subscribe(tenantId: string, actor: string, input: CreateSubscriptionDto): Promise<SubscriptionView[]> {
    const r = await this.db.regulator.findUnique({ where: { key: input.regulatorKey } });
    if (!r || r.status !== 'active') {
      throw new NotFoundException(`No regulator '${input.regulatorKey}' in the directory.`);
    }
    if (!subscribable(r.status, r.monitoringStatus)) {
      throw new UnprocessableEntityException(
        `${r.name} is in the directory but not yet available for subscription (monitoring: ${r.monitoringStatus}). ` +
          'You can request it from the regulator requests page.',
      );
    }
    try {
      await this.db.$transaction(async (tx) => {
        const sub = await tx.subscription.create({
          data: {
            tenantId,
            regulatorKey: r.key,
            entityName: input.entityName ?? null,
            briefingLanguage: input.briefingLanguage,
            audience: input.audience,
          },
        });
        await tx.subscriptionRecipient.createMany({
          data: input.recipients.map((rc) => ({
            subscriptionId: sub.id,
            email: rc.email,
            type: rc.type,
            label: rc.label ?? null,
          })),
        });
        await tx.auditLog.create({
          data: {
            actor,
            action: 'subscription.created',
            tenantId,
            details: { regulatorKey: r.key, recipients: input.recipients.map((rc) => `${rc.type}:${rc.email}`) },
          },
        });
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new ConflictException(`You are already subscribed to ${r.name}.`);
      }
      throw e;
    }
    return this.listSubscriptions(tenantId);
  }

  async unsubscribe(tenantId: string, actor: string, regulatorKey: string): Promise<SubscriptionView[]> {
    await this.db.$transaction(async (tx) => {
      const res = await tx.subscription.deleteMany({ where: { tenantId, regulatorKey } });
      if (!res.count) throw new NotFoundException(`You are not subscribed to '${regulatorKey}'.`);
      await tx.auditLog.create({ data: { actor, action: 'subscription.removed', tenantId, details: { regulatorKey } } });
    });
    return this.listSubscriptions(tenantId);
  }
}


function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

function notSubscribed(regulatorKey: string): NotFoundException {
  return new NotFoundException(`You are not subscribed to '${regulatorKey}'.`);
}

async function findOwn(db: Db | Tx, tenantId: string, regulatorKey: string) {
  const sub = await db.subscription.findUnique({ where: { tenantId_regulatorKey: { tenantId, regulatorKey } } });
  if (!sub) throw notSubscribed(regulatorKey);
  return sub;
}

async function findOwnRecipient(tx: Tx, tenantId: string, regulatorKey: string, recipientId: string) {
  const sub = await findOwn(tx, tenantId, regulatorKey);
  const recipient = await tx.subscriptionRecipient.findFirst({ where: { id: recipientId, subscriptionId: sub.id } });
  if (!recipient) throw new NotFoundException(`No recipient ${recipientId} on your '${regulatorKey}' subscription.`);
  return { sub, recipient };
}

async function assertNotLastPrimary(tx: Tx, sub: { id: string; active: boolean }): Promise<void> {
  if (!sub.active) return;
  const primaries = await tx.subscriptionRecipient.count({ where: { subscriptionId: sub.id, type: 'to' } });
  if (primaries <= 1) throw new UnprocessableEntityException(NEED_PRIMARY);
}

async function recipientsOf(db: Db, subscriptionId: string): Promise<SubscriptionRecipientView[]> {
  const rows = await db.subscriptionRecipient.findMany({ where: { subscriptionId }, orderBy: recipientOrder });
  return rows.map(toRecipientView);
}

function toRecipientView(rc: RecipientRow): SubscriptionRecipientView {
  return {
    id: rc.id,
    email: rc.email,
    type: rc.type,
    label: rc.label,
    invalidAt: rc.invalidAt?.toISOString() ?? null,
    invalidReason: rc.invalidReason,
    createdAt: rc.createdAt.toISOString(),
  };
}

function toView(s: SubscriptionRow): SubscriptionView {
  const issues: SubscriptionIssue[] = [];
  if (!s.active) issues.push('paused');
  if (!s.recipients.some((rc) => rc.type === 'to')) issues.push('no_primary_recipient');
  if (!subscribable(s.regulator.status, s.regulator.monitoringStatus)) issues.push('regulator_unavailable');
  return {
    regulatorKey: s.regulatorKey,
    entityName: s.entityName,
    briefingLanguage: s.briefingLanguage,
    audience: s.audience,
    effectiveAudience: s.audience ?? s.tenant.defaultAudience,
    active: s.active,
    activeFrom: s.activeFrom.toISOString(),
    recipients: s.recipients.map(toRecipientView),
    receiving: issues.length === 0,
    issues,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    regulator: toEntry(s.regulator),
  };
}
