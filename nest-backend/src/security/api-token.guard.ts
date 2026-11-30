import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

export const API_TOKEN_HEADER = 'x-api-token';
const IS_PUBLIC = 'monitor:isPublic';

/** Marks a route that does not need the API token (only GET /health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Constant-time token comparison. Both values are hashed first so that the
 * comparison takes the same time whatever their lengths, and so the length of
 * the real token is not leaked either.
 */
export function tokensMatch(provided: string, expected: string): boolean {
  if (!expected) return false;
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * Global guard: every route needs `x-api-token: <MONITOR_API_TOKEN>` unless it
 * is marked @Public(). Fails closed: with no token configured, every protected
 * route is refused (main.ts also refuses to start in that state).
 */
@Injectable()
export class ApiTokenGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const expected = process.env.MONITOR_API_TOKEN ?? '';
    const request = context.switchToHttp().getRequest<Request>();
    const provided = request.headers[API_TOKEN_HEADER];
    if (typeof provided !== 'string' || !tokensMatch(provided, expected)) {
      throw new UnauthorizedException(`Invalid or missing ${API_TOKEN_HEADER}`);
    }
    return true;
  }
}
