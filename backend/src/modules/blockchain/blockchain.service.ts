import { Injectable, Logger } from '@nestjs/common';
import { BlockchainStatus, ChainTransaction, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { OutboxService } from '../../jobs/outbox.service';
import { config } from '../../config/configuration';
import { ConflictException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { BlockchainAdapter, EXPLORERS, SubmittedTx, TokenStandard } from './blockchain.adapter';
import { SimulatedBlockchainAdapter } from './simulated.adapter';
import { ViemBlockchainAdapter, walletCrypto } from './viem.adapter';

export const VERSION_ANCHOR = 'WILL_FINALIZATION';
/** A claimed-but-unsent anchor older than this is treated as a crashed submit. */
const STUCK_SUBMIT_MS = 2 * 60 * 1000;

export function createBlockchainAdapter(): BlockchainAdapter {
  return config.blockchain.mode === 'live' ? new ViemBlockchainAdapter(config.blockchain) : new SimulatedBlockchainAdapter();
}

/**
 * Orchestrates on-chain proofs. PostgreSQL stays the source of truth for
 * application state; the chain is authoritative only for the proofs.
 *
 * Invariants:
 *  - RPC calls never run inside a database transaction;
 *  - a transaction is CONFIRMED only after the node reports a successful
 *    receipt (and, for anchors, the chain content matches our hash);
 *  - a failed or missing transaction is never shown as confirmed;
 *  - UNIQUE(versionId, anchorType) and UNIQUE(idempotencyKey, operationType)
 *    make re-delivery and outbox replay harmless.
 */
@Injectable()
export class BlockchainService {
  private readonly logger = new Logger(BlockchainService.name);
  readonly adapter: BlockchainAdapter = createBlockchainAdapter();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly outbox: OutboxService,
  ) {}

  network() {
    return { mode: this.adapter.mode, chainId: this.adapter.chainId, name: this.adapter.networkName };
  }

  // ── Wallet signatures (pure crypto, no RPC) ──
  isAddress(value: string) {
    return walletCrypto.isAddress(value);
  }
  verifyWalletSignature(address: string, message: string, signature: string): Promise<boolean> {
    return walletCrypto.verifyMessage(address, message, signature);
  }

  // ── Version anchors ──

  /** Queue consumer for WILL_VERSION.FINALIZED. Safe to run any number of times. */
  async submitVersionAnchor(versionId: string): Promise<void> {
    const anchor = await this.prisma.blockchainAnchor.findUnique({
      where: { versionId_anchorType: { versionId, anchorType: VERSION_ANCHOR } },
    });
    if (!anchor || anchor.status !== 'PENDING' || anchor.txHash) return;

    // Atomic claim so two deliveries can never both send a transaction.
    const claim = await this.prisma.blockchainAnchor.updateMany({
      where: { id: anchor.id, status: 'PENDING', txHash: null, submittedAt: null },
      data: { submittedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claim.count === 0) return;

    const input = { estateId: anchor.estateId, versionRef: anchor.versionRef, sha256: anchor.documentHash };
    let tx: SubmittedTx;
    try {
      tx = await this.adapter.anchorVersion(input);
    } catch (err: any) {
      const attempts = anchor.attempts + 1;
      const exhausted = attempts >= config.blockchain.maxAttempts;
      await this.prisma.$transaction(async (db) => {
        await db.blockchainAnchor.update({
          where: { id: anchor.id },
          data: { submittedAt: null, lastError: String(err.message).slice(0, 500), status: exhausted ? 'FAILED' : 'PENDING' },
        });
        if (exhausted) {
          await this.audit.log(
            { estateId: anchor.estateId, eventType: 'BLOCKCHAIN_FAILED', resourceType: 'BLOCKCHAIN_ANCHOR', resourceId: anchor.id, metadata: { versionId, attempts } },
            db,
          );
        }
      });
      if (exhausted) {
        await this.audit.security('HIGH', 'BLOCKCHAIN_TRANSACTION_FAILED', `Anchor for version ${versionId} failed after ${attempts} attempts`);
        return;
      }
      throw err; // let the queue retry with backoff
    }

    await this.prisma.$transaction(async (db) => {
      await db.blockchainAnchor.update({
        where: { id: anchor.id },
        data: { txHash: tx.txHash, mode: this.adapter.mode, chainId: this.adapter.chainId, contractAddress: tx.contract, lastError: null },
      });
      await this.recordTx(db, tx, 'ANCHOR_VERSION', `anchor:${anchor.id}:${anchor.attempts + 1}`, 'BLOCKCHAIN_ANCHOR', anchor.id);
      await this.audit.log(
        { estateId: anchor.estateId, eventType: 'BLOCKCHAIN_SUBMITTED', resourceType: 'BLOCKCHAIN_ANCHOR', resourceId: anchor.id, metadata: { versionId, txHash: tx.txHash, mode: this.adapter.mode } },
        db,
      );
    });
  }

  private recordTx(db: Prisma.TransactionClient, tx: SubmittedTx, operationType: string, idempotencyKey: string, refType: string, refId: string, metadata: Record<string, unknown> = {}) {
    return db.chainTransaction.create({
      data: {
        txHash: tx.txHash,
        chainId: this.adapter.chainId,
        mode: this.adapter.mode,
        from: this.adapter.signerAddress(),
        to: tx.contract,
        operationType,
        idempotencyKey,
        refType,
        refId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Generic idempotent submission for the non-anchor contracts. The unique
   * (idempotencyKey, operationType) row is the "did we already send this" record.
   */
  async submitOperation(operationType: string, idempotencyKey: string, ref: { type: string; id: string }, send: (adapter: BlockchainAdapter) => Promise<SubmittedTx>): Promise<ChainTransaction> {
    const where = { idempotencyKey_operationType: { idempotencyKey, operationType } };
    const existing = await this.prisma.chainTransaction.findUnique({ where });
    if (existing) return existing;
    const tx = await send(this.adapter);
    try {
      return await this.prisma.$transaction((db) => this.recordTx(db, tx, operationType, idempotencyKey, ref.type, ref.id));
    } catch (err) {
      if (isUniqueViolation(err)) return (await this.prisma.chainTransaction.findUnique({ where }))!;
      throw err;
    }
  }

  // Convenience wrappers used by queue handlers.
  recordGovernanceProof(p: { id: string; estateId: string; status: string; votesFor: number; votesAgainst: number; resolutionHash: string }) {
    return this.submitOperation('GOVERNANCE_PROOF', `proposal:${p.id}`, { type: 'PROPOSAL', id: p.id }, (a) =>
      a.createGovernanceProof({ proposalId: p.id, estateId: p.estateId, passed: p.status === 'PASSED', votesFor: p.votesFor, votesAgainst: p.votesAgainst, resolutionHash: p.resolutionHash }),
    );
  }
  registerAsset(a: { id: string; estateId: string; standard: TokenStandard; tokenAddress?: string | null; tokenId?: string | null; metadataHash: string }) {
    return this.submitOperation('REGISTER_ASSET', `asset:${a.id}`, { type: 'ASSET', id: a.id }, (adapter) =>
      adapter.registerAsset({ assetId: a.id, estateId: a.estateId, standard: a.standard, tokenAddress: a.tokenAddress, tokenId: a.tokenId, metadataHash: a.metadataHash }),
    );
  }
  anchorAuditHead(headHash: string, verifiedCount: number) {
    return this.submitOperation('ANCHOR_AUDIT_HEAD', `audit:${headHash}`, { type: 'AUDIT_CHAIN', id: headHash }, (a) =>
      a.anchorEvent({ hash: headHash, ref: `audit-head:${verifiedCount}` }),
    );
  }
  submitAssetTransfer(t: { id: string; standard: TokenStandard; tokenAddress?: string | null; from?: string | null; to: string; amount: string }) {
    return this.submitOperation('ASSET_TRANSFER', `transfer:${t.id}`, { type: 'TRANSFER_CASE', id: t.id }, (a) =>
      a.initiateAssetTransfer({ transferCaseId: t.id, standard: t.standard, tokenAddress: t.tokenAddress, from: t.from, to: t.to, amount: t.amount }),
    );
  }

  // ── Reconciliation ──

  /**
   * Polls every PENDING transaction and settles it from the node's receipt.
   * Also repairs anchors whose submit crashed between "send" and "save".
   */
  async reconcile(): Promise<{ confirmed: number; failed: number; reconciliationRequired: number; recovered: number }> {
    const result = { confirmed: 0, failed: 0, reconciliationRequired: 0, recovered: 0 };

    const pending = await this.prisma.chainTransaction.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: 100 });
    for (const tx of pending) {
      try {
        const info = await this.adapter.getTransaction(tx.txHash);
        if (info.state === 'PENDING') continue;

        let status: BlockchainStatus;
        let lastError: string | null = null;
        if (info.state === 'CONFIRMED') {
          status = 'CONFIRMED';
          if (info.to && info.to !== tx.to.toLowerCase()) {
            status = 'RECONCILIATION_REQUIRED';
            lastError = 'Mined transaction targets a different contract than the one recorded';
          } else if (tx.refType === 'BLOCKCHAIN_ANCHOR' && this.adapter.mode === 'live') {
            const anchor = await this.prisma.blockchainAnchor.findUnique({ where: { id: tx.refId! } });
            const onChain = anchor && (await this.adapter.verifyVersionAnchor({ estateId: anchor.estateId, versionRef: anchor.versionRef, sha256: anchor.documentHash }));
            if (!onChain?.matches) {
              status = 'RECONCILIATION_REQUIRED';
              lastError = 'On-chain record does not match the finalized version hash';
            }
          }
        } else if (info.state === 'FAILED') {
          status = 'FAILED';
          lastError = 'Transaction reverted';
        } else {
          if (Date.now() - tx.createdAt.getTime() < config.blockchain.missingTxTimeoutSec * 1000) continue;
          status = 'RECONCILIATION_REQUIRED';
          lastError = 'Transaction is unknown to the node';
        }

        await this.settle(tx, status, info.blockNumber, lastError);
        if (status === 'CONFIRMED') result.confirmed += 1;
        else if (status === 'FAILED') result.failed += 1;
        else result.reconciliationRequired += 1;
      } catch (err: any) {
        this.logger.warn(`Reconcile of ${tx.txHash} deferred: ${err.message}`);
      }
    }

    // Anchors claimed for sending whose transaction hash was never saved.
    const stuck = await this.prisma.blockchainAnchor.findMany({
      where: { status: 'PENDING', txHash: null, submittedAt: { lt: new Date(Date.now() - STUCK_SUBMIT_MS) } },
      take: 50,
    });
    for (const anchor of stuck) {
      try {
        const found = await this.adapter.findVersionAnchorTx({ estateId: anchor.estateId, versionRef: anchor.versionRef, sha256: anchor.documentHash });
        await this.prisma.$transaction(async (db) => {
          if (found) {
            await db.blockchainAnchor.update({ where: { id: anchor.id }, data: { txHash: found, mode: this.adapter.mode, chainId: this.adapter.chainId } });
            await this.recordTx(db, { txHash: found, contract: config.blockchain.contracts.willRegistry }, 'ANCHOR_VERSION', `anchor:${anchor.id}:recovered`, 'BLOCKCHAIN_ANCHOR', anchor.id);
          } else {
            await db.blockchainAnchor.update({ where: { id: anchor.id }, data: { submittedAt: null } });
            await this.outbox.add(db, 'WILL_VERSION', anchor.versionId, 'FINALIZED', { recovered: true });
          }
        });
        result.recovered += 1;
      } catch (err: any) {
        this.logger.warn(`Recovery of anchor ${anchor.id} deferred: ${err.message}`);
      }
    }
    return result;
  }

  /** Applies a settled transaction to the business object it belongs to. */
  private async settle(tx: ChainTransaction, status: BlockchainStatus, blockNumber: bigint | undefined, lastError: string | null) {
    const confirmed = status === 'CONFIRMED';
    await this.prisma.$transaction(async (db) => {
      const claimed = await db.chainTransaction.updateMany({
        where: { id: tx.id, status: 'PENDING' },
        data: { status, blockNumber: blockNumber ?? null, lastError },
      });
      if (claimed.count === 0) return; // another reconciler settled it

      let estateId: string | null = null;
      if (tx.refType === 'BLOCKCHAIN_ANCHOR') {
        const anchor = await db.blockchainAnchor.update({
          where: { id: tx.refId! },
          data: { status, blockNumber: confirmed ? blockNumber! : null, confirmedAt: confirmed ? new Date() : null, lastError },
        });
        estateId = anchor.estateId;
        const estate = await db.estate.findUnique({ where: { id: anchor.estateId }, select: { ownerId: true } });
        if (estate) {
          await this.notifications.notify(db, {
            userId: estate.ownerId,
            estateId: anchor.estateId,
            type: confirmed ? 'BLOCKCHAIN_CONFIRMED' : 'BLOCKCHAIN_ATTENTION',
            category: 'WILL',
            priority: confirmed ? 'NORMAL' : 'HIGH',
            subject: confirmed ? 'Blockchain proof confirmed' : 'Blockchain proof needs attention',
            message: confirmed
              ? `The integrity proof for will version ${anchor.versionRef} has been confirmed.`
              : `The integrity proof for will version ${anchor.versionRef} was not confirmed. Your finalized will is unaffected; the proof will be retried.`,
            linkPath: '/testator/will/versions',
            dedupeKey: `anchor:${anchor.id}:${status}`,
          });
        }
      } else if (tx.refType === 'TRANSFER_CASE') {
        const transfer = await db.transferCase.findUnique({ where: { id: tx.refId! } });
        if (transfer && transfer.status === 'IN_PROGRESS') {
          estateId = transfer.estateId;
          await db.transferCase.update({
            where: { id: transfer.id },
            data: confirmed
              ? { status: 'COMPLETED', chainStatus: 'CONFIRMED', completedAt: new Date(), failureReason: null }
              : { status: 'FAILED', chainStatus: status, failureReason: lastError },
          });
          if (confirmed) await db.asset.update({ where: { id: transfer.assetId }, data: { status: 'TRANSFERRED' } });
          await this.notifications.notify(db, {
            userId: transfer.beneficiaryId,
            estateId: transfer.estateId,
            type: 'TRANSFER_CASE',
            category: 'ASSET',
            priority: 'HIGH',
            subject: confirmed ? 'A digital asset transfer was confirmed' : 'A digital asset transfer did not complete',
            message: confirmed ? 'A transfer to you has been confirmed on-chain.' : 'A transfer to you did not complete. The executor has been informed.',
            linkPath: '/beneficiary/assets',
            dedupeKey: `transfer:${transfer.id}:${status}`,
          });
        }
      }

      await this.audit.log(
        {
          estateId,
          eventType: confirmed ? 'BLOCKCHAIN_CONFIRMED' : status === 'FAILED' ? 'BLOCKCHAIN_FAILED' : 'BLOCKCHAIN_RECONCILIATION_REQUIRED',
          resourceType: tx.refType ?? 'CHAIN_TRANSACTION',
          resourceId: tx.refId ?? tx.id,
          metadata: { txHash: tx.txHash, operationType: tx.operationType, mode: tx.mode, blockNumber: blockNumber?.toString() ?? null, reason: lastError },
        },
        db,
      );
    });

    if (!confirmed) {
      await this.audit.security(status === 'FAILED' ? 'HIGH' : 'CRITICAL', status === 'FAILED' ? 'BLOCKCHAIN_TRANSACTION_FAILED' : 'BLOCKCHAIN_TRANSACTION_MISMATCH', `${tx.operationType} ${tx.txHash}: ${lastError}`);
    }
  }

  // ── Read models ──

  /** Blockchain proof for a version, exactly as recorded. Never optimistic. */
  async getVersionProof(versionId: string) {
    const anchor = await this.prisma.blockchainAnchor.findUnique({ where: { versionId_anchorType: { versionId, anchorType: VERSION_ANCHOR } } });
    if (!anchor) throw new NotFoundException('No blockchain anchor exists for this version');
    const explorer = anchor.chainId ? EXPLORERS[anchor.chainId] : undefined;
    return {
      versionId,
      anchorId: anchor.id,
      status: anchor.status,
      mode: anchor.mode ?? this.adapter.mode,
      simulated: (anchor.mode ?? this.adapter.mode) === 'simulated',
      network: this.adapter.networkName,
      chainId: anchor.chainId,
      contractAddress: anchor.contractAddress,
      sha256: anchor.documentHash,
      versionRef: anchor.versionRef,
      txHash: anchor.txHash,
      blockNumber: anchor.blockNumber?.toString() ?? null,
      explorerUrl: explorer && anchor.txHash ? `${explorer}/tx/${anchor.txHash}` : null,
      submittedAt: anchor.submittedAt,
      confirmedAt: anchor.confirmedAt,
      lastError: anchor.status === 'CONFIRMED' ? null : anchor.lastError,
    };
  }

  /** Live read of the chain: does it hold this version's hash right now? */
  async verifyVersionOnChain(versionId: string) {
    const anchor = await this.prisma.blockchainAnchor.findUnique({ where: { versionId_anchorType: { versionId, anchorType: VERSION_ANCHOR } } });
    if (!anchor) throw new NotFoundException('No blockchain anchor exists for this version');
    if (this.adapter.mode === 'simulated') {
      return { versionId, mode: 'simulated', verified: false, reason: 'Blockchain is running in simulated mode; there is no on-chain record to verify.' };
    }
    const onChain = await this.adapter.verifyVersionAnchor({ estateId: anchor.estateId, versionRef: anchor.versionRef, sha256: anchor.documentHash });
    return { versionId, mode: 'live', verified: onChain.matches, anchored: onChain.anchored, reason: onChain.matches ? 'On-chain hash matches the finalized version' : onChain.anchored ? 'On-chain hash differs from the finalized version' : 'No on-chain record found' };
  }

  /** Admin: re-queue an anchor that FAILED or needs reconciliation. Never double-anchors. */
  async retryAnchor(anchorId: string, actorId: string) {
    const anchor = await this.prisma.blockchainAnchor.findUnique({ where: { id: anchorId } });
    if (!anchor) throw new NotFoundException('Anchor not found');
    if (anchor.status !== 'FAILED' && anchor.status !== 'RECONCILIATION_REQUIRED') {
      throw new ConflictException('WORKFLOW_INVALID_STATE', `Anchor is ${anchor.status}; only FAILED or RECONCILIATION_REQUIRED anchors can be retried`);
    }
    const existing = await this.adapter.findVersionAnchorTx({ estateId: anchor.estateId, versionRef: anchor.versionRef, sha256: anchor.documentHash });
    await this.prisma.$transaction(async (db) => {
      await db.blockchainAnchor.update({
        where: { id: anchor.id },
        data: { status: 'PENDING', txHash: existing, blockNumber: null, confirmedAt: null, submittedAt: existing ? new Date() : null, attempts: 0, lastError: null },
      });
      if (existing) {
        await this.recordTx(db, { txHash: existing, contract: anchor.contractAddress ?? config.blockchain.contracts.willRegistry }, 'ANCHOR_VERSION', `anchor:${anchor.id}:retry:${Date.now()}`, 'BLOCKCHAIN_ANCHOR', anchor.id);
      } else {
        await this.outbox.add(db, 'WILL_VERSION', anchor.versionId, 'FINALIZED', { retry: true });
      }
      await this.audit.log({ actorId, estateId: anchor.estateId, eventType: 'ADMIN_ANCHOR_RETRY', resourceType: 'BLOCKCHAIN_ANCHOR', resourceId: anchor.id, metadata: { foundOnChain: !!existing } }, db);
    });
    return { anchorId, status: 'PENDING' };
  }

  async backlog() {
    const [pendingTx, reconciliation, pendingAnchors] = await Promise.all([
      this.prisma.chainTransaction.count({ where: { status: 'PENDING' } }),
      this.prisma.blockchainAnchor.count({ where: { status: { in: ['RECONCILIATION_REQUIRED', 'FAILED'] } } }),
      this.prisma.blockchainAnchor.count({ where: { status: 'PENDING' } }),
    ]);
    return { pendingTx, reconciliation, pendingAnchors };
  }
}
