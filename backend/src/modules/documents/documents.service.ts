import { Injectable, Logger } from '@nestjs/common';
import { Document, Prisma, RoleType } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as path from 'path';
import { PrismaService } from '../../database/prisma.service';
import { CryptoService } from '../../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, MANAGERS } from '../../common/access.service';
import { OutboxService } from '../../jobs/outbox.service';
import { NotificationService } from '../notifications/notification.service';
import { WillsService, OPEN_DRAFT } from '../wills/wills.service';
import { StorageService, ipfsProvider } from './storage.service';
import { MalwareScannerService } from './malware-scanner.service';
import { ConflictException, DomainException, ForbiddenException, NotFoundException } from '../../common/exceptions';
import { AuthUser } from '../../common/decorators';
import { assertStepUp } from '../../common/guards';
import { metrics } from '../../common/observability';
import { config } from '../../config/configuration';

export const DOCUMENT_CATEGORIES = ['WILL_PACKAGE', 'IDENTITY', 'ASSET_EVIDENCE', 'ACTIVATION_EVIDENCE', 'TRANSFER_EVIDENCE', 'OTHER'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];
/** Downloading these requires step-up authentication. */
const SENSITIVE: DocumentCategory[] = ['WILL_PACKAGE', 'IDENTITY', 'ACTIVATION_EVIDENCE'];
const EXECUTOR_CATEGORIES: DocumentCategory[] = ['ACTIVATION_EVIDENCE', 'TRANSFER_EVIDENCE'];

