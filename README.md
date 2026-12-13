# DecentraWill

**Secure digital trust, verification & inheritance coordination around the traditional will.**

DecentraWill adds a secure, auditable digital layer to the will-making and
inheritance process: an encrypted document vault, version-specific
attestations, deterministic SHA-256 integrity, policy-driven workflows,
estate governance, proof-of-life reminders, controlled release to
beneficiaries and optional blockchain proofs.

> The traditional legal will remains the authoritative document. DecentraWill
> does **not** replace courts, probate, advocates or legally required
> witnesses, never determines death, never transfers legally regulated
> property, and never puts will content or personal data on a blockchain.

| | |
|---|---|
| Backend | NestJS 10 · TypeScript · Prisma 5 · PostgreSQL 15 · Redis 7 / BullMQ · viem |
| Frontend | React 19 · Vite 8 · React Router 7 · Tailwind CSS 3 |
| Contracts | Solidity 0.8.24 (six owner-restricted contracts) |
| Ops | Docker Compose · nginx · S3-compatible storage · Prometheus · Grafana · structured JSON logs · OpenTelemetry (OTLP) |
| Sign-in | password + optional authenticator app (TOTP, recovery codes) · passkeys (WebAuthn) · OpenID Connect · SMS-verified phone · step-up for sensitive actions |
| Tests | 104 backend tests (unit, integration, security, concurrency, end-to-end), plus the lifecycle on a real Anvil chain — all passing |

---

## Contents

