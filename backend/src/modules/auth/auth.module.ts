import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { MfaService, TokenService } from './mfa.service';
import { OAuthController, OAuthService } from './oauth.service';

@Module({
  controllers: [AuthController, OAuthController],
  providers: [AuthService, TokenService, MfaService, OAuthService],
  exports: [AuthService],
})
export class AuthModule {}
