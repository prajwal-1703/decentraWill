import { Injectable } from '@nestjs/common';
import { KycStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { OutboxService } from '../../jobs/outbox.service';
import { config } from '../../config/configuration';
import { AuthException, ConflictException, NotFoundException } from '../../common/exceptions';
import { KycProvider, MockKycProvider } from './kyc.provider';

@Injectable()
export class IdentityService {
  readonly provider: KycProvider;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly outbox: OutboxService,
  ) {
    if (config.providers.kyc !== 'mock') {
      throw new Error(`KYC_PROVIDER=${config.providers.kyc} is not implemented; implement KycProvider and register it here`);
    }
    this.provider = new MockKycProvider(config.providers.kycWebhookSecret);
  }

  /**
   * Identity verification is distinct from authentication: it answers "has
   * this person's real-world identity been verified?", not "can they log in?".
   */
  async start(userId: string) {
    const current = await this.status(userId);
    if (current.status === 'VERIFIED') throw new ConflictException('KYC_ALREADY_VERIFIED', 'Identity is already verified');

    const started = await this.provider.startVerification(userId);
    await this.prisma.$transaction(async (tx) => {
      await tx.kycVerification.create({ data: { userId, provider: this.provider.name, providerReference: started.providerReference, status: started.status } });
      await this.syncProfile(tx, userId, started.status, started.providerReference, null);
      await this.audit.log({ actorId: userId, eventType: 'KYC_STARTED', resourceType: 'IDENTITY', resourceId: started.providerReference, metadata: { provider: this.provider.name } }, tx);
    });
    return { status: started.status, provider: this.provider.name, providerReference: started.providerReference, redirectUrl: started.redirectUrl ?? null };
  }

  async status(userId: string) {
    const latest = await this.prisma.kycVerification.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
    if (!latest) {
      // Seeded/demo profiles may carry a status without a provider record.
      const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
      return { status: profile?.kycStatus ?? KycStatus.NOT_STARTED, provider: null, providerReference: profile?.kycReference ?? null, verifiedAt: profile?.kycVerifiedAt ?? null, expiresAt: null };
    }
    let status = latest.status;
    if (status === 'VERIFIED' && latest.expiresAt && latest.expiresAt < new Date()) {
      status = KycStatus.EXPIRED;
      await this.prisma.$transaction(async (tx) => {
        await tx.kycVerification.update({ where: { id: latest.id }, data: { status } });
        await this.syncProfile(tx, userId, status, latest.providerReference, null);
      });
    }
    return { status, provider: latest.provider, providerReference: latest.providerReference, verifiedAt: latest.verifiedAt, expiresAt: latest.expiresAt };
  }

  private syncProfile(tx: Prisma.TransactionClient, userId: string, status: KycStatus, reference: string, verifiedAt: Date | null) {
    return tx.userProfile.upsert({
      where: { userId },
      update: { kycStatus: status, kycReference: reference, kycVerifiedAt: verifiedAt },
      create: { userId, kycStatus: status, kycReference: reference, kycVerifiedAt: verifiedAt },
    });
  }

  /**
   * Provider callback. The signature is verified by the provider adapter, the
   * event is stored once (UNIQUE provider_event_id) and applied asynchronously
   * on the kyc-callback queue. A replayed callback is acknowledged and ignored.
   */
  async receiveWebhook(rawBody: string, signature: string | undefined) {
    let event;
    try {
      event = this.provider.handleWebhook(rawBody, signature);
    } catch {
      await this.audit.security('HIGH', 'KYC_WEBHOOK_REJECTED', 'KYC webhook with an invalid signature or payload');
      throw new AuthException('WEBHOOK_SIGNATURE_INVALID', 'Webhook signature is invalid');
    }
    const inserted = await this.prisma.$transaction(async (tx) => {
      const res = await tx.providerEvent.createMany({
        data: [{ provider: this.provider.name, providerEventId: event.providerEventId, eventType: `KYC_${event.status}`, payload: JSON.parse(JSON.stringify(event)) }],
        skipDuplicates: true,
      });
      if (res.count === 1) await this.outbox.add(tx, 'KYC', event.providerEventId, 'WEBHOOK_RECEIVED');
      return res.count === 1;
    });
    return { accepted: true, duplicate: !inserted, providerEventId: event.providerEventId };
  }

  /** Queue consumer. Idempotent: applying the same event twice changes nothing. */
  async processWebhook(providerEventId: string) {
    const stored = await this.prisma.providerEvent.findUnique({ where: { providerEventId } });
    if (!stored) return;
    const event = stored.payload as { providerReference: string; status: KycStatus; evidenceReference?: string; expiresAt?: string };
    const verification = await this.prisma.kycVerification.findUnique({ where: { providerReference: event.providerReference } });
    if (!verification || verification.status === event.status || verification.status === 'REVOKED') return;

    const verifiedAt = event.status === 'VERIFIED' ? new Date() : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.kycVerification.update({
        where: { id: verification.id },
        data: { status: event.status, verifiedAt, evidenceReference: event.evidenceReference ?? null, expiresAt: event.expiresAt ? new Date(event.expiresAt) : null },
      });
      await this.syncProfile(tx, verification.userId, event.status, verification.providerReference, verifiedAt);
      await this.notifications.notify(tx, {
        userId: verification.userId,
        type: 'KYC_RESULT',
        category: 'VERIFICATION',
        subject: event.status === 'VERIFIED' ? 'Identity verification complete' : 'Identity verification update',
        message: event.status === 'VERIFIED' ? 'Your identity has been verified.' : `Your identity verification is now ${event.status.toLowerCase()}.`,
        linkPath: '/verification',
        dedupeKey: `kyc:${providerEventId}`,
      });
      await this.audit.log({ actorId: verification.userId, eventType: `KYC_${event.status}`, resourceType: 'IDENTITY', resourceId: verification.providerReference, metadata: { provider: verification.provider } }, tx);
    });
  }

  /** Admin: approve or reject a pending identity verification (step-up + audited). */
  async review(adminId: string, userId: string, status: 'VERIFIED' | 'REJECTED', reason: string) {
    const latest = await this.prisma.kycVerification.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
    const ref = latest?.providerReference ?? `admin_${randomUUID()}`;
    const verifiedAt = status === 'VERIFIED' ? new Date() : null;
    await this.prisma.$transaction(async (tx) => {
      if (latest) {
        await tx.kycVerification.update({
          where: { id: latest.id },
          data: { status, verifiedAt, evidenceReference: `admin-review:${adminId}` },
        });
      } else {
        await tx.kycVerification.create({
          data: { userId, provider: 'admin-review', providerReference: ref, status, verifiedAt, evidenceReference: `admin-review:${adminId}` },
        });
      }
      await this.syncProfile(tx, userId, status, ref, verifiedAt);
      await this.notifications.notify(tx, {
        userId,
        type: 'KYC_RESULT',
        category: 'VERIFICATION',
        subject: status === 'VERIFIED' ? 'Identity verification complete' : 'Identity verification update',
        message: status === 'VERIFIED' ? 'Your identity has been verified.' : `Your identity verification was rejected: ${reason}`,
        linkPath: '/verification',
        dedupeKey: `kyc-admin:${ref}:${status}:${Date.now()}`,
      });
      await this.audit.log({ actorId: adminId, eventType: `KYC_${status}`, resourceType: 'IDENTITY', resourceId: ref, metadata: { userId, reason } }, tx);
    });
    return this.status(userId);
  }

  /** Admin: withdraw a verification (e.g. suspected fraud). */
  async revoke(adminId: string, userId: string, reason: string) {
    const latest = await this.prisma.kycVerification.findFirst({ where: { userId, status: 'VERIFIED' }, orderBy: { createdAt: 'desc' } });
    if (!latest) throw new NotFoundException('No verified identity record for this user');
    await this.provider.revokeVerification(latest.providerReference);
    await this.prisma.$transaction(async (tx) => {
      await tx.kycVerification.update({ where: { id: latest.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
      await this.syncProfile(tx, userId, KycStatus.REVOKED, latest.providerReference, null);
      await this.audit.log({ actorId: adminId, eventType: 'KYC_REVOKED', resourceType: 'IDENTITY', resourceId: latest.providerReference, metadata: { userId, reason } }, tx);
    });
    return { status: 'REVOKED' };
  }

  callbacks(limit = 50) {
    return this.prisma.providerEvent.findMany({ orderBy: { processedAt: 'desc' }, take: Math.min(limit, 200), select: { id: true, provider: true, providerEventId: true, eventType: true, processedAt: true } });
  }
}
