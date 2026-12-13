import { Injectable } from '@nestjs/common';
import { Prisma, WillVersion } from '@prisma/client';
import { createPublicKey, verify as cryptoVerify } from 'crypto';
import { config } from '../../config/configuration';
import { ESignProvider, MockESignProvider } from './esign.provider';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { NotificationService } from '../notifications/notification.service';
import { WorkflowsService } from '../workflows/workflows.service';
import { WillsService } from '../wills/wills.service';
import { BlockchainService } from '../blockchain/blockchain.service';
import { AuthException, ConflictException, DomainException, ForbiddenException, NotFoundException, UnprocessableException } from '../../common/exceptions';
import { AuthUser } from '../../common/decorators';
import { assertStepUp } from '../../common/guards';
import { CreateAttestationDto } from './attestations.dto';

const ATTESTABLE = ['VERIFICATION_PENDING', 'READY_TO_FINALIZE'];

/** The exact, human-readable statement a wallet signs for an attestation. */
export const attestationMessage = (versionId: string, versionNo: number, contentHash: string, role: string) =>
  ['DecentraWill attestation', `Role: ${role}`, `Will version: ${versionNo} (${versionId})`, `Content hash (SHA-256): ${contentHash}`, 'I attest to this specific version only. This signature does not authorise any transaction.'].join('\n');

