import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const ASSET_CATEGORIES = [
  'REAL_ESTATE', 'BANK_ACCOUNT', 'FINANCIAL_ACCOUNT', 'INVESTMENT', 'INSURANCE', 'VEHICLE', 'JEWELLERY', 'VALUABLES', 'BUSINESS',
  'CRYPTOCURRENCY', 'BLOCKCHAIN_TOKEN', 'NFT', 'DOMAIN', 'DIGITAL_ACCOUNT', 'INTELLECTUAL_PROPERTY', 'DOCUMENT', 'CUSTOM',
] as const;
export const TOKEN_STANDARDS = ['NATIVE_ETH', 'ERC20', 'ERC721', 'ERC1155'] as const;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export class CreateAssetDto {
  @ApiProperty({ example: 'Bungalow, 14 Gulmohar Enclave, Bengaluru' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  label!: string;

  @ApiProperty({ enum: ASSET_CATEGORIES, example: 'REAL_ESTATE' })
  @IsIn(ASSET_CATEGORIES as unknown as string[])
  category!: string;

  @ApiPropertyOptional({ example: 450000 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999_999)
  valuation?: number;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ default: false, description: 'true only for blockchain-native assets that can follow the controlled digital transfer path' })
  @IsOptional()
  @IsBoolean()
  isDigital?: boolean;

  @ApiPropertyOptional({ enum: TOKEN_STANDARDS })
  @IsOptional()
  @IsIn(TOKEN_STANDARDS as unknown as string[])
  tokenStandard?: string;

  @ApiPropertyOptional({ example: '0x1234567890abcdef1234567890abcdef12345678' })
  @IsOptional()
  @Matches(ADDRESS)
  tokenAddress?: string;

  @ApiPropertyOptional({ example: '1' })
  @IsOptional()
  @Matches(/^\d{1,78}$/)
  tokenId?: string;

  @ApiPropertyOptional({ example: 11155111 })
  @IsOptional()
  @IsInt()
  @Min(1)
  chainId?: number;

  @ApiPropertyOptional({ description: 'Wallet currently holding the asset' })
  @IsOptional()
  @Matches(ADDRESS)
  holderWallet?: string;

  @ApiPropertyOptional({ description: 'Ownership notes, institution, legal constraints, transfer instructions' })
  @IsOptional()
  @IsObject()
  details?: Record<string, unknown>;
}

export class UpdateAssetDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200) label?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(9_999_999_999_999) valuation?: number;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @Matches(ADDRESS) holderWallet?: string;
  @IsOptional() @IsObject() details?: Record<string, unknown>;
}

export class AllocationDto {
  @ApiProperty({ description: 'User id of an active beneficiary of the estate' })
  @IsUUID()
  beneficiaryId!: string;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  percentage?: number;

  @ApiPropertyOptional({ example: 25000 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  fixedAmount?: number;

  @ApiPropertyOptional({ example: 'Transfer after probate is granted' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  instructions?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  conditions?: Record<string, unknown>;
}

export class SetAllocationsDto {
  @ApiProperty({ type: [AllocationDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AllocationDto)
  allocations!: AllocationDto[];
}

export class CreateTransferCaseDto {
  @ApiProperty()
  @IsUUID()
  beneficiaryId!: string;

  @ApiPropertyOptional({ description: 'BLOCKCHAIN_NATIVE only: a wallet linked to the beneficiary\'s account' })
  @IsOptional()
  @Matches(ADDRESS)
  recipientWallet?: string;

  @ApiPropertyOptional({ description: 'BLOCKCHAIN_NATIVE only: amount in the token\'s base units (wei for ETH)' })
  @IsOptional()
  @Matches(/^[1-9]\d{0,77}$/)
  amount?: string;

  @ApiPropertyOptional({ example: 'Probate reference PR-2026-0042' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalRef?: string;
}

export class UpdateTransferCaseDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(ADDRESS)
  recipientWallet?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[1-9]\d{0,77}$/)
  amount?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalRef?: string;
}

export class CompleteTransferDto {
  @ApiProperty({ description: 'A TRANSFER_EVIDENCE document proving the external/legal transfer' })
  @IsUUID()
  evidenceDocumentId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalRef?: string;
}

export class ReasonDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}
