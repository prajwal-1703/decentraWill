import { Injectable } from '@nestjs/common';
import { ActivationCase, ActivationStatus, Prisma, WillStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { IdempotencyService } from '../../common/idempotency.service';
import { NotificationService } from '../notifications/notification.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { GovernanceService } from '../governance/governance.service';
import { AssetsService } from '../assets/assets.service';
import { evaluateRelease } from '../workflows/policy';
import { ConflictException, ForbiddenException, NotFoundException, UnprocessableException, isUniqueViolation } from '../../common/exceptions';
import { CreateActivationCaseDto, ResolveChallengeDto, VerifyActivationDto } from './inheritance.dto';

const DAY = 24 * 60 * 60 * 1000;
const OPEN: ActivationStatus[] = ['SUBMITTED', 'EVIDENCE_PENDING', 'VERIFICATION', 'CHALLENGED', 'GRACE', 'APPROVAL_PENDING', 'APPROVED', 'RELEASED'];

/**
 * Activation and inheritance execution as an explicit state machine:
 *
 *   EVIDENCE_PENDING -> VERIFICATION -> GRACE <-> CHALLENGED
 *        -> APPROVAL_PENDING -> APPROVED -> RELEASED -> CLOSED
 *   (any pre-release state) -> REJECTED
 *
 * Every transition is a named method that validates actor, role, current
 * state, evidence, timers and policy. There is no generic "set status".
 * Nothing here decides that anyone has died: people submit evidence, an
 * advocate verifies it, the testator can stop it, participants vote, and the
 * legal process stays outside the software.
 */
@Injectable()
export class InheritanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly idempotency: IdempotencyService,
    private readonly notifications: NotificationService,
    private readonly workflows: WorkflowsService,
    private readonly governance: GovernanceService,
    private readonly assets: AssetsService,
  ) {}

  private async load(caseId: string) {
    const activation = await this.prisma.activationCase.findUnique({ where: { id: caseId } });
    if (!activation) throw new NotFoundException('Activation case not found');
    return activation;
  }

  /** Guarded transition of the case plus the mirrored will lifecycle status. */
  private async move(tx: Prisma.TransactionClient, activation: ActivationCase, from: ActivationStatus[], data: Prisma.ActivationCaseUncheckedUpdateManyInput, willStatus?: WillStatus) {
    const res = await tx.activationCase.updateMany({ where: { id: activation.id, status: { in: from } }, data });
    if (res.count === 0) {
      throw new ConflictException('WORKFLOW_INVALID_STATE', `This action is not available: the activation case is no longer ${from.join(' / ').toLowerCase().replace(/_/g, ' ')}`);
    }
    if (willStatus) await tx.will.update({ where: { estateId: activation.estateId }, data: { status: willStatus } });
  }

  // ───────────────────────── submitActivation ─────────────────────────

  /**
   * Opens an activation case. Requires an authorised trigger role (policy),
   * an ACTIVE will and an Idempotency-Key. The partial unique index allows a
   * single open case per estate, so two simultaneous submissions yield one.
   */
  submit(userId: string, dto: CreateActivationCaseDto, idempotencyKey: string | undefined) {
    return this.idempotency.run(idempotencyKey, 'SUBMIT_ACTIVATION', userId, dto, async () => {
      const { rules } = await this.workflows.activePolicy(dto.estateId);
      const roles = await this.access.roles(userId, dto.estateId);
      const triggerRole = rules.activationTriggerRoles.find((r) => roles.includes(r));
      if (!triggerRole) {
        await this.access.denied(userId, dto.estateId, 'submit an activation request');
        throw new ForbiddenException('ACTIVATION_NOT_AUTHORIZED', 'The estate policy does not authorise you to request activation');
      }
      // The person a will is about can never trigger its activation.
      if (roles.includes('TESTATOR')) throw new ForbiddenException('ACTIVATION_NOT_AUTHORIZED', 'The testator cannot request activation of their own will');

      try {
        return await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Estate" WHERE "id" = ${dto.estateId} FOR UPDATE`;
          const version = await tx.willVersion.findFirst({ where: { estateId: dto.estateId, status: 'ACTIVE' }, select: { id: true } });
          const will = await tx.will.findUnique({ where: { estateId: dto.estateId } });
          if (!version || will?.status !== 'ACTIVE') {
            throw new UnprocessableException('ACTIVATION_NOT_AUTHORIZED', 'Activation requires an active, finalized will and no activation already in progress');
          }
          const created = await tx.activationCase.create({
            data: { estateId: dto.estateId, willVersionId: version.id, requesterId: userId, triggerSource: dto.triggerSource ?? triggerRole, reason: dto.reason, status: 'EVIDENCE_PENDING' },
          });
          await tx.will.update({ where: { id: will.id }, data: { status: 'ACTIVATION_PENDING' } });
          const estate = await tx.estate.findUniqueOrThrow({ where: { id: dto.estateId }, select: { ownerId: true } });
          // The testator is told immediately and can stop a mistaken or malicious request.
          await this.notifications.notify(tx, { userId: estate.ownerId, estateId: dto.estateId, type: 'ACTIVATION_REQUESTED', category: 'INHERITANCE', priority: 'CRITICAL', subject: 'An activation request was submitted for your estate', message: 'A participant requested activation of your will. If this is a mistake, sign in and challenge it immediately.', linkPath: '/testator/dashboard', dedupeKey: `activation-requested:${created.id}` });
          await this.notifications.notifyRoles(tx, dto.estateId, ['ADVOCATE', 'EXECUTOR'], { type: 'ACTIVATION_REQUESTED', category: 'INHERITANCE', priority: 'HIGH', subject: 'An activation request was submitted', message: 'An activation case was opened and is awaiting evidence.', linkPath: '/executor/activation', dedupeKey: `activation-requested:${created.id}` }, userId);
          await this.audit.log({ actorId: userId, estateId: dto.estateId, eventType: 'ACTIVATION_REQUESTED', resourceType: 'ACTIVATION_CASE', resourceId: created.id, metadata: { triggerSource: created.triggerSource, willVersionId: version.id } }, tx);
          return this.dto(created);
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictException('ACTIVATION_IN_PROGRESS', 'An activation case is already open for this estate');
        throw err;
      }
    });
  }

  // ───────────────────────── Evidence & verification ─────────────────────────

  /** EVIDENCE_PENDING -> VERIFICATION once the policy's evidence requirement is met. */
  async submitEvidence(userId: string, caseId: string) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, ['EXECUTOR', 'ADVOCATE'], 'submit activation evidence');
    const { rules } = await this.workflows.activePolicy(activation.estateId);
    const docs = await this.prisma.document.findMany({ where: { activationCaseId: caseId, status: { not: 'ARCHIVED' } }, select: { status: true } });
    const available = docs.filter((d) => d.status === 'AVAILABLE').length;
    if (docs.some((d) => d.status === 'SCANNING')) throw new UnprocessableException('POLICY_NOT_SATISFIED', 'Evidence is still being scanned. Try again shortly.');
    if (available < rules.minActivationEvidence) {
      throw new UnprocessableException('POLICY_NOT_SATISFIED', `Activation evidence required: ${available} of ${rules.minActivationEvidence} document(s) provided`);
    }
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, activation, ['EVIDENCE_PENDING', 'SUBMITTED'], { status: 'VERIFICATION' }, 'VERIFICATION_WINDOW');
      await tx.verificationCase.create({ data: { estateId: activation.estateId, type: 'ACTIVATION_EVIDENCE', status: 'OPEN', openedBy: userId, activationCaseId: caseId, notes: `${available} evidence document(s) submitted for verification` } });
      await this.notifications.notifyRoles(tx, activation.estateId, ['ADVOCATE'], { type: 'ACTIVATION_EVIDENCE', category: 'INHERITANCE', priority: 'HIGH', subject: 'Activation evidence awaits verification', message: 'Evidence was submitted for an activation case and needs your verification.', linkPath: '/advocate/verification', dedupeKey: `activation-evidence:${caseId}` }, userId);
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'ACTIVATION_EVIDENCE_SUBMITTED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { documents: available } }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /**
   * An advocate (never the requester) verifies or rejects the evidence.
   * Verified -> openGracePeriod: GRACE with the policy's grace/challenge window.
   */
  async verifyEvidence(userId: string, caseId: string, dto: VerifyActivationDto) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, ['ADVOCATE'], 'verify activation evidence');
    if (activation.requesterId === userId) throw new ForbiddenException('ACTIVATION_NOT_AUTHORIZED', 'Evidence must be verified by someone other than the person who requested activation');
    const { rules } = await this.workflows.activePolicy(activation.estateId);
    const now = new Date();
    const ends = new Date(now.getTime() + rules.gracePeriodDays * DAY);

    return this.prisma.$transaction(async (tx) => {
      if (dto.approved) {
        await this.move(tx, activation, ['VERIFICATION'], { status: 'GRACE', verifiedBy: userId, verifiedAt: now, gracePeriodEndsAt: ends, challengeWindowEndsAt: ends }, 'GRACE_PERIOD');
      } else {
        await this.move(tx, activation, ['VERIFICATION'], { status: 'REJECTED', verifiedBy: userId, verifiedAt: now, rejectionReason: 'Evidence was not verified', closedAt: now }, 'ACTIVE');
      }
      await tx.verificationCase.updateMany({ where: { activationCaseId: caseId, type: 'ACTIVATION_EVIDENCE', status: 'OPEN' }, data: { status: dto.approved ? 'VERIFIED' : 'REJECTED', resolvedBy: userId, resolvedAt: now, notes: dto.notes } });
      const estate = await tx.estate.findUniqueOrThrow({ where: { id: activation.estateId }, select: { ownerId: true } });
      if (dto.approved) {
        await this.notifications.notify(tx, { userId: estate.ownerId, estateId: activation.estateId, type: 'CHALLENGE_WINDOW', category: 'INHERITANCE', priority: 'CRITICAL', subject: 'Grace period started for an activation of your estate', message: 'Activation evidence was verified and a grace period has started. If you are able to, sign in to challenge it.', linkPath: '/testator/dashboard', dedupeKey: `grace:${caseId}` });
      }
      await this.notifications.notifyRoles(tx, activation.estateId, ['EXECUTOR', 'ADVOCATE'], { type: 'ACTIVATION_VERIFICATION', category: 'INHERITANCE', priority: 'HIGH', subject: dto.approved ? 'Activation evidence verified: grace period started' : 'Activation evidence was rejected', message: dto.approved ? 'The grace and challenge window is now running.' : 'The activation case was closed because its evidence was not verified.', linkPath: '/executor/activation', dedupeKey: `activation-verified:${caseId}` }, userId);
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: dto.approved ? 'GRACE_PERIOD_OPENED' : 'ACTIVATION_REJECTED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: dto.approved ? { gracePeriodEndsAt: ends, gracePeriodDays: rules.gracePeriodDays } : { stage: 'EVIDENCE_VERIFICATION' } }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  // ───────────────────────── Challenge ─────────────────────────

  /**
   * Any time before release the testator can stop the case outright: an
   * authenticated testator disputing their own activation is conclusive.
   * An advocate or executor can raise a challenge during the grace window,
   * which pauses the case until an advocate resolves it.
   */
  async challenge(userId: string, caseId: string, reason: string) {
    const activation = await this.load(caseId);
    const roles = await this.access.require(userId, activation.estateId, ['TESTATOR', 'ADVOCATE', 'EXECUTOR'], 'challenge this activation');
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      if (roles.includes('TESTATOR')) {
        await this.move(tx, activation, ['EVIDENCE_PENDING', 'SUBMITTED', 'VERIFICATION', 'GRACE', 'CHALLENGED', 'APPROVAL_PENDING', 'APPROVED'], { status: 'REJECTED', challengedBy: userId, challengedAt: now, challengeReason: reason, rejectionReason: 'Challenged by the testator', closedAt: now }, 'ACTIVE');
        if (activation.proposalId) await tx.proposal.updateMany({ where: { id: activation.proposalId, status: 'OPEN' }, data: { status: 'CANCELLED', resolvedAt: now, resolution: 'Cancelled: activation challenged by the testator' } });
        await tx.verificationCase.updateMany({ where: { activationCaseId: caseId, status: 'OPEN' }, data: { status: 'CLOSED', resolvedAt: now, resolvedBy: userId } });
        // Disputing the case is itself proof the testator is active.
        const cycle = await tx.proofOfLifeCycle.findUnique({ where: { estateId: activation.estateId } });
        if (cycle && cycle.status !== 'PAUSED') {
          await tx.proofOfLifeCycle.update({ where: { id: cycle.id }, data: { status: 'ACTIVE', lastConfirmedAt: now, nextCheckAt: new Date(now.getTime() + cycle.intervalDays * DAY), missedChecksCount: 0, lastReminderAt: null, verificationCaseId: null } });
        }
      } else {
        if (activation.challengeWindowEndsAt && activation.challengeWindowEndsAt <= now) throw new ConflictException('WORKFLOW_INVALID_STATE', 'The challenge window has closed');
        await this.move(tx, activation, ['GRACE'], { status: 'CHALLENGED', challengedBy: userId, challengedAt: now, challengeReason: reason });
      }
      await this.notifications.notifyRoles(tx, activation.estateId, ['ADVOCATE', 'EXECUTOR'], { type: 'CHALLENGE', category: 'INHERITANCE', priority: 'CRITICAL', subject: roles.includes('TESTATOR') ? 'The testator stopped the activation case' : 'An activation case was challenged', message: roles.includes('TESTATOR') ? 'The testator challenged the activation case; it has been rejected.' : 'A challenge was raised and the case is paused pending resolution.', linkPath: '/executor/activation', dedupeKey: `challenge:${caseId}:${now.getTime()}` }, userId);
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'ACTIVATION_CHALLENGED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { byTestator: roles.includes('TESTATOR') } }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** An advocate other than the challenger resolves a participant's challenge. */
  async resolveChallenge(userId: string, caseId: string, dto: ResolveChallengeDto) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, ['ADVOCATE'], 'resolve a challenge');
    if (activation.challengedBy === userId) throw new ForbiddenException('ACCESS_DENIED', 'A challenge must be resolved by someone other than the challenger');
    const { rules } = await this.workflows.activePolicy(activation.estateId);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      if (dto.upheld) {
        await this.move(tx, activation, ['CHALLENGED'], { status: 'REJECTED', rejectionReason: 'Challenge upheld', closedAt: now }, 'ACTIVE');
      } else {
        // Dismissed: the full grace period starts again.
        const ends = new Date(now.getTime() + rules.gracePeriodDays * DAY);
        await this.move(tx, activation, ['CHALLENGED'], { status: 'GRACE', gracePeriodEndsAt: ends, challengeWindowEndsAt: ends });
      }
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: dto.upheld ? 'ACTIVATION_REJECTED' : 'CHALLENGE_DISMISSED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { stage: 'CHALLENGE' } }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  // ───────────────────────── Governance approval ─────────────────────────

  /** GRACE -> APPROVAL_PENDING, only after the grace period has elapsed. */
  async openApproval(userId: string | null, caseId: string, now = new Date()) {
    const activation = await this.load(caseId);
    if (userId) await this.access.require(userId, activation.estateId, ['EXECUTOR', 'ADVOCATE'], 'open the approval vote');
    if (activation.status === 'GRACE' && activation.gracePeriodEndsAt && activation.gracePeriodEndsAt > now) {
      throw new ConflictException('GRACE_PERIOD_ACTIVE', 'The grace period is still running', { gracePeriodEndsAt: activation.gracePeriodEndsAt });
    }
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, activation, ['GRACE'], { status: 'APPROVAL_PENDING' }, 'APPROVAL_PENDING');
      const proposal = await this.governance.open(tx, { estateId: activation.estateId, type: 'ACTIVATION_APPROVAL', ref: { type: 'ACTIVATION_CASE', id: caseId }, title: 'Approve estate activation and controlled release', description: 'Verified activation evidence has passed its grace period without a successful challenge. Approval authorises the executor to begin controlled release under the active will.', createdBy: userId ?? activation.requesterId, highImpact: true });
      await tx.activationCase.update({ where: { id: caseId }, data: { proposalId: proposal.id } });
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'APPROVAL_OPENED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { proposalId: proposal.id, automatic: !userId } }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** Deadline sweep: opens the approval vote for cases whose grace period ended. */
  async advanceGracePeriods(now = new Date()): Promise<number> {
    const due = await this.prisma.activationCase.findMany({ where: { status: 'GRACE', gracePeriodEndsAt: { lte: now } }, select: { id: true }, take: 100 });
    let advanced = 0;
    for (const { id } of due) {
      try {
        await this.openApproval(null, id, now);
        advanced += 1;
      } catch (err) {
        if (!(err instanceof ConflictException)) throw err;
      }
    }
    return advanced;
  }

  // ───────────────────────── releaseResources ─────────────────────────

  /**
   * APPROVED -> RELEASED. Re-evaluates every prerequisite, then creates
   * scoped, time-limited, revocable access grants: each beneficiary receives
   * ONLY the assets allocated to them and those assets' evidence documents,
   * plus read access to the active will version. Step-up is enforced by the
   * controller.
   */
  async release(userId: string, caseId: string) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, ['EXECUTOR'], 'start controlled release');
    const { rules, version: policyVersion } = await this.workflows.activePolicy(activation.estateId);
    const [proposal, activeVersion] = await Promise.all([
      activation.proposalId ? this.prisma.proposal.findUnique({ where: { id: activation.proposalId } }) : null,
      this.prisma.willVersion.findFirst({ where: { id: activation.willVersionId, status: 'ACTIVE', sha256: { not: null } } }),
    ]);
    const decision = evaluateRelease({ activationStatus: activation.status, proposalStatus: proposal?.status ?? null, gracePeriodEndsAt: activation.gracePeriodEndsAt, now: new Date(), activeVersionAnchored: !!activeVersion });
    if (!decision.allowed) {
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'POLICY_EVALUATED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { decision: 'DENY', gate: 'CONTROLLED_RELEASE', failed: decision.requirements.filter((r) => !r.satisfied).map((r) => r.key) } });
      throw new UnprocessableException('POLICY_NOT_SATISFIED', 'Controlled release prerequisites are not met', { requirements: decision.requirements });
    }

    const expiresAt = new Date(Date.now() + rules.releaseGrantDays * DAY);
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, activation, ['APPROVED'], { status: 'RELEASED', releasedAt: new Date() }, 'CONTROLLED_RELEASE');
      await tx.estate.update({ where: { id: activation.estateId }, data: { status: 'IN_SETTLEMENT' } });
      if (proposal) await tx.proposal.updateMany({ where: { id: proposal.id, status: 'PASSED' }, data: { status: 'EXECUTED', executedAt: new Date() } });

      const allocations = await tx.assetAllocation.findMany({ where: { asset: { estateId: activation.estateId } }, include: { asset: { include: { documents: { include: { document: { select: { id: true, status: true } } } } } } } });
      const active = await tx.estateMembership.findMany({ where: { estateId: activation.estateId, role: 'BENEFICIARY', status: 'ACTIVE' }, select: { userId: true } });
      const activeIds = new Set(active.map((m) => m.userId));
      const grants: Prisma.AccessGrantCreateManyInput[] = [];
      const grant = (uid: string, resourceType: string, resourceId: string, scope: string, reason: string) =>
        grants.push({ estateId: activation.estateId, userId: uid, resourceType, resourceId, scope, reason, grantedBy: userId, activationCaseId: caseId, expiresAt });

      for (const a of allocations) {
        if (!activeIds.has(a.beneficiaryId)) continue; // revoked beneficiaries receive nothing
        grant(a.beneficiaryId, 'ASSET', a.assetId, 'READ', `Released under will allocation (policy v${policyVersion})`);
        for (const d of a.asset.documents) {
          if (d.document.status === 'AVAILABLE') grant(a.beneficiaryId, 'DOCUMENT', d.document.id, 'DOWNLOAD', `Evidence for an asset allocated to this beneficiary (policy v${policyVersion})`);
        }
      }
      for (const uid of new Set(allocations.map((a) => a.beneficiaryId).filter((id) => activeIds.has(id)))) {
        grant(uid, 'WILL_VERSION', activation.willVersionId, 'READ', `Named beneficiary of the active will (policy v${policyVersion})`);
      }
      // The partial unique index keeps one ACTIVE grant per user/resource/scope.
      const created = await tx.accessGrant.createMany({ data: grants, skipDuplicates: true });

      await this.workflows.start(tx, activation.estateId, 'INHERITANCE_EXECUTION', userId, { type: 'ACTIVATION_CASE', id: caseId });
      for (const uid of new Set(grants.map((g) => g.userId))) {
        await this.notifications.notify(tx, { userId: uid, estateId: activation.estateId, type: 'CONTROLLED_RELEASE', category: 'INHERITANCE', priority: 'HIGH', subject: 'Estate resources have been released to you', message: 'Resources allocated to you under a will have been released for a limited time.', linkPath: '/beneficiary', dedupeKey: `release:${caseId}` });
      }
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'POLICY_EVALUATED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { decision: 'ALLOW', gate: 'CONTROLLED_RELEASE', policyVersion } }, tx);
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'CONTROLLED_RELEASE', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { grants: created.count, recipients: new Set(grants.map((g) => g.userId)).size, expiresAt } }, tx);
      return { ...this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } })), grantsCreated: created.count, grantsExpireAt: expiresAt };
    });
  }

  /** RELEASED: opens a transfer case for every allocation and enters EXECUTION_COORDINATION. */
  async startExecution(userId: string, caseId: string) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, ['EXECUTOR'], 'start execution');
    if (activation.status !== 'RELEASED') throw new ConflictException('WORKFLOW_INVALID_STATE', 'Execution starts after controlled release');
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.will.updateMany({ where: { estateId: activation.estateId, status: 'CONTROLLED_RELEASE' }, data: { status: 'EXECUTION_COORDINATION' } });
      if (moved.count === 0) throw new ConflictException('WORKFLOW_INVALID_STATE', 'Execution has already been started');
      const transferCases = await this.assets.createCasesForRelease(tx, activation.estateId, userId);
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'EXECUTION_STARTED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { transferCases } }, tx);
      return { caseId, willStatus: 'EXECUTION_COORDINATION', transferCasesCreated: transferCases };
    });
  }

  /** closeExecutionCase: every transfer case and execution task must be finished. */
  async close(userId: string, caseId: string) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, ['EXECUTOR'], 'close the execution case');
    const [openTransfers, totalTransfers, openTasks, allocations] = await Promise.all([
      this.prisma.transferCase.count({ where: { estateId: activation.estateId, status: { notIn: ['COMPLETED', 'FAILED'] } } }),
      this.prisma.transferCase.count({ where: { estateId: activation.estateId, status: 'COMPLETED' } }),
      this.prisma.workflowTask.count({ where: { status: { in: ['PENDING', 'IN_PROGRESS'] }, workflowInstance: { refType: 'ACTIVATION_CASE', refId: caseId } } }),
      this.prisma.assetAllocation.count({ where: { asset: { estateId: activation.estateId } } }),
    ]);
    const problems = [
      openTransfers > 0 && `${openTransfers} transfer case(s) are still open`,
      openTasks > 0 && `${openTasks} execution task(s) are still open`,
      allocations > 0 && totalTransfers < allocations && 'not every allocation has a completed transfer case',
    ].filter(Boolean);
    if (problems.length) throw new UnprocessableException('POLICY_NOT_SATISFIED', `The execution case cannot be closed: ${problems.join('; ')}`);

    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, activation, ['RELEASED'], { status: 'CLOSED', closedAt: new Date() }, 'CLOSED');
      await this.notifications.notifyRoles(tx, activation.estateId, ['ADVOCATE', 'BENEFICIARY'], { type: 'ESTATE_CLOSED', category: 'INHERITANCE', subject: 'Estate execution has been closed', message: 'The executor closed the execution case for an estate you belong to.', dedupeKey: `closed:${caseId}` });
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'EXECUTION_CLOSED', resourceType: 'ACTIVATION_CASE', resourceId: caseId, metadata: { transfersCompleted: totalTransfers } }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  /** The requester (or an advocate) withdraws a case before it is approved. */
  async withdraw(userId: string, caseId: string, reason: string) {
    const activation = await this.load(caseId);
    const roles = await this.access.require(userId, activation.estateId, ['EXECUTOR', 'ADVOCATE'], 'withdraw this activation');
    if (activation.requesterId !== userId && !roles.includes('ADVOCATE')) throw new ForbiddenException('ACCESS_DENIED', 'Only the requester or an advocate can withdraw an activation case');
    return this.prisma.$transaction(async (tx) => {
      await this.move(tx, activation, ['EVIDENCE_PENDING', 'SUBMITTED', 'VERIFICATION', 'GRACE', 'CHALLENGED'], { status: 'REJECTED', rejectionReason: `Withdrawn: ${reason}`.slice(0, 500), closedAt: new Date() }, 'ACTIVE');
      await tx.verificationCase.updateMany({ where: { activationCaseId: caseId, status: 'OPEN' }, data: { status: 'CLOSED', resolvedAt: new Date(), resolvedBy: userId } });
      await this.audit.log({ actorId: userId, estateId: activation.estateId, eventType: 'ACTIVATION_WITHDRAWN', resourceType: 'ACTIVATION_CASE', resourceId: caseId }, tx);
      return this.dto(await tx.activationCase.findUniqueOrThrow({ where: { id: caseId } }));
    });
  }

  // ───────────────────────── Read models ─────────────────────────

  private dto(c: ActivationCase) {
    return {
      id: c.id,
      estateId: c.estateId,
      willVersionId: c.willVersionId,
      requesterId: c.requesterId,
      triggerSource: c.triggerSource,
      reason: c.reason,
      status: c.status,
      verifiedAt: c.verifiedAt,
      gracePeriodEndsAt: c.gracePeriodEndsAt,
      challengeWindowEndsAt: c.challengeWindowEndsAt,
      challengedAt: c.challengedAt,
      challengeReason: c.challengeReason,
      proposalId: c.proposalId,
      approvedAt: c.approvedAt,
      releasedAt: c.releasedAt,
      closedAt: c.closedAt,
      rejectionReason: c.rejectionReason,
      submittedAt: c.submittedAt,
    };
  }

  async list(userId: string, estateId: string) {
    const roles = await this.access.require(userId, estateId, undefined, 'view activation cases');
    const cases = await this.prisma.activationCase.findMany({ where: { estateId }, orderBy: { submittedAt: 'desc' }, take: 50 });
    if (roles.some((r) => [...MANAGERS, 'EXECUTOR'].includes(r))) return cases.map((c) => this.dto(c));
    // Beneficiaries and witnesses learn only that a case exists and its stage.
    return cases.map((c) => ({ id: c.id, estateId: c.estateId, status: c.status, submittedAt: c.submittedAt, releasedAt: c.releasedAt, closedAt: c.closedAt, restricted: true }));
  }

  async get(userId: string, caseId: string) {
    const activation = await this.load(caseId);
    await this.access.require(userId, activation.estateId, [...MANAGERS, 'EXECUTOR'], 'view this activation case');
    const [evidence, proposal, verification, grants, will] = await Promise.all([
      this.prisma.document.findMany({ where: { activationCaseId: caseId, status: { not: 'ARCHIVED' } }, orderBy: { createdAt: 'asc' }, select: { id: true, originalName: true, status: true, sha256: true, createdAt: true, uploadedBy: true } }),
      activation.proposalId ? this.prisma.proposal.findUnique({ where: { id: activation.proposalId }, select: { id: true, status: true, votesFor: true, votesAgainst: true, votesAbstain: true, quorum: true, threshold: true, expiresAt: true } }) : null,
      this.prisma.verificationCase.findMany({ where: { activationCaseId: caseId }, orderBy: { createdAt: 'asc' }, select: { id: true, type: true, status: true, notes: true, resolvedAt: true, createdAt: true } }),
      this.prisma.accessGrant.count({ where: { activationCaseId: caseId, status: 'ACTIVE', expiresAt: { gt: new Date() } } }),
      this.prisma.will.findUnique({ where: { estateId: activation.estateId }, select: { status: true } }),
    ]);
    const requester = await this.prisma.userProfile.findUnique({ where: { userId: activation.requesterId }, select: { fullName: true } });
    return {
      ...this.dto(activation),
      requesterName: requester?.fullName ?? null,
      willStatus: will?.status ?? null,
      evidence: evidence.map((d) => ({ id: d.id, fileName: d.originalName, status: d.status, sha256: d.sha256, createdAt: d.createdAt })),
      verification,
      proposal,
      activeGrants: grants,
      graceRemainingMs: activation.status === 'GRACE' && activation.gracePeriodEndsAt ? Math.max(activation.gracePeriodEndsAt.getTime() - Date.now(), 0) : null,
    };
  }

  // ───────────────────────── Access grants ─────────────────────────

  /** Grants visible to the caller: their own; managers/executor see all. */
  async listGrants(userId: string, estateId: string) {
    const roles = await this.access.require(userId, estateId, undefined, 'view access grants');
    const all = roles.some((r) => [...MANAGERS, 'EXECUTOR'].includes(r));
    const rows = await this.prisma.accessGrant.findMany({ where: { estateId, ...(all ? {} : { userId }) }, orderBy: { createdAt: 'desc' }, take: 200, include: { user: { select: { profile: { select: { fullName: true } } } } } });
    const now = new Date();
    return rows.map((g) => ({ id: g.id, userId: g.userId, recipientName: g.user.profile?.fullName ?? null, resourceType: g.resourceType, resourceId: g.resourceId, scope: g.scope, status: g.status === 'ACTIVE' && g.expiresAt <= now ? 'EXPIRED' : g.status, reason: g.reason, grantedBy: g.grantedBy, createdAt: g.createdAt, expiresAt: g.expiresAt, revokedAt: g.revokedAt }));
  }

  async revokeGrant(userId: string, grantId: string) {
    const grant = await this.prisma.accessGrant.findUnique({ where: { id: grantId } });
    if (!grant) throw new NotFoundException('Access grant not found');
    await this.access.require(userId, grant.estateId, ['EXECUTOR', 'ADVOCATE'], 'revoke access grants');
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.accessGrant.updateMany({ where: { id: grantId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokedAt: new Date() } });
      if (res.count === 0) throw new ConflictException('WORKFLOW_INVALID_STATE', 'This grant is no longer active');
      await this.audit.log({ actorId: userId, estateId: grant.estateId, eventType: 'ACCESS_GRANT_REVOKED', resourceType: 'ACCESS_GRANT', resourceId: grantId, metadata: { resourceType: grant.resourceType, recipient: grant.userId } }, tx);
      return { id: grantId, status: 'REVOKED' };
    });
  }

  /** Expiry sweep (access-expiry queue). Authorisation already ignores expired grants; this keeps status truthful. */
  async expireGrants(now = new Date()): Promise<number> {
    const res = await this.prisma.accessGrant.updateMany({ where: { status: 'ACTIVE', expiresAt: { lte: now } }, data: { status: 'EXPIRED' } });
    return res.count;
  }

  /** Open verification cases (proof-of-life inquiries, activation evidence). */
  async listVerificationCases(userId: string, estateId: string) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'view verification cases');
    return this.prisma.verificationCase.findMany({ where: { estateId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }
}
