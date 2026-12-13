/**
 * The complete DecentraWill lifecycle over the real HTTP API (spec section 79,
 * steps 1-48). PostgreSQL, Redis-free inline job delivery, encrypted local
 * object storage, mock KYC / notification / scanner providers and the
 * simulated blockchain adapter (or a real node with TEST_BLOCKCHAIN_MODE=live).
 */
import * as fs from 'fs';
import * as path from 'path';
import { privateKeyToAccount } from 'viem/accounts';
import { Ctx, Estate, PDF, PASSWORD, attest, auth, buildEstate, drain, key, LIVE_CHAIN, login, start, stepUp, uploadPdf } from '../helpers';
import { ProofOfLifeService } from '../../src/modules/proof-of-life/proof-of-life.service';

describe('End-to-end lifecycle', () => {
  let ctx: Ctx;
  let e: Estate;
  const api = () => ctx.http;

  beforeAll(async () => {
    ctx = await start();
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('runs the whole lifecycle from registration to archive', async () => {
    // 1-7, 9-10, 12-14: accounts, email verification, mock KYC, estate, will, participants.
    e = await buildEstate(ctx);
    const { estateId, versionId, testator, advocate, witness1, witness2, executor, ben1, ben2 } = e;

    // 8: assets - a physical one split between two beneficiaries, a digital one for ben1.
    const house = await api().post(`/api/v1/estates/${estateId}/assets`).set(auth(testator)).send({ label: 'Family house', category: 'REAL_ESTATE', valuation: 500000 }).expect(201);
    await api().put(`/api/v1/assets/${house.body.id}/allocations`).set(auth(testator)).send({ allocations: [{ beneficiaryId: ben1.id, percentage: 50 }, { beneficiaryId: ben2.id, percentage: 50 }] }).expect(200);
    const eth = await api().post(`/api/v1/estates/${estateId}/assets`).set(auth(testator)).send({ label: 'Ether holding', category: 'CRYPTOCURRENCY', isDigital: true, tokenStandard: 'NATIVE_ETH', valuation: 9000 }).expect(201);
    await api().put(`/api/v1/assets/${eth.body.id}/allocations`).set(auth(testator)).send({ allocations: [{ beneficiaryId: ben1.id, percentage: 100 }] }).expect(200);
    // Invalid allocation state is refused.
    await api().post(`/api/v1/assets/${house.body.id}/allocations`).set(auth(testator)).send({ beneficiaryId: ben1.id, percentage: 10 }).expect(422);
    const deed = await uploadPdf(ctx, `/api/v1/assets/${house.body.id}/documents`, testator);
    expect(deed.status).toBe(202);

    // Before release a beneficiary sees no private estate data.
    const early = await api().get(`/api/v1/estates/${estateId}/assets`).set(auth(ben1)).expect(200);
    expect(early.body.items).toHaveLength(0);
    await api().get(`/api/v1/versions/${versionId}`).set(auth(ben1)).expect(403);

    // 11, 15: review + attestations (version- and hash-specific).
    await api().post(`/api/v1/versions/${versionId}/submit`).set(auth(testator)).expect(200);
    expect((await attest(ctx, versionId, advocate, 'ADVOCATE')).status).toBe(201);
    expect((await attest(ctx, versionId, witness1, 'WITNESS')).status).toBe(201);
    expect((await attest(ctx, versionId, witness2, 'WITNESS')).status).toBe(201);

    // 16-20: final legal document -> scan -> SHA-256 -> envelope encryption -> storage.
    const plaintext = PDF('FINAL LEGAL PACKAGE');
    const upload = await uploadPdf(ctx, `/api/v1/versions/${versionId}/documents`, testator, {}, plaintext);
    expect(upload.status).toBe(202);
    expect(upload.body.status).toBe('SCANNING');
    expect(upload.body.objectKey).toBeUndefined();
    await drain(ctx);
    const doc = await ctx.prisma.document.findUniqueOrThrow({ where: { id: upload.body.id } });
    expect(doc.status).toBe('AVAILABLE');
    const stored = fs.readFileSync(path.join(process.env.STORAGE_LOCAL_DIR!, doc.objectKey));
    expect(stored.includes(Buffer.from('FINAL LEGAL PACKAGE'))).toBe(false); // ciphertext only

    // 21: required verification complete.
    const readiness = await api().get(`/api/v1/versions/${versionId}/readiness`).set(auth(testator)).expect(200);
    expect(readiness.body.ready).toBe(true);
    expect(readiness.body.status).toBe('READY_TO_FINALIZE');

    // 22-23: step-up + finalize. Without step-up it is refused.
    const body = { confirmationStatement: 'I confirm and finalize this will.', policyAcknowledged: true };
    await api().post(`/api/v1/versions/${versionId}/finalize`).set(auth(testator)).set('idempotency-key', key()).send(body).expect(403);
    const finalizeKey = key();
    const testatorStepUp = await stepUp(ctx, testator);
    const finalized = await api().post(`/api/v1/versions/${versionId}/finalize`).set(auth(testator, testatorStepUp)).set('idempotency-key', finalizeKey).send(body).expect(200);
    expect(finalized.body).toMatchObject({ versionId, status: 'ACTIVE', blockchainAnchorStatus: 'PENDING' });
    expect(finalized.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(finalized.body.correlationId).toBeTruthy();

    // 24: anchor is queued, not awaited: the proof is PENDING, never optimistic.
    const pendingProof = await api().get(`/api/v1/versions/${versionId}/blockchain-proof`).set(auth(testator)).expect(200);
    expect(pendingProof.body.status).toBe('PENDING');
    expect(pendingProof.body.txHash).toBeNull();

    // 25-27: worker submits, reconciliation confirms, proof is verifiable and labelled simulated.
    await drain(ctx);
    const proof = await api().get(`/api/v1/versions/${versionId}/blockchain-proof`).set(auth(testator)).expect(200);
    expect(proof.body).toMatchObject({ status: 'CONFIRMED', simulated: !LIVE_CHAIN, sha256: finalized.body.sha256 });
    expect(proof.body.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    const integrity = await api().post(`/api/v1/versions/${versionId}/verify`).set(auth(testator)).expect(200);
    expect(integrity.body.verified).toBe(true);

    // 28-30: proof-of-life - missed checks escalate to verification work, nothing more.
    const pol = `/api/v1/estates/${estateId}/proof-of-life`;
    const polSvc = ctx.app.get(ProofOfLifeService);
    const past = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    expect((await api().get(pol).set(auth(testator)).expect(200)).body.status).toBe('ACTIVE');
    for (const expected of ['ACTION_REQUIRED', 'REMINDER', 'UNDER_VERIFICATION']) {
      await ctx.prisma.proofOfLifeCycle.update({ where: { estateId }, data: { nextCheckAt: past, lastReminderAt: expected === 'ACTION_REQUIRED' ? null : past } });
      await polSvc.sweep();
      expect((await api().get(pol).set(auth(testator)).expect(200)).body.status).toBe(expected);
    }
    const escalated = await api().get(pol).set(auth(testator)).expect(200);
    expect(escalated.body.status).toBe('UNDER_VERIFICATION');
    expect(escalated.body.verificationCaseId).toBeTruthy();
    expect(await ctx.prisma.activationCase.count({ where: { estateId } })).toBe(0);
    expect((await ctx.prisma.will.findUniqueOrThrow({ where: { estateId } })).status).toBe('ACTIVE');
    expect((await api().post(`${pol}/respond`).set(auth(testator)).expect(200)).body.status).toBe('ACTIVE');

    // 31: activation request by an authorised trigger role only.
    const activationBody = { estateId, reason: 'Official certificate issued' };
    await api().post('/api/v1/activation-cases').set(auth(ben1)).set('idempotency-key', key()).send(activationBody).expect(403);
    await api().post('/api/v1/activation-cases').set(auth(testator)).set('idempotency-key', key()).send(activationBody).expect(403);
    const activation = await api().post('/api/v1/activation-cases').set(auth(executor)).set('idempotency-key', key()).send(activationBody).expect(201);
    const caseId = activation.body.id;
    expect(activation.body.status).toBe('EVIDENCE_PENDING');

    // 32-33: evidence, then verification by an advocate.
    await api().post(`/api/v1/activation-cases/${caseId}/submit-evidence`).set(auth(executor)).expect(422);
    expect((await uploadPdf(ctx, `/api/v1/activation-cases/${caseId}/evidence`, executor)).status).toBe(202);
    await drain(ctx);
    expect((await api().post(`/api/v1/activation-cases/${caseId}/submit-evidence`).set(auth(executor)).expect(200)).body.status).toBe('VERIFICATION');
    await api().post(`/api/v1/activation-cases/${caseId}/verify`).set(auth(executor)).send({ approved: true, notes: 'x' }).expect(403);

    // 34: grace period. Nothing can be released or voted on while it runs.
    const grace = await api().post(`/api/v1/activation-cases/${caseId}/verify`).set(auth(advocate)).send({ approved: true, notes: 'Certificate verified with the registry' }).expect(200);
    expect(grace.body.status).toBe('GRACE');
    const blocked = await api().post(`/api/v1/activation-cases/${caseId}/open-approval`).set(auth(executor)).expect(409);
    expect(blocked.body.code).toBe('GRACE_PERIOD_ACTIVE');
    const executorStepUp = await stepUp(ctx, executor);
    const early_release = await api().post(`/api/v1/activation-cases/${caseId}/release`).set(auth(executor, executorStepUp)).expect(422);
    expect(early_release.body.code).toBe('POLICY_NOT_SATISFIED');
    // Time passes: the grace period elapses.
    await ctx.prisma.activationCase.update({ where: { id: caseId }, data: { gracePeriodEndsAt: new Date(Date.now() - 1000), challengeWindowEndsAt: new Date(Date.now() - 1000) } });

    // 35: governance proposal opens (here via the deadline sweep, as in production).
    await ctx.worker.handle('governance-deadline', 'sweep', { meta: { businessRef: 'test', idempotencyRef: 'test' } });
    const pendingCase = await api().get(`/api/v1/activation-cases/${caseId}`).set(auth(executor)).expect(200);
    expect(pendingCase.body.status).toBe('APPROVAL_PENDING');
    const proposalId = pendingCase.body.proposal.id;

    // 36-38: only authorised participants vote; high-impact needs step-up; quorum + threshold.
    const vote = `/api/v1/proposals/${proposalId}/vote`;
    expect((await api().post(vote).set(auth(witness1, await stepUp(ctx, witness1))).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(403)).body.code).toBe('VOTE_NOT_ELIGIBLE');
    expect((await api().post(vote).set(auth(advocate)).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(403)).body.code).toBe('AUTH_STEP_UP_REQUIRED');
    const first = await api().post(vote).set(auth(advocate, await stepUp(ctx, advocate))).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(200);
    expect(first.body.proposalStatus).toBe('OPEN');
    expect((await api().post(vote).set(auth(advocate, await stepUp(ctx, advocate))).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(409)).body.code).toBe('VOTE_ALREADY_CAST');
    const second = await api().post(vote).set(auth(executor, executorStepUp)).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(200);
    expect(second.body.proposalStatus).toBe('PASSED');

    // 39: activation approved by the vote.
    expect((await api().get(`/api/v1/activation-cases/${caseId}`).set(auth(executor)).expect(200)).body.status).toBe('APPROVED');

    // 40-42: controlled release -> scoped, time-limited grants + executor tasks.
    const release = await api().post(`/api/v1/activation-cases/${caseId}/release`).set(auth(executor, executorStepUp)).expect(200);
    expect(release.body.status).toBe('RELEASED');
    expect(release.body.grantsCreated).toBeGreaterThanOrEqual(5);

    const ben1Assets = await api().get(`/api/v1/estates/${estateId}/assets`).set(auth(ben1)).expect(200);
    const ben2Assets = await api().get(`/api/v1/estates/${estateId}/assets`).set(auth(ben2)).expect(200);
    expect(ben1Assets.body.items.map((a: any) => a.label).sort()).toEqual(['Ether holding', 'Family house']);
    expect(ben2Assets.body.items.map((a: any) => a.label)).toEqual(['Family house']);
    // No cross-beneficiary leakage: each sees only their own allocation.
    expect(ben2Assets.body.items[0].allocations).toEqual([expect.objectContaining({ beneficiaryId: ben2.id })]);
    await api().get(`/api/v1/assets/${eth.body.id}`).set(auth(ben2)).expect(403);
    // Released evidence document: downloadable by the beneficiary it was released to.
    await api().get(`/api/v1/documents/${deed.body.id}/download`).set(auth(ben2)).expect(200);
    await api().get(`/api/v1/versions/${versionId}`).set(auth(ben1)).expect(200);

    // 43: execution starts -> one transfer case per allocation.
    const exec = await api().post(`/api/v1/activation-cases/${caseId}/start-execution`).set(auth(executor)).expect(200);
    expect(exec.body.transferCasesCreated).toBe(3);
    const cases = (await api().get(`/api/v1/estates/${estateId}/transfer-cases`).set(auth(executor)).expect(200)).body.items;
    const physical = cases.filter((c: any) => c.type === 'PHYSICAL_LEGAL');
    const digital = cases.find((c: any) => c.type === 'BLOCKCHAIN_NATIVE');
    expect(physical).toHaveLength(2);

    // Physical assets: a legal coordination case with evidence, never a blockchain transfer.
    const advocateStepUp = await stepUp(ctx, advocate);
    for (const c of physical) {
      await api().post(`/api/v1/transfer-cases/${c.id}/execute`).set(auth(executor, executorStepUp)).set('idempotency-key', key()).expect(400);
      await api().post(`/api/v1/transfer-cases/${c.id}/submit`).set(auth(executor)).expect(200);
      await api().post(`/api/v1/transfer-cases/${c.id}/approve`).set(auth(advocate, advocateStepUp)).expect(200);
      await api().post(`/api/v1/transfer-cases/${c.id}/start`).set(auth(executor)).expect(200);
      const evidence = await uploadPdf(ctx, `/api/v1/estates/${estateId}/documents`, executor, { category: 'TRANSFER_EVIDENCE' });
      await drain(ctx);
      const done = await api().post(`/api/v1/transfer-cases/${c.id}/complete`).set(auth(executor)).send({ evidenceDocumentId: evidence.body.id }).expect(200);
      expect(done.body).toMatchObject({ status: 'COMPLETED', txHash: null, chainStatus: 'NOT_REQUESTED' });
    }

    // 44: blockchain-native transfer - wallet proof, governance, step-up, idempotency.
    const wallet = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
    const nonce = await api().post('/api/v1/wallets/nonce').set(auth(ben1)).send({ walletAddress: wallet.address }).expect(200);
    const signature = await wallet.signMessage({ message: nonce.body.message });
    await api().post('/api/v1/wallets/connect').set(auth(ben1)).send({ walletAddress: wallet.address, message: nonce.body.message, signature }).expect(200);
    // Replaying the same signed nonce is refused.
    await api().post('/api/v1/wallets/connect').set(auth(ben1)).send({ walletAddress: wallet.address, message: nonce.body.message, signature }).expect(400);

    await api().patch(`/api/v1/transfer-cases/${digital.id}`).set(auth(executor)).send({ recipientWallet: wallet.address, amount: '1000000000000000' }).expect(200);
    const submitted = await api().post(`/api/v1/transfer-cases/${digital.id}/submit`).set(auth(executor)).expect(200);
    expect(submitted.body.status).toBe('AUTHORIZATION_PENDING');
    // Not yet authorised -> cannot execute.
    await api().post(`/api/v1/transfer-cases/${digital.id}/execute`).set(auth(executor, executorStepUp)).set('idempotency-key', key()).expect(409);
    const transferVote = `/api/v1/proposals/${submitted.body.proposalId}/vote`;
    await api().post(transferVote).set(auth(advocate, advocateStepUp)).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(200);
    await api().post(transferVote).set(auth(ben1, await stepUp(ctx, ben1))).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(200);
    // Authorised, but step-up is still mandatory.
    await api().post(`/api/v1/transfer-cases/${digital.id}/execute`).set(auth(executor)).set('idempotency-key', key()).expect(403);
    const executeKey = key();
    const executing = await api().post(`/api/v1/transfer-cases/${digital.id}/execute`).set(auth(executor, executorStepUp)).set('idempotency-key', executeKey).expect(202);
    expect(executing.body).toMatchObject({ status: 'IN_PROGRESS', chainStatus: 'PENDING' });
    await api().post(`/api/v1/transfer-cases/${digital.id}/execute`).set(auth(executor, executorStepUp)).set('idempotency-key', executeKey).expect(202); // replay: no second transfer
    await drain(ctx);
    const settled = await api().get(`/api/v1/transfer-cases/${digital.id}`).set(auth(executor)).expect(200);
    expect(settled.body).toMatchObject({ status: 'COMPLETED', chainStatus: 'CONFIRMED', chainMode: LIVE_CHAIN ? 'live' : 'simulated' });
    expect(await ctx.prisma.chainTransaction.count({ where: { refType: 'TRANSFER_CASE', refId: digital.id } })).toBe(1);

    // 45: beneficiaries acknowledge receipt (only their own cases).
    const ben2Case = physical.find((c: any) => c.beneficiaryId === ben2.id);
    await api().post(`/api/v1/transfer-cases/${ben2Case.id}/acknowledge`).set(auth(ben1)).expect(403);
    await api().post(`/api/v1/transfer-cases/${ben2Case.id}/acknowledge`).set(auth(ben2)).expect(200);
    await api().post(`/api/v1/transfer-cases/${digital.id}/acknowledge`).set(auth(ben1)).expect(200);

    // 46: executor tasks, then close. Closing with open tasks is refused.
    await api().post(`/api/v1/activation-cases/${caseId}/close`).set(auth(executor)).expect(422);
    for (const user of [executor, advocate, executor]) {
      const tasks = (await api().get('/api/v1/tasks').query({ estateId }).set(auth(user)).expect(200)).body.items;
      const taskKey = key();
      await api().post(`/api/v1/tasks/${tasks[0].id}/approve`).set(auth(user)).set('idempotency-key', taskKey).send({}).expect(200);
      // A second approval of the same task cannot count twice.
      await api().post(`/api/v1/tasks/${tasks[0].id}/approve`).set(auth(user)).set('idempotency-key', key()).send({}).expect(409);
    }
    expect((await api().post(`/api/v1/activation-cases/${caseId}/close`).set(auth(executor)).expect(200)).body.status).toBe('CLOSED');

    // 47: archive.
    expect((await api().post(`/api/v1/estates/${estateId}/archive`).set(auth(executor)).expect(200)).body.status).toBe('ARCHIVED');

    // 48: the audit chain verifies, and carries the mandatory events.
    const adminEmail = `admin.${Date.now()}@test.example`;
    const hash = (await ctx.prisma.user.findUniqueOrThrow({ where: { id: testator.id } })).passwordHash;
    await ctx.prisma.user.create({ data: { email: adminEmail, passwordHash: hash, status: 'ACTIVE', emailVerified: true, isPlatformAdmin: true, profile: { create: { fullName: 'Admin' } } } });
    const admin = await login(ctx, adminEmail, PASSWORD);
    const chain = await api().get('/api/v1/admin/audit/verify').set(auth(admin)).expect(200);
    expect(chain.body.valid).toBe(true);
    await api().get('/api/v1/admin/audit/verify').set(auth(testator)).expect(403);

    const trail = await ctx.prisma.auditEvent.findMany({ where: { estateId }, select: { eventType: true } });
    const types = new Set(trail.map((t) => t.eventType));
    for (const required of ['INVITATION_ACCEPTED', 'DOCUMENT_UPLOADED', 'DOCUMENT_DOWNLOADED', 'ATTESTATION_CREATED', 'VERSION_FINALIZED', 'WORKFLOW_STARTED', 'PROPOSAL_CREATED', 'VOTE_CAST', 'CONTROLLED_RELEASE', 'ASSET_TRANSFER_INITIATED', 'BLOCKCHAIN_CONFIRMED']) {
      expect(types).toContain(required);
    }
    const estateTrail = await api().get(`/api/v1/estates/${estateId}/audit`).query({ limit: 5 }).set(auth(advocate)).expect(200);
    expect(estateTrail.body.items).toHaveLength(5);
    expect(estateTrail.body.nextCursor).toBeTruthy();
  });
});
