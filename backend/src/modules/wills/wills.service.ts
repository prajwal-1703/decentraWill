import { Injectable } from '@nestjs/common';
import { Prisma, RoleType, WillStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService, Db } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { IdempotencyService } from '../../common/idempotency.service';
import { OutboxService } from '../../jobs/outbox.service';
import { NotificationService } from '../notifications/notification.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { BlockchainService, VERSION_ANCHOR } from '../blockchain/blockchain.service';
import { Decision, evaluateFinalization } from '../workflows/policy';
import { ConflictException, DomainException, ForbiddenException, NotFoundException, UnprocessableException, isUniqueViolation } from '../../common/exceptions';
import { currentContext } from '../../common/request-context';
import { ClauseDto, CreateWillDto, CreateWillVersionDto, FinalizeVersionDto, UpdateWillVersionDto } from './wills.dto';

/** A version that is still being worked on (at most one per estate). */
export const OPEN_DRAFT: WillStatus[] = ['DRAFT', 'VERIFICATION_PENDING', 'READY_TO_FINALIZE'];
const MAX_CONTENT_BYTES = 256 * 1024;
const DAY = 24 * 60 * 60 * 1000;

type VersionWithClauses = { estateId: string; willId: string; versionNo: number; content: Prisma.JsonValue | null; clauses: { clauseNo: number; title: string; content: string; metadata: Prisma.JsonValue | null }[] };

