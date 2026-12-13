import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const TRIGGER_SOURCES = ['EXECUTOR', 'ADVOCATE', 'AUTHORITY_EVIDENCE', 'DOCUMENTARY_EVIDENCE'] as const;

export class CreateActivationCaseDto {
  @ApiProperty()
  @IsUUID()
  estateId!: string;

  @ApiProperty({ example: 'Activation requested following issuance of an official certificate' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason!: string;

  @ApiPropertyOptional({ enum: TRIGGER_SOURCES, description: 'Defaults to the requester\'s role' })
  @IsOptional()
  @IsIn(TRIGGER_SOURCES as unknown as string[])
  triggerSource?: string;
}

export class VerifyActivationDto {
  @ApiProperty({ description: 'true = evidence verified, false = evidence rejected' })
  @IsBoolean()
  approved!: boolean;

  @ApiProperty({ example: 'Certificate verified against the issuing registry' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  notes!: string;
}

export class ChallengeDto {
  @ApiProperty({ example: 'The testator is alive; the evidence is mistaken.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason!: string;
}

export class ResolveChallengeDto {
  @ApiProperty({ description: 'true = the challenge is upheld and the case is rejected; false = dismissed, grace resumes' })
  @IsBoolean()
  upheld!: boolean;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  notes!: string;
}
