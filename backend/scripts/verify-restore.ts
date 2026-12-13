/**
 * Post-restore verification (docs/backup-recovery.md step 4):
 *  - every stored document decrypts and reproduces its recorded SHA-256;
 *  - the audit hash chain is intact;
 *  - reports outbox and blockchain work that must be replayed / reconciled.
 * Exit code 1 when any check fails.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { AuditService } from '../src/modules/audit/audit.service';

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const prisma = app.get(PrismaService);
  const documents = app.get(DocumentsService);
  let failures = 0;

  const docs = await prisma.document.findMany({ where: { status: { in: ['AVAILABLE', 'ARCHIVED', 'QUARANTINED'] } }, select: { id: true } });
  for (const d of docs) {
    const r = await documents.verifyIntegrity(null, d.id);
    if (!r.verified) {
      failures += 1;
      console.error(`✗ document ${d.id}: ${r.reason}`);
    }
  }
  console.log(`Documents verified: ${docs.length - failures}/${docs.length}`);

  const chain = await app.get(AuditService).verifyChain();
  console.log(chain.valid ? `Audit chain intact: ${chain.verifiedCount} events` : `✗ Audit chain broken at ${chain.brokenEventId} (${chain.reason})`);
  if (!chain.valid) failures += 1;

  const [outbox, anchors] = await Promise.all([
    prisma.outboxEvent.groupBy({ by: ['status'], _count: true }),
    prisma.blockchainAnchor.groupBy({ by: ['status'], _count: true }),
  ]);
  console.log('Outbox:', Object.fromEntries(outbox.map((o) => [o.status, o._count])));
  console.log('Anchors:', Object.fromEntries(anchors.map((a) => [a.status, a._count])));

  await app.close();
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
