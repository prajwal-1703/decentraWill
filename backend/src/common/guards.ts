import { CanActivate, ExecutionContext, Injectable, OnModuleDestroy } from '@nestjs/common';
import IORedis from 'ioredis';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '../database/prisma.service';
import { config } from '../config/configuration';
import { AuthException, ForbiddenException, TooManyRequestsException } from './exceptions';
import { AuthUser, IS_PUBLIC_KEY, PLATFORM_ADMIN_KEY, RATE_LIMIT_KEY, REQUIRE_STEP_UP_KEY } from './decorators';
import { currentContext } from './request-context';

const JWT_ALG: jwt.Algorithm = 'HS256';

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  typ: 'access';
}

export interface StepUpClaims {
  sub: string;
  sid: string;
  typ: 'step-up';
  amr: StepUpMethod;
}

export function signAccessToken(userId: string, sessionId: string): string {
  return jwt.sign({ sub: userId, sid: sessionId, typ: 'access' }, config.jwt.accessSecret, {
    algorithm: JWT_ALG,
    expiresIn: config.jwt.accessTtlSec,
  });
}

export type StepUpMethod = 'pwd' | 'otp' | 'totp' | 'passkey';

export function signStepUpToken(userId: string, sessionId: string, amr: StepUpMethod): string {
  return jwt.sign({ sub: userId, sid: sessionId, typ: 'step-up', amr }, config.jwt.stepUpSecret, {
    algorithm: JWT_ALG,
    expiresIn: config.jwt.stepUpTtlSec,
  });
}

/**
 * Short-lived signed state for pre-login flows (passkey challenge, OAuth
 * state + PKCE verifier) where no account exists yet to attach a OneTimeToken
 * to. Each kind uses a distinct audience, so tokens are not interchangeable.
 */
const flowSecret = () => `${config.jwt.stepUpSecret}:flow`;
export function signFlowToken(kind: string, payload: Record<string, unknown>, ttlSec = 300): string {
  return jwt.sign(payload, flowSecret(), { algorithm: JWT_ALG, expiresIn: ttlSec, audience: `flow:${kind}` });
}
export function verifyFlowToken<T>(kind: string, token: string | undefined): T {
  try {
    return jwt.verify(token ?? '', flowSecret(), { algorithms: [JWT_ALG], audience: `flow:${kind}` }) as T;
  } catch {
    throw new AuthException('AUTH_TOKEN_INVALID', 'This sign-in attempt has expired. Start again.');
  }
}

/**
 * Validates a step-up proof. It is signed with its own secret and bound to
 * the user AND the session, so an ordinary access token (or a proof issued to
 * another session) is never accepted as step-up evidence.
 */
export function verifyStepUpToken(token: string | undefined, userId: string, sessionId: string): 'valid' | 'missing' | 'invalid' {
  if (!token) return 'missing';
  try {
    const claims = jwt.verify(token, config.jwt.stepUpSecret, { algorithms: [JWT_ALG] }) as StepUpClaims;
    return claims.typ === 'step-up' && claims.sub === userId && claims.sid === sessionId ? 'valid' : 'invalid';
  } catch {
    return 'invalid';
  }
}

