import { Controller, Get, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { IdentityService } from './kyc.service';
import { CurrentUser, Public } from '../../common/decorators';

@ApiTags('Identity / KYC')
@Controller('api/v1/kyc')
export class IdentityController {
  constructor(private readonly identity: IdentityService) {}

  @ApiBearerAuth()
  @Post('start')
  @ApiOperation({ summary: 'Start identity verification with the configured KYC provider' })
  start(@CurrentUser('id') userId: string) {
    return this.identity.start(userId);
  }

  @ApiBearerAuth()
  @Get('status')
  @ApiOperation({ summary: 'Identity verification status of the caller' })
  status(@CurrentUser('id') userId: string) {
    return this.identity.status(userId);
  }

  @Public()
  @Post('webhook')
  @HttpCode(202)
  @ApiOperation({ summary: 'KYC provider callback. Authenticated by an HMAC signature in x-kyc-signature; de-duplicated by provider event id.' })
  webhook(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-kyc-signature') signature?: string) {
    return this.identity.receiveWebhook(req.rawBody?.toString('utf8') ?? JSON.stringify(req.body ?? {}), signature);
  }
}