1. [Repository layout](#repository-layout)
2. [Prerequisites](#prerequisites)
3. [Quick start (local development)](#quick-start-local-development)
4. [Full stack with Docker Compose](#full-stack-with-docker-compose)
5. [Environment variables](#environment-variables)
6. [Database, migrations and seed](#database-migrations-and-seed)
7. [Object storage (local / MinIO / S3)](#object-storage)
8. [Redis and background workers](#redis-and-background-workers)
9. [Blockchain configuration and contract deployment](#blockchain-configuration-and-contract-deployment)
10. [API and Swagger](#api-and-swagger)
11. [Tests](#tests)
12. [Observability](#observability)
13. [Demo accounts](#demo-accounts)
14. [Troubleshooting](#troubleshooting)
15. [Documentation index](#documentation-index)
16. [Known limitations](#known-limitations)

---

## Repository layout

```
decentraWill/
├── backend/                     NestJS API + workers (one codebase, two entry points)
│   ├── src/
│   │   ├── main.ts              HTTP API entry (optionally runs workers in-process)
│   │   ├── worker.ts            standalone worker entry (no HTTP)
│   │   ├── bootstrap.ts         app factory shared by main.ts and the API tests
│   │   ├── config/              typed configuration, fails fast on bad secrets in production
│   │   ├── common/              guards, access control, crypto, idempotency, errors, observability
│   │   ├── database/            Prisma service
│   │   ├── jobs/                outbox, BullMQ queue service, worker orchestration
│   │   └── modules/             auth · identity(KYC) · estates · wills · documents · attestations
│   │                            assets · workflows(policy engine) · governance · proof-of-life
│   │                            inheritance(activation/release) · notifications · blockchain
│   │                            audit · admin(health, metrics, operations)
│   ├── prisma/                  schema.prisma, migrations/ (incl. constraints & triggers), seed.ts
│   ├── scripts/                 contract compile/deploy, post-restore verification
│   └── tests/                   unit · integration · security · concurrency · e2e
├── frontend/                    React SPA (all six role portals)
├── contracts/                   Solidity: WillRegistry, IntegrityAnchor, AttestationRegistry,
│                                AssetRegistry, GovernanceRegistry, AssetTransferManager
├── infra/                       Dockerfiles, nginx, Prometheus (+ alerts), Grafana, backup scripts
├── docs/                        architecture, security, database, API, workflows, blockchain,
│                                deployment, development, testing, backup & recovery, threat model
├── docker-compose.yml
└── .env.example
```

## Prerequisites

- Node.js 22+ (developed on 24) and npm
- Docker + Docker Compose v2
- For live blockchain mode only: an EVM RPC endpoint (Sepolia or a local Anvil/Hardhat node) and a funded signer key

## Quick start (local development)

```bash
# 1. Infrastructure: PostgreSQL :5434, Redis :6380, MinIO :9002 (optional)
cp .env.example .env              # edit POSTGRES_PASSWORD, MINIO_*, GRAFANA_ADMIN_PASSWORD
docker compose up -d postgres redis

# 2. Backend
cd backend
cp ../.env.example .env           # set DATABASE_URL to match POSTGRES_PASSWORD
npm install
npm run prisma:generate
npm run prisma:deploy             # apply migrations (constraints, triggers included)
npm run prisma:seed               # fictional multi-role demo estate
npm run start:dev                 # API + in-process workers on http://localhost:4000

# 3. Frontend (second terminal)
cd frontend
npm install
npm run dev                       # http://localhost:3000, proxies /api to :4000
```

Open http://localhost:3000, sign in with a [demo account](#demo-accounts), or
register a new one. In development the mock email provider keeps messages in
memory; read verification links, invitations and one-time codes at
`GET http://localhost:4000/api/v1/dev/mailbox?email=<address>` (this endpoint
returns 404 in production).

> **Existing databases:** if your database was created with the earlier
> `prisma db push` schema, it is not compatible with the migration history.
> Back it up if you need anything in it, then reset it:
> `npx prisma migrate reset` (destroys its data) followed by `npm run prisma:seed`.

## Full stack with Docker Compose

```bash
cp .env.example .env    # set EVERY "change-me" value; generate secrets with: openssl rand -hex 32
docker compose up -d --build
docker compose --profile chain up -d anvil   # optional local EVM (chain 31337)
docker compose --profile ipfs up -d ipfs     # optional encrypted-document mirror
```

> **Heads-up:** MinIO no longer publishes pullable images, so the `minio`
> service currently fails to pull. Swap in another S3-compatible server or
> real S3 — see [docs/deployment.md](docs/deployment.md#docker-compose-local-machine-or-home-server).

| Service | URL | Notes |
|---|---|---|
| App (reverse proxy) | http://localhost:8088 | SPA + `/api` on one origin |
| API docs | http://localhost:8088/api/docs | Swagger UI |
| Grafana | http://localhost:3300 | dashboard "DecentraWill Operations" |
| Prometheus | http://localhost:9095 | alert rules in `infra/prometheus/alerts.yml` |
| MinIO console | http://localhost:9003 | bucket versioning enabled |

The `api` container applies migrations on start; `worker` runs all queues;
`minio-init` creates the bucket. Seed demo data with
`docker compose exec api node dist/prisma/seed.js` (refused when `NODE_ENV=production`).
See [docs/deployment.md](docs/deployment.md) for production hardening.

## Environment variables

Every variable is documented inline in [`.env.example`](.env.example). The
important ones:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` / `TEST_DATABASE_URL` | PostgreSQL; the test URL **must** end in `_test` (it is reset on every test run) |
| `REDIS_URL`, `QUEUE_PREFIX` | BullMQ connection and key prefix |
| `WORKERS_IN_API` | `true` runs workers inside the API process (dev); `false` with a separate `worker` |
| `STORAGE_PROVIDER` | `local` (encrypted files) or `s3` (MinIO / AWS S3) |
| `MASTER_ENCRYPTION_KEY` | 32-byte hex key that wraps per-document keys. **Back it up separately**; losing it makes every document unreadable |
| `KEY_PROVIDER`, `KMS_KEY_ID` | `development` or `kms` (adapter boundary for AWS KMS / HSM) |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_STEP_UP_SECRET` | distinct secrets; production refuses to start with defaults |
| `BLOCKCHAIN_MODE` | `simulated` (default, no chain, every proof labelled "simulated") or `live` |
| `BLOCKCHAIN_RPC_URL`, `BLOCKCHAIN_CHAIN_ID`, `BLOCKCHAIN_SIGNER_KEY`, `CONTRACT_*` | live mode settings |
| `KYC_PROVIDER`, `KYC_WEBHOOK_SECRET`, `NOTIFICATION_PROVIDER`, `MALWARE_SCANNER` | provider adapters (only `mock` ships) |
| `RATE_LIMIT_PER_MINUTE`, `AUTH_RATE_LIMIT_PER_MINUTE`, `MAX_FAILED_LOGINS`, `LOCKOUT_MINUTES` | abuse controls |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | enables span export when the OpenTelemetry SDK is installed |
| Frontend `VITE_API_BASE_URL` | API origin; empty = same origin |

## Database, migrations and seed

| Command (in `backend/`) | Effect |
|---|---|
| `npm run prisma:generate` | generate the Prisma client |
| `npm run prisma:deploy` | apply pending migrations (production-safe) |
| `npm run prisma:migrate` | create a new migration after editing `schema.prisma` (development) |
| `npm run prisma:reset` | drop and recreate the database (**destroys data**) |
| `npm run prisma:seed` | idempotent fictional demo estate |

Constraints Prisma cannot express — one ACTIVE will version per estate, one
active policy, one open activation per estate, value CHECKs, immutability
triggers on finalized versions and the append-only audit trigger — live in
`prisma/migrations/20261114000000_init/migration.sql` and are described in
[docs/database.md](docs/database.md).

## Object storage

- `STORAGE_PROVIDER=local` stores ciphertext under `STORAGE_LOCAL_DIR` (files are written `0600`).
- `STORAGE_PROVIDER=s3` uses MinIO or AWS S3 (`S3_*`); the bucket is created on start.
- Only ciphertext ever reaches storage. Object keys are random; storage paths
  and credentials are never exposed to clients — downloads stream through the
  API after authorisation and integrity verification.

## Redis and background workers

Ten BullMQ queues: `document-scan`, `hashing`, `notifications`, `proof-of-life`,
`blockchain-anchor`, `blockchain-reconciliation`, `governance-deadline`,
`access-expiry`, `asset-transfer`, `kyc-callback`.

- State changes write an **outbox** event in the same database transaction; a
  dispatcher moves events to Redis (`FOR UPDATE SKIP LOCKED`, job id = event id).
- Jobs retry five times with exponential backoff; exhausted jobs stay in the
  queue's failed set (dead letter) and raise a security event. Inspect and
  retry them in the admin console or `GET /api/v1/admin/queues`.
- Redis is a delivery mechanism only: losing it loses nothing the outbox cannot replay.

Run workers separately with `npm run start:worker` (or the `worker` container)
and set `WORKERS_IN_API=false` on the API.

## Blockchain configuration and contract deployment

By default `BLOCKCHAIN_MODE=simulated`: nothing touches a chain, and every
record, API response and UI badge says **simulated**. To use a real chain:

```bash
cd backend
# Local chain: `docker compose --profile chain up -d anvil` (8545, chain 31337) or Sepolia (11155111)
BLOCKCHAIN_RPC_URL=http://127.0.0.1:8545 BLOCKCHAIN_CHAIN_ID=31337 \
BLOCKCHAIN_SIGNER_KEY=0x<dedicated platform key> \
npm run contracts:deploy        # compiles with solc 0.8.24, deploys all six, prints CONTRACT_* lines
```

Paste the printed lines (including `BLOCKCHAIN_MODE=live` and
`BLOCKCHAIN_DEPLOY_BLOCK`) into `.env` and restart. Details, contract
interfaces and the confirmation/reconciliation model are in
[docs/blockchain.md](docs/blockchain.md) and [docs/smart-contracts.md](docs/smart-contracts.md).

## API and Swagger

- Base path `/api/v1`; interactive docs at `/api/docs`, raw spec at `/api/docs-json`.
- Bearer access tokens; sensitive commands additionally need `x-step-up-token`
  and/or `Idempotency-Key`.
- Errors are always `{ statusCode, code, message, correlationId, details }`.
- Lists are cursor-paginated: `?limit=&cursor=` → `{ items, nextCursor }`.

Full reference, every error code and worked request examples: [docs/api.md](docs/api.md).

## Tests

```bash
cd backend
npm test                     # everything (≈ 100 s) — needs PostgreSQL + Redis running
npm run test:unit            # crypto, policy engine, contract ABI checks
npm run test:integration     # PostgreSQL constraints, Redis/BullMQ, storage, viem adapter
npm run test:security        # the 20 business acceptance tests + abuse cases
npm run test:concurrency     # simultaneous finalize / vote / approve / activate / transfer
npm run test:e2e             # the full lifecycle over HTTP (spec section 79)
npm run lint && npm run build
cd ../frontend && npm run lint && npm run build
```

Tests run against `decentrawill_test`, which they **reset on every run**. See
[docs/testing.md](docs/testing.md) for what each suite proves.

## Observability

- `GET /health/live`, `GET /health`, `GET /health/ready` (503 when PostgreSQL,
  Redis or storage is down; a chain outage only degrades).
- `GET /metrics`: Prometheus text format — request rate/latency/errors, queue
  depth, dead letters, worker outcomes, blockchain pending & reconciliation
  backlog, proof-of-life / governance / transfer / outbox backlogs, upload and
  scan failures, notification failures, storage usage.
- One JSON log line per event with `correlationId`, `traceId` and `userId`; a
  correlation id travels HTTP → service → audit → outbox → job → worker.
- W3C `traceparent` is honoured; spans (HTTP + Express) are exported over
  OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

## Demo accounts

Created by `npm run prisma:seed` (fictional people). Password for all:
**`SecureP@ssw0rd!2026`**. Never seed a production database.

| Role | Email |
|---|---|
| Testator | testator@decentrawill.org |
| Advocate | advocate@lawfirm.com |
| Witnesses | witness1@example.com, witness2@example.com |
| Executor | executor@trustee.org |
| Beneficiaries | beneficiary1@family.org, beneficiary2@family.org |
| Platform admin | admin@decentrawill.org |

A full walkthrough of the lifecycle with these accounts is in
[docs/development.md](docs/development.md#demo-walkthrough).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Environment variable X must be set to a non-default value in production` | Set real secrets in `.env`; defaults are refused when `NODE_ENV=production`. |
| Prisma `P3005` / migration errors on an old database | The database predates the migration history; back up, then `npm run prisma:reset`. |
| `/health/ready` returns 503 | Check `services` in the body; start PostgreSQL / Redis / MinIO. |
| Documents stay "Scanning" | Workers are not running: `WORKERS_IN_API=true` or start `npm run start:worker`. |
| Blockchain proof stays "Pending" | Worker not running, or in live mode the RPC is unreachable / signer unfunded — see `lastError` in `GET /api/v1/admin/blockchain/anchors`. |
| `AUTH_EMAIL_NOT_VERIFIED` at login | Open the verification link (dev: `/api/v1/dev/mailbox?email=…`). |
| `429 RATE_LIMITED` | Wait for `Retry-After`; tune `RATE_LIMIT_PER_MINUTE`. |
| Tests fail with unique-constraint errors | Ensure `TEST_DATABASE_URL` points at a dedicated `_test` database (it is reset per run). |
| Port already in use | Change `PROXY_PORT` or the published ports in `docker-compose.yml`; `PORT=… npm run dev` for Vite. |

## Documentation index

| Document | Contents |
|---|---|
| [architecture.md](docs/architecture.md) | components, module map, sources of truth, request & job flow |
| [security.md](docs/security.md) | authentication, step-up, authorisation model, encryption, audit, abuse controls |
| [threat-model.md](docs/threat-model.md) | assets, actors, threats and mitigations |
| [database.md](docs/database.md) | data model, constraints, triggers, state enums |
| [api.md](docs/api.md) | conventions, error codes, every endpoint, examples |
| [workflow.md](docs/workflow.md) | state machines, policy engine, governance, activation, release |
| [blockchain.md](docs/blockchain.md) / [smart-contracts.md](docs/smart-contracts.md) | adapter, modes, reconciliation; contract interfaces |
| [frontend.md](docs/frontend.md) | portals, routes, security UX, structure |
| [deployment.md](docs/deployment.md) | Docker Compose, production checklist, AWS path |
| [development.md](docs/development.md) | local workflow, demo walkthrough, adding providers |
| [testing.md](docs/testing.md) | suites and what they prove; acceptance-test map |
| [backup-recovery.md](docs/backup-recovery.md) | backup, restore sequence, RPO/RTO |
| [implementation-status.md](docs/implementation-status.md) | requirement-by-requirement status and known limitations |

## Known limitations

Summarised from [docs/implementation-status.md](docs/implementation-status.md):

- Only **mock** vendors ship for KYC, email/SMS/push, e-signature and malware
  scanning; real vendors plug in behind the existing interfaces. The AWS KMS
  key provider is implemented but has only been tested against a KMS stand-in.
- Live blockchain mode has been run end to end against a local Anvil chain,
  not against a public testnet. Run a single blockchain worker (nonce
  management is per process).
- The Compose file still references MinIO images, which can no longer be
  pulled (see above). The application images build cleanly.
- A user who loses both their authenticator and their recovery codes is helped
  by support: a platform admin can reset two-step sign-in (step-up, reason,
  audited, user notified) after confirming identity out of band.
