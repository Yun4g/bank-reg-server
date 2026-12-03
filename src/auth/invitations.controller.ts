import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { parseOr400 } from '../common/validation';
import { VerifyResult } from './auth.types';
import { acceptInvitationSchema, InvitationPreview, previewInvitationSchema } from './dto/invitation.dto';
import { InvitationService } from './invitation.service';
import { setSessionCookie } from './session-cookie';

/**
 * Invitation acceptance. No session is needed (the person has none yet); the
 * invitation JWT is the proof. Like the rest of /auth, these still need the
 * API token.
 */
@Controller('auth/invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationService) {}

  /** Who the invitation is for, so the page can show it. Changes nothing. */
  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: unknown): Promise<InvitationPreview> {
    return this.invitations.preview(parseOr400(previewInvitationSchema, body).token);
  }

  /** Activates the invited user and sets the HttpOnly session cookie. */
  @Post('accept')
  @HttpCode(200)
  async accept(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<VerifyResult> {
    const session = await this.invitations.accept(parseOr400(acceptInvitationSchema, body));
    setSessionCookie(res, session.token, session.expiresAt);
    return { expiresAt: session.expiresAt.toISOString(), kind: session.kind };
  }
}
