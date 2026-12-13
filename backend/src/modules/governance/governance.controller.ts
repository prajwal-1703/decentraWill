import { Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { GovernanceService } from './governance.service';
import { CastVoteDto, CreateProposalDto } from './governance.dto';
import { AuthUser, CurrentUser } from '../../common/decorators';

@ApiTags('Governance & Voting')
@ApiBearerAuth()
@Controller('api/v1')
export class GovernanceController {
  constructor(private readonly governance: GovernanceService) {}

  @Post('estates/:estateId/proposals')
  @ApiOperation({ summary: 'Open a general proposal. Activation and transfer proposals are opened by their workflows.' })
  create(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Body() dto: CreateProposalDto) {
    return this.governance.create(userId, estateId, dto);
  }

  @Get('estates/:estateId/proposals')
  @ApiOperation({ summary: 'Proposals of an estate the caller may see, with tally, quorum, threshold and the caller\'s vote state' })
  list(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.governance.list(userId, estateId);
  }

  @Get('proposals/:proposalId')
  @ApiOperation({ summary: 'One proposal' })
  get(@CurrentUser('id') userId: string, @Param('proposalId') proposalId: string) {
    return this.governance.get(userId, proposalId);
  }

  @Post('proposals/:proposalId/vote')
  @HttpCode(200)
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiHeader({ name: 'x-step-up-token', required: false, description: 'Required for high-impact proposals' })
  @ApiOperation({ summary: 'Cast a vote. One vote per participant; high-impact proposals require step-up.' })
  vote(@CurrentUser() user: AuthUser, @Param('proposalId') proposalId: string, @Body() dto: CastVoteDto, @Headers('idempotency-key') key?: string) {
    return this.governance.castVote(user, proposalId, dto.choice, key);
  }

  @Post('proposals/:proposalId/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an open general proposal (author or testator)' })
  cancel(@CurrentUser('id') userId: string, @Param('proposalId') proposalId: string) {
    return this.governance.cancel(userId, proposalId);
  }
}
