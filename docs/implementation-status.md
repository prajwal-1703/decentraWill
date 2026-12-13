# Implementation status

Status of the requirements in `backend.txt` (section 95) and `frontend.txt`
(section 78). ✅ implemented and tested · 🟡 implemented with a stated limit ·
⬜ not implemented.

## Backend acceptance criteria

| Requirement | Status | Notes / evidence |
|---|---|---|
| Registration, login, refresh, logout | ✅ | refresh rotation with reuse detection; e2e + security tests |
| MFA / step-up | ✅ | authenticator-app (TOTP) two-step sign-in with recovery codes; step-up by passkey, TOTP, password, or email/SMS code; auth-extension tests + browser run |
| Email verification, password reset, lockout, session revocation | ✅ | security tests |
| Phone OTP, OAuth, passkeys/WebAuthn | ✅ | SMS phone verification + SMS step-up codes; generic OpenID Connect (PKCE) + dev mock provider, account linking; passkey registration, passwordless sign-in and step-up. Tested with a software authenticator (API) and Chromium's virtual authenticator (browser) |
| Wallet connection + signature | ✅ | nonce-bound, replay-safe, one wallet per account |
| KYC mock behind provider interface | ✅ | signed webhooks, de-duplicated; real vendor not selected |
| Multiple roles / estates, membership, invitations | ✅ | single-use, addressee-bound, hashed, revocable, conflict-of-interest rules |
| Advocate / witness / executor / beneficiary workflows | ✅ | e2e (API) and browser runs |
| Structured will, versioning, immutable finalized versions | ✅ | DB triggers + API; acceptance tests 3, 5 |
| Document upload, malware-scan abstraction, SHA-256, envelope encryption | ✅ | async scan with quarantine; acceptance test 4 |
| MinIO / S3 storage | 🟡 | `S3StorageProvider` implemented and wired in Docker Compose; automated tests use the local encrypted provider |
| Controlled downloads | ✅ | authorised streaming, step-up for sensitive categories, audited |
| Assets, allocations, evidence, physical transfer cases | ✅ | DB CHECKs; acceptance test 12 |
| Blockchain-native asset registry and transfer workflow | ✅ | governance/authorisation + step-up + idempotency; acceptance test 13 |
| Verification cases, attestations | ✅ | content-hash bound attestations |
| Policy engine, workflow engine | ✅ | typed, versioned, deterministic, audited decisions; data-driven workflows |
| Governance, voting, quorum, threshold | ✅ | policy snapshot, row-locked tally, deadlines |
| Challenge window, grace period | ✅ | testator challenge rejects outright |
| Proof-of-life + escalation | ✅ | never activates; acceptance test 10 |
| Activation, inheritance execution, controlled release, access expiry | ✅ | scoped time-limited grants; acceptance tests 6, 16 |
| Blockchain anchors, smart contracts, viem adapter | ✅ | contracts deployed to Anvil with `npm run contracts:deploy`; the full lifecycle (anchoring, attestations, native transfer) passes with `TEST_BLOCKCHAIN_MODE=live` (see testing.md). Public testnets not exercised |
| Blockchain listeners, reconciliation | ✅ | polling reconciliation confirmed real transactions on Anvil; `watchContractEvent` listener runs in the worker (the tests drive reconciliation directly) |
| Outbox, BullMQ (retry, backoff, dead letter, idempotency, trace context) | ✅ | integration test through Redis; acceptance test 20 |
| Notifications | 🟡 | one provider interface for EMAIL / SMS / PUSH (SMS only to verified numbers, otherwise email); mock provider with dev mailbox and SMS outbox; no real vendor selected |
| Audit chain, security events | ✅ | append-only trigger, full recomputation, tamper test |
| Rate limiting | ✅ | per-IP fixed window with counters in Redis (shared by replicas; per-process fallback when Redis is down) + nginx `limit_req` |
| BOLA/IDOR protection | ✅ | acceptance tests 1, 17 and more |
| OpenAPI | ✅ | 171 operations, tags, auth, headers |
| Health checks, metrics, structured logs | ✅ | integration test |
| Tracing | ✅ | OpenTelemetry SDK (HTTP + Express instrumentation) exports spans over OTLP/HTTP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; verified against a local collector |
| Docker Compose, Dockerfiles, nginx, Prometheus, Grafana | 🟡 | compose file validated and backend image built and smoke-tested; the full stack was not brought up here because the host already runs containers with the same names |
| Prisma migrations, seed | ✅ | test database rebuilt from migrations each run; seed idempotent |
| Unit, integration, security, concurrency, E2E tests | ✅ | 104 tests passing |
| Backup / restore documentation and scripts | ✅ | scripts + verification tool (verified against the demo database) |
| IPFS, e-sign adapter | ✅ | `IpfsProvider` (Kubo HTTP API) mirrors encrypted bytes only; `ESignProvider` (mock, HMAC webhook) as an attestation method. Integration/security tests |
| KMS | ✅ | `KmsKeyProvider` on AWS KMS (`@aws-sdk/client-kms`), unit-tested against a KMS stand-in; not run against real AWS |
| Global search | ✅ | `GET /search` reuses each module's authorised list methods; header search + results page |

