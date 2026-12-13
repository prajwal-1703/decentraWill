import { Injectable, Logger } from '@nestjs/common';
import { OutboxEvent, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { currentContext } from '../common/request-context';
import { JobMeta, QueueName, QueueService } from './queue.service';

export interface Route {
  queue: QueueName;
  job: string;
}

/** Outbox event -> queue routing table: "<aggregateType>.<eventType>". */
export const OUTBOX_ROUTES: Record<string, Route> = {
  'WILL_VERSION.FINALIZED': { queue: 'blockchain-anchor', job: 'anchor-version' },
  'PROPOSAL.RESOLVED': { queue: 'blockchain-anchor', job: 'governance-proof' },
  'ASSET.REGISTERED': { queue: 'blockchain-anchor', job: 'register-asset' },
  'AUDIT.CHECKPOINT_REQUESTED': { queue: 'blockchain-anchor', job: 'anchor-audit-head' },
  'DOCUMENT.UPLOADED': { queue: 'document-scan', job: 'scan-document' },
  'DOCUMENT.VERIFY_REQUESTED': { queue: 'hashing', job: 'verify-document' },
  'NOTIFICATION.CREATED': { queue: 'notifications', job: 'send-notification' },
  'TRANSFER_CASE.EXECUTION_REQUESTED': { queue: 'asset-transfer', job: 'execute-transfer' },
  'KYC.WEBHOOK_RECEIVED': { queue: 'kyc-callback', job: 'kyc-webhook' },
};

const MAX_RETRIES = 10;

export type Deliver = (route: Route, payload: Record<string, unknown>, meta: JobMeta, eventId: string) => Promise<void>;

/**
 * Transactional outbox. A state change and the event announcing it commit in
 * the SAME database transaction; a dispatcher later moves events to BullMQ.
 * Delivery is at-least-once, so every consumer is idempotent.
 */
@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  /** Call inside the transaction that performs the state change. */
  add(tx: Prisma.TransactionClient, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown> = {}) {
    const ctx = currentContext();
    return tx.outboxEvent.create({
      data: {
        aggregateType,
        aggregateId,
        eventType,
        payload: { ...payload, _traceId: ctx?.traceId ?? null } as Prisma.InputJsonValue,
        correlationId: ctx?.correlationId,
      },
    });
  }

  /**
   * Claims pending events (FOR UPDATE SKIP LOCKED, so several dispatchers can
   * run) and hands each to `deliver`. The default delivery enqueues to BullMQ
   * using the event id as the job id, which de-duplicates re-delivery.
   */
  async dispatchPending(limit = 100, deliver: Deliver = this.enqueue): Promise<number> {
    const claimed = await this.prisma.$queryRaw<OutboxEvent[]>`
      UPDATE "OutboxEvent" SET "status" = 'PROCESSING'::"OutboxStatus"
      WHERE "id" IN (
        SELECT "id" FROM "OutboxEvent"
        WHERE "status" = 'PENDING'::"OutboxStatus"
        ORDER BY "createdAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *`;

    // Preserve creation order: RETURNING does not guarantee it.
    claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    for (const event of claimed) {
      const route = OUTBOX_ROUTES[`${event.aggregateType}.${event.eventType}`];
      try {
        if (route) {
          const { _traceId, ...payload } = (event.payload ?? {}) as Record<string, unknown>;
          await deliver(
            route,
            { aggregateId: event.aggregateId, ...payload },
            {
              correlationId: event.correlationId ?? undefined,
              traceId: (_traceId as string) ?? undefined,
              businessRef: `${event.aggregateType}:${event.aggregateId}`,
              idempotencyRef: event.id,
            },
            event.id,
          );
        }
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: 'COMPLETED', processedAt: new Date(), lastError: route ? null : 'NO_ROUTE' },
        });
      } catch (err: any) {
        const retryCount = event.retryCount + 1;
        this.logger.error(`Outbox event ${event.id} delivery failed (attempt ${retryCount}): ${err.message}`);
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { status: retryCount >= MAX_RETRIES ? 'FAILED' : 'PENDING', retryCount, lastError: String(err.message).slice(0, 500) },
        });
      }
    }
    return claimed.length;
  }

  private enqueue: Deliver = async (route, payload, meta, eventId) => {
    await this.queues.add(route.queue, route.job, payload, meta, eventId);
  };

  /** Events stuck in PROCESSING (dispatcher crashed mid-flight) become PENDING again. */
  async recoverStale(olderThanMs = 5 * 60 * 1000): Promise<number> {
    const res = await this.prisma.outboxEvent.updateMany({
      where: { status: 'PROCESSING', createdAt: { lt: new Date(Date.now() - olderThanMs) } },
      data: { status: 'PENDING' },
    });
    return res.count;
  }

  /**
   * Recovery: re-queue FAILED events, or (after a database restore) every
   * event created since a point in time. Safe because consumers are idempotent.
   */
  async replay(opts: { since?: Date } = {}): Promise<number> {
    const res = await this.prisma.outboxEvent.updateMany({
      where: opts.since ? { createdAt: { gte: opts.since } } : { status: 'FAILED' },
      data: { status: 'PENDING', retryCount: 0, processedAt: null },
    });
    return res.count;
  }

  async stats() {
    const rows = await this.prisma.outboxEvent.groupBy({ by: ['status'], _count: true });
    return Object.fromEntries(rows.map((r) => [r.status, r._count]));
  }
}
