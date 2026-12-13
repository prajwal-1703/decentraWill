# Backup and recovery

## What must be backed up

| Item | How | Notes |
|---|---|---|
| PostgreSQL | `pg_dump -Fc` (`infra/scripts/backup.sh`) | all application state, audit chain, wrapped keys |
| Object storage | MinIO mirror (+ bucket versioning) or copy of `storage_vault` | already encrypted |
| **Master encryption key** | secrets manager + offline escrow, **separately** from data backups | without it no document can be decrypted; with it and a data backup, everything can |
| `.env` / secrets | secrets manager | JWT and webhook secrets can be rotated (users re-login) |
| Redis | not required | queues are rebuilt from the outbox |
| Blockchain | not required | proofs live on-chain; anchors reconcile |

```bash
infra/scripts/backup.sh                 # → backups/<UTC timestamp>/{postgres.dump, objects/, SHA256SUMS, CREATED_AT}
```

Schedule it (cron/systemd timer) and copy backups off the host. MinIO bucket
versioning additionally protects against accidental overwrite/deletion.

## Recovery sequence

`infra/scripts/restore.sh <backup-dir>` (asks for confirmation; destructive):

1. Verify backup checksums.
2. Stop API and workers.
3. Restore PostgreSQL (`pg_restore --clean`).
4. Restore object storage.
5. **Verify SHA-256** of every document and the audit chain
   (`scripts/verify-restore.ts`; non-zero exit on any failure).
6. Redis/BullMQ state: nothing to restore; start API and workers.
7. **Replay the outbox** for events since the backup:
   `POST /api/v1/admin/outbox/replay {"since":"<backup time>"}` — consumers are
   idempotent, so this cannot duplicate anchors, transfers or notifications
   (acceptance test 20).
8. **Reconcile blockchain anchors**: `POST /api/v1/admin/blockchain/reconcile`.
   Anchors submitted after the backup are re-discovered from contract events
   instead of being sent again.
9. Check workflow consistency in the admin console (queues, anchors needing
   reconciliation, open activations) and resume normal operation.

## RPO / RTO assumptions

| | Target | Basis |
|---|---|---|
| RPO | ≤ 24 h with daily backups; minutes with PostgreSQL WAL archiving / RDS PITR | the database is the only stateful store that matters |
| RTO | < 1 h for a single-host deployment | restore + verification scale with document count (≈ 1 s per 100 documents) |

Data created after the last backup is lost unless WAL archiving / point-in-time
recovery is enabled; enable it for production. On-chain proofs created after
the backup remain on-chain and are re-linked by reconciliation.

## Rehearsal

Restore into a scratch environment at least quarterly and run the
verification script; record the time taken against the RTO.
