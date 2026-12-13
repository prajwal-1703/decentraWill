# Testing

```bash
cd backend
npm test        # 9 suites, 104 tests, ~100 s; needs PostgreSQL (5434) and Redis (6380)
```

Tests run against `TEST_DATABASE_URL` (default `…/decentrawill_test`), which
`tests/global-setup.ts` **drops and rebuilds from the migrations on every run**
(it refuses any database whose name does not end in `_test`). The API is
started in-process on a random port; jobs are delivered inline through the
real outbox and handlers, the blockchain adapter runs in simulated mode with
failure injection, and files go to a temporary encrypted vault.

Suites always run one at a time (`maxWorkers: 1` in the jest config, also for
plain `npx jest`): they share one database and queue prefix, and a second
process's outbox dispatcher would otherwise claim the first one's jobs.

| Suite | File | What it proves |
|---|---|---|
| Unit | `tests/unit/crypto.spec.ts` | SHA-256 vectors, canonical JSON, envelope encryption round-trip, tamper detection on every byte region, key isolation, KMS wrapping (against a KMS stand-in) with dev-key documents still readable, Argon2id, audit hash formula, token entropy, TOTP against the RFC 6238 vectors |
| Unit | `tests/unit/policy.spec.ts` | policy parsing/validation, finalization evaluator (independence, KYC, distinct witnesses), quorum/threshold/early-rejection, release prerequisites, workflow definitions, step-up token binding, Redis-shared rate limiter with per-process fallback, `traceparent` parsing |
| Unit | `tests/unit/contracts.spec.ts` | the six contracts compile; every function/event signature the backend uses exists; owner-only mutation |
| Integration | `tests/integration/infrastructure.spec.ts` | health/readiness/metrics, PostgreSQL constraints, local storage, outbox → BullMQ (Redis) → worker exactly-once delivery, notification content minimisation, viem adapter against a JSON-RPC stub (confirmations, reverts, mempool, unknown tx, misconfiguration), simulated adapter |
| Security | `tests/security/acceptance.spec.ts` | the 20 business acceptance tests plus abuse cases (below) |
| Security | `tests/security/auth-extensions.spec.ts` | TOTP setup/sign-in/replay/lockout, recovery codes, SMS phone verification and SMS step-up, passkeys with a software authenticator (registration, passwordless sign-in, tampered/replayed/unverified assertions, step-up, cross-account use), OpenID Connect via the mock provider (new account, no takeover by email, state and PKCE mismatch, linking), e-signature webhooks (forged, replayed, completing after an edit), search scoping per role |
| Integration | `tests/integration/ipfs.spec.ts` | only ciphertext is pinned to a stub Kubo API; an IPFS outage does not block documents |
| Concurrency | `tests/concurrency/concurrency.spec.ts` | simultaneous finalizations, version creation, votes, task approvals, activation submissions, allocations, releases and transfer executions; audit chain under concurrent writers |
| End-to-end | `tests/e2e/lifecycle.spec.ts` | the 48-step lifecycle of spec section 79 over HTTP |

## Business acceptance tests (spec section 96)

| # | Test | Where |
|---|---|---|
| 1 | Cannot download another estate's document by id | security: TEST 1 |
| 2 | Witness attests only an invited, permitted version | security: TEST 2 |
| 3 | Finalized version cannot be modified (API and DB triggers) | security: TEST 3 |
| 4 | One changed byte fails integrity; DB/object hash mismatch detected | security: TEST 4 |
| 5 | New version preserves the previous one as SUPERSEDED | security: TEST 5 |
| 6 | No controlled release before prerequisites | security: TEST 6; e2e |
| 7 | Duplicate approval cannot count twice | concurrency; e2e |
| 8 | Unauthorised user cannot vote | security: TEST 8/17; e2e |
| 9 | Failed blockchain transaction never shown as CONFIRMED | security: TEST 9 |
| 10 | Proof-of-life failure never declares death | e2e (escalation opens only a verification case) |
| 11 | Sensitive download requires step-up and is audited | security: TEST 11 |
| 12 | Physical asset → transfer case, never a blockchain transfer | e2e; DB CHECK; integration |
| 13 | Blockchain transfer needs authorisation, policy approval, step-up, transfer case | e2e |
| 14 | Concurrent finalizations cannot create two active versions | concurrency |
| 15 | Concurrent votes cannot duplicate | concurrency |
| 16 | Expired release grant cannot access resources | security: TEST 16 |
| 17 | Revoked participant cannot vote or access | security: TEST 8/17 |
| 18 | Admin exceptional access is always audited | security: TEST 18 |
| 19 | Replayed idempotency key does not execute twice | security: TEST 19; concurrency |
| 20 | Recovery + outbox replay does not duplicate anchors or notifications | security: TEST 20 |

Additional security cases: MIME spoofing, disallowed types, oversized and
empty uploads, path traversal, malware quarantine, forged/`alg:none`/wrong-type
tokens, refresh-token reuse, logout and reset revocation, lockout, email
verification, client-supplied privilege fields, OTP step-up, invitation
abuse (leaked token, revoked, expired, conflicts of interest), wallet replay,
forged signatures and duplicate ownership, forged and replayed KYC webhooks,
audit append-only and tamper detection, uniform error format and injection inputs.

## Against a real chain (Anvil)

```bash
docker compose --profile chain up -d anvil
cd backend
BLOCKCHAIN_RPC_URL=http://127.0.0.1:8545 BLOCKCHAIN_CHAIN_ID=31337 \
BLOCKCHAIN_SIGNER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
npm run contracts:deploy                       # prints the CONTRACT_* lines
# fund the transfer manager for native transfers (Anvil only):
curl -s -X POST -H 'content-type: application/json' 127.0.0.1:8545 \
  --data '{"jsonrpc":"2.0","id":1,"method":"anvil_setBalance","params":["<CONTRACT_ASSET_TRANSFER_MANAGER>","0x8AC7230489E80000"]}'
TEST_BLOCKCHAIN_MODE=live BLOCKCHAIN_RPC_URL=… BLOCKCHAIN_CHAIN_ID=31337 BLOCKCHAIN_SIGNER_KEY=… \
BLOCKCHAIN_DEPLOY_BLOCK=… CONTRACT_…=… npx jest tests/e2e tests/integration/infrastructure
```

The key above is Anvil's public development account #0, never a real key.
In live mode `drain()` repeats until submitted transactions are mined; the
lifecycle then asserts `simulated: false` / `chainMode: live`.

## Frontend verification

The UI was exercised end to end in headless Chromium against a seeded
database: landing (desktop and 375 px), login errors, session restore, the
will builder (autosave, review, submit, upload), advocate and witness
step-up attestations, finalization with honest proof status, integrity
re-verification, policy change with before/after, activation with evidence,
verification, grace, votes, controlled release, beneficiary isolation,
physical and digital transfers, acknowledgements, tasks, closure, archive and
the admin audit verification — with no browser console errors.

A second run covered the sign-in additions: provider sign-in through the mock
OpenID Connect provider, authenticator-app setup with recovery codes,
two-step sign-in (wrong code rejected), passkey registration and passwordless
sign-in with Chromium's virtual authenticator (CDP `WebAuthn` domain), header
search, SMS phone verification, every step-up method in the dialog, and the
settings/profile/search pages at 375 px.

```bash
cd frontend && npm run lint && npm run build
```
