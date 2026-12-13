# Architecture

DecentraWill is a **modular monolith plus workers**: one NestJS codebase that
runs as an HTTP API (`src/main.ts`) and as one or more background workers
(`src/worker.ts`), backed by PostgreSQL, Redis and object storage, with an
optional EVM chain for proofs.

```
Browser (React SPA)
   │  HTTPS, Bearer token, same origin
   ▼
nginx reverse proxy ──────────────► static SPA (nginx)
   │ /api
   ▼
NestJS API ──── PostgreSQL  (authoritative application state)
   │   │
   │   └─────── Object storage: local dir / MinIO / S3  (ciphertext only)
   │
   └─ outbox rows ──► dispatcher ──► Redis / BullMQ ──► Workers ──► providers
                                                          │        (email, KYC, scanner)
                                                          └──────► EVM chain via viem
Prometheus ◄── /metrics        Grafana ◄── Prometheus
```

## Sources of truth

| Store | Authoritative for | Never used for |
|---|---|---|
| PostgreSQL | users, sessions, memberships, wills, versions, attestations, policies, workflows, votes, grants, audit trail | — |
| Object storage | encrypted document bytes | plaintext, keys, metadata |
| Blockchain | on-chain proofs and contract events | authorisation, application state, personal data |
| Redis / BullMQ | delivery of jobs | any state that cannot be rebuilt from the outbox |

Blockchain is never consulted to decide whether someone may do something.

## Module map (`backend/src/modules`)

| Module | Responsibility |
|---|---|
| `auth` | registration, email verification, login, refresh rotation, logout, sessions, password change/reset, wallet linking; `MfaService` (TOTP + recovery codes, SMS phone verification, passkeys); `OAuthService` (generic OpenID Connect + dev mock provider, account linking); step-up by password, email/SMS code, TOTP or passkey |
| `identity` | provider-agnostic KYC (`KycProvider`), signed webhooks with event de-duplication |
| `estates` | estates, memberships, invitations, conflict-of-interest rules, revocation, archive |
| `wills` | wills, versions, drafts (autosave, optimistic revision), verification submission, readiness, **finalization**, integrity re-verification |
| `documents` | upload validation, async malware scan, envelope encryption, controlled download, integrity verification, exceptional admin access; `StorageProvider`, `MalwareScanner` and optional `IpfsProvider` (encrypted mirror) adapters |
| `attestations` | witness attestation / advocate acknowledgement bound to a content hash; step-up, wallet-signature and e-signature (`ESignProvider`, signed webhook) methods |
| `assets` | assets, allocations, transfer cases (physical/legal vs. blockchain-native) |
| `workflows` | the typed policy model and pure **policy evaluator**, data-driven workflow definitions, tasks |
| `governance` | proposals with policy snapshot, voting, quorum/threshold evaluation, deadline expiry, workflow transitions |
| `proof-of-life` | check-in cycle and escalation ladder (never activation) |
| `inheritance` | activation state machine, grace/challenge, controlled release grants, execution, closure; verification cases |
| `notifications` | `NotificationProvider` adapter, minimal-content notifications, de-duplication |
| `blockchain` | `BlockchainAdapter` interface; `ViemBlockchainAdapter` (live) and `SimulatedBlockchainAdapter`; submission and reconciliation |
| `audit` | hash-chained append-only audit trail, security events |
| `admin` | health, readiness, metrics, operations console API, estate audit endpoint |
| `search` | global search composed from the other modules' authorised list methods |

Cross-cutting (`src/common`): `JwtAuthGuard` (global, deny-by-default),
`RateLimitGuard` (Redis counters), `AccessService` (resource-level authorisation),
`IdempotencyService`, `CryptoService` (+ `KeyProvider`: development key or AWS KMS), `totp.ts`, signed flow tokens, the error filter,
request context and observability.

## Request flow

1. `requestMiddleware` creates the request context (correlation id, W3C trace id, IP) and security headers.
2. `RateLimitGuard`, then `JwtAuthGuard`: token signature → session row (revocation/expiry) → account state → optional step-up / platform-admin requirement.
3. `ValidationPipe` (whitelist, forbid unknown fields) validates the DTO.
4. The service asks `AccessService` for the caller's **active roles in the estate that owns the resource**, read from PostgreSQL, then checks workflow state and policy.
5. The state change, its audit event, notifications and outbox events commit in **one transaction**.
6. `GlobalHttpExceptionFilter` renders any failure as `{ statusCode, code, message, correlationId, details }`.

## Job flow

1. A service calls `outbox.add(tx, ...)` inside its transaction.
2. The dispatcher (every second) claims pending rows with `FOR UPDATE SKIP LOCKED`
   and enqueues them with **job id = outbox event id** (re-delivery is de-duplicated).
3. A worker runs the handler inside the original correlation/trace context.
4. Handlers are idempotent: they re-read state and act only if still needed
   (e.g. an anchor is claimed atomically before a transaction is sent).
5. Repeating schedules: proof-of-life sweep (1 min), governance deadlines and
   grace periods (30 s), grant expiry (1 min), blockchain reconciliation (10 s),
   integrity sweep (daily).

## Key design decisions

- **Finalization never waits for the chain.** It commits the frozen version,
  SHA-256, anchor row (PENDING) and outbox event atomically; the proof is
  confirmed later and the UI shows PENDING until then.
- **Attestations bind to a content hash.** Editing a draft changes the hash and
  voids earlier attestations; witnesses can never attest "future versions".
- **Database-enforced invariants** back up every race-sensitive rule (see
  [database.md](database.md)): the application is not the only guard.
- **Policies are data and versioned**; proposals snapshot the policy so votes
  are judged by the rules in force when voting opened.
- **Simulated blockchain mode is explicit**: records carry `mode`, responses
  carry `simulated: true`, and the UI labels them.
