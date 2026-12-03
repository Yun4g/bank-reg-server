import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { authConfig } from './auth.config';
import { LoginKind } from './auth.types';
import { newJti } from './tokens';

/**
 * Every token the API issues is an HS256 JWT signed with JWT_SECRET. Each kind
 * has its own audience, so one can never be used as another:
 *
 *   session     the signed-in person, in the HttpOnly session cookie
 *   magic-link  emailed sign-in link (made single use by ConsumedToken)
 *   invitation  emailed invitation (made single use by the user's status)
 */
export const ISSUER = 'regulatory-monitor';
export type TokenAudience = 'session' | 'magic-link' | 'invitation';

/** The signed-in person. Access is re-checked against the database on every request. */
export interface SessionClaims {
  /** Email, lower case. */
  sub: string;
  kind: LoginKind;
  /** Tenant id for kind 'tenant'; null for platform admins. */
  tid: string | null;
}

export interface MagicLinkClaims extends SessionClaims {
  jti: string;
}

export interface Verified<T> {
  claims: T;
  /** Expiry, from the token's `exp`. */
  expiresAt: Date;
}

@Injectable()
export class AuthTokens {
  constructor(private readonly jwt: JwtService) {}

  private secret(): string {
    const secret = authConfig().jwtSecret;
    if (!secret) throw new ServiceUnavailableException('JWT_SECRET is not configured (at least 32 characters).');
    return secret;
  }

  /** Signs claims for one audience; returns the token and its expiry. */
  async sign(audience: TokenAudience, claims: object, ttlMs: number): Promise<{ token: string; expiresAt: Date }> {
    const ttlSeconds = Math.max(1, Math.round(ttlMs / 1000));
    const token = await this.jwt.signAsync({ ...claims }, {
      secret: this.secret(),
      algorithm: 'HS256',
      audience,
      issuer: ISSUER,
      expiresIn: ttlSeconds,
    });
    return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

 
  async verify<T extends object>(audience: TokenAudience, token: string, message: string): Promise<Verified<T>> {
    const secret = this.secret();
    try {
      const c = await this.jwt.verifyAsync<T & { exp: number }>(token, {
        secret,
        algorithms: ['HS256'],
        audience,
        issuer: ISSUER,
      });
      return { claims: c, expiresAt: new Date(c.exp * 1000) };
    } catch {
      throw new UnauthorizedException(message);
    }
  }

  signSession(claims: SessionClaims) {
    return this.sign('session', claims, authConfig().sessionTtlMs);
  }

  async verifySession(token: string): Promise<SessionClaims> {
    const { claims: c } = await this.verify<SessionClaims>('session', token, 'Not signed in.');
    const validKind = c.kind === 'platform' ? c.tid === null : c.kind === 'tenant' && typeof c.tid === 'string';
    if (typeof c.sub !== 'string' || !validKind) throw new UnauthorizedException('Not signed in.');
    return { sub: c.sub, kind: c.kind, tid: c.tid };
  }

  signMagicLink(claims: SessionClaims) {
    return this.sign('magic-link', { ...claims, jti: newJti() }, authConfig().linkTtlMs);
  }
}
