import { Inject, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { DB, Db } from '../db/database';
import { TenantRole } from '../db/schema';
import { Prisma } from '../generated/prisma/client';
import { authConfig } from './auth.config';
import { AuthTokens, MagicLinkClaims } from './auth-tokens.service';
import { IssuedSession, LoginKind, SessionResult } from './auth.types';
import { LinkForEmail, MagicLinkMailer } from './magic-link.mailer';

const LINK_INVALID = 'This sign-in link is invalid, already used or expired.';
const RATE_WINDOW_MS = 15 * 60_000;


@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');
  
  private readonly requests = new Map<string, number[]>();

  constructor(
    @Inject(DB) private readonly maybeDb: Db | null,
    private readonly tokens: AuthTokens,
    private readonly mailer: MagicLinkMailer,
  ) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  
  resetRateLimits(): void {
    this.requests.clear();
  }

  /** True when this email has asked for too many links recently. Records this request otherwise. */
  private rateLimited(email: string, now: number): boolean {
    const recent = (this.requests.get(email) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    if (recent.length >= authConfig().maxLinksPer15Min) {
      this.requests.set(email, recent);
      return true;
    }
    recent.push(now);
    this.requests.set(email, recent);
    
    if (this.requests.size > 10_000) {
      for (const [k, v] of this.requests) if (!v.some((t) => t > now - RATE_WINDOW_MS)) this.requests.delete(k);
    }
    return false;
  }

  async requestLink(email: string, kind: LoginKind): Promise<void> {
    const cfg = authConfig();
    const now = Date.now();

    const  existingEmail = email.trim().toLowerCase();

    const checkUser = await this.db.tenantUser.findFirst({
      where: { email: existingEmail, status: 'active', tenant: { status: 'active' } },
      select: { email: true },
    });

    if (!checkUser && kind === 'tenant') {
        throw new UnauthorizedException(`No active user with email ${existingEmail} for tenant login.`);
    }
       

    if (this.rateLimited(email, now)) {
      this.log.warn(`Too many sign-in links requested for ${email}; not sending another yet.`);
      return;
    }

    let targets: Array<{ tenantId: string | null; label: string }>;
    if (kind === 'platform') {
      targets = cfg.platformAdmins.includes(email) ? [{ tenantId: null, label: 'Platform administration' }] : [];
    } else {
      const memberships = await this.db.tenantUser.findMany({
        where: { email, status: 'active', tenant: { status: 'active' } },
        select: { tenant: { select: { id: true, name: true } } },
        orderBy: { tenant: { name: 'asc' } },
      });
      targets = memberships.map((m) => ({ tenantId: m.tenant.id, label: m.tenant.name }));
    }
    if (!targets.length) {
      this.log.log(`Sign-in link requested for ${email} (${kind}), who has no access. Nothing sent.`);
      return;
    }

    const links: LinkForEmail[] = [];
    for (const t of targets) {
      const { token } = await this.tokens.signMagicLink({ sub: email, kind, tid: t.tenantId });
      const params = new URLSearchParams({ token });
      if (kind === 'platform') params.set('as', 'admin');
      links.push({ url: `${cfg.webAppUrl}/signin/verify?${params.toString()}`, label: t.label });
    }

    try {
      await this.mailer.send(email, links, Math.round(cfg.linkTtlMs / 60_000));
    } catch (e) {
      this.log.error(`Could not send the sign-in link to ${email}: ${(e as Error).message}`);
    }
  }


  async verify(token: string): Promise<IssuedSession> {
    const { claims: c, expiresAt } = await this.tokens.verify<MagicLinkClaims>('magic-link', token, LINK_INVALID);
    const validKind = c.kind === 'platform' ? c.tid === null : c.kind === 'tenant' && typeof c.tid === 'string';
    if (typeof c.sub !== 'string' || typeof c.jti !== 'string' || !validKind) throw new UnauthorizedException(LINK_INVALID);

  
    await this.db.consumedToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    try {
      await this.db.consumedToken.create({ data: { jti: c.jti, expiresAt } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new UnauthorizedException(LINK_INVALID);
      throw e;
    }


    const access = await this.resolve(c.sub, c.kind, c.tid);
    if (access.status !== 'ok') throw new UnauthorizedException(LINK_INVALID);

    const session = await this.tokens.signSession({ sub: c.sub, kind: c.kind, tid: c.tid });
    return { token: session.token, expiresAt: session.expiresAt, kind: c.kind };
  }

  /** Signs a session for someone whose access was just checked (e.g. invitation accepted). */
  async issueSession(email: string, kind: LoginKind, tenantId: string | null): Promise<IssuedSession> {
    const session = await this.tokens.signSession({ sub: email, kind, tid: tenantId });
    return { token: session.token, expiresAt: session.expiresAt, kind };
  }

  /** Who the session cookie belongs to, re-checked against the database. */
  async session(token: string): Promise<SessionResult> {
    if (!token) throw new UnauthorizedException('Not signed in.');
    const c = await this.tokens.verifySession(token);
    return this.resolve(c.sub, c.kind, c.tid);
  }

  private async resolve(email: string, kind: LoginKind, tenantId: string | null): Promise<SessionResult> {
    if (kind === 'platform') {
      if (!authConfig().platformAdmins.includes(email)) {
        return { status: 'denied', kind, reason: 'not-registered', email };
      }
      return {
        status: 'ok',
        kind,
        viewer: {
          email,
          name: email,
          role: 'platform_admin',
          isPlatformAdmin: true,
          canRun: true,
          tenant: null,
          regulators: 'all',
        },
      };
    }

    const user = tenantId
      ? await this.db.tenantUser.findUnique({
          where: { tenantId_email: { tenantId, email } },
          include: {
            tenant: { include: { subscriptions: { select: { regulatorKey: true }, orderBy: { regulatorKey: 'asc' } } } },
          },
        })
      : null;
    if (!user || user.status === 'invited') return { status: 'denied', kind, reason: 'not-registered', email };
    if (user.status === 'disabled') return { status: 'denied', kind, reason: 'suspended', email };
    if (user.tenant.status !== 'active') return { status: 'denied', kind, reason: 'suspended', email };

    const role = user.role as TenantRole;
    return {
      status: 'ok',
      kind,
      viewer: {
        email: user.email,
        name: user.displayName || user.email,
        role,
        isPlatformAdmin: false,
        canRun: role === 'admin',
        tenant: { id: user.tenant.id, name: user.tenant.name, slug: user.tenant.slug },
        regulators: user.tenant.subscriptions.map((r) => r.regulatorKey),
      },
    };
  }
}
