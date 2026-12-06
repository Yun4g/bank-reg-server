import 'dotenv/config';
import { RegulatorConfig } from '../config/regulator.types';
import { REGULATORS } from '../config/regulators.config';
import { SUBSIDIARY_MAILBOXES } from '../config/app.config';
import { createDb, Db } from './database';

export interface LegacyTenantOptions {
  slug: string;
  name: string;
  legalName?: string;
  hqCountryCode?: string;
  /** Optional first admin; invited (not active) so they accept by email. */
  adminEmail?: string;
  /** tenant_branding: keeps today's email look as data instead of code. */
  primaryColor?: string;
  footerText?: string;
  dryRun?: boolean;
  regulators?: Record<string, RegulatorConfig>;
  mailboxes?: Record<string, string>;
  groupRecipients?: string;
  groupCc?: string;
  reviewRecipients?: string;
}

export interface LegacyTenantPlan {
  tenant: { slug: string; name: string; created: boolean };
  subscriptions: Array<{ regulatorKey: string; entityName: string; to: string[]; cc: string[]; review: string[]; active: boolean }>;
  missingRegulators: string[];
}

const split = (s: string | undefined) =>
  [...new Set((s ?? '').split(/[;,]/).map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))];

/**
 * Cut-over step M2 (Phase 5): turns today's single-bank configuration into tenant #1.
 * One subscription per legacy regulator (entity = its subsidiary name), recipients
 * from SUBSIDIARY_MAILBOXES (to), GROUP_CC (cc) and GROUP_REVIEW_RECIPIENTS (review).
 * The bank's identity comes from the command line, not from code. Idempotent:
 * existing subscriptions and recipients are kept, missing ones added.
 *
 *   npm run legacy-tenant:import -- --slug=<slug> --name="<Bank name>" --dry-run
 *
 * New subscriptions start now (activeFrom), so nothing already sent by the legacy
 * pipeline is sent again.
 */
export async function importLegacyTenant(db: Db, o: LegacyTenantOptions): Promise<LegacyTenantPlan> {
  const regulators = o.regulators ?? REGULATORS;
  const mailboxes = o.mailboxes ?? SUBSIDIARY_MAILBOXES;
  const groupTo = split(o.groupRecipients ?? process.env.GROUP_RECIPIENTS);
  const cc = split(o.groupCc ?? process.env.GROUP_CC);
  const review = split(o.reviewRecipients ?? process.env.GROUP_REVIEW_RECIPIENTS);

  const existing = await db.tenant.findUnique({ where: { slug: o.slug } });
  const plan: LegacyTenantPlan = { tenant: { slug: o.slug, name: o.name, created: !existing }, subscriptions: [], missingRegulators: [] };
  for (const key of Object.keys(regulators).sort()) {
    if (!(await db.regulator.findUnique({ where: { key }, select: { key: true } }))) {
      plan.missingRegulators.push(key);
      continue;
    }
    const to = split(mailboxes[key]).length ? split(mailboxes[key]) : groupTo;
    plan.subscriptions.push({
      regulatorKey: key,
      entityName: regulators[key].subsidiary,
      to,
      cc: cc.filter((e) => !to.includes(e)),
      review,
      active: to.length > 0,
    });
  }
  if (o.dryRun) return plan;

  await db.$transaction(async (tx) => {
    const tenant =
      existing ??
      (await tx.tenant.create({
        data: { slug: o.slug, name: o.name, legalName: o.legalName ?? null, hqCountryCode: o.hqCountryCode ?? null },
      }));
    if (o.primaryColor || o.footerText) {
      await tx.tenantBranding.upsert({
        where: { tenantId: tenant.id },
        create: { tenantId: tenant.id, displayName: o.name, primaryColor: o.primaryColor ?? null, footerText: o.footerText ?? null },
        update: {},
      });
    }
    if (o.adminEmail) {
      await tx.tenantUser.upsert({
        where: { tenantId_email: { tenantId: tenant.id, email: o.adminEmail.toLowerCase() } },
        create: { tenantId: tenant.id, email: o.adminEmail.toLowerCase(), role: 'admin', status: 'invited', invitedAt: new Date() },
        update: {},
      });
    }
    for (const s of plan.subscriptions) {
      const sub = await tx.subscription.upsert({
        where: { tenantId_regulatorKey: { tenantId: tenant.id, regulatorKey: s.regulatorKey } },
        create: { tenantId: tenant.id, regulatorKey: s.regulatorKey, entityName: s.entityName, active: s.active, activeFrom: new Date() },
        update: {},
      });
      await tx.subscriptionRecipient.createMany({
        data: [
          ...s.to.map((email) => ({ subscriptionId: sub.id, email, type: 'to' as const, label: 'Legacy mailbox' })),
          ...s.cc.map((email) => ({ subscriptionId: sub.id, email, type: 'cc' as const, label: 'Legacy group CC' })),
          ...s.review.map((email) => ({ subscriptionId: sub.id, email, type: 'review' as const, label: 'Legacy reviewer' })),
        ],
        skipDuplicates: true,
      });
    }
    await tx.auditLog.create({
      data: { actor: 'import', action: 'tenant.legacy_import', tenantId: tenant.id, details: { subscriptions: plan.subscriptions.length } },
    });
  }, { timeout: 120_000 });
  return plan;
}

async function main() {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const slug = arg('slug');
  const name = arg('name');
  if (!slug || !name) throw new Error('Usage: --slug=<slug> --name="<Bank name>" [--legal-name=] [--hq=NG] [--admin=] [--primary=#RRGGBB] [--footer=] [--dry-run]');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const db = createDb(url);
  try {
    const plan = await importLegacyTenant(db, {
      slug,
      name,
      legalName: arg('legal-name'),
      hqCountryCode: arg('hq'),
      adminEmail: arg('admin'),
      primaryColor: arg('primary'),
      footerText: arg('footer'),
      dryRun: process.argv.includes('--dry-run'),
    });
    console.log(`Tenant ${plan.tenant.slug} (${plan.tenant.name}) ${plan.tenant.created ? 'will be created' : 'exists'}`);
    for (const s of plan.subscriptions) {
      console.log(`  ${s.regulatorKey.padEnd(14)} ${s.active ? 'active' : 'PAUSED (no recipients)'}  to=${s.to.length} cc=${s.cc.length} review=${s.review.length}  ${s.entityName}`);
    }
    for (const k of plan.missingRegulators) console.warn(`  missing regulator row: ${k} (run npm run regulators:import)`);
    console.log(process.argv.includes('--dry-run') ? 'Dry run: nothing written.' : 'Done.');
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