/**
 * Global guard: authenticated by default. Verifies the access token, the
 * backing session (revocation / expiry), the account state, then optional
 * step-up and platform-admin requirements. Estate-level authorisation is done
 * in the services through AccessService because it depends on the resource.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const request = context.switchToHttp().getRequest();
    const header: string | undefined = request.headers['authorization'];
    if (!header?.startsWith('Bearer ')) {
      throw new AuthException('AUTH_INVALID_CREDENTIALS', 'Authentication is required');
    }

    let claims: AccessTokenClaims;
    try {
      claims = jwt.verify(header.slice(7), config.jwt.accessSecret, { algorithms: [JWT_ALG] }) as AccessTokenClaims;
    } catch {
      throw new AuthException('AUTH_TOKEN_EXPIRED', 'Access token is expired or invalid');
    }
    if (claims.typ !== 'access' || !claims.sid) {
      throw new AuthException('AUTH_INVALID_CREDENTIALS', 'Access token is not valid for this API');
    }

    const session = await this.prisma.session.findUnique({
      where: { id: claims.sid },
      include: {
        user: {
          include: {
            profile: { select: { kycStatus: true } },
            memberships: { where: { status: 'ACTIVE' }, select: { estateId: true, role: true } },
          },
        },
      },
    });

    if (!session || session.isRevoked || session.expiresAt < new Date() || session.userId !== claims.sub) {
      throw new AuthException('AUTH_SESSION_REVOKED', 'Session has been revoked or has expired');
    }
    if (session.user.status !== 'ACTIVE') {
      throw new ForbiddenException('ACCESS_DENIED', `Account is ${session.user.status.toLowerCase()}`);
    }

    const stepUpState = verifyStepUpToken(request.headers['x-step-up-token'], session.userId, session.id);
    const user: AuthUser = {
      id: session.user.id,
      email: session.user.email,
      sessionId: session.id,
      isPlatformAdmin: session.user.isPlatformAdmin,
      kycStatus: session.user.profile?.kycStatus ?? 'NOT_STARTED',
      stepUp: stepUpState === 'valid',
      memberships: session.user.memberships,
    };
    request.user = user;
    const ctx = currentContext();
    if (ctx) ctx.userId = user.id;

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_STEP_UP_KEY, targets)) assertStepUp(user, stepUpState);

    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN_KEY, targets) && !user.isPlatformAdmin) {
      throw new ForbiddenException('ACCESS_DENIED', 'This operation is restricted to platform administrators');
    }
    return true;
  }
}

/** Throws the right step-up error for services that require it conditionally. */
export function assertStepUp(user: AuthUser, state?: 'valid' | 'missing' | 'invalid'): void {
  if (user.stepUp) return;
  if (state === 'invalid') {
    throw new ForbiddenException('AUTH_STEP_UP_EXPIRED', 'Step-up proof is expired or invalid. Re-authenticate to continue.');
  }
  throw new ForbiddenException('AUTH_STEP_UP_REQUIRED', 'This action requires step-up authentication');
}

/**
 * Fixed-window rate limiter keyed by client IP and bucket. Counters live in
 * Redis so every API replica shares them. If Redis is unreachable the guard
 * falls back to a per-process window rather than failing open or blocking.
 */
@Injectable()
export class RateLimitGuard implements CanActivate, OnModuleDestroy {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  // Separate from the BullMQ connection: fail fast instead of queueing commands while Redis is down.
  private readonly redis = new IORedis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: true });

  constructor(private readonly reflector: Reflector) {
    this.redis.on('error', () => undefined); // reported by /health; fallback below keeps limiting
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const bucket = this.reflector.getAllAndOverride<string>(RATE_LIMIT_KEY, [context.getHandler(), context.getClass()]) || 'default';
    const limit = bucket === 'auth' ? config.security.authRateLimitPerMinute : config.security.rateLimitPerMinute;
    const key = `${config.queuePrefix}:rl:${bucket}:${context.switchToHttp().getRequest().ip}`;

    const { count, resetInMs } = await this.hit(key).catch(() => this.hitLocal(key));
    if (count > limit) {
      const retryAfter = Math.max(1, Math.ceil(resetInMs / 1000));
      context.switchToHttp().getResponse().setHeader('Retry-After', String(retryAfter));
      throw new TooManyRequestsException(retryAfter);
    }
    return true;
  }

  private async hit(key: string) {
    if (this.redis.status === 'wait') await this.redis.connect();
    const res = await this.redis.multi().incr(key).pexpire(key, 60_000, 'NX').pttl(key).exec();
    if (!res || res.some(([err]) => err)) throw new Error('rate limit counter failed');
    return { count: Number(res[0][1]), resetInMs: Number(res[2][1]) };
  }

  private hitLocal(key: string) {
    const now = Date.now();
    if (this.windows.size > 10_000) {
      for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
    }
    let window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + 60_000 };
      this.windows.set(key, window);
    }
    window.count += 1;
    return { count: window.count, resetInMs: window.resetAt - now };
  }
}
