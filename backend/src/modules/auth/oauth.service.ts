import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from './auth.service';
import { AuthRateLimit, AuthUser, CurrentUser, Public, RequireStepUp } from '../../common/decorators';
import { signFlowToken, verifyFlowToken } from '../../common/guards';
import { AuthException, ConflictException, ForbiddenException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { config } from '../../config/configuration';

interface OAuthProfile {
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

/** Sign-in provider boundary. Add a vendor by implementing these two calls. */
export interface OAuthProvider {
  readonly id: string;
  readonly name: string;
  authorizationUrl(p: { state: string; codeChallenge: string; redirectUri: string }): Promise<string>;
  /** Exchanges the code (with the PKCE verifier) and returns the provider's verified profile. */
  exchange(p: { code: string; codeVerifier: string; redirectUri: string }): Promise<OAuthProfile>;
}

/**
 * Any OpenID Connect provider via discovery. The profile comes from the
 * userinfo endpoint, called server-to-server over TLS with the access token
 * just issued to our client, so no id_token signature handling is needed.
 */
export class OidcProvider implements OAuthProvider {
  readonly id = 'oidc';
  private discovery?: Promise<{ authorization_endpoint: string; token_endpoint: string; userinfo_endpoint: string }>;

  constructor(
    readonly name: string,
    private readonly cfg: typeof config.oidc,
  ) {}

  private endpoints() {
    this.discovery ??= fetch(`${this.cfg.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) }).then(async (r) => {
      if (!r.ok) throw new Error(`OIDC discovery failed: HTTP ${r.status}`);
      return r.json();
    });
    this.discovery.catch(() => (this.discovery = undefined)); // retry discovery next time
    return this.discovery;
  }

  async authorizationUrl({ state, codeChallenge, redirectUri }: { state: string; codeChallenge: string; redirectUri: string }) {
    const url = new URL((await this.endpoints()).authorization_endpoint);
    url.search = new URLSearchParams({ response_type: 'code', client_id: this.cfg.clientId, redirect_uri: redirectUri, scope: this.cfg.scope, state, code_challenge: codeChallenge, code_challenge_method: 'S256' }).toString();
    return url.toString();
  }

  async exchange({ code, codeVerifier, redirectUri }: { code: string; codeVerifier: string; redirectUri: string }): Promise<OAuthProfile> {
    const ep = await this.endpoints();
    const tokenRes = await fetch(ep.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, code_verifier: codeVerifier }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) throw new Error(`token endpoint returned HTTP ${tokenRes.status}`);
    const { access_token } = (await tokenRes.json()) as { access_token?: string };
    if (!access_token) throw new Error('no access token');
    const infoRes = await fetch(ep.userinfo_endpoint, { headers: { authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(10_000) });
    if (!infoRes.ok) throw new Error(`userinfo returned HTTP ${infoRes.status}`);
    const info = (await infoRes.json()) as { sub?: string; email?: string; email_verified?: boolean | string; name?: string };
    if (!info.sub) throw new Error('userinfo has no subject');
    return { subject: info.sub, email: info.email?.toLowerCase() ?? null, emailVerified: info.email_verified === true || info.email_verified === 'true', name: info.name ?? null };
  }
}

const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const REDIRECT_URI = () => `${config.webUrl}/auth/oauth/callback`;

interface OAuthFlow {
  p: string; // provider id
  s: string; // state
  v: string; // PKCE verifier
  m: 'login' | 'link';
  uid: string | null;
}

@Injectable()
export class OAuthService {
  readonly providers = new Map<string, OAuthProvider>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
  ) {
    if (config.oidc.issuer) this.providers.set('oidc', new OidcProvider(config.oidc.name, config.oidc));
  }

  list() {
    return [...this.providers.values()].map((p) => ({ id: p.id, name: p.name }));
  }

  private provider(id: string) {
    const p = this.providers.get(id);
    if (!p) throw new NotFoundException('Sign-in provider not available');
    return p;
  }

  /** Returns where to send the browser, plus a flowToken the SPA keeps (sessionStorage) and posts back with the code. */
  async start(providerId: string, mode: 'login' | 'link', userId: string | null) {
    const provider = this.provider(providerId);
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    const authorizationUrl = await provider.authorizationUrl({ state, codeChallenge: pkceChallenge(verifier), redirectUri: REDIRECT_URI() });
    const flow: OAuthFlow = { p: provider.id, s: state, v: verifier, m: mode, uid: userId };
    return { authorizationUrl, flowToken: signFlowToken('oauth', flow as unknown as Record<string, unknown>, 600) };
  }

  private async profile(providerId: string, code: string, state: string, flowToken: string, mode: 'login' | 'link') {
    const flow = verifyFlowToken<OAuthFlow>('oauth', flowToken);
    if (flow.p !== providerId || flow.m !== mode || !this.crypto.safeEqual(flow.s, state)) {
      await this.audit.security('MEDIUM', 'OAUTH_STATE_MISMATCH', 'OAuth callback with a state that does not match its flow');
      throw new AuthException('AUTH_TOKEN_INVALID', 'This sign-in attempt does not match. Start again.');
    }
    try {
      return { flow, profile: await this.provider(providerId).exchange({ code, codeVerifier: flow.v, redirectUri: REDIRECT_URI() }) };
    } catch (err: any) {
      await this.audit.security('MEDIUM', 'OAUTH_EXCHANGE_FAILED', `OAuth code exchange failed: ${err.message}`);
      throw new AuthException('OAUTH_FAILED', 'The sign-in provider did not confirm this sign-in. Try again.');
    }
  }

  /**
   * Sign in with a linked identity, or create an account for a new verified
   * email. An existing account is never taken over by email match: it must
   * link the provider from its own settings first.
   */
  async login(providerId: string, code: string, state: string, flowToken: string) {
    const { profile } = await this.profile(providerId, code, state, flowToken, 'login');
    const identity = await this.prisma.authIdentity.findUnique({ where: { provider_providerId: { provider: providerId, providerId: profile.subject } }, include: { user: true } });
    if (identity) {
      this.auth.assertCanSignIn(identity.user);
      return this.auth.finishLogin(identity.user, `oauth:${providerId}`);
    }
    if (!profile.email || !profile.emailVerified) throw new ForbiddenException('OAUTH_EMAIL_UNVERIFIED', 'The provider did not confirm an email address for this account');
    if (await this.prisma.user.findUnique({ where: { email: profile.email } })) {
      throw new ConflictException('OAUTH_ACCOUNT_EXISTS', 'An account with this email already exists. Sign in with your password, then connect this provider in Settings.');
    }
    // No usable password: the person can set one later through "forgot password".
    const passwordHash = await this.crypto.hashPassword(this.crypto.generateSecureToken(32));
    let user;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const u = await tx.user.create({ data: { email: profile.email!, passwordHash, status: 'ACTIVE', emailVerified: true, profile: { create: { fullName: profile.name } } } });
        await tx.authIdentity.create({ data: { userId: u.id, provider: providerId, providerId: profile.subject, verifiedAt: new Date() } });
        await this.audit.log({ actorId: u.id, eventType: 'USER_REGISTERED', resourceType: 'USER', resourceId: u.id, metadata: { via: `oauth:${providerId}` } }, tx);
        return u;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('OAUTH_ACCOUNT_EXISTS', 'An account with this email already exists');
      throw err;
    }
    return this.auth.finishLogin(user, `oauth:${providerId}`);
  }

  async link(user: AuthUser, providerId: string, code: string, state: string, flowToken: string) {
    const { flow, profile } = await this.profile(providerId, code, state, flowToken, 'link');
    if (flow.uid !== user.id) throw new ForbiddenException('ACCESS_DENIED', 'This connection was started by another account');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.authIdentity.create({ data: { userId: user.id, provider: providerId, providerId: profile.subject, verifiedAt: new Date() } });
        await this.audit.log({ actorId: user.id, eventType: 'OAUTH_LINKED', resourceType: 'IDENTITY', resourceId: providerId }, tx);
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const owner = await this.prisma.authIdentity.findUnique({ where: { provider_providerId: { provider: providerId, providerId: profile.subject } } });
      if (owner?.userId !== user.id) {
        await this.audit.security('HIGH', 'OAUTH_ALREADY_LINKED', 'Attempt to link a provider account owned by another user', { userId: user.id });
        throw new ConflictException('OAUTH_ALREADY_LINKED', 'This provider account is already connected to another DecentraWill account');
      }
    }
    return { provider: providerId, linked: true };
  }

  async unlink(user: AuthUser, providerId: string) {
    if (providerId === 'wallet') throw new NotFoundException('Use DELETE /wallets/:address for wallets');
    const res = await this.prisma.authIdentity.deleteMany({ where: { userId: user.id, provider: providerId } });
    if (res.count === 0) throw new NotFoundException('This provider is not connected');
    await this.audit.log({ actorId: user.id, eventType: 'OAUTH_UNLINKED', resourceType: 'IDENTITY', resourceId: providerId });
    return { provider: providerId, linked: false };
  }
}

class OAuthCallbackDto {
  @ApiProperty() @IsString() @MaxLength(2000) code!: string;
  @ApiProperty() @IsString() @MaxLength(200) state!: string;
  @ApiProperty({ description: 'flowToken returned by the start call' }) @IsString() @MaxLength(4000) flowToken!: string;
}

@ApiTags('Authentication')
@Controller('api/v1')
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  @Public()
  @Get('auth/oauth/providers')
  @ApiOperation({ summary: 'Sign-in providers that are configured (empty when none)' })
  providers() {
    return this.oauth.list();
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/oauth/:provider/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Begin provider sign-in (authorization code + PKCE). Keep flowToken and post it back with the code.' })
  start(@Param('provider') provider: string) {
    return this.oauth.start(provider, 'login', null);
  }

  @Public()
  @AuthRateLimit()
  @Post('auth/oauth/:provider/callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Finish provider sign-in. Same result shape as POST /auth/login (may require MFA).' })
  callback(@Param('provider') provider: string, @Body() dto: OAuthCallbackDto) {
    return this.oauth.login(provider, dto.code, dto.state, dto.flowToken);
  }

  @ApiBearerAuth()
  @Post('auth/oauth/:provider/link-start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Begin connecting a provider account to the signed-in user' })
  linkStart(@CurrentUser('id') userId: string, @Param('provider') provider: string) {
    return this.oauth.start(provider, 'link', userId);
  }

  @ApiBearerAuth()
  @Post('auth/oauth/:provider/link')
  @HttpCode(200)
  @ApiOperation({ summary: 'Finish connecting a provider account' })
  link(@CurrentUser() user: AuthUser, @Param('provider') provider: string, @Body() dto: OAuthCallbackDto) {
    return this.oauth.link(user, provider, dto.code, dto.state, dto.flowToken);
  }

  @ApiBearerAuth()
  @RequireStepUp()
  @Delete('auth/oauth/:provider')
  @ApiOperation({ summary: 'Disconnect a provider account (step-up required)' })
  unlink(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    return this.oauth.unlink(user, provider);
  }
}
