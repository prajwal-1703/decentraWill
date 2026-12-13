/**
 * Integration tests for the infrastructure adapters: PostgreSQL constraints
 * through Prisma, the outbox -> BullMQ (Redis) -> worker path, object storage,
 * the notification adapter, the viem blockchain adapter against a stub
 * JSON-RPC node, health and metrics.
 */
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { AddressInfo } from 'net';
import { Ctx, auth, buildEstate, finalizedEstate, newUser, start } from '../helpers';
import { LocalStorageProvider } from '../../src/modules/documents/storage.service';
import { ViemBlockchainAdapter } from '../../src/modules/blockchain/viem.adapter';
import { SimulatedBlockchainAdapter } from '../../src/modules/blockchain/simulated.adapter';
import { MockNotificationProvider, NotificationService } from '../../src/modules/notifications/notification.service';
import { OutboxService } from '../../src/jobs/outbox.service';
import { QueueService } from '../../src/jobs/queue.service';

describe('Infrastructure integration', () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await start();
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('health, readiness and metrics report real dependency state', async () => {
    const health = await ctx.http.get('/health').expect(200);
    expect(health.body.services).toEqual({ application: 'UP', database: 'UP', redis: 'UP', storage: 'UP', blockchain: process.env.BLOCKCHAIN_MODE === 'live' ? 'UP' : 'SIMULATED' });
    await ctx.http.get('/health/live').expect(200);
    await ctx.http.get('/health/ready').expect(200);
    await ctx.http.get('/api/v1/health').expect(200);
    const metrics = await ctx.http.get('/metrics').expect(200);
    for (const name of ['dw_http_requests_total', 'dw_http_request_duration_seconds_bucket', 'dw_queue_depth', 'dw_blockchain_pending_transactions', 'dw_blockchain_reconciliation_backlog', 'dw_proof_of_life_backlog', 'dw_governance_backlog', 'dw_asset_transfer_backlog', 'dw_storage_usage_bytes', 'dw_outbox_backlog']) {
      expect(metrics.text).toContain(name);
    }
    // Metric labels use route templates, never raw ids.
    expect(metrics.text).not.toMatch(/route="[^"]*[0-9a-f]{8}-[0-9a-f]{4}/);
    const docs = await ctx.http.get('/api/docs-json').expect(200);
    expect(Object.keys(docs.body.paths).length).toBeGreaterThan(80);
    expect(docs.body.paths['/api/v1/versions/{versionId}/finalize']).toBeDefined();
  });

  it('PostgreSQL enforces the documented constraints', async () => {
    const e = await buildEstate(ctx);
    const asset = await ctx.prisma.asset.create({ data: { estateId: e.estateId, label: 'A', category: 'CUSTOM', createdBy: e.testator.id } });
    await expect(ctx.prisma.assetAllocation.create({ data: { assetId: asset.id, beneficiaryId: e.ben1.id, percentage: 150 } })).rejects.toThrow();
    await expect(ctx.prisma.assetAllocation.create({ data: { assetId: asset.id, beneficiaryId: e.ben1.id } })).rejects.toThrow(); // needs a share
    await ctx.prisma.assetAllocation.create({ data: { assetId: asset.id, beneficiaryId: e.ben1.id, percentage: 10 } });
    await expect(ctx.prisma.assetAllocation.create({ data: { assetId: asset.id, beneficiaryId: e.ben1.id, percentage: 10 } })).rejects.toThrow(); // one per beneficiary
    // A physical transfer case can never carry a transaction hash.
    await expect(ctx.prisma.transferCase.create({ data: { assetId: asset.id, estateId: e.estateId, type: 'PHYSICAL_LEGAL', beneficiaryId: e.ben1.id, createdBy: e.executor.id, txHash: '0xabc' } })).rejects.toThrow();
    // threshold <= quorum; one active policy; one will per estate.
    await expect(ctx.prisma.proposal.create({ data: { estateId: e.estateId, title: 't', description: 'd', policyVersion: 1, eligibleRoles: [], quorum: 1, threshold: 2, createdBy: e.testator.id, expiresAt: new Date() } })).rejects.toThrow();
    await expect(ctx.prisma.workflowPolicy.create({ data: { estateId: e.estateId, version: 2, rules: {}, isActive: true } })).rejects.toThrow();
    await expect(ctx.prisma.will.create({ data: { estateId: e.estateId, title: 'second', createdBy: e.testator.id } })).rejects.toThrow();
    await expect(ctx.prisma.idempotencyRecord.createMany({ data: [1, 2].map(() => ({ idempotencyKey: `dup-${asset.id}`, operationType: 'X', userId: e.testator.id, requestHash: 'h', expiresAt: new Date() })) })).rejects.toThrow();
  });

  it('local object storage round-trips bytes and refuses unsafe keys', async () => {
    const storage = new LocalStorageProvider(path.join(os.tmpdir(), 'dw-storage-test'));
    await storage.init();
    expect(await storage.healthy()).toBe(true);
    await storage.putObject('abcdef0123456789', Buffer.from([1, 2, 3]));
    expect([...(await storage.getObject('abcdef0123456789'))]).toEqual([1, 2, 3]);
    await storage.deleteObject('abcdef0123456789');
    await expect(storage.getObject('abcdef0123456789')).rejects.toThrow();
    await expect(storage.putObject('../../etc/passwd', Buffer.from('x'))).rejects.toThrow(/Invalid object key/);
    await expect(storage.getObject('a/b/c/d/e/f/g/h')).rejects.toThrow(/Invalid object key/);
  });

  it('outbox -> BullMQ (Redis) -> worker delivers a notification exactly once', async () => {
    const user = await newUser(ctx, 'queue', { kyc: false });
    const notifications = ctx.app.get(NotificationService);
    const outbox = ctx.app.get(OutboxService);
    const queues = ctx.app.get(QueueService);
    expect(await queues.ping()).toBe(true);

    await ctx.prisma.$transaction((tx) => notifications.notify(tx, { userId: user.id, type: 'TEST', category: 'SYSTEM', subject: 'Queue round-trip', message: 'Delivered through Redis.', dedupeKey: 'queue-test' }));
    // The same business event again: de-duplicated, no second notification.
    await ctx.prisma.$transaction((tx) => notifications.notify(tx, { userId: user.id, type: 'TEST', category: 'SYSTEM', subject: 'Queue round-trip', message: 'Delivered through Redis.', dedupeKey: 'queue-test' }));
    expect(await ctx.prisma.notification.count({ where: { userId: user.id } })).toBe(1);

    const processed: string[] = [];
    const worker = queues.work('notifications', async (job) => {
      await ctx.worker.handle('notifications', job.name, job.data);
      processed.push(job.id!);
      // Every job carries the tracing / idempotency envelope.
      expect(job.data.meta).toMatchObject({ businessRef: expect.stringMatching(/^NOTIFICATION:/), idempotencyRef: job.id });
      expect(job.data.meta.correlationId).toBeTruthy();
    });
    await worker.waitUntilReady();
    await ctx.worker.drainInline(0); // no-op; real dispatch below goes through Redis
    await outbox.dispatchPending();
    // Dispatching again (e.g. after a replay) re-uses the job id: Redis drops the duplicate.
    await outbox.replay({ since: new Date(Date.now() - 60_000) });
    await outbox.dispatchPending();

    for (let i = 0; i < 100 && !(await ctx.prisma.notification.findFirst({ where: { userId: user.id, status: 'SENT' } })); i += 1) await new Promise((r) => setTimeout(r, 100));
    const sent = await ctx.prisma.notification.findFirstOrThrow({ where: { userId: user.id } });
    expect(sent.status).toBe('SENT');
    expect(sent.attempts).toBe(1);
    expect((notifications.provider as MockNotificationProvider).mailbox.filter((m) => m.to.toLowerCase() === user.email.toLowerCase() && m.subject === 'Queue round-trip')).toHaveLength(1);

    const list = await ctx.http.get('/api/v1/notifications').set(auth(user)).expect(200);
    expect(list.body).toMatchObject({ unreadCount: 1, nextCursor: null });
    await ctx.http.post(`/api/v1/notifications/${list.body.items[0].id}/read`).set(auth(user)).expect(200);
    expect((await ctx.http.get('/api/v1/notifications').query({ unread: 'true' }).set(auth(user)).expect(200)).body.items).toHaveLength(0);
    const counts = await queues.counts();
    expect(Object.keys(counts)).toHaveLength(10);
  });

  it('notifications carry no sensitive content', async () => {
    const e = await finalizedEstate(ctx);
    const rows = await ctx.prisma.notification.findMany({ where: { estateId: e.estateId } });
    expect(rows.length).toBeGreaterThan(5);
    const text = rows.map((r) => `${r.subject} ${r.message}`).join('\n');
    expect(text).not.toMatch(/I appoint my executor|Test Testator|[0-9a-f]{64}|token=/);
  });

  describe('viem adapter against a stub JSON-RPC node', () => {
    let server: http.Server;
    let rpcUrl: string;
    const receipts: Record<string, any> = {};
    const known = new Set<string>();
    const calls: string[] = [];
    const CONTRACTS = { willRegistry: '0x1111111111111111111111111111111111111111', integrityAnchor: '0x2222222222222222222222222222222222222222', attestationRegistry: '0x3333333333333333333333333333333333333333', assetRegistry: '0x4444444444444444444444444444444444444444', governanceRegistry: '0x5555555555555555555555555555555555555555', assetTransferManager: '0x6666666666666666666666666666666666666666' };
    const cfg = (over = {}) => ({ mode: 'live' as const, rpcUrl, chainId: 31337, signerKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', confirmations: 2, missingTxTimeoutSec: 600, maxAttempts: 5, deployBlock: 0, contracts: CONTRACTS, ...over });
    const tx = (n: number) => `0x${String(n).padStart(64, '0')}`;

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const { id, method, params } = JSON.parse(raw);
          calls.push(method);
          let result: unknown = null;
          if (method === 'eth_chainId') result = '0x7a69';
          if (method === 'eth_blockNumber') result = '0x64'; // 100
          if (method === 'eth_getTransactionReceipt') result = receipts[params[0]] ?? null;
          if (method === 'eth_getTransactionByHash') result = known.has(params[0]) ? { hash: params[0], blockNumber: null, from: '0x' + '1'.repeat(40), to: CONTRACTS.willRegistry, nonce: '0x0', value: '0x0', gas: '0x0', input: '0x', type: '0x0', gasPrice: '0x0', v: '0x1b', r: '0x1', s: '0x1', transactionIndex: null, blockHash: null } : null;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
        });
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const receipt = (hash: string, status: string, block: number) => ({ transactionHash: hash, status, blockNumber: `0x${block.toString(16)}`, blockHash: '0x' + 'b'.repeat(64), transactionIndex: '0x0', from: '0x' + '1'.repeat(40), to: CONTRACTS.willRegistry, cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', contractAddress: null, logs: [], logsBloom: '0x' + '0'.repeat(512), type: '0x2' });
      receipts[tx(1)] = receipt(tx(1), '0x1', 90); // success, deep
      receipts[tx(2)] = receipt(tx(2), '0x0', 90); // reverted
      receipts[tx(3)] = receipt(tx(3), '0x1', 100); // success, only 1 confirmation
      known.add(tx(4)); // in the mempool
    });
    afterAll(() => new Promise((r) => server.close(r)));

    it('maps receipts to states: only a successful, sufficiently confirmed receipt is CONFIRMED', async () => {
      const adapter = new ViemBlockchainAdapter(cfg());
      expect(adapter.mode).toBe('live');
      expect(adapter.signerAddress()).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
      expect(await adapter.healthy()).toBe(true);
      expect(await adapter.getBlock()).toBe(100n);
      expect(await adapter.getTransaction(tx(1))).toEqual({ state: 'CONFIRMED', blockNumber: 90n, to: CONTRACTS.willRegistry });
      expect((await adapter.getTransaction(tx(2))).state).toBe('FAILED'); // a revert is never confirmed
      expect((await adapter.getTransaction(tx(3))).state).toBe('PENDING'); // not enough confirmations yet
      expect((await adapter.getTransaction(tx(4))).state).toBe('PENDING'); // known, not mined
      expect((await adapter.getTransaction(tx(5))).state).toBe('NOT_FOUND');
      expect((await adapter.waitForConfirmation(tx(2), 10)).state).toBe('FAILED');
      expect(calls).toContain('eth_getTransactionReceipt');
    });

    it('fails fast on bad configuration and reports an unreachable or wrong chain as unhealthy', async () => {
      expect(() => new ViemBlockchainAdapter(cfg({ signerKey: '' }))).toThrow(/BLOCKCHAIN_SIGNER_KEY/);
      expect(() => new ViemBlockchainAdapter(cfg({ contracts: { ...CONTRACTS, willRegistry: 'nope' } }))).toThrow(/CONTRACT_WILL_REGISTRY/);
      expect(await new ViemBlockchainAdapter(cfg({ chainId: 11155111 })).healthy()).toBe(false);
      expect(await new ViemBlockchainAdapter(cfg({ rpcUrl: 'http://127.0.0.1:1' })).healthy()).toBe(false);
    });

    it('the simulated adapter is stateless, labelled, and can inject failures', async () => {
      const sim = new SimulatedBlockchainAdapter();
      expect([sim.mode, sim.chainId]).toEqual(['simulated', 0]);
      const ok = await sim.anchorVersion({ estateId: 'e', versionRef: 'v1', sha256: 'a'.repeat(64) });
      expect((await sim.getTransaction(ok.txHash)).state).toBe('CONFIRMED');
      sim.failNext = 'revert';
      const reverted = await sim.anchorVersion({ estateId: 'e', versionRef: 'v1', sha256: 'a'.repeat(64) });
      expect((await sim.getTransaction(reverted.txHash)).state).toBe('FAILED');
      // A second process (fresh instance) reaches the same verdict from the hash alone.
      expect((await new SimulatedBlockchainAdapter().getTransaction(reverted.txHash)).state).toBe('FAILED');
      sim.failNext = 'send';
      await expect(sim.anchorVersion({ estateId: 'e', versionRef: 'v1', sha256: 'a'.repeat(64) })).rejects.toThrow();
      expect(await sim.verifyVersionAnchor()).toEqual({ anchored: false, matches: false }); // never claims a real proof
    });
  });
});
