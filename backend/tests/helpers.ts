import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import request = require('supertest');
import { createApp } from '../src/bootstrap';
import { PrismaService } from '../src/database/prisma.service';
import { WorkerService } from '../src/jobs/worker.service';
import { BlockchainService } from '../src/modules/blockchain/blockchain.service';
import { MockNotificationProvider, NotificationService } from '../src/modules/notifications/notification.service';
import { MockKycProvider } from '../src/modules/identity/kyc.provider';
import { config } from '../src/config/configuration';

export const PASSWORD = 'CorrectHorse42!';
export const PDF = (text = 'Signed legal will package') => Buffer.from(`%PDF-1.4\n% ${text} ${randomUUID()}\n%%EOF\n`);

export interface TestUser {
  id: string;
  email: string;
  token: string;
  refreshToken: string;
}

export interface Ctx {
  app: INestApplication;
  http: ReturnType<typeof request>;
  prisma: PrismaService;
  worker: WorkerService;
  blockchain: BlockchainService;
}

export async function start(): Promise<Ctx> {
  const app = await createApp();
  // A real listening socket: supertest's per-request ephemeral server races under parallel requests.
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address();
  return { app, http: request(`http://127.0.0.1:${port}`), prisma: app.get(PrismaService), worker: app.get(WorkerService), blockchain: app.get(BlockchainService) };
}

export const key = () => randomUUID();
export const auth = (u: TestUser, stepUp?: string) => ({ Authorization: `Bearer ${u.token}`, ...(stepUp ? { 'x-step-up-token': stepUp } : {}) });

export const LIVE_CHAIN = process.env.BLOCKCHAIN_MODE === 'live';

/**
 * Runs every queued outbox event through its real handler, then reconciles
 * the chain. Against a live node it repeats until submitted transactions are mined.
 */
export async function drain(ctx: Ctx) {
  for (let i = 0; i < (LIVE_CHAIN ? 30 : 1); i++) {
    await ctx.worker.drainInline();
    await ctx.blockchain.reconcile();
    await ctx.worker.drainInline();
    if (!LIVE_CHAIN || (await ctx.prisma.chainTransaction.count({ where: { status: 'PENDING' } })) === 0) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export function readMailbox(ctx: Ctx, recipient: string) {
  const provider = ctx.app.get(NotificationService).provider as MockNotificationProvider;
  return provider.mailbox.filter((m) => m.to.toLowerCase() === recipient.toLowerCase());
}

/** Register -> read the 6-digit OTP from the test notification provider -> verify -> login. */
export async function newUser(ctx: Ctx, label: string, opts: { kyc?: boolean } = { kyc: true }): Promise<TestUser> {
  const email = `${label}.${randomUUID().slice(0, 8)}@test.example`;
  const reg = await ctx.http.post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: `${label} Person` });
  if (reg.status !== 201) throw new Error(`register failed: ${JSON.stringify(reg.body)}`);
  const mail = readMailbox(ctx, email);
  const code = /code is (\d{6})/.exec(mail[0]?.body ?? '')?.[1];
  if (!code) throw new Error('verification OTP not found in test mailbox');
  await ctx.http.post('/api/v1/auth/verify-email').send({ email, code }).expect(200);
  const user = await login(ctx, email);
  if (opts.kyc !== false) {
    const started = await ctx.http.post('/api/v1/kyc/start').set(auth(user)).expect(201);
    const signed = new MockKycProvider(config.providers.kycWebhookSecret).signWebhook({ eventId: randomUUID(), reference: started.body.providerReference, status: 'VERIFIED' });
    await ctx.http.post('/api/v1/kyc/webhook').set('content-type', 'application/json').set('x-kyc-signature', signed.signature).send(signed.rawBody).expect(202);
    await ctx.worker.drainInline();
  }
  return user;
}

