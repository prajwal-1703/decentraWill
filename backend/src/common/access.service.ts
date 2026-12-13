import { Injectable } from '@nestjs/common';
import { RoleType } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuditService, Db } from '../modules/audit/audit.service';
import { ForbiddenException } from './exceptions';

/** Roles that manage estate content. Everyone else is scoped much tighter. */
export const MANAGERS: RoleType[] = [RoleType.TESTATOR, RoleType.ADVOCATE];

/** Will statuses from which released resources are visible to the executor. */
export const SETTLEMENT_STATUSES = ['CONTROLLED_RELEASE', 'EXECUTION_COORDINATION', 'CLOSED', 'ARCHIVED'];

/**
 * Resource-level authorisation. Default is DENY: every service asks this class
 * for the caller's ACTIVE roles in the estate that owns the resource, read
 * from PostgreSQL on each call. Nothing supplied by the client is trusted.
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The caller's active roles in an estate (empty when not a member or revoked). */
  async roles(userId: string, estateId: string, db: Db = this.prisma): Promise<RoleType[]> {
    const rows = await db.estateMembership.findMany({
      where: { estateId, userId, status: 'ACTIVE' },
      select: { role: true },
    });
    return rows.map((r) => r.role);
  }

  /**
   * Returns the caller's roles, or throws ESTATE_ACCESS_DENIED unless they hold
   * at least one of `allowed` (any active role when `allowed` is omitted).
   */
  async require(userId: string, estateId: string, allowed?: RoleType[], action = 'access this estate'): Promise<RoleType[]> {
    const roles = await this.roles(userId, estateId);
    const ok = allowed ? roles.some((r) => allowed.includes(r)) : roles.length > 0;
    if (!ok) {
      await this.denied(userId, estateId, action);
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', `You are not authorised to ${action}`);
    }
    return roles;
  }

  /** Records the refusal and escalates when one account keeps probing. */
  async denied(userId: string, estateId: string | null, action: string) {
    await this.audit.security('LOW', 'AUTHORIZATION_DENIED', `Denied: ${action}`, { userId, metadata: { estateId } });
    const recent = await this.prisma.securityEvent.count({
      where: { userId, eventType: 'AUTHORIZATION_DENIED', createdAt: { gt: new Date(Date.now() - 10 * 60 * 1000) } },
    });
    if (recent === 5) {
      await this.audit.security('MEDIUM', 'REPEATED_AUTHORIZATION_FAILURES', 'Five or more authorisation failures in ten minutes', {
        userId,
      });
    }
  }

  /** True when the user holds a live (ACTIVE and unexpired) grant for the resource. */
  async hasGrant(userId: string, resourceType: string, resourceId: string, scopes: string[], db: Db = this.prisma): Promise<boolean> {
    const grant = await db.accessGrant.findFirst({
      where: { userId, resourceType, resourceId, scope: { in: scopes }, status: 'ACTIVE', expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    return !!grant;
  }

  /** Whether the estate's will has reached controlled release (or later). */
  async inSettlement(estateId: string, db: Db = this.prisma): Promise<boolean> {
    const will = await db.will.findUnique({ where: { estateId }, select: { status: true } });
    return !!will && SETTLEMENT_STATUSES.includes(will.status);
  }
}
