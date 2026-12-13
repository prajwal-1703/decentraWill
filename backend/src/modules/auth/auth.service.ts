import { Injectable } from '@nestjs/common';
import { createHash, createPublicKey } from 'crypto';
import { User } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { MfaService, TokenService } from './mfa.service';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { AuthException, ConflictException, DomainException, ForbiddenException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { StepUpMethod, signAccessToken, signStepUpToken } from '../../common/guards';
import { AuthUser } from '../../common/decorators';
import { currentContext } from '../../common/request-context';
import { config } from '../../config/configuration';
import { ChangePasswordDto, ConnectWalletDto, LoginDto, LoginMfaDto, RegisterDto, RegisterSigningKeyDto, ResetPasswordDto, StepUpDto, UpdateProfileDto, VerifyEmailDto } from './auth.dto';

const MINUTE = 60 * 1000;
const INVALID = () => new AuthException('AUTH_INVALID_CREDENTIALS', 'Invalid email or password');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly blockchain: BlockchainService,
    private readonly tokens: TokenService,
    private readonly mfa: MfaService,
  ) {}

  // ───────────── Registration & email verification ─────────────

  async register(dto: RegisterDto) {
    const passwordHash = await this.crypto.hashPassword(dto.password);
    let user;
    try {
      user = await this.prisma.user.create({
        data: { email: dto.email, passwordHash, status: 'PENDING', profile: { create: { fullName: dto.fullName, phone: dto.phone, intendedRole: dto.intendedRole ?? 'TESTATOR' } } },
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('USER_EXISTS', 'An account with this email already exists');
      throw err;
    }
    await this.sendVerification(user.id, user.email);
    await this.audit.log({ actorId: user.id, eventType: 'USER_REGISTERED', resourceType: 'USER', resourceId: user.id });
    return { id: user.id, email: user.email, status: user.status, emailVerificationRequired: true, verificationMethod: 'LINK_AND_OTP', expiresInSec: 900 };
  }

  private async sendVerification(userId: string, email: string) {
    const token = await this.tokens.issue(userId, 'EMAIL_VERIFY', 24 * 60 * MINUTE);
    const code = this.crypto.generateNumericCode(6);
    await this.tokens.issue(userId, 'EMAIL_VERIFY_OTP', 15 * MINUTE, `${userId}:${code}`);
    this.notifications.sendSecret(
      email,
      'Verify your DecentraWill email address',
      `Confirm your email address to activate your account:\n${config.webUrl}/verify?token=${token}\n\nOr enter this 6-digit code on the registration screen (your code is ${code}).\n\nThe code expires in 15 minutes and the link expires in 24 hours.`,
    );
  }

  async verifyEmail(dto: VerifyEmailDto) {
    let userId: string | null = null;
    if (dto.email && dto.code) {
      const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
      const used = user ? await this.tokens.consumeCode(user.id, 'EMAIL_VERIFY_OTP', dto.code.trim()) : null;
      userId = used?.userId ?? null;
    } else if (dto.token) {
      const used = await this.tokens.consume('EMAIL_VERIFY', dto.token);
      userId = used?.userId ?? null;
    }
    if (!userId) throw new DomainException('AUTH_TOKEN_INVALID', 'This verification link or code is invalid or has expired');
    await this.prisma.user.updateMany({ where: { id: userId, status: 'PENDING' }, data: { status: 'ACTIVE' } });
    await this.prisma.user.update({ where: { id: userId }, data: { emailVerified: true } });
    await this.prisma.oneTimeToken.deleteMany({ where: { userId, purpose: { in: ['EMAIL_VERIFY', 'EMAIL_VERIFY_OTP'] }, usedAt: null } });
    await this.audit.log({ actorId: userId, eventType: 'EMAIL_VERIFIED', resourceType: 'USER', resourceId: userId });
    return { verified: true };
  }

  /** Always answers the same way so the endpoint cannot be used to enumerate accounts. */
  async resendVerification(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && !user.emailVerified) await this.sendVerification(user.id, user.email);
    return { accepted: true };
  }

  // ───────────── Login / sessions ─────────────

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });

    if (!user) {
      // Spend comparable time so response timing does not reveal account existence.
      await this.crypto.hashPassword(dto.password);
      await this.audit.log({ eventType: 'LOGIN_FAILURE', resourceType: 'AUTH', resourceId: 'unknown', metadata: { reason: 'UNKNOWN_ACCOUNT' } });
      throw INVALID();
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.audit.security('HIGH', 'LOGIN_WHILE_LOCKED', 'Login attempt on a locked account', { userId: user.id });
      throw new ForbiddenException('ACCOUNT_LOCKED', 'This account is temporarily locked after repeated failed sign-in attempts', { lockedUntil: user.lockedUntil });
    }

    if (!(await this.crypto.verifyPassword(user.passwordHash, dto.password))) {
      const updated = await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } } });
      const lock = updated.failedLogins >= config.security.maxFailedLogins;
      if (lock) {
        await this.prisma.user.update({ where: { id: user.id }, data: { lockedUntil: new Date(Date.now() + config.security.lockoutMinutes * MINUTE) } });
      }
      await this.audit.log({ actorId: user.id, eventType: 'LOGIN_FAILURE', resourceType: 'AUTH', resourceId: user.id, metadata: { failedLogins: updated.failedLogins } });
      if (lock) {
        await this.audit.security('HIGH', 'ACCOUNT_LOCKOUT', 'Account locked after repeated failed logins', { userId: user.id });
      } else if (updated.failedLogins >= 3) {
        await this.audit.security('MEDIUM', 'REPEATED_FAILED_LOGINS', `${updated.failedLogins} consecutive failed logins`, { userId: user.id });
      }
      throw INVALID();
    }

    // Password is correct from here on, so state-specific answers leak nothing.
    this.assertCanSignIn(user);

    return this.finishLogin(user, 'password');
  }

  /**
   * Common end of every first factor (password, OAuth). With an authenticator
   * app enabled no session is created yet: the caller gets a short-lived
   * mfaToken to present with a code at POST /auth/login/mfa.
   */
  async finishLogin(user: User, via: string) {
    if (user.totpEnabledAt) {
      const mfaToken = await this.tokens.issue(user.id, 'MFA_LOGIN', 5 * MINUTE, undefined, via);
      return { mfaRequired: true, mfaToken, methods: ['TOTP', 'RECOVERY_CODE'], expiresInSec: 300 };
    }
    return this.startSession(user, via);
  }

  async loginMfa(dto: LoginMfaDto) {
    const tokenHash = this.tokens.hash('MFA_LOGIN', dto.mfaToken);
    const pending = await this.prisma.oneTimeToken.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!pending || pending.usedAt || pending.expiresAt < new Date() || pending.attempts >= 5) {
      throw new AuthException('AUTH_TOKEN_INVALID', 'This sign-in attempt has expired. Sign in again.');
    }
    const ok = dto.method === 'RECOVERY_CODE' ? await this.mfa.checkRecoveryCode(pending.userId, dto.code) : await this.mfa.checkTotp(pending.user, dto.code);
    if (!ok) {
      await this.prisma.oneTimeToken.update({ where: { id: pending.id }, data: { attempts: { increment: 1 } } });
      await this.audit.security('MEDIUM', 'MFA_FAILED', `Wrong ${dto.method ?? 'TOTP'} code at sign-in`, { userId: pending.userId });
      throw new AuthException('MFA_CODE_INVALID', 'That code is not valid');
    }
    if (!(await this.tokens.consume('MFA_LOGIN', dto.mfaToken))) throw new AuthException('AUTH_TOKEN_INVALID', 'This sign-in attempt has expired. Sign in again.');
    return this.startSession(pending.user, `${pending.context ?? 'password'}+${dto.method === 'RECOVERY_CODE' ? 'recovery' : 'totp'}`);
  }

  /** Passwordless sign-in. A user-verified passkey is already two factors (device + PIN/biometric). */
  async loginPasskey(response: AuthenticationResponseJSON, flowToken: string) {
    const userId = await this.mfa.verifyAssertion(response, flowToken);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    this.assertCanSignIn(user);
    return this.startSession(user, 'passkey');
  }

  /** Account-state checks shared by every sign-in path once the credential itself is proven. */
  assertCanSignIn(user: User) {
    if (user.lockedUntil && user.lockedUntil > new Date()) throw new ForbiddenException('ACCOUNT_LOCKED', 'This account is temporarily locked after repeated failed sign-in attempts', { lockedUntil: user.lockedUntil });
    if (user.status === 'SUSPENDED') throw new ForbiddenException('ACCESS_DENIED', 'This account is suspended');
    if (!user.emailVerified || user.status === 'PENDING') throw new ForbiddenException('AUTH_EMAIL_NOT_VERIFIED', 'Verify your email address before signing in');
  }

  private async startSession(user: User, via: string) {
    const ctx = currentContext();
    const refreshToken = this.crypto.generateSecureToken(48);
    const session = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, status: 'ACTIVE' } });
      const s = await tx.session.create({
        data: {
          userId: user.id,
          refreshTokenHash: this.crypto.sha256(refreshToken),
          userAgent: ctx?.userAgent?.slice(0, 300),
          ipAddress: ctx?.ip,
          expiresAt: new Date(Date.now() + config.jwt.refreshTtlSec * 1000),
        },
      });
      await this.audit.log({ actorId: user.id, eventType: 'LOGIN_SUCCESS', resourceType: 'AUTH', resourceId: s.id, metadata: { via } }, tx);
      return s;
    });

    return {
      accessToken: signAccessToken(user.id, session.id),
      refreshToken,
      expiresIn: config.jwt.accessTtlSec,
      user: await this.me(user.id),
    };
  }

  /**
   * Refresh-token rotation. Each refresh token works once. Presenting a token
   * that was already rotated is treated as theft: the session is revoked.
   */
  async refresh(refreshToken: string) {
    const hash = this.crypto.sha256(refreshToken);
    const session = await this.prisma.session.findUnique({ where: { refreshTokenHash: hash }, include: { user: true } });

    if (!session) {
      const reused = await this.prisma.session.findUnique({ where: { previousRefreshHash: hash } });
      if (reused && !reused.isRevoked) {
        await this.prisma.session.update({ where: { id: reused.id }, data: { isRevoked: true, revokedReason: 'REFRESH_TOKEN_REUSE' } });
        await this.audit.security('HIGH', 'REFRESH_TOKEN_REUSE', 'A rotated refresh token was presented again; session revoked', { userId: reused.userId });
      }
      throw new AuthException('AUTH_SESSION_REVOKED', 'Session is no longer valid. Sign in again.');
    }
    if (session.isRevoked || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') {
      throw new AuthException('AUTH_SESSION_REVOKED', 'Session is no longer valid. Sign in again.');
    }

    const next = this.crypto.generateSecureToken(48);
    const rotated = await this.prisma.session.updateMany({
      where: { id: session.id, refreshTokenHash: hash, isRevoked: false },
      data: { refreshTokenHash: this.crypto.sha256(next), previousRefreshHash: hash, lastUsedAt: new Date() },
    });
    if (rotated.count === 0) throw new AuthException('AUTH_SESSION_REVOKED', 'Session is no longer valid. Sign in again.');

    return { accessToken: signAccessToken(session.userId, session.id), refreshToken: next, expiresIn: config.jwt.accessTtlSec };
  }

  async logout(user: AuthUser) {
    await this.prisma.session.updateMany({ where: { id: user.sessionId }, data: { isRevoked: true, revokedReason: 'LOGOUT' } });
    await this.audit.log({ actorId: user.id, eventType: 'LOGOUT', resourceType: 'AUTH', resourceId: user.sessionId });
    return { success: true };
  }

  async listSessions(user: AuthUser) {
    const sessions = await this.prisma.session.findMany({
      where: { userId: user.id, isRevoked: false, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      take: 50,
      select: { id: true, userAgent: true, ipAddress: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    });
    return sessions.map((s) => ({ ...s, current: s.id === user.sessionId }));
  }

  /** Revokes one of the caller's sessions, or all others when `sessionId` is omitted. */
  async revokeSessions(user: AuthUser, sessionId?: string) {
    const res = await this.prisma.session.updateMany({
      where: { userId: user.id, isRevoked: false, ...(sessionId ? { id: sessionId } : { id: { not: user.sessionId } }) },
      data: { isRevoked: true, revokedReason: 'USER_REVOKED' },
    });
    if (sessionId && res.count === 0) throw new NotFoundException('Session not found');
    await this.audit.log({ actorId: user.id, eventType: 'SESSION_REVOKED', resourceType: 'AUTH', resourceId: sessionId ?? 'all-others', metadata: { count: res.count } });
    return { revoked: res.count };
  }

  // ───────────── Profile ─────────────

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profile: true,
        identities: { select: { provider: true, walletAddress: true, verifiedAt: true } },
        memberships: { where: { status: 'ACTIVE' }, include: { estate: { select: { id: true, name: true, status: true } } }, orderBy: { joinedAt: 'asc' } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const roles = [...new Set(user.memberships.map((m) => m.role))];
    return {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      status: user.status,
      isPlatformAdmin: user.isPlatformAdmin,
      profile: { fullName: user.profile?.fullName ?? null, phone: user.profile?.phone ?? null, phoneVerified: !!user.profile?.phoneVerifiedAt, address: user.profile?.address ?? null, intendedRole: user.profile?.intendedRole ?? null },
      kyc: { status: user.profile?.kycStatus ?? 'NOT_STARTED', verifiedAt: user.profile?.kycVerifiedAt ?? null },
      wallets: user.identities.filter((i) => i.provider === 'wallet').map((i) => ({ address: i.walletAddress, verifiedAt: i.verifiedAt })),
      linkedAccounts: user.identities.filter((i) => i.provider !== 'wallet').map((i) => ({ provider: i.provider, linkedAt: i.verifiedAt })),
      security: await this.mfa.status(user.id),
      memberships: user.memberships.map((m) => ({ estateId: m.estateId, estateName: m.estate.name, estateStatus: m.estate.status, role: m.role, joinedAt: m.joinedAt })),
      // Server-derived; the client never tells the API which role it has.
      roles: user.isPlatformAdmin ? [...roles, 'ADMIN'] : roles,
    };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const current = await this.prisma.userProfile.findUnique({ where: { userId }, select: { phone: true } });
    const phoneChanged = dto.phone !== undefined && dto.phone !== current?.phone;
    await this.prisma.userProfile.upsert({ where: { userId }, update: { ...dto, ...(phoneChanged ? { phoneVerifiedAt: null } : {}) }, create: { userId, ...dto } });
    await this.audit.log({ actorId: userId, eventType: 'PROFILE_UPDATED', resourceType: 'USER', resourceId: userId, metadata: { fields: Object.keys(dto) } });
    return this.me(userId);
  }

  // ───────────── Passwords ─────────────

  async changePassword(user: AuthUser, dto: ChangePasswordDto) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await this.crypto.verifyPassword(row.passwordHash, dto.currentPassword))) {
      await this.audit.security('MEDIUM', 'PASSWORD_CHANGE_FAILED', 'Wrong current password on password change', { userId: user.id });
      throw new AuthException('AUTH_INVALID_CREDENTIALS', 'Current password is incorrect');
    }
    const passwordHash = await this.crypto.hashPassword(dto.newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await tx.session.updateMany({ where: { userId: user.id, id: { not: user.sessionId }, isRevoked: false }, data: { isRevoked: true, revokedReason: 'PASSWORD_CHANGED' } });
      await this.notifications.notify(tx, { userId: user.id, type: 'SECURITY_ALERT', category: 'SECURITY', priority: 'HIGH', subject: 'Your password was changed', message: 'Your DecentraWill password was changed. If this was not you, reset it immediately.', linkPath: '/settings', dedupeKey: `password-changed:${Date.now()}` });
      await this.audit.log({ actorId: user.id, eventType: 'PASSWORD_CHANGED', resourceType: 'USER', resourceId: user.id }, tx);
    });
    return { success: true };
  }

  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && user.status !== 'SUSPENDED') {
      const token = await this.tokens.issue(user.id, 'PASSWORD_RESET', 30 * MINUTE);
      this.notifications.sendSecret(user.email, 'Reset your DecentraWill password', `Use this link to choose a new password:\n${config.webUrl}/reset-password?token=${token}\n\nThe link expires in 30 minutes. If you did not request it, ignore this message.`);
      await this.audit.log({ actorId: user.id, eventType: 'PASSWORD_RESET_REQUESTED', resourceType: 'USER', resourceId: user.id });
    }
    return { accepted: true };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const passwordHash = await this.crypto.hashPassword(dto.password);
    await this.prisma.$transaction(async (tx) => {
      const used = await this.tokens.consume('PASSWORD_RESET', dto.token, tx);
      if (!used) throw new DomainException('AUTH_TOKEN_INVALID', 'This reset link is invalid or has expired');
      // Receiving the email proves control of the address, so it also verifies it.
      await tx.user.update({ where: { id: used.userId }, data: { passwordHash, failedLogins: 0, lockedUntil: null, emailVerified: true } });
      await tx.user.updateMany({ where: { id: used.userId, status: 'PENDING' }, data: { status: 'ACTIVE' } });
      await tx.session.updateMany({ where: { userId: used.userId, isRevoked: false }, data: { isRevoked: true, revokedReason: 'PASSWORD_RESET' } });
      await this.audit.log({ actorId: used.userId, eventType: 'PASSWORD_RESET', resourceType: 'USER', resourceId: used.userId }, tx);
    });
    return { success: true };
  }

  // ───────────── Step-up authentication ─────────────

  async requestStepUpOtp(user: AuthUser, channel: 'EMAIL' | 'SMS' = 'EMAIL') {
    const phone = channel === 'SMS' ? await this.mfa.verifiedPhone(user.id) : null;
    if (channel === 'SMS' && !phone) throw new DomainException('PHONE_NOT_VERIFIED', 'Verify a phone number before receiving codes by SMS');
    const code = this.crypto.generateNumericCode(6);
    await this.tokens.issue(user.id, 'STEP_UP_OTP', 5 * MINUTE, `${user.id}:${code}`);
    this.notifications.sendSecret(phone ?? user.email, 'Your DecentraWill verification code', `Your one-time verification code is ${code}. It expires in 5 minutes. Never share this code.`, channel);
    return { sent: true, channel, expiresInSec: 300 };
  }

  /**
   * Issues a short-lived step-up proof after re-verifying the user with their
   * password or an emailed one-time code. The proof is a separate token type,
   * bound to this session; an access token is never accepted in its place.
   */
  async stepUp(user: AuthUser, dto: StepUpDto) {
    const method = dto.method ?? 'PASSWORD';
    let ok = false;
    if (method === 'PASSWORD') {
      const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      ok = await this.crypto.verifyPassword(row.passwordHash, dto.verificationProof ?? '');
    } else if (method === 'OTP') {
      ok = !!(await this.tokens.consumeCode(user.id, 'STEP_UP_OTP', dto.verificationProof ?? ''));
    } else if (method === 'TOTP') {
      const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      ok = !!row.totpEnabledAt && (await this.mfa.checkTotp(row, dto.verificationProof ?? ''));
    } else {
      ok = await this.mfa.verifyAssertion(dto.passkey as unknown as AuthenticationResponseJSON, dto.flowToken ?? '', user.id).then(() => true, () => false);
    }

    if (!ok) {
      await this.audit.security('MEDIUM', 'STEP_UP_FAILED', `Step-up verification failed (${method})`, { userId: user.id });
      const recent = await this.prisma.securityEvent.count({ where: { userId: user.id, eventType: 'STEP_UP_FAILED', createdAt: { gt: new Date(Date.now() - 10 * MINUTE) } } });
      if (recent >= 5) {
        await this.prisma.session.updateMany({ where: { id: user.sessionId }, data: { isRevoked: true, revokedReason: 'STEP_UP_ABUSE' } });
        await this.audit.security('HIGH', 'STEP_UP_ABUSE', 'Session revoked after repeated failed step-up attempts', { userId: user.id });
      }
      throw new AuthException('AUTH_STEP_UP_FAILED', 'Verification failed. Check your password or code and try again.');
    }

    await this.audit.log({ actorId: user.id, eventType: 'STEP_UP_AUTHENTICATED', resourceType: 'AUTH', resourceId: user.sessionId, metadata: { method } });
    return {
      stepUpToken: signStepUpToken(user.id, user.sessionId, ({ PASSWORD: 'pwd', OTP: 'otp', TOTP: 'totp', PASSKEY: 'passkey' } as Record<string, StepUpMethod>)[method]),
      expiresAt: new Date(Date.now() + config.jwt.stepUpTtlSec * 1000),
    };
  }

  // ───────────── Wallet linking ─────────────

  /** Step 1: a single-use nonce embedded in a human-readable message to sign. */
  async walletNonce(user: AuthUser, walletAddress: string) {
    const address = walletAddress.toLowerCase();
    const message = [
      'DecentraWill wallet link',
      `Account: ${user.id}`,
      `Wallet: ${address}`,
      `Nonce: ${this.crypto.generateSecureToken(16)}`,
      `Issued: ${new Date().toISOString()}`,
      'Signing this message proves you control the wallet. It does not authorise any transaction.',
    ].join('\n');
    await this.tokens.issue(user.id, 'WALLET_NONCE', 10 * MINUTE, message, address);
    return { message, expiresInSec: 600 };
  }

  /** Step 2: verify the signature over the issued message, then link. */
  async connectWallet(user: AuthUser, dto: ConnectWalletDto) {
    const address = dto.walletAddress.toLowerCase();
    if (!(await this.blockchain.verifyWalletSignature(address, dto.message, dto.signature))) {
      await this.audit.security('MEDIUM', 'WALLET_SIGNATURE_INVALID', 'Wallet link signature did not verify', { userId: user.id });
      throw new DomainException('WALLET_SIGNATURE_INVALID', 'The signature does not match this wallet');
    }
    // The nonce is consumed exactly once and only for the wallet + account it was issued to.
    const pending = await this.prisma.oneTimeToken.findUnique({ where: { tokenHash: this.crypto.sha256(`WALLET_NONCE:${dto.message}`) } });
    if (!pending || pending.userId !== user.id || pending.context !== address || !(await this.tokens.consume('WALLET_NONCE', dto.message))) {
      await this.audit.security('MEDIUM', 'WALLET_NONCE_REPLAY', 'Wallet link attempted with an unknown, expired or reused nonce', { userId: user.id });
      throw new DomainException('WALLET_NONCE_INVALID', 'This wallet challenge is invalid, expired or already used. Request a new one.');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.authIdentity.create({ data: { userId: user.id, provider: 'wallet', providerId: address, walletAddress: address, verifiedAt: new Date() } });
        await this.audit.log({ actorId: user.id, eventType: 'WALLET_CONNECTED', resourceType: 'IDENTITY', resourceId: address }, tx);
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const owner = await this.prisma.authIdentity.findUnique({ where: { provider_providerId: { provider: 'wallet', providerId: address } } });
      if (owner?.userId !== user.id) {
        await this.audit.security('HIGH', 'WALLET_ALREADY_LINKED', 'Attempt to link a wallet owned by another account', { userId: user.id });
        throw new ConflictException('WALLET_ALREADY_LINKED', 'This wallet is already linked to another account');
      }
    }
    return { walletAddress: address, linked: true };
  }

  async removeWallet(user: AuthUser, walletAddress: string) {
    const res = await this.prisma.authIdentity.deleteMany({ where: { userId: user.id, provider: 'wallet', providerId: walletAddress.toLowerCase() } });
    if (res.count === 0) throw new NotFoundException('Wallet not found');
    await this.audit.log({ actorId: user.id, eventType: 'WALLET_REMOVED', resourceType: 'IDENTITY', resourceId: walletAddress.toLowerCase() });
    return { removed: true };
  }

  // ───────────── Digital signing keys (ECDSA P-256) ─────────────

  listSigningKeys(userId: string) {
    return this.prisma.signingKey.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, label: true, algorithm: true, fingerprint: true, publicKeySpki: true, createdAt: true, lastUsedAt: true },
    });
  }

  async registerSigningKey(user: AuthUser, dto: RegisterSigningKeyDto) {
    let der: Buffer;
    try {
      der = Buffer.from(dto.publicKeySpki.trim(), 'base64');
      const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
        throw new Error('Must be ECDSA P-256');
      }
    } catch {
      throw new DomainException('SIGNING_KEY_INVALID', 'Public key must be a valid base64 DER SPKI ECDSA P-256 key');
    }
    const fingerprint = createHash('sha256').update(der).digest('hex');
    const existing = await this.prisma.signingKey.findUnique({ where: { fingerprint } });
    if (existing) {
      if (existing.userId === user.id && !existing.revokedAt) {
        return { id: existing.id, label: existing.label, algorithm: existing.algorithm, fingerprint: existing.fingerprint, createdAt: existing.createdAt };
      }
      throw new ConflictException('SIGNING_KEY_EXISTS', 'This signing key is already registered');
    }
    const created = await this.prisma.$transaction(async (tx) => {
      const k = await tx.signingKey.create({
        data: { userId: user.id, label: dto.label?.trim() || 'Browser Signing Key', publicKeySpki: dto.publicKeySpki.trim(), fingerprint },
      });
      await this.audit.log({ actorId: user.id, eventType: 'SIGNING_KEY_REGISTERED', resourceType: 'IDENTITY', resourceId: k.id, metadata: { fingerprint } }, tx);
      return k;
    });
    return { id: created.id, label: created.label, algorithm: created.algorithm, fingerprint: created.fingerprint, createdAt: created.createdAt };
  }

  async revokeSigningKey(user: AuthUser, keyId: string) {
    const res = await this.prisma.signingKey.updateMany({ where: { id: keyId, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (res.count === 0) throw new NotFoundException('Signing key not found');
    await this.audit.log({ actorId: user.id, eventType: 'SIGNING_KEY_REVOKED', resourceType: 'IDENTITY', resourceId: keyId });
    return { revoked: true };
  }
}
