import { LoggerService } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { config } from '../config/configuration';
import { currentContext, newCorrelationId, runWithContext, traceIdFromTraceparent } from './request-context';

// ───────────────────────── Structured JSON logging ─────────────────────────

/**
 * One JSON object per line with correlationId / traceId attached from the
 * request (or job) context. Callers must never log secrets or document bytes;
 * services only log identifiers and state names.
 */
export class JsonLogger implements LoggerService {
  private write(level: string, message: unknown, context?: string, extra?: Record<string, unknown>) {
    if (config.nodeEnv === 'test' && level !== 'error') return;
    const ctx = currentContext();
    process.stdout.write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level,
        context,
        message: typeof message === 'string' ? message : JSON.stringify(message),
        correlationId: ctx?.correlationId,
        traceId: ctx?.traceId,
        userId: ctx?.userId,
        ...extra,
      }) + '\n',
    );
  }
  log(message: unknown, context?: string) {
    this.write('info', message, context);
  }
  warn(message: unknown, context?: string) {
    this.write('warn', message, context);
  }
  debug(message: unknown, context?: string) {
    if (!config.production) this.write('debug', message, context);
  }
  verbose() {}
  error(message: unknown, stack?: string, context?: string) {
    this.write('error', message, context, stack ? { stack } : undefined);
  }
}

// ───────────────────────── Prometheus metrics ─────────────────────────
// ponytail: a ~60 line text-format registry instead of a metrics dependency.
// Swap for prom-client if exemplars or summaries are ever needed.

const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const labelKey = (labels: Record<string, string | number>) =>
  Object.entries(labels)
    .map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '_')}"`)
    .join(',');

class Metrics {
  private counters = new Map<string, Map<string, number>>();
  private histograms = new Map<string, Map<string, { buckets: number[]; sum: number; count: number }>>();
  private help = new Map<string, string>();

  describe(name: string, help: string) {
    this.help.set(name, help);
  }

  inc(name: string, labels: Record<string, string | number> = {}, by = 1) {
    const series = this.counters.get(name) ?? new Map<string, number>();
    const key = labelKey(labels);
    series.set(key, (series.get(key) ?? 0) + by);
    this.counters.set(name, series);
  }

  observe(name: string, labels: Record<string, string | number>, seconds: number) {
    const series = this.histograms.get(name) ?? new Map();
    const key = labelKey(labels);
    const h = series.get(key) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((le, i) => {
      if (seconds <= le) h.buckets[i] += 1;
    });
    h.sum += seconds;
    h.count += 1;
    series.set(key, h);
    this.histograms.set(name, series);
  }

  /** Renders counters/histograms plus point-in-time gauges supplied by the caller. */
  render(gauges: { name: string; help: string; labels?: Record<string, string | number>; value: number }[] = []): string {
    const out: string[] = [];
    const head = (name: string, type: string, help?: string) => {
      out.push(`# HELP ${name} ${help ?? this.help.get(name) ?? name}`, `# TYPE ${name} ${type}`);
    };
    for (const [name, series] of this.counters) {
      head(name, 'counter');
      for (const [labels, value] of series) out.push(`${name}${labels ? `{${labels}}` : ''} ${value}`);
    }
    for (const [name, series] of this.histograms) {
      head(name, 'histogram');
      for (const [labels, h] of series) {
        const prefix = labels ? `${labels},` : '';
        BUCKETS.forEach((le, i) => out.push(`${name}_bucket{${prefix}le="${le}"} ${h.buckets[i]}`));
        out.push(`${name}_bucket{${prefix}le="+Inf"} ${h.count}`);
        out.push(`${name}_sum${labels ? `{${labels}}` : ''} ${h.sum}`);
        out.push(`${name}_count${labels ? `{${labels}}` : ''} ${h.count}`);
      }
    }
    const seen = new Set<string>();
    for (const g of gauges) {
      if (!seen.has(g.name)) {
        head(g.name, 'gauge', g.help);
        seen.add(g.name);
      }
      const labels = g.labels ? labelKey(g.labels) : '';
      out.push(`${g.name}${labels ? `{${labels}}` : ''} ${g.value}`);
    }
    return out.join('\n') + '\n';
  }
}

export const metrics = new Metrics();
metrics.describe('dw_http_requests_total', 'HTTP requests by method, route and status');
metrics.describe('dw_http_request_duration_seconds', 'HTTP request latency');
metrics.describe('dw_upload_failures_total', 'Rejected or failed document uploads');
metrics.describe('dw_scan_failures_total', 'Malware scans that failed or flagged a document');
metrics.describe('dw_worker_jobs_total', 'Background jobs by queue and outcome');
metrics.describe('dw_notification_failures_total', 'Notification deliveries that failed');
metrics.describe('dw_security_events_total', 'Security events by severity');

// ───────────────────────── Request middleware ─────────────────────────

/**
 * Establishes the request context (correlation id, W3C trace id), sets
 * security headers and records request metrics + one access-log line.
 */
export function requestMiddleware(logger: LoggerService) {
  return (req: Request, res: Response, next: NextFunction) => {
    const supplied = req.headers['x-correlation-id'];
    const correlationId = typeof supplied === 'string' && /^[\w.-]{8,64}$/.test(supplied) ? supplied : newCorrelationId();
    const traceId = traceIdFromTraceparent(req.headers['traceparent'] as string);
    const started = process.hrtime.bigint();

    runWithContext({ correlationId, traceId, ip: req.ip, userAgent: req.headers['user-agent'] }, () => {
      const ctx = currentContext()!;
      res.setHeader('x-correlation-id', ctx.correlationId);
      res.setHeader('x-request-id', ctx.correlationId);
      res.setHeader('x-trace-id', ctx.traceId);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
      res.setHeader('Cache-Control', 'no-store');
      if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

      res.on('finish', () => {
        const seconds = Number(process.hrtime.bigint() - started) / 1e9;
        // Use the route template, not the raw URL, to keep label cardinality bounded.
        const route = (req as any).route?.path ?? 'unmatched';
        metrics.inc('dw_http_requests_total', { method: req.method, route, status: res.statusCode });
        metrics.observe('dw_http_request_duration_seconds', { method: req.method, route }, seconds);
        if (route !== '/metrics' && !String(route).startsWith('/health')) {
          logger.log(`${req.method} ${route} ${res.statusCode} ${(seconds * 1000).toFixed(1)}ms`, 'HTTP');
        }
      });
      next();
    });
  };
}

/**
 * OpenTelemetry span export (OTLP/HTTP) for inbound HTTP and Express routes.
 * Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set. Must run before express/http
 * are loaded, so entry points call it from their first import (src/tracing.ts).
 */
export function startTracing(serviceName: string, logger: LoggerService) {
  if (!config.otlpEndpoint) return;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { NodeSDK } = require('@opentelemetry/sdk-node');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
  const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
  const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({ url: `${config.otlpEndpoint.replace(/\/$/, '')}/v1/traces` }),
    instrumentations: [new HttpInstrumentation({ ignoreIncomingRequestHook: (req: { url?: string }) => /^\/(metrics|health)/.test(req.url ?? '') }), new ExpressInstrumentation()],
  });
  sdk.start();
  process.once('SIGTERM', () => void sdk.shutdown());
  logger.log(`OpenTelemetry tracing enabled for ${serviceName} -> ${config.otlpEndpoint}`, 'Tracing');
}