@Injectable()
export class WillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationService,
    private readonly workflows: WorkflowsService,
    private readonly blockchain: BlockchainService,
  ) {}

  // ───────────────────────── Hashing ─────────────────────────

  /** Deterministic hash of what a witness reads and attests to. */
  contentHash(v: VersionWithClauses): string {
    return this.crypto.hashCanonical({
      estateId: v.estateId,
      willId: v.willId,
      versionNo: v.versionNo,
      content: v.content ?? {},
      clauses: [...v.clauses].sort((a, b) => a.clauseNo - b.clauseNo).map((c) => ({ clauseNo: c.clauseNo, title: c.title, content: c.content, metadata: c.metadata ?? {} })),
    });
  }

  /**
   * The finalization manifest: everything the final SHA-256 commits to. It is
   * rebuilt from stored rows, so the hash is reproducible at any later time.
   */
  private async manifest(db: Db, versionId: string) {
    const v = await db.willVersion.findUniqueOrThrow({
      where: { id: versionId },
      include: {
        clauses: true,
        documents: { where: { status: 'AVAILABLE' }, select: { id: true, sha256: true, category: true }, orderBy: { id: 'asc' } },
        attestations: { where: { status: 'ACCEPTED' }, select: { userId: true, role: true, method: true, contentHash: true, attestedAt: true }, orderBy: [{ role: 'asc' }, { userId: 'asc' }] },
      },
    });
    const contentHash = this.contentHash(v);
    return {
      version: v,
      contentHash,
      payload: {
        contentHash,
        documents: v.documents,
        attestations: v.attestations.filter((a) => a.contentHash === contentHash),
      },
    };
  }

  // ───────────────────────── Authorisation helpers ─────────────────────────

  private canEdit(roles: RoleType[], mode: string): boolean {
    return roles.includes('TESTATOR') || (roles.includes('ADVOCATE') && mode !== 'TESTATOR_LED');
  }

  /**
   * Who may read a version:
   *  - testator / advocate: always;
   *  - witness: only a version awaiting attestation, or one they attested;
   *  - executor: the active version once the estate is in settlement;
   *  - anyone else (beneficiaries): only through a live access grant.
   */
  private async assertCanView(userId: string, version: { id: string; estateId: string; status: WillStatus }) {
    const roles = await this.access.roles(userId, version.estateId);
    if (roles.some((r) => MANAGERS.includes(r))) return roles;
    if (roles.includes('WITNESS')) {
      if (version.status === 'VERIFICATION_PENDING' || version.status === 'READY_TO_FINALIZE') return roles;
      if (await this.prisma.attestation.findFirst({ where: { versionId: version.id, userId }, select: { id: true } })) return roles;
    }
    if (roles.includes('EXECUTOR') && version.status === 'ACTIVE' && (await this.access.inSettlement(version.estateId))) return roles;
    if (roles.length && (await this.access.hasGrant(userId, 'WILL_VERSION', version.id, ['READ', 'DOWNLOAD']))) return roles;
    await this.access.denied(userId, version.estateId, 'view a will version');
    throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'You are not authorised to view this will version');
  }

  private assertContentSize(content?: Record<string, unknown>) {
    if (content && Buffer.byteLength(JSON.stringify(content)) > MAX_CONTENT_BYTES) {
      throw new DomainException('VALIDATION_FAILED', 'Structured will content is too large');
    }
  }

  private assertUniqueClauseNumbers(clauses?: ClauseDto[]) {
    if (clauses && new Set(clauses.map((c) => c.clauseNo)).size !== clauses.length) {
      throw new DomainException('VALIDATION_FAILED', 'Clause numbers must be unique within a version');
    }
  }

  // ───────────────────────── Will & versions ─────────────────────────

  async createWill(userId: string, dto: CreateWillDto) {
    await this.access.require(userId, dto.estateId, MANAGERS, 'create a will in this estate');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const will = await tx.will.create({ data: { estateId: dto.estateId, title: dto.title.trim(), mode: dto.mode ?? 'TESTATOR_LED', createdBy: userId } });
        const draft = { estateId: dto.estateId, willId: will.id, versionNo: 1, content: {}, clauses: [] };
        const version = await tx.willVersion.create({ data: { willId: will.id, estateId: dto.estateId, versionNo: 1, content: {}, contentHash: this.contentHash(draft), createdBy: userId } });
        await this.audit.log({ actorId: userId, estateId: dto.estateId, eventType: 'WILL_CREATED', resourceType: 'WILL', resourceId: will.id, metadata: { mode: will.mode, versionId: version.id } }, tx);
        return { ...will, currentVersionId: version.id };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('WILL_EXISTS', 'This estate already has a will. Create a new version instead.');
      throw err;
    }
  }

  /** The estate's will with a summary of every version the caller may see. */
  async getEstateWill(userId: string, estateId: string) {
    const roles = await this.access.require(userId, estateId, undefined, 'view this estate');
    const will = await this.prisma.will.findUnique({ where: { estateId } });
    if (!will) return { will: null, versions: [] };

    const versions = await this.prisma.willVersion.findMany({
      where: { estateId },
      orderBy: { versionNo: 'desc' },
      include: {
        attestations: { select: { role: true, status: true, contentHash: true, userId: true } },
        blockchainAnchors: { where: { anchorType: VERSION_ANCHOR }, select: { status: true, mode: true, txHash: true } },
        _count: { select: { clauses: true, documents: true } },
      },
    });
    const creators = await this.prisma.userProfile.findMany({ where: { userId: { in: [...new Set(versions.map((v) => v.createdBy))] } }, select: { userId: true, fullName: true } });
    const nameOf = new Map(creators.map((c) => [c.userId, c.fullName]));

    const manager = roles.some((r) => MANAGERS.includes(r));
    const settled = roles.includes('EXECUTOR') && (await this.access.inSettlement(estateId));
    const visible = versions.filter(
      (v) =>
        manager ||
        (settled && v.status === 'ACTIVE') ||
        (roles.includes('WITNESS') && (v.status === 'VERIFICATION_PENDING' || v.status === 'READY_TO_FINALIZE' || v.attestations.some((a) => a.userId === userId))),
    );

    return {
      will: { id: will.id, title: will.title, mode: will.mode, status: will.status, createdAt: will.createdAt, updatedAt: will.updatedAt },
      versions: visible.map((v) => {
        const current = v.attestations.filter((a) => a.status === 'ACCEPTED' && a.contentHash === v.contentHash);
        return {
          id: v.id,
          versionNo: v.versionNo,
          status: v.status,
          immutable: !!v.sha256,
          sha256: v.sha256,
          contentHash: v.contentHash,
          changeSummary: v.changeSummary,
          createdBy: { id: v.createdBy, fullName: nameOf.get(v.createdBy) ?? null },
          createdAt: v.createdAt,
          updatedAt: v.updatedAt,
          finalizedAt: v.finalizedAt,
          clauseCount: v._count.clauses,
          documentCount: v._count.documents,
          attestations: { advocate: current.filter((a) => a.role === 'ADVOCATE').length, witness: current.filter((a) => a.role === 'WITNESS').length },
          blockchain: v.blockchainAnchors[0] ?? { status: 'NOT_REQUESTED', mode: null, txHash: null },
        };
      }),
    };
  }

  /**
   * Every material modification after finalization happens in a NEW version;
   * finalized versions are never edited. The new draft starts as a copy of the
   * latest version unless content is supplied.
   */
  async createVersion(userId: string, willId: string, dto: CreateWillVersionDto) {
    const will = await this.prisma.will.findUnique({ where: { id: willId } });
    if (!will) throw new NotFoundException('Will not found');
    const roles = await this.access.require(userId, will.estateId, MANAGERS, 'create a will version');
    if (!this.canEdit(roles, will.mode)) throw new ForbiddenException('ACCESS_DENIED', 'In a testator-led will only the testator can create versions');
    this.assertContentSize(dto.content);
    this.assertUniqueClauseNumbers(dto.clauses);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Estate" WHERE "id" = ${will.estateId} FOR UPDATE`;
        if (await tx.willVersion.findFirst({ where: { estateId: will.estateId, status: { in: OPEN_DRAFT } }, select: { id: true } })) {
          throw new ConflictException('DRAFT_EXISTS', 'A draft version is already in progress. Continue or discard it first.');
        }
        if (await tx.activationCase.findFirst({ where: { estateId: will.estateId, status: { notIn: ['REJECTED', 'CLOSED'] } }, select: { id: true } })) {
          throw new ConflictException('WORKFLOW_INVALID_STATE', 'A new version cannot be created while an activation case is open');
        }
        const latest = await tx.willVersion.findFirst({ where: { estateId: will.estateId }, orderBy: { versionNo: 'desc' }, include: { clauses: true } });
        const versionNo = (latest?.versionNo ?? 0) + 1;
        const content = (dto.content ?? (latest?.content as Record<string, unknown>) ?? {}) as Prisma.InputJsonValue;
        const clauses = dto.clauses ?? latest?.clauses.map((c) => ({ clauseNo: c.clauseNo, title: c.title, content: c.content, metadata: (c.metadata ?? undefined) as Record<string, unknown> | undefined })) ?? [];

        const contentHash = this.contentHash({ estateId: will.estateId, willId, versionNo, content: content as Prisma.JsonValue, clauses: clauses.map((c) => ({ ...c, metadata: (c.metadata ?? null) as Prisma.JsonValue })) });
        const version = await tx.willVersion.create({
          data: {
            willId,
            estateId: will.estateId,
            versionNo,
            content,
            contentHash,
            changeSummary: dto.changeSummary,
            createdBy: userId,
            clauses: { create: clauses.map((c) => ({ clauseNo: c.clauseNo, title: c.title, content: c.content, metadata: c.metadata as Prisma.InputJsonValue })) },
          },
        });
        await this.audit.log({ actorId: userId, estateId: will.estateId, eventType: 'VERSION_CREATED', resourceType: 'WILL_VERSION', resourceId: version.id, metadata: { versionNo, copiedFrom: dto.content || dto.clauses ? null : latest?.versionNo ?? null } }, tx);
        return version;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('STALE_VERSION', 'Another version was created at the same time; reload and retry');
      throw err;
    }
  }

  /** Saves draft content. Any change to attested content voids earlier attestations. */
  async updateDraft(userId: string, versionId: string, dto: UpdateWillVersionDto) {
    const head = await this.prisma.willVersion.findUnique({ where: { id: versionId }, include: { will: true } });
    if (!head) throw new NotFoundException('Will version not found');
    const roles = await this.access.require(userId, head.estateId, MANAGERS, 'edit this will');
    if (!this.canEdit(roles, head.will.mode)) throw new ForbiddenException('ACCESS_DENIED', 'In a testator-led will the advocate reviews but does not edit');
    this.assertContentSize(dto.content);
    this.assertUniqueClauseNumbers(dto.clauses);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WillVersion" WHERE "id" = ${versionId} FOR UPDATE`;
      const version = await tx.willVersion.findUniqueOrThrow({ where: { id: versionId }, include: { clauses: true } });
      if (version.sha256 || !OPEN_DRAFT.includes(version.status)) {
        throw new ConflictException('WILL_FINALIZED', 'Finalized versions are immutable. Create a new version to make changes.');
      }
      if (dto.expectedRevision !== undefined && dto.expectedRevision !== version.revision) {
        throw new ConflictException('STALE_VERSION', 'This draft was changed elsewhere. Reload before saving.', { currentRevision: version.revision });
      }

      if (dto.clauses) {
        await tx.willClause.deleteMany({ where: { versionId } });
        await tx.willClause.createMany({ data: dto.clauses.map((c) => ({ versionId, clauseNo: c.clauseNo, title: c.title, content: c.content, metadata: c.metadata as Prisma.InputJsonValue })) });
      }
      const content = (dto.content ?? version.content ?? {}) as Prisma.JsonValue;
      const clauses = dto.clauses ? dto.clauses.map((c) => ({ ...c, metadata: (c.metadata ?? null) as Prisma.JsonValue })) : version.clauses;
      const contentHash = this.contentHash({ estateId: version.estateId, willId: version.willId, versionNo: version.versionNo, content, clauses });
      const changed = contentHash !== version.contentHash;

      const updated = await tx.willVersion.update({
        where: { id: versionId },
        data: {
          content: content as Prisma.InputJsonValue,
          contentHash,
          changeSummary: dto.changeSummary ?? version.changeSummary,
          revision: { increment: 1 },
          status: changed ? 'DRAFT' : version.status,
        },
        include: { clauses: { orderBy: { clauseNo: 'asc' } } },
      });

      if (changed) {
        const voided = await tx.attestation.updateMany({ where: { versionId, status: { in: ['ACCEPTED', 'PENDING'] } }, data: { status: 'REVOKED' } });
        await this.workflows.cancelFor(tx, 'WILL_VERSION', versionId);
        if (voided.count > 0) {
          await this.notifications.notifyRoles(tx, version.estateId, ['ADVOCATE', 'WITNESS'], { type: 'ATTESTATION_VOIDED', category: 'VERIFICATION', subject: 'A will draft changed after you attested', message: `Version ${version.versionNo} was edited. Earlier attestations no longer apply and will be requested again.`, dedupeKey: `voided:${versionId}:${updated.revision}` });
        }
        await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: 'VERSION_UPDATED', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { revision: updated.revision, contentHash, attestationsVoided: voided.count } }, tx);
      }
      return updated;
    });
  }

  /** Adds a single clause to a draft (convenience over updateDraft). */
  async addClause(userId: string, versionId: string, dto: ClauseDto) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId }, include: { clauses: true } });
    if (!version) throw new NotFoundException('Will version not found');
    if (version.clauses.some((c) => c.clauseNo === dto.clauseNo)) throw new ConflictException('CLAUSE_EXISTS', `Clause ${dto.clauseNo} already exists in this version`);
    const clauses = [...version.clauses.map((c) => ({ clauseNo: c.clauseNo, title: c.title, content: c.content, metadata: (c.metadata ?? undefined) as Record<string, unknown> | undefined })), dto];
    const updated = await this.updateDraft(userId, versionId, { clauses });
    return updated.clauses.find((c) => c.clauseNo === dto.clauseNo);
  }

  async deleteDraft(userId: string, versionId: string) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    await this.access.require(userId, version.estateId, ['TESTATOR'], 'discard a draft');
    if (version.sha256 || !OPEN_DRAFT.includes(version.status)) {
      throw new ConflictException('WILL_FINALIZED', 'Finalized versions can never be deleted');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.workflows.cancelFor(tx, 'WILL_VERSION', versionId);
      await tx.document.updateMany({ where: { versionId }, data: { versionId: null } });
      await tx.willVersion.delete({ where: { id: versionId } });
      await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: 'VERSION_DISCARDED', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { versionNo: version.versionNo } }, tx);
    });
    return { id: versionId, deleted: true };
  }

  async getVersion(userId: string, versionId: string) {
    const version = await this.prisma.willVersion.findUnique({
      where: { id: versionId },
      include: {
        will: { select: { id: true, title: true, mode: true, status: true } },
        clauses: { orderBy: { clauseNo: 'asc' } },
        documents: { where: { status: { not: 'ARCHIVED' } }, orderBy: { createdAt: 'asc' }, select: { id: true, originalName: true, mimeType: true, sizeBytes: true, category: true, status: true, sha256: true, createdAt: true } },
        attestations: { orderBy: { createdAt: 'asc' }, include: { user: { select: { id: true, email: true, profile: { select: { fullName: true } } } } } },
        blockchainAnchors: { where: { anchorType: VERSION_ANCHOR } },
      },
    });
    if (!version) throw new NotFoundException('Will version not found');
    const roles = await this.assertCanView(userId, version);
    const manager = roles.some((r) => MANAGERS.includes(r));
    const anchor = version.blockchainAnchors[0];

    const reviewNotes = manager
      ? await this.prisma.workflowTask.findMany({
          where: { type: 'ADVOCATE_REVIEW', status: 'REJECTED', workflowInstance: { refType: 'WILL_VERSION', refId: versionId } },
          orderBy: { completedAt: 'desc' },
          take: 10,
          select: { actionDetails: true, completedAt: true, decidedBy: true },
        })
      : [];

    return {
      id: version.id,
      estateId: version.estateId,
      will: version.will,
      versionNo: version.versionNo,
      status: version.status,
      immutable: !!version.sha256,
      revision: version.revision,
      content: version.content ?? {},
      clauses: version.clauses.map((c) => ({ id: c.id, clauseNo: c.clauseNo, title: c.title, content: c.content, metadata: c.metadata })),
      contentHash: version.contentHash,
      sha256: version.sha256,
      changeSummary: version.changeSummary,
      createdAt: version.createdAt,
      updatedAt: version.updatedAt,
      finalizedAt: version.finalizedAt,
      // Witnesses see the will they attest to, not the estate's document vault.
      documents: manager || roles.includes('EXECUTOR') ? version.documents : [],
      attestations: version.attestations.map((a) => {
        const ev = (a.evidence && typeof a.evidence === 'object' ? a.evidence : {}) as Record<string, unknown>;
        return {
          id: a.id,
          role: a.role,
          method: a.method,
          status: a.status,
          // An attestation covers one exact content hash, never "future versions".
          coversCurrentContent: a.contentHash === version.contentHash,
          contentHash: a.contentHash,
          attestedAt: a.attestedAt,
          provider: a.provider ?? null,
          hasSignature: !!a.signature,
          fingerprint: typeof ev.fingerprint === 'string' ? ev.fingerprint : null,
          signerName: typeof ev.signerName === 'string' ? ev.signerName : null,
          rejectionReason: manager || a.userId === userId ? a.rejectionReason : null,
          user: { id: a.user.id, fullName: a.user.profile?.fullName ?? null, email: manager ? a.user.email : undefined },
        };
      }),
      blockchain: anchor ? { status: anchor.status, mode: anchor.mode, txHash: anchor.txHash, blockNumber: anchor.blockNumber?.toString() ?? null, confirmedAt: anchor.confirmedAt } : { status: 'NOT_REQUESTED' },
      reviewNotes: reviewNotes.map((n) => ({ note: (n.actionDetails as any)?.note ?? null, at: n.completedAt })),
      permissions: { canEdit: !version.sha256 && OPEN_DRAFT.includes(version.status) && this.canEdit(roles, version.will.mode), canFinalize: roles.includes('TESTATOR') && !version.sha256, viewerRoles: roles },
    };
  }

  // ───────────────────────── Verification ─────────────────────────

  private hasContent(v: { content: Prisma.JsonValue | null; clauses: unknown[] }) {
    return v.clauses.length > 0 || (!!v.content && typeof v.content === 'object' && Object.keys(v.content).length > 0);
  }

  async submitForVerification(userId: string, versionId: string) {
    const head = await this.prisma.willVersion.findUnique({ where: { id: versionId }, include: { will: true, clauses: true } });
    if (!head) throw new NotFoundException('Will version not found');
    const roles = await this.access.require(userId, head.estateId, MANAGERS, 'submit this will for verification');
    if (!this.canEdit(roles, head.will.mode)) throw new ForbiddenException('ACCESS_DENIED', 'Only the testator can submit a testator-led will for verification');
    if (!this.hasContent(head)) throw new UnprocessableException('POLICY_NOT_SATISFIED', 'Add content to the will before requesting verification');

    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.willVersion.updateMany({ where: { id: versionId, status: 'DRAFT', sha256: null }, data: { status: 'VERIFICATION_PENDING' } });
      if (moved.count === 0) throw new ConflictException('WORKFLOW_INVALID_STATE', `Version is ${head.status}; only a draft can be submitted for verification`);
      await tx.will.updateMany({ where: { id: head.willId, status: 'DRAFT' }, data: { status: 'VERIFICATION_PENDING' } });
      await this.workflows.cancelFor(tx, 'WILL_VERSION', versionId);
      const workflow = await this.workflows.start(tx, head.estateId, 'WILL_VERIFICATION', userId, { type: 'WILL_VERSION', id: versionId });
      // Attestations that still cover this exact content satisfy their tasks again.
      const standing = await tx.attestation.findMany({ where: { versionId, status: 'ACCEPTED', contentHash: head.contentHash ?? '' } });
      for (const a of standing) {
        await this.workflows.completeTaskFor(tx, 'WILL_VERSION', versionId, a.role === 'ADVOCATE' ? 'ADVOCATE_REVIEW' : 'WITNESS_ATTESTATION', a.userId, 'APPROVED');
      }
      await this.refreshReadiness(tx, versionId);
      await this.audit.log({ actorId: userId, estateId: head.estateId, eventType: 'VERSION_SUBMITTED_FOR_VERIFICATION', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { versionNo: head.versionNo, contentHash: head.contentHash, workflowId: workflow.id } }, tx);
      return tx.willVersion.findUniqueOrThrow({ where: { id: versionId }, select: { id: true, status: true, contentHash: true, revision: true } });
    });
  }

  /** Advocate sends the draft back with a comment. */
  async requestChanges(userId: string, versionId: string, comment: string) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    await this.access.require(userId, version.estateId, ['ADVOCATE'], 'review this will');

    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.willVersion.updateMany({ where: { id: versionId, status: { in: ['VERIFICATION_PENDING', 'READY_TO_FINALIZE'] }, sha256: null }, data: { status: 'DRAFT' } });
      if (moved.count === 0) throw new ConflictException('WORKFLOW_INVALID_STATE', 'Changes can be requested only while a version is under verification');
      const task = await tx.workflowTask.findFirst({ where: { type: 'ADVOCATE_REVIEW', workflowInstance: { refType: 'WILL_VERSION', refId: versionId, state: 'ACTIVE' } } });
      if (task) await tx.workflowTask.update({ where: { id: task.id }, data: { status: 'REJECTED', decidedBy: userId, completedAt: new Date(), actionDetails: { note: comment } } });
      await this.workflows.cancelFor(tx, 'WILL_VERSION', versionId);
      await tx.attestation.updateMany({ where: { versionId, userId, role: 'ADVOCATE', status: 'ACCEPTED' }, data: { status: 'REVOKED' } });
      await this.notifications.notifyRoles(tx, version.estateId, ['TESTATOR'], { type: 'CHANGES_REQUESTED', category: 'WILL', priority: 'HIGH', subject: 'Your advocate requested changes', message: `Your advocate reviewed version ${version.versionNo} and requested changes.`, linkPath: '/testator/will/builder', dedupeKey: `changes:${versionId}:${version.revision}:${Date.now()}` });
      await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: 'CHANGES_REQUESTED', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { versionNo: version.versionNo } }, tx);
      return { id: versionId, status: 'DRAFT' };
    });
  }

  /** Gathers the facts the policy evaluator needs. */
  private async finalizationDecision(db: Db, versionId: string): Promise<{ decision: Decision; policyVersion: number; contentHash: string }> {
    const { version, contentHash } = await this.manifest(db, versionId);
    const policy = await this.workflows.activePolicy(version.estateId, db);
    const estate = await db.estate.findUniqueOrThrow({ where: { id: version.estateId }, select: { ownerId: true } });

    const attestations = await db.attestation.findMany({
      where: { versionId, status: 'ACCEPTED', contentHash },
      include: { user: { select: { profile: { select: { kycStatus: true } } } } },
    });
    // Attestations by since-revoked participants never count.
    const active = await db.estateMembership.findMany({ where: { estateId: version.estateId, status: 'ACTIVE' }, select: { userId: true, role: true } });
    const stillMember = (a: { userId: string; role: RoleType }) => active.some((m) => m.userId === a.userId && m.role === a.role);

    const [testatorProfile, docs, openCase] = await Promise.all([
      db.userProfile.findUnique({ where: { userId: estate.ownerId }, select: { kycStatus: true } }),
      db.document.findMany({ where: { versionId, status: { not: 'ARCHIVED' } }, select: { status: true, category: true } }),
      db.activationCase.findFirst({ where: { estateId: version.estateId, status: { notIn: ['REJECTED', 'CLOSED'] } }, select: { id: true } }),
    ]);

    const decision = evaluateFinalization(policy.rules, {
      testatorKycVerified: testatorProfile?.kycStatus === 'VERIFIED',
      testatorUserId: estate.ownerId,
      attestations: attestations.filter(stillMember).map((a) => ({ userId: a.userId, role: a.role, kycVerified: a.user.profile?.kycStatus === 'VERIFIED' })),
      legalDocumentsAvailable: docs.filter((d) => d.status === 'AVAILABLE' && d.category === 'WILL_PACKAGE').length,
      documentsNotCleared: docs.filter((d) => d.status !== 'AVAILABLE').length,
      hasContent: this.hasContent(version),
      openActivationCase: !!openCase,
    });
    return { decision, policyVersion: policy.version, contentHash };
  }

  /** The finalization checklist shown before the testator finalizes. */
  async readiness(userId: string, versionId: string) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    await this.access.require(userId, version.estateId, MANAGERS, 'view finalization readiness');
    const { decision, policyVersion } = await this.finalizationDecision(this.prisma, versionId);
    return { versionId, status: version.status, policyVersion, ready: decision.allowed && !version.sha256, requirements: decision.requirements };
  }

  /** Moves VERIFICATION_PENDING <-> READY_TO_FINALIZE as requirements change. */
  async refreshReadiness(tx: Prisma.TransactionClient, versionId: string) {
    const version = await tx.willVersion.findUnique({ where: { id: versionId }, select: { status: true, sha256: true } });
    if (!version || version.sha256 || (version.status !== 'VERIFICATION_PENDING' && version.status !== 'READY_TO_FINALIZE')) return;
    const { decision } = await this.finalizationDecision(tx, versionId);
    const next: WillStatus = decision.allowed ? 'READY_TO_FINALIZE' : 'VERIFICATION_PENDING';
    if (next !== version.status) {
      const v = await tx.willVersion.update({ where: { id: versionId }, data: { status: next } });
      await tx.will.updateMany({ where: { id: v.willId, status: { in: ['DRAFT', 'VERIFICATION_PENDING', 'READY_TO_FINALIZE'] } }, data: { status: next } });
      if (next === 'READY_TO_FINALIZE') {
        await this.notifications.notifyRoles(tx, v.estateId, ['TESTATOR'], { type: 'READY_TO_FINALIZE', category: 'WILL', priority: 'HIGH', subject: 'Your will is ready to finalize', message: `All verification requirements for version ${v.versionNo} are met.`, linkPath: '/testator/will/builder', dedupeKey: `ready:${versionId}:${v.revision}` });
      }
    }
  }

  // ───────────────────────── Finalization ─────────────────────────

  /**
   * The critical transaction. Under an estate row lock it re-evaluates the
   * policy, freezes the version, assigns the SHA-256, supersedes the previous
   * active version, and writes the audit + outbox events - all or nothing.
   * It never waits for the blockchain: the anchor is queued and reported as
   * PENDING. Step-up is enforced by the controller; idempotency here.
   */
  finalizeVersion(userId: string, versionId: string, dto: FinalizeVersionDto, idempotencyKey: string | undefined) {
    return this.idempotency.run(idempotencyKey, 'FINALIZE_VERSION', userId, { versionId }, async () => {
      const head = await this.prisma.willVersion.findUnique({ where: { id: versionId }, select: { estateId: true } });
      if (!head) throw new NotFoundException('Will version not found');
      await this.access.require(userId, head.estateId, ['TESTATOR'], 'finalize this will');

      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "Estate" WHERE "id" = ${head.estateId} FOR UPDATE`;
            const { version, contentHash, payload } = await this.manifest(tx, versionId);
            if (version.sha256) throw new ConflictException('VERSION_ALREADY_FINALIZED', 'This version is already finalized and immutable');
            if (!OPEN_DRAFT.includes(version.status)) throw new ConflictException('WORKFLOW_INVALID_STATE', `Version is ${version.status} and cannot be finalized`);

            const { decision, policyVersion } = await this.finalizationDecision(tx, versionId);
            if (!decision.allowed) {
              const failed = decision.requirements.filter((r) => !r.satisfied);
              const attestation = failed.some((r) => r.key === 'ADVOCATE' || r.key === 'WITNESSES');
              throw new UnprocessableException(attestation ? 'ATTESTATION_REQUIRED' : 'POLICY_NOT_SATISFIED', failed.map((r) => r.detail).join('; '), { requirements: decision.requirements, policyVersion });
            }

            const sha256 = this.crypto.hashCanonical(payload);
            const now = new Date();

            const previous = await tx.willVersion.findFirst({ where: { estateId: version.estateId, status: 'ACTIVE' }, select: { id: true, versionNo: true } });
            if (previous) await tx.willVersion.update({ where: { id: previous.id }, data: { status: 'SUPERSEDED' } });

            // FINALIZED and ACTIVE happen in the same instant: the version is
            // frozen (sha256 set) and becomes the estate's single active version.
            await tx.willVersion.update({ where: { id: versionId }, data: { status: 'ACTIVE', contentHash, sha256, finalizedAt: now, finalizedBy: userId } });
            await tx.will.update({ where: { id: version.willId }, data: { status: 'ACTIVE' } });
            await tx.blockchainAnchor.create({ data: { estateId: version.estateId, versionId, anchorType: VERSION_ANCHOR, status: 'PENDING', documentHash: sha256, versionRef: `v${version.versionNo}` } });
            await this.outbox.add(tx, 'WILL_VERSION', versionId, 'FINALIZED', { estateId: version.estateId, versionNo: version.versionNo });

            // Completing step-up to finalize is itself evidence of an active testator.
            const policy = await this.workflows.activePolicy(version.estateId, tx);
            await tx.proofOfLifeCycle.updateMany({
              where: { estateId: version.estateId },
              data: { status: 'ACTIVE', lastConfirmedAt: now, nextCheckAt: new Date(now.getTime() + policy.rules.proofOfLifeDays * DAY), missedChecksCount: 0, lastReminderAt: null, intervalDays: policy.rules.proofOfLifeDays },
            });

            await this.notifications.notifyRoles(tx, version.estateId, ['TESTATOR', 'ADVOCATE', 'EXECUTOR'], { type: 'VERSION_FINALIZED', category: 'WILL', subject: 'A will version was finalized', message: `Version ${version.versionNo} has been finalized and is now the active will.`, dedupeKey: `finalized:${versionId}` });

            if (previous) {
              await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: 'VERSION_SUPERSEDED', resourceType: 'WILL_VERSION', resourceId: previous.id, metadata: { versionNo: previous.versionNo, supersededBy: version.versionNo } }, tx);
            }
            await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: 'POLICY_EVALUATED', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { decision: 'ALLOW', gate: 'FINALIZATION', policyVersion, requirements: decision.requirements.map((r) => r.key) } }, tx);
            await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: 'VERSION_FINALIZED', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { versionNo: version.versionNo, sha256, policyVersion, confirmation: dto.confirmationStatement.slice(0, 200) } }, tx);

            return { versionId, versionNo: version.versionNo, status: 'ACTIVE', sha256, finalizedAt: now, blockchainAnchorStatus: 'PENDING', correlationId: currentContext()?.correlationId ?? null };
          },
          { timeout: 20_000 },
        );
      } catch (err: any) {
        if (isUniqueViolation(err)) throw new ConflictException('ACTIVE_VERSION_EXISTS', 'Another version became active at the same time');
        if (err instanceof UnprocessableException) {
          await this.audit.log({ actorId: userId, estateId: head.estateId, eventType: 'POLICY_EVALUATED', resourceType: 'WILL_VERSION', resourceId: versionId, metadata: { decision: 'DENY', gate: 'FINALIZATION', code: err.code } });
        }
        throw err;
      }
    });
  }

  /** Recomputes the finalization hash from stored rows and compares. */
  async verifyIntegrity(userId: string, versionId: string) {
    const head = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!head) throw new NotFoundException('Will version not found');
    await this.assertCanView(userId, head);
    if (!head.sha256) throw new ConflictException('WORKFLOW_INVALID_STATE', 'Only finalized versions have an integrity hash');
    const { payload } = await this.manifest(this.prisma, versionId);
    const actual = this.crypto.hashCanonical(payload);
    const verified = actual === head.sha256;
    if (!verified) await this.audit.security('CRITICAL', 'VERSION_INTEGRITY_FAILED', `Recomputed hash of version ${versionId} differs from the recorded hash`);
    return { versionId, verified, recordedSha256: head.sha256, actualSha256: actual };
  }

  async getBlockchainProof(userId: string, versionId: string) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    await this.assertCanView(userId, version);
    return this.blockchain.getVersionProof(versionId);
  }

  async verifyBlockchainProof(userId: string, versionId: string) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    await this.assertCanView(userId, version);
    return this.blockchain.verifyVersionOnChain(versionId);
  }
}
