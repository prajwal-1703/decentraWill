import { Injectable } from '@nestjs/common';
import { Prisma, SecuritySeverity } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { currentContext } from '../../common/request-context';

export type Db = Prisma.TransactionClient | PrismaService;

export interface AuditInput {
  eventType: string;
  resourceType: string;
  resourceId: string;
  estateId?: string | null;
  actorId?: string | null;
  metadata?: Record<string, unknown>;
}

export const GENESIS_HASH = '0'.repeat(64);

// Arbitrary constant identifying the audit-chain advisory lock.
const AUDIT_CHAIN_LOCK = 4_815_162_342;
const SECRET_KEY = /pass(word)?|secret|token|otp|private|encryptedDek|authorization/i;

/** Drops anything that looks like a credential before it reaches the trail. */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !SECRET_KEY.test(key))
        .map(([key, v]) => [key, scrub(v)]),
    );
  }
  return value;
}

@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  /**
   * Appends a hash-chained audit event:
   *   currentHash = SHA256(previousHash + canonicalEvent)
   *
   * Pass the surrounding transaction so the event commits atomically with the
   * state change it records. Appends are serialised with a transaction-scoped
   * advisory lock so concurrent writers cannot fork the chain.
   *
   * Call this LAST inside a transaction: the lock is held until commit, and
   * taking row locks after it invites lock-order inversions.
   * ponytail: one global chain lock; switch to per-estate chains if audit
   * throughput ever becomes the bottleneck.
   */
  async log(input: AuditInput, tx?: Prisma.TransactionClient) {
    const ctx = currentContext();
    const append = async (db: Prisma.TransactionClient) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK}::bigint)`;
      const last = await db.auditEvent.findFirst({ orderBy: { seq: 'desc' }, select: { currentHash: true } });
      const previousHash = last?.currentHash ?? GENESIS_HASH;

      // Round-trip through JSON so the hashed form equals what jsonb returns.
      const metadata = JSON.parse(JSON.stringify(scrub(input.metadata ?? {})));
      const record = {
        estateId: input.estateId ?? null,
        actorId: input.actorId ?? ctx?.userId ?? null,
        eventType: input.eventType,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        metadata,
        ipAddress: ctx?.ip ?? null,
        correlationId: ctx?.correlationId ?? null,
        occurredAt: new Date(),
      };
      const currentHash = this.crypto.calculateAuditHash(previousHash, record);
      return db.auditEvent.create({ data: { ...record, previousHash, currentHash } });
    };
    return tx ? append(tx) : this.prisma.$transaction(append);
  }

  /** Security events are operational signals, separate from the audit chain. */
  async security(
    severity: SecuritySeverity,
    eventType: string,
    description: string,
    extra: { userId?: string | null; metadata?: Record<string, unknown> } = {},
  ) {
    const ctx = currentContext();
    return this.prisma.securityEvent.create({
      data: {
        severity,
        eventType,
        description,
        userId: extra.userId ?? ctx?.userId ?? null,
        ipAddress: ctx?.ip ?? null,
        metadata: { ...(scrub(extra.metadata ?? {}) as object), correlationId: ctx?.correlationId ?? null },
      },
    });
  }

  /**
   * Recomputes every hash and checks every link. Detects edited events,
   * removed events and re-ordered events.
   */
  async verifyChain(): Promise<{ valid: boolean; verifiedCount: number; brokenEventId?: string; reason?: string; headHash: string }> {
    let previousHash = GENESIS_HASH;
    let verifiedCount = 0;
    let cursor: bigint | undefined;

    for (;;) {
      const batch = await this.prisma.auditEvent.findMany({
        where: cursor === undefined ? {} : { seq: { gt: cursor } },
        orderBy: { seq: 'asc' },
        take: 1000,
      });
      if (batch.length === 0) break;

      for (const evt of batch) {
        if (evt.previousHash !== previousHash) {
          return { valid: false, verifiedCount, brokenEventId: evt.id, reason: 'CHAIN_LINK_BROKEN', headHash: previousHash };
        }
        const expected = this.crypto.calculateAuditHash(previousHash, {
          estateId: evt.estateId,
          actorId: evt.actorId,
          eventType: evt.eventType,
          resourceType: evt.resourceType,
          resourceId: evt.resourceId,
          metadata: evt.metadata,
          ipAddress: evt.ipAddress,
          correlationId: evt.correlationId,
          occurredAt: evt.occurredAt,
        });
        if (expected !== evt.currentHash) {
          return { valid: false, verifiedCount, brokenEventId: evt.id, reason: 'EVENT_HASH_MISMATCH', headHash: previousHash };
        }
        previousHash = evt.currentHash;
        verifiedCount += 1;
      }
      cursor = batch[batch.length - 1].seq;
    }
    return { valid: true, verifiedCount, headHash: previousHash };
  }

  /** Cursor-paginated, newest first. The cursor is the last seen `seq`. */
  async list(where: Prisma.AuditEventWhereInput, limit = 50, cursor?: string) {
    const take = Math.min(Math.max(limit, 1), 200);
    const rows = await this.prisma.auditEvent.findMany({
      where: { ...where, ...(cursor ? { seq: { lt: BigInt(cursor) } } : {}) },
      orderBy: { seq: 'desc' },
      take: take + 1,
      include: { actor: { select: { id: true, email: true, profile: { select: { fullName: true } } } } },
    });
    const page = rows.slice(0, take);
    return {
      items: page.map((e) => ({
        id: e.id,
        seq: e.seq.toString(),
        estateId: e.estateId,
        eventType: e.eventType,
        resourceType: e.resourceType,
        resourceId: e.resourceId,
        metadata: e.metadata,
        actor: e.actor ? { id: e.actor.id, email: e.actor.email, fullName: e.actor.profile?.fullName ?? null } : null,
        correlationId: e.correlationId,
        previousHash: e.previousHash,
        currentHash: e.currentHash,
        occurredAt: e.occurredAt,
      })),
      nextCursor: rows.length > take ? page[page.length - 1].seq.toString() : null,
    };
  }
}
