#!/usr/bin/env bash
# DecentraWill restore. Follows the recovery sequence in docs/backup-recovery.md.
# Usage: infra/scripts/restore.sh <backup-dir>
# DESTRUCTIVE: replaces the current database and object storage contents.
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; [ -f .env ] && . ./.env; set +a
SRC="${1:?usage: restore.sh <backup-dir>}"
PGUSER="${POSTGRES_USER:-decentrawill}"; PGDB="${POSTGRES_DB:-decentrawill}"

read -r -p "This REPLACES database '$PGDB' and the object store with $SRC. Type RESTORE to continue: " answer
[ "$answer" = "RESTORE" ] || { echo "Aborted."; exit 1; }

echo "→ 0. Verify backup checksums"
( cd "$SRC" && sha256sum -c --quiet SHA256SUMS )

echo "→ 1. Stop workers and API"
docker compose stop worker api >/dev/null 2>&1 || true

echo "→ 2. Restore PostgreSQL"
docker exec -i decentrawill-postgres pg_restore -U "$PGUSER" -d "$PGDB" --clean --if-exists --no-owner < "$SRC/postgres.dump"

echo "→ 3. Restore object storage"
if docker ps --format '{{.Names}}' | grep -q '^decentrawill-minio$'; then
  docker run --rm --network "$(docker inspect decentrawill-minio -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}')" \
    -e MC_HOST_dst="http://${MINIO_ROOT_USER}:${MINIO_ROOT_PASSWORD}@minio:9000" -v "$PWD/$SRC:/backup:ro" \
    minio/mc:RELEASE.2024-11-21T17-21-54Z mirror --quiet --overwrite /backup/objects "dst/${S3_BUCKET:-decentrawill-vault}"
else
  mkdir -p backend/storage_vault && cp -a "$SRC/objects/." backend/storage_vault/
fi

echo "→ 4. Verify SHA-256 of every document and the audit chain"
if docker compose ps --services 2>/dev/null | grep -q '^api$'; then
  docker compose run --rm --no-deps api node dist/scripts/verify-restore.js
else
  (cd backend && npx ts-node scripts/verify-restore.ts)
fi

echo "→ 5. Restart API and workers (Redis queues are rebuilt from the outbox)"
docker compose start api worker >/dev/null 2>&1 || true
echo "✓ Restore complete. Then, as an administrator:"
echo "   POST /api/v1/admin/outbox/replay {\"since\": \"$(cat "$SRC/CREATED_AT" 2>/dev/null || echo '<backup time>')\"}   (idempotent)"
echo "   POST /api/v1/admin/blockchain/reconcile"
