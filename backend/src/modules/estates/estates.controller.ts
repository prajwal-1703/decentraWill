import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { EstatesService } from './estates.service';
import { CreateEstateDto, InviteParticipantDto, UpdateEstateDto } from './estates.dto';
import { CurrentUser } from '../../common/decorators';

@ApiTags('Estates')
@ApiBearerAuth()
@Controller('api/v1')
export class EstatesController {
  constructor(private readonly estates: EstatesService) {}

  @Post('estates')
  @ApiOperation({ summary: 'Create an estate. The caller becomes its testator; a default policy and proof-of-life cycle are created.' })
  create(@CurrentUser('id') userId: string, @Body() dto: CreateEstateDto) {
    return this.estates.createEstate(userId, dto);
  }

  @Get('estates')
  @ApiOperation({ summary: 'Estates the caller belongs to, with the caller\'s roles in each' })
  list(@CurrentUser('id') userId: string) {
    return this.estates.listUserEstates(userId);
  }

  @Get('estates/:estateId')
  @ApiOperation({ summary: 'Estate overview, scoped to the caller\'s role' })
  get(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.estates.getEstate(userId, estateId);
  }

  @Patch('estates/:estateId')
  @ApiOperation({ summary: 'Rename / describe an estate (testator)' })
  update(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Body() dto: UpdateEstateDto) {
    return this.estates.updateEstate(userId, estateId, dto);
  }

  @Post('estates/:estateId/archive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Archive an estate after its execution case has been closed' })
  archive(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.estates.archiveEstate(userId, estateId);
  }

  @Get('estates/:estateId/participants')
  @ApiOperation({ summary: 'Participants and pending invitations' })
  participants(@CurrentUser('id') userId: string, @Param('estateId') estateId: string) {
    return this.estates.listParticipants(userId, estateId);
  }

  @Post('estates/:estateId/participants/invite')
  @ApiOperation({ summary: 'Invite an advocate, witness, executor or beneficiary. The single-use token is emailed, never returned.' })
  invite(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Body() dto: InviteParticipantDto) {
    return this.estates.inviteParticipant(userId, estateId, dto);
  }

  @Delete('estates/:estateId/participants/:membershipId')
  @ApiOperation({ summary: 'Revoke a participant. Their access, grants and pending attestations end immediately.' })
  revokeMembership(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Param('membershipId') membershipId: string) {
    return this.estates.revokeMembership(userId, estateId, membershipId);
  }

  @Delete('estates/:estateId/invitations/:invitationId')
  @ApiOperation({ summary: 'Revoke a pending invitation' })
  revokeInvitation(@CurrentUser('id') userId: string, @Param('estateId') estateId: string, @Param('invitationId') invitationId: string) {
    return this.estates.revokeInvitation(userId, estateId, invitationId);
  }

  @Get('invitations')
  @ApiOperation({ summary: 'Pending invitations addressed to the caller\'s verified email' })
  myInvitations(@CurrentUser('id') userId: string) {
    return this.estates.myInvitations(userId);
  }

  @Post('invitations/:token/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept an invitation using the token from the invitation link' })
  acceptByToken(@CurrentUser('id') userId: string, @Param('token') token: string) {
    return this.estates.acceptByToken(userId, token);
  }

  @Post('invitations/by-id/:invitationId/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept an invitation listed under GET /invitations' })
  acceptById(@CurrentUser('id') userId: string, @Param('invitationId') invitationId: string) {
    return this.estates.acceptById(userId, invitationId);
  }

  @Post('invitations/by-id/:invitationId/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'Decline an invitation' })
  decline(@CurrentUser('id') userId: string, @Param('invitationId') invitationId: string) {
    return this.estates.declineInvitation(userId, invitationId);
  }
}
