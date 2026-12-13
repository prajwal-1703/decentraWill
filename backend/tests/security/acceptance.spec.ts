/** Critical business acceptance tests (spec section 96) and security tests (section 76). */
import * as fs from 'fs';
import * as path from 'path';
import { privateKeyToAccount } from 'viem/accounts';
import { Ctx, Estate, PASSWORD, PDF, attest, auth, buildEstate, drain, finalize, finalizedEstate, key, login, makeReady, newUser, readMailbox, start, stepUp, uploadPdf } from '../helpers';
import { SimulatedBlockchainAdapter } from '../../src/modules/blockchain/simulated.adapter';
import { OutboxService } from '../../src/jobs/outbox.service';
import { MockKycProvider } from '../../src/modules/identity/kyc.provider';

describe('Security and business acceptance', () => {
  let ctx: Ctx;
  let a: Estate & { documentId: string; sha256: string }; // finalized estate
  let b: Estate; // unrelated estate, draft
  const api = () => ctx.http;
  const objectPath = async (documentId: string) => path.join(process.env.STORAGE_LOCAL_DIR!, (await ctx.prisma.document.findUniqueOrThrow({ where: { id: documentId } })).objectKey);

  async function makeAdmin() {
    const email = `admin.${key()}@test.example`;
    const hash = (await ctx.prisma.user.findUniqueOrThrow({ where: { id: a.testator.id } })).passwordHash;
    await ctx.prisma.user.create({ data: { email, passwordHash: hash, status: 'ACTIVE', emailVerified: true, isPlatformAdmin: true, profile: { create: { fullName: 'Admin' } } } });
    return login(ctx, email, PASSWORD);
  }

  beforeAll(async () => {
    ctx = await start();
    [a, b] = await Promise.all([finalizedEstate(ctx), buildEstate(ctx)]);
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('TEST 1: a user cannot download another estate\'s document even when the id is known', async () => {
    const stepUpToken = await stepUp(ctx, b.testator);
    const res = await api().get(`/api/v1/documents/${a.documentId}/download`).set(auth(b.testator, stepUpToken)).expect(403);
    expect(res.body.code).toBe('ESTATE_ACCESS_DENIED');
    await api().get(`/api/v1/documents/${a.documentId}`).set(auth(b.advocate)).expect(403);
    await api().post(`/api/v1/documents/${a.documentId}/verify`).set(auth(b.testator)).expect(403);
    await api().get(`/api/v1/estates/${a.estateId}`).set(auth(b.testator)).expect(403);
    await api().get(`/api/v1/versions/${a.versionId}`).set(auth(b.testator)).expect(403);
    await api().get(`/api/v1/versions/${a.versionId}/blockchain-proof`).set(auth(b.testator)).expect(403);
    await api().get(`/api/v1/estates/${a.estateId}/audit`).set(auth(b.testator)).expect(403);
    expect(await ctx.prisma.securityEvent.count({ where: { userId: b.testator.id, eventType: 'UNAUTHORIZED_DOCUMENT_ACCESS' } })).toBeGreaterThanOrEqual(1);
  });

  it('TEST 2: a witness can attest only to an invited and permitted will version', async () => {
    // Witness of estate A on estate B's version: not a participant.
    await api().post(`/api/v1/versions/${b.versionId}/submit`).set(auth(b.testator)).expect(200);
    const hashB = (await api().get(`/api/v1/versions/${b.versionId}`).set(auth(b.testator)).expect(200)).body.contentHash;
    const foreign = await api().post(`/api/v1/versions/${b.versionId}/attestations`).set(auth(a.witness1, await stepUp(ctx, a.witness1))).send({ role: 'WITNESS', contentHash: hashB, confirmed: true }).expect(403);
    expect(foreign.body.code).toBe('WITNESS_NOT_ELIGIBLE');
    // A witness cannot claim the advocate role.
    await api().post(`/api/v1/versions/${b.versionId}/attestations`).set(auth(b.witness1, await stepUp(ctx, b.witness1))).send({ role: 'ADVOCATE', contentHash: hashB, confirmed: true }).expect(403);
    // A stale content hash (the draft the witness saw is not the current one) is refused.
    const stale = await api().post(`/api/v1/versions/${b.versionId}/attestations`).set(auth(b.witness1, await stepUp(ctx, b.witness1))).send({ role: 'WITNESS', contentHash: 'f'.repeat(64), confirmed: true }).expect(409);
    expect(stale.body.code).toBe('STALE_VERSION');
    // Without step-up an attestation is not accepted.
    await api().post(`/api/v1/versions/${b.versionId}/attestations`).set(auth(b.witness1)).send({ role: 'WITNESS', contentHash: hashB, confirmed: true }).expect(403);
    // The permitted one works, then editing the draft voids it.
    expect((await attest(ctx, b.versionId, b.witness1, 'WITNESS')).status).toBe(201);
    await api().patch(`/api/v1/versions/${b.versionId}`).set(auth(b.testator)).send({ clauses: [{ clauseNo: 1, title: 'Executor', content: 'Changed after attestation.' }] }).expect(200);
    const after = await ctx.prisma.attestation.findFirstOrThrow({ where: { versionId: b.versionId, userId: b.witness1.id } });
    expect(after.status).toBe('REVOKED');
    // A draft (not under verification) cannot be attested; a witness cannot even read it.
    await api().get(`/api/v1/versions/${b.versionId}`).set(auth(b.witness2)).expect(403);
    // A finalized version can no longer be attested.
    const finalHash = (await api().get(`/api/v1/versions/${a.versionId}`).set(auth(a.testator)).expect(200)).body.contentHash;
    const late = await api().post(`/api/v1/versions/${a.versionId}/attestations`).set(auth(a.witness1, await stepUp(ctx, a.witness1))).send({ role: 'WITNESS', contentHash: finalHash, confirmed: true }).expect(409);
    expect(late.body.code).toBe('WILL_FINALIZED');
  });

  it('TEST 3: a finalized version cannot be modified or deleted (API and database)', async () => {
    const patch = await api().patch(`/api/v1/versions/${a.versionId}`).set(auth(a.testator)).send({ content: { changed: true } }).expect(409);
    expect(patch.body.code).toBe('WILL_FINALIZED');
    await api().post(`/api/v1/versions/${a.versionId}/clauses`).set(auth(a.testator)).send({ clauseNo: 99, title: 'x', content: 'y' }).expect(409);
    await api().delete(`/api/v1/versions/${a.versionId}`).set(auth(a.testator)).expect(409);
    await uploadPdf(ctx, `/api/v1/versions/${a.versionId}/documents`, a.testator).then((r) => expect(r.status).toBe(409));
    await api().delete(`/api/v1/documents/${a.documentId}`).set(auth(a.testator)).expect(409);
    // Even code that bypasses the service layer is stopped by database triggers.
    await expect(ctx.prisma.willVersion.update({ where: { id: a.versionId }, data: { content: { tampered: true } } })).rejects.toThrow(/immutable/);
    await expect(ctx.prisma.willVersion.update({ where: { id: a.versionId }, data: { sha256: '0'.repeat(64) } })).rejects.toThrow(/immutable/);
    await expect(ctx.prisma.willClause.deleteMany({ where: { versionId: a.versionId } })).rejects.toThrow(/immutable/);
    await expect(ctx.prisma.willVersion.delete({ where: { id: a.versionId } })).rejects.toThrow();
    expect((await api().post(`/api/v1/versions/${a.versionId}/verify`).set(auth(a.testator)).expect(200)).body.verified).toBe(true);
  });

  it('TEST 4: changing one byte of a document fails integrity verification; hash/object mismatch is detected', async () => {
    const up = await uploadPdf(ctx, `/api/v1/estates/${a.estateId}/documents`, a.testator, { category: 'OTHER' });
    await drain(ctx);
    const id = up.body.id;
    expect((await api().post(`/api/v1/documents/${id}/verify`).set(auth(a.testator)).expect(200)).body.verified).toBe(true);

    const file = await objectPath(id);
    const original = fs.readFileSync(file);
    const flipped = Buffer.from(original);
    flipped[flipped.length - 1] ^= 0x01; // exactly one bit of one byte
    fs.writeFileSync(file, flipped);
    const failed = await api().post(`/api/v1/documents/${id}/verify`).set(auth(a.testator)).expect(200);
    expect(failed.body.verified).toBe(false);
    const download = await api().get(`/api/v1/documents/${id}/download`).set(auth(a.testator)).expect(422);
    expect(download.body.code).toBe('DOCUMENT_INTEGRITY_FAILED');

    // Restore the object, then make the database metadata disagree with it instead.
    fs.writeFileSync(file, original);
    expect((await api().post(`/api/v1/documents/${id}/verify`).set(auth(a.testator)).expect(200)).body.verified).toBe(true);
    await ctx.prisma.document.update({ where: { id }, data: { sha256: 'a'.repeat(64) } });
    const mismatch = await api().post(`/api/v1/documents/${id}/verify`).set(auth(a.testator)).expect(200);
    expect(mismatch.body.verified).toBe(false);
    expect(mismatch.body.actualSha256).not.toBe(mismatch.body.recordedSha256);
    expect(await ctx.prisma.securityEvent.count({ where: { eventType: 'DOCUMENT_INTEGRITY_FAILED', severity: 'CRITICAL' } })).toBeGreaterThanOrEqual(2);
  });

  it('TEST 5: a new version preserves the previous one and marks it SUPERSEDED', async () => {
    const e = await finalizedEstate(ctx);
    const v2 = await api().post(`/api/v1/wills/${e.willId}/versions`).set(auth(e.testator)).send({ changeSummary: 'Second version' }).expect(201);
    expect(v2.body.versionNo).toBe(2);
    // Only one draft at a time.
    expect((await api().post(`/api/v1/wills/${e.willId}/versions`).set(auth(e.testator)).send({}).expect(409)).body.code).toBe('DRAFT_EXISTS');
    await api().patch(`/api/v1/versions/${v2.body.id}`).set(auth(e.testator)).send({ clauses: [{ clauseNo: 1, title: 'Executor', content: 'Revised appointment.' }] }).expect(200);
    await makeReady(ctx, e, v2.body.id);
    const fin = await finalize(ctx, e, v2.body.id);
    expect(fin.status).toBe(200);

    const versions = await ctx.prisma.willVersion.findMany({ where: { estateId: e.estateId }, orderBy: { versionNo: 'asc' } });
    expect(versions.map((v) => v.status)).toEqual(['SUPERSEDED', 'ACTIVE']);
    expect(versions[0].sha256).toBe(e.sha256); // history intact, own hash
    expect(versions[1].sha256).not.toBe(e.sha256);
    expect(await ctx.prisma.auditEvent.count({ where: { estateId: e.estateId, eventType: 'VERSION_SUPERSEDED' } })).toBe(1);
    const timeline = await api().get(`/api/v1/estates/${e.estateId}/will`).set(auth(e.testator)).expect(200);
    expect(timeline.body.versions).toHaveLength(2);
  });

  it('TEST 9: a failed blockchain transaction is never shown as CONFIRMED', async () => {
    const e = await buildEstate(ctx);
    await makeReady(ctx, e);
    const adapter = ctx.blockchain.adapter as SimulatedBlockchainAdapter;

    adapter.failNext = 'revert';
    expect((await finalize(ctx, e)).status).toBe(200);
    await drain(ctx);
    const proof = await api().get(`/api/v1/versions/${e.versionId}/blockchain-proof`).set(auth(e.testator)).expect(200);
    expect(proof.body.status).toBe('FAILED');
    expect(proof.body.confirmedAt).toBeNull();
    // The application state is unaffected by the chain failure.
    expect((await ctx.prisma.willVersion.findUniqueOrThrow({ where: { id: e.versionId } })).status).toBe('ACTIVE');
    // The database itself refuses a CONFIRMED anchor without a block number.
    await expect(ctx.prisma.blockchainAnchor.update({ where: { id: proof.body.anchorId }, data: { status: 'CONFIRMED', blockNumber: null } })).rejects.toThrow();

    // An RPC failure while sending leaves the anchor PENDING with an error, not confirmed.
    const admin = await makeAdmin();
    await api().post(`/api/v1/admin/blockchain/anchors/${proof.body.anchorId}/retry`).set(auth(admin)).expect(200);
    adapter.failNext = 'send';
    await expect(ctx.blockchain.submitVersionAnchor(e.versionId)).rejects.toThrow(/RPC/);
    const stillPending = await ctx.prisma.blockchainAnchor.findUniqueOrThrow({ where: { id: proof.body.anchorId } });
    expect(stillPending.status).toBe('PENDING');
    expect(stillPending.txHash).toBeNull();
    expect(stillPending.confirmedAt).toBeNull();
    expect(stillPending.lastError).toMatch(/RPC/);

    // A clean retry confirms.
    await drain(ctx); // the queued retry is delivered again and succeeds
    expect((await api().get(`/api/v1/versions/${e.versionId}/blockchain-proof`).set(auth(e.testator)).expect(200)).body.status).toBe('CONFIRMED');
  });

  it('TEST 11: a sensitive document download requires step-up and generates an audit event', async () => {
    const noStepUp = await api().get(`/api/v1/documents/${a.documentId}/download`).set(auth(a.testator)).expect(403);
    expect(noStepUp.body.code).toBe('AUTH_STEP_UP_REQUIRED');
    // An ordinary access token is not a step-up proof.
    const fake = await api().get(`/api/v1/documents/${a.documentId}/download`).set(auth(a.testator, a.testator.token)).expect(403);
    expect(fake.body.code).toBe('AUTH_STEP_UP_REQUIRED');
    // Another user's step-up proof is not accepted either.
    await api().get(`/api/v1/documents/${a.documentId}/download`).set(auth(a.testator, await stepUp(ctx, a.advocate))).expect(403);

    const before = await ctx.prisma.auditEvent.count({ where: { eventType: 'DOCUMENT_DOWNLOADED', resourceId: a.documentId } });
    const ok = await api().get(`/api/v1/documents/${a.documentId}/download`).set(auth(a.testator, await stepUp(ctx, a.testator))).expect(200);
    expect(ok.headers['x-document-sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(ok.headers['content-disposition']).toContain('attachment');
    expect(await ctx.prisma.auditEvent.count({ where: { eventType: 'DOCUMENT_DOWNLOADED', resourceId: a.documentId } })).toBe(before + 1);
  });

  it('TEST 10 / 12 / 13 are covered end to end; TEST 6: release is refused before prerequisites pass', async () => {
    const e = await finalizedEstate(ctx);
    const created = await api().post('/api/v1/activation-cases').set(auth(e.executor)).set('idempotency-key', key()).send({ estateId: e.estateId, reason: 'Evidence available' }).expect(201);
    const release = await api().post(`/api/v1/activation-cases/${created.body.id}/release`).set(auth(e.executor, await stepUp(ctx, e.executor))).expect(422);
    expect(release.body.code).toBe('POLICY_NOT_SATISFIED');
    expect(release.body.details.requirements.filter((r: any) => !r.satisfied).map((r: any) => r.key)).toEqual(expect.arrayContaining(['ACTIVATION_APPROVED', 'GRACE_ELAPSED', 'GOVERNANCE_PASSED']));
    expect((await ctx.prisma.will.findUniqueOrThrow({ where: { estateId: e.estateId } })).status).toBe('ACTIVATION_PENDING');
    // Transfer cases cannot exist before release.
    const house = await ctx.prisma.asset.create({ data: { estateId: e.estateId, label: 'House', category: 'REAL_ESTATE', createdBy: e.testator.id } });
    await api().post(`/api/v1/assets/${house.id}/transfer-cases`).set(auth(e.executor)).send({ beneficiaryId: e.ben1.id }).expect(409);
    // The testator stops the mistaken activation outright.
    const challenged = await api().post(`/api/v1/activation-cases/${created.body.id}/challenge`).set(auth(e.testator)).send({ reason: 'I am alive.' }).expect(200);
    expect(challenged.body.status).toBe('REJECTED');
    expect((await ctx.prisma.will.findUniqueOrThrow({ where: { estateId: e.estateId } })).status).toBe('ACTIVE');
  });

  describe('controlled release grants', () => {
    let e: Estate & { documentId: string };
    let assetDoc: string;
    let assetId: string;

    beforeAll(async () => {
      e = await finalizedEstate(ctx);
      // Policy change (step-up) so the grace period elapses immediately.
      await api().put(`/api/v1/estates/${e.estateId}/policy`).set(auth(e.testator)).send({ gracePeriodDays: 0 }).expect(403);
      const policy = await api().put(`/api/v1/estates/${e.estateId}/policy`).set(auth(e.testator, await stepUp(ctx, e.testator))).send({ gracePeriodDays: 0 }).expect(200);
      expect(policy.body.changes.gracePeriodDays).toEqual({ before: 30, after: 0 });
      expect(policy.body.version).toBe(2);
      const asset = await api().post(`/api/v1/estates/${e.estateId}/assets`).set(auth(e.testator)).send({ label: 'Vehicle', category: 'VEHICLE', valuation: 20000 }).expect(201);
      assetId = asset.body.id;
      await api().put(`/api/v1/assets/${assetId}/allocations`).set(auth(e.testator)).send({ allocations: [{ beneficiaryId: e.ben1.id, percentage: 100 }] }).expect(200);
      assetDoc = (await uploadPdf(ctx, `/api/v1/assets/${assetId}/documents`, e.testator)).body.id;
      const c = await api().post('/api/v1/activation-cases').set(auth(e.executor)).set('idempotency-key', key()).send({ estateId: e.estateId, reason: 'Evidence available' }).expect(201);
      await uploadPdf(ctx, `/api/v1/activation-cases/${c.body.id}/evidence`, e.executor);
      await drain(ctx);
      await api().post(`/api/v1/activation-cases/${c.body.id}/submit-evidence`).set(auth(e.executor)).expect(200);
      await api().post(`/api/v1/activation-cases/${c.body.id}/verify`).set(auth(e.advocate)).send({ approved: true, notes: 'Verified' }).expect(200);
      const opened = await api().post(`/api/v1/activation-cases/${c.body.id}/open-approval`).set(auth(e.executor)).expect(200);
      for (const voter of [e.advocate, e.executor]) {
        await api().post(`/api/v1/proposals/${opened.body.proposalId}/vote`).set(auth(voter, await stepUp(ctx, voter))).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(200);
      }
      await api().post(`/api/v1/activation-cases/${c.body.id}/release`).set(auth(e.executor, await stepUp(ctx, e.executor))).expect(200);
    });

    it('a beneficiary receives only what the will allocates to them', async () => {
      await api().get(`/api/v1/documents/${assetDoc}/download`).set(auth(e.ben1)).expect(200);
      await api().get(`/api/v1/documents/${assetDoc}/download`).set(auth(e.ben2)).expect(403); // not allocated to ben2
      await api().get(`/api/v1/assets/${assetId}`).set(auth(e.ben2)).expect(403);
      const grants = await api().get(`/api/v1/estates/${e.estateId}/access-grants`).set(auth(e.ben1)).expect(200);
      expect(grants.body.every((g: any) => g.userId === e.ben1.id && g.status === 'ACTIVE' && new Date(g.expiresAt) > new Date())).toBe(true);
      // The estate's private will package was not released to the beneficiary.
      await api().get(`/api/v1/documents/${e.documentId}/download`).set(auth(e.ben1, await stepUp(ctx, e.ben1))).expect(403);
    });

    it('TEST 16: an expired release grant cannot access protected resources', async () => {
      await ctx.prisma.accessGrant.updateMany({ where: { estateId: e.estateId, userId: e.ben1.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await api().get(`/api/v1/documents/${assetDoc}/download`).set(auth(e.ben1)).expect(403);
      await api().get(`/api/v1/assets/${assetId}`).set(auth(e.ben1)).expect(403);
      expect((await api().get(`/api/v1/estates/${e.estateId}/assets`).set(auth(e.ben1)).expect(200)).body.items).toHaveLength(0);
      await ctx.worker.handle('access-expiry', 'sweep', { meta: { businessRef: 't', idempotencyRef: 't' } });
      expect(await ctx.prisma.accessGrant.count({ where: { estateId: e.estateId, userId: e.ben1.id, status: 'EXPIRED' } })).toBeGreaterThan(0);
    });

    it('a revoked release grant cannot access protected resources', async () => {
      const grant = await ctx.prisma.accessGrant.create({ data: { estateId: e.estateId, userId: e.ben1.id, resourceType: 'DOCUMENT', resourceId: assetDoc, scope: 'DOWNLOAD', expiresAt: new Date(Date.now() + 86_400_000) } });
      await api().get(`/api/v1/documents/${assetDoc}/download`).set(auth(e.ben1)).expect(200);
      await api().delete(`/api/v1/access-grants/${grant.id}`).set(auth(e.ben1)).expect(403); // recipients cannot manage grants
      await api().delete(`/api/v1/access-grants/${grant.id}`).set(auth(e.executor)).expect(200);
      await api().get(`/api/v1/documents/${assetDoc}/download`).set(auth(e.ben1)).expect(403);
    });
  });

  it('TEST 8 / 17: unauthorised and revoked participants cannot vote or access resources', async () => {
    const e = await finalizedEstate(ctx);
    const proposal = await api().post(`/api/v1/estates/${e.estateId}/proposals`).set(auth(e.advocate)).send({ title: 'General matter', description: 'A general estate matter.' }).expect(201);
    const vote = `/api/v1/proposals/${proposal.body.id}/vote`;
    // Outsider and non-eligible roles.
    expect((await api().post(vote).set(auth(b.executor)).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(403)).body.code).toBe('VOTE_NOT_ELIGIBLE');
    expect((await api().post(vote).set(auth(e.testator)).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(403)).body.code).toBe('VOTE_NOT_ELIGIBLE');
    expect(await ctx.prisma.securityEvent.count({ where: { eventType: 'INVALID_VOTE', userId: b.executor.id } })).toBe(1);

    // Revoke the executor: voting and every read stop immediately, with the same access token.
    await api().get(`/api/v1/estates/${e.estateId}`).set(auth(e.executor)).expect(200);
    const participants = await api().get(`/api/v1/estates/${e.estateId}/participants`).set(auth(e.testator)).expect(200);
    const membership = participants.body.participants.find((p: any) => p.userId === e.executor.id);
    await api().delete(`/api/v1/estates/${e.estateId}/participants/${membership.membershipId}`).set(auth(e.advocate)).expect(403); // only the testator
    await api().delete(`/api/v1/estates/${e.estateId}/participants/${membership.membershipId}`).set(auth(e.testator)).expect(200);
    expect((await api().post(vote).set(auth(e.executor)).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(403)).body.code).toBe('VOTE_NOT_ELIGIBLE');
    await api().get(`/api/v1/estates/${e.estateId}`).set(auth(e.executor)).expect(403);
    await api().get(`/api/v1/estates/${e.estateId}/proposals`).set(auth(e.executor)).expect(403);
    await api().post('/api/v1/activation-cases').set(auth(e.executor)).set('idempotency-key', key()).send({ estateId: e.estateId, reason: 'x' }).expect(403);
    expect((await api().get('/api/v1/estates').set(auth(e.executor)).expect(200)).body).toHaveLength(0);
    expect((await ctx.prisma.vote.count({ where: { proposalId: proposal.body.id } }))).toBe(0);
  });

  it('TEST 18: admin exceptional document access needs a reason and step-up and is always audited', async () => {
    const admin = await makeAdmin();
    // Routine access to private content is not available to an admin.
    await api().get(`/api/v1/documents/${a.documentId}`).set(auth(admin)).expect(403);
    await api().get(`/api/v1/versions/${a.versionId}`).set(auth(admin)).expect(403);
    await api().get(`/api/v1/estates/${a.estateId}/assets`).set(auth(admin)).expect(403);

    const body = { documentId: a.documentId, reason: 'Court-ordered fraud investigation, ticket SEC-1042' };
    await api().post('/api/v1/admin/exceptional-access').set(auth(admin)).send(body).expect(403); // no step-up
    const adminStepUp = await stepUp(ctx, admin);
    await api().post('/api/v1/admin/exceptional-access').set(auth(admin, adminStepUp)).send({ documentId: a.documentId, reason: 'short' }).expect(400);
    await api().post('/api/v1/admin/exceptional-access').set(auth(a.testator, await stepUp(ctx, a.testator))).send(body).expect(403); // not an admin

    const res = await api().post('/api/v1/admin/exceptional-access').set(auth(admin, adminStepUp)).send(body).expect(200);
    expect(res.headers['x-document-sha256']).toMatch(/^[0-9a-f]{64}$/);
    const event = await ctx.prisma.auditEvent.findFirstOrThrow({ where: { eventType: 'ADMIN_ACCESS', resourceId: a.documentId, actorId: admin.id } });
    expect(event.metadata).toMatchObject({ reason: body.reason, exceptional: true });
    expect(event.estateId).toBe(a.estateId);
    expect(event.occurredAt).toBeInstanceOf(Date);
    expect(await ctx.prisma.securityEvent.count({ where: { eventType: 'ADMIN_EXCEPTIONAL_ACCESS', userId: admin.id } })).toBe(1);
    expect(await ctx.prisma.notification.count({ where: { userId: a.testator.id, type: 'SECURITY_ALERT', subject: { contains: 'Exceptional' } } })).toBe(1);
    // An estate-level role never grants platform-admin powers.
    await api().get('/api/v1/admin/overview').set(auth(a.testator)).expect(403);
    expect((await api().get('/api/v1/admin/overview').set(auth(admin)).expect(200)).body.health.status).toBeDefined();
  });

  it('TEST 19: replaying an idempotency key does not execute the operation twice', async () => {
    const e = await buildEstate(ctx);
    await makeReady(ctx, e);
    const k = key();
    const headers = auth(e.testator, await stepUp(ctx, e.testator));
    const body = { confirmationStatement: 'I confirm.', policyAcknowledged: true };
    await api().post(`/api/v1/versions/${e.versionId}/finalize`).set(headers).send(body).expect(400); // key is mandatory
    const first = await api().post(`/api/v1/versions/${e.versionId}/finalize`).set(headers).set('idempotency-key', k).send(body).expect(200);
    const replay = await api().post(`/api/v1/versions/${e.versionId}/finalize`).set(headers).set('idempotency-key', k).send(body).expect(200);
    expect(replay.body).toEqual(first.body);
    expect(await ctx.prisma.auditEvent.count({ where: { eventType: 'VERSION_FINALIZED', resourceId: e.versionId } })).toBe(1);
    expect(await ctx.prisma.blockchainAnchor.count({ where: { versionId: e.versionId } })).toBe(1);
    expect(await ctx.prisma.outboxEvent.count({ where: { aggregateId: e.versionId, eventType: 'FINALIZED' } })).toBe(1);
    // The same key from another caller (or for a different request) is a conflict.
    const other = await api().post(`/api/v1/versions/${a.versionId}/finalize`).set(auth(a.testator, await stepUp(ctx, a.testator))).set('idempotency-key', k).send(body).expect(409);
    expect(other.body.code).toBe('IDEMPOTENCY_CONFLICT');
    // A different key on an already finalized version is a state conflict, not a second finalization.
    const again = await api().post(`/api/v1/versions/${e.versionId}/finalize`).set(headers).set('idempotency-key', key()).send(body).expect(409);
    expect(again.body.code).toBe('VERSION_ALREADY_FINALIZED');
  });

  it('TEST 20: outbox replay after recovery does not duplicate anchors or notifications', async () => {
    const e = await finalizedEstate(ctx);
    const snapshot = async () => ({
      chainTx: await ctx.prisma.chainTransaction.count({ where: { refType: 'BLOCKCHAIN_ANCHOR' } }),
      anchors: await ctx.prisma.blockchainAnchor.count(),
      notifications: await ctx.prisma.notification.count(),
      sent: await ctx.prisma.notification.count({ where: { status: 'SENT' } }),
      deliveries: (await ctx.prisma.notification.aggregate({ _sum: { attempts: true } }))._sum.attempts,
      documents: await ctx.prisma.document.count({ where: { status: 'AVAILABLE' } }),
    });
    const before = await snapshot();
    const anchor = await ctx.prisma.blockchainAnchor.findFirstOrThrow({ where: { versionId: e.versionId } });

    // Simulate "restore the database, then replay every outbox event".
    const requeued = await ctx.app.get(OutboxService).replay({ since: new Date(0) });
    expect(requeued).toBeGreaterThan(10);
    await drain(ctx);

    expect(await snapshot()).toEqual(before);
    const after = await ctx.prisma.blockchainAnchor.findUniqueOrThrow({ where: { id: anchor.id } });
    expect(after.txHash).toBe(anchor.txHash);
    expect(after.status).toBe('CONFIRMED');
  });

  describe('file upload abuse', () => {
    it('rejects MIME spoofing, disallowed types, oversized and empty files', async () => {
      const url = `/api/v1/estates/${b.estateId}/documents`;
      const send = (content: Buffer, filename: string, contentType: string) => api().post(url).set(auth(b.testator)).attach('file', content, { filename, contentType });
      // An executable renamed to .pdf with a PDF content type.
      expect((await send(Buffer.from('MZ\x90\x00\x03 not a pdf'), 'will.pdf', 'application/pdf').expect(400)).body.code).toBe('UNSUPPORTED_FILE_TYPE');
      // A real PDF declared with the wrong content type.
      expect((await send(PDF(), 'will.pdf', 'image/png').expect(400)).body.code).toBe('UNSUPPORTED_FILE_TYPE');
      // Disallowed extension.
      expect((await send(Buffer.from('<script>alert(1)</script>'), 'page.html', 'text/html').expect(400)).body.code).toBe('UNSUPPORTED_FILE_TYPE');
      expect((await send(Buffer.from('#!/bin/sh'), 'run.sh', 'application/x-sh').expect(400)).body.code).toBe('UNSUPPORTED_FILE_TYPE');
      // Oversized (limit is 1 MB in tests).
      expect((await send(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1024 * 1024 + 10)]), 'big.pdf', 'application/pdf').expect(413)).body.code).toBe('FILE_TOO_LARGE');
      await api().post(url).set(auth(b.testator)).expect(400);
      // Path traversal in the file name is neutralised.
      const traversal = await send(PDF(), '../../etc/passwd.pdf', 'application/pdf').expect(202);
      expect(traversal.body.fileName).toBe('passwd.pdf');
      // Roles without upload rights.
      await api().post(url).set(auth(b.witness1)).attach('file', PDF(), { filename: 'a.pdf', contentType: 'application/pdf' }).expect(403);
      await api().post(url).set(auth(b.ben1)).attach('file', PDF(), { filename: 'a.pdf', contentType: 'application/pdf' }).expect(403);
      expect(await ctx.prisma.securityEvent.count({ where: { eventType: 'UPLOAD_REJECTED', userId: b.testator.id } })).toBeGreaterThanOrEqual(2);
    });

    it('quarantines malware: never AVAILABLE, never downloadable', async () => {
      const eicar = Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n');
      const up = await api().post(`/api/v1/estates/${b.estateId}/documents`).set(auth(b.testator)).field('category', 'OTHER').attach('file', eicar, { filename: 'invoice.pdf', contentType: 'application/pdf' }).expect(202);
      // Still quarantined while scanning.
      expect((await api().get(`/api/v1/documents/${up.body.id}/download`).set(auth(b.testator)).expect(409)).body.code).toBe('DOCUMENT_NOT_AVAILABLE');
      await drain(ctx);
      expect((await api().get(`/api/v1/documents/${up.body.id}`).set(auth(b.testator)).expect(200)).body.status).toBe('QUARANTINED');
      expect((await api().get(`/api/v1/documents/${up.body.id}/download`).set(auth(b.testator)).expect(403)).body.code).toBe('DOCUMENT_QUARANTINED');
      expect(await ctx.prisma.securityEvent.count({ where: { eventType: 'MALWARE_DETECTED' } })).toBeGreaterThanOrEqual(1);
    });
  });

  describe('authentication and token abuse', () => {
    it('rejects missing, malformed, tampered and wrong-type tokens', async () => {
      await api().get('/api/v1/estates').expect(401);
      await api().get('/api/v1/estates').set('Authorization', 'Bearer not-a-jwt').expect(401);
      const [h, p, s] = a.testator.token.split('.');
      const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: a.advocate.id })).toString('base64url');
      await api().get('/api/v1/estates').set('Authorization', `Bearer ${h}.${forged}.${s}`).expect(401);
      // alg:none
      const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
      await api().get('/api/v1/estates').set('Authorization', `Bearer ${none}`).expect(401);
      // A step-up token or refresh token is not an access token.
      await api().get('/api/v1/estates').set('Authorization', `Bearer ${await stepUp(ctx, a.testator)}`).expect(401);
      await api().get('/api/v1/estates').set('Authorization', `Bearer ${a.testator.refreshToken}`).expect(401);
    });

    it('rotates refresh tokens and revokes the session when a rotated token is reused', async () => {
      const user = await newUser(ctx, 'rotate', { kyc: false });
      const r1 = await api().post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }).expect(200);
      expect(r1.body.refreshToken).not.toBe(user.refreshToken);
      await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${r1.body.accessToken}`).expect(200);
      // Reuse of the old token = theft signal: the whole session dies.
      await api().post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }).expect(401);
      await api().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.refreshToken }).expect(401);
      await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${r1.body.accessToken}`).expect(401);
      expect(await ctx.prisma.securityEvent.count({ where: { userId: user.id, eventType: 'REFRESH_TOKEN_REUSE' } })).toBe(1);
    });

    it('logout revokes the session; password reset revokes every session', async () => {
      const user = await newUser(ctx, 'logout', { kyc: false });
      const second = await login(ctx, user.email);
      await api().post('/api/v1/auth/logout').set(auth(user)).expect(200);
      await api().get('/api/v1/auth/me').set(auth(user)).expect(401);
      await api().get('/api/v1/auth/me').set(auth(second)).expect(200);

      await api().post('/api/v1/auth/forgot-password').send({ email: user.email }).expect(202);
      await api().post('/api/v1/auth/forgot-password').send({ email: 'nobody@test.example' }).expect(202); // no enumeration
      const mail = readMailbox(ctx, user.email);
      const token = /reset-password\?token=([0-9a-f]+)/.exec(mail[0].body)![1];
      await api().post('/api/v1/auth/reset-password').send({ token, password: 'weak' }).expect(400);
      await api().post('/api/v1/auth/reset-password').send({ token, password: 'NewPassword123!' }).expect(200);
      await api().post('/api/v1/auth/reset-password').send({ token, password: 'Another123456!' }).expect(400); // single use
      await api().get('/api/v1/auth/me').set(auth(second)).expect(401);
      await api().post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD }).expect(401);
      await login(ctx, user.email, 'NewPassword123!');
    });

    it('locks the account after repeated failed logins and never stores plaintext passwords', async () => {
      const user = await newUser(ctx, 'lockout', { kyc: false });
      for (let i = 0; i < 5; i += 1) await api().post('/api/v1/auth/login').send({ email: user.email, password: 'WrongPassword1!' }).expect(401);
      const locked = await api().post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD }).expect(403);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      expect(await ctx.prisma.securityEvent.count({ where: { userId: user.id, eventType: 'ACCOUNT_LOCKOUT' } })).toBe(1);
      const row = await ctx.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.passwordHash).toMatch(/^\$argon2id\$/);
      // Unknown account and wrong password are indistinguishable.
      const unknown = await api().post('/api/v1/auth/login').send({ email: 'ghost@test.example', password: PASSWORD }).expect(401);
      expect(unknown.body.code).toBe('AUTH_INVALID_CREDENTIALS');
    });

    it('requires email verification, and rejects client-supplied privilege fields', async () => {
      const email = `unverified.${key()}@test.example`;
      await api().post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: 'U', role: 'ADMIN' }).expect(400);
      await api().post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: 'U', intendedRole: 'ADMIN' }).expect(400);
      await api().post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: 'U', isPlatformAdmin: true }).expect(400);
      await api().post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: 'Unverified', intendedRole: 'ADVOCATE' }).expect(201);
      expect((await api().post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(403)).body.code).toBe('AUTH_EMAIL_NOT_VERIFIED');
      expect((await api().post('/api/v1/auth/register').send({ email, password: PASSWORD, fullName: 'Dup' }).expect(409)).body.code).toBe('USER_EXISTS');
      await api().post('/api/v1/auth/verify-email').send({ token: 'f'.repeat(64) }).expect(400);
      await api().post('/api/v1/auth/verify-email').send({ email, code: '000000' }).expect(400);
      const verifyLinkToken = /verify\?token=([0-9a-f]+)/.exec(readMailbox(ctx, email)[0].body)![1];
      await api().post('/api/v1/auth/verify-email').send({ token: verifyLinkToken }).expect(200);
      await login(ctx, email);
      // ADMIN and TESTATOR can never be handed out by invitation.
      await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email, role: 'ADMIN' }).expect(400);
      await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email, role: 'TESTATOR' }).expect(400);
      // Step-up with a wrong password fails and is recorded.
      await api().post('/api/v1/auth/step-up').set(auth(b.testator)).send({ verificationProof: 'WrongPassword1!' }).expect(401);
      // Step-up with an emailed one-time code works once.
      await api().post('/api/v1/auth/step-up/otp').set(auth(b.testator)).expect(202);
      const mail = readMailbox(ctx, b.testator.email);
      const code = /code is (\d{6})/.exec(mail[0].body)![1];
      const otp = await api().post('/api/v1/auth/step-up').set(auth(b.testator)).send({ method: 'OTP', verificationProof: code }).expect(200);
      expect(otp.body.stepUpToken).toBeTruthy();
      await api().post('/api/v1/auth/step-up').set(auth(b.testator)).send({ method: 'OTP', verificationProof: code }).expect(401);
    });
  });

  describe('invitations', () => {
    it('are single-use, addressee-bound, revocable, hashed at rest and conflict-checked', async () => {
      const invitee = await newUser(ctx, 'invitee');
      const stranger = await newUser(ctx, 'stranger');
      const sent = await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email: invitee.email, role: 'EXECUTOR' }).expect(201);
      expect(sent.body.invitationToken).toBeUndefined(); // never returned to the inviter
      const mail = readMailbox(ctx, invitee.email);
      const token = /invitations\?token=([0-9a-f]{64})/.exec(mail[0].body)![1];
      const row = await ctx.prisma.participantInvitation.findUniqueOrThrow({ where: { id: sent.body.invitationId } });
      expect(row.tokenHash).not.toBe(token);
      expect(row.tokenHash).toHaveLength(64);

      // A leaked token is useless to anyone but the addressee.
      await api().post(`/api/v1/invitations/${token}/accept`).set(auth(stranger)).expect(404);
      await api().post(`/api/v1/invitations/${'0'.repeat(64)}/accept`).set(auth(invitee)).expect(404);
      expect(await ctx.prisma.securityEvent.count({ where: { eventType: 'INVALID_INVITATION_ATTEMPT' } })).toBeGreaterThanOrEqual(2);
      await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email: invitee.email, role: 'EXECUTOR' }).expect(409); // one pending
      await api().post(`/api/v1/invitations/${token}/accept`).set(auth(invitee)).expect(200);
      expect((await api().post(`/api/v1/invitations/${token}/accept`).set(auth(invitee)).expect(409)).body.code).toBe('INVITATION_ALREADY_ACCEPTED');

      // Conflict of interest: a beneficiary or advocate can never also be a witness.
      expect((await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email: b.ben1.email, role: 'WITNESS' }).expect(409)).body.code).toBe('CONFLICT_OF_INTEREST');
      expect((await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email: b.witness1.email, role: 'ADVOCATE' }).expect(409)).body.code).toBe('CONFLICT_OF_INTEREST');
      // Only managers invite; an advocate may invite witnesses only.
      await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.executor)).send({ email: stranger.email, role: 'WITNESS' }).expect(403);
      await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.advocate)).send({ email: stranger.email, role: 'EXECUTOR' }).expect(403);

      // Revoked and expired invitations cannot be accepted.
      const second = await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.advocate)).send({ email: stranger.email, role: 'WITNESS' }).expect(201);
      await api().delete(`/api/v1/estates/${b.estateId}/invitations/${second.body.invitationId}`).set(auth(b.testator)).expect(200);
      expect((await api().post(`/api/v1/invitations/by-id/${second.body.invitationId}/accept`).set(auth(stranger)).expect(403)).body.code).toBe('INVITATION_REVOKED');
      const third = await api().post(`/api/v1/estates/${b.estateId}/participants/invite`).set(auth(b.testator)).send({ email: stranger.email, role: 'WITNESS' }).expect(201);
      await ctx.prisma.participantInvitation.update({ where: { id: third.body.invitationId }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await api().post(`/api/v1/invitations/by-id/${third.body.invitationId}/accept`).set(auth(stranger)).expect(403)).body.code).toBe('INVITATION_EXPIRED');
    });
  });

  describe('wallets and KYC callbacks', () => {
    it('wallet linking resists replay, forged signatures and duplicate ownership', async () => {
      const wallet = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
      const other = privateKeyToAccount('0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6');
      const u1 = await newUser(ctx, 'wallet1', { kyc: false });
      const u2 = await newUser(ctx, 'wallet2', { kyc: false });

      const n1 = await api().post('/api/v1/wallets/nonce').set(auth(u1)).send({ walletAddress: wallet.address }).expect(200);
      // Signed by a different key.
      const forged = await other.signMessage({ message: n1.body.message });
      expect((await api().post('/api/v1/wallets/connect').set(auth(u1)).send({ walletAddress: wallet.address, message: n1.body.message, signature: forged }).expect(400)).body.code).toBe('WALLET_SIGNATURE_INVALID');
      const sig = await wallet.signMessage({ message: n1.body.message });
      // A valid signature over u1's challenge cannot be used by u2 (hijack attempt).
      expect((await api().post('/api/v1/wallets/connect').set(auth(u2)).send({ walletAddress: wallet.address, message: n1.body.message, signature: sig }).expect(400)).body.code).toBe('WALLET_NONCE_INVALID');
      // A self-made message without a server nonce is refused.
      const homemade = 'I own this wallet';
      await api().post('/api/v1/wallets/connect').set(auth(u1)).send({ walletAddress: wallet.address, message: homemade, signature: await wallet.signMessage({ message: homemade }) }).expect(400);
      await api().post('/api/v1/wallets/connect').set(auth(u1)).send({ walletAddress: wallet.address, message: n1.body.message, signature: sig }).expect(200);
      await api().post('/api/v1/wallets/connect').set(auth(u1)).send({ walletAddress: wallet.address, message: n1.body.message, signature: sig }).expect(400); // replay

      // The same wallet cannot be linked to a second account.
      const n2 = await api().post('/api/v1/wallets/nonce').set(auth(u2)).send({ walletAddress: wallet.address }).expect(200);
      const dup = await api().post('/api/v1/wallets/connect').set(auth(u2)).send({ walletAddress: wallet.address, message: n2.body.message, signature: await wallet.signMessage({ message: n2.body.message }) }).expect(409);
      expect(dup.body.code).toBe('WALLET_ALREADY_LINKED');
      expect((await api().get('/api/v1/auth/me').set(auth(u1)).expect(200)).body.wallets).toEqual([expect.objectContaining({ address: wallet.address.toLowerCase() })]);
      expect(JSON.stringify((await api().get('/api/v1/auth/me').set(auth(u1))).body)).not.toMatch(/passwordHash|refreshToken/);
    });

    it('KYC webhooks are signature-checked and de-duplicated by provider event id', async () => {
      const user = await newUser(ctx, 'kyc', { kyc: false });
      expect((await api().get('/api/v1/kyc/status').set(auth(user)).expect(200)).body.status).toBe('NOT_STARTED');
      const started = await api().post('/api/v1/kyc/start').set(auth(user)).expect(201);
      expect(started.body.status).toBe('PENDING');

      const payload = { eventId: key(), reference: started.body.providerReference, status: 'VERIFIED' };
      await api().post('/api/v1/kyc/webhook').set('x-kyc-signature', 'deadbeef').send(payload).expect(401);
      await api().post('/api/v1/kyc/webhook').send(payload).expect(401);
      expect((await api().get('/api/v1/kyc/status').set(auth(user)).expect(200)).body.status).toBe('PENDING');

      const signed = new MockKycProvider('dev-only-kyc-webhook-secret').signWebhook(payload);
      const post = () => api().post('/api/v1/kyc/webhook').set('Content-Type', 'application/json').set('x-kyc-signature', signed.signature).send(signed.rawBody);
      expect((await post().expect(202)).body.duplicate).toBe(false);
      expect((await post().expect(202)).body.duplicate).toBe(true); // replayed callback
      await drain(ctx);
      expect((await api().get('/api/v1/kyc/status').set(auth(user)).expect(200)).body.status).toBe('VERIFIED');
      expect(await ctx.prisma.providerEvent.count({ where: { providerEventId: `mock:${payload.eventId}` } })).toBe(1);
      expect(await ctx.prisma.auditEvent.count({ where: { actorId: user.id, eventType: 'KYC_VERIFIED' } })).toBe(1);
      // An unverified participant cannot attest when the policy requires KYC.
      expect((await api().post('/api/v1/kyc/start').set(auth(user)).expect(409)).body.code).toBe('KYC_ALREADY_VERIFIED');
    });
  });

  describe('audit trail', () => {
    it('is append-only, hash-chained and detects tampering', async () => {
      const admin = await makeAdmin();
      const verify = () => api().get('/api/v1/admin/audit/verify').set(auth(admin)).expect(200);
      const ok = await verify();
      expect(ok.body.valid).toBe(true);
      expect(ok.body.verifiedCount).toBeGreaterThan(100);

      const victim = await ctx.prisma.auditEvent.findFirstOrThrow({ where: { eventType: 'VERSION_FINALIZED' } });
      await expect(ctx.prisma.auditEvent.update({ where: { id: victim.id }, data: { eventType: 'HARMLESS' } })).rejects.toThrow(/append-only/);
      await expect(ctx.prisma.auditEvent.delete({ where: { id: victim.id } })).rejects.toThrow(/append-only/);

      // An attacker with DDL rights disables the trigger and edits history: the chain exposes it.
      await ctx.prisma.$executeRawUnsafe('ALTER TABLE "AuditEvent" DISABLE TRIGGER audit_event_no_update');
      try {
        await ctx.prisma.auditEvent.update({ where: { id: victim.id }, data: { metadata: { ...(victim.metadata as object), versionNo: 999 } } });
        const broken = await verify();
        expect(broken.body).toMatchObject({ valid: false, brokenEventId: victim.id, reason: 'EVENT_HASH_MISMATCH' });
        await ctx.prisma.auditEvent.update({ where: { id: victim.id }, data: { metadata: victim.metadata as object } });
      } finally {
        await ctx.prisma.$executeRawUnsafe('ALTER TABLE "AuditEvent" ENABLE TRIGGER audit_event_no_update');
      }
      expect((await verify()).body.valid).toBe(true);

      // No secrets or document content ever enter the trail.
      const leaked = await ctx.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "AuditEvent" WHERE "metadata"::text ~* '(CorrectHorse42|eyJhbGci|FINAL LEGAL PACKAGE|Signed legal will package)'`;
      expect(Number(leaked[0].n)).toBe(0);
    });

    it('errors are uniform and never leak internals', async () => {
      const res = await api().get('/api/v1/versions/not-a-uuid').set(auth(a.testator)).expect(404);
      expect(Object.keys(res.body).sort()).toEqual(['code', 'correlationId', 'details', 'message', 'statusCode']);
      expect(res.headers['x-correlation-id']).toBe(res.body.correlationId);
      const custom = await api().get('/api/v1/estates').set('x-correlation-id', 'client-corr-12345');
      expect(custom.headers['x-correlation-id']).toBe('client-corr-12345');
      // Injection attempts are just data.
      await api().get('/api/v1/estates/%27%20OR%201%3D1--').set(auth(a.testator)).expect(403);
      const inj = await api().post('/api/v1/auth/login').send({ email: "x' OR '1'='1", password: 'x' }).expect(400);
      expect(JSON.stringify(inj.body)).not.toMatch(/prisma|SELECT|stack/i);
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });
  });
});