/** Allowed extension -> MIME type -> content signature check. */
const FILE_TYPES: Record<string, { mime: string[]; sniff: (b: Buffer) => boolean }> = {
  '.pdf': { mime: ['application/pdf'], sniff: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  '.png': { mime: ['image/png'], sniff: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  '.jpg': { mime: ['image/jpeg'], sniff: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: ['image/jpeg'], sniff: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.docx': { mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], sniff: (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 },
  // Plain text has no signature: require valid UTF-8 without NUL bytes.
  '.txt': { mime: ['text/plain'], sniff: (b) => !b.includes(0) && !b.toString('utf8').includes('\uFFFD') },
};

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface UploadTarget {
  estateId?: string;
  versionId?: string;
  activationCaseId?: string;
  assetId?: string;
  category?: string;
}

/** What the API returns: never the object key or any key material. */
export const toDocumentDto = (d: Document) => ({
  id: d.id,
  estateId: d.estateId,
  versionId: d.versionId,
  activationCaseId: d.activationCaseId,
  category: d.category,
  sensitive: d.sensitive,
  fileName: d.originalName,
  mimeType: d.mimeType,
  sizeBytes: d.sizeBytes,
  status: d.status,
  sha256: d.sha256,
  encrypted: true,
  encryption: 'AES-256-GCM envelope',
  scanResult: d.scanResult,
  ipfsCid: d.ipfsCid,
  scannedAt: d.scannedAt,
  uploadedBy: d.uploadedBy,
  createdAt: d.createdAt,
});

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);
  private readonly ipfs = ipfsProvider();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly storage: StorageService,
    private readonly scanner: MalwareScannerService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationService,
    private readonly wills: WillsService,
  ) {}

  // ───────────────────────── Upload ─────────────────────────

  private async reject(userId: string, code: string, message: string, security = false): Promise<never> {
    metrics.inc('dw_upload_failures_total', { reason: code });
    if (security) await this.audit.security('MEDIUM', 'UPLOAD_REJECTED', `${code}: ${message}`, { userId });
    throw new DomainException(code, message, code === 'FILE_TOO_LARGE' ? 413 : 400);
  }

  private async validateFile(userId: string, file: UploadedFile | undefined) {
    if (!file?.buffer?.length) return this.reject(userId, 'VALIDATION_FAILED', 'A non-empty file is required (multipart field "file")');
    if (file.buffer.length > config.storage.maxUploadBytes) {
      return this.reject(userId, 'FILE_TOO_LARGE', `File exceeds the ${Math.floor(config.storage.maxUploadBytes / (1024 * 1024))} MB limit`);
    }
    // Strip any path and control characters from the client-supplied name.
    const name = path.basename(file.originalname.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f"]/g, '').slice(0, 200) || 'document';
    const type = FILE_TYPES[path.extname(name).toLowerCase()];
    if (!type) return this.reject(userId, 'UNSUPPORTED_FILE_TYPE', `Allowed file types: ${Object.keys(FILE_TYPES).join(', ')}`);
    if (!type.mime.includes(file.mimetype)) return this.reject(userId, 'UNSUPPORTED_FILE_TYPE', 'The declared content type does not match the file extension', true);
    if (!type.sniff(file.buffer)) return this.reject(userId, 'UNSUPPORTED_FILE_TYPE', 'The file content does not match its extension', true);
    return { name, mime: type.mime[0] };
  }

  /**
   * Upload pipeline: validate -> hash (server-side) -> envelope-encrypt ->
   * store under a random key -> metadata + outbox + audit in one transaction.
   * The document is quarantined in SCANNING until the worker clears it, so
   * malware scanning never blocks the request. Responds 202.
   */
  async upload(userId: string, file: UploadedFile | undefined, target: UploadTarget) {
    const category = (target.category ?? (target.versionId ? 'WILL_PACKAGE' : target.activationCaseId ? 'ACTIVATION_EVIDENCE' : target.assetId ? 'ASSET_EVIDENCE' : 'OTHER')) as DocumentCategory;
    if (!DOCUMENT_CATEGORIES.includes(category)) throw new DomainException('VALIDATION_FAILED', `category must be one of ${DOCUMENT_CATEGORIES.join(', ')}`);

    // The estate is always derived from the parent resource, never trusted from the client.
    let estateId = target.estateId;
    if (target.versionId) {
      const version = await this.prisma.willVersion.findUnique({ where: { id: target.versionId } });
      if (!version) throw new NotFoundException('Will version not found');
      if (version.sha256 || !OPEN_DRAFT.includes(version.status)) throw new ConflictException('WILL_FINALIZED', 'Documents cannot be added to a finalized version');
      estateId = version.estateId;
    }
    if (target.activationCaseId) {
      const activation = await this.prisma.activationCase.findUnique({ where: { id: target.activationCaseId } });
      if (!activation) throw new NotFoundException('Activation case not found');
      if (activation.status !== 'EVIDENCE_PENDING' && activation.status !== 'SUBMITTED') throw new ConflictException('WORKFLOW_INVALID_STATE', 'Evidence can only be added while the case is awaiting evidence');
      estateId = activation.estateId;
    }
    if (target.assetId) {
      const asset = await this.prisma.asset.findUnique({ where: { id: target.assetId } });
      if (!asset) throw new NotFoundException('Asset not found');
      estateId = asset.estateId;
    }
    if (!estateId) throw new DomainException('VALIDATION_FAILED', 'An estate is required');

    const roles = await this.access.roles(userId, estateId);
    const allowed = roles.some((r) => MANAGERS.includes(r)) || (roles.includes('EXECUTOR') && EXECUTOR_CATEGORIES.includes(category));
    if (!allowed) {
      await this.access.denied(userId, estateId, 'upload a document');
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'You are not authorised to upload this kind of document to this estate');
    }

    const { name, mime } = await this.validateFile(userId, file);
    const encrypted = await this.crypto.encryptEnvelope(file!.buffer);
    const objectKey = randomBytes(24).toString('hex');
    await this.storage.putObject(objectKey, encrypted.encryptedContent);

    try {
      const doc = await this.prisma.$transaction(async (tx) => {
        const created = await tx.document.create({
          data: {
            estateId: estateId!,
            versionId: target.versionId,
            activationCaseId: target.activationCaseId,
            category,
            sensitive: SENSITIVE.includes(category),
            objectKey,
            originalName: name,
            mimeType: mime,
            sizeBytes: file!.buffer.length,
            status: 'SCANNING',
            sha256: encrypted.sha256,
            encryptedDek: encrypted.encryptedDek,
            dekIv: encrypted.dekIv,
            authTag: encrypted.authTag,
            keyId: encrypted.keyId,
            uploadedBy: userId,
          },
        });
        if (target.assetId) await tx.assetDocument.create({ data: { assetId: target.assetId, documentId: created.id } });
        await this.outbox.add(tx, 'DOCUMENT', created.id, 'UPLOADED');
        await this.audit.log({ actorId: userId, estateId, eventType: 'DOCUMENT_UPLOADED', resourceType: 'DOCUMENT', resourceId: created.id, metadata: { category, sha256: created.sha256, sizeBytes: created.sizeBytes } }, tx);
        return created;
      });
      return toDocumentDto(doc);
    } catch (err) {
      await this.storage.deleteObject(objectKey).catch(() => undefined);
      metrics.inc('dw_upload_failures_total', { reason: 'PERSIST_FAILED' });
      throw err;
    }
  }

  /**
   * Queue consumer (document-scan). Decrypts, scans and releases the document
   * (AVAILABLE) or keeps it quarantined. Idempotent on status.
   */
  async processScan(documentId: string) {
    const doc = await this.prisma.document.findUnique({ where: { id: documentId } });
    if (!doc || doc.status !== 'SCANNING') return;

    let result;
    try {
      const plaintext = await this.crypto.decryptEnvelope(await this.storage.getObject(doc.objectKey), doc);
      result = await this.scanner.scan(plaintext);
    } catch (err: any) {
      metrics.inc('dw_scan_failures_total', { reason: 'SCAN_ERROR' });
      throw err; // retried by the queue; the document stays quarantined meanwhile
    }

    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.document.updateMany({
        where: { id: doc.id, status: 'SCANNING' },
        data: result.clean ? { status: 'AVAILABLE', scanResult: 'CLEAN', scannedAt: new Date() } : { status: 'QUARANTINED', scanResult: result.threat ?? 'THREAT', scannedAt: new Date() },
      });
      if (moved.count === 0) return;
      if (doc.versionId) await this.wills.refreshReadiness(tx, doc.versionId);
      if (!result.clean) {
        await this.notifications.notify(tx, { userId: doc.uploadedBy, estateId: doc.estateId, type: 'SECURITY_ALERT', category: 'SECURITY', priority: 'CRITICAL', subject: 'An uploaded document was quarantined', message: 'A document you uploaded failed the security scan and has been quarantined.', linkPath: '/testator/documents', dedupeKey: `quarantine:${doc.id}` });
      }
      await this.audit.log({ estateId: doc.estateId, eventType: result.clean ? 'DOCUMENT_VERIFIED' : 'DOCUMENT_QUARANTINED', resourceType: 'DOCUMENT', resourceId: doc.id, metadata: { scanner: this.scanner.scanner.name, result: result.clean ? 'CLEAN' : result.threat } }, tx);
    });
    if (result.clean && this.ipfs) await this.mirrorToIpfs(doc);
    if (!result.clean) {
      metrics.inc('dw_scan_failures_total', { reason: 'THREAT' });
      await this.audit.security('HIGH', 'MALWARE_DETECTED', `Document ${doc.id} quarantined: ${result.threat}`, { userId: doc.uploadedBy });
    }
  }

  /**
   * Pins the stored ciphertext to IPFS. Best effort: the vault copy is the
   * source of truth, so a failed pin is logged and never blocks the document.
   * ponytail: no re-pin sweep; add one if anything starts relying on the CID.
   */
  private async mirrorToIpfs(doc: { id: string; estateId: string; objectKey: string }) {
    try {
      const cid = await this.ipfs!.add(await this.storage.getObject(doc.objectKey));
      await this.prisma.document.update({ where: { id: doc.id }, data: { ipfsCid: cid } });
      await this.audit.log({ estateId: doc.estateId, eventType: 'DOCUMENT_IPFS_PINNED', resourceType: 'DOCUMENT', resourceId: doc.id, metadata: { cid, provider: this.ipfs!.name } });
    } catch (err: any) {
      this.logger.warn(`IPFS mirror failed for ${doc.id}: ${err.message}`);
    }
  }

  // ───────────────────────── Authorisation ─────────────────────────

  /**
   * Download / read authorisation: authenticated user + active estate
   * membership + role/ownership scope + workflow state, OR a live access
   * grant. Membership alone is not enough for witnesses and beneficiaries.
   */
  private async canAccess(userId: string, doc: Document, roles: RoleType[]): Promise<boolean> {
    if (roles.length === 0) return false; // revoked or never a member: grants do not help
    if (roles.some((r) => MANAGERS.includes(r))) return true;
    if (doc.uploadedBy === userId) return true;
    if (roles.includes('EXECUTOR')) {
      if (EXECUTOR_CATEGORIES.includes(doc.category as DocumentCategory)) return true;
      if (await this.access.inSettlement(doc.estateId)) return true;
    }
    return this.access.hasGrant(userId, 'DOCUMENT', doc.id, ['READ', 'DOWNLOAD']);
  }

  private async load(userId: string, documentId: string, action: string) {
    const doc = await this.prisma.document.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Document not found');
    const roles = await this.access.roles(userId, doc.estateId);
    if (!(await this.canAccess(userId, doc, roles))) {
      await this.audit.security('MEDIUM', 'UNAUTHORIZED_DOCUMENT_ACCESS', `Denied attempt to ${action} document ${documentId}`, { userId, metadata: { estateId: doc.estateId } });
      throw new ForbiddenException('ESTATE_ACCESS_DENIED', 'You are not authorised to access this document');
    }
    return doc;
  }

  // ───────────────────────── Read / download ─────────────────────────

  async list(userId: string, estateId: string, opts: { limit?: number; cursor?: string; category?: string }) {
    const roles = await this.access.require(userId, estateId, undefined, 'view estate documents');
    const manager = roles.some((r) => MANAGERS.includes(r));
    const executorAll = roles.includes('EXECUTOR') && (await this.access.inSettlement(estateId));

    let scope: Prisma.DocumentWhereInput = {};
    if (!manager && !executorAll) {
      const grants = await this.prisma.accessGrant.findMany({ where: { userId, estateId, resourceType: 'DOCUMENT', status: 'ACTIVE', expiresAt: { gt: new Date() } }, select: { resourceId: true } });
      scope = { OR: [{ uploadedBy: userId }, { id: { in: grants.map((g) => g.resourceId) } }, ...(roles.includes('EXECUTOR') ? [{ category: { in: EXECUTOR_CATEGORIES as unknown as string[] } }] : [])] };
    }
    const take = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const rows = await this.prisma.document.findMany({
      where: { estateId, status: { not: 'ARCHIVED' }, ...(opts.category ? { category: opts.category } : {}), ...scope },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take);
    return { items: items.map(toDocumentDto), nextCursor: rows.length > take ? items[items.length - 1].id : null };
  }

  async get(userId: string, documentId: string) {
    return toDocumentDto(await this.load(userId, documentId, 'view'));
  }

  /** Decrypts and verifies; throws DOCUMENT_INTEGRITY_FAILED on any mismatch. */
  private async readVerified(doc: Document): Promise<Buffer> {
    let plaintext: Buffer;
    try {
      plaintext = await this.crypto.decryptEnvelope(await this.storage.getObject(doc.objectKey), doc);
    } catch {
      await this.audit.security('CRITICAL', 'DOCUMENT_INTEGRITY_FAILED', `Stored object for document ${doc.id} failed authenticated decryption`);
      throw new DomainException('DOCUMENT_INTEGRITY_FAILED', 'Document integrity check failed: the stored object has been altered or is unreadable', 422);
    }
    if (this.crypto.sha256(plaintext) !== doc.sha256) {
      await this.audit.security('CRITICAL', 'DOCUMENT_INTEGRITY_FAILED', `SHA-256 mismatch for document ${doc.id}`);
      throw new DomainException('DOCUMENT_INTEGRITY_FAILED', 'Document integrity check failed: content does not match its recorded SHA-256', 422);
    }
    return plaintext;
  }

  /** Authorised streaming download. Storage credentials never reach the client. */
  async download(user: AuthUser, documentId: string) {
    const doc = await this.load(user.id, documentId, 'download');
    if (doc.status === 'QUARANTINED') throw new ForbiddenException('DOCUMENT_QUARANTINED', 'This document is quarantined and cannot be downloaded');
    if (doc.status !== 'AVAILABLE') throw new ConflictException('DOCUMENT_NOT_AVAILABLE', `This document is ${doc.status.toLowerCase()} and not yet available`);
    if (doc.sensitive) assertStepUp(user);

    const buffer = await this.readVerified(doc);
    await this.audit.log({ actorId: user.id, estateId: doc.estateId, eventType: 'DOCUMENT_DOWNLOADED', resourceType: 'DOCUMENT', resourceId: doc.id, metadata: { category: doc.category, stepUp: user.stepUp } });

    const recent = await this.prisma.auditEvent.count({ where: { actorId: user.id, eventType: 'DOCUMENT_DOWNLOADED', occurredAt: { gt: new Date(Date.now() - 10 * 60 * 1000) } } });
    if (recent === 30) await this.audit.security('MEDIUM', 'EXCESSIVE_DOWNLOADS', '30 document downloads in ten minutes', { userId: user.id });

    return { buffer, fileName: doc.originalName, mimeType: doc.mimeType, sha256: doc.sha256 };
  }

  /**
   * verifyDocumentIntegrity: recomputes the SHA-256 of the stored object and
   * compares it with the recorded hash. One changed byte makes this fail.
   */
  async verifyIntegrity(userId: string | null, documentId: string) {
    const doc = userId ? await this.load(userId, documentId, 'verify') : await this.prisma.document.findUnique({ where: { id: documentId } });
    if (!doc) throw new NotFoundException('Document not found');
    let actualSha256: string | null = null;
    let reason = 'Integrity verified';
    try {
      actualSha256 = this.crypto.sha256(await this.crypto.decryptEnvelope(await this.storage.getObject(doc.objectKey), doc));
      if (actualSha256 !== doc.sha256) reason = 'SHA-256 mismatch: stored content differs from the recorded hash';
    } catch {
      reason = 'Authenticated decryption failed: the stored object was altered or is missing';
    }
    const verified = actualSha256 === doc.sha256;
    if (!verified) await this.audit.security('CRITICAL', 'DOCUMENT_INTEGRITY_FAILED', `Verification failed for document ${doc.id}: ${reason}`);
    await this.audit.log({ actorId: userId, estateId: doc.estateId, eventType: verified ? 'DOCUMENT_INTEGRITY_VERIFIED' : 'DOCUMENT_INTEGRITY_FAILED', resourceType: 'DOCUMENT', resourceId: doc.id });
    return { documentId, verified, recordedSha256: doc.sha256, actualSha256, reason, verifiedAt: new Date() };
  }

  /** Scheduled sweep (hashing queue): re-verifies a rolling sample of documents. */
  async integritySweep(sample = 25) {
    const docs = await this.prisma.document.findMany({ where: { status: 'AVAILABLE' }, orderBy: { updatedAt: 'asc' }, take: sample, select: { id: true } });
    let failed = 0;
    for (const d of docs) {
      const res = await this.verifyIntegrity(null, d.id);
      if (!res.verified) failed += 1;
      await this.prisma.document.update({ where: { id: d.id }, data: { updatedAt: new Date() } });
    }
    return { checked: docs.length, failed };
  }

  async archive(userId: string, documentId: string) {
    const doc = await this.prisma.document.findUnique({ where: { id: documentId }, include: { version: { select: { sha256: true } } } });
    if (!doc) throw new NotFoundException('Document not found');
    await this.access.require(userId, doc.estateId, ['TESTATOR'], 'archive documents');
    if (doc.version?.sha256) throw new ConflictException('WILL_FINALIZED', 'Documents that belong to a finalized version cannot be archived');
    await this.prisma.$transaction(async (tx) => {
      await tx.document.update({ where: { id: documentId }, data: { status: 'ARCHIVED' } });
      if (doc.versionId) await this.wills.refreshReadiness(tx, doc.versionId);
      await this.audit.log({ actorId: userId, estateId: doc.estateId, eventType: 'DOCUMENT_ARCHIVED', resourceType: 'DOCUMENT', resourceId: documentId }, tx);
    });
    return { id: documentId, status: 'ARCHIVED' };
  }

  /**
   * Exceptional platform-admin access. Never routine: requires a written
   * reason and step-up (enforced by the controller), is always audited as
   * ADMIN_ACCESS, raises a security event and notifies the estate owner.
   */
  async adminExceptionalAccess(admin: AuthUser, documentId: string, reason: string) {
    const doc = await this.prisma.document.findUnique({ where: { id: documentId }, include: { estate: { select: { ownerId: true } } } });
    if (!doc) throw new NotFoundException('Document not found');
    await this.prisma.$transaction(async (tx) => {
      await this.notifications.notify(tx, { userId: doc.estate.ownerId, estateId: doc.estateId, type: 'SECURITY_ALERT', category: 'SECURITY', priority: 'CRITICAL', subject: 'Exceptional administrative access to a document', message: 'A platform administrator accessed a document in your estate under the exceptional-access procedure. The access and its stated reason are recorded in your audit trail.', linkPath: '/testator/activity', dedupeKey: `admin-access:${doc.id}:${Date.now()}` });
      await this.audit.log({ actorId: admin.id, estateId: doc.estateId, eventType: 'ADMIN_ACCESS', resourceType: 'DOCUMENT', resourceId: doc.id, metadata: { reason, exceptional: true } }, tx);
    });
    await this.audit.security('HIGH', 'ADMIN_EXCEPTIONAL_ACCESS', `Administrator accessed document ${doc.id}`, { userId: admin.id, metadata: { reason } });
    if (doc.status !== 'AVAILABLE') throw new ConflictException('DOCUMENT_NOT_AVAILABLE', `This document is ${doc.status.toLowerCase()}`);
    const buffer = await this.readVerified(doc);
    return { buffer, fileName: doc.originalName, mimeType: doc.mimeType, sha256: doc.sha256 };
  }
}
