import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InheritanceService } from './inheritance.service';
import { ChallengeDto, CreateActivationCaseDto, ResolveChallengeDto, VerifyActivationDto } from './inheritance.dto';
import { CurrentUser, RequireStepUp } from '../../common/decorators';

@ApiTags('Inheritance & Activation')
@ApiBearerAuth()
@Controller('api/v1')
export class InheritanceController {
  constructor(private readonly inheritance: InheritanceService) {}

  @Post('activation-cases')
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiOperation({ summary: 'Submit an activation request (authorised trigger role). Starts in EVIDENCE_PENDING.' })
  submit(@CurrentUser('id') userId: string, @Body() dto: CreateActivationCaseDto, @Headers('idempotency-key') key?: string) {
    return this.inheritance.submit(userId, dto, key);
  }

  @Get('estates/:estateId/activation-cases')
  @ApiOperation({ summary: 'Activation cases of an estate' })
  list(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.inheritance.list(userId, estateId);
  }

  @Get('activation-cases/:caseId')
  @ApiOperation({ summary: 'Activation case workspace: evidence, verification, grace, governance, release' })
  get(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.inheritance.get(userId, caseId);
  }

  @Post('activation-cases/:caseId/submit-evidence')
  @HttpCode(200)
  @ApiOperation({ summary: 'EVIDENCE_PENDING -> VERIFICATION once the required evidence is uploaded and scanned' })
  submitEvidence(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.inheritance.submitEvidence(userId, caseId);
  }

  @Post('activation-cases/:caseId/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Advocate verifies (-> GRACE) or rejects the evidence. Cannot be the requester.' })
  verify(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: VerifyActivationDto) {
    return this.inheritance.verifyEvidence(userId, caseId, dto);
  }

  @Post('activation-cases/:caseId/challenge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Challenge an activation. A testator challenge rejects the case outright.' })
  challenge(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: ChallengeDto) {
    return this.inheritance.challenge(userId, caseId, dto.reason);
  }

  @Post('activation-cases/:caseId/resolve-challenge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Advocate upholds (-> REJECTED) or dismisses (-> GRACE restarts) a participant challenge' })
  resolveChallenge(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: ResolveChallengeDto) {
    return this.inheritance.resolveChallenge(userId, caseId, dto);
  }

  @Post('activation-cases/:caseId/open-approval')
  @HttpCode(200)
  @ApiOperation({ summary: 'GRACE -> APPROVAL_PENDING: opens the governance vote. 409 GRACE_PERIOD_ACTIVE while the grace period runs.' })
  openApproval(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.inheritance.openApproval(userId, caseId);
  }

  @Post('activation-cases/:caseId/release')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiOperation({ summary: 'APPROVED -> RELEASED: controlled release of scoped, time-limited grants (executor, step-up)' })
  release(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.inheritance.release(userId, caseId);
  }

  @Post('activation-cases/:caseId/start-execution')
  @HttpCode(200)
  @ApiOperation({ summary: 'Open transfer cases for every allocation and enter EXECUTION_COORDINATION' })
  startExecution(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.inheritance.startExecution(userId, caseId);
  }

  @Post('activation-cases/:caseId/close')
  @HttpCode(200)
  @ApiOperation({ summary: 'Close the execution case once all transfers and tasks are complete' })
  close(@CurrentUser('id') userId: string, @Param('caseId') caseId: string) {
    return this.inheritance.close(userId, caseId);
  }

  @Post('activation-cases/:caseId/withdraw')
  @HttpCode(200)
  @ApiOperation({ summary: 'Withdraw an activation case before approval' })
  withdraw(@CurrentUser('id') userId: string, @Param('caseId') caseId: string, @Body() dto: ChallengeDto) {
    return this.inheritance.withdraw(userId, caseId, dto.reason);
  }

  @Get('estates/:estateId/access-grants')
  @ApiOperation({ summary: 'Controlled-release grants: what was released, to whom, why, until when' })
  grants(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.inheritance.listGrants(userId, estateId);
  }

  @Delete('access-grants/:grantId')
  @ApiOperation({ summary: 'Revoke a release grant (executor / advocate)' })
  revokeGrant(@CurrentUser('id') userId: string, @Param('grantId') grantId: string) {
    return this.inheritance.revokeGrant(userId, grantId);
  }

  @Get('estates/:estateId/verification-cases')
  @ApiOperation({ summary: 'Verification cases (proof-of-life inquiries, activation evidence)' })
  verificationCases(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.inheritance.listVerificationCases(userId, estateId);
  }
}
