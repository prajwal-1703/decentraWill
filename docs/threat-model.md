# Threat model

## Assets

1. Will content and the legal document package (confidentiality, integrity).
2. Identity documents and evidence (confidentiality).
3. Correctness of the estate lifecycle: who is active, what is released, to whom.
4. Digital assets moved by the transfer manager.
5. The audit trail's trustworthiness.
6. Platform secrets: master encryption key, JWT secrets, blockchain signer key.

## Actors

Testator · advocate · witnesses · executor · beneficiaries · platform
administrator · unauthenticated attacker · a participant acting maliciously
(e.g. a beneficiary wanting early release) · an insider with database access ·
a compromised provider (KYC, email) · a malicious RPC node.

## Threats and mitigations

| Threat | Mitigation |
|---|---|
| **Premature or fraudulent activation** (e.g. an heir claims the testator died) | Activation needs an authorised trigger role, uploaded evidence, verification by an advocate who is not the requester, a grace/challenge window, and a governance vote. The testator is notified at submission and a testator challenge rejects the case outright. Proof-of-life inactivity never starts activation. |
| BOLA / IDOR (guessing another estate's ids) | Every access derives the estate from the resource and checks active membership from the database; tested for documents, versions, proofs, audit, assets. |
| Cross-beneficiary leakage | Grants are per user, resource and scope; asset lists filter allocations and transfer cases to the caller. |
| Privilege escalation via client-supplied role | Roles are never read from the client; DTOs whitelist fields and reject unknown ones; ADMIN/TESTATOR cannot be invited. |
| Witness attests a version they never saw, or an edited draft | Attestation requires the current content hash; edits void attestations; finalization only counts attestations bound to the final content. |
| Tampering with a finalized will | Status + triggers make finalized rows immutable; SHA-256 recomputation; optional on-chain anchor. |
| Tampering with stored documents | AES-GCM authentication + SHA-256 check on every download and in a daily sweep. |
| Insider edits the audit log | Append-only trigger; hash chain verification detects edits even if the trigger is disabled; periodic on-chain checkpoint of the head hash. |
| Admin snooping | No estate role; exceptional access is reasoned, step-up protected, audited and reported to the owner. |
| Phished or reused password | Optional authenticator-app two-step sign-in (codes single-use per time step, 5 attempts per sign-in) or passkeys (origin-bound, phishing-resistant). Security alerts on every MFA/passkey change. |
| Account takeover through a sign-in provider | Provider sign-in creates accounts only for provider-verified emails and never attaches to an existing account by email; linking needs the signed-in account; PKCE + state in a signed, tab-held flow token; a link flow from one account cannot be finished by another. |
| SIM swap / SMS interception | SMS is only an optional step-up channel to a verified number; passkeys and TOTP are offered first; recovery and sign-in never rely on SMS alone. |
| Forged e-signature completion | HMAC-signed webhook, provider event de-duplication; a completion after the draft changed is not counted. |
| Stolen access token | 15-minute lifetime, session-bound, revocable; sensitive actions need step-up. |
| Stolen refresh token | Rotation with reuse detection revokes the session. |
| Credential stuffing / brute force | Argon2id, lockout, rate limits, security events. |
| Replayed requests / double submission | Idempotency keys (persisted, payload-bound), unique constraints, guarded state transitions. |
| Race conditions (double finalize, double vote, concurrent allocations) | Row locks, partial unique indexes, CHECK constraints; covered by concurrency tests. |
| Malicious upload | Allow-list, MIME + magic-byte checks, size limit, quarantine until scanned, encrypted at rest, never served inline. |
| Forged KYC callback | HMAC signature verification; provider event id de-duplication. |
| Wallet hijack / replay | Server-issued single-use nonce bound to account and address; signature verified; one wallet per account. |
| Malicious or faulty RPC | A transaction is confirmed only on a successful receipt with enough confirmations; anchors are cross-checked by reading the contract; mismatches become `RECONCILIATION_REQUIRED` and raise a CRITICAL event. |
| Double on-chain execution | Contract-level `executedCases`; backend unique (idempotencyKey, operationType); atomic claim before sending. |
| Secret leakage via logs | Structured logs carry ids and states only; audit metadata is scrubbed; errors never return stack traces. |
| Loss of master key | Documented as critical; must be escrowed separately from backups. |

## Residual risks

- Mock providers are not real identity verification or malware scanning.
- The platform signer is a single key; compromise allows writing false proofs
  (not reading data). Use a dedicated key in a secrets manager / HSM.
- If Redis is unavailable, rate limiting falls back to per-process counters.
- SMS codes are weaker than passkeys or TOTP (SIM swap); they are offered last.
- Lost authenticator + lost recovery codes: a platform admin resets two-step sign-in (`RESET_MFA`: step-up, written reason, audited, all sessions revoked, CRITICAL notification to the user). The identity check before that is an out-of-band support process.
- Legal validity always depends on the external legal process.
