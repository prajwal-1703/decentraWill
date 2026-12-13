import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from '../database/prisma.service';
import { runWithContext } from '../common/request-context';
import { metrics } from '../common/observability';
import { JobData, QueueName, QueueService, QUEUES } from './queue.service';
import { OutboxService } from './outbox.service';
import { DocumentsService } from '../modules/documents/documents.service';
import { NotificationService } from '../modules/notifications/notification.service';
import { BlockchainService } from '../modules/blockchain/blockchain.service';
import { GovernanceService } from '../modules/governance/governance.service';
import { ProofOfLifeService } from '../modules/proof-of-life/proof-of-life.service';
import { InheritanceService } from '../modules/inheritance/inheritance.service';
import { AssetsService } from '../modules/assets/assets.service';
import { IdentityService } from '../modules/identity/kyc.service';
import { AuditService } from '../modules/audit/audit.service';

type Handler = (jobName: string, data: JobData) => Promise<unknown>;

/**
 * Background processing: the outbox dispatcher, one BullMQ worker per queue
 * and the repeating sweeps. It runs inside the API process for local
 * development and as its own process (`npm run start:worker`) in deployment.
 *
 * Every handler is idempotent, because delivery is at-least-once.
 */
@Injectable()
export class WorkerService implements OnApplicationShutdown {
  private readonly logger = new Logger(WorkerService.name);
  private dispatcher?: NodeJS.Timeout;
  private stopChainListener?: () => void;
  private dispatching = false;

  readonly handlers: Record<QueueName, Handler>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    documents: DocumentsService,
    notifications: NotificationService,
    private readonly blockchain: BlockchainService,
    governance: GovernanceService,
    proofOfLife: ProofOfLifeService,
    inheritance: InheritanceService,
    assets: AssetsService,
    identity: IdentityService,
  ) {
    const id = (data: JobData) => data.aggregateId as string;
    this.handlers = {
      'document-scan': (_n, d) => documents.processScan(id(d)),
      hashing: (n, d) => (n === 'integrity-sweep' ? documents.integritySweep() : documents.verifyIntegrity(null, id(d))),
      notifications: (_n, d) => notifications.deliver(id(d)),
      'proof-of-life': () => proofOfLife.sweep(),
      'blockchain-anchor': async (n, d) => {
        if (n === 'anchor-version') return blockchain.submitVersionAnchor(id(d));
        if (n === 'register-asset') return assets.registerOnChain(id(d));
        if (n === 'governance-proof') {
          const p = await this.prisma.proposal.findUnique({ where: { id: id(d) } });
          if (p) return blockchain.recordGovernanceProof({ id: p.id, estateId: p.estateId, status: p.status, votesFor: p.votesFor, votesAgainst: p.votesAgainst, resolutionHash: d.resolutionHash as string });
        }
        return undefined;
      },
      'blockchain-reconciliation': () => blockchain.reconcile(),
      'governance-deadline': async () => {
        await governance.expireProposals();
        await inheritance.advanceGracePeriods();
      },
      'access-expiry': () => inheritance.expireGrants(),
      'asset-transfer': (_n, d) => assets.processTransfer(id(d)),
      'kyc-callback': (_n, d) => identity.processWebhook(id(d)),
    };
  }

  /** Runs one job inside its own correlation / trace context. */
  async handle(queue: QueueName, jobName: string, data: JobData): Promise<void> {
    await runWithContext({ correlationId: data.meta?.correlationId, traceId: data.meta?.traceId }, async () => {
      try {
        await this.handlers[queue](jobName, data);
        metrics.inc('dw_worker_jobs_total', { queue, outcome: 'completed' });
      } catch (err: any) {
        metrics.inc('dw_worker_jobs_total', { queue, outcome: 'failed' });
        this.logger.error(`Job ${queue}/${jobName} (${data.meta?.businessRef}) failed: ${err.message}`, err.stack);
        throw err;
      }
    });
  }

  /**
   * Delivers pending outbox events straight to their handlers, bypassing
   * Redis. Used by tests and by recovery tooling; production uses start().
   */
  async drainInline(maxRounds = 20): Promise<number> {
    let total = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const n = await this.outbox.dispatchPending(100, (route, payload, meta) => this.handle(route.queue, route.job, { ...payload, meta }));
      total += n;
      if (n === 0) break;
    }
    return total;
  }

  async start() {
    for (const queue of QUEUES) {
      const worker = this.queues.work(queue, (job: Job<JobData>) => this.handle(queue, job.name, job.data), queue.startsWith('blockchain') || queue === 'asset-transfer' ? 1 : 4);
      worker.on('failed', (job, err) => {
        if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
          // Exhausted: the job stays in the failed set (dead letter) for the admin API.
          void this.audit.security('HIGH', 'JOB_DEAD_LETTERED', `Job ${queue}/${job.name} exhausted its retries: ${err.message}`.slice(0, 500), { metadata: { queue, jobId: job.id, businessRef: job.data?.meta?.businessRef } }).catch(() => undefined);
        }
      });
    }

    await this.queues.schedule('proof-of-life', 'sweep', 60_000);
    await this.queues.schedule('governance-deadline', 'sweep', 30_000);
    await this.queues.schedule('access-expiry', 'sweep', 60_000);
    await this.queues.schedule('blockchain-reconciliation', 'reconcile', 10_000);
    await this.queues.schedule('hashing', 'integrity-sweep', 24 * 60 * 60 * 1000);

    await this.outbox.recoverStale(0);
    this.dispatcher = setInterval(() => void this.dispatch(), 1000);

    // Event listener: a registration seen on-chain triggers reconciliation at once.
    this.stopChainListener = this.blockchain.adapter.listenToEvents(() => void this.blockchain.reconcile().catch(() => undefined));
    this.logger.log(`Workers started for ${QUEUES.length} queues (blockchain mode: ${this.blockchain.adapter.mode})`);
  }

  private async dispatch() {
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      await this.outbox.dispatchPending();
    } catch (err: any) {
      this.logger.warn(`Outbox dispatch failed: ${err.message}`);
    } finally {
      this.dispatching = false;
    }
  }

  onApplicationShutdown() {
    if (this.dispatcher) clearInterval(this.dispatcher);
    this.stopChainListener?.();
  }
}
