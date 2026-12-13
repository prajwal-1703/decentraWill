#!/usr/bin/env bash
# DecentraWill backup: PostgreSQL (custom-format dump) + encrypted object storage.
# Usage: infra/scripts/backup.sh [backup-dir]       (default ./backups/<timestamp>)
# Objects are already AES-256-GCM encrypted; the master key is NOT in the backup
# and must be backed up separately (secrets manager / offline escrow).
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; [ -f .env ] && . ./.env; set +a

DEST="${1:-backups/$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$DEST"
PGUSER="${POSTGRES_USER:-decentrawill}"; PGDB="${POSTGRES_DB:-decentrawill}"

echo "→ PostgreSQL dump"
docker exec decentrawill-postgres pg_dump -U "$PGUSER" -d "$PGDB" -Fc --no-owner > "$DEST/postgres.dump"

if docker ps --format '{{.Names}}' | grep -q '^decentrawill-minio$'; then
  echo "→ MinIO object mirror (bucket versioning is also enabled for point-in-time recovery)"
  docker run --rm --network "$(docker inspect decentrawill-minio -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}')" \
    -e MC_HOST_src="http://${MINIO_ROOT_USER}:${MINIO_ROOT_PASSWORD}@minio:9000" -v "$PWD/$DEST:/backup" \
    minio/mc:RELEASE.2024-11-21T17-21-54Z mirror --quiet "src/${S3_BUCKET:-decentrawill-vault}" /backup/objects
elif [ -d backend/storage_vault ]; then
  echo "→ Local encrypted vault copy"
  cp -a backend/storage_vault "$DEST/objects"
fi

( cd "$DEST" && sha256sum postgres.dump > SHA256SUMS && find objects -type f -exec sha256sum {} + >> SHA256SUMS 2>/dev/null || true )
date -u +%Y-%m-%dT%H:%M:%SZ > "$DEST/CREATED_AT"
echo "✓ Backup written to $DEST"
