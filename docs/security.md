# Security

See also the [threat model](threat-model.md).

## Authentication

| Control | Implementation |
|---|---|
| Passwords | Argon2id (`argon2` library defaults: 64 MiB memory, 3 passes); minimum 10 characters with a letter and a digit; never logged or stored in plaintext |
| Email verification | single-use token (SHA-256 hashed at rest, 24 h); accounts are `PENDING` and cannot sign in until verified |
| Access token | HS256 JWT, 15 min, carries `sub`, `sid` (session id), `typ: access`; the algorithm is pinned (no `alg: none`) |
| Session | every request re-reads the session row: revoked, expired or mismatched sessions are rejected immediately |
| Refresh token | opaque 384-bit random value, stored only as SHA-256; **rotated on every use**; presenting an already-rotated token revokes the whole session (theft detection) |
| Lockout | 5 failed logins → 15 min lock; unknown accounts cost the same time as wrong passwords (no enumeration) |
| Password reset / change | reset token single-use, 30 min; reset and change revoke sessions; forgot-password always answers 202 |
| Session management | list/revoke sessions, "sign out others" |
| Two-step sign-in (TOTP) | optional RFC 6238 authenticator app (SHA-1, 6 digits, 30 s, ±1 step). The secret is wrapped by the key provider; enabling requires step-up and a valid code. A password sign-in then returns only a 5-minute `mfaToken` (5 wrong codes void it). Each time step is accepted once (replayed codes fail). 10 single-use recovery codes, hashed, shown once |
| Passkeys (WebAuthn) | registration requires step-up; `userVerification: required`, resident keys, attestation `none`; verified with `@simplewebauthn/server` (origin, RP id, challenge, signature, counter). Challenges are single-use (registration: hashed OneTimeToken; sign-in: signed flow token + replay marker). A user-verified passkey sign-in counts as MFA |
| OpenID Connect | authorization code + PKCE (S256); `state` and the verifier travel in a signed 10-minute flow token kept in the tab's sessionStorage; profile from the provider's userinfo endpoint. New accounts only for provider-verified emails; an existing account is **never** taken over by email match (`OAUTH_ACCOUNT_EXISTS`); linking happens from the signed-in account, and a link flow started by one account cannot be finished by another |
| Phone / SMS | a phone number is used for SMS only after a 6-digit code sent to it is confirmed (10 min, 5 attempts, bound to that number). Changing the number clears verification |
| Wallets | optional; linked only by signing a server-issued, single-use, account- and address-bound nonce message; one wallet per account; private keys never requested or seen |

## Step-up authentication

Required for: finalizing a will, downloading sensitive documents
(will packages, identity, activation evidence), changing the estate policy,
authorising and executing asset transfers, high-impact votes (activation and
transfer approvals), witness/advocate attestations, controlled release,
wallet removal and every privileged admin action.

- `POST /auth/step-up` re-verifies with a passkey, the authenticator app,
  the password, or a 6-digit code sent by email or to a verified phone
  (5 minutes, 5 attempts) and returns a **separate token type** signed
  with its own secret, bound to the user **and** the session, valid 10 minutes.
- It is sent as `x-step-up-token`. An access token is never accepted as a
  step-up proof; a proof from another session or user is rejected.
- Repeated step-up failures revoke the session.

## Authorisation (deny by default)

Every route is authenticated unless explicitly `@Public()` (registration,
login, refresh, verification, password reset, KYC webhook, health). Each
protected operation then checks, in order:

1. authenticated session and active account;
2. the caller's **active** roles in the estate that owns the resource,
   read from PostgreSQL on every call (the client never asserts a role);
3. the resource belongs to that estate (the estate is always derived from
   the resource, never taken from the request body);
4. role- and ownership-specific scope (e.g. witnesses see only versions under
   verification or that they attested; beneficiaries see only released
   resources and only their own allocation);
5. workflow state (e.g. finalized versions are read-only; transfers only after release);
6. policy conditions (evaluated by the pure policy evaluator and audited);
7. step-up and idempotency where required.

