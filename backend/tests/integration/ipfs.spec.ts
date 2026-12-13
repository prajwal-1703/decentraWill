/** Optional IPFS mirror: only ciphertext leaves the vault, and a failing node never blocks a document. */
import * as http from 'http';
import type { AddressInfo } from 'net';
import type * as Helpers from '../helpers';

describe('IPFS encrypted-artifact mirror (Kubo HTTP API)', () => {
  let server: http.Server;
  const received: Buffer[] = [];
  let fail = false;
  let h: typeof Helpers;
  let ctx: Helpers.Ctx;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (fail || !req.url?.startsWith('/api/v0/add?pin=true')) return res.writeHead(500).end();
        received.push(Buffer.concat(chunks));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ Name: 'artifact.bin', Hash: `bafy${received.length}stub`, Size: '1' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    // Configuration is read at import time, so set it before loading the app.
    process.env.IPFS_PROVIDER = 'kubo';
    process.env.IPFS_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    h = require('../helpers');
    ctx = await h.start();
  });
  afterAll(async () => {
    await ctx.app.close();
    server.close();
  });

  it('pins the encrypted bytes after a clean scan and records the CID; a node outage is not fatal', async () => {
    const u = await h.newUser(ctx, 'ipfs');
    const estate = await ctx.http.post('/api/v1/estates').set(h.auth(u)).send({ name: 'IPFS Estate' }).expect(201);
    const marker = 'plaintext-marker-should-never-leave';
    const up = await h.uploadPdf(ctx, `/api/v1/estates/${estate.body.id}/documents`, u, { category: 'OTHER' }, Buffer.from(`%PDF-1.4\n${marker}\n%%EOF\n`));
    expect(up.status).toBe(202);
    await h.drain(ctx);

    const doc = await ctx.http.get(`/api/v1/documents/${up.body.id}`).set(h.auth(u)).expect(200);
    expect(doc.body).toMatchObject({ status: 'AVAILABLE', ipfsCid: 'bafy1stub' });
    expect(received).toHaveLength(1);
    expect(received[0].includes(Buffer.from(marker))).toBe(false); // ciphertext only

    fail = true;
    const second = await h.uploadPdf(ctx, `/api/v1/estates/${estate.body.id}/documents`, u, { category: 'OTHER' });
    await h.drain(ctx);
    const doc2 = await ctx.http.get(`/api/v1/documents/${second.body.id}`).set(h.auth(u)).expect(200);
    expect(doc2.body).toMatchObject({ status: 'AVAILABLE', ipfsCid: null });
  });
});
