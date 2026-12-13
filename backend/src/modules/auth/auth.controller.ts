import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { ChangePasswordDto, CodeDto, ConnectWalletDto, EmailDto, LoginDto, LoginMfaDto, PasskeyLoginDto, PasskeyRegisterDto, RefreshDto, RegisterDto, RegisterSigningKeyDto, ResetPasswordDto, StepUpDto, StepUpOtpDto, UpdateProfileDto, VerifyEmailDto, WalletNonceDto } from './auth.dto';
import { MfaService } from './mfa.service';
import { AuthRateLimit, AuthUser, CurrentUser, Public, RequireStepUp } from '../../common/decorators';

@ApiTags('Authentication')
@Controller('api/v1')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
  ) {}

  @Public()
  @AuthRateLimit()
  @Post('auth/register')
  @ApiOperation({ summary: 'Create an account. The account is PENDING until the email address is verified.' })
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/verify-email')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm an email address with the 6-digit registration OTP (or single-use token)' })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/resend-verification')
  @HttpCode(202)
  @ApiOperation({ summary: 'Re-send the verification email (always 202; never reveals whether the account exists)' })
  resendVerification(@Body() dto: EmailDto) {
    return this.auth.resendVerification(dto.email);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password. Returns tokens and the profile, or { mfaRequired, mfaToken } when an authenticator app is enabled.' })
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/login/mfa')
  @HttpCode(200)
  @ApiOperation({ summary: 'Second sign-in step: authenticator-app code or a single-use recovery code. 5 wrong codes void the mfaToken.' })
  loginMfa(@Body() dto: LoginMfaDto) {
    return this.auth.loginMfa(dto);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/passkeys/login-options')
  @HttpCode(200)
  @ApiOperation({ summary: 'Passwordless sign-in step 1: WebAuthn request options (discoverable credentials) and a flowToken' })
  passkeyLoginOptions() {
    return this.mfa.authenticationOptions();
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/passkeys/login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Passwordless sign-in step 2: submit the WebAuthn assertion. A user-verified passkey satisfies MFA.' })
  passkeyLogin(@Body() dto: PasskeyLoginDto) {
    return this.auth.loginPasskey(dto.response as any, dto.flowToken);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate the refresh token and obtain a new access token' })
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/forgot-password')
  @HttpCode(202)
  @ApiOperation({ summary: 'Request a password reset link (always 202)' })
  forgotPassword(@Body() dto: EmailDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/reset-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set a new password with a reset token. Revokes every session.' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto);
  }

  @ApiBearerAuth()
  @Post('auth/logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke the current session' })
  logout(@CurrentUser() user: AuthUser) {
    return this.auth.logout(user);
  }

  @ApiBearerAuth()
  @Get('auth/me')
  @ApiOperation({ summary: 'Profile, identity status, wallets and estate memberships of the caller' })
  me(@CurrentUser('id') userId: string) {
    return this.auth.me(userId);
  }

  @ApiBearerAuth()
  @Patch('auth/me')
  @ApiOperation({ summary: 'Update personal details' })
  updateProfile(@CurrentUser('id') userId: string, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(userId, dto);
  }

  @ApiBearerAuth()
  @Post('auth/change-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Change password (re-enter the current one). Revokes all other sessions.' })
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user, dto);
  }

  @ApiBearerAuth()
  @Get('auth/sessions')
  @ApiOperation({ summary: 'List active sessions / devices' })
  sessions(@CurrentUser() user: AuthUser) {
    return this.auth.listSessions(user);
  }

  @ApiBearerAuth()
  @Delete('auth/sessions/:sessionId')
  @ApiOperation({ summary: 'Revoke one session' })
  revokeSession(@CurrentUser() user: AuthUser, @Param('sessionId') sessionId: string) {
    return this.auth.revokeSessions(user, sessionId);
  }

  @ApiBearerAuth()
  @Post('auth/sessions/revoke-others')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke every session except the current one' })
  revokeOthers(@CurrentUser() user: AuthUser) {
    return this.auth.revokeSessions(user);
  }

  @ApiBearerAuth()
  @AuthRateLimit()
  @Post('auth/step-up/otp')
  @HttpCode(202)
  @ApiOperation({ summary: 'Send a one-time step-up code by email, or by SMS to a verified phone number' })
  stepUpOtp(@CurrentUser() user: AuthUser, @Body() dto: StepUpOtpDto) {
    return this.auth.requestStepUpOtp(user, dto.channel);
  }

  @ApiBearerAuth()
  @AuthRateLimit()
  @Post('auth/step-up/passkey-options')
  @HttpCode(200)
  @ApiOperation({ summary: 'WebAuthn request options limited to the caller\'s passkeys, for step-up with method PASSKEY' })
  stepUpPasskeyOptions(@CurrentUser('id') userId: string) {
    return this.mfa.authenticationOptions(userId);
  }

  @ApiBearerAuth()
  @AuthRateLimit()
  @Post('auth/step-up')
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-verify (password, email/SMS code, authenticator code or passkey) and receive a short-lived step-up proof for the x-step-up-token header' })
  stepUp(@CurrentUser() user: AuthUser, @Body() dto: StepUpDto) {
    return this.auth.stepUp(user, dto);
  }

  @ApiBearerAuth()
  @Post('wallets/nonce')
  @HttpCode(200)
  @ApiOperation({ summary: 'Wallet linking step 1: get a single-use message to sign' })
  walletNonce(@CurrentUser() user: AuthUser, @Body() dto: WalletNonceDto) {
    return this.auth.walletNonce(user, dto.walletAddress);
  }

  @ApiBearerAuth()
  @Post('wallets/connect')
  @HttpCode(200)
  @ApiOperation({ summary: 'Wallet linking step 2: submit the signature. The server never sees a private key.' })
  connectWallet(@CurrentUser() user: AuthUser, @Body() dto: ConnectWalletDto) {
    return this.auth.connectWallet(user, dto);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Delete('wallets/:walletAddress')
  @ApiOperation({ summary: 'Unlink a wallet (step-up required)' })
  removeWallet(@CurrentUser() user: AuthUser, @Param('walletAddress') walletAddress: string) {
    return this.auth.removeWallet(user, walletAddress);
  }

  // ───────────── Two-step sign-in, phone and passkeys ─────────────

  @ApiBearerAuth()
  @RequireStepUp()
  @Post('auth/mfa/totp/setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start authenticator-app setup (step-up required). Returns the secret and an otpauth:// URL; inactive until confirmed.' })
  totpSetup(@CurrentUser() user: AuthUser) {
    return this.mfa.totpSetup(user);
  }

  @ApiBearerAuth()
  @AuthRateLimit()
  @Post('auth/mfa/totp/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm setup with a current code. Returns 10 single-use recovery codes, shown only once.' })
  totpEnable(@CurrentUser() user: AuthUser, @Body() dto: CodeDto) {
    return this.mfa.totpEnable(user, dto.code);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Post('auth/mfa/totp/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Turn off the authenticator app and delete recovery codes (step-up required)' })
  totpDisable(@CurrentUser() user: AuthUser) {
    return this.mfa.totpDisable(user);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Post('auth/mfa/recovery-codes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Replace all recovery codes (step-up required)' })
  recoveryCodes(@CurrentUser() user: AuthUser) {
    return this.mfa.regenerateRecoveryCodes(user);
  }

  @ApiBearerAuth()
  @AuthRateLimit()
  @Post('auth/phone/send-code')
  @HttpCode(202)
  @ApiOperation({ summary: 'Send an SMS code to the phone number on the profile (E.164 format)' })
  sendPhoneCode(@CurrentUser() user: AuthUser) {
    return this.mfa.sendPhoneCode(user);
  }

  @ApiBearerAuth()
  @AuthRateLimit()
  @Post('auth/phone/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm the phone number with the SMS code' })
  verifyPhone(@CurrentUser() user: AuthUser, @Body() dto: CodeDto) {
    return this.mfa.verifyPhone(user, dto.code);
  }

  @ApiBearerAuth()
  @Get('auth/passkeys')
  @ApiOperation({ summary: 'Passkeys registered to the caller' })
  passkeys(@CurrentUser('id') userId: string) {
    return this.mfa.list(userId);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Post('auth/passkeys/register-options')
  @HttpCode(200)
  @ApiOperation({ summary: 'Passkey registration step 1 (step-up required): WebAuthn creation options' })
  passkeyRegisterOptions(@CurrentUser() user: AuthUser) {
    return this.mfa.registrationOptions(user);
  }

  @ApiBearerAuth()
  @Post('auth/passkeys/register')
  @ApiOperation({ summary: 'Passkey registration step 2: submit the attestation from navigator.credentials.create()' })
  passkeyRegister(@CurrentUser() user: AuthUser, @Body() dto: PasskeyRegisterDto) {
    return this.mfa.register(user, dto.response as any, dto.name);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Delete('auth/passkeys/:passkeyId')
  @ApiOperation({ summary: 'Remove a passkey (step-up required)' })
  removePasskey(@CurrentUser() user: AuthUser, @Param('passkeyId') passkeyId: string) {
    return this.mfa.remove(user, passkeyId);
  }

  // ───────────── Digital signing keys ─────────────

  @ApiBearerAuth()
  @Get('auth/signing-keys')
  @ApiOperation({ summary: 'Active digital signing keys (ECDSA P-256) registered to the caller' })
  signingKeys(@CurrentUser('id') userId: string) {
    return this.auth.listSigningKeys(userId);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Post('auth/signing-keys')
  @ApiOperation({ summary: 'Register a public digital signing key (step-up required)' })
  registerSigningKey(@CurrentUser() user: AuthUser, @Body() dto: RegisterSigningKeyDto) {
    return this.auth.registerSigningKey(user, dto);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Delete('auth/signing-keys/:keyId')
  @ApiOperation({ summary: 'Revoke a digital signing key (step-up required)' })
  revokeSigningKey(@CurrentUser() user: AuthUser, @Param('keyId') keyId: string) {
    return this.auth.revokeSigningKey(user, keyId);
  }
}
