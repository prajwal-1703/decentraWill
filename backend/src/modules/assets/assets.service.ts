import { Injectable } from '@nestjs/common';
import { Prisma, RoleType, TransferCase } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { IdempotencyService } from '../../common/idempotency.service';
import { OutboxService } from '../../jobs/outbox.service';
import { NotificationService } from '../notifications/notification.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { GovernanceService } from '../governance/governance.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { TokenStandard } from '../blockchain/blockchain.adapter';
import { ConflictException, DomainException, ForbiddenException, NotFoundException, UnprocessableException, isUniqueViolation } from '../../common/exceptions';
import { AuthUser } from '../../common/decorators';
import { assertStepUp } from '../../common/guards';
import { AllocationDto, CompleteTransferDto, CreateAssetDto, CreateTransferCaseDto, UpdateAssetDto } from './assets.dto';

const PHYSICAL_EVIDENCE = ['Grant of probate / succession certificate', 'Proof of beneficiary identity', 'Registry or institution transfer confirmation'];
const DIGITAL_EVIDENCE = ['Governance authorisation', 'Verified recipient wallet'];

const transferDto = (t: TransferCase, chainMode: string | null = null) => ({
  id: t.id,
  assetId: t.assetId,
  estateId: t.estateId,
  type: t.type,
  status: t.status,
  executorId: t.executorId,
  beneficiaryId: t.beneficiaryId,
  recipientWallet: t.recipientWallet,
  amount: t.amount,
  externalRef: t.externalRef,
  requiredEvidence: t.requiredEvidence,
  evidence: t.evidence,
  approvedBy: t.approvedBy,
  approvedAt: t.approvedAt,
  proposalId: t.proposalId,
  // Only blockchain-native cases ever carry chain data.
  txHash: t.txHash,
  chainStatus: t.chainStatus,
  // "simulated" when no real chain was involved; shown next to any confirmation.
  chainMode,
  failureReason: t.failureReason,
  completedAt: t.completedAt,
  acknowledgedAt: t.acknowledgedAt,
  createdAt: t.createdAt,
});

