import { IsEnum, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { VoteChoice } from '@prisma/client';

export class CreateProposalDto {
  @ApiProperty({ example: 'Appoint an alternate custodian for estate records' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: 'Proposal to appoint an alternate records custodian for the estate.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  description!: string;
}

export class CastVoteDto {
  @ApiProperty({ enum: VoteChoice, example: VoteChoice.FOR })
  @IsEnum(VoteChoice)
  choice!: VoteChoice;
}
