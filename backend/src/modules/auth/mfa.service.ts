import { Injectable } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService, WrappedKey } from '../../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { AuthException, ConflictException, DomainException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { AuthUser } from '../../common/decorators';
import { signFlowToken, verifyFlowToken } from '../../common/guards';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../../common/totp';
import { config } from '../../config/configuration';

const MINUTE = 60 * 1000;
const RECOVERY_CODES = 10;
const E164 = /^\+[1-9]\d{6,14}$/;

/** Single-use secrets, hashed at rest (shared by password, email, MFA and passkey flows). */
@Injectable()
export class TokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  hash(purpose: string, raw: string) {
    return this.crypto.sha256(`${purpose}:${raw}`);
  }

  /** Only the newest token of a kind stays valid. */
  async issue(userId: string, purpose: string, ttlMs: number, raw = this.crypto.generateSecureToken(32), context?: string) {
    await this.prisma.oneTimeToken.deleteMany({ where: { userId, purpose, usedAt: null } });
    await this.prisma.oneTimeToken.create({ data: { userId, purpose, tokenHash: this.hash(purpose, raw), context, expiresAt: new Date(Date.now() + ttlMs) } });
    return raw;
  }

  /** Atomically marks a token used; returns it, or null if invalid/expired/already used. */
  async consume(purpose: string, raw: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const tokenHash = this.hash(purpose, raw);
    const used = await db.oneTimeToken.updateMany({ where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    return used.count === 1 ? db.oneTimeToken.findUnique({ where: { tokenHash } }) : null;
  }

  /**
   * Checks a short code against the user's outstanding token of `purpose`,
   * allowing at most 5 wrong guesses before the token is destroyed.
   */
  async consumeCode(userId: string, purpose: string, code: string) {
    const pending = await this.prisma.oneTimeToken.findFirst({ where: { userId, purpose, usedAt: null, expiresAt: { gt: new Date() } } });
    if (!pending) return null;
    if (pending.attempts >= 5) {
      await this.prisma.oneTimeToken.delete({ where: { id: pending.id } });
      return null;
    }
    const used = await this.consume(purpose, `${userId}:${code}`);
    if (!used) await this.prisma.oneTimeToken.update({ where: { id: pending.id }, data: { attempts: { increment: 1 } } });
    return used;
  }

  /** Records that a value (TOTP step, passkey challenge) was used; false if it already was. */
  async markOnce(userId: string, purpose: string, value: string, ttlMs: number) {
    try {
      await this.prisma.oneTimeToken.create({ data: { userId, purpose, tokenHash: this.hash(purpose, `${userId}:${value}`), usedAt: new Date(), expiresAt: new Date(Date.now() + ttlMs) } });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  }
}

/**
 * Second factors and phone verification: authenticator-app TOTP with
 * recovery codes, SMS one-time codes, and passkeys (WebAuthn).
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  async status(userId: string) {
    const [user, passkeys, signingKeys, recovery, profile] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { totpEnabledAt: true } }),
      this.prisma.webAuthnCredential.count({ where: { userId } }),
      this.prisma.signingKey.count({ where: { userId, revokedAt: null } }),
      this.prisma.oneTimeToken.count({ where: { userId, purpose: 'MFA_RECOVERY', usedAt: null } }),
      this.prisma.userProfile.findUnique({ where: { userId }, select: { phone: true, phoneVerifiedAt: true } }),
    ]);
    return { totpEnabled: !!user.totpEnabledAt, recoveryCodesRemaining: recovery, passkeys, signingKeys, phoneVerified: !!profile?.phoneVerifiedAt && !!profile.phone };
  }

  // ───────────── Authenticator app (TOTP) ─────────────

  /** Step 1 (step-up required): a fresh secret, not active until confirmed with a code. */
  async totpSetup(user: AuthUser) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (row.totpEnabledAt) throw new ConflictException('MFA_ALREADY_ENABLED', 'An authenticator app is already enabled. Disable it first to replace it.');
    const secret = newTotpSecret();
    await this.prisma.user.update({ where: { id: user.id }, data: { totpSecret: (await this.crypto.sealSecret(secret)) as unknown as Prisma.InputJsonValue } });
    return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
  }

  /** Step 2: prove the app is set up; returns recovery codes exactly once. */
  async totpEnable(user: AuthUser, code: string) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (row.totpEnabledAt) throw new ConflictException('MFA_ALREADY_ENABLED', 'An authenticator app is already enabled');
    if (!row.totpSecret || !(await this.checkTotp(row, code))) throw new AuthException('MFA_CODE_INVALID', 'That code is not valid. Check the time on your device and try again.');
    await this.prisma.user.update({ where: { id: user.id }, data: { totpEnabledAt: new Date() } });
    const recoveryCodes = await this.replaceRecoveryCodes(user.id);
    await this.securityChange(user.id, 'MFA_TOTP_ENABLED', 'Two-step sign-in was turned on', 'An authenticator app is now required when you sign in.');
    return { enabled: true, recoveryCodes };
  }

  async totpDisable(user: AuthUser) {
    const res = await this.prisma.user.updateMany({ where: { id: user.id, totpEnabledAt: { not: null } }, data: { totpEnabledAt: null, totpSecret: Prisma.DbNull } });
    if (res.count === 0) throw new NotFoundException('No authenticator app is enabled');
    await this.prisma.oneTimeToken.deleteMany({ where: { userId: user.id, purpose: 'MFA_RECOVERY' } });
    await this.securityChange(user.id, 'MFA_TOTP_DISABLED', 'Two-step sign-in was turned off', 'Your authenticator app is no longer required to sign in. If this was not you, secure your account now.');
    return { enabled: false };
  }

  async regenerateRecoveryCodes(user: AuthUser) {
    const row = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!row.totpEnabledAt) throw new ConflictException('MFA_NOT_ENABLED', 'Turn on an authenticator app first');
    const recoveryCodes = await this.replaceRecoveryCodes(user.id);
    await this.audit.log({ actorId: user.id, eventType: 'MFA_RECOVERY_CODES_REGENERATED', resourceType: 'USER', resourceId: user.id });
    return { recoveryCodes };
  }

  private async replaceRecoveryCodes(userId: string) {
    const codes = Array.from({ length: RECOVERY_CODES }, () => this.crypto.generateSecureToken(5).replace(/(.{5})/, '$1-'));
    const expiresAt = new Date(Date.now() + 10 * 365 * 24 * 60 * MINUTE);
    await this.prisma.$transaction([
      this.prisma.oneTimeToken.deleteMany({ where: { userId, purpose: 'MFA_RECOVERY' } }),
      this.prisma.oneTimeToken.createMany({ data: codes.map((c) => ({ userId, purpose: 'MFA_RECOVERY', tokenHash: this.tokens.hash('MFA_RECOVERY', `${userId}:${c}`), expiresAt })) }),
    ]);
    return codes;
  }

  /** Valid current code whose time step was never used before (a replayed code fails). */
  async checkTotp(user: Pick<User, 'id' | 'totpSecret'>, code: string) {
    if (!user.totpSecret) return false;
    const step = verifyTotp(await this.crypto.openSecret(user.totpSecret as unknown as WrappedKey), code.trim());
    return step !== null && (await this.tokens.markOnce(user.id, 'TOTP_USED', String(step), 3 * MINUTE));
  }

  async checkRecoveryCode(userId: string, code: string) {
    const used = await this.tokens.consume('MFA_RECOVERY', `${userId}:${code.trim().toLowerCase()}`);
    if (used) await this.securityChange(userId, 'MFA_RECOVERY_CODE_USED', 'A recovery code was used', 'A recovery code was used to sign in. Generate new codes if you are running low.');
    return !!used;
  }

  // ───────────── Phone verification (SMS) ─────────────

  async sendPhoneCode(user: AuthUser) {
    const profile = await this.prisma.userProfile.findUnique({ where: { userId: user.id } });
    if (!profile?.phone || !E164.test(profile.phone)) throw new DomainException('PHONE_INVALID', 'Save a phone number in international format (for example +14155550100) first');
    const code = this.crypto.generateNumericCode(6);
    await this.tokens.issue(user.id, 'PHONE_VERIFY', 10 * MINUTE, `${user.id}:${code}`, profile.phone);
    this.notifications.sendSecret(profile.phone, 'DecentraWill phone verification', `Your DecentraWill verification code is ${code}. It expires in 10 minutes.`, 'SMS');
    return { sent: true, expiresInSec: 600, phone: profile.phone.replace(/.(?=.{4})/g, '•') };
  }

  async verifyPhone(user: AuthUser, code: string) {
    const used = await this.tokens.consumeCode(user.id, 'PHONE_VERIFY', code.trim());
    const profile = await this.prisma.userProfile.findUnique({ where: { userId: user.id } });
    // The code is bound to the number it was sent to; changing the number in between invalidates it.
    if (!used || !profile?.phone || used.context !== profile.phone) throw new AuthException('PHONE_CODE_INVALID', 'That code is not valid or has expired');
    await this.prisma.userProfile.update({ where: { userId: user.id }, data: { phoneVerifiedAt: new Date() } });
    await this.audit.log({ actorId: user.id, eventType: 'PHONE_VERIFIED', resourceType: 'USER', resourceId: user.id });
    return { phoneVerified: true };
  }

  async verifiedPhone(userId: string) {
    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    return profile?.phoneVerifiedAt && profile.phone ? profile.phone : null;
  }

  // ───────────── Passkeys (WebAuthn) ─────────────

  async registrationOptions(user: AuthUser) {
    const [profile, existing] = await Promise.all([
      this.prisma.userProfile.findUnique({ where: { userId: user.id } }),
      this.prisma.webAuthnCredential.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } }),
    ]);
    const options = await generateRegistrationOptions({
      rpName: config.webauthn.rpName,
      rpID: config.webauthn.rpId,
      userName: user.email,
      userID: Buffer.from(user.id),
      userDisplayName: profile?.fullName ?? user.email,
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransportFuture[] })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    await this.tokens.issue(user.id, 'WEBAUTHN_CHALLENGE', 5 * MINUTE, options.challenge);
    return options;
  }

  async register(user: AuthUser, response: RegistrationResponseJSON, name?: string) {
    const challenge = this.challengeOf(response);
    const token = challenge ? await this.prisma.oneTimeToken.findUnique({ where: { tokenHash: this.tokens.hash('WEBAUTHN_CHALLENGE', challenge) } }) : null;
    if (!token || token.userId !== user.id || !(await this.tokens.consume('WEBAUTHN_CHALLENGE', challenge!))) {
      throw new AuthException('PASSKEY_INVALID', 'This passkey request has expired. Try again.');
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: config.webauthn.origins, expectedRPID: config.webauthn.rpId, requireUserVerification: true });
    } catch (err: any) {
      throw new AuthException('PASSKEY_INVALID', `The passkey could not be verified: ${err.message}`);
    }
    if (!verification.verified || !verification.registrationInfo) throw new AuthException('PASSKEY_INVALID', 'The passkey could not be verified');
    const { credential } = verification.registrationInfo;
    try {
      const saved = await this.prisma.webAuthnCredential.create({
        data: { userId: user.id, credentialId: credential.id, publicKey: Buffer.from(credential.publicKey), counter: BigInt(credential.counter), transports: credential.transports ?? [], name: name?.trim() || 'Passkey' },
      });
      await this.securityChange(user.id, 'PASSKEY_ADDED', 'A passkey was added', `A passkey ("${saved.name}") can now be used to sign in to your account.`);
      return { id: saved.id, name: saved.name, createdAt: saved.createdAt };
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('PASSKEY_EXISTS', 'This passkey is already registered');
      throw err;
    }
  }

  list(userId: string) {
    return this.prisma.webAuthnCredential.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, createdAt: true, lastUsedAt: true } });
  }

  async remove(user: AuthUser, id: string) {
    const res = await this.prisma.webAuthnCredential.deleteMany({ where: { id, userId: user.id } });
    if (res.count === 0) throw new NotFoundException('Passkey not found');
    await this.securityChange(user.id, 'PASSKEY_REMOVED', 'A passkey was removed', 'A passkey was removed from your account.');
    return { removed: true };
  }

  /**
   * Options for a sign-in (no user: discoverable credentials) or a step-up
   * (limited to the user's own passkeys). The challenge travels in a signed
   * flow token, because no account is known before a passkey sign-in.
   */
  async authenticationOptions(userId?: string) {
    const allow = userId ? await this.prisma.webAuthnCredential.findMany({ where: { userId }, select: { credentialId: true, transports: true } }) : [];
    if (userId && allow.length === 0) throw new NotFoundException('No passkey is registered for this account');
    const options = await generateAuthenticationOptions({
      rpID: config.webauthn.rpId,
      userVerification: 'required',
      allowCredentials: allow.map((c) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransportFuture[] })),
    });
    return { options, flowToken: signFlowToken('passkey', { challenge: options.challenge, uid: userId ?? null }) };
  }

  /** Verifies an assertion and returns the owning user id. Each challenge works once. */
  async verifyAssertion(response: AuthenticationResponseJSON, flowToken: string, expectedUserId?: string): Promise<string> {
    const flow = verifyFlowToken<{ challenge: string; uid: string | null }>('passkey', flowToken);
    const fail = async (reason: string) => {
      await this.audit.security('MEDIUM', 'PASSKEY_ASSERTION_FAILED', `Passkey verification failed: ${reason}`, { userId: expectedUserId });
      return new AuthException('PASSKEY_INVALID', 'The passkey could not be verified');
    };
    const cred = await this.prisma.webAuthnCredential.findUnique({ where: { credentialId: response?.id ?? '' } });
    if (!cred) throw await fail('unknown credential');
    if ((flow.uid && flow.uid !== cred.userId) || (expectedUserId && expectedUserId !== cred.userId)) throw await fail('credential belongs to another account');

    let result;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: flow.challenge,
        expectedOrigin: config.webauthn.origins,
        expectedRPID: config.webauthn.rpId,
        credential: { id: cred.credentialId, publicKey: new Uint8Array(cred.publicKey), counter: Number(cred.counter), transports: cred.transports as AuthenticatorTransportFuture[] },
        requireUserVerification: true,
      });
    } catch (err: any) {
      throw await fail(err.message);
    }
    if (!result.verified) throw await fail('signature');
    if (!(await this.tokens.markOnce(cred.userId, 'WEBAUTHN_USED', flow.challenge, 10 * MINUTE))) throw await fail('challenge replayed');
    await this.prisma.webAuthnCredential.update({ where: { id: cred.id }, data: { counter: BigInt(result.authenticationInfo.newCounter), lastUsedAt: new Date() } });
    return cred.userId;
  }

  private challengeOf(response: RegistrationResponseJSON): string | null {
    try {
      return JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf8')).challenge ?? null;
    } catch {
      return null;
    }
  }

  private async securityChange(userId: string, eventType: string, subject: string, message: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.notifications.notify(tx, { userId, type: 'SECURITY_ALERT', category: 'SECURITY', priority: 'HIGH', subject, message, linkPath: '/settings', dedupeKey: `${eventType}:${Date.now()}` });
      await this.audit.log({ actorId: userId, eventType, resourceType: 'USER', resourceId: userId }, tx);
    });
  }
}
