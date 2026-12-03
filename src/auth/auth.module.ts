import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthTokens } from './auth-tokens.service';
import { AuthService } from './auth.service';
import { InvitationService } from './invitation.service';
import { InvitationsController } from './invitations.controller';
import { EmailService } from '../common/email-service';
import { MagicLinkMailer } from './magic-link.mailer';
import { SessionGuard } from './session.guard';

@Module({
  // The key and options are passed per call (see AuthTokens).
  imports: [JwtModule.register({})],
  controllers: [AuthController, InvitationsController],
  providers: [AuthTokens, AuthService, InvitationService, MagicLinkMailer, EmailService, SessionGuard],
  exports: [AuthService, InvitationService, SessionGuard],
})
export class AuthModule {}
