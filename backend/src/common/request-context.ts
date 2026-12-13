import { AsyncLocalStorage } from 'async_hooks';
import { randomBytes } from 'crypto';

/**
 * Per-request (and per-job) context. It lets the audit trail, outbox and logs
 * pick up the correlation id / trace id without threading them through every
 * service signature, so the id survives HTTP -> service -> audit -> outbox ->
 * job -> worker -> provider.
 */
export interface RequestContext {
  correlationId: string;
  traceId: string;
  ip?: string;
  userAgent?: string;
  userId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const newCorrelationId = () => `req_${randomBytes(8).toString('hex')}`;
export const newTraceId = () => randomBytes(16).toString('hex');

export function runWithContext<T>(ctx: Partial<RequestContext>, fn: () => T): T {
  return storage.run(
    {
      correlationId: ctx.correlationId || newCorrelationId(),
      traceId: ctx.traceId || newTraceId(),
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      userId: ctx.userId,
    },
    fn,
  );
}

export const currentContext = (): RequestContext | undefined => storage.getStore();

/** Parses a W3C `traceparent` header; returns the trace id or undefined. */
export function traceIdFromTraceparent(header?: string): string | undefined {
  const m = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/.exec(header || '');
  return m && !/^0+$/.test(m[1]) ? m[1] : undefined;
}
