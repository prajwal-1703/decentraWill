import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { RoleType } from '@prisma/client';

/** The authenticated principal attached to the request by JwtAuthGuard. */
export interface AuthUser {
  id: string;
  email: string;
  sessionId: string;
  isPlatformAdmin: boolean;
  kycStatus: string;
  /** True only when a valid step-up proof token accompanied this request. */
  stepUp: boolean;
  memberships: { estateId: string; role: RoleType }[];
}

/** Routes are authenticated by default; mark the few public ones explicitly. */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Requires a valid short-lived step-up proof token in `x-step-up-token`. */
export const REQUIRE_STEP_UP_KEY = 'requireStepUp';
export const RequireStepUp = () => SetMetadata(REQUIRE_STEP_UP_KEY, true);

/** Restricts a route to platform operators (User.isPlatformAdmin). */
export const PLATFORM_ADMIN_KEY = 'platformAdmin';
export const PlatformAdmin = () => SetMetadata(PLATFORM_ADMIN_KEY, true);

/** Applies the stricter authentication rate limit bucket. */
export const RATE_LIMIT_KEY = 'rateLimit';
export const AuthRateLimit = () => SetMetadata(RATE_LIMIT_KEY, 'auth');

export const CurrentUser = createParamDecorator((field: keyof AuthUser | undefined, ctx: ExecutionContext) => {
  const user: AuthUser = ctx.switchToHttp().getRequest().user;
  return field ? user?.[field] : user;
});
