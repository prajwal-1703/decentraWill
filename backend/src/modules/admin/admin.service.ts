import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { StorageService } from '../documents/storage.service';
import { GovernanceService } from '../governance/governance.service';
import { ProofOfLifeService } from '../proof-of-life/proof-of-life.service';
import { AssetsService } from '../assets/assets.service';
import { OutboxService } from '../../jobs/outbox.service';
import { QueueService } from '../../jobs/queue.service';
import { NotificationService } from '../notifications/notification.service';
import { metrics } from '../../common/observability';
import { ConflictException, NotFoundException } from '../../common/exceptions';
import { config } from '../../config/configuration';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly blockchain: BlockchainService,
    private readonly storage: StorageService,
    private readonly governance: GovernanceService,
    private readonly proofOfLife: ProofOfLifeService,
    private readonly assets: AssetsService,
    private readonly outbox: OutboxService,
    private readonly queues: QueueService,
    private readonly notifications: NotificationService,
  ) {}

  // ───────────────────────── Health ─────────────────────────

  /** Real dependency checks. Readiness fails when a critical dependency is down. */
  async health() {
    const check = async (fn: () => Promise<boolean>) => {
      try {
        return (await fn()) ? 'UP' : 'DOWN';
      } catch {
        return 'DOWN';
      }
    };
    const [database, redis, storage, chain] = await Promise.all([
      check(async () => !!(await this.prisma.$queryRaw`SELECT 1`)),
      check(() => this.queues.ping()),
      check(() => this.storage.healthy()),
      check(() => this.blockchain.adapter.healthy()),
    ]);
    // In simulated mode there is no chain to depend on.
    const blockchain = this.blockchain.adapter.mode === 'simulated' ? 'SIMULATED' : chain;
    // The chain is not critical for serving requests: anchors queue and retry.
    const ready = database === 'UP' && redis === 'UP' && storage === 'UP';
    return {
      status: ready ? (blockchain === 'DOWN' ? 'DEGRADED' : 'OK') : 'ERROR',
      ready,
      timestamp: new Date().toISOString(),
      services: { application: 'UP', database, redis, storage, blockchain },
      blockchainMode: this.blockchain.adapter.mode,
    };
  }

  /** Prometheus exposition: process counters plus point-in-time backlog gauges. */
  async metrics(): Promise<string> {
    const gauges: { name: string; help: string; labels?: Record<string, string | number>; value: number }[] = [];
    const safe = async (fn: () => Promise<void>) => fn().catch(() => undefined);

    await safe(async () => {
      const counts = await this.queues.counts();
      for (const [queue, c] of Object.entries(counts)) {
        gauges.push({ name: 'dw_queue_depth', help: 'Jobs waiting, delayed or active per queue', labels: { queue }, value: (c.waiting ?? 0) + (c.delayed ?? 0) + (c.active ?? 0) });
        gauges.push({ name: 'dw_queue_failed_jobs', help: 'Dead-lettered (failed) jobs per queue', labels: { queue }, value: c.failed ?? 0 });
      }
    });
    await safe(async () => {
      const chain = await this.blockchain.backlog();
      gauges.push({ name: 'dw_blockchain_pending_transactions', help: 'Submitted transactions awaiting confirmation', value: chain.pendingTx + chain.pendingAnchors });
      gauges.push({ name: 'dw_blockchain_reconciliation_backlog', help: 'Anchors FAILED or needing reconciliation', value: chain.reconciliation });
      const [pol, gov, transfers, outbox, storage, failedNotifications] = await Promise.all([
        this.proofOfLife.backlog(),
        this.governance.backlog(),
        this.assets.backlog(),
        this.prisma.outboxEvent.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } }),
        this.prisma.document.aggregate({ _sum: { sizeBytes: true }, where: { status: { not: 'ARCHIVED' } } }),
        this.prisma.notification.count({ where: { status: 'FAILED' } }),
      ]);
      gauges.push({ name: 'dw_proof_of_life_backlog', help: 'Proof-of-life cycles due, in reminder or under verification', value: pol });
      gauges.push({ name: 'dw_governance_backlog', help: 'Open governance proposals', value: gov });
      gauges.push({ name: 'dw_asset_transfer_backlog', help: 'Transfer cases awaiting authorisation or completion', value: transfers });
      gauges.push({ name: 'dw_outbox_backlog', help: 'Outbox events not yet dispatched', value: outbox });
      gauges.push({ name: 'dw_storage_usage_bytes', help: 'Plaintext bytes of stored documents', value: storage._sum.sizeBytes ?? 0 });
      gauges.push({ name: 'dw_notifications_failed', help: 'Notifications currently in FAILED state', value: failedNotifications });
    });
    return metrics.render(gauges);
  }

  // ───────────────────────── Operations ─────────────────────────

  private act(adminId: string, action: string, resourceType: string, resourceId: string, metadata: Record<string, unknown> = {}, tx?: Prisma.TransactionClient) {
    return this.audit.log({ actorId: adminId, eventType: 'ADMIN_ACTION', resourceType, resourceId, metadata: { action, ...metadata } }, tx);
  }

  async overview() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [users, estates, openActivations, security, outbox, chain, health] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.estate.count(),
      this.prisma.activationCase.count({ where: { status: { notIn: ['REJECTED', 'CLOSED'] } } }),
      this.prisma.securityEvent.groupBy({ by: ['severity'], where: { createdAt: { gt: since } }, _count: true }),
      this.outbox.stats(),
      this.blockchain.backlog(),
      this.health(),
    ]);
    return { users, estates, openActivations, securityEvents24h: Object.fromEntries(security.map((s) => [s.severity, s._count])), outbox, blockchain: { ...chain, ...this.blockchain.network() }, health };
  }

  async queueStatus() {
    return { prefix: config.queuePrefix, queues: await this.queues.counts(), outbox: await this.outbox.stats() };
  }

  async retryJob(adminId: string, queue: any, jobId: string) {
    if (!(await this.queues.retryJob(queue, jobId))) throw new NotFoundException('No failed job with this id in that queue');
    await this.act(adminId, 'RETRY_JOB', 'JOB', jobId, { queue });
    return { queue, jobId, retried: true };
  }

  async replayOutbox(adminId: string, since?: string) {
    const date = since ? new Date(since) : undefined;
    if (date && Number.isNaN(date.getTime())) throw new ConflictException('VALIDATION_FAILED', 'since must be an ISO-8601 date');
    const requeued = await this.outbox.replay({ since: date });
    await this.act(adminId, 'OUTBOX_REPLAY', 'OUTBOX', date ? date.toISOString() : 'FAILED', { requeued });
    return { requeued };
  }

  async reconcile(adminId: string) {
    const result = await this.blockchain.reconcile();
    await this.act(adminId, 'BLOCKCHAIN_RECONCILE', 'BLOCKCHAIN', 'reconcile', result);
    return result;
  }

  async anchors(status?: string) {
    const rows = await this.prisma.blockchainAnchor.findMany({ where: status ? { status: status as any } : {}, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((a) => ({ id: a.id, estateId: a.estateId, versionId: a.versionId, versionRef: a.versionRef, status: a.status, mode: a.mode, txHash: a.txHash, blockNumber: a.blockNumber?.toString() ?? null, attempts: a.attempts, lastError: a.lastError, submittedAt: a.submittedAt, confirmedAt: a.confirmedAt, createdAt: a.createdAt }));
  }

  async transactions(status?: string) {
    const rows = await this.prisma.chainTransaction.findMany({ where: status ? { status: status as any } : {}, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map((t) => ({ id: t.id, txHash: t.txHash, chainId: t.chainId, mode: t.mode, operationType: t.operationType, status: t.status, blockNumber: t.blockNumber?.toString() ?? null, refType: t.refType, refId: t.refId, lastError: t.lastError, createdAt: t.createdAt }));
  }

  /** Requests an on-chain checkpoint of the verified audit-chain head. */
  async auditCheckpoint(adminId: string) {
    const chain = await this.audit.verifyChain();
    if (!chain.valid) throw new ConflictException('AUDIT_CHAIN_BROKEN', 'The audit chain does not verify; a checkpoint cannot be anchored', chain);
    const tx = await this.blockchain.anchorAuditHead(chain.headHash, chain.verifiedCount);
    await this.act(adminId, 'AUDIT_CHECKPOINT', 'AUDIT_CHAIN', chain.headHash, { verifiedCount: chain.verifiedCount, txHash: tx.txHash, mode: tx.mode });
    return { headHash: chain.headHash, verifiedCount: chain.verifiedCount, txHash: tx.txHash, status: tx.status, mode: tx.mode };
  }

  async securityEvents(opts: { limit?: number; cursor?: string; severity?: string }) {
    const take = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = await this.prisma.securityEvent.findMany({
      where: opts.severity ? { severity: opts.severity as any } : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  failedNotifications() {
    return this.prisma.notification.findMany({ where: { status: 'FAILED' }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, userId: true, type: true, channel: true, attempts: true, lastError: true, createdAt: true } });
  }

  /** Support view: account state only. No estate content. */
  async users(opts: { limit?: number; cursor?: string; q?: string }) {
    const take = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = await this.prisma.user.findMany({
      where: opts.q ? { email: { contains: opts.q.toLowerCase() } } : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      select: { id: true, email: true, status: true, emailVerified: true, isPlatformAdmin: true, failedLogins: true, lockedUntil: true, totpEnabledAt: true, createdAt: true, profile: { select: { fullName: true, kycStatus: true } }, _count: { select: { memberships: true } } },
    });
    const items = rows.slice(0, take);
    return { items: items.map((u) => ({ id: u.id, email: u.email, fullName: u.profile?.fullName ?? null, status: u.status, emailVerified: u.emailVerified, isPlatformAdmin: u.isPlatformAdmin, kycStatus: u.profile?.kycStatus ?? 'NOT_STARTED', failedLogins: u.failedLogins, lockedUntil: u.lockedUntil, twoStepEnabled: !!u.totpEnabledAt, memberships: u._count.memberships, createdAt: u.createdAt })), nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  async setUserStatus(adminId: string, userId: string, action: 'SUSPEND' | 'REINSTATE' | 'UNLOCK' | 'RESET_MFA', reason: string) {
    if (adminId === userId) throw new ConflictException('VALIDATION_FAILED', 'Administrators cannot change their own account state');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    await this.prisma.$transaction(async (tx) => {
      if (action === 'SUSPEND') {
        await tx.user.update({ where: { id: userId }, data: { status: 'SUSPENDED' } });
        await tx.session.updateMany({ where: { userId, isRevoked: false }, data: { isRevoked: true, revokedReason: 'ADMIN_SUSPENDED' } });
      } else if (action === 'RESET_MFA') {
        // Support path for a person who lost both their authenticator and recovery codes
        // (identity confirmed out of band). Passkeys are kept; sessions are signed out.
        await tx.user.update({ where: { id: userId }, data: { totpEnabledAt: null, totpSecret: Prisma.DbNull } });
        await tx.oneTimeToken.deleteMany({ where: { userId, purpose: { in: ['MFA_RECOVERY', 'MFA_LOGIN'] } } });
        await tx.session.updateMany({ where: { userId, isRevoked: false }, data: { isRevoked: true, revokedReason: 'ADMIN_MFA_RESET' } });
        await this.notifications.notify(tx, { userId, type: 'SECURITY_ALERT', category: 'SECURITY', priority: 'CRITICAL', subject: 'Two-step sign-in was reset by support', message: 'An administrator turned off two-step sign-in on your account. If you did not ask for this, contact support immediately.', linkPath: '/settings', dedupeKey: `mfa-reset:${Date.now()}` });
      } else {
        await tx.user.update({ where: { id: userId }, data: { status: user.emailVerified ? 'ACTIVE' : 'PENDING', failedLogins: 0, lockedUntil: null } });
      }
      await this.act(adminId, `USER_${action}`, 'USER', userId, { reason }, tx);
    });
    return { userId, action };
  }

  /** Operational metadata only: never will content, documents or asset details. */
  async estates(opts: { limit?: number; cursor?: string }) {
    const take = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const rows = await this.prisma.estate.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      select: { id: true, status: true, createdAt: true, wills: { select: { status: true } }, _count: { select: { memberships: true, documents: true, assets: true } } },
    });
    const items = rows.slice(0, take);
    return { items: items.map((e) => ({ id: e.id, status: e.status, willStatus: e.wills[0]?.status ?? null, participants: e._count.memberships, documents: e._count.documents, assets: e._count.assets, createdAt: e.createdAt })), nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }
}
