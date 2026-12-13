import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const ATTESTATION_METHODS = ['STEP_UP', 'WALLET_SIGNATURE', 'DIGITAL_SIGNATURE', 'E_SIGN'] as const;

export class CreateAttestationDto {
  @ApiProperty({ enum: ['ADVOCATE', 'WITNESS'] })
  @IsIn(['ADVOCATE', 'WITNESS'])
  role!: 'ADVOCATE' | 'WITNESS';

  @ApiProperty({ description: 'The contentHash of the version exactly as the attestor reviewed it. Rejected with STALE_VERSION if the draft changed since.' })
  @Matches(/^[0-9a-f]{64}$/)
  contentHash!: string;

  @ApiProperty({ example: true, description: 'true = attest / acknowledge, false = decline' })
  @IsBoolean()
  confirmed!: boolean;

  @ApiPropertyOptional({ enum: ATTESTATION_METHODS, default: 'STEP_UP' })
  @IsOptional()
  @IsIn(ATTESTATION_METHODS as unknown as string[])
  method?: (typeof ATTESTATION_METHODS)[number];

  @ApiPropertyOptional({ description: 'For WALLET_SIGNATURE (0x...) or DIGITAL_SIGNATURE (base64 ECDSA P-256 signature) over GET /versions/:id/attestation-message' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  signature?: string;

  @ApiPropertyOptional({ description: 'For DIGITAL_SIGNATURE: registered SigningKey id' })
  @IsOptional()
  @IsUUID()
  signingKeyId?: string;

  @ApiPropertyOptional({ description: 'For DIGITAL_SIGNATURE: typed legal name of the signer' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  signerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  rejectionReason?: string;
}