export async function login(ctx: Ctx, email: string, password = PASSWORD): Promise<TestUser> {
  const res = await ctx.http.post('/api/v1/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed: ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id, email, token: res.body.accessToken, refreshToken: res.body.refreshToken };
}

export async function stepUp(ctx: Ctx, u: TestUser): Promise<string> {
  const res = await ctx.http.post('/api/v1/auth/step-up').set(auth(u)).send({ verificationProof: PASSWORD }).expect(200);
  return res.body.stepUpToken;
}

export async function invite(ctx: Ctx, estateId: string, inviter: TestUser, invitee: TestUser, role: string) {
  await ctx.http.post(`/api/v1/estates/${estateId}/participants/invite`).set(auth(inviter)).send({ email: invitee.email, role }).expect(201);
  const mine = await ctx.http.get('/api/v1/invitations').set(auth(invitee)).expect(200);
  const inv = mine.body.find((i: any) => i.estateId === estateId && i.role === role);
  await ctx.http.post(`/api/v1/invitations/by-id/${inv.id}/accept`).set(auth(invitee)).expect(200);
}

export interface Estate {
  estateId: string;
  willId: string;
  versionId: string;
  testator: TestUser;
  advocate: TestUser;
  witness1: TestUser;
  witness2: TestUser;
  executor: TestUser;
  ben1: TestUser;
  ben2: TestUser;
}

/** An estate with every role filled and a draft will with content. */
export async function buildEstate(ctx: Ctx): Promise<Estate> {
  const [testator, advocate, witness1, witness2, executor, ben1, ben2] = await Promise.all(
    ['testator', 'advocate', 'witness1', 'witness2', 'executor', 'ben1', 'ben2'].map((l) => newUser(ctx, l)),
  );
  const estate = await ctx.http.post('/api/v1/estates').set(auth(testator)).send({ name: 'Test Estate' }).expect(201);
  const estateId = estate.body.id;
  const will = await ctx.http.post('/api/v1/wills').set(auth(testator)).send({ estateId, title: 'Test Will' }).expect(201);
  const versionId = will.body.currentVersionId;
  await ctx.http
    .patch(`/api/v1/versions/${versionId}`)
    .set(auth(testator))
    .send({ content: { testator: { fullName: 'Test Testator' } }, clauses: [{ clauseNo: 1, title: 'Executor', content: 'I appoint my executor.' }] })
    .expect(200);
  await invite(ctx, estateId, testator, advocate, 'ADVOCATE');
  await invite(ctx, estateId, testator, witness1, 'WITNESS');
  await invite(ctx, estateId, testator, witness2, 'WITNESS');
  await invite(ctx, estateId, testator, executor, 'EXECUTOR');
  await invite(ctx, estateId, testator, ben1, 'BENEFICIARY');
  await invite(ctx, estateId, testator, ben2, 'BENEFICIARY');
  return { estateId, willId: will.body.id, versionId, testator, advocate, witness1, witness2, executor, ben1, ben2 };
}

export async function attest(ctx: Ctx, versionId: string, user: TestUser, role: 'ADVOCATE' | 'WITNESS') {
  const version = await ctx.http.get(`/api/v1/versions/${versionId}`).set(auth(user)).expect(200);
  return ctx.http
    .post(`/api/v1/versions/${versionId}/attestations`)
    .set(auth(user, await stepUp(ctx, user)))
    .send({ role, contentHash: version.body.contentHash, confirmed: true });
}

export async function uploadPdf(ctx: Ctx, url: string, user: TestUser, fields: Record<string, string> = {}, content = PDF()) {
  let req = ctx.http.post(url).set(auth(user));
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req.attach('file', content, { filename: 'document.pdf', contentType: 'application/pdf' });
}

/** Submit, collect every attestation, attach the legal document: READY_TO_FINALIZE. */
export async function makeReady(ctx: Ctx, e: Estate, versionId = e.versionId) {
  await ctx.http.post(`/api/v1/versions/${versionId}/submit`).set(auth(e.testator)).expect(200);
  for (const [user, role] of [[e.advocate, 'ADVOCATE'], [e.witness1, 'WITNESS'], [e.witness2, 'WITNESS']] as const) {
    const res = await attest(ctx, versionId, user, role);
    if (res.status !== 201) throw new Error(`attest failed: ${JSON.stringify(res.body)}`);
  }
  const doc = await uploadPdf(ctx, `/api/v1/versions/${versionId}/documents`, e.testator);
  if (doc.status !== 202) throw new Error(`upload failed: ${JSON.stringify(doc.body)}`);
  await drain(ctx);
  return doc.body.id as string;
}

export async function finalize(ctx: Ctx, e: Estate, versionId = e.versionId) {
  return ctx.http
    .post(`/api/v1/versions/${versionId}/finalize`)
    .set(auth(e.testator, await stepUp(ctx, e.testator)))
    .set('idempotency-key', key())
    .send({ confirmationStatement: 'I confirm and finalize this will.', policyAcknowledged: true });
}

/** A finalized, anchored estate. */
export async function finalizedEstate(ctx: Ctx): Promise<Estate & { documentId: string; sha256: string }> {
  const e = await buildEstate(ctx);
  const documentId = await makeReady(ctx, e);
  const res = await finalize(ctx, e);
  if (res.status !== 200) throw new Error(`finalize failed: ${JSON.stringify(res.body)}`);
  await drain(ctx);
  return { ...e, documentId, sha256: res.body.sha256 };
}
