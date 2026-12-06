import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { parseOr400 } from '../common/validation';
import { AuthRateLimit } from '../security/rate-limit';
import { VerifyResult } from './auth.types';
import { acceptInvitationSchema, InvitationPreview, previewInvitationSchema } from './dto/invitation.dto';
import { InvitationService } from './invitation.service';
import { setSessionCookie } from './session-cookie';


@Controller('auth/invitations')
@AuthRateLimit()
export class InvitationsController {
  constructor(private readonly invitations: InvitationService) {}


  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: unknown): Promise<InvitationPreview> {
    return this.invitations.preview(parseOr400(previewInvitationSchema, body).token);
  }

 
  @Post('accept')
  @HttpCode(200)
  async accept(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<VerifyResult> {
    const session = await this.invitations.accept(parseOr400(acceptInvitationSchema, body));
    setSessionCookie(res, session.token, session.expiresAt);
    return { expiresAt: session.expiresAt.toISOString(), kind: session.kind };
  }
}
