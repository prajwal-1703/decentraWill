/** MFA (TOTP + recovery codes), phone/SMS OTP, passkeys, OAuth sign-in, e-signature attestations and global search. */
import * as crypto from 'crypto';
import { Ctx, Estate, PASSWORD, TestUser, auth, buildEstate, drain, login, newUser, readMailbox, start, stepUp, uploadPdf } from '../helpers';
import { base32Decode, totpCode, TOTP_PERIOD } from '../../src/common/totp';
import { MockESignProvider } from '../../src/modules/attestations/esign.provider';

const b64u = (b: Buffer) => b.toString('base64url');

// ── Minimal CBOR encoder (enough for a WebAuthn "none" attestation) ──
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) =>
    Buffer.from(n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v as object);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, val]) => [cbor(k), cbor(val)])]);
}

/** A software passkey: an ES256 key pair speaking the WebAuthn wire format. */
class SoftAuthenticator {
  private readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly credentialId = crypto.randomBytes(16);
  private counter = 0;
  constructor(private readonly origin = 'http://localhost:3000', private readonly rpId = 'localhost') {}

  private clientData(type: string, challenge: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
  }

  create(options: { challenge: string }) {
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([crypto.createHash('sha256').update(this.rpId).digest(), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, this.credentialId, cose]);
    return {
      id: b64u(this.credentialId),
      rawId: b64u(this.credentialId),
      type: 'public-key',
      response: { clientDataJSON: b64u(this.clientData('webauthn.create', options.challenge)), attestationObject: b64u(cbor({ fmt: 'none', attStmt: {}, authData })), transports: ['internal'] },
      clientExtensionResults: {},
    };
  }

  get(options: { challenge: string }, flags = 0x05) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(++this.counter);
    const authData = Buffer.concat([crypto.createHash('sha256').update(this.rpId).digest(), Buffer.from([flags]), counter]);
    const clientDataJSON = this.clientData('webauthn.get', options.challenge);
    const signature = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientDataJSON).digest()]), this.keys.privateKey);
    return {
      id: b64u(this.credentialId),
      rawId: b64u(this.credentialId),
      type: 'public-key',
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature) },
      clientExtensionResults: {},
    };
  }
}