Platform administrators (`User.isPlatformAdmin`) operate the system but have
**no estate role** and therefore no routine access to wills, documents or
assets. The only path to a document is `POST /admin/exceptional-access`:
written reason (≥ 20 chars) + step-up → `ADMIN_ACCESS` audit event, HIGH
security event and a notification to the estate owner.

Conflict-of-interest rules: a witness cannot also be the testator, an
advocate or a beneficiary of the estate; an advocate attesting their own will
needs an independent advocate.

## Data protection

- **Envelope encryption.** Each document gets a fresh 256-bit DEK; content is
  encrypted with AES-256-GCM (random 96-bit IV, 128-bit tag); the DEK is
  wrapped through the `KeyProvider` interface: `DevelopmentKeyProvider`
  (AES-256-GCM under `MASTER_ENCRYPTION_KEY`) or `KmsKeyProvider`
  (`KEY_PROVIDER=kms`: AWS KMS `Encrypt`/`Decrypt` with an encryption context).
  Unwrapping follows each document's `keyId`, so switching to KMS keeps older
  documents readable. The master key never touches PostgreSQL.
- **Optional IPFS mirror** (`IPFS_PROVIDER=kubo`) receives only the encrypted
  bytes after a clean scan; the wrapped DEK stays in PostgreSQL, so a CID alone
  reveals nothing. A failed pin never blocks the document.
- **Integrity.** The server computes SHA-256 of the plaintext; client hashes
  are never trusted. Downloads re-verify both the GCM tag and the hash; a
  single changed byte fails (`DOCUMENT_INTEGRITY_FAILED`) and raises a
  CRITICAL security event. A daily sweep re-verifies stored documents.
- **Uploads.** Extension allow-list, declared MIME must match, content
  sniffing (magic bytes), size limit (25 MB default), path stripping from file
  names, memory-only buffering, random object keys, quarantine (`SCANNING`)
  until the asynchronous malware scan clears the file.
- **Controlled download.** Authorised streaming through the API; storage
  credentials and object keys are never exposed; every download is audited
  and excessive downloads raise a security event.
- **Minimal notifications.** Emails contain no will content, personal data
  or asset details — only a link to sign in.
- **No PII on-chain.** Only SHA-256 hashes and keccak hashes of opaque ids.

## Audit trail

Append-only `AuditEvent` table with a global sequence and hash chain:
`currentHash = SHA256(previousHash + canonicalJSON(event))`, where the event
includes actor, estate, resource, metadata, IP, correlation id and timestamp.

- Appends are serialised with a transaction-scoped advisory lock and commit
  in the same transaction as the change they record.
- A database trigger rejects UPDATE and DELETE.
- `GET /admin/audit/verify` recomputes every hash and link, detecting edited,
  deleted or re-ordered events. `POST /admin/audit/checkpoint` anchors the
  verified head hash on-chain.
- Metadata is scrubbed of anything resembling credentials.

## Abuse controls and security events

Rate limiting (fixed window per IP and bucket, counters in Redis so every API
replica shares them, per-process fallback if Redis is down; stricter bucket for
authentication endpoints; plus nginx `limit_req`), lockout, and `SecurityEvent` records (LOW → CRITICAL) for
repeated failed logins, lockouts, step-up failures/abuse, refresh-token reuse,
repeated authorisation failures, unauthorised document access, excessive
downloads, invalid votes, invalid invitations, rejected uploads, malware,
integrity failures, webhook signature failures (KYC, e-sign), failed MFA codes, failed passkey assertions, OAuth state mismatches, provider-account hijack attempts, wallet replay/hijack
attempts, dead-lettered jobs and blockchain failures/mismatches.

## Transport and headers

HSTS (production), `X-Content-Type-Options`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Cache-Control: no-store`, CSP at the proxy,
`x-powered-by` removed. Bearer tokens only (no cookies), so there is no CSRF
surface; CORS is restricted to the configured web origin.

## Secrets

`.env` is git-ignored; production refuses to start with default JWT,
encryption or webhook secrets. The blockchain signer key is the most
sensitive secret: use a dedicated, minimally funded key from a secrets manager.
