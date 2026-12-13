import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Job, Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config/configuration';
import { currentContext } from '../common/request-context';

export const QUEUES = [
  'document-scan',
  'hashing',
  'notifications',
  'proof-of-life',
  'blockchain-anchor',
  'blockchain-reconciliation',
  'governance-deadline',
  'access-expiry',
  'asset-transfer',
  'kyc-callback',
] as const;
export type QueueName = (typeof QUEUES)[number];

/** Every job carries this envelope so a run can be traced end to end. */
export interface JobMeta {
  correlationId?: string;
  traceId?: string;
  /** Business object the job acts on, e.g. "WILL_VERSION:<id>". */
  businessRef: string;
  /** Stable reference that makes re-delivery harmless (outbox event id). */
  idempotencyRef: string;
}
export interface JobData {
  meta: JobMeta;
  [key: string]: unknown;
}

const ATTEMPTS = 5;

/**
 * Thin BullMQ wrapper. Redis is a delivery mechanism only: all state lives in
 * PostgreSQL, so losing Redis loses nothing that the outbox cannot replay.
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private connection?: IORedis;
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private readonly workerConnections: IORedis[] = [];

  private redis(): IORedis {
    if (!this.connection) {
      this.connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
      this.connection.on('error', (err) => this.logger.warn(`Redis error: ${err.message}`));
    }
    return this.connection;
  }

  private queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: this.redis(), prefix: config.queuePrefix });
      this.queues.set(name, q);
    }
    return q;
  }

  /**
   * Enqueues with retry + exponential backoff. `jobId` de-duplicates
   * re-delivery of the same outbox event. Jobs that exhaust their attempts stay
   * in the queue's failed set, which is the dead-letter store (see admin API).
   */
  async add(name: QueueName, jobName: string, payload: Record<string, unknown>, meta: Omit<JobMeta, 'correlationId' | 'traceId'>, jobId?: string) {
    const ctx = currentContext();
    const data: JobData = { ...payload, meta: { correlationId: ctx?.correlationId, traceId: ctx?.traceId, ...meta } };
    await this.queue(name).add(jobName, data, {
      jobId,
      attempts: ATTEMPTS,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { count: 500 },
      removeOnFail: false,
    });
  }

  /** Registers a repeating job; BullMQ guarantees one schedule across all workers. */
  async schedule(name: QueueName, jobName: string, everyMs: number) {
    await this.queue(name).upsertJobScheduler(
      `${name}:${jobName}`.replace(/:/g, '-'),
      { every: everyMs },
      {
        name: jobName,
        data: { meta: { businessRef: `SCHEDULE:${jobName}`, idempotencyRef: jobName } },
        opts: { attempts: 1, removeOnComplete: { count: 20 }, removeOnFail: { count: 50 } },
      },
    );
  }

  work(name: QueueName, processor: (job: Job<JobData>) => Promise<void>, concurrency = 1): Worker {
    // BullMQ never closes a connection it was handed, so we track and close it ourselves.
    const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
    this.workerConnections.push(connection);
    const worker = new Worker<JobData>(name, processor, {
      connection,
      prefix: config.queuePrefix,
      concurrency,
    });
    worker.on('error', (err) => this.logger.warn(`Worker ${name} error: ${err.message}`));
    this.workers.push(worker);
    return worker;
  }

  async counts() {
    const out: Record<string, Record<string, number>> = {};
    for (const name of QUEUES) {
      out[name] = await this.queue(name).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
    }
    return out;
  }

  async failedJobs(name: QueueName, limit = 50) {
    const jobs = await this.queue(name).getFailed(0, Math.min(limit, 200) - 1);
    return jobs.map((j) => ({
      id: j.id,
      name: j.name,
      attemptsMade: j.attemptsMade,
      failedReason: j.failedReason,
      meta: j.data?.meta,
      failedAt: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
    }));
  }

  async retryJob(name: QueueName, jobId: string): Promise<boolean> {
    const job = await this.queue(name).getJob(jobId);
    if (!job || !(await job.isFailed())) return false;
    await job.retry();
    return true;
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.redis().ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy() {
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    this.workerConnections.forEach((c) => c.disconnect());
    this.connection?.disconnect();
  }
}
