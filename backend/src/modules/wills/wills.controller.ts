import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { WillsService } from './wills.service';
import { ClauseDto, CreateWillDto, CreateWillVersionDto, FinalizeVersionDto, RequestChangesDto, UpdateWillVersionDto } from './wills.dto';
import { CurrentUser, RequireStepUp } from '../../common/decorators';

@ApiTags('Wills')
@ApiBearerAuth()
@Controller('api/v1')
export class WillsController {
  constructor(private readonly wills: WillsService) {}

  @Post('wills')
  @ApiOperation({ summary: 'Create the estate\'s will with an empty version 1 draft' })
  createWill(@CurrentUser('id') userId: string, @Body() dto: CreateWillDto) {
    return this.wills.createWill(userId, dto);
  }

  @Get('estates/:estateId/will')
  @ApiOperation({ summary: 'The estate\'s will and its version timeline (scoped to the caller\'s role)' })
  getEstateWill(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.wills.getEstateWill(userId, estateId);
  }

  @Post('wills/:willId/versions')
  @ApiOperation({ summary: 'Create a new draft version (a copy of the latest unless content is supplied)' })
  createVersion(@CurrentUser('id') userId: string, @Param('willId') willId: string, @Body() dto: CreateWillVersionDto) {
    return this.wills.createVersion(userId, willId, dto);
  }

  @Get('versions/:versionId')
  @ApiOperation({ summary: 'A will version: content, clauses, attestations, integrity and blockchain state' })
  getVersion(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.getVersion(userId, versionId);
  }

  @Patch('versions/:versionId')
  @ApiOperation({ summary: 'Save a draft (autosave). Finalized versions return 409 WILL_FINALIZED.' })
  updateDraft(@CurrentUser('id') userId: string, @Param('versionId') versionId: string, @Body() dto: UpdateWillVersionDto) {
    return this.wills.updateDraft(userId, versionId, dto);
  }

  @Delete('versions/:versionId')
  @ApiOperation({ summary: 'Discard a draft. Finalized versions can never be deleted.' })
  deleteDraft(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.deleteDraft(userId, versionId);
  }

  @Post('versions/:versionId/clauses')
  @ApiOperation({ summary: 'Append one clause to a draft' })
  addClause(@CurrentUser('id') userId: string, @Param('versionId') versionId: string, @Body() dto: ClauseDto) {
    return this.wills.addClause(userId, versionId, dto);
  }

  @Post('versions/:versionId/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit a draft for advocate review and witness attestation' })
  submit(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.submitForVerification(userId, versionId);
  }

  @Post('versions/:versionId/request-changes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Advocate returns the version to draft with a review comment' })
  requestChanges(@CurrentUser('id') userId: string, @Param('versionId') versionId: string, @Body() dto: RequestChangesDto) {
    return this.wills.requestChanges(userId, versionId, dto.comment);
  }

  @Get('versions/:versionId/readiness')
  @ApiOperation({ summary: 'Finalization checklist evaluated against the active estate policy' })
  readiness(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.readiness(userId, versionId);
  }

  @Post('versions/:versionId/finalize')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true, description: 'Step-up proof from POST /auth/step-up' })
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiOperation({ summary: 'Finalize a version: freeze it, assign its SHA-256, make it active and queue the blockchain anchor (not awaited).' })
  finalize(@CurrentUser('id') userId: string, @Param('versionId') versionId: string, @Body() dto: FinalizeVersionDto, @Headers('idempotency-key') key?: string) {
    return this.wills.finalizeVersion(userId, versionId, dto, key);
  }

  @Post('versions/:versionId/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Recompute the finalized version\'s SHA-256 from stored data and compare' })
  verifyIntegrity(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.verifyIntegrity(userId, versionId);
  }

  @Get('versions/:versionId/blockchain-proof')
  @ApiOperation({ summary: 'Recorded blockchain anchor state for a finalized version (PENDING is never shown as CONFIRMED)' })
  blockchainProof(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.getBlockchainProof(userId, versionId);
  }

  @Post('versions/:versionId/blockchain-proof/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Read the chain now and compare the anchored hash with the version hash' })
  verifyBlockchainProof(@CurrentUser('id') userId: string, @Param('versionId') versionId: string) {
    return this.wills.verifyBlockchainProof(userId, versionId);
  }
}