@Injectable()
export class AttestationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly notifications: NotificationService,
    private readonly workflows: WorkflowsService,
    private readonly wills: WillsService,
    private readonly blockchain: BlockchainService,
  ) {
    if (config.providers.esign !== 'mock') {
      throw new Error(`ESIGN_PROVIDER=${config.providers.esign} is not implemented; implement ESignProvider and register it here`);
    }
    this.esign = new MockESignProvider(config.providers.esignWebhookSecret);
  }

  readonly esign: ESignProvider;

  /**
   * Records a witness attestation or advocate acknowledgement. It is bound to
   * one version AND one content hash: it can never apply to a later edit or a
   * future version. A signature here is evidence of the participant's act; it
   * does not by itself establish legal validity.
   */
  async create(user: AuthUser, versionId: string, dto: CreateAttestationDto) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');

    // Eligibility first, so a non-participant learns nothing about the version.
    const roles = await this.access.roles(user.id, version.estateId);
    if (!roles.includes(dto.role)) {
      await this.audit.security('MEDIUM', 'ATTESTATION_NOT_ELIGIBLE', `Attestation attempt without an active ${dto.role} role`, { userId: user.id, metadata: { versionId } });
      throw new ForbiddenException('WITNESS_NOT_ELIGIBLE', `You do not hold an active ${dto.role.toLowerCase()} role for this estate`);
    }
    if (dto.role === 'WITNESS' && roles.some((r) => ['TESTATOR', 'ADVOCATE', 'BENEFICIARY'].includes(r))) {
      throw new ForbiddenException('CONFLICT_OF_INTEREST', 'A witness must be independent of the testator, the advocate and the beneficiaries');
    }
    if (version.sha256) throw new ConflictException('WILL_FINALIZED', 'This version is finalized; attestations can no longer be added or changed');
    if (!ATTESTABLE.includes(version.status)) {
      throw new ConflictException('WORKFLOW_INVALID_STATE', `This version is ${version.status} and is not open for attestation`);
    }
    if (dto.contentHash !== version.contentHash) {
      throw new ConflictException('STALE_VERSION', 'This version changed after you opened it. Review the current content before attesting.', { currentContentHash: version.contentHash });
    }

    const method = dto.method ?? 'STEP_UP';
    if (dto.confirmed) {
      const { rules } = await this.workflows.activePolicy(version.estateId);
      if (rules.requireKyc && user.kycStatus !== 'VERIFIED') {
        throw new UnprocessableException('KYC_REQUIRED', 'Complete identity verification before attesting');
      }
      if (method === 'E_SIGN') return this.requestESign(user, version, dto.role);
      if (method === 'WALLET_SIGNATURE') {
        if (!dto.signature) throw new DomainException('VALIDATION_FAILED', 'signature is required for WALLET_SIGNATURE attestations');
        const wallets = await this.prisma.authIdentity.findMany({ where: { userId: user.id, provider: 'wallet' }, select: { providerId: true } });
        const message = attestationMessage(version.id, version.versionNo, version.contentHash!, dto.role);
        const checks = await Promise.all(wallets.map((w) => this.blockchain.verifyWalletSignature(w.providerId, message, dto.signature!)));
        if (!checks.some(Boolean)) throw new DomainException('WALLET_SIGNATURE_INVALID', 'The signature does not match any wallet linked to your account');
      } else if (method === 'DIGITAL_SIGNATURE') {
        assertStepUp(user);
        if (!dto.signature || !dto.signingKeyId) throw new DomainException('VALIDATION_FAILED', 'signingKeyId and signature are required for DIGITAL_SIGNATURE attestations');
        const key = await this.prisma.signingKey.findFirst({ where: { id: dto.signingKeyId, userId: user.id, revokedAt: null } });
        if (!key) throw new DomainException('SIGNING_KEY_INVALID', 'Digital signing key not found or revoked');
        const message = attestationMessage(version.id, version.versionNo, version.contentHash!, dto.role);
        if (!this.verifyEcdsaSignature(key.publicKeySpki, message, dto.signature)) {
          await this.audit.security('MEDIUM', 'DIGITAL_SIGNATURE_INVALID', 'Invalid digital signature on attestation', { userId: user.id, metadata: { versionId, signingKeyId: key.id } });
          throw new DomainException('DIGITAL_SIGNATURE_INVALID', 'The digital signature did not verify against your signing key');
        }
        await this.prisma.signingKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
        const status = 'ACCEPTED' as const;
        const data = {
          method,
          contentHash: version.contentHash!,
          signature: dto.signature,
          provider: 'webcrypto-p256',
          evidence: { signingKeyId: key.id, fingerprint: key.fingerprint, algorithm: key.algorithm, signerName: dto.signerName?.trim() || null } as Prisma.InputJsonValue,
          status,
          attestedAt: new Date(),
          rejectionReason: null,
        };
        return this.prisma.$transaction(async (tx) => {
          const attestation = await this.record(tx, version, user.id, dto.role, data);
          if (!attestation) throw new ConflictException('STALE_VERSION', 'This version changed while you were attesting. Review it again.');
          return this.receipt(attestation, version.versionNo);
        });
      } else {
        assertStepUp(user);
      }
    } else if (!dto.rejectionReason?.trim()) {
      throw new DomainException('VALIDATION_FAILED', 'A reason is required when declining to attest');
    }

    const status = dto.confirmed ? 'ACCEPTED' : 'REJECTED';
    const data = { method, contentHash: version.contentHash!, signature: dto.confirmed ? dto.signature ?? null : null, status, attestedAt: new Date(), rejectionReason: dto.confirmed ? null : dto.rejectionReason ?? null } as const;
    return this.prisma.$transaction(async (tx) => {
      const attestation = await this.record(tx, version, user.id, dto.role, data);
      if (!attestation) throw new ConflictException('STALE_VERSION', 'This version changed while you were attesting. Review it again.');
      return this.receipt(attestation, version.versionNo);
    });
  }

  /**
   * Writes the attestation and its side effects. Returns null when the draft
   * was edited or finalized since `contentHash` was read (checked under lock).
   */
  private async record(
    tx: Prisma.TransactionClient,
    version: WillVersion,
    userId: string,
    role: 'ADVOCATE' | 'WITNESS',
    data: { method: string; contentHash: string; signature: string | null; status: 'ACCEPTED' | 'REJECTED' | 'PENDING'; attestedAt: Date | null; rejectionReason: string | null; provider?: string; evidence?: Prisma.InputJsonValue },
  ) {
    await tx.$queryRaw`SELECT "id" FROM "WillVersion" WHERE "id" = ${version.id} FOR UPDATE`;
    const fresh = await tx.willVersion.findUniqueOrThrow({ where: { id: version.id }, select: { contentHash: true, status: true, sha256: true } });
    if (fresh.sha256 || !ATTESTABLE.includes(fresh.status) || fresh.contentHash !== data.contentHash) return null;
    const attestation = await tx.attestation.upsert({
      where: { versionId_userId_role: { versionId: version.id, userId, role } },
      update: data,
      create: { versionId: version.id, userId, role, ...data },
    });
    if (data.status === 'ACCEPTED') await this.workflows.completeTaskFor(tx, 'WILL_VERSION', version.id, role === 'ADVOCATE' ? 'ADVOCATE_REVIEW' : 'WITNESS_ATTESTATION', userId, 'APPROVED');
    await this.wills.refreshReadiness(tx, version.id);
    if (data.status !== 'PENDING') {
      await this.notifications.notifyRoles(tx, version.estateId, ['TESTATOR'], { type: 'ATTESTATION_RECORDED', category: role === 'WITNESS' ? 'WITNESS' : 'VERIFICATION', subject: data.status === 'ACCEPTED' ? `A ${role.toLowerCase()} attested your will` : `A ${role.toLowerCase()} declined to attest`, message: `Version ${version.versionNo}: ${role.toLowerCase()} attestation ${data.status.toLowerCase()}.`, linkPath: '/testator/verification', dedupeKey: `attestation:${attestation.id}:${data.status}:${version.revision}` });
    }
    await this.audit.log({ actorId: userId, estateId: version.estateId, eventType: data.status === 'PENDING' ? 'ESIGN_REQUESTED' : 'ATTESTATION_CREATED', resourceType: 'ATTESTATION', resourceId: attestation.id, metadata: { role, status: data.status, method: data.method, versionId: version.id, versionNo: version.versionNo, contentHash: data.contentHash } }, tx);
    return attestation;
  }

  // ───────────── E-signature (vendor-hosted signing, webhook completion) ─────────────

  /** Opens an envelope with the e-sign vendor; the attestation stays PENDING until its signed callback. */
  private async requestESign(user: AuthUser, version: WillVersion, role: 'ADVOCATE' | 'WITNESS') {
    const will = await this.prisma.will.findUniqueOrThrow({ where: { id: version.willId }, select: { title: true } });
    const envelope = await this.esign.createEnvelope({ signerEmail: user.email, title: `${will.title} — version ${version.versionNo}`, contentHash: version.contentHash! });
    const attestation = await this.prisma.$transaction((tx) =>
      this.record(tx, version, user.id, role, { method: 'E_SIGN', contentHash: version.contentHash!, signature: null, status: 'PENDING', attestedAt: null, rejectionReason: null, provider: this.esign.name, evidence: { envelopeId: envelope.envelopeId } }),
    );
    if (!attestation) throw new ConflictException('STALE_VERSION', 'This version changed while you were attesting. Review it again.');
    return { ...this.receipt(attestation, version.versionNo), envelopeId: envelope.envelopeId, signingUrl: envelope.signingUrl };
  }

  /**
   * Vendor callback, authenticated by HMAC and stored once per provider event.
   * A signature that completes after the draft changed is recorded as REJECTED:
   * it covers content that is no longer the version.
   */
  async receiveESignWebhook(rawBody: string, signature: string | undefined) {
    let event;
    try {
      event = this.esign.handleWebhook(rawBody, signature);
    } catch {
      await this.audit.security('HIGH', 'ESIGN_WEBHOOK_REJECTED', 'E-sign webhook with an invalid signature or payload');
      throw new AuthException('WEBHOOK_SIGNATURE_INVALID', 'Webhook signature is invalid');
    }
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.providerEvent.createMany({
        data: [{ provider: this.esign.name, providerEventId: event.providerEventId, eventType: `ESIGN_${event.outcome}`, payload: JSON.parse(JSON.stringify(event)) }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) return { accepted: true, duplicate: true };
      const pending = await tx.attestation.findFirst({ where: { method: 'E_SIGN', status: 'PENDING', evidence: { path: ['envelopeId'], equals: event.envelopeId } }, include: { version: true } });
      if (!pending) return { accepted: true, duplicate: false, applied: false };
      const done = event.outcome === 'COMPLETED';
      const base = { method: 'E_SIGN', contentHash: pending.contentHash, signature: null, attestedAt: new Date(), provider: pending.provider ?? this.esign.name, evidence: { envelopeId: event.envelopeId, providerEventId: event.providerEventId } };
      const applied = await this.record(tx, pending.version, pending.userId, pending.role as 'ADVOCATE' | 'WITNESS', { ...base, status: done ? 'ACCEPTED' : 'REJECTED', rejectionReason: done ? null : 'Declined at the e-signature provider' });
      if (!applied) {
        await tx.attestation.update({ where: { id: pending.id }, data: { status: 'REJECTED', rejectionReason: 'The version changed before the e-signature completed', attestedAt: new Date() } });
      }
      return { accepted: true, duplicate: false, applied: !!applied };
    });
  }

  private verifyEcdsaSignature(publicKeySpki: string, message: string, signatureBase64: string): boolean {
    try {
      const key = createPublicKey({ key: Buffer.from(publicKeySpki, 'base64'), format: 'der', type: 'spki' });
      return cryptoVerify('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signatureBase64, 'base64'));
    } catch {
      return false;
    }
  }

  /** Cryptographically re-verifies a DIGITAL_SIGNATURE or WALLET_SIGNATURE attestation. */
  async verifySignature(userId: string, attestationId: string) {
    const a = await this.prisma.attestation.findUnique({ where: { id: attestationId }, include: { version: true } });
    if (!a) throw new NotFoundException('Attestation not found');
    const roles = await this.access.require(userId, a.version.estateId, [...MANAGERS, 'WITNESS'], 'verify attestation signature');
    if (!roles.some((r) => MANAGERS.includes(r)) && a.userId !== userId) throw new NotFoundException('Attestation not found');

    const message = attestationMessage(a.versionId, a.version.versionNo, a.contentHash, a.role);
    const ev = (a.evidence ?? {}) as { signingKeyId?: string; fingerprint?: string; algorithm?: string; signerName?: string };
    let verified = false;
    if (a.method === 'DIGITAL_SIGNATURE' && a.signature && ev.signingKeyId) {
      const key = await this.prisma.signingKey.findUnique({ where: { id: ev.signingKeyId } });
      verified = !!key && this.verifyEcdsaSignature(key.publicKeySpki, message, a.signature);
    } else if (a.method === 'WALLET_SIGNATURE' && a.signature) {
      const wallets = await this.prisma.authIdentity.findMany({ where: { userId: a.userId, provider: 'wallet' }, select: { providerId: true } });
      verified = (await Promise.all(wallets.map((w) => this.blockchain.verifyWalletSignature(w.providerId, message, a.signature!)))).some(Boolean);
    }
    return {
      attestationId: a.id,
      method: a.method,
      verified,
      coversCurrentContent: a.contentHash === a.version.contentHash,
      fingerprint: ev.fingerprint ?? null,
      algorithm: ev.algorithm ?? null,
      signerName: ev.signerName ?? null,
      checkedAt: new Date().toISOString(),
    };
  }

  private receipt(a: { id: string; versionId: string; role: string; method: string; status: string; contentHash: string; attestedAt: Date | null; provider?: string | null; signature?: string | null; evidence?: Prisma.JsonValue | null }, versionNo: number) {
    const ev = (a.evidence && typeof a.evidence === 'object' ? a.evidence : {}) as Record<string, unknown>;
    return {
      id: a.id,
      versionId: a.versionId,
      versionNo,
      role: a.role,
      method: a.method,
      status: a.status,
      contentHash: a.contentHash,
      attestedAt: a.attestedAt,
      provider: a.provider ?? null,
      hasSignature: !!a.signature,
      fingerprint: typeof ev.fingerprint === 'string' ? ev.fingerprint : null,
      signerName: typeof ev.signerName === 'string' ? ev.signerName : null,
    };
  }

  /** Withdraw one's own attestation while the version is still unfinalized. */
  async revoke(userId: string, attestationId: string) {
    const attestation = await this.prisma.attestation.findUnique({ where: { id: attestationId }, include: { version: true } });
    if (!attestation || attestation.userId !== userId) throw new NotFoundException('Attestation not found');
    if (attestation.version.sha256) throw new ConflictException('WILL_FINALIZED', 'Attestations on a finalized version cannot be withdrawn');
    return this.prisma.$transaction(async (tx) => {
      await tx.attestation.update({ where: { id: attestationId }, data: { status: 'REVOKED' } });
      await this.wills.refreshReadiness(tx, attestation.versionId);
      await this.audit.log({ actorId: userId, estateId: attestation.version.estateId, eventType: 'ATTESTATION_REVOKED', resourceType: 'ATTESTATION', resourceId: attestationId, metadata: { versionId: attestation.versionId } }, tx);
      return { id: attestationId, status: 'REVOKED' };
    });
  }

  async list(userId: string, versionId: string) {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    const roles = await this.access.require(userId, version.estateId, [...MANAGERS, 'WITNESS'], 'view attestations');
    const manager = roles.some((r) => MANAGERS.includes(r));
    const rows = await this.prisma.attestation.findMany({
      where: { versionId, ...(manager ? {} : { userId }) },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { id: true, profile: { select: { fullName: true } } } } },
    });
    return rows.map((a) => ({ ...this.receipt(a, version.versionNo), coversCurrentContent: a.contentHash === version.contentHash, rejectionReason: a.rejectionReason, user: { id: a.user.id, fullName: a.user.profile?.fullName ?? null } }));
  }

  /** The message to sign for a WALLET_SIGNATURE attestation. */
  async message(userId: string, versionId: string, role: 'ADVOCATE' | 'WITNESS') {
    const version = await this.prisma.willVersion.findUnique({ where: { id: versionId } });
    if (!version) throw new NotFoundException('Will version not found');
    await this.access.require(userId, version.estateId, [role], 'attest this version');
    return { message: attestationMessage(version.id, version.versionNo, version.contentHash ?? '', role), contentHash: version.contentHash };
  }

  /**
   * The caller's attestation desk across all estates: versions waiting for
   * them, and receipts for what they already attested.
   */
  async mine(userId: string) {
    const memberships = await this.prisma.estateMembership.findMany({ where: { userId, status: 'ACTIVE', role: { in: ['ADVOCATE', 'WITNESS'] } }, select: { estateId: true, role: true } });
    const estateIds = [...new Set(memberships.map((m) => m.estateId))];
    const [open, mine] = await Promise.all([
      this.prisma.willVersion.findMany({
        where: { estateId: { in: estateIds }, status: { in: ['VERIFICATION_PENDING', 'READY_TO_FINALIZE'] }, sha256: null },
        include: { will: { select: { title: true } }, estate: { select: { name: true } } },
      }),
      this.prisma.attestation.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { version: { select: { versionNo: true, status: true, sha256: true, contentHash: true, estateId: true, will: { select: { title: true } }, estate: { select: { name: true } } } } },
      }),
    ]);

    const pending = open.flatMap((v) =>
      memberships
        .filter((m) => m.estateId === v.estateId)
        .filter((m) => !mine.some((a) => a.versionId === v.id && a.role === m.role && a.status !== 'REVOKED' && a.contentHash === v.contentHash))
        .map((m) => ({ versionId: v.id, versionNo: v.versionNo, estateId: v.estateId, estateName: v.estate.name, willTitle: v.will.title, role: m.role, status: v.status, contentHash: v.contentHash })),
    );
    const receipts = mine.map((a) => ({
      ...this.receipt(a, a.version.versionNo),
      estateId: a.version.estateId,
      estateName: a.version.estate.name,
      willTitle: a.version.will.title,
      versionStatus: a.version.status,
      versionSha256: a.version.sha256,
      coversCurrentContent: a.contentHash === a.version.contentHash,
    }));
    return { pending, receipts };
  }
}
