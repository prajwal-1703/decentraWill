# Deployment

## Docker Compose (local machine or home server)

```bash
cp .env.example .env          # replace EVERY change-me value (openssl rand -hex 32)
docker compose up -d --build
docker compose ps             # api becomes healthy once /health/ready passes
```

| Container | Image / build | Role |
|---|---|---|
| `postgres` | postgres:15-alpine | database (published on 127.0.0.1:5434) |
| `redis` | redis:7-alpine, AOF on, `noeviction` | queues (127.0.0.1:6380) |
| `minio` + `minio-init` | MinIO, mc | object storage; bucket created, versioning on, anonymous access off. **See the note below: these images can no longer be pulled.** |
| `api` | `infra/docker/backend.Dockerfile` | runs `prisma migrate deploy`, then the API (`WORKERS_IN_API=false`) |
| `worker` | same image | `node dist/src/worker.js` — all queues and schedules |
| `web` | `infra/docker/frontend.Dockerfile` | static SPA |
| `proxy` | nginx | single public entry (`PROXY_PORT`, default 8088): SPA + `/api`, security headers, CSP, rate limit, `/metrics` hidden |
| `prometheus` | prom/prometheus | scrapes `api:4000/metrics`; alert rules |
| `grafana` | grafana/grafana | provisioned datasource and "DecentraWill Operations" dashboard |

Optional profiles: `docker compose --profile chain up -d anvil` (local EVM for
`BLOCKCHAIN_MODE=live`) and `--profile ipfs up -d ipfs` (Kubo node for
`IPFS_PROVIDER=kubo`, `IPFS_API_URL=http://ipfs:5001`).

> **MinIO images are no longer published.** As of November 2026 `docker pull
> minio/minio` (Docker Hub) and `quay.io/minio/minio` are refused, so a fresh
> `docker compose up` fails at the `minio` service. The backend only needs an
> S3-compatible endpoint (`S3_ENDPOINT`, path-style) and creates the bucket
> itself, so swap the `minio`/`minio-init` services for another S3 server (for
> example RustFS or SeaweedFS), a MinIO image you build from source, or real
> S3, and replace the `minio/mc` calls in `infra/scripts/backup.sh` /
> `restore.sh` with `aws s3 sync --endpoint-url …`. The app images
> (`api`/`worker`, `web`) build cleanly.

Data lives in named volumes: `postgres_data`, `redis_data`, `minio_data`,
`prometheus_data`, `grafana_data`. Only the proxy port is meant to be exposed
beyond the host; the others bind to 127.0.0.1.

Useful commands:

```bash
docker compose logs -f api worker
docker compose exec api npx prisma migrate deploy
docker compose exec api node dist/prisma/seed.js        # demo data (refused in production)
docker compose run --rm --no-deps api node dist/scripts/verify-restore.js
```

## Production checklist

- [ ] `NODE_ENV=production` (startup refuses default secrets).
- [ ] Distinct random `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_STEP_UP_SECRET`, `KYC_WEBHOOK_SECRET`, `ESIGN_WEBHOOK_SECRET` (all required in production).
- [ ] `MASTER_ENCRYPTION_KEY` generated once, stored in a secrets manager and escrowed offline — or `KEY_PROVIDER=kms` with `KMS_KEY_ID` (the role needs `kms:Encrypt` and `kms:Decrypt` on that key; keep the master key configured so older documents stay readable).
- [ ] TLS terminated at or in front of the proxy; set `APP_URL`, `WEB_URL`, `CORS_ORIGIN` to the public HTTPS origin.
- [ ] Real providers implemented for KYC, notifications (email/SMS/push), e-signature and malware scanning (ClamAV) — the mock ones refuse nothing. Dev-only routes (mock KYC/e-sign completion, dev mailbox/SMS, mock OAuth provider) return 404 in production.
- [ ] Passkeys: `WEBAUTHN_RP_ID` = the public registrable domain, `WEBAUTHN_ORIGINS` = the public HTTPS origin(s). Changing the RP id later invalidates every registered passkey.
- [ ] OpenID Connect (optional): `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`; register `<WEB_URL>/auth/oauth/callback` as the redirect URI.
- [ ] `BLOCKCHAIN_MODE=live` only with deployed contracts and a dedicated, minimally funded signer from a secrets manager; `BLOCKCHAIN_CONFIRMATIONS` ≥ 2 on public networks.
- [ ] Exactly one worker process consumes the blockchain queues (nonce management); other queues can scale.
- [ ] Rate-limit counters are in Redis, so several API replicas share them; behind a proxy, keep `trust proxy` correct so `req.ip` is the client.
- [ ] Backups scheduled and restore rehearsed ([backup-recovery.md](backup-recovery.md)).
- [ ] Grafana admin password changed; Prometheus/Grafana not publicly exposed.
- [ ] Never run `prisma:seed` against production.

## AWS path

The code has adapter boundaries for every managed service:

| Local | AWS | Change |
|---|---|---|
| PostgreSQL container | RDS for PostgreSQL | `DATABASE_URL` |
| MinIO | S3 | `S3_ENDPOINT` (or unset for AWS), credentials via IAM, `S3_FORCE_PATH_STYLE=false` |
| `DevelopmentKeyProvider` | AWS KMS | implement `KmsKeyProvider.wrap/unwrap` with `kms:Encrypt/Decrypt`, set `KEY_PROVIDER=kms`, `KMS_KEY_ID` |
| `.env` secrets | Secrets Manager / SSM | inject as environment variables |
| Redis container | ElastiCache | `REDIS_URL` |
| Compose | ECS / container hosting | same image; `api` and `worker` services |

## OpenTelemetry

Trace ids are always propagated (W3C `traceparent` in, `x-trace-id` out, in
logs and job metadata). Set `OTEL_EXPORTER_OTLP_ENDPOINT` (an OTLP/HTTP
collector base URL, e.g. `http://otel-collector:4318`) to export spans for
inbound HTTP requests and Express routes; `src/tracing.ts` starts the SDK
before anything else loads. `/metrics` and `/health*` are not traced.
