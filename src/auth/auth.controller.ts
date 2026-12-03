import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { parseOr400 } from '../common/validation';
import { AuthService } from './auth.service';
import { requestLinkSchema, SessionResult, VerifyResult, verifySchema } from './auth.types';
import { clearSessionCookie, readSessionCookie, setSessionCookie } from './session-cookie';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Emails a sign-in link (a JWT). Always 202, so it does not reveal who has access. */
  @Post('magic-link')
  @HttpCode(202)
  async requestLink(@Body() body: unknown): Promise<{ ok: true }> {
    const { email, kind } = parseOr400(requestLinkSchema, body);
    await this.auth.requestLink(email, kind);
    return { ok: true };
  }

  /** Uses a sign-in link once and sets the HttpOnly session cookie. */
  @Post('verify')
  @HttpCode(200)
  async verify(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<VerifyResult> {
    const session = await this.auth.verify(parseOr400(verifySchema, body).token);
    setSessionCookie(res, session.token, session.expiresAt);
    return { expiresAt: session.expiresAt.toISOString(), kind: session.kind };
  }

  @Get('session')
  session(@Req() req: Request): Promise<SessionResult> {
    return this.auth.session(readSessionCookie(req));
  }

  /** Clears the cookie. The JWT is not stored, so there is nothing else to delete. */
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response): void {
    clearSessionCookie(res);
  }
}
