import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import { currentContext } from './request-context';

const DEFAULT_CODES: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'AUTH_INVALID_CREDENTIALS',
  403: 'ACCESS_DENIED',
  404: 'RESOURCE_NOT_FOUND',
  409: 'CONFLICT',
  413: 'FILE_TOO_LARGE',
  429: 'RATE_LIMITED',
};

/**
 * Renders every failure as
 * { statusCode, code, message, correlationId, details }.
 * Unexpected errors are logged with their stack but never returned to the
 * client: the response carries only a generic message and the correlation id.
 */
@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpException');

  catch(exception: any, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();
    const correlationId = currentContext()?.correlationId || (request.headers['x-correlation-id'] as string) || 'unknown';

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected error occurred. Quote the correlation id when contacting support.';
    let details: unknown = {};

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse() as any;
      code = (typeof body === 'object' && body.code) || DEFAULT_CODES[status] || 'ERROR';
      if (typeof body === 'string') {
        message = body;
      } else if (Array.isArray(body.message)) {
        // class-validator output
        message = 'Request validation failed';
        details = { validationErrors: body.message };
      } else {
        message = body.message || exception.message;
        details = body.details || {};
      }
    } else if (exception?.type === 'entity.too.large' || exception?.code === 'LIMIT_FILE_SIZE') {
      status = HttpStatus.PAYLOAD_TOO_LARGE;
      code = 'FILE_TOO_LARGE';
      message = 'The uploaded payload exceeds the maximum allowed size';
    } else if (exception?.code === 'P2025') {
      status = HttpStatus.NOT_FOUND;
      code = 'RESOURCE_NOT_FOUND';
      message = 'Resource not found';
    } else {
      this.logger.error(`${request.method} ${request.originalUrl} failed: ${exception?.message}`, exception?.stack);
    }

    response.status(status).json({ statusCode: status, code, message, correlationId, details });
  }
}
