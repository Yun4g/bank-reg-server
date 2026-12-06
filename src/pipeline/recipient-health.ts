import {
  Body,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { z } from 'zod';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession } from '../auth/session.guard';
import { EmailService } from '../common/email-service';
import { errMsg, escapeHtml } from '../common/text.utils';
import { guid, parseOr400 } from '../common/validation';
import { DB, Db } from '../db/database';
import { Public } from '../security/api-token.guard';

/** Brevo events that mean "stop sending to this address" (Phase 11). Soft bounces are ignored. */
export const INVALIDATING_EVENTS = new Set(['hard_bounce', 'invalid_email', 'blocked', 'spam', 'unsubscribed']);

const brevoEvent = z.object({ event: z.string(), email: z.string().email() }).passthrough();

export function secretMatches(expected: string, given: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class RecipientHealthService {
  private readonly log = new Logger('RecipientHealth');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() private readonly email?: EmailService,
  ) {}

  /**
   * Marks every recipient row with this address invalid, in every bank, and tells
   * each affected bank's admins. Returns how many rows changed. Idempotent:
   * already-invalid rows are left as they are and nobody is told twice.
   */
  async markInvalid(address: string, reason: string): Promise<number> {
    const email = address.trim().toLowerCase();
    const rows = await this.db.subscriptionRecipient.findMany({
      where: { email, invalidAt: null },
      select: { id: true, subscription: { select: { tenantId: true, regulatorKey: true, entityName: true } } },
    });
    if (!rows.length) return 0;
    await this.db.subscriptionRecipient.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { invalidAt: new Date(), invalidReason: reason.slice(0, 200) },
    });
    const byTenant = new Map<string, string[]>();
    for (const r of rows) {
      const list = byTenant.get(r.subscription.tenantId) ?? [];
      list.push(r.subscription.entityName ?? r.subscription.regulatorKey);
      byTenant.set(r.subscription.tenantId, list);
    }
    for (const [tenantId, subs] of byTenant) {
      await this.db.auditLog.create({ data: { actor: 'brevo', action: 'recipient.invalidated', tenantId, details: { email, reason, subscriptions: subs } } });
      await this.notify(tenantId, email, reason, subs);
    }
    this.log.warn(`${email} marked invalid (${reason}) on ${rows.length} subscription(s).`);
    return rows.length;
  }

  private async notify(tenantId: string, email: string, reason: string, subs: string[]) {
    if (!this.email) return;
    const admins = await this.db.tenantUser.findMany({ where: { tenantId, role: 'admin', status: 'active' }, select: { email: true } });
    const to = admins.map((a) => a.email).filter((a) => a !== email);
    if (!to.length) return;
    try {
      await this.email.sendMessage({
        to,
        subject: `A briefing recipient can no longer receive email: ${email}`,
        html: `<p>Our email service reported <b>${escapeHtml(reason.replace(/_/g, ' '))}</b> for <b>${escapeHtml(email)}</b>.</p>
<p>Briefings are no longer sent to this address for: ${subs.map(escapeHtml).join(', ')}.</p>
<p>Correct or remove the address in your subscription settings. If the address is fine again, an admin can re-enable it.</p>`,
        tags: ['recipient-invalid'],
      });
    } catch (e) {
      this.log.error(`Could not notify tenant ${tenantId} admins: ${errMsg(e)}`);
    }
  }

  async clear(id: string, actor: string, tenantId?: string) {
    const r = await this.db.subscriptionRecipient.findUnique({ where: { id }, select: { id: true, email: true, subscription: { select: { tenantId: true } } } });
    if (!r || (tenantId && r.subscription.tenantId !== tenantId)) throw new NotFoundException(`No recipient with id ${id}`);
    await this.db.$transaction([
      this.db.subscriptionRecipient.update({ where: { id }, data: { invalidAt: null, invalidReason: null } }),
      this.db.auditLog.create({ data: { actor, action: 'recipient.revalidated', tenantId: r.subscription.tenantId, details: { id, email: r.email } } }),
    ]);
    return { id, email: r.email, invalidAt: null };
  }
}

/**
 * Brevo transactional webhook (Phase 11). Configure in Brevo with the URL
 * https://<api>/webhooks/brevo and a header `x-webhook-secret: <BREVO_WEBHOOK_SECRET>`
 * (or `?token=<secret>` if custom headers are not available), events: hard bounce,
 * invalid email, blocked, spam, unsubscribed. Refused when no secret is configured.
 */

@Controller('webhooks')
export class BrevoWebhookController {
  constructor(private readonly health: RecipientHealthService) {}

  @Post('brevo')
  @Public()
  @HttpCode(200)
  async brevo(@Body() body: unknown, @Headers('x-webhook-secret') header?: string, @Query('token') token?: string) {
    const secret = process.env.BREVO_WEBHOOK_SECRET ?? '';
    if (!secret) throw new ServiceUnavailableException('Webhook not configured');
    if (!secretMatches(secret, header) && !secretMatches(secret, token)) throw new UnauthorizedException();
    let changed = 0;
    let ignored = 0;
    for (const raw of Array.isArray(body) ? body : [body]) {
      const e = brevoEvent.safeParse(raw);
      if (!e.success || !INVALIDATING_EVENTS.has(e.data.event)) {
        ignored++;
        continue;
      }
      changed += await this.health.markInvalid(e.data.email, e.data.event);
    }
    return { changed, ignored };
  }
}


@Controller()
export class RecipientRevalidateController {
  constructor(private readonly health: RecipientHealthService) {}

  @Post('admin/recipients/:id/revalidate')
  @RequireSession('platform-admin')
  @HttpCode(200)
  admin(@Param('id') id: string, @CurrentViewer() viewer: Viewer) {
    return this.health.clear(parseOr400(guid, id), viewer.email);
  }

  @Post('me/recipients/:id/revalidate')
  @RequireSession('tenant-admin')
  @HttpCode(200)
  tenant(@Param('id') id: string, @CurrentViewer() viewer: Viewer) {
    if (!viewer.tenant) throw new ForbiddenException();
    return this.health.clear(parseOr400(guid, id), viewer.email, viewer.tenant.id);
  }
}
