import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import { Viewer } from './auth.types';
import { readSessionCookie } from './session-cookie';

export { SESSION_COOKIE } from './session-cookie';
const ACCESS = 'auth:access';

/**
 * Who may call a route, decided on the server from the session:
 *   signed-in      any valid session (platform admin or tenant user)
 *   tenant         a tenant user; the tenant comes from the session, never the request
 *   tenant-admin   a tenant user with role 'admin'
 *   platform-admin a platform administrator
 */
export type Access = 'signed-in' | 'tenant' | 'tenant-admin' | 'platform-admin';

export interface RequestWithViewer extends Request {
  viewer?: Viewer;
}


@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS, [context.getHandler(), context.getClass()]) ?? 'signed-in';
    const req = context.switchToHttp().getRequest<RequestWithViewer>();
    const token = readSessionCookie(req);
    if (!token || token.length > 4000) throw new UnauthorizedException('Not signed in.');

    const session = await this.auth.session(token);
    if (session.status !== 'ok') throw new ForbiddenException('Your access to this platform has been removed or suspended.');
    const viewer = session.viewer;

    const allowed =
      access === 'signed-in' ||
      (access === 'platform-admin' && viewer.isPlatformAdmin) ||
      (access === 'tenant' && viewer.tenant !== null) ||
      (access === 'tenant-admin' && viewer.tenant !== null && viewer.role === 'admin');
    if (!allowed) throw new ForbiddenException('You do not have permission to do this.');

    req.viewer = viewer;
    return true;
  }
}

/** Requires a session with the given access level. */
export const RequireSession = (access: Access = 'signed-in') =>
  applyDecorators(SetMetadata(ACCESS, access), UseGuards(SessionGuard));

/** The signed-in person, as resolved by SessionGuard. */
export const CurrentViewer = createParamDecorator((_data: unknown, ctx: ExecutionContext): Viewer => {
  const viewer = ctx.switchToHttp().getRequest<RequestWithViewer>().viewer;
  if (!viewer) throw new UnauthorizedException('Not signed in.');
  return viewer;
});

/** The tenant id of a tenant viewer (routes guarded with 'tenant' or 'tenant-admin'). */
export function tenantIdOf(viewer: Viewer): string {
  if (!viewer.tenant) throw new ForbiddenException('This action is for tenant users.');
  return viewer.tenant.id;
}