@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationService,
    private readonly workflows: WorkflowsService,
    private readonly governance: GovernanceService,
    private readonly blockchain: BlockchainService,
  ) {}

  // ───────────────────────── Assets ─────────────────────────

  private async assertEditable(estateId: string) {
    if (await this.access.inSettlement(estateId)) {
      throw new ConflictException('WORKFLOW_INVALID_STATE', 'Assets and allocations are frozen once the estate is in settlement');
    }
  }

  async create(userId: string, estateId: string, dto: CreateAssetDto) {
    await this.access.require(userId, estateId, MANAGERS, 'register assets');
    await this.assertEditable(estateId);
    const isDigital = dto.isDigital ?? false;
    if (isDigital) {
      if (!dto.tokenStandard) throw new DomainException('VALIDATION_FAILED', 'tokenStandard is required for blockchain-native assets');
      if (dto.tokenStandard !== 'NATIVE_ETH' && !dto.tokenAddress) throw new DomainException('VALIDATION_FAILED', 'tokenAddress is required for token assets');
    } else if (dto.tokenStandard || dto.tokenAddress || dto.tokenId) {
      throw new DomainException('VALIDATION_FAILED', 'Token fields are only valid for blockchain-native assets (isDigital = true)');
    }

    return this.prisma.$transaction(async (tx) => {
      const asset = await tx.asset.create({
        data: {
          estateId,
          label: dto.label.trim(),
          category: dto.category,
          valuation: dto.valuation,
          currency: (dto.currency ?? 'USD').toUpperCase(),
          isDigital,
          tokenStandard: dto.tokenStandard,
          tokenAddress: dto.tokenAddress?.toLowerCase(),
          tokenId: dto.tokenId,
          chainId: dto.chainId,
          holderWallet: dto.holderWallet?.toLowerCase(),
          details: dto.details as Prisma.InputJsonValue,
          createdBy: userId,
        },
      });
      // On-chain registration carries only hashes and token coordinates.
      if (isDigital) await this.outbox.add(tx, 'ASSET', asset.id, 'REGISTERED');
      await this.audit.log({ actorId: userId, estateId, eventType: 'ASSET_CREATED', resourceType: 'ASSET', resourceId: asset.id, metadata: { category: asset.category, isDigital } }, tx);
      return this.shape(asset, [], [], 0);
    });
  }

  async update(userId: string, assetId: string, dto: UpdateAssetDto) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset) throw new NotFoundException('Asset not found');
    await this.access.require(userId, asset.estateId, MANAGERS, 'update assets');
    await this.assertEditable(asset.estateId);
    return this.prisma.$transaction(async (tx) => {
      await tx.asset.update({ where: { id: assetId }, data: { label: dto.label?.trim(), valuation: dto.valuation, currency: dto.currency?.toUpperCase(), holderWallet: dto.holderWallet?.toLowerCase(), details: dto.details as Prisma.InputJsonValue } });
      await this.audit.log({ actorId: userId, estateId: asset.estateId, eventType: 'ASSET_UPDATED', resourceType: 'ASSET', resourceId: assetId, metadata: { fields: Object.keys(dto) } }, tx);
      return { id: assetId, updated: true };
    });
  }

  async remove(userId: string, assetId: string) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId }, include: { _count: { select: { transferCases: true } } } });
    if (!asset) throw new NotFoundException('Asset not found');
    await this.access.require(userId, asset.estateId, ['TESTATOR'], 'remove assets');
    await this.assertEditable(asset.estateId);
    if (asset._count.transferCases > 0) throw new ConflictException('WORKFLOW_INVALID_STATE', 'An asset with transfer cases cannot be removed');
    await this.prisma.$transaction(async (tx) => {
      await tx.asset.delete({ where: { id: assetId } });
      await this.audit.log({ actorId: userId, estateId: asset.estateId, eventType: 'ASSET_REMOVED', resourceType: 'ASSET', resourceId: assetId }, tx);
    });
    return { id: assetId, deleted: true };
  }

  private shape(asset: any, allocations: any[], transferCases: TransferCase[], documentCount: number, names = new Map<string, string | null>()) {
    return {
      id: asset.id,
      estateId: asset.estateId,
      label: asset.label,
      category: asset.category,
      valuation: asset.valuation === null || asset.valuation === undefined ? null : Number(asset.valuation),
      currency: asset.currency,
      isDigital: asset.isDigital,
      blockchain: asset.isDigital ? { standard: asset.tokenStandard, tokenAddress: asset.tokenAddress, tokenId: asset.tokenId, chainId: asset.chainId, holderWallet: asset.holderWallet } : null,
      details: asset.details,
      status: asset.status,
      createdAt: asset.createdAt,
      documentCount,
      allocations: allocations.map((a) => ({ id: a.id, beneficiaryId: a.beneficiaryId, beneficiaryName: names.get(a.beneficiaryId) ?? null, percentage: a.percentage === null ? null : Number(a.percentage), fixedAmount: a.fixedAmount === null ? null : Number(a.fixedAmount), instructions: a.instructions, conditions: a.conditions })),
      transferCases: transferCases.map((t: TransferCase) => transferDto(t)),
    };
  }

  /**
   * Visibility: managers see everything; the executor sees assets once the
   * estate is in settlement; a beneficiary sees only assets released to them
   * by a live grant, and only their own allocation and transfer case.
   */
  private async scope(userId: string, estateId: string): Promise<{ where: Prisma.AssetWhereInput; own: boolean } | null> {
    const roles = await this.access.require(userId, estateId, undefined, 'view estate assets');
    if (roles.some((r) => MANAGERS.includes(r))) return { where: {}, own: false };
    if (roles.includes('EXECUTOR') && (await this.access.inSettlement(estateId))) return { where: {}, own: false };
    if (roles.includes('BENEFICIARY')) {
      const grants = await this.prisma.accessGrant.findMany({ where: { userId, estateId, resourceType: 'ASSET', status: 'ACTIVE', expiresAt: { gt: new Date() } }, select: { resourceId: true } });
      return { where: { id: { in: grants.map((g) => g.resourceId) } }, own: true };
    }
    return null;
  }

  async list(userId: string, estateId: string, opts: { limit?: number; cursor?: string } = {}) {
    const scope = await this.scope(userId, estateId);
    if (!scope) return { items: [], nextCursor: null, restricted: true };
    const take = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const rows = await this.prisma.asset.findMany({
      where: { estateId, ...scope.where },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      include: { allocations: true, transferCases: { orderBy: { createdAt: 'asc' } }, _count: { select: { documents: true } } },
    });
    const page = rows.slice(0, take);
    const names = await this.names(page.flatMap((a) => a.allocations.map((x) => x.beneficiaryId)));
    return {
      items: page.map((a) =>
        this.shape(a, scope.own ? a.allocations.filter((x) => x.beneficiaryId === userId) : a.allocations, scope.own ? a.transferCases.filter((t) => t.beneficiaryId === userId) : a.transferCases, a._count.documents, names),
      ),
      nextCursor: rows.length > take ? page[page.length - 1].id : null,
      restricted: scope.own,
    };
  }

  async get(userId: string, assetId: string) {
    const asset = await this.prisma.asset.findUnique({
      where: { id: assetId },
      include: { allocations: true, transferCases: { orderBy: { createdAt: 'asc' } }, documents: { include: { document: { select: { id: true, originalName: true, status: true, sha256: true, category: true, createdAt: true } } } } },
    });
    if (!asset) throw new NotFoundException('Asset not found');
    const scope = await this.scope(userId, asset.estateId);
    const visible = scope && (!scope.own || (await this.access.hasGrant(userId, 'ASSET', assetId, ['READ', 'DOWNLOAD'])));
    if (!visible) {
      await this.access.denied(userId, asset.estateId, 'view an asset');
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'You are not authorised to view this asset');
    }
    const names = await this.names(asset.allocations.map((a) => a.beneficiaryId));
    const shaped = this.shape(asset, scope.own ? asset.allocations.filter((a) => a.beneficiaryId === userId) : asset.allocations, scope.own ? asset.transferCases.filter((t) => t.beneficiaryId === userId) : asset.transferCases, asset.documents.length, names);
    return { ...shaped, documents: scope.own ? [] : asset.documents.map((d) => ({ id: d.document.id, fileName: d.document.originalName, status: d.document.status, sha256: d.document.sha256, category: d.document.category, createdAt: d.document.createdAt })) };
  }

  private async names(userIds: string[]) {
    const profiles = await this.prisma.userProfile.findMany({ where: { userId: { in: [...new Set(userIds)] } }, select: { userId: true, fullName: true } });
    return new Map(profiles.map((p) => [p.userId, p.fullName]));
  }

  // ───────────────────────── Allocations ─────────────────────────

  /**
   * Replaces the asset's allocations atomically. Validation runs under a row
   * lock on the asset so concurrent edits cannot jointly exceed 100 %.
   */
  async setAllocations(userId: string, assetId: string, allocations: AllocationDto[], replace = true) {
    const head = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!head) throw new NotFoundException('Asset not found');
    await this.access.require(userId, head.estateId, MANAGERS, 'allocate assets');
    await this.assertEditable(head.estateId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Asset" WHERE "id" = ${assetId} FOR UPDATE`;
        const asset = await tx.asset.findUniqueOrThrow({ where: { id: assetId }, include: { allocations: true } });
        const existing = replace ? [] : asset.allocations.map((a) => ({ beneficiaryId: a.beneficiaryId, percentage: a.percentage === null ? undefined : Number(a.percentage), fixedAmount: a.fixedAmount === null ? undefined : Number(a.fixedAmount) }));
        const all = [...existing, ...allocations];

        const fail = (message: string) => {
          throw new UnprocessableException('INVALID_ALLOCATION', message);
        };
        if (new Set(all.map((a) => a.beneficiaryId)).size !== all.length) fail('Each beneficiary can have only one allocation per asset');
        if (all.some((a) => a.percentage === undefined && a.fixedAmount === undefined)) fail('Each allocation needs a percentage or a fixed amount');
        if (all.some((a) => a.percentage !== undefined && a.fixedAmount !== undefined)) fail('An allocation is either a percentage or a fixed amount, not both');
        // Integer arithmetic in hundredths avoids floating-point drift.
        const pct = all.reduce((sum, a) => sum + Math.round((a.percentage ?? 0) * 100), 0);
        if (pct > 10_000) fail(`Percentage allocations total ${(pct / 100).toFixed(2)}%, which exceeds 100%`);
        const fixed = all.reduce((sum, a) => sum + Math.round((a.fixedAmount ?? 0) * 100), 0);
        if (fixed > 0 && asset.valuation === null) fail('Fixed-amount allocations need an asset valuation');
        if (asset.valuation !== null && fixed > Math.round(Number(asset.valuation) * 100)) fail('Fixed-amount allocations exceed the asset valuation');
        if (fixed > 0 && pct === 10_000) fail('Fixed amounts cannot be combined with percentages that already total 100%');

        const beneficiaries = await tx.estateMembership.findMany({ where: { estateId: asset.estateId, role: 'BENEFICIARY', status: 'ACTIVE', userId: { in: all.map((a) => a.beneficiaryId) } }, select: { userId: true } });
        if (beneficiaries.length !== all.length) fail('Every allocation must name an active beneficiary of this estate');

        if (replace) await tx.assetAllocation.deleteMany({ where: { assetId } });
        await tx.assetAllocation.createMany({ data: allocations.map((a) => ({ assetId, beneficiaryId: a.beneficiaryId, percentage: a.percentage, fixedAmount: a.fixedAmount, instructions: a.instructions, conditions: a.conditions as Prisma.InputJsonValue })) });
        await this.audit.log({ actorId: userId, estateId: asset.estateId, eventType: 'ASSET_ALLOCATED', resourceType: 'ASSET', resourceId: assetId, metadata: { allocations: all.length, percentageTotal: pct / 100 } }, tx);

        const rows = await tx.assetAllocation.findMany({ where: { assetId }, orderBy: { createdAt: 'asc' } });
        return rows.map((a) => ({ id: a.id, beneficiaryId: a.beneficiaryId, percentage: a.percentage === null ? null : Number(a.percentage), fixedAmount: a.fixedAmount === null ? null : Number(a.fixedAmount), instructions: a.instructions }));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new UnprocessableException('INVALID_ALLOCATION', 'Each beneficiary can have only one allocation per asset');
      throw err;
    }
  }

  // ───────────────────────── Transfer cases ─────────────────────────
  //
  // Physical / legally regulated assets NEVER move on a blockchain here. They
  // get a PHYSICAL_LEGAL case that tracks the external legal process and its
  // evidence. Only assets registered as blockchain-native can follow the
  // controlled digital path, and only with: an executor, a transfer case,
  // governance/policy authorisation, step-up and an idempotency key.

  private async loadCase(caseId: string) {
    const transfer = await this.prisma.transferCase.findUnique({ where: { id: caseId }, include: { asset: true } });
    if (!transfer) throw new NotFoundException('Transfer case not found');
    return transfer;
  }

  /** Guarded state transition: fails unless the case is still in `from`. */
  private async move(tx: Prisma.TransactionClient, caseId: string, from: TransferCase['status'][], data: Prisma.TransferCaseUncheckedUpdateManyInput) {
    const res = await tx.transferCase.updateMany({ where: { id: caseId, status: { in: from } }, data });
    if (res.count === 0) throw new ConflictException('WORKFLOW_INVALID_STATE', `This transfer case is no longer ${from.join(' / ').toLowerCase()}`);
  }

  private async newCase(tx: Prisma.TransactionClient, asset: { id: string; estateId: string; isDigital: boolean }, beneficiaryId: string, executorId: string, dto: Partial<CreateTransferCaseDto> = {}) {
    const digital = asset.isDigital;
    if (!digital && (dto.recipientWallet || dto.amount)) {
      throw new DomainException('TRANSFER_NOT_SUPPORTED', 'Physical and legally regulated assets are transferred through the external legal process, not on a blockchain');
    }
    return tx.transferCase.create({
      data: {
        assetId: asset.id,
        estateId: asset.estateId,
        type: digital ? 'BLOCKCHAIN_NATIVE' : 'PHYSICAL_LEGAL',
        status: 'DRAFT',
        executorId,
        beneficiaryId,
        recipientWallet: digital ? dto.recipientWallet?.toLowerCase() : null,
        amount: digital ? dto.amount : null,
        externalRef: dto.externalRef,
        requiredEvidence: digital ? DIGITAL_EVIDENCE : PHYSICAL_EVIDENCE,
        createdBy: executorId,
      },
    });
  }

  async createTransferCase(userId: string, assetId: string, dto: CreateTransferCaseDto) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId }, include: { allocations: true } });
    if (!asset) throw new NotFoundException('Asset not found');
    const roles = await this.access.roles(userId, asset.estateId);
    if (!roles.includes('EXECUTOR')) {
      await this.access.denied(userId, asset.estateId, 'create a transfer case');
      throw new ForbiddenException('TRANSFER_NOT_AUTHORIZED', 'Only the executor can open transfer cases');
    }
    if (!(await this.access.inSettlement(asset.estateId))) {
      throw new ConflictException('TRANSFER_NOT_AUTHORIZED', 'Transfer cases can be opened only after controlled release');
    }
    if (!asset.allocations.some((a) => a.beneficiaryId === dto.beneficiaryId)) {
      throw new UnprocessableException('TRANSFER_NOT_AUTHORIZED', 'The will allocates no share of this asset to that beneficiary');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await this.newCase(tx, asset, dto.beneficiaryId, userId, dto);
        await this.audit.log({ actorId: userId, estateId: asset.estateId, eventType: 'TRANSFER_CASE_CREATED', resourceType: 'TRANSFER_CASE', resourceId: created.id, metadata: { type: created.type, assetId } }, tx);
        return transferDto(created);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('TRANSFER_CASE_EXISTS', 'An open transfer case already exists for this asset and beneficiary');
      throw err;
    }
  }

  /** Called when execution starts: one case per allocation that has none yet. */
  async createCasesForRelease(tx: Prisma.TransactionClient, estateId: string, executorId: string): Promise<number> {
    const allocations = await tx.assetAllocation.findMany({ where: { asset: { estateId } }, include: { asset: true } });
    let created = 0;
    for (const a of allocations) {
      const open = await tx.transferCase.findFirst({ where: { assetId: a.assetId, beneficiaryId: a.beneficiaryId, status: { notIn: ['FAILED'] } }, select: { id: true } });
      if (open) continue;
      const c = await this.newCase(tx, a.asset, a.beneficiaryId, executorId);
      await this.notifications.notify(tx, { userId: a.beneficiaryId, estateId, type: 'TRANSFER_CASE', category: 'ASSET', subject: 'A transfer case was opened for you', message: 'The executor opened a transfer case for an asset allocated to you.', linkPath: '/beneficiary/assets', dedupeKey: `transfer-opened:${c.id}` });
      created += 1;
    }
    return created;
  }

  async updateTransferCase(userId: string, caseId: string, dto: Partial<CreateTransferCaseDto>) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['EXECUTOR'], 'edit transfer cases');
    if (transfer.type !== 'BLOCKCHAIN_NATIVE' && (dto.recipientWallet || dto.amount)) {
      throw new DomainException('TRANSFER_NOT_SUPPORTED', 'Physical and legally regulated assets are transferred through the external legal process, not on a blockchain');
    }
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['DRAFT'], { recipientWallet: dto.recipientWallet?.toLowerCase(), amount: dto.amount, externalRef: dto.externalRef });
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** DRAFT -> AUTHORIZATION_PENDING. Digital cases may open a governance vote. */
  async submit(userId: string, caseId: string) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['EXECUTOR'], 'submit transfer cases');
    const digital = transfer.type === 'BLOCKCHAIN_NATIVE';
    if (digital) {
      if (!transfer.recipientWallet || !transfer.amount) throw new UnprocessableException('POLICY_NOT_SATISFIED', 'A recipient wallet and an amount are required before submission');
      // The destination must be a wallet the beneficiary has proven control of.
      const linked = await this.prisma.authIdentity.findFirst({ where: { userId: transfer.beneficiaryId, provider: 'wallet', providerId: transfer.recipientWallet } });
      if (!linked) throw new UnprocessableException('POLICY_NOT_SATISFIED', 'The recipient wallet must be linked and verified on the beneficiary\'s own account');
    }
    const { rules } = await this.workflows.activePolicy(transfer.estateId);

    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['DRAFT'], { status: 'AUTHORIZATION_PENDING' });
      let proposalId: string | null = null;
      if (digital && rules.transferRequiresGovernance) {
        const proposal = await this.governance.open(tx, { estateId: transfer.estateId, type: 'ASSET_TRANSFER', ref: { type: 'TRANSFER_CASE', id: caseId }, title: 'Authorise a digital asset transfer', description: 'Authorisation of a controlled blockchain-native asset transfer to a beneficiary under the active will.', createdBy: userId, highImpact: true });
        proposalId = proposal.id;
        await tx.transferCase.update({ where: { id: caseId }, data: { proposalId } });
      } else {
        await this.notifications.notifyRoles(tx, transfer.estateId, ['ADVOCATE'], { type: 'TRANSFER_CASE', category: 'ASSET', priority: 'HIGH', subject: 'A transfer case awaits your authorisation', message: 'The executor submitted a transfer case for authorisation.', linkPath: '/advocate', dedupeKey: `transfer-submitted:${caseId}` });
      }
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'TRANSFER_CASE_SUBMITTED', resourceType: 'TRANSFER_CASE', resourceId: caseId, metadata: { type: transfer.type, proposalId } }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /**
   * Explicit authorisation by the advocate (step-up enforced by the
   * controller). Four-eyes: the approver cannot be the case's executor.
   * Digital cases governed by policy can only be authorised by the vote.
   */
  async approve(userId: string, caseId: string) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['ADVOCATE'], 'authorise transfer cases');
    if (transfer.executorId === userId || transfer.createdBy === userId) throw new ForbiddenException('TRANSFER_NOT_AUTHORIZED', 'A transfer case cannot be authorised by the person who opened it');
    if (transfer.proposalId) throw new ConflictException('TRANSFER_NOT_AUTHORIZED', 'This transfer is authorised by its governance proposal, not by individual approval');
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['AUTHORIZATION_PENDING'], { status: 'READY', approvedBy: userId, approvedAt: new Date() });
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'TRANSFER_CASE_AUTHORIZED', resourceType: 'TRANSFER_CASE', resourceId: caseId }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** PHYSICAL_LEGAL: the executor starts the external legal process. */
  async startExternal(userId: string, caseId: string) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['EXECUTOR'], 'progress transfer cases');
    if (transfer.type !== 'PHYSICAL_LEGAL') throw new ConflictException('WORKFLOW_INVALID_STATE', 'Blockchain-native cases are executed, not started manually');
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['READY'], { status: 'IN_PROGRESS' });
      await tx.asset.update({ where: { id: transfer.assetId }, data: { status: 'IN_TRANSFER' } });
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'ASSET_TRANSFER_INITIATED', resourceType: 'TRANSFER_CASE', resourceId: caseId, metadata: { type: transfer.type, channel: 'EXTERNAL_LEGAL_PROCESS' } }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** PHYSICAL_LEGAL: completion is evidenced by an uploaded document, never by a transaction. */
  async completeExternal(userId: string, caseId: string, dto: CompleteTransferDto) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['EXECUTOR'], 'complete transfer cases');
    if (transfer.type !== 'PHYSICAL_LEGAL') throw new ConflictException('WORKFLOW_INVALID_STATE', 'Blockchain-native cases complete when their transaction is confirmed');
    const evidence = await this.prisma.document.findFirst({ where: { id: dto.evidenceDocumentId, estateId: transfer.estateId, category: 'TRANSFER_EVIDENCE', status: 'AVAILABLE' } });
    if (!evidence) throw new UnprocessableException('POLICY_NOT_SATISFIED', 'Completion requires an available TRANSFER_EVIDENCE document from this estate');
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['IN_PROGRESS'], { status: 'COMPLETED', completedAt: new Date(), externalRef: dto.externalRef ?? transfer.externalRef, evidence: { documentId: evidence.id, sha256: evidence.sha256 } });
      await this.settleAsset(tx, transfer.assetId);
      await this.notifications.notify(tx, { userId: transfer.beneficiaryId, estateId: transfer.estateId, type: 'TRANSFER_CASE', category: 'ASSET', priority: 'HIGH', subject: 'A transfer to you was completed', message: 'The executor recorded the completion of a transfer. Please acknowledge receipt.', linkPath: '/beneficiary/assets', dedupeKey: `transfer-completed:${caseId}` });
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'TRANSFER_CASE_COMPLETED', resourceType: 'TRANSFER_CASE', resourceId: caseId, metadata: { type: transfer.type, evidenceDocumentId: evidence.id } }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  private async settleAsset(tx: Prisma.TransactionClient, assetId: string) {
    const open = await tx.transferCase.count({ where: { assetId, status: { notIn: ['COMPLETED', 'FAILED'] } } });
    if (open === 0) await tx.asset.update({ where: { id: assetId }, data: { status: 'TRANSFERRED' } });
  }

  /**
   * BLOCKCHAIN_NATIVE: executor + step-up + idempotency key + an authorised
   * (READY) case. The request only records intent and returns 202; the
   * worker sends the transaction and reconciliation confirms or fails it.
   */
  execute(user: AuthUser, caseId: string, idempotencyKey: string | undefined) {
    return this.idempotency.run(idempotencyKey, 'EXECUTE_TRANSFER', user.id, { caseId }, async () => {
      const transfer = await this.loadCase(caseId);
      const roles = await this.access.roles(user.id, transfer.estateId);
      if (!roles.includes('EXECUTOR')) {
        await this.access.denied(user.id, transfer.estateId, 'execute a transfer');
        throw new ForbiddenException('TRANSFER_NOT_AUTHORIZED', 'Only the executor can execute a transfer');
      }
      if (transfer.type !== 'BLOCKCHAIN_NATIVE') {
        throw new DomainException('TRANSFER_NOT_SUPPORTED', 'Physical and legally regulated assets are never transferred on a blockchain; complete the external legal process instead');
      }
      assertStepUp(user);
      if (transfer.status !== 'READY' || !transfer.approvedAt) {
        throw new ConflictException('TRANSFER_NOT_AUTHORIZED', `This transfer is ${transfer.status.toLowerCase()}; it must be authorised (READY) before execution`);
      }
      return this.prisma.$transaction(async (tx) => {
        await this.move(tx, caseId, ['READY'], { status: 'IN_PROGRESS', chainStatus: 'PENDING' });
        await tx.asset.update({ where: { id: transfer.assetId }, data: { status: 'IN_TRANSFER' } });
        await this.outbox.add(tx, 'TRANSFER_CASE', caseId, 'EXECUTION_REQUESTED');
        await this.audit.log({ actorId: user.id, estateId: transfer.estateId, eventType: 'ASSET_TRANSFER_INITIATED', resourceType: 'TRANSFER_CASE', resourceId: caseId, metadata: { type: transfer.type, standard: transfer.asset.tokenStandard, proposalId: transfer.proposalId } }, tx);
        return { id: caseId, status: 'IN_PROGRESS', chainStatus: 'PENDING' };
      });
    });
  }

  /** Queue consumer (asset-transfer). Idempotent through the chain-transaction key. */
  async processTransfer(caseId: string) {
    const transfer = await this.loadCase(caseId);
    if (transfer.type !== 'BLOCKCHAIN_NATIVE' || transfer.status !== 'IN_PROGRESS' || transfer.txHash) return;
    try {
      const tx = await this.blockchain.submitAssetTransfer({ id: transfer.id, standard: transfer.asset.tokenStandard as TokenStandard, tokenAddress: transfer.asset.tokenAddress, from: transfer.asset.holderWallet, to: transfer.recipientWallet!, amount: transfer.amount! });
      await this.prisma.transferCase.updateMany({ where: { id: caseId, status: 'IN_PROGRESS', txHash: null }, data: { txHash: tx.txHash } });
    } catch (err: any) {
      // A transfer that could not be sent is FAILED, never left looking pending.
      await this.prisma.$transaction(async (db) => {
        await db.transferCase.updateMany({ where: { id: caseId, status: 'IN_PROGRESS', txHash: null }, data: { status: 'FAILED', chainStatus: 'FAILED', failureReason: String(err.message).slice(0, 300) } });
        await this.audit.log({ estateId: transfer.estateId, eventType: 'BLOCKCHAIN_FAILED', resourceType: 'TRANSFER_CASE', resourceId: caseId, metadata: { stage: 'SUBMIT' } }, db);
      });
      await this.audit.security('HIGH', 'BLOCKCHAIN_TRANSACTION_FAILED', `Asset transfer ${caseId} could not be submitted`);
    }
  }

  async block(userId: string, caseId: string, reason: string) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['EXECUTOR', 'ADVOCATE'], 'block transfer cases');
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['DRAFT', 'AUTHORIZATION_PENDING', 'READY'], { status: 'BLOCKED', failureReason: reason });
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'TRANSFER_CASE_BLOCKED', resourceType: 'TRANSFER_CASE', resourceId: caseId, metadata: { reason } }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** BLOCKED -> DRAFT: the case must be authorised again from scratch. */
  async reopen(userId: string, caseId: string) {
    const transfer = await this.loadCase(caseId);
    await this.access.require(userId, transfer.estateId, ['EXECUTOR'], 'reopen transfer cases');
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, caseId, ['BLOCKED'], { status: 'DRAFT', failureReason: null, approvedAt: null, approvedBy: null, proposalId: null });
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'TRANSFER_CASE_REOPENED', resourceType: 'TRANSFER_CASE', resourceId: caseId }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** The beneficiary confirms receipt of a completed transfer. */
  async acknowledge(userId: string, caseId: string) {
    const transfer = await this.loadCase(caseId);
    const roles = await this.access.roles(userId, transfer.estateId);
    if (transfer.beneficiaryId !== userId || !roles.includes('BENEFICIARY')) {
      await this.access.denied(userId, transfer.estateId, 'acknowledge a transfer');
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'Only the receiving beneficiary can acknowledge this transfer');
    }
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.transferCase.updateMany({ where: { id: caseId, status: 'COMPLETED', acknowledgedAt: null }, data: { acknowledgedAt: new Date() } });
      if (res.count === 0) throw new ConflictException('WORKFLOW_INVALID_STATE', transfer.acknowledgedAt ? 'Receipt was already acknowledged' : 'Only completed transfers can be acknowledged');
      await this.notifications.notifyRoles(tx, transfer.estateId, ['EXECUTOR'], { type: 'TRANSFER_CASE', category: 'ASSET', subject: 'A beneficiary acknowledged receipt', message: 'A beneficiary acknowledged receipt of a completed transfer.', linkPath: '/executor/transfers', dedupeKey: `transfer-ack:${caseId}` });
      await this.audit.log({ actorId: userId, estateId: transfer.estateId, eventType: 'BENEFICIARY_ACKNOWLEDGED', resourceType: 'TRANSFER_CASE', resourceId: caseId }, tx);
      return transferDto(await tx.transferCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** Mode (live / simulated) of each case's recorded chain transaction. */
  private async chainModes(cases: { txHash: string | null }[]) {
    const hashes = cases.map((c) => c.txHash).filter((h): h is string => !!h);
    if (!hashes.length) return new Map<string, string>();
    const rows = await this.prisma.chainTransaction.findMany({ where: { txHash: { in: hashes } }, select: { txHash: true, mode: true } });
    return new Map(rows.map((r) => [r.txHash, r.mode]));
  }

  async listTransferCases(userId: string, estateId: string, opts: { limit?: number; cursor?: string } = {}) {
    const roles = await this.access.require(userId, estateId, undefined, 'view transfer cases');
    const all = roles.some((r) => ([...MANAGERS, 'EXECUTOR'] as RoleType[]).includes(r));
    const take = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const rows = await this.prisma.transferCase.findMany({
      where: { estateId, ...(all ? {} : { beneficiaryId: userId }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      include: { asset: { select: { label: true, category: true, isDigital: true } } },
    });
    const page = rows.slice(0, take);
    const [names, modes] = await Promise.all([this.names(page.map((t) => t.beneficiaryId)), this.chainModes(page)]);
    return { items: page.map((t) => ({ ...transferDto(t, t.txHash ? modes.get(t.txHash) ?? null : null), asset: t.asset, beneficiaryName: names.get(t.beneficiaryId) ?? null })), nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }

  async getTransferCase(userId: string, caseId: string) {
    const transfer = await this.loadCase(caseId);
    const roles = await this.access.require(userId, transfer.estateId, undefined, 'view this transfer case');
    if (!roles.some((r) => ([...MANAGERS, 'EXECUTOR'] as RoleType[]).includes(r)) && transfer.beneficiaryId !== userId) {
      await this.access.denied(userId, transfer.estateId, 'view another beneficiary\'s transfer case');
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'You are not authorised to view this transfer case');
    }
    const modes = await this.chainModes([transfer]);
    return { ...transferDto(transfer, transfer.txHash ? modes.get(transfer.txHash) ?? null : null), asset: { label: transfer.asset.label, category: transfer.asset.category, isDigital: transfer.asset.isDigital } };
  }

  /** Queue consumer: registers a blockchain-native asset reference on-chain. */
  async registerOnChain(assetId: string) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset?.isDigital) return;
    await this.blockchain.registerAsset({ id: asset.id, estateId: asset.estateId, standard: asset.tokenStandard as TokenStandard, tokenAddress: asset.tokenAddress, tokenId: asset.tokenId, metadataHash: this.crypto.hashCanonical({ id: asset.id, category: asset.category }) });
  }

  backlog() {
    return this.prisma.transferCase.count({ where: { status: { in: ['AUTHORIZATION_PENDING', 'READY', 'IN_PROGRESS'] } } });
  }
}
