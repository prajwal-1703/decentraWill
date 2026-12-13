import * as nodeCrypto from 'crypto';
import { CryptoService, DevelopmentKeyProvider, KmsKeyProvider, canonicalJson } from '../../src/common/crypto.service';

describe('CryptoService', () => {
  const crypto = new CryptoService();

  it('SHA-256 is deterministic and matches the known vector', () => {
    expect(crypto.sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(crypto.sha256(Buffer.from('abc'))).toBe(crypto.sha256('abc'));
  });

  it('canonical JSON is independent of key order and covers nested values', () => {
    const a = { b: 1, a: { y: [1, { q: 2, p: 1 }], x: new Date('2026-01-01T00:00:00Z') } };
    const b = { a: { x: new Date('2026-01-01T00:00:00Z'), y: [1, { p: 1, q: 2 }] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(crypto.hashCanonical(a)).toBe(crypto.hashCanonical(b));
    // A change deep inside nested data changes the hash (the old implementation dropped nested keys).
    expect(crypto.hashCanonical({ m: { secret: 1 } })).not.toBe(crypto.hashCanonical({ m: { secret: 2 } }));
    expect(crypto.hashCanonical([1, 2])).not.toBe(crypto.hashCanonical([2, 1])); // array order is significant
  });

  it('envelope encryption round-trips and uses a fresh DEK and IV each time', async () => {
    const plaintext = Buffer.from('Last will and testament - confidential');
    const one = await crypto.encryptEnvelope(plaintext);
    const two = await crypto.encryptEnvelope(plaintext);
    expect(one.sha256).toBe(crypto.sha256(plaintext));
    expect(one.encryptedContent.includes(plaintext)).toBe(false);
    expect(one.encryptedContent.equals(two.encryptedContent)).toBe(false);
    expect(one.encryptedDek).not.toBe(two.encryptedDek);
    expect(one.keyId).toBe('dev-master-v1');
    expect((await crypto.decryptEnvelope(one.encryptedContent, one)).equals(plaintext)).toBe(true);
  });

  it('any single-byte change to ciphertext, tag, IV or wrapped key is detected', async () => {
    const enc = await crypto.encryptEnvelope(Buffer.from('integrity matters'));
    for (const index of [0, 12, 28, enc.encryptedContent.length - 1]) {
      const tampered = Buffer.from(enc.encryptedContent);
      tampered[index] ^= 0x01;
      await expect(crypto.decryptEnvelope(tampered, enc)).rejects.toThrow();
    }
    const badDek = Buffer.from(enc.encryptedDek, 'base64');
    badDek[0] ^= 0x01;
    await expect(crypto.decryptEnvelope(enc.encryptedContent, { ...enc, encryptedDek: badDek.toString('base64') })).rejects.toThrow();
    await expect(crypto.decryptEnvelope(enc.encryptedContent.subarray(0, 10), enc)).rejects.toThrow();
  });

  it('a different master key cannot unwrap the DEK', async () => {
    const k1 = new DevelopmentKeyProvider('11'.repeat(32));
    const k2 = new DevelopmentKeyProvider('22'.repeat(32));
    const wrapped = await k1.wrap(Buffer.alloc(32, 7));
    expect((await k1.unwrap(wrapped)).equals(Buffer.alloc(32, 7))).toBe(true);
    await expect(k2.unwrap(wrapped)).rejects.toThrow();
    expect(() => new DevelopmentKeyProvider('abcd')).toThrow();
  });

  it('KMS wraps new DEKs under an encryption context, and dev-key documents stay readable after the switch', async () => {
    // Stand-in for AWS KMS: binds the encryption context as AAD, like the real service.
    const kek = nodeCrypto.randomBytes(32);
    const calls: any[] = [];
    const fakeKms = {
      async send(cmd: any) {
        calls.push(cmd);
        const aad = Buffer.from(JSON.stringify(cmd.input.EncryptionContext ?? {}));
        if (cmd.constructor.name === 'EncryptCommand') {
          const iv = nodeCrypto.randomBytes(12);
          const c = nodeCrypto.createCipheriv('aes-256-gcm', kek, iv).setAAD(aad);
          const body = Buffer.concat([c.update(cmd.input.Plaintext), c.final()]);
          return { CiphertextBlob: Buffer.concat([iv, c.getAuthTag(), body]) };
        }
        const blob = Buffer.from(cmd.input.CiphertextBlob);
        const d = nodeCrypto.createDecipheriv('aes-256-gcm', kek, blob.subarray(0, 12)).setAAD(aad);
        d.setAuthTag(blob.subarray(12, 28));
        return { Plaintext: Buffer.concat([d.update(blob.subarray(28)), d.final()]) };
      },
    };
    const svc = new CryptoService();
    const before = await svc.encryptEnvelope(Buffer.from('written with the dev key'));
    (svc as any).keys = new KmsKeyProvider('arn:aws:kms:us-east-1:000000000000:key/test', fakeKms as any);

    const after = await svc.encryptEnvelope(Buffer.from('written with KMS'));
    expect(after.keyId).toContain(':key/test');
    expect(calls[0].input.EncryptionContext).toEqual({ purpose: 'decentrawill-document-dek' });
    expect((await svc.decryptEnvelope(after.encryptedContent, after)).toString()).toBe('written with KMS');
    expect((await svc.decryptEnvelope(before.encryptedContent, before)).toString()).toBe('written with the dev key');
    const tampered = Buffer.from(after.encryptedDek, 'base64');
    tampered[20] ^= 1;
    await expect(svc.decryptEnvelope(after.encryptedContent, { ...after, encryptedDek: tampered.toString('base64') })).rejects.toThrow();
    expect(() => new KmsKeyProvider('', fakeKms as any)).toThrow(/KMS_KEY_ID/);
  });

  it('passwords are hashed with Argon2id and verified in constant-time fashion', async () => {
    const hash = await crypto.hashPassword('CorrectHorse42!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).not.toContain('CorrectHorse42');
    expect(await crypto.verifyPassword(hash, 'CorrectHorse42!')).toBe(true);
    expect(await crypto.verifyPassword(hash, 'correcthorse42!')).toBe(false);
    expect(await crypto.verifyPassword('not-a-hash', 'x')).toBe(false);
    expect(crypto.safeEqual('abc', 'abc')).toBe(true);
    expect(crypto.safeEqual('abc', 'abd')).toBe(false);
    expect(crypto.safeEqual('abc', 'abcd')).toBe(false);
  });

  it('audit hash chains: currentHash = SHA256(previousHash + canonicalEvent)', () => {
    const event = { eventType: 'X', metadata: { b: 2, a: 1 } };
    const h1 = crypto.calculateAuditHash('0'.repeat(64), event);
    expect(h1).toBe(crypto.sha256('0'.repeat(64) + canonicalJson(event)));
    expect(crypto.calculateAuditHash('0'.repeat(64), { eventType: 'X', metadata: { a: 1, b: 2 } })).toBe(h1);
    expect(crypto.calculateAuditHash(h1, event)).not.toBe(h1);
    expect(crypto.calculateAuditHash('0'.repeat(64), { eventType: 'X', metadata: { a: 1, b: 3 } })).not.toBe(h1);
  });

  it('random tokens are high-entropy and unique', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => crypto.generateSecureToken(32)));
    expect(tokens.size).toBe(200);
    expect([...tokens][0]).toMatch(/^[0-9a-f]{64}$/);
    expect(crypto.generateNumericCode(6)).toMatch(/^\d{6}$/);
  });
});

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC 6238 SHA-1 test vectors and accepts ±1 step of drift only', () => {
    const { base32Encode, base32Decode, totpCode, verifyTotp } = require('../../src/common/totp');
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    // RFC 6238 Appendix B (last 6 digits of the 8-digit vectors).
    expect(totpCode(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpCode(secret, Math.floor(2000000000 / 30))).toBe('279037');
    const now = 1111111109 * 1000;
    expect(verifyTotp(secret, '081804', now)).toBe(Math.floor(1111111109 / 30));
    expect(verifyTotp(secret, '081804', now + 30_000)).not.toBeNull();
    expect(verifyTotp(secret, '081804', now + 90_000)).toBeNull();
    expect(verifyTotp(secret, '12345', now)).toBeNull();
  });
});
