import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Res, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { Response } from 'express';
import { AdminService } from './admin.service';
import { AuditService } from '../audit/audit.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { DocumentsService } from '../documents/documents.service';
import { IdentityService } from '../identity/kyc.service';
import { sendDocument } from '../documents/documents.controller';
import { AccessService, MANAGERS } from '../../common/access.service';
import { QueueService, QUEUES } from '../../jobs/queue.service';
import { AuthUser, CurrentUser, PlatformAdmin, Public, RequireStepUp } from '../../common/decorators';
import { DomainException } from '../../common/exceptions';

class ExceptionalAccessDto {
  @IsUUID()
  documentId!: string;

  @IsString()
  @MinLength(20, { message: 'reason must explain the investigation (at least 20 characters)' })
  @MaxLength(1000)
  reason!: string;
}

class UserActionDto {
  @IsIn(['SUSPEND', 'REINSTATE', 'UNLOCK', 'RESET_MFA'])
  action!: 'SUSPEND' | 'REINSTATE' | 'UNLOCK' | 'RESET_MFA';

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

class ReplayDto {
  @IsOptional()
  @IsString()
  since?: string;
}

class ReasonDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

class KycReviewDto extends ReasonDto {
  @IsIn(['VERIFIED', 'REJECTED'])
  status!: 'VERIFIED' | 'REJECTED';
}

/** Liveness / readiness / metrics: unauthenticated, no sensitive data. */
@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(private readonly admin: AdminService) {}

  @Public()
  @Get(['health/live', 'api/v1/health/live'])
  @ApiOperation({ summary: 'Liveness: the process is running' })
  live() {
    return { status: 'UP', timestamp: new Date().toISOString() };
  }

  @Public()
  @Get(['health', 'api/v1/health'])
  @ApiOperation({ summary: 'Component health summary' })
  health() {
    return this.admin.health();
  }

  @Public()
  @Get(['health/ready', 'api/v1/health/ready'])
  @ApiOperation({ summary: 'Readiness: 503 when PostgreSQL, Redis or object storage is unavailable' })
  async ready() {
    const health = await this.admin.health();
    if (!health.ready) throw new ServiceUnavailableException({ code: 'NOT_READY', message: 'A critical dependency is unavailable', details: health.services });
    return health;
  }

  @Public()
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  @ApiExcludeEndpoint()
  metrics() {
    return this.admin.metrics();
  }
}

/** Estate audit trail for the estate's own managers and executor. */
@ApiTags('Audit')
@ApiBearerAuth()
@Controller('api/v1')
export class EstateAuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  @Get('estates/:estateId/audit')
  @ApiOperation({ summary: 'Hash-chained audit trail of an estate (cursor paginated, newest first)' })
  async estateAudit(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('eventType') eventType?: string) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'view the estate audit trail');
    return this.audit.list({ estateId, ...(eventType ? { eventType } : {}) }, limit ? Number(limit) : 50, cursor);
  }
}

/**
 * Platform operations. Every route requires User.isPlatformAdmin. Admins see
 * operational metadata, never routine will content: the only path to a
 * document is the audited exceptional-access procedure below.
 */
