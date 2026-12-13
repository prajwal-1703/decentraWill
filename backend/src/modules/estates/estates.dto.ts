import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RoleType } from '@prisma/client';

export const INVITABLE_ROLES: RoleType[] = ['ADVOCATE', 'WITNESS', 'EXECUTOR', 'BENEFICIARY'];

export class CreateEstateDto {
  @ApiProperty({ example: 'The Sharma Family Estate' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ example: 'Primary estate covering family property and investments' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

export class UpdateEstateDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

export class InviteParticipantDto {
  @ApiProperty({ example: 'advocate@lawfirm.example' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email!: string;

  @ApiProperty({ enum: INVITABLE_ROLES, example: 'ADVOCATE' })
  @IsIn(INVITABLE_ROLES)
  role!: RoleType;
}
