import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Every domain failure carries a stable machine-readable code (docs/api.md
 * lists them). The global filter renders:
 * { statusCode, code, message, correlationId, details }
 */
export class DomainException extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    public readonly details: Record<string, unknown> = {},
  ) {
    super({ code, message, details }, status);
  }
}

export class AuthException extends DomainException {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, HttpStatus.UNAUTHORIZED, details);
  }
}

export class ForbiddenException extends DomainException {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, HttpStatus.FORBIDDEN, details);
  }
}

export class NotFoundException extends DomainException {
  constructor(message = 'Resource not found', details?: Record<string, unknown>) {
    super('RESOURCE_NOT_FOUND', message, HttpStatus.NOT_FOUND, details);
  }
}

export class ConflictException extends DomainException {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, HttpStatus.CONFLICT, details);
  }
}

/** The request was well-formed but a policy / workflow gate is not satisfied. */
export class UnprocessableException extends DomainException {
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(code, message, HttpStatus.UNPROCESSABLE_ENTITY, details);
  }
}

export class TooManyRequestsException extends DomainException {
  constructor(retryAfterSec: number) {
    super('RATE_LIMITED', 'Too many requests. Please retry shortly.', HttpStatus.TOO_MANY_REQUESTS, { retryAfterSec });
  }
}

/** True for PostgreSQL unique-violation errors surfaced by Prisma. */
export const isUniqueViolation = (err: any): boolean =>
  err?.code === 'P2002' || (err?.code === 'P2010' && err?.meta?.code === '23505') || /23505|unique constraint/i.test(err?.message || '');
