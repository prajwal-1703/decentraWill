import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AssetsService } from './assets.service';
import { AllocationDto, CompleteTransferDto, CreateAssetDto, CreateTransferCaseDto, ReasonDto, SetAllocationsDto, UpdateAssetDto, UpdateTransferCaseDto } from './assets.dto';
import { AuthUser, CurrentUser, RequireStepUp } from '../../common/decorators';

@ApiTags('Assets & Transfer Cases')
@ApiBearerAuth()
@Controller('api/v1')
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Post('estates/:estateId/assets')
  @ApiOperation({ summary: 'Register an asset (physical, financial or blockchain-native)' })
  create(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Body() dto: CreateAssetDto) {
    return this.assets.create(userId, estateId, dto);
  }

  @Get('estates/:estateId/assets')
  @ApiOperation({ summary: 'Assets the caller may see (cursor paginated). Beneficiaries see only released assets and their own allocation.' })
  list(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    return this.assets.list(userId, estateId, { limit: limit ? Number(limit) : undefined, cursor });
  }

  @Get('assets/:assetId')
  @ApiOperation({ summary: 'Asset detail: ownership, evidence, allocation, transfer' })
  get(@CurrentUser('id') userId: string, @Param('assetId') assetId: string) {
    return this.assets.get(userId, assetId);
  }

  @Patch('assets/:assetId')
  @ApiOperation({ summary: 'Update an asset' })
  update(@CurrentUser('id') userId: string, @Param('assetId') assetId: string, @Body() dto: UpdateAssetDto) {
    return this.assets.update(userId, assetId, dto);
  }

  @Delete('assets/:assetId')
  @ApiOperation({ summary: 'Remove an asset that has no transfer cases (testator)' })
  remove(@CurrentUser('id') userId: string, @Param('assetId') assetId: string) {
    return this.assets.remove(userId, assetId);
  }

  @Put('assets/:assetId/allocations')
  @ApiOperation({ summary: 'Replace all beneficiary allocations of an asset (validated atomically; percentages cannot exceed 100%)' })
  setAllocations(@CurrentUser('id') userId: string, @Param('assetId') assetId: string, @Body() dto: SetAllocationsDto) {
    return this.assets.setAllocations(userId, assetId, dto.allocations);
  }

  @Post('assets/:assetId/allocations')
  @ApiOperation({ summary: 'Add one beneficiary allocation' })
  addAllocation(@CurrentUser('id') userId: string, @Param('assetId') assetId: string, @Body() dto: AllocationDto) {
    return this.assets.setAllocations(userId, assetId, [dto], false);
  }

  @Post('assets/:assetId/transfer-cases')
  @ApiOperation({ summary: 'Open a transfer case (executor, after controlled release). Physical assets get a PHYSICAL_LEGAL coordination case, never a blockchain transfer.' })
  createTransferCase(@CurrentUser('id') userId: string, @Param('assetId') assetId: string, @Body() dto: CreateTransferCaseDto) {
    return this.assets.createTransferCase(userId, assetId, dto);
  }

  @Get('estates/:estateId/transfer-cases')
  @ApiOperation({ summary: 'Transfer cases of an estate (beneficiaries see only their own)' })
  listTransferCases(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    return this.assets.listTransferCases(userId, estateId, { limit: limit ? Number(limit) : undefined, cursor });
  }

  @Get('transfer-cases/:caseId')
  @ApiOperation({ summary: 'One transfer case' })
  getTransferCase(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.assets.getTransferCase(userId, caseId);
  }

  @Patch('transfer-cases/:caseId')
  @ApiOperation({ summary: 'Edit a DRAFT transfer case (recipient wallet, amount, external reference)' })
  updateTransferCase(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: UpdateTransferCaseDto) {
    return this.assets.updateTransferCase(userId, caseId, dto);
  }

  @Post('transfer-cases/:caseId/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit for authorisation (opens a governance vote for policy-governed digital transfers)' })
  submit(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.assets.submit(userId, caseId);
  }

  @Post('transfer-cases/:caseId/approve')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiOperation({ summary: 'Advocate authorises a transfer case (step-up; cannot be the case\'s executor)' })
  approve(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.assets.approve(userId, caseId);
  }

  @Post('transfer-cases/:caseId/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'PHYSICAL_LEGAL: mark the external legal process as started' })
  start(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.assets.startExternal(userId, caseId);
  }

  @Post('transfer-cases/:caseId/complete')
  @HttpCode(200)
  @ApiOperation({ summary: 'PHYSICAL_LEGAL: complete with uploaded transfer evidence' })
  complete(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: CompleteTransferDto) {
    return this.assets.completeExternal(userId, caseId, dto);
  }

  @Post('transfer-cases/:caseId/execute')
  @HttpCode(202)
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiOperation({ summary: 'BLOCKCHAIN_NATIVE: initiate the controlled on-chain transfer (202; confirmation is asynchronous)' })
  execute(@CurrentUser() user: AuthUser, @Param('caseId') caseId: string, @Headers('idempotency-key') key?: string) {
    return this.assets.execute(user, caseId, key);
  }

  @Post('transfer-cases/:caseId/block')
  @HttpCode(200)
  @ApiOperation({ summary: 'Block a transfer case with a reason' })
  block(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: ReasonDto) {
    return this.assets.block(userId, caseId, dto.reason);
  }

  @Post('transfer-cases/:caseId/reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Return a blocked case to DRAFT' })
  reopen(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.assets.reopen(userId, caseId);
  }

  @Post('transfer-cases/:caseId/acknowledge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Beneficiary acknowledges receipt of a completed transfer' })
  acknowledge(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.assets.acknowledge(userId, caseId);
  }
}
