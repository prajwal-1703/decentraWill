import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { CryptoService } from './crypto.service';
import { ConflictException, DomainException, isUniqueViolation } from './exceptions';

const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Persisted idempotency for sensitive commands (finalisation, votes,
 * approvals, activation, transfers). Backed by
 * UNIQUE(idempotency_key, operation_type):
 *  - first request claims the key, runs, and stores its response;
 *  - a replay with the same payload returns the stored response without
 *    executing again;
 *  - a replay with a different payload or caller is rejected;
 *  - a concurrent duplicate is rejected while the first is still running;
 *  - a failed attempt releases the key so the client can retry.
 */
@Injectable()
export class IdempotencyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async run<T>(key: string | undefined, operationType: string, userId: string, request: unknown, fn: () => Promise<T>): Promise<T> {
    if (!key || key.length < 8 || key.length > 128) {
      throw new DomainException('IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header (8-128 characters) is required for this operation');
    }
    const requestHash = this.crypto.hashCanonical({ userId, request });

    let recordId: string;
    try {
      const record = await this.prisma.idempotencyRecord.create({
        data: { idempotencyKey: key, operationType, userId, requestHash, expiresAt: new Date(Date.now() + TTL_MS) },
      });
      recordId = record.id;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const existing = await this.prisma.idempotencyRecord.findUnique({
        where: { idempotencyKey_operationType: { idempotencyKey: key, operationType } },
      });
      // The first attempt failed and released the key between our insert and read.
      if (!existing) throw new ConflictException('IDEMPOTENCY_CONFLICT', 'A request with this Idempotency-Key just completed; retry');
      if (existing.expiresAt < new Date()) {
        await this.prisma.idempotencyRecord.deleteMany({ where: { id: existing.id } });
        return this.run(key, operationType, userId, request, fn);
      }
      if (existing.userId !== userId || existing.requestHash !== requestHash) {
        throw new ConflictException('IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used with a different request');
      }
      if (existing.status !== 'COMPLETED') {
        throw new ConflictException('IDEMPOTENCY_CONFLICT', 'A request with this Idempotency-Key is still being processed');
      }
      return existing.responseBody as T;
    }

    try {
      const result = await fn();
      await this.prisma.idempotencyRecord.update({
        where: { id: recordId },
        data: { status: 'COMPLETED', responseStatus: 200, responseBody: JSON.parse(JSON.stringify(result ?? null)) },
      });
      return result;
    } catch (err) {
      await this.prisma.idempotencyRecord.deleteMany({ where: { id: recordId } });
      throw err;
    }
  }
}
