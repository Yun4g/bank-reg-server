import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { DB, Db, Tx } from '../db/database';
import { authConfig } from './auth.config';
import { AuthTokens } from './auth-tokens.service';
import { AuthService } from './auth.service';
import { IssuedSession } from './auth.types';
import { AcceptInvitationDto, InvitationPreview } from './dto/invitation.dto';
import { MagicLinkMailer } from './magic-link.mailer';

/** An invitation signed inside a transaction, emailed once the transaction commits. */
export interface PendingInvitation {
  email: string;
  tenantName: string;
  url: string;
  expiresAt: Date;
}


interface InvitationClaims {
  sub: string;
  tid: string;
  email: string;
  ver: number;
}

const INVALID = 'This invitation is invalid, already used or expired.';


@Injectable()
export class InvitationService {
  private readonly log = new Logger('Invitations');

  constructor(
    @Inject(DB) private readonly maybeDb: Db | null,
    private readonly tokens: AuthTokens,
    private readonly auth: AuthService,
    private readonly mailer: MagicLinkMailer,
  ) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }


  async issue( tx: Tx, tenant: { id: string; name: string }, user: { id: string; email: string },
  ): Promise<PendingInvitation> {
    const cfg = authConfig();
    const invitedAt = new Date();
    await tx.tenantUser.update({ where: { id: user.id }, data: { invitedAt } });

    const claims: InvitationClaims = { sub: user.id, tid: tenant.id, email: user.email, ver: invitedAt.getTime() };
    const { token, expiresAt } = await this.tokens.sign('invitation', claims, cfg.invitationTtlMs);
    const url = `${cfg.webAppUrl}/onboarding/accept?${new URLSearchParams({ token }).toString()}`;
    return { email: user.email, tenantName: tenant.name, url, expiresAt };
  }


  async send(inv: PendingInvitation): Promise<boolean> {
    try {
      await this.mailer.sendInvitation(inv.email, inv.tenantName, inv.url, Math.round(authConfig().invitationTtlMs / 3_600_000));
      
      return true;
    } catch (e) {
      this.log.error(`Could not send the invitation to ${inv.email}: ${(e as Error).message}`);
      return false;
    }
  }

  private async verifyToken(token: string): Promise<InvitationClaims & { exp: number }> {
    const { claims: c, expiresAt } = await this.tokens.verify<InvitationClaims>('invitation', token, INVALID);
    if (typeof c.sub !== 'string' || typeof c.tid !== 'string' || typeof c.email !== 'string' || typeof c.ver !== 'number') {
      throw new UnauthorizedException(INVALID);
    }
    return { ...c, exp: Math.floor(expiresAt.getTime() / 1000) };
  }

  async preview(token: string): Promise<InvitationPreview> {
    const c = await this.verifyToken(token);
    const user = await this.db.tenantUser.findUnique({
      where: { id: c.sub },
      include: { tenant: { select: { name: true, slug: true, status: true } } },
    });
    if (!user || user.tenantId !== c.tid || user.email !== c.email || user.status !== 'invited' || user.invitedAt?.getTime() !== c.ver) {
      throw new UnauthorizedException(INVALID);
    }
    if (user.tenant.status !== 'active') throw new ForbiddenException('This organisation is suspended.');
    return {
      email: user.email,
      role: user.role,
      tenant: { name: user.tenant.name, slug: user.tenant.slug },
      expiresAt: new Date(c.exp * 1000).toISOString(),
    };
  }

 
  /** Activates the invited user; the controller puts the returned session in the cookie. */
  async accept(input: AcceptInvitationDto): Promise<IssuedSession> {
    const c = await this.verifyToken(input.token);
    const now = new Date();

    await this.db.$transaction(async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: c.tid }, select: { status: true } });
      if (!tenant) throw new UnauthorizedException(INVALID);
      if (tenant.status !== 'active') throw new ForbiddenException('This organisation is suspended.');


      const activated = await tx.tenantUser.updateMany({
        where: { id: c.sub, tenantId: c.tid, email: c.email, status: 'invited', invitedAt: new Date(c.ver) },
        data: {
          status: 'active',
          activatedAt: now,
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        },
      });
      if (activated.count !== 1) throw new UnauthorizedException(INVALID);

      const user = await tx.tenantUser.findUniqueOrThrow({ where: { id: c.sub }, select: { role: true } });
      await tx.auditLog.create({
        data: { actor: c.email, action: 'user.invitation_accepted', tenantId: c.tid, details: { role: user.role } },
      });
    });

    return this.auth.issueSession(c.email, 'tenant', c.tid);
  }
}