@ApiTags('Admin & Operations')
@ApiBearerAuth()
@PlatformAdmin()
@Controller('api/v1/admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
    private readonly blockchain: BlockchainService,
    private readonly documents: DocumentsService,
    private readonly identity: IdentityService,
    private readonly queues: QueueService,
  ) {}

  private queue(name: string) {
    if (!(QUEUES as readonly string[]).includes(name)) throw new DomainException('VALIDATION_FAILED', `queue must be one of ${QUEUES.join(', ')}`);
    return name as (typeof QUEUES)[number];
  }

  @Get('overview')
  @ApiOperation({ summary: 'System overview: health, queues, outbox, blockchain backlog, security events' })
  overview() {
    return this.admin.overview();
  }

  @Get('queues')
  @ApiOperation({ summary: 'Queue depth per queue and outbox status' })
  queueStatus() {
    return this.admin.queueStatus();
  }

  @Get('queues/:queue/failed')
  @ApiOperation({ summary: 'Dead-lettered (failed) jobs of a queue' })
  failed(@Param('queue') queue: string) {
    return this.queues.failedJobs(this.queue(queue));
  }

  @Post('queues/:queue/jobs/:jobId/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retry a failed job' })
  retry(@CurrentUser('id') adminId: string, @Param('queue') queue: string, @Param('jobId') jobId: string) {
    return this.admin.retryJob(adminId, this.queue(queue), jobId);
  }

  @Post('outbox/replay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-queue FAILED outbox events, or all events since a timestamp (recovery). Consumers are idempotent.' })
  replay(@CurrentUser('id') adminId: string, @Body() dto: ReplayDto) {
    return this.admin.replayOutbox(adminId, dto.since);
  }

  @Post('blockchain/reconcile')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run blockchain reconciliation now' })
  reconcile(@CurrentUser('id') adminId: string) {
    return this.admin.reconcile(adminId);
  }

  @Get('blockchain/anchors')
  @ApiOperation({ summary: 'Version anchors, optionally filtered by status' })
  anchors(@Query('status') status?: string) {
    return this.admin.anchors(status);
  }

  @Get('blockchain/transactions')
  @ApiOperation({ summary: 'Chain transactions, optionally filtered by status' })
  transactions(@Query('status') status?: string) {
    return this.admin.transactions(status);
  }

  @Post('blockchain/anchors/:anchorId/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retry an anchor that FAILED or needs reconciliation (never double-anchors)' })
  retryAnchor(@CurrentUser('id') adminId: string, @Param('anchorId') anchorId: string) {
    return this.blockchain.retryAnchor(anchorId, adminId);
  }

  @Get('audit/verify')
  @ApiOperation({ summary: 'Recompute and verify the entire audit hash chain' })
  verifyAudit() {
    return this.audit.verifyChain();
  }

  @Post('audit/checkpoint')
  @HttpCode(202)
  @ApiOperation({ summary: 'Anchor the verified audit-chain head hash on-chain' })
  checkpoint(@CurrentUser('id') adminId: string) {
    return this.admin.auditCheckpoint(adminId);
  }

  @Get('audit')
  @ApiOperation({ summary: 'Audit inspection across estates (event metadata only)' })
  auditEvents(@Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('estateId') estateId?: string, @Query('eventType') eventType?: string, @Query('actorId') actorId?: string) {
    return this.audit.list({ ...(estateId ? { estateId } : {}), ...(eventType ? { eventType } : {}), ...(actorId ? { actorId } : {}) }, limit ? Number(limit) : 50, cursor);
  }

  @Get('security-events')
  @ApiOperation({ summary: 'Security events (cursor paginated), optionally by severity' })
  securityEvents(@Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('severity') severity?: string) {
    return this.admin.securityEvents({ limit: limit ? Number(limit) : undefined, cursor, severity });
  }

  @Get('notifications/failed')
  @ApiOperation({ summary: 'Notifications whose delivery failed' })
  failedNotifications() {
    return this.admin.failedNotifications();
  }

  @Get('kyc/callbacks')
  @ApiOperation({ summary: 'Recent KYC provider callbacks' })
  kycCallbacks() {
    return this.identity.callbacks();
  }

  @Get('users')
  @ApiOperation({ summary: 'Accounts (support view: state only)' })
  users(@Query('limit') limit?: string, @Query('cursor') cursor?: string, @Query('q') q?: string) {
    return this.admin.users({ limit: limit ? Number(limit) : undefined, cursor, q });
  }

  @Post('users/:userId/status')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiOperation({ summary: 'Suspend, reinstate, unlock, or reset two-step sign-in for an account (step-up, audited)' })
  userStatus(@CurrentUser('id') adminId: string, @Param('userId') userId: string, @Body() dto: UserActionDto) {
    return this.admin.setUserStatus(adminId, userId, dto.action, dto.reason);
  }

  @Post('users/:userId/kyc/review')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiOperation({ summary: 'Approve or reject a user\'s pending identity verification (step-up, audited)' })
  reviewKyc(@CurrentUser('id') adminId: string, @Param('userId') userId: string, @Body() dto: KycReviewDto) {
    return this.identity.review(adminId, userId, dto.status, dto.reason);
  }

  @Post('users/:userId/kyc/revoke')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiOperation({ summary: 'Revoke a user\'s identity verification (step-up, audited)' })
  revokeKyc(@CurrentUser('id') adminId: string, @Param('userId') userId: string, @Body() dto: ReasonDto) {
    return this.identity.revoke(adminId, userId, dto.reason);
  }

  @Get('estates')
  @ApiOperation({ summary: 'Estates (operational metadata only; no names, content or documents)' })
  estates(@Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    return this.admin.estates({ limit: limit ? Number(limit) : undefined, cursor });
  }

  @Post('exceptional-access')
  @HttpCode(200)
  @RequireStepUp()
  @ApiHeader({ name: 'x-step-up-token', required: true })
  @ApiOperation({ summary: 'Exceptional, reasoned, step-up-protected document access. Always audited (ADMIN_ACCESS) and reported to the estate owner.' })
  async exceptionalAccess(@CurrentUser() admin: AuthUser, @Body() dto: ExceptionalAccessDto, @Res() res: Response) {
    sendDocument(res, await this.documents.adminExceptionalAccess(admin, dto.documentId, dto.reason));
  }
}
