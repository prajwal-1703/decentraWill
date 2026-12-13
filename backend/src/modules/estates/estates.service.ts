import { Injectable } from '@nestjs/common';
import { Prisma, RoleType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { NotificationService } from '../notifications/notification.service';
import { ConflictException, DomainException, ForbiddenException, NotFoundException, isUniqueViolation } from '../../common/exceptions';
import { config } from '../../config/configuration';
import { DEFAULT_POLICY } from '../workflows/policy';
import { CreateEstateDto, InviteParticipantDto, UpdateEstateDto } from './estates.dto';

const HOUR = 60 * 60 * 1000;

/**
 * Role pairs one person may not hold in the same estate. A witness must be
 * independent of the testator, the advocate and anyone who stands to benefit.
 */
const INCOMPATIBLE: Partial<Record<RoleType, RoleType[]>> = {
  WITNESS: ['TESTATOR', 'ADVOCATE', 'BENEFICIARY'],
  ADVOCATE: ['WITNESS'],
  BENEFICIARY: ['WITNESS'],
};

@Injectable()
export class EstatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly notifications: NotificationService,
  ) {}

  async createEstate(userId: string, dto: CreateEstateDto) {
    return this.prisma.$transaction(async (tx) => {
      const estate = await tx.estate.create({ data: { name: dto.name.trim(), description: dto.description, ownerId: userId } });
      await tx.estateMembership.create({ data: { estateId: estate.id, userId, role: 'TESTATOR' } });
      await tx.workflowPolicy.create({ data: { estateId: estate.id, version: 1, rules: DEFAULT_POLICY as unknown as Prisma.InputJsonValue, createdBy: userId } });
      // Proof-of-life stays PAUSED until a will version becomes active.
      await tx.proofOfLifeCycle.create({
        data: { estateId: estate.id, testatorId: userId, intervalDays: DEFAULT_POLICY.proofOfLifeDays, nextCheckAt: new Date(Date.now() + DEFAULT_POLICY.proofOfLifeDays * 24 * HOUR) },
      });
      await this.audit.log({ actorId: userId, estateId: estate.id, eventType: 'ESTATE_CREATED', resourceType: 'ESTATE', resourceId: estate.id }, tx);
      return estate;
    });
  }

  /** Estates the caller belongs to, with their roles in each. No private estate data. */
  async listUserEstates(userId: string) {
    const memberships = await this.prisma.estateMembership.findMany({
      where: { userId, status: 'ACTIVE' },
      include: { estate: { include: { wills: { select: { id: true, title: true, status: true } } } } },
      orderBy: { joinedAt: 'asc' },
    });
    const byEstate = new Map<string, any>();
    for (const m of memberships) {
      const entry = byEstate.get(m.estateId) ?? {
        id: m.estate.id,
        name: m.estate.name,
        description: m.estate.description,
        status: m.estate.status,
        createdAt: m.estate.createdAt,
        isOwner: m.estate.ownerId === userId,
        will: m.estate.wills[0] ?? null,
        roles: [] as RoleType[],
      };
      entry.roles.push(m.role);
      byEstate.set(m.estateId, entry);
    }
    return [...byEstate.values()];
  }

  /**
   * Estate overview. Managers (testator, advocate) and the executor see the
   * participant list; witnesses and beneficiaries only see the estate's name,
   * status and their own roles.
   */
  async getEstate(userId: string, estateId: string) {
    const roles = await this.access.require(userId, estateId, undefined, 'view this estate');
    const estate = await this.prisma.estate.findUnique({
      where: { id: estateId },
      include: { wills: { select: { id: true, title: true, mode: true, status: true, updatedAt: true } }, proofOfLifeCycles: { select: { status: true, nextCheckAt: true, lastConfirmedAt: true } } },
    });
    if (!estate) throw new NotFoundException('Estate not found');
    const privileged = roles.some((r) => [...MANAGERS, 'EXECUTOR'].includes(r));

    const base = { id: estate.id, name: estate.name, description: estate.description, status: estate.status, createdAt: estate.createdAt, isOwner: estate.ownerId === userId, roles, will: estate.wills[0] ? { id: estate.wills[0].id, title: estate.wills[0].title, status: estate.wills[0].status } : null };
    if (!privileged) return { ...base, restricted: true };

    const [participants, counts, activeVersion] = await Promise.all([
      this.participants(estateId),
      this.prisma.estate.findUnique({ where: { id: estateId }, select: { _count: { select: { assets: true, documents: true } } } }),
      this.prisma.willVersion.findFirst({ where: { estateId, status: 'ACTIVE' }, select: { id: true, versionNo: true, sha256: true, finalizedAt: true } }),
    ]);
    return {
      ...base,
      restricted: false,
      will: estate.wills[0] ?? null,
      activeVersion,
      participants,
      counts: { assets: counts?._count.assets ?? 0, documents: counts?._count.documents ?? 0, participants: participants.length },
      proofOfLife: roles.some((r) => MANAGERS.includes(r)) ? estate.proofOfLifeCycles[0] ?? null : null,
    };
  }

  private async participants(estateId: string) {
    const rows = await this.prisma.estateMembership.findMany({
      where: { estateId },
      orderBy: { joinedAt: 'asc' },
      include: { user: { select: { id: true, email: true, profile: { select: { fullName: true, kycStatus: true } } } } },
    });
    return rows.map((m) => ({
      membershipId: m.id,
      userId: m.userId,
      email: m.user.email,
      fullName: m.user.profile?.fullName ?? null,
      kycStatus: m.user.profile?.kycStatus ?? 'NOT_STARTED',
      role: m.role,
      status: m.status,
      joinedAt: m.joinedAt,
      revokedAt: m.revokedAt,
    }));
  }

  async listParticipants(userId: string, estateId: string) {
    await this.access.require(userId, estateId, [...MANAGERS, 'EXECUTOR'], 'view estate participants');
    const [participants, invitations] = await Promise.all([
      this.participants(estateId),
      this.prisma.participantInvitation.findMany({
        where: { estateId, status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, email: true, role: true, status: true, expiresAt: true, createdAt: true },
      }),
    ]);
    return { participants, invitations: invitations.map((i) => ({ ...i, status: i.expiresAt < new Date() ? 'EXPIRED' : i.status })) };
  }

  async updateEstate(userId: string, estateId: string, dto: UpdateEstateDto) {
    await this.access.require(userId, estateId, ['TESTATOR'], 'update this estate');
    return this.prisma.$transaction(async (tx) => {
      const estate = await tx.estate.update({ where: { id: estateId }, data: { name: dto.name?.trim(), description: dto.description } });
      await this.audit.log({ actorId: userId, estateId, eventType: 'ESTATE_UPDATED', resourceType: 'ESTATE', resourceId: estateId, metadata: { fields: Object.keys(dto) } }, tx);
      return { id: estate.id, name: estate.name, description: estate.description, status: estate.status };
    });
  }

  // ───────────────────────── Invitations ─────────────────────────

  private async assertCompatible(estateId: string, role: RoleType, targetUserId: string) {
    const held = await this.access.roles(targetUserId, estateId);
    const clash = (INCOMPATIBLE[role] ?? []).find((r) => held.includes(r));
    if (clash) {
      throw new ConflictException('CONFLICT_OF_INTEREST', `A ${clash.toLowerCase()} of this estate cannot also act as its ${role.toLowerCase()}`);
    }
  }

  /**
   * The testator invites any participant role; an advocate may invite
   * witnesses. The raw token is emailed to the invitee and never stored
   * (only its SHA-256 is) or returned.
   */
  async inviteParticipant(userId: string, estateId: string, dto: InviteParticipantDto) {
    const roles = await this.access.require(userId, estateId, MANAGERS, 'invite participants');
    if (!roles.includes('TESTATOR') && dto.role !== 'WITNESS') {
      throw new ForbiddenException('ACCESS_DENIED', 'An advocate can only invite witnesses');
    }
    const estate = await this.prisma.estate.findUniqueOrThrow({ where: { id: estateId } });
    if (estate.status === 'ARCHIVED') throw new ConflictException('WORKFLOW_INVALID_STATE', 'This estate is archived');

    const target = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (target) {
      await this.assertCompatible(estateId, dto.role, target.id);
      if ((await this.access.roles(target.id, estateId)).includes(dto.role)) {
        throw new ConflictException('ALREADY_A_PARTICIPANT', 'This person already holds that role in the estate');
      }
    }

    const rawToken = this.crypto.generateSecureToken(32);
    const expiresAt = new Date(Date.now() + config.security.invitationTtlHours * HOUR);
    try {
      const invitation = await this.prisma.$transaction(async (tx) => {
        // A lapsed invitation no longer blocks a fresh one.
        await tx.participantInvitation.updateMany({ where: { estateId, email: dto.email, role: dto.role, status: 'PENDING', expiresAt: { lt: new Date() } }, data: { status: 'EXPIRED' } });
        const inv = await tx.participantInvitation.create({ data: { estateId, email: dto.email, role: dto.role, tokenHash: this.crypto.sha256(rawToken), expiresAt, invitedBy: userId } });
        if (target) {
          await this.notifications.notify(tx, { userId: target.id, estateId, type: 'INVITATION', category: dto.role === 'WITNESS' ? 'WITNESS' : 'SYSTEM', priority: 'HIGH', subject: 'You have been invited to an estate', message: `You have been invited to act as ${dto.role.toLowerCase()} for an estate on DecentraWill.`, linkPath: '/invitations', dedupeKey: `invitation:${inv.id}` });
        }
        await this.audit.log({ actorId: userId, estateId, eventType: 'PARTICIPANT_INVITED', resourceType: 'INVITATION', resourceId: inv.id, metadata: { role: dto.role } }, tx);
        return inv;
      });
      this.notifications.sendSecret(dto.email, 'You have been invited to a DecentraWill estate', `You have been invited to act as ${dto.role.toLowerCase()}.\nAccept the invitation after signing in:\n${config.webUrl}/invitations?token=${rawToken}\n\nThis single-use link expires in ${config.security.invitationTtlHours} hours.`);
      return { invitationId: invitation.id, email: invitation.email, role: invitation.role, status: invitation.status, expiresAt: invitation.expiresAt };
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('INVITATION_PENDING', 'A pending invitation already exists for this person and role');
      throw err;
    }
  }

  /** Pending invitations addressed to the caller's verified email address. */
  async myInvitations(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.emailVerified) return [];
    const rows = await this.prisma.participantInvitation.findMany({
      where: { email: user.email, status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      include: { estate: { select: { name: true, owner: { select: { profile: { select: { fullName: true } } } } } } },
    });
    return rows.map((i) => ({ id: i.id, estateId: i.estateId, estateName: i.estate.name, invitedByName: i.estate.owner.profile?.fullName ?? null, role: i.role, expiresAt: i.expiresAt, createdAt: i.createdAt }));
  }

  acceptByToken(userId: string, rawToken: string) {
    return this.accept(userId, { tokenHash: this.crypto.sha256(rawToken) });
  }

  acceptById(userId: string, invitationId: string) {
    return this.accept(userId, { id: invitationId });
  }

  /**
   * Accepting requires an authenticated account whose VERIFIED email equals
   * the invited address, so a leaked link is useless to anyone else. The
   * PENDING -> ACCEPTED flip is a guarded UPDATE, making the token single-use
   * even under concurrent requests.
   */
  private async accept(userId: string, where: { tokenHash: string } | { id: string }) {
    const invitation = await this.prisma.participantInvitation.findUnique({ where: where as Prisma.ParticipantInvitationWhereUniqueInput });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    if (!invitation || invitation.email !== user.email || !user.emailVerified) {
      await this.audit.security('MEDIUM', 'INVALID_INVITATION_ATTEMPT', 'Invitation acceptance with an unknown token or by a non-addressee', { userId });
      throw new NotFoundException('This invitation is not valid for your account');
    }
    if (invitation.status === 'ACCEPTED') throw new ConflictException('INVITATION_ALREADY_ACCEPTED', 'This invitation has already been accepted');
    if (invitation.status === 'REVOKED') throw new ForbiddenException('INVITATION_REVOKED', 'This invitation has been revoked');
    if (invitation.status === 'EXPIRED' || invitation.expiresAt < new Date()) throw new ForbiddenException('INVITATION_EXPIRED', 'This invitation has expired');

    await this.assertCompatible(invitation.estateId, invitation.role, userId);

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.participantInvitation.updateMany({
        where: { id: invitation.id, status: 'PENDING', expiresAt: { gt: new Date() } },
        data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedBy: userId },
      });
      if (claimed.count === 0) throw new ConflictException('INVITATION_ALREADY_ACCEPTED', 'This invitation is no longer available');
      await tx.estateMembership.upsert({
        where: { estateId_userId_role: { estateId: invitation.estateId, userId, role: invitation.role } },
        update: { status: 'ACTIVE', revokedAt: null, joinedAt: new Date() },
        create: { estateId: invitation.estateId, userId, role: invitation.role },
      });
      await this.notifications.notify(tx, { userId: invitation.invitedBy, estateId: invitation.estateId, type: 'INVITATION_ACCEPTED', category: 'SYSTEM', subject: 'An invitation was accepted', message: `Your invitation for the ${invitation.role.toLowerCase()} role was accepted.`, linkPath: '/testator/participants', dedupeKey: `invitation-accepted:${invitation.id}` });
      await this.audit.log({ actorId: userId, estateId: invitation.estateId, eventType: 'INVITATION_ACCEPTED', resourceType: 'INVITATION', resourceId: invitation.id, metadata: { role: invitation.role } }, tx);
    });
    return { estateId: invitation.estateId, role: invitation.role, status: 'ACCEPTED' };
  }

  async declineInvitation(userId: string, invitationId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const res = await this.prisma.participantInvitation.updateMany({ where: { id: invitationId, email: user.email, status: 'PENDING' }, data: { status: 'REVOKED', revokedAt: new Date() } });
    if (res.count === 0) throw new NotFoundException('Invitation not found');
    const inv = await this.prisma.participantInvitation.findUniqueOrThrow({ where: { id: invitationId } });
    await this.audit.log({ actorId: userId, estateId: inv.estateId, eventType: 'INVITATION_DECLINED', resourceType: 'INVITATION', resourceId: invitationId });
    return { id: invitationId, status: 'REVOKED' };
  }

  async revokeInvitation(userId: string, estateId: string, invitationId: string) {
    await this.access.require(userId, estateId, ['TESTATOR'], 'revoke invitations');
    const res = await this.prisma.participantInvitation.updateMany({ where: { id: invitationId, estateId, status: 'PENDING' }, data: { status: 'REVOKED', revokedAt: new Date() } });
    if (res.count === 0) throw new NotFoundException('No pending invitation with this id');
    await this.audit.log({ actorId: userId, estateId, eventType: 'INVITATION_REVOKED', resourceType: 'INVITATION', resourceId: invitationId });
    return { id: invitationId, status: 'REVOKED' };
  }

  // ───────────────────────── Membership revocation ─────────────────────────

  /**
   * Revocation takes effect immediately: every later request re-reads
   * membership from the database, live access grants are revoked, and the
   * participant's attestations on unfinalised versions stop counting.
   */
  async revokeMembership(userId: string, estateId: string, membershipId: string) {
    await this.access.require(userId, estateId, ['TESTATOR'], 'remove participants');
    const target = await this.prisma.estateMembership.findFirst({ where: { id: membershipId, estateId } });
    if (!target) throw new NotFoundException('Participant not found in this estate');
    if (target.role === 'TESTATOR') throw new DomainException('VALIDATION_FAILED', 'The testator cannot be removed from their own estate');
    if (target.status === 'REVOKED') return { membershipId, status: 'REVOKED' };

    await this.prisma.$transaction(async (tx) => {
      await tx.estateMembership.update({ where: { id: membershipId }, data: { status: 'REVOKED', revokedAt: new Date() } });
      const remaining = await tx.estateMembership.count({ where: { estateId, userId: target.userId, status: 'ACTIVE' } });
      if (remaining === 0) {
        await tx.accessGrant.updateMany({ where: { estateId, userId: target.userId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokedAt: new Date() } });
      }
      await tx.attestation.updateMany({
        where: { userId: target.userId, role: target.role, status: { in: ['ACCEPTED', 'PENDING'] }, version: { estateId, sha256: null } },
        data: { status: 'REVOKED' },
      });
      await this.notifications.notify(tx, { userId: target.userId, estateId, type: 'MEMBERSHIP_REVOKED', category: 'SECURITY', subject: 'Your estate access was removed', message: `Your ${target.role.toLowerCase()} role in an estate has been revoked.`, dedupeKey: `membership-revoked:${membershipId}:${Date.now()}` });
      await this.audit.log({ actorId: userId, estateId, eventType: 'PARTICIPANT_REVOKED', resourceType: 'MEMBERSHIP', resourceId: membershipId, metadata: { revokedUserId: target.userId, role: target.role } }, tx);
    });
    return { membershipId, status: 'REVOKED' };
  }

  /** Final step after an execution case is closed. */
  async archiveEstate(userId: string, estateId: string) {
    await this.access.require(userId, estateId, ['EXECUTOR', 'ADVOCATE'], 'archive this estate');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Estate" WHERE "id" = ${estateId} FOR UPDATE`;
      const will = await tx.will.findUnique({ where: { estateId } });
      if (will?.status !== 'CLOSED') {
        throw new ConflictException('WORKFLOW_INVALID_STATE', 'An estate can be archived only after its execution case is closed');
      }
      await tx.will.update({ where: { id: will.id }, data: { status: 'ARCHIVED' } });
      await tx.estate.update({ where: { id: estateId }, data: { status: 'ARCHIVED' } });
      await tx.accessGrant.updateMany({ where: { estateId, status: 'ACTIVE' }, data: { status: 'EXPIRED' } });
      await this.audit.log({ actorId: userId, estateId, eventType: 'ESTATE_ARCHIVED', resourceType: 'ESTATE', resourceId: estateId }, tx);
      return { estateId, status: 'ARCHIVED' };
    });
  }
}
