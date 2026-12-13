import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttestationsService } from './attestations.service';
import { CreateAttestationDto } from './attestations.dto';
import { AuthUser, CurrentUser, Public } from '../../common/decorators';
import { DomainException } from '../../common/exceptions';

@ApiTags('Attestations')
@ApiBearerAuth()
@Controller('api/v1')
export class AttestationsController {
  constructor(private readonly attestations: AttestationsService) {}

  @Post('versions/:versionId/attestations')
  @ApiHeader({ name: 'x-step-up-token', required: false, description: 'Required to accept with method STEP_UP' })
  @ApiOperation({ summary: 'Witness attestation / advocate acknowledgement for one specific version and content hash' })
  create(@CurrentUser() user: AuthUser, @Param('versionId') versionId: string, @Body() dto: CreateAttestationDto) {
    return this.attestations.create(user, versionId, dto);
  }

  @Get('versions/:versionId/attestations')
  @ApiOperation({ summary: 'Attestations of a version (witnesses see only their own)' })
  list(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.attestations.list(userId, versionId);
  }

  @Get('versions/:versionId/attestation-message')
  @ApiOperation({ summary: 'Canonical statement to sign for WALLET_SIGNATURE or DIGITAL_SIGNATURE attestations' })
  message(@CurrentUser('id') userId: string, @Param('versionId') versionId: string, @Query('role') role: string) {
    if (role !== 'ADVOCATE' && role !== 'WITNESS') throw new DomainException('VALIDATION_FAILED', 'role must be ADVOCATE or WITNESS');
    return this.attestations.message(userId, versionId, role);
  }

  @Get('attestations/mine')
  @ApiOperation({ summary: 'Versions awaiting the caller\'s attestation and receipts of past attestations' })
  mine(@CurrentUser('id') userId: string) {
    return this.attestations.mine(userId);
  }

  @Post('attestations/:attestationId/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw your own attestation before the version is finalized' })
  revoke(@CurrentUser('id') userId: string, @Param('attestationId') attestationId: string) {
    return this.attestations.revoke(userId, attestationId);
  }

  @Public()
  @Post('webhooks/esign')
  @HttpCode(202)
  @ApiOperation({ summary: 'E-signature provider callback. Authenticated by an HMAC signature in x-esign-signature; de-duplicated by provider event id.' })
  esignWebhook(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-esign-signature') signature?: string) {
    return this.attestations.receiveESignWebhook(req.rawBody?.toString('utf8') ?? JSON.stringify(req.body ?? {}), signature);
  }

  @Get('attestations/:attestationId/verify-signature')
  @ApiOperation({ summary: 'Cryptographically verify the digital or wallet signature on an attestation' })
  verifySignature(@CurrentUser('id') userId: string, @Param('attestationId') attestationId: string) {
    return this.attestations.verifySignature(userId, attestationId);
  }
}
