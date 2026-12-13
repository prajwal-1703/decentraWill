# Database

PostgreSQL 15 via Prisma 5. Schema: `backend/prisma/schema.prisma`.
Migrations: `backend/prisma/migrations/` — the initial migration contains
both the Prisma-generated DDL and the hand-written constraints below.
All ids are UUIDs; every table has `createdAt` (and `updatedAt` where rows change).

> `er.md` at the repository root describes the earlier schema; this document
> and `schema.prisma` are authoritative.

## Tables by domain

| Domain | Tables |
|---|---|
| Identity & access | `User` (status, lockout, `isPlatformAdmin`, wrapped TOTP secret, `totpEnabledAt`), `UserProfile` (`phoneVerifiedAt`), `AuthIdentity` (linked wallets and sign-in providers), `WebAuthnCredential` (passkey public keys, counter), `Session` (hashed refresh tokens, rotation), `OneTimeToken` (email verification, password reset, step-up / phone OTP, wallet nonce, MFA login, recovery codes, passkey challenges, used TOTP steps — hashed), `KycVerification`, `ProviderEvent` (webhook de-dup) |
| Estate | `Estate`, `EstateMembership` (user × role × estate, ACTIVE/REVOKED), `ParticipantInvitation` |
| Will | `Will` (one per estate), `WillVersion` (content JSON, `contentHash`, `sha256`, `revision`), `WillClause` |
| Vault | `Document` (wrapped DEK, IV, tag, key id, SHA-256, scan state, category, optional `ipfsCid`), `AssetDocument` |
| Assets | `Asset` (+ blockchain representation), `AssetAllocation`, `TransferCase` |
| Verification | `Attestation` (bound to `contentHash`; method STEP_UP / WALLET_SIGNATURE / E_SIGN with provider + envelope evidence), `VerificationCase` |
| Workflow & policy | `WorkflowPolicy` (versioned JSON rules), `WorkflowInstance`, `WorkflowTask` |
| Governance | `Proposal` (policy snapshot, tally), `Vote` |
| Release | `AccessGrant` (resource, scope, expiry, revocation) |
| Lifecycle | `ProofOfLifeCycle`, `ProofOfLifeCheck`, `ActivationCase` |
| Blockchain | `BlockchainAnchor`, `ChainTransaction` |
| Operations | `AuditEvent` (hash chain, `seq`), `SecurityEvent`, `Notification` (dedupe key), `OutboxEvent`, `IdempotencyRecord` |

## Critical constraints

| Constraint | Kind | Protects |
|---|---|---|
| `WillVersion (estateId, versionNo)` | unique | version numbering |
| `WillVersion (estateId) WHERE status = 'ACTIVE'` | partial unique | **at most one active version per estate** — concurrent finalizations cannot both win |
| `Will (estateId)` | unique | one will per estate |
| `Vote (proposalId, voterId)` | unique | one vote per participant |
| `IdempotencyRecord (idempotencyKey, operationType)` | unique | replay protection |
| `BlockchainAnchor (versionId, anchorType)` | unique | one anchor per version |
| `ChainTransaction (idempotencyKey, operationType)`, `(txHash)` | unique | no duplicate on-chain submissions |
| `ProviderEvent (providerEventId)` | unique | webhook de-duplication |
| `Notification (dedupeKey)` | unique | one notification per business event and user |
| `WorkflowPolicy (estateId) WHERE isActive` | partial unique | one active policy version |
| `ActivationCase (estateId) WHERE status NOT IN ('REJECTED','CLOSED')` | partial unique | one open activation per estate |
| `TransferCase (assetId, beneficiaryId) WHERE status NOT IN ('COMPLETED','FAILED')` | partial unique | one open transfer per allocation |
| `AccessGrant (userId, resourceType, resourceId, scope) WHERE status = 'ACTIVE'` | partial unique | no duplicate grants |
| `ParticipantInvitation (estateId, lower(email), role) WHERE status = 'PENDING'` | partial unique | one pending invitation |
| `AssetAllocation (assetId, beneficiaryId)` + CHECKs | unique / check | one share per beneficiary; 0 < percentage ≤ 100; fixed > 0; a share is required |
| `Proposal` CHECKs | check | 1 ≤ threshold ≤ quorum; non-negative tallies |
| `TransferCase` CHECK | check | a `PHYSICAL_LEGAL` case can never carry a transaction hash |
| `BlockchainAnchor` CHECK | check | `CONFIRMED` requires a transaction hash and block number |
| Misc CHECKs | check | versionNo ≥ 1, document size > 0, valuation ≥ 0 |

## Triggers

| Trigger | Effect |
|---|---|
| `will_version_immutable_update` | once `sha256` is set, content, hashes, ids and `finalizedAt` can never change (only lifecycle status moves) |
| `will_version_immutable_delete` | finalized versions cannot be deleted |
| `will_clause_frozen_write` | clauses of a finalized version cannot be inserted, changed or deleted |
| `audit_event_no_update` | audit events are append-only (UPDATE/DELETE rejected) |

## State enums

| Entity | States |
|---|---|
| User | PENDING · ACTIVE · SUSPENDED · LOCKED |
| Will / version | DRAFT · VERIFICATION_PENDING · READY_TO_FINALIZE · FINALIZED · ACTIVE · SUPERSEDED · ACTIVATION_PENDING · VERIFICATION_WINDOW · GRACE_PERIOD · APPROVAL_PENDING · CONTROLLED_RELEASE · EXECUTION_COORDINATION · CLOSED · ARCHIVED |
| Task | PENDING · IN_PROGRESS · APPROVED · REJECTED · EXPIRED · CANCELLED |
| Document | UPLOADING · SCANNING · VERIFIED · QUARANTINED · AVAILABLE · ARCHIVED |
| Blockchain | NOT_REQUESTED · PENDING · CONFIRMED · FAILED · RECONCILIATION_REQUIRED |
| Access grant | ACTIVE · EXPIRED · REVOKED |
| Attestation | PENDING · ACCEPTED · REJECTED · REVOKED |
| KYC | NOT_STARTED · PENDING · VERIFIED · REJECTED · EXPIRED · REVOKED |
| Proposal | DRAFT · OPEN · PASSED · REJECTED · EXPIRED · CANCELLED · EXECUTED |
| Vote | CAST · REVOKED · INVALID |
| Activation | SUBMITTED · EVIDENCE_PENDING · VERIFICATION · CHALLENGED · GRACE · APPROVAL_PENDING · APPROVED · REJECTED · RELEASED · CLOSED |
| Transfer | DRAFT · AUTHORIZATION_PENDING · READY · IN_PROGRESS · COMPLETED · FAILED · BLOCKED |

Finalization moves a version from an open draft state straight to `ACTIVE`
(the frozen, hashed version becomes the single active one in the same
transaction); the previous active version becomes `SUPERSEDED`.

## Pagination

Lists use cursor pagination with composite indexes on `(estateId, createdAt)`
or `seq`; page size is capped (≤ 100, audit ≤ 200).

## Changing the schema

1. Edit `schema.prisma`.
2. `npm run prisma:migrate -- --name <change>` (creates a migration against a dev database).
3. Add any partial indexes / CHECKs / triggers by hand to the generated `migration.sql`.
4. `npm test` (the test database is rebuilt from migrations on every run).
