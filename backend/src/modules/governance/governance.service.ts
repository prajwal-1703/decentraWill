import { Injectable } from '@nestjs/common';
import { Prisma, Proposal, ProposalStatus, RoleType, VoteChoice } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService, Db } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { IdempotencyService } from '../../common/idempotency.service';
import { OutboxService } from '../../jobs/outbox.service';
import { NotificationService } from '../notifications/notification.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { evaluateProposal } from '../workflows/policy';
import { ConflictException, ForbiddenException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { AuthUser } from '../../common/decorators';
import { assertStepUp } from '../../common/guards';
import { CreateProposalDto } from './governance.dto';

const DAY = 24 * 60 * 60 * 1000;

export interface OpenProposalInput {
  estateId: string;
  type: 'ACTIVATION_APPROVAL' | 'ASSET_TRANSFER' | 'GENERAL';
  ref?: { type: string; id: string };
  title: string;
  description: string;
  createdBy: string;
  highImpact: boolean;
}

/**
 * DAO-inspired but closed governance: only explicitly authorised, ACTIVE
 * estate participants vote, under the policy snapshot taken when the proposal
 * opened. A passed vote is a workflow authorisation - never a legal ruling,
 * and it cannot skip any other gate (grace period, evidence, step-up).
 */
@Injectable()
export class GovernanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationService,
    private readonly workflows: WorkflowsService,
  ) {}

  /** Opens a proposal inside the caller's transaction, snapshotting the policy. */
  async open(tx: Prisma.TransactionClient, input: OpenProposalInput): Promise<Proposal> {
    const policy = await this.workflows.activePolicy(input.estateId, tx);
    const { approval } = policy.rules;
    const proposal = await tx.proposal.create({
      data: {
        estateId: input.estateId,
        type: input.type,
        refType: input.ref?.type,
        refId: input.ref?.id,
        title: input.title,
        description: input.description,
        policyVersion: policy.version,
        eligibleRoles: approval.eligibleRoles,
        quorum: approval.quorum,
        threshold: approval.threshold,
        highImpact: input.highImpact,
        createdBy: input.createdBy,
        expiresAt: new Date(Date.now() + approval.votingWindowDays * DAY),
      },
    });
    await this.notifications.notifyRoles(tx, input.estateId, approval.eligibleRoles, { type: 'GOVERNANCE_PROPOSAL', category: 'GOVERNANCE', priority: input.highImpact ? 'HIGH' : 'NORMAL', subject: 'A proposal is open for your vote', message: 'An estate governance proposal is awaiting your vote.', linkPath: '/governance', dedupeKey: `proposal:${proposal.id}` });
    await this.audit.log({ actorId: input.createdBy, estateId: input.estateId, eventType: 'PROPOSAL_CREATED', resourceType: 'PROPOSAL', resourceId: proposal.id, metadata: { type: input.type, quorum: approval.quorum, threshold: approval.threshold, policyVersion: policy.version, ref: input.ref ?? null } }, tx);
    return proposal;
  }

  /** Free-form proposals. Activation and transfer proposals are opened by their workflows only. */
  async create(userId: string, estateId: string, dto: CreateProposalDto) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'create a proposal');
    return this.prisma.$transaction((tx) => this.open(tx, { estateId, type: 'GENERAL', title: dto.title, description: dto.description, createdBy: userId, highImpact: false }));
  }

  private async eligibleVoterCount(db: Db, estateId: string, eligibleRoles: RoleType[]): Promise<number> {
    const rows = await db.estateMembership.findMany({ where: { estateId, status: 'ACTIVE', role: { in: eligibleRoles } }, select: { userId: true }, distinct: ['userId'] });
    return rows.length;
  }

  /**
   * One vote per participant per proposal, enforced by UNIQUE(proposal_id,
   * voter_id) and tallied under a row lock, so concurrent votes neither
   * duplicate nor miscount. High-impact proposals require step-up.
   */
  castVote(user: AuthUser, proposalId: string, choice: VoteChoice, idempotencyKey: string | undefined) {
    return this.idempotency.run(idempotencyKey, 'CAST_VOTE', user.id, { proposalId, choice }, async () => {
      const head = await this.prisma.proposal.findUnique({ where: { id: proposalId } });
      if (!head) throw new NotFoundException('Proposal not found');

      const roles = await this.access.roles(user.id, head.estateId);
      const voterRole = (head.eligibleRoles as RoleType[]).find((r) => roles.includes(r));
      if (!voterRole) {
        await this.audit.security('MEDIUM', 'INVALID_VOTE', 'Vote attempt by a non-eligible or revoked participant', { userId: user.id, metadata: { proposalId } });
        throw new ForbiddenException('VOTE_NOT_ELIGIBLE', 'You are not eligible to vote on this proposal');
      }
      if (head.highImpact) assertStepUp(user);

      try {
        return await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Proposal" WHERE "id" = ${proposalId} FOR UPDATE`;
          const proposal = await tx.proposal.findUniqueOrThrow({ where: { id: proposalId } });
          if (proposal.status !== 'OPEN') throw new ConflictException('PROPOSAL_CLOSED', `Voting is closed: the proposal is ${proposal.status.toLowerCase()}`);
          if (proposal.expiresAt <= new Date()) throw new ConflictException('PROPOSAL_EXPIRED', 'The voting window has ended');

          const vote = await tx.vote.create({ data: { proposalId, voterId: user.id, voterRole, choice, stepUp: user.stepUp } });
          const tallied = await tx.proposal.update({
            where: { id: proposalId },
            data: { votesFor: { increment: choice === 'FOR' ? 1 : 0 }, votesAgainst: { increment: choice === 'AGAINST' ? 1 : 0 }, votesAbstain: { increment: choice === 'ABSTAIN' ? 1 : 0 } },
          });
          const outcome = evaluateProposal(tallied, { ...tallied, eligibleVoters: await this.eligibleVoterCount(tx, tallied.estateId, tallied.eligibleRoles as RoleType[]) });
          if (outcome !== 'OPEN') await this.resolve(tx, tallied, outcome);

          await this.audit.log({ actorId: user.id, estateId: proposal.estateId, eventType: 'VOTE_CAST', resourceType: 'PROPOSAL', resourceId: proposalId, metadata: { choice, voterRole, stepUp: user.stepUp, policyVersion: proposal.policyVersion, outcome } }, tx);
          return { voteId: vote.id, proposalId, choice, proposalStatus: outcome, votesFor: tallied.votesFor, votesAgainst: tallied.votesAgainst, votesAbstain: tallied.votesAbstain };
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictException('VOTE_ALREADY_CAST', 'You have already voted on this proposal');
        throw err;
      }
    });
  }

  /**
   * Closes a proposal and performs its workflow transition. The linked
   * object only moves if it is still in the state the proposal was opened for.
   */
  private async resolve(tx: Prisma.TransactionClient, proposal: Proposal, status: Extract<ProposalStatus, 'PASSED' | 'REJECTED' | 'EXPIRED'>) {
    const passed = status === 'PASSED';
    const resolution = `${status}: ${proposal.votesFor} for, ${proposal.votesAgainst} against, ${proposal.votesAbstain} abstain (quorum ${proposal.quorum}, threshold ${proposal.threshold})`;
    await tx.proposal.update({ where: { id: proposal.id }, data: { status, resolvedAt: new Date(), resolution } });

    if (proposal.type === 'ACTIVATION_APPROVAL' && proposal.refId) {
      const moved = await tx.activationCase.updateMany({
        where: { id: proposal.refId, status: 'APPROVAL_PENDING' },
        data: passed ? { status: 'APPROVED', approvedAt: new Date() } : { status: 'REJECTED', rejectionReason: `Governance approval ${status.toLowerCase()}`, closedAt: new Date() },
      });
      if (moved.count === 1 && !passed) await tx.will.updateMany({ where: { estateId: proposal.estateId, status: 'APPROVAL_PENDING' }, data: { status: 'ACTIVE' } });
      if (moved.count === 1) {
        await this.notifications.notifyRoles(tx, proposal.estateId, ['EXECUTOR', 'ADVOCATE'], { type: 'ACTIVATION_DECISION', category: 'INHERITANCE', priority: 'HIGH', subject: passed ? 'Activation approved by governance' : 'Activation was not approved', message: passed ? 'The activation case was approved. The executor can now start controlled release.' : 'The activation case did not receive governance approval.', linkPath: '/executor/activation', dedupeKey: `activation-decision:${proposal.id}` });
      }
    } else if (proposal.type === 'ASSET_TRANSFER' && proposal.refId) {
      await tx.transferCase.updateMany({
        where: { id: proposal.refId, status: 'AUTHORIZATION_PENDING' },
        data: passed ? { status: 'READY', approvedAt: new Date(), approvedBy: 'GOVERNANCE', proposalId: proposal.id } : { status: 'BLOCKED', failureReason: `Governance authorisation ${status.toLowerCase()}`, proposalId: proposal.id },
      });
    }

    if (status !== 'EXPIRED') {
      const resolutionHash = this.crypto.hashCanonical({ proposalId: proposal.id, status, votesFor: proposal.votesFor, votesAgainst: proposal.votesAgainst, votesAbstain: proposal.votesAbstain, policyVersion: proposal.policyVersion });
      await this.outbox.add(tx, 'PROPOSAL', proposal.id, 'RESOLVED', { resolutionHash });
    }
    await this.audit.log({ estateId: proposal.estateId, eventType: 'PROPOSAL_RESOLVED', resourceType: 'PROPOSAL', resourceId: proposal.id, metadata: { status, resolution, type: proposal.type } }, tx);
  }

  /** Deadline sweep (governance-deadline queue). */
  async expireProposals(now = new Date()): Promise<number> {
    const due = await this.prisma.proposal.findMany({ where: { status: 'OPEN', expiresAt: { lte: now } }, select: { id: true }, take: 100 });
    let expired = 0;
    for (const { id } of due) {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Proposal" WHERE "id" = ${id} FOR UPDATE`;
        const proposal = await tx.proposal.findUniqueOrThrow({ where: { id } });
        if (proposal.status !== 'OPEN') return;
        await this.resolve(tx, proposal, 'EXPIRED');
        expired += 1;
      });
    }
    return expired;
  }

  private async view(userId: string, proposal: Proposal) {
    const roles = await this.access.roles(userId, proposal.estateId);
    const eligibleRoles = proposal.eligibleRoles as RoleType[];
    const voterRole = eligibleRoles.find((r) => roles.includes(r));
    if (!voterRole && !roles.some((r) => [...MANAGERS, 'EXECUTOR'].includes(r))) {
      await this.access.denied(userId, proposal.estateId, 'view a proposal');
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'You are not authorised to view this proposal');
    }
    return { roles, voterRole };
  }

  private async toDto(userId: string, proposal: Proposal, voterRole: RoleType | undefined, manager: boolean) {
    const votes = await this.prisma.vote.findMany({ where: { proposalId: proposal.id }, orderBy: { castAt: 'asc' }, include: { voter: { select: { id: true, profile: { select: { fullName: true } } } } } });
    const mine = votes.find((v) => v.voterId === userId);
    const open = proposal.status === 'OPEN' && proposal.expiresAt > new Date();
    return {
      id: proposal.id,
      estateId: proposal.estateId,
      type: proposal.type,
      ref: proposal.refType ? { type: proposal.refType, id: proposal.refId } : null,
      title: proposal.title,
      description: proposal.description,
      status: proposal.status === 'OPEN' && !open ? 'EXPIRED' : proposal.status,
      highImpact: proposal.highImpact,
      policyVersion: proposal.policyVersion,
      eligibleRoles: proposal.eligibleRoles,
      eligibleVoters: await this.eligibleVoterCount(this.prisma, proposal.estateId, proposal.eligibleRoles as RoleType[]),
      quorum: proposal.quorum,
      threshold: proposal.threshold,
      votesFor: proposal.votesFor,
      votesAgainst: proposal.votesAgainst,
      votesAbstain: proposal.votesAbstain,
      resolution: proposal.resolution,
      createdAt: proposal.createdAt,
      expiresAt: proposal.expiresAt,
      resolvedAt: proposal.resolvedAt,
      myVote: mine ? { choice: mine.choice, castAt: mine.castAt } : null,
      // The vote action is offered only to participants who may actually use it.
      canVote: open && !!voterRole && !mine,
      requiresStepUp: proposal.highImpact,
      votes: manager ? votes.map((v) => ({ voter: { id: v.voter.id, fullName: v.voter.profile?.fullName ?? null }, role: v.voterRole, choice: v.choice, castAt: v.castAt })) : undefined,
    };
  }

  async get(userId: string, proposalId: string) {
    const proposal = await this.prisma.proposal.findUnique({ where: { id: proposalId } });
    if (!proposal) throw new NotFoundException('Proposal not found');
    const { roles, voterRole } = await this.view(userId, proposal);
    return this.toDto(userId, proposal, voterRole, roles.some((r) => MANAGERS.includes(r)));
  }

  async list(userId: string, estateId: string) {
    const roles = await this.access.require(userId, estateId, undefined, 'view estate proposals');
    const privileged = roles.some((r) => [...MANAGERS, 'EXECUTOR'].includes(r));
    const proposals = await this.prisma.proposal.findMany({ where: { estateId }, orderBy: { createdAt: 'desc' }, take: 50 });
    const visible = proposals.filter((p) => privileged || (p.eligibleRoles as RoleType[]).some((r) => roles.includes(r)));
    return Promise.all(visible.map((p) => this.toDto(userId, p, (p.eligibleRoles as RoleType[]).find((r) => roles.includes(r)), roles.some((r) => MANAGERS.includes(r)))));
  }

  /** Withdraw a free-form proposal before it resolves. */
  async cancel(userId: string, proposalId: string) {
    const proposal = await this.prisma.proposal.findUnique({ where: { id: proposalId } });
    if (!proposal) throw new NotFoundException('Proposal not found');
    const roles = await this.access.require(userId, proposal.estateId, undefined, 'cancel this proposal');
    if (proposal.type !== 'GENERAL' || (proposal.createdBy !== userId && !roles.includes('TESTATOR'))) {
      throw new ForbiddenException('ACCESS_DENIED', 'Only the author or the testator can cancel a general proposal');
    }
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.proposal.updateMany({ where: { id: proposalId, status: 'OPEN' }, data: { status: 'CANCELLED', resolvedAt: new Date() } });
      if (res.count === 0) throw new ConflictException('PROPOSAL_CLOSED', 'Only open proposals can be cancelled');
      await this.audit.log({ actorId: userId, estateId: proposal.estateId, eventType: 'PROPOSAL_CANCELLED', resourceType: 'PROPOSAL', resourceId: proposalId }, tx);
      return { id: proposalId, status: 'CANCELLED' };
    });
  }

  backlog() {
    return this.prisma.proposal.count({ where: { status: 'OPEN' } });
  }
}
