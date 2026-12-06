import 'dotenv/config';
import { createDb, Db } from './database';

/** Days kept, per table. 0 means keep forever. Override with the env vars named here. */
export interface RetentionPolicy {
  runs: number; // RETENTION_RUNS_DAYS
  aiUsage: number; // RETENTION_AI_USAGE_DAYS
  auditLog: number; // RETENTION_AUDIT_DAYS
  deliveryRecipients: number; // RETENTION_DELIVERY_RECIPIENTS_DAYS
}

const days = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && process.env[name] !== '' && process.env[name] !== undefined ? n : fallback;
};

export function retentionPolicy(): RetentionPolicy {
  return {
    runs: days('RETENTION_RUNS_DAYS', 730),
    aiUsage: days('RETENTION_AI_USAGE_DAYS', 400),
    auditLog: days('RETENTION_AUDIT_DAYS', 2555),
    deliveryRecipients: days('RETENTION_DELIVERY_RECIPIENTS_DAYS', 0),
  };
}

const before = (d: number, now: Date) => new Date(now.getTime() - d * 86_400_000);

/**
 * Phase 12 retention purge. Dry run unless apply is true. What it never deletes:
 * publications (they are how a re-run knows what was already seen), deliveries and
 * decisions (each bank's briefing archive), tenants, users and subscriptions.
 * Old deliveries can instead have their recipient lists blanked (personal data),
 * keeping subject, status and content.
 */
export async function purge(db: Db, opts: { apply?: boolean; policy?: RetentionPolicy; now?: Date } = {}) {
  const p = opts.policy ?? retentionPolicy();
  const now = opts.now ?? new Date();
  const runsWhere = { startedAt: { lt: before(p.runs, now) } };
  const usageWhere = { createdAt: { lt: before(p.aiUsage, now) } };
  const auditWhere = { createdAt: { lt: before(p.auditLog, now) } };
  const tokenWhere = { expiresAt: { lt: now } };
  const recipWhere = { sentAt: { lt: before(p.deliveryRecipients, now) }, NOT: { toRecipients: { isEmpty: true } } };

  const counts = {
    runs: p.runs ? await db.run.count({ where: runsWhere }) : 0,
    aiUsage: p.aiUsage ? await db.aiUsage.count({ where: usageWhere }) : 0,
    auditLog: p.auditLog ? await db.auditLog.count({ where: auditWhere }) : 0,
    expiredTokens: await db.consumedToken.count({ where: tokenWhere }),
    deliveryRecipientsBlanked: p.deliveryRecipients ? await db.delivery.count({ where: recipWhere }) : 0,
  };
  if (!opts.apply) return { applied: false, policy: p, counts };

  if (p.runs) await db.run.deleteMany({ where: runsWhere });
  if (p.aiUsage) await db.aiUsage.deleteMany({ where: usageWhere });
  if (p.auditLog) await db.auditLog.deleteMany({ where: auditWhere });
  await db.consumedToken.deleteMany({ where: tokenWhere });
  if (p.deliveryRecipients) await db.delivery.updateMany({ where: recipWhere, data: { toRecipients: [], ccRecipients: [] } });
  await db.auditLog.create({ data: { actor: 'retention', action: 'retention.purge', details: { policy: { ...p }, counts } } });
  return { applied: true, policy: p, counts };
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = createDb(url);
  try {
    const r = await purge(db, { apply: process.argv.includes('--apply') });
    console.log(JSON.stringify(r, null, 2));
    if (!r.applied) console.log('Dry run: nothing deleted. Add --apply to purge.');
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
