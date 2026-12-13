/** Concurrency tests (spec section 78): no duplicate state transitions under simultaneous requests. */
import { Ctx, auth, buildEstate, drain, finalizedEstate, key, makeReady, start, stepUp, uploadPdf } from '../helpers';

describe('Concurrency', () => {
  let ctx: Ctx;
  const api = () => ctx.http;
  const statuses = (results: { status: number }[]) => results.map((r) => r.status).sort();

  beforeAll(async () => {
    ctx = await start();
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('TEST 14: two simultaneous finalizations yield exactly one finalization and one ACTIVE version', async () => {
    const e = await buildEstate(ctx);
    await makeReady(ctx, e);
    const headers = auth(e.testator, await stepUp(ctx, e.testator));
    const body = { confirmationStatement: 'I confirm.', policyAcknowledged: true };
    const results = await Promise.all([0, 1, 2].map(() => api().post(`/api/v1/versions/${e.versionId}/finalize`).set(headers).set('idempotency-key', key()).send(body)));
    expect(statuses(results)).toEqual([200, 409, 409]);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'VERSION_ALREADY_FINALIZED')).toBe(true);
    expect(await ctx.prisma.willVersion.count({ where: { estateId: e.estateId, status: 'ACTIVE' } })).toBe(1);
    expect(await ctx.prisma.blockchainAnchor.count({ where: { versionId: e.versionId } })).toBe(1);
    expect(await ctx.prisma.auditEvent.count({ where: { resourceId: e.versionId, eventType: 'VERSION_FINALIZED' } })).toBe(1);
    // The same idempotency key sent twice at once: one runs, the other replays or conflicts - never two runs.
    const e2 = await buildEstate(ctx);
    await makeReady(ctx, e2);
    const h2 = auth(e2.testator, await stepUp(ctx, e2.testator));
    const k = key();
    const same = await Promise.all([0, 1].map(() => api().post(`/api/v1/versions/${e2.versionId}/finalize`).set(h2).set('idempotency-key', k).send(body)));
    expect(same.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect(same.every((r) => r.status === 200 || r.body.code === 'IDEMPOTENCY_CONFLICT')).toBe(true);
    expect(await ctx.prisma.auditEvent.count({ where: { resourceId: e2.versionId, eventType: 'VERSION_FINALIZED' } })).toBe(1);
  });

  it('the database refuses a second ACTIVE version for an estate, whatever the application does', async () => {
    const e = await finalizedEstate(ctx);
    const v2 = await ctx.prisma.willVersion.create({ data: { willId: e.willId, estateId: e.estateId, versionNo: 2, createdBy: e.testator.id } });
    await expect(ctx.prisma.willVersion.update({ where: { id: v2.id }, data: { status: 'ACTIVE' } })).rejects.toThrow();
    await expect(ctx.prisma.willVersion.create({ data: { willId: e.willId, estateId: e.estateId, versionNo: 2, createdBy: e.testator.id } })).rejects.toThrow(); // UNIQUE(estate, versionNo)
    await ctx.prisma.willVersion.delete({ where: { id: v2.id } });
  });

  it('two simultaneous version creations yield one draft', async () => {
    const e = await finalizedEstate(ctx);
    const results = await Promise.all([0, 1, 2].map(() => api().post(`/api/v1/wills/${e.willId}/versions`).set(auth(e.testator)).send({})));
    expect(statuses(results)).toEqual([201, 409, 409]);
    expect(await ctx.prisma.willVersion.count({ where: { estateId: e.estateId } })).toBe(2);
  });

  it('TEST 15 / TEST 7: simultaneous votes and approvals are counted once', async () => {
    const e = await finalizedEstate(ctx);
    const proposal = await api().post(`/api/v1/estates/${e.estateId}/proposals`).set(auth(e.advocate)).send({ title: 'Matter', description: 'A matter.' }).expect(201);
    const vote = () => api().post(`/api/v1/proposals/${proposal.body.id}/vote`).set(auth(e.ben1)).set('idempotency-key', key()).send({ choice: 'FOR' });
    const results = await Promise.all([vote(), vote(), vote(), vote()]);
    expect(statuses(results)).toEqual([200, 409, 409, 409]);
    expect(await ctx.prisma.vote.count({ where: { proposalId: proposal.body.id, voterId: e.ben1.id } })).toBe(1);
    const row = await ctx.prisma.proposal.findUniqueOrThrow({ where: { id: proposal.body.id } });
    expect([row.votesFor, row.votesAgainst, row.status]).toEqual([1, 0, 'OPEN']);

    // Different voters at the same instant: tally is exact and the proposal resolves once.
    const [r1, r2] = await Promise.all([e.advocate, e.executor].map((u) => api().post(`/api/v1/proposals/${proposal.body.id}/vote`).set(auth(u)).set('idempotency-key', key()).send({ choice: 'AGAINST' })));
    expect([r1.status, r2.status].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    const done = await ctx.prisma.proposal.findUniqueOrThrow({ where: { id: proposal.body.id }, include: { votes: true } });
    expect(done.votesFor + done.votesAgainst + done.votesAbstain).toBe(done.votes.length);
    expect(await ctx.prisma.auditEvent.count({ where: { resourceId: proposal.body.id, eventType: 'PROPOSAL_RESOLVED' } })).toBeLessThanOrEqual(1);

    // Task approval: a manual workflow task approved four times at once counts once.
    const wf = await api().post(`/api/v1/estates/${e.estateId}/workflow/trigger`).set(auth(e.testator)).send({ type: 'ESTATE_REVIEW' }).expect(201);
    const taskId = wf.body.tasks[0].id;
    await api().post(`/api/v1/tasks/${taskId}/approve`).set(auth(e.executor)).set('idempotency-key', key()).send({}).expect(403); // wrong role
    const approvals = await Promise.all([0, 1, 2, 3].map(() => api().post(`/api/v1/tasks/${taskId}/approve`).set(auth(e.advocate)).set('idempotency-key', key()).send({})));
    expect(statuses(approvals)).toEqual([200, 409, 409, 409]);
    expect(await ctx.prisma.auditEvent.count({ where: { resourceId: taskId, eventType: 'TASK_APPROVED' } })).toBe(1);
    expect((await api().get(`/api/v1/workflows/${wf.body.id}`).set(auth(e.testator)).expect(200)).body.state).toBe('COMPLETED');
    await api().post(`/api/v1/tasks/${taskId}/reject`).set(auth(e.advocate)).send({ reason: 'late' }).expect(409);
  });

  it('two simultaneous activation submissions yield one open case', async () => {
    const e = await finalizedEstate(ctx);
    const submit = (u: typeof e.executor) => api().post('/api/v1/activation-cases').set(auth(u)).set('idempotency-key', key()).send({ estateId: e.estateId, reason: 'Evidence available' });
    const results = await Promise.all([submit(e.executor), submit(e.advocate), submit(e.executor)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 201).every((r) => [409, 422].includes(r.status))).toBe(true);
    expect(await ctx.prisma.activationCase.count({ where: { estateId: e.estateId } })).toBe(1);
    // The database constraint holds on its own.
    const open = await ctx.prisma.activationCase.findFirstOrThrow({ where: { estateId: e.estateId } });
    await expect(ctx.prisma.activationCase.create({ data: { estateId: e.estateId, willVersionId: open.willVersionId, requesterId: e.executor.id, triggerSource: 'EXECUTOR', reason: 'dup' } })).rejects.toThrow();
  });

  it('two simultaneous asset transfer executions send one transaction; allocations never exceed 100%', async () => {
    const e = await finalizedEstate(ctx);
    await api().put(`/api/v1/estates/${e.estateId}/policy`).set(auth(e.testator, await stepUp(ctx, e.testator))).send({ gracePeriodDays: 0, transferRequiresGovernance: false }).expect(200);
    const asset = await api().post(`/api/v1/estates/${e.estateId}/assets`).set(auth(e.testator)).send({ label: 'ETH', category: 'CRYPTOCURRENCY', isDigital: true, tokenStandard: 'NATIVE_ETH' }).expect(201);

    // Concurrent allocations that individually fit but jointly exceed 100%.
    const alloc = (u: string, pct: number) => api().post(`/api/v1/assets/${asset.body.id}/allocations`).set(auth(e.testator)).send({ beneficiaryId: u, percentage: pct });
    const allocs = await Promise.all([alloc(e.ben1.id, 70), alloc(e.ben2.id, 70)]);
    expect(statuses(allocs)).toEqual([201, 422]);
    const total = await ctx.prisma.assetAllocation.aggregate({ where: { assetId: asset.body.id }, _sum: { percentage: true } });
    expect(Number(total._sum.percentage)).toBe(70);
    const winner = (await ctx.prisma.assetAllocation.findFirstOrThrow({ where: { assetId: asset.body.id } })).beneficiaryId;
    const beneficiary = winner === e.ben1.id ? e.ben1 : e.ben2;

    // Drive the estate to release.
    const c = await api().post('/api/v1/activation-cases').set(auth(e.executor)).set('idempotency-key', key()).send({ estateId: e.estateId, reason: 'Evidence available' }).expect(201);
    await uploadPdf(ctx, `/api/v1/activation-cases/${c.body.id}/evidence`, e.executor);
    await drain(ctx);
    await api().post(`/api/v1/activation-cases/${c.body.id}/submit-evidence`).set(auth(e.executor)).expect(200);
    await api().post(`/api/v1/activation-cases/${c.body.id}/verify`).set(auth(e.advocate)).send({ approved: true, notes: 'ok' }).expect(200);
    const opened = await api().post(`/api/v1/activation-cases/${c.body.id}/open-approval`).set(auth(e.executor)).expect(200);
    for (const u of [e.advocate, e.executor]) await api().post(`/api/v1/proposals/${opened.body.proposalId}/vote`).set(auth(u, await stepUp(ctx, u))).set('idempotency-key', key()).send({ choice: 'FOR' }).expect(200);
    const executorStepUp = await stepUp(ctx, e.executor);
    // Two simultaneous releases: one succeeds, grants are not duplicated.
    const releases = await Promise.all([0, 1].map(() => api().post(`/api/v1/activation-cases/${c.body.id}/release`).set(auth(e.executor, executorStepUp))));
    expect(statuses(releases)).toEqual([200, 409]);
    const grants = await ctx.prisma.accessGrant.findMany({ where: { estateId: e.estateId } });
    expect(new Set(grants.map((g) => `${g.userId}:${g.resourceType}:${g.resourceId}:${g.scope}`)).size).toBe(grants.length);
    await api().post(`/api/v1/activation-cases/${c.body.id}/start-execution`).set(auth(e.executor)).expect(200);

    const transfer = await ctx.prisma.transferCase.findFirstOrThrow({ where: { assetId: asset.body.id } });
    await ctx.prisma.authIdentity.create({ data: { userId: beneficiary.id, provider: 'wallet', providerId: '0x00000000000000000000000000000000000000aa', walletAddress: '0x00000000000000000000000000000000000000aa', verifiedAt: new Date() } });
    await api().patch(`/api/v1/transfer-cases/${transfer.id}`).set(auth(e.executor)).send({ recipientWallet: '0x00000000000000000000000000000000000000Aa', amount: '5' }).expect(200);
    await api().post(`/api/v1/transfer-cases/${transfer.id}/submit`).set(auth(e.executor)).expect(200);
    await api().post(`/api/v1/transfer-cases/${transfer.id}/approve`).set(auth(e.executor, executorStepUp)).expect(403); // four-eyes: not the executor
    await api().post(`/api/v1/transfer-cases/${transfer.id}/approve`).set(auth(e.advocate, await stepUp(ctx, e.advocate))).expect(200);

    const executions = await Promise.all([0, 1, 2].map(() => api().post(`/api/v1/transfer-cases/${transfer.id}/execute`).set(auth(e.executor, executorStepUp)).set('idempotency-key', key())));
    expect(statuses(executions)).toEqual([202, 409, 409]);
    await drain(ctx);
    // Re-delivering the job changes nothing.
    await ctx.worker.handle('asset-transfer', 'execute-transfer', { aggregateId: transfer.id, meta: { businessRef: 't', idempotencyRef: 't' } });
    expect(await ctx.prisma.chainTransaction.count({ where: { refType: 'TRANSFER_CASE', refId: transfer.id } })).toBe(1);
    expect(await ctx.prisma.auditEvent.count({ where: { resourceId: transfer.id, eventType: 'ASSET_TRANSFER_INITIATED' } })).toBe(1);
    expect((await ctx.prisma.transferCase.findUniqueOrThrow({ where: { id: transfer.id } })).status).toBe('COMPLETED');
  });

  it('the audit chain stays valid under concurrent writers', async () => {
    const users = await Promise.all([buildEstate(ctx), buildEstate(ctx)]);
    await Promise.all(users.flatMap((e) => [1, 2, 3, 4, 5].map((i) => api().patch(`/api/v1/estates/${e.estateId}`).set(auth(e.testator)).send({ description: `update ${i}` }))));
    const chain = await ctx.app.get(require('../../src/modules/audit/audit.service').AuditService).verifyChain();
    expect(chain.valid).toBe(true);
  });
});
