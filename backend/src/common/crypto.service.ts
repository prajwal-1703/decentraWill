import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import * as argon2 from 'argon2';
import { DecryptCommand, EncryptCommand, KMSClient } from '@aws-sdk/client-kms';
import { config } from '../config/configuration';

/** Deterministic JSON: object keys sorted recursively, Dates as ISO strings. */
export function canonicalJson(value: unknown): string {
  const normalise = (v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'bigint') return v.toString();
    if (Array.isArray(v)) return v.map(normalise);
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as object).sort()) {
        const child = (v as Record<string, unknown>)[key];
        if (child !== undefined) out[key] = normalise(child);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(normalise(value));
}

export interface WrappedKey {
  encryptedDek: string; // base64
  dekIv: string; // base64
  authTag: string; // base64
  keyId: string;
}

/**
 * Wraps / unwraps per-document data-encryption keys. The master key never
 * touches PostgreSQL. Swap the implementation for AWS KMS / an HSM without
 * changing any caller.
 */
export interface KeyProvider {
  readonly keyId: string;
  wrap(dek: Buffer): Promise<WrappedKey>;
  unwrap(wrapped: WrappedKey): Promise<Buffer>;
}

/** Local master key from the environment. Development and home-server use. */
export class DevelopmentKeyProvider implements KeyProvider {
  readonly keyId = 'dev-master-v1';
  private readonly masterKey: Buffer;

  constructor(masterKeyHex: string) {
    this.masterKey = Buffer.from(masterKeyHex, 'hex');
    if (this.masterKey.length !== 32) throw new Error('Master key must be 32 bytes');
  }

  async wrap(dek: Buffer): Promise<WrappedKey> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);
    const wrapped = Buffer.concat([cipher.update(dek), cipher.final()]);
    return {
      encryptedDek: wrapped.toString('base64'),
      dekIv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      keyId: this.keyId,
    };
  }

  async unwrap(w: WrappedKey): Promise<Buffer> {
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, Buffer.from(w.dekIv, 'base64'));
    decipher.setAuthTag(Buffer.from(w.authTag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(w.encryptedDek, 'base64')), decipher.final()]);
  }
}

/**
 * AWS KMS (or any KMS speaking its API, e.g. LocalStack). The DEK is wrapped by
 * kms:Encrypt under a customer key and an encryption context, so a stolen
 * database row is useless without both KMS access and the context. KMS output
 * is already authenticated, so dekIv/authTag stay empty.
 */
export class KmsKeyProvider implements KeyProvider {
  private static readonly CONTEXT = { purpose: 'decentrawill-document-dek' };

  constructor(
    readonly keyId: string,
    private readonly client: Pick<KMSClient, 'send'> = new KMSClient({ region: config.encryption.kmsRegion, ...(config.encryption.kmsEndpoint ? { endpoint: config.encryption.kmsEndpoint } : {}) }),
  ) {
    if (!keyId) throw new Error('KEY_PROVIDER=kms requires KMS_KEY_ID');
  }

  async wrap(dek: Buffer): Promise<WrappedKey> {
    const out = await this.client.send(new EncryptCommand({ KeyId: this.keyId, Plaintext: dek, EncryptionContext: KmsKeyProvider.CONTEXT }));
    if (!out.CiphertextBlob) throw new Error('KMS Encrypt returned no ciphertext');
    return { encryptedDek: Buffer.from(out.CiphertextBlob).toString('base64'), dekIv: '', authTag: '', keyId: this.keyId };
  }

  async unwrap(w: WrappedKey): Promise<Buffer> {
    const out = await this.client.send(new DecryptCommand({ KeyId: w.keyId, CiphertextBlob: Buffer.from(w.encryptedDek, 'base64'), EncryptionContext: KmsKeyProvider.CONTEXT }));
    if (!out.Plaintext) throw new Error('KMS Decrypt returned no plaintext');
    return Buffer.from(out.Plaintext);
  }
}

export interface EncryptedDocument extends WrappedKey {
  /** [12-byte IV][16-byte GCM tag][ciphertext] */
  encryptedContent: Buffer;
  sha256: string;
}

@Injectable()
export class CryptoService {
  private readonly devKeys = new DevelopmentKeyProvider(config.encryption.masterKey);
  /** Wraps new DEKs. Unwrapping follows each document's keyId, so switching to KMS keeps older documents readable. */
  private keys: KeyProvider = config.encryption.keyProvider === 'kms' ? new KmsKeyProvider(config.encryption.kmsKeyId) : this.devKeys;

  // ── Passwords (Argon2id) ──
  hashPassword(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id });
  }

  async verifyPassword(hash: string, plain: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plain);
    } catch {
      return false;
    }
  }

  // ── Hashing ──
  sha256(data: Buffer | string): string {
    return crypto.createHash('sha256').update(data).digest('hex');
  }

  /** SHA-256 over the canonical JSON form of a value. */
  hashCanonical(value: unknown): string {
    return this.sha256(canonicalJson(value));
  }

  hmacSha256(secret: string, data: string): string {
    return crypto.createHmac('sha256', secret).update(data).digest('hex');
  }

  safeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  // ── Envelope encryption (AES-256-GCM, per-document DEK) ──
  async encryptEnvelope(plaintext: Buffer): Promise<EncryptedDocument> {
    const dek = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const encryptedContent = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    const wrapped = await this.keys.wrap(dek);
    dek.fill(0);
    return { encryptedContent, sha256: this.sha256(plaintext), ...wrapped };
  }

  /** Throws if the ciphertext, tag or wrapped key has been altered. */
  async decryptEnvelope(encryptedContent: Buffer, wrapped: WrappedKey): Promise<Buffer> {
    if (encryptedContent.length < 28) throw new Error('Encrypted object is truncated');
    const dek = await (wrapped.keyId === this.devKeys.keyId ? this.devKeys : this.keys).unwrap(wrapped);
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, encryptedContent.subarray(0, 12));
    decipher.setAuthTag(encryptedContent.subarray(12, 28));
    const plaintext = Buffer.concat([decipher.update(encryptedContent.subarray(28)), decipher.final()]);
    dek.fill(0);
    return plaintext;
  }

  // ── Audit chain: currentHash = SHA256(previousHash + canonicalEvent) ──
  calculateAuditHash(previousHash: string, event: Record<string, unknown>): string {
    return this.sha256(previousHash + canonicalJson(event));
  }

  // ── Random secrets ──
  generateSecureToken(bytes = 32): string {
    return crypto.randomBytes(bytes).toString('hex');
  }

  /** Seals a small secret (e.g. a TOTP seed) with the key provider; store the result as JSON. */
  async sealSecret(plain: string): Promise<WrappedKey> {
    return this.keys.wrap(Buffer.from(plain, 'utf8'));
  }

  async openSecret(sealed: WrappedKey): Promise<string> {
    return (await (sealed.keyId === this.devKeys.keyId ? this.devKeys : this.keys).unwrap(sealed)).toString('utf8');
  }

  generateNumericCode(digits = 6): string {
    return crypto.randomInt(0, 10 ** digits).toString().padStart(digits, '0');
  }
}