## Deliberate deviations

- **No separate repository layer.** Services use Prisma directly through
  transactions; a repository per entity would add a layer without
  behaviour (Ponytail rule). Adapters exist wherever an external system is involved.
- **Folder names:** `frontend/` instead of `apps/web`; admin lives inside the
  same SPA, gated by platform-admin status.
- **Finalized = Active:** finalization moves a version directly to `ACTIVE`
  in one transaction (the FINALIZED state exists in the enum but is not a
  resting state), so there is never a finalized-but-not-active gap.
- **Mock/demo frontend layer:** not built — the UI always talks to the real API.

## Frontend checklist

All items of `frontend.txt` section 78 are implemented, including passkeys and
global search, except an isolated mock data layer (deliberately omitted). Browser verification
was performed with headless Chromium (see [testing.md](testing.md)).

## Defects fixed from the previous code base

The earlier implementation contained issues that are now resolved:

- Blockchain "anchoring" wrote random hashes and marked them **CONFIRMED** without any transaction.
- Unauthenticated endpoints: corrupting stored documents (`test-corrupt`), simulating missed proof-of-life, listing any estate's activation cases and audit trail, blockchain proofs of any version.
- Admin endpoints (audit verify, security events, reconcile) were reachable by any authenticated user; "ADMIN" was an estate role.
- Wallet linking did not verify the signature and could re-assign another user's wallet.
- Access and refresh tokens were stored in plaintext; refresh did not detect reuse; step-up tokens were stored on the profile and not session-bound.
- Audit chain: concurrent appends could fork it, verification only compared links (not hashes), and the canonical JSON dropped nested fields.
- Attestations were not bound to content; editing after attestation kept old attestations valid; any member could read any version.
- Finalization ignored KYC and documents, and the one-active-version index existed only in a manually altered dev database, not in the schema or migrations; activation skipped evidence/verification and went straight to GRACE; approval used *any* passed proposal; closing/archiving had no authorisation.
- Uploads trusted client MIME types and stored documents as AVAILABLE before scanning; download had no step-up.
- Allocation validation was racy and percentage-only; transfer cases could be created by the testator before release and marked READY immediately.
- Vote eligibility looked at one arbitrary membership of a multi-role user; any estate member with the `ADMIN` role could approve any task, and rejecting a task required no authorisation at all.
- Health checks reported Redis/storage/blockchain as UP without checking.
- The frontend used fabricated user data (all roles, "KYC verified", a fake wallet) and showed "Sepolia Testnet Synchronized" statically; most screens were not connected to the API.
