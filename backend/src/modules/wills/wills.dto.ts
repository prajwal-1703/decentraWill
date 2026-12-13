import { ArrayMaxSize, Equals, IsArray, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const WILL_MODES = ['TESTATOR_LED', 'ADVOCATE_LED', 'COLLABORATIVE'];

export class CreateWillDto {
  @ApiProperty()
  @IsUUID()
  estateId!: string;

  @ApiProperty({ example: 'Last Will and Testament of Rajesh Sharma' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ enum: WILL_MODES, default: 'TESTATOR_LED' })
  @IsOptional()
  @IsIn(WILL_MODES)
  mode?: string;
}

export class ClauseDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  clauseNo!: number;

  @ApiProperty({ example: 'Appointment of Executor' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: 'I appoint Suresh Menon as the executor of this will.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20000)
  content!: string;

  @ApiPropertyOptional({ description: 'Free-form structured data, e.g. { category: "EXECUTOR" }' })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class CreateWillVersionDto {
  @ApiPropertyOptional({ description: 'Structured builder data: testator details, family, beneficiaries, executors, distribution, special instructions' })
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [ClauseDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ClauseDto)
  clauses?: ClauseDto[];

  @ApiPropertyOptional({ example: 'Added the Bengaluru residence to the distribution' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  changeSummary?: string;
}

export class UpdateWillVersionDto extends CreateWillVersionDto {
  @ApiPropertyOptional({ description: 'Revision the client last read. A mismatch returns 409 STALE_VERSION instead of overwriting newer work.' })
  @IsOptional()
  @IsInt()
  expectedRevision?: number;
}

export class RequestChangesDto {
  @ApiProperty({ example: 'Clause 4 should name an alternate executor.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  comment!: string;
}

export class FinalizeVersionDto {
  @ApiProperty({ example: 'I confirm this is my will and I finalize this version.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  confirmationStatement!: string;

  @ApiProperty({ description: 'Must be true: the testator acknowledges the estate policy and that the finalized version is immutable.' })
  @Equals(true, { message: 'policyAcknowledged must be true' })
  policyAcknowledged!: boolean;
}