describe('Authentication extensions, e-signature and search', () => {
  let ctx: Ctx;
  const api = () => ctx.http;
  const step = (offset = 0) => Math.floor(Date.now() / 1000 / TOTP_PERIOD) + offset;

  beforeAll(async () => {
    ctx = await start();
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('authenticator app (TOTP) and recovery codes', () => {
    let u: TestUser;
    let secret: string;
    let recoveryCodes: string[];

    beforeAll(async () => {
      u = await newUser(ctx, 'totp');
    });

    it('setup needs step-up, and stays inactive until a valid code confirms it', async () => {
      await api().post('/api/v1/auth/mfa/totp/setup').set(auth(u)).expect(403);
      const setup = await api().post('/api/v1/auth/mfa/totp/setup').set(auth(u, await stepUp(ctx, u))).expect(200);
      secret = setup.body.secret;
      expect(base32Decode(secret)).toHaveLength(20);
      expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/DecentraWill/);
      expect((await login(ctx, u.email)).token).toBeTruthy(); // still a one-step login

      await api().post('/api/v1/auth/mfa/totp/enable').set(auth(u)).send({ code: '000000' }).expect(401);
      const enabled = await api().post('/api/v1/auth/mfa/totp/enable').set(auth(u)).send({ code: totpCode(secret, step()) }).expect(200);
      recoveryCodes = enabled.body.recoveryCodes;
      expect(recoveryCodes).toHaveLength(10);
      const me = await api().get('/api/v1/auth/me').set(auth(u)).expect(200);
      expect(me.body.security).toMatchObject({ totpEnabled: true, recoveryCodesRemaining: 10 });
    });

    it('password sign-in then requires a code; wrong, replayed and exhausted codes are rejected', async () => {
      const first = await api().post('/api/v1/auth/login').send({ email: u.email, password: PASSWORD }).expect(200);
      expect(first.body).toMatchObject({ mfaRequired: true, methods: ['TOTP', 'RECOVERY_CODE'] });
      expect(first.body.accessToken).toBeUndefined();

      await api().post('/api/v1/auth/login/mfa').send({ mfaToken: first.body.mfaToken, code: '123456' }).expect(401);
      const code = totpCode(secret, step(1));
      const ok = await api().post('/api/v1/auth/login/mfa').send({ mfaToken: first.body.mfaToken, code }).expect(200);
      expect(ok.body.accessToken).toBeTruthy();
      await api().post('/api/v1/auth/login/mfa').send({ mfaToken: first.body.mfaToken, code }).expect(401); // mfaToken used

      const again = await api().post('/api/v1/auth/login').send({ email: u.email, password: PASSWORD }).expect(200);
      const replay = await api().post('/api/v1/auth/login/mfa').send({ mfaToken: again.body.mfaToken, code }).expect(401); // same time step
      expect(replay.body.code).toBe('MFA_CODE_INVALID');
      for (let i = 0; i < 4; i++) await api().post('/api/v1/auth/login/mfa').send({ mfaToken: again.body.mfaToken, code: '999999' }).expect(401);
      const burnt = await api().post('/api/v1/auth/login/mfa').send({ mfaToken: again.body.mfaToken, code: totpCode(secret, step(-1)) }).expect(401);
      expect(burnt.body.code).toBe('AUTH_TOKEN_INVALID');
    });

    it('a recovery code works exactly once', async () => {
      const [code] = recoveryCodes;
      const t1 = await api().post('/api/v1/auth/login').send({ email: u.email, password: PASSWORD });
      await api().post('/api/v1/auth/login/mfa').send({ mfaToken: t1.body.mfaToken, method: 'RECOVERY_CODE', code }).expect(200);
      const t2 = await api().post('/api/v1/auth/login').send({ email: u.email, password: PASSWORD });
      await api().post('/api/v1/auth/login/mfa').send({ mfaToken: t2.body.mfaToken, method: 'RECOVERY_CODE', code }).expect(401);
    });

    it('TOTP works for step-up; disabling needs step-up and restores one-step login', async () => {
      const proof = await api().post('/api/v1/auth/step-up').set(auth(u)).send({ method: 'TOTP', verificationProof: totpCode(secret, step(-1)) }).expect(200);
      await api().post('/api/v1/auth/mfa/totp/disable').set(auth(u)).expect(403);
      await api().post('/api/v1/auth/mfa/totp/disable').set(auth(u, proof.body.stepUpToken)).expect(200);
      expect((await login(ctx, u.email)).token).toBeTruthy();
      expect(await ctx.prisma.oneTimeToken.count({ where: { userId: u.id, purpose: 'MFA_RECOVERY' } })).toBe(0);
    });
  });

  describe('support reset of two-step sign-in', () => {
    it('a platform admin can reset it with step-up and a reason; it signs the user out and restores one-step login', async () => {
      const u = await newUser(ctx, 'lostdevice');
      const setup = await api().post('/api/v1/auth/mfa/totp/setup').set(auth(u, await stepUp(ctx, u))).expect(200);
      await api().post('/api/v1/auth/mfa/totp/enable').set(auth(u)).send({ code: totpCode(setup.body.secret, step()) }).expect(200);

      const adminEmail = `admin.${crypto.randomUUID().slice(0, 8)}@test.example`;
      const hash = (await ctx.prisma.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash;
      await ctx.prisma.user.create({ data: { email: adminEmail, passwordHash: hash, status: 'ACTIVE', emailVerified: true, isPlatformAdmin: true } });
      const admin = await login(ctx, adminEmail);
      const body = { action: 'RESET_MFA', reason: 'Identity confirmed by video call; device lost' };

      await api().post(`/api/v1/admin/users/${u.id}/status`).set(auth(u, await stepUp(ctx, u))).send(body).expect(403); // not an admin
      await api().post(`/api/v1/admin/users/${u.id}/status`).set(auth(admin)).send(body).expect(403); // no step-up
      await api().post(`/api/v1/admin/users/${u.id}/status`).set(auth(admin, await stepUp(ctx, admin))).send(body).expect(200);

      await api().get('/api/v1/auth/me').set(auth(u)).expect(401); // sessions revoked
      const again = await login(ctx, u.email);
      expect((await api().get('/api/v1/auth/me').set(auth(again))).body.security).toMatchObject({ totpEnabled: false, recoveryCodesRemaining: 0 });
    });
  });

  describe('phone verification and SMS codes', () => {
    it('verifies a phone by SMS, then accepts SMS step-up codes; changing the number clears verification', async () => {
      const u = await newUser(ctx, 'phone');
      const phone = `+1415${String(crypto.randomInt(1e6, 1e7))}`;
      await api().post('/api/v1/auth/phone/send-code').set(auth(u)).expect(400); // no number yet
      await api().post('/api/v1/auth/step-up/otp').set(auth(u)).send({ channel: 'SMS' }).expect(400);
      await api().patch('/api/v1/auth/me').set(auth(u)).send({ phone }).expect(200);

      const sent = await api().post('/api/v1/auth/phone/send-code').set(auth(u)).expect(202);
      expect(sent.body.phone.endsWith(phone.slice(-4))).toBe(true);
      const sms = readMailbox(ctx, phone);
      const code = /code is (\d{6})/.exec(sms[0].body)![1];
      await api().post('/api/v1/auth/phone/verify').set(auth(u)).send({ code: code === '000000' ? '111111' : '000000' }).expect(401);
      await api().post('/api/v1/auth/phone/verify').set(auth(u)).send({ code }).expect(200);
      expect((await api().get('/api/v1/auth/me').set(auth(u))).body.profile.phoneVerified).toBe(true);

      await api().post('/api/v1/auth/step-up/otp').set(auth(u)).send({ channel: 'SMS' }).expect(202);
      const otp = /code is (\d{6})/.exec(readMailbox(ctx, phone)[0].body)![1];
      await api().post('/api/v1/auth/step-up').set(auth(u)).send({ method: 'OTP', verificationProof: otp }).expect(200);

      await api().patch('/api/v1/auth/me').set(auth(u)).send({ phone: '+14155550000' }).expect(200);
      expect((await api().get('/api/v1/auth/me').set(auth(u))).body.profile.phoneVerified).toBe(false);
    });
  });

  describe('passkeys (WebAuthn)', () => {
    let u: TestUser;
    const device = new SoftAuthenticator();

    beforeAll(async () => {
      u = await newUser(ctx, 'passkey');
    });

    it('registers a passkey after step-up; a challenge cannot be reused or used by another account', async () => {
      await api().post('/api/v1/auth/passkeys/register-options').set(auth(u)).expect(403);
      const opts = await api().post('/api/v1/auth/passkeys/register-options').set(auth(u, await stepUp(ctx, u))).expect(200);
      expect(opts.body).toMatchObject({ rp: { id: 'localhost' }, authenticatorSelection: { userVerification: 'required' } });

      const other = await newUser(ctx, 'other');
      await api().post('/api/v1/auth/passkeys/register').set(auth(other)).send({ response: device.create(opts.body) }).expect(401);
      const created = await api().post('/api/v1/auth/passkeys/register').set(auth(u)).send({ response: device.create(opts.body), name: 'Test key' }).expect(201);
      expect(created.body.name).toBe('Test key');
      await api().post('/api/v1/auth/passkeys/register').set(auth(u)).send({ response: device.create(opts.body) }).expect(401); // challenge used
      expect((await api().get('/api/v1/auth/passkeys').set(auth(u))).body).toHaveLength(1);
    });

    it('signs in without a password; tampered, replayed and unverified assertions fail', async () => {
      const o1 = await api().post('/api/v1/auth/passkeys/login-options').expect(200);
      const assertion = device.get(o1.body.options);
      const signedIn = await api().post('/api/v1/auth/passkeys/login').send({ response: assertion, flowToken: o1.body.flowToken }).expect(200);
      expect(signedIn.body.user.id).toBe(u.id);
      await api().post('/api/v1/auth/passkeys/login').send({ response: assertion, flowToken: o1.body.flowToken }).expect(401); // replay

      const o2 = await api().post('/api/v1/auth/passkeys/login-options').expect(200);
      const bad = device.get(o2.body.options);
      bad.response.signature = b64u(Buffer.from(bad.response.signature, 'base64url').fill(1, 10, 12));
      await api().post('/api/v1/auth/passkeys/login').send({ response: bad, flowToken: o2.body.flowToken }).expect(401);

      const o3 = await api().post('/api/v1/auth/passkeys/login-options').expect(200);
      await api().post('/api/v1/auth/passkeys/login').send({ response: device.get(o3.body.options, 0x01), flowToken: o3.body.flowToken }).expect(401); // no user verification
      await api().post('/api/v1/auth/passkeys/login').send({ response: device.get(o3.body.options), flowToken: 'forged' }).expect(401);
    });

    it('works as a step-up method only for its owner', async () => {
      const opts = await api().post('/api/v1/auth/step-up/passkey-options').set(auth(u)).expect(200);
      expect(opts.body.options.allowCredentials).toHaveLength(1);
      const res = await api().post('/api/v1/auth/step-up').set(auth(u)).send({ method: 'PASSKEY', passkey: device.get(opts.body.options), flowToken: opts.body.flowToken }).expect(200);
      expect(res.body.stepUpToken).toBeTruthy();

      const other = await newUser(ctx, 'stranger');
      const forOther = await api().post('/api/v1/auth/passkeys/login-options').expect(200);
      await api().post('/api/v1/auth/step-up').set(auth(other)).send({ method: 'PASSKEY', passkey: device.get(forOther.body.options), flowToken: forOther.body.flowToken }).expect(401);
      await api().post('/api/v1/auth/step-up/passkey-options').set(auth(other)).expect(404);
    });
  });

  describe('dev endpoints removed & OAuth providers', () => {
    it('does not expose dev/mock endpoints or demo OAuth provider', async () => {
      expect((await api().get('/api/v1/auth/oauth/providers').expect(200)).body).toEqual([]);
      await api().post('/api/v1/auth/oauth/mock/start').expect(404);
      await api().get('/api/v1/dev/mailbox').query({ email: 'a@b.c' }).expect(404);
      await api().get('/api/v1/dev/sms').query({ phone: '+14155550100' }).expect(404);
      const u = await newUser(ctx, 'nodev');
      await api().post('/api/v1/kyc/mock-complete').set(auth(u)).send({ outcome: 'VERIFIED' }).expect(404);
    });
  });

  describe('e-signature and digital signature attestations', () => {
    let e: Estate;
    beforeAll(async () => {
      e = await buildEstate(ctx);
      await api().post(`/api/v1/versions/${e.versionId}/submit`).set(auth(e.testator)).expect(200);
    });
    const hashOf = async (u: TestUser) => (await api().get(`/api/v1/versions/${e.versionId}`).set(auth(u))).body.contentHash;

    it('stays PENDING until the provider\'s signed callback; forged and replayed callbacks change nothing', async () => {
      const req = await api().post(`/api/v1/versions/${e.versionId}/attestations`).set(auth(e.witness1)).send({ role: 'WITNESS', contentHash: await hashOf(e.witness1), confirmed: true, method: 'E_SIGN' }).expect(201);
      expect(req.body).toMatchObject({ status: 'PENDING', method: 'E_SIGN', envelopeId: expect.stringMatching(/^env_/) });

      const forged = JSON.stringify({ eventId: 'x', envelopeId: req.body.envelopeId, outcome: 'COMPLETED' });
      await api().post('/api/v1/webhooks/esign').set('content-type', 'application/json').set('x-esign-signature', '00'.repeat(32)).send(forged).expect(401);
      expect((await ctx.prisma.attestation.findUniqueOrThrow({ where: { id: req.body.id } })).status).toBe('PENDING');

      const provider = new MockESignProvider('dev-only-esign-webhook-secret');
      const signed = provider.signWebhook({ eventId: crypto.randomUUID(), envelopeId: req.body.envelopeId, outcome: 'COMPLETED' });
      const ok = await api().post('/api/v1/webhooks/esign').set('content-type', 'application/json').set('x-esign-signature', signed.signature).send(signed.rawBody).expect(202);
      expect(ok.body).toMatchObject({ duplicate: false, applied: true });
      const dup = await api().post('/api/v1/webhooks/esign').set('content-type', 'application/json').set('x-esign-signature', signed.signature).send(signed.rawBody).expect(202);
      expect(dup.body.duplicate).toBe(true);
      expect((await ctx.prisma.attestation.findUniqueOrThrow({ where: { id: req.body.id } })).status).toBe('ACCEPTED');
    });

    it('a signature completing after the draft changed does not count', async () => {
      const req = await api().post(`/api/v1/versions/${e.versionId}/attestations`).set(auth(e.witness2)).send({ role: 'WITNESS', contentHash: await hashOf(e.witness2), confirmed: true, method: 'E_SIGN' }).expect(201);
      await api().patch(`/api/v1/versions/${e.versionId}`).set(auth(e.testator)).send({ content: { testator: { fullName: 'Edited While Signing' } } }).expect(200);
      const provider = new MockESignProvider('dev-only-esign-webhook-secret');
      const signed = provider.signWebhook({ eventId: crypto.randomUUID(), envelopeId: req.body.envelopeId, outcome: 'COMPLETED' });
      await api().post('/api/v1/webhooks/esign').set('content-type', 'application/json').set('x-esign-signature', signed.signature).send(signed.rawBody).expect(202);
      const row = await ctx.prisma.attestation.findUniqueOrThrow({ where: { id: req.body.id } });
      expect(row.status).toBe('REVOKED');
    });

    it('registers an ECDSA P-256 signing key, digitally signs with step-up, and verifies cryptographically', async () => {
      await api().post(`/api/v1/versions/${e.versionId}/submit`).set(auth(e.testator)).expect(200);
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const spkiBase64 = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');

      const reg = await api().post('/api/v1/auth/signing-keys').set(auth(e.advocate, await stepUp(ctx, e.advocate))).send({ publicKeySpki: spkiBase64, label: 'Test ECDSA Key' }).expect(201);
      expect(reg.body.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      const msgRes = await api().get(`/api/v1/versions/${e.versionId}/attestation-message`).query({ role: 'ADVOCATE' }).set(auth(e.advocate)).expect(200);
      const sig = crypto.sign('sha256', Buffer.from(msgRes.body.message, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');

      await api().post(`/api/v1/versions/${e.versionId}/attestations`).set(auth(e.advocate, await stepUp(ctx, e.advocate))).send({ role: 'ADVOCATE', contentHash: msgRes.body.contentHash, confirmed: true, method: 'DIGITAL_SIGNATURE', signingKeyId: reg.body.id, signature: 'AAAA', signerName: 'Adv. Kavita Deshmukh' }).expect(400);

      const attested = await api().post(`/api/v1/versions/${e.versionId}/attestations`).set(auth(e.advocate, await stepUp(ctx, e.advocate))).send({ role: 'ADVOCATE', contentHash: msgRes.body.contentHash, confirmed: true, method: 'DIGITAL_SIGNATURE', signingKeyId: reg.body.id, signature: sig, signerName: 'Adv. Kavita Deshmukh' }).expect(201);
      expect(attested.body).toMatchObject({ status: 'ACCEPTED', method: 'DIGITAL_SIGNATURE', hasSignature: true, fingerprint: reg.body.fingerprint });

      const verified = await api().get(`/api/v1/attestations/${attested.body.id}/verify-signature`).set(auth(e.testator)).expect(200);
      expect(verified.body).toMatchObject({ verified: true, coversCurrentContent: true, fingerprint: reg.body.fingerprint, signerName: 'Adv. Kavita Deshmukh' });
    });
  });

  describe('global search', () => {
    it('finds only what each role may see', async () => {
      const e = await buildEstate(ctx);
      expect((await uploadPdf(ctx, `/api/v1/estates/${e.estateId}/documents`, e.testator, { category: 'OTHER' })).status).toBe(202);
      await drain(ctx);
      const q = (u: TestUser, term: string) => api().get('/api/v1/search').query({ q: term }).set(auth(u));

      const mine = await q(e.testator, 'test').expect(200);
      expect(mine.body.items.map((i: any) => i.type)).toEqual(expect.arrayContaining(['ESTATE', 'WILL']));
      expect((await q(e.testator, 'document.pdf')).body.items.some((i: any) => i.type === 'DOCUMENT')).toBe(true);
      expect((await q(e.testator, 'ben1')).body.items.some((i: any) => i.type === 'PARTICIPANT')).toBe(true);

      // A beneficiary sees the estate but not the testator's documents or the participant list.
      expect((await q(e.ben1, 'document.pdf')).body.items).toEqual([]);
      expect((await q(e.ben1, 'advocate')).body.items).toEqual([]);
      const outsider = await newUser(ctx, 'outsider');
      expect((await q(outsider, 'test')).body.items.filter((i: any) => i.estateId === e.estateId)).toEqual([]);
      await q(outsider, 'a').expect(400);
    });
  });
});
