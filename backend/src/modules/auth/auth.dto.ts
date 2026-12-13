import { IsEmail, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).+$/;
const PASSWORD_MESSAGE = 'password must contain at least one letter and one digit';
export const REGISTER_ROLES = ['TESTATOR', 'ADVOCATE', 'WITNESS', 'EXECUTOR', 'BENEFICIARY'] as const;

export class RegisterDto {
  @ApiProperty({ example: 'testator@example.org' })
  @Transform(lower)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: 'CorrectHorse42!', minLength: 10 })
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password!: string;

  @ApiProperty({ example: 'Rajesh Sharma' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  fullName!: string;

  @ApiPropertyOptional({ example: '+15550100' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional({ enum: REGISTER_ROLES, default: 'TESTATOR', description: 'Primary role the user is registering for (never grants estate access by itself)' })
  @IsOptional()
  @IsIn(REGISTER_ROLES as unknown as string[])
  intendedRole?: (typeof REGISTER_ROLES)[number];
}

export class LoginDto {
  @ApiProperty({ example: 'testator@decentrawill.org' })
  @Transform(lower)
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'SecureP@ssw0rd!2026' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  refreshToken!: string;
}

export class TokenDto {
  @ApiProperty({ description: 'Single-use token from the email link' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  token!: string;
}

export class VerifyEmailDto {
  @ApiPropertyOptional({ example: 'user@example.org', description: 'Account email when verifying with a 6-digit OTP' })
  @ValidateIf((o) => !o.token)
  @Transform(lower)
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: '123456', description: '6-digit email verification OTP' })
  @ValidateIf((o) => !o.token)
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code?: string;

  @ApiPropertyOptional({ description: 'Single-use token (when verifying via link)' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  token?: string;
}

export class EmailDto {
  @ApiProperty({ example: 'testator@example.org' })
  @Transform(lower)
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto extends TokenDto {
  @ApiProperty({ minLength: 10 })
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password!: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword!: string;

  @ApiProperty({ minLength: 10 })
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword!: string;
}

export class StepUpDto {
  @ApiPropertyOptional({ enum: ['PASSWORD', 'OTP', 'TOTP', 'PASSKEY'], default: 'PASSWORD' })
  @IsOptional()
  @IsIn(['PASSWORD', 'OTP', 'TOTP', 'PASSKEY'])
  method?: 'PASSWORD' | 'OTP' | 'TOTP' | 'PASSKEY';

  @ApiPropertyOptional({ description: 'Password, emailed/SMS one-time code, or authenticator-app code. Not used for PASSKEY.' })
  @ValidateIf((o) => o.method !== 'PASSKEY')
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  verificationProof?: string;

  @ApiPropertyOptional({ description: 'PASSKEY: the WebAuthn assertion (PublicKeyCredential.toJSON())' })
  @ValidateIf((o) => o.method === 'PASSKEY')
  @IsObject()
  passkey?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'PASSKEY: flowToken from POST /auth/step-up/passkey-options' })
  @ValidateIf((o) => o.method === 'PASSKEY')
  @IsString()
  @MaxLength(2000)
  flowToken?: string;
}

export class StepUpOtpDto {
  @ApiPropertyOptional({ enum: ['EMAIL', 'SMS'], default: 'EMAIL', description: 'SMS requires a verified phone number' })
  @IsOptional()
  @IsIn(['EMAIL', 'SMS'])
  channel?: 'EMAIL' | 'SMS';
}

export class CodeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

export class LoginMfaDto {
  @ApiProperty({ description: 'mfaToken returned by POST /auth/login when mfaRequired is true' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  mfaToken!: string;

  @ApiPropertyOptional({ enum: ['TOTP', 'RECOVERY_CODE'], default: 'TOTP' })
  @IsOptional()
  @IsIn(['TOTP', 'RECOVERY_CODE'])
  method?: 'TOTP' | 'RECOVERY_CODE';

  @ApiProperty({ description: '6-digit authenticator code, or a recovery code (xxxxx-xxxxx)' })
  @IsString()
  @Matches(/^(\d{6}|[0-9a-fA-F]{5}-[0-9a-fA-F]{5})$/, { message: 'code must be a 6-digit code or a recovery code' })
  code!: string;
}

export class PasskeyRegisterDto {
  @ApiProperty({ description: 'The WebAuthn attestation (PublicKeyCredential.toJSON())' })
  @IsObject()
  response!: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'MacBook Touch ID' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;
}

export class PasskeyLoginDto {
  @ApiProperty({ description: 'The WebAuthn assertion (PublicKeyCredential.toJSON())' })
  @IsObject()
  response!: Record<string, unknown>;

  @ApiProperty({ description: 'flowToken from POST /auth/passkeys/login-options' })
  @IsString()
  @MaxLength(2000)
  flowToken!: string;
}

export class UpdateProfileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  fullName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional({ enum: REGISTER_ROLES })
  @IsOptional()
  @IsIn(REGISTER_ROLES as unknown as string[])
  intendedRole?: (typeof REGISTER_ROLES)[number];
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export class WalletNonceDto {
  @ApiProperty({ example: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' })
  @Matches(ADDRESS, { message: 'walletAddress must be a 0x-prefixed 20-byte address' })
  walletAddress!: string;
}

export class ConnectWalletDto extends WalletNonceDto {
  @ApiProperty({ description: 'The exact message returned by POST /wallets/nonce' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(600)
  message!: string;

  @ApiProperty({ description: 'personal_sign signature of the message' })
  @Matches(/^0x[0-9a-fA-F]+$/)
  @MaxLength(300)
  signature!: string;
}

export class RegisterSigningKeyDto {
  @ApiProperty({ description: 'Base64-encoded DER SubjectPublicKeyInfo (ECDSA P-256)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  publicKeySpki!: string;

  @ApiPropertyOptional({ example: 'Browser ECDSA-P256 Key' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label?: string;
}
