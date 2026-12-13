# API reference

- **Base path:** `/api/v1` (health and metrics are also served at the root).
- **Interactive documentation:** `/api/docs` (Swagger UI) · raw OpenAPI: `/api/docs-json`.
- **Format:** JSON request and response bodies; uploads are `multipart/form-data` with a `file` field.

## Conventions

### Authentication

```
Authorization: Bearer <accessToken>
```

Access tokens last 15 minutes. Refresh with `POST /auth/refresh {refreshToken}`;
the response contains a **new** refresh token (the old one is now invalid,
and presenting it again revokes the session).

### Step-up

Sensitive operations require a step-up proof in addition to the access token:

```
POST /api/v1/auth/step-up     {"method":"PASSWORD","verificationProof":"<password>"}
                          or  {"method":"OTP","verificationProof":"123456"}   (after POST /auth/step-up/otp {"channel":"EMAIL"|"SMS"})
                          or  {"method":"TOTP","verificationProof":"123456"}  (authenticator app)
                          or  {"method":"PASSKEY","passkey":<assertion>,"flowToken":"…"}  (after POST /auth/step-up/passkey-options)
→ {"stepUpToken":"…","expiresAt":"…"}            (10 minutes, this session only)

x-step-up-token: <stepUpToken>
```

Missing → `403 AUTH_STEP_UP_REQUIRED`; expired / wrong session → `403 AUTH_STEP_UP_EXPIRED`.

### Sign-in flows

Every first factor returns the same shape: tokens + profile, **or**
`{"mfaRequired":true,"mfaToken":"…","methods":["TOTP","RECOVERY_CODE"]}` when
the account has an authenticator app. Finish with
`POST /auth/login/mfa {"mfaToken","method","code"}` (5 wrong codes void the token;
each TOTP time step works once).

| Flow | Calls |
|---|---|
| Password | `POST /auth/login` → (maybe) `POST /auth/login/mfa` |
| Passkey (passwordless) | `POST /auth/passkeys/login-options` → `navigator.credentials.get()` → `POST /auth/passkeys/login {response, flowToken}` |
| OpenID Connect | `POST /auth/oauth/{provider}/start` → browser to `authorizationUrl` → provider redirects to `<WEB_URL>/auth/oauth/callback?code&state` → `POST /auth/oauth/{provider}/callback {code, state, flowToken}` |

`flowToken` is short-lived signed state (passkey challenge; OAuth state + PKCE
verifier). The SPA keeps the OAuth one in `sessionStorage`, so an intercepted
redirect alone cannot be redeemed. Provider sign-in never attaches to an
existing account by email (`409 OAUTH_ACCOUNT_EXISTS`): link it from Settings
(`/auth/oauth/{provider}/link-start` → `/link`).

### Idempotency

Commands that must never run twice require `Idempotency-Key: <8–128 chars>`
(finalize, vote, task approval, activation submission, transfer execution).
Replaying the same key with the same payload returns the stored response
without executing again; a different payload or caller gets
`409 IDEMPOTENCY_CONFLICT`; a missing key gets `400 IDEMPOTENCY_KEY_REQUIRED`.

### Errors

```json
{
  "statusCode": 422,
  "code": "ATTESTATION_REQUIRED",
  "message": "1 of 2 required witnesses have attested this exact version",
  "correlationId": "req_7c017a6fd77dfa2d",
  "details": { "requirements": [ … ] }
}
```

Stack traces and database errors are never returned. Quote the
`correlationId` (also in the `x-correlation-id` response header) when
reporting a problem. Clients may send their own `x-correlation-id`
(8–64 chars of `[A-Za-z0-9_.-]`) and a W3C `traceparent`.

### Pagination

`?limit=<n>&cursor=<id>` → `{ "items": [...], "nextCursor": "…" | null }`.

### Asynchronous operations

Uploads (`202`, document starts `SCANNING`), transfer execution (`202`,
`IN_PROGRESS` / `chainStatus: PENDING`) and finalization's blockchain anchor
(`blockchainAnchorStatus: PENDING`) complete in the background. Poll the
resource; a blockchain state is `CONFIRMED` only after the chain confirms it,
and responses carry `mode`/`simulated` when no real chain is involved.

## Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Body/params failed validation (`details.validationErrors`) |
| `AUTH_INVALID_CREDENTIALS` | 401 | Missing/invalid credentials or token |
| `AUTH_TOKEN_EXPIRED` | 401 | Access token expired — refresh |
| `AUTH_SESSION_REVOKED` | 401 | Session revoked/expired — sign in again |
| `AUTH_STEP_UP_REQUIRED` / `AUTH_STEP_UP_EXPIRED` / `AUTH_STEP_UP_FAILED` | 403/403/401 | Step-up missing, stale, or re-verification failed |
| `AUTH_EMAIL_NOT_VERIFIED` | 403 | Verify the email address first |
| `AUTH_TOKEN_INVALID` | 400/401 | Verification/reset link, mfaToken or flowToken invalid or expired |
| `ACCOUNT_LOCKED` | 403 | Too many failed logins |
| `ACCESS_DENIED` / `ESTATE_ACCESS_DENIED` | 403 | Not authorised (role, scope or platform-admin) |
| `RESOURCE_NOT_FOUND` | 404 | Unknown id |
| `USER_EXISTS` | 409 | Email already registered |
| `RATE_LIMITED` | 429 | Too many requests (`Retry-After`) |
| `WORKFLOW_INVALID_STATE` | 409 | Action not available in the current state |
| `POLICY_NOT_SATISFIED` | 422 | Policy/prerequisites unmet (`details.requirements`) |
| `POLICY_INVALID` | 400 | Policy document invalid (`details.errors`) |
| `WILL_EXISTS` / `DRAFT_EXISTS` / `CLAUSE_EXISTS` | 409 | Will already exists / a draft is in progress / duplicate clause number |
| `WILL_FINALIZED` / `VERSION_ALREADY_FINALIZED` | 409 | Finalized versions are immutable |
| `ACTIVE_VERSION_EXISTS` | 409 | Concurrent finalization lost |
| `STALE_VERSION` | 409 | Content changed since you read it |
| `ATTESTATION_REQUIRED` | 422 | Required advocate/witness attestations missing |
| `WITNESS_NOT_ELIGIBLE` | 403 | No active role for this attestation |
| `KYC_REQUIRED` / `KYC_ALREADY_VERIFIED` | 422/409 | Identity verification needed / already done |
| `CONFLICT_OF_INTEREST` | 409/403 | Incompatible roles for one person |
| `ALREADY_A_PARTICIPANT` / `INVITATION_PENDING` | 409 | Duplicate role / pending invitation |
| `INVITATION_ALREADY_ACCEPTED` / `INVITATION_EXPIRED` / `INVITATION_REVOKED` | 409/403/403 | Invitation no longer usable |
| `UNSUPPORTED_FILE_TYPE` / `FILE_TOO_LARGE` | 400/413 | Upload rejected |
| `DOCUMENT_QUARANTINED` / `DOCUMENT_NOT_AVAILABLE` | 403/409 | Failed scan / still scanning |
| `DOCUMENT_INTEGRITY_FAILED` | 422 | Stored bytes do not match the recorded SHA-256 |
| `INVALID_ALLOCATION` | 422 | Allocation rule violated (> 100 %, duplicate, non-beneficiary) |
| `TRANSFER_NOT_AUTHORIZED` / `TRANSFER_NOT_SUPPORTED` / `TRANSFER_CASE_EXISTS` | 403·409·422/400/409 | Transfer gate unmet / physical asset on-chain / duplicate |
| `VOTE_NOT_ELIGIBLE` / `VOTE_ALREADY_CAST` | 403/409 | Not a voter / duplicate vote |
| `PROPOSAL_CLOSED` / `PROPOSAL_EXPIRED` | 409 | Voting closed |
| `ACTIVATION_NOT_AUTHORIZED` / `ACTIVATION_IN_PROGRESS` | 403·422/409 | Trigger not allowed / case already open |
| `GRACE_PERIOD_ACTIVE` | 409 | Grace window still running |
| `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_CONFLICT` | 400/409 | See idempotency |
| `WALLET_SIGNATURE_INVALID` / `WALLET_NONCE_INVALID` / `WALLET_ALREADY_LINKED` | 400/400/409 | Wallet linking failures |
| `WEBHOOK_SIGNATURE_INVALID` | 401 | KYC or e-sign callback not authentic |
| `MFA_CODE_INVALID` / `MFA_ALREADY_ENABLED` / `MFA_NOT_ENABLED` | 401/409/409 | Wrong or reused authenticator/recovery code / setup state |
| `PHONE_INVALID` / `PHONE_NOT_VERIFIED` / `PHONE_CODE_INVALID` | 400/400/401 | Phone not in E.164 format / SMS needs a verified number / wrong code |
| `PASSKEY_INVALID` / `PASSKEY_EXISTS` | 401/409 | Assertion or attestation failed verification, challenge reused / already registered |
| `OAUTH_FAILED` / `OAUTH_ACCOUNT_EXISTS` / `OAUTH_ALREADY_LINKED` / `OAUTH_EMAIL_UNVERIFIED` | 401/409/409/403 | Provider exchange failed (incl. PKCE) / email belongs to an account / identity linked elsewhere / provider did not verify the email |
| `AUDIT_CHAIN_BROKEN` | 409 | Checkpoint refused: chain does not verify |
| `NOT_READY` | 503 | Readiness probe: a dependency is down |
| `INTERNAL_SERVER_ERROR` | 500 | Unexpected error (logged with the correlation id) |

## Example workflow

```bash
API=http://localhost:4000/api/v1
# Sign in
TOKEN=$(curl -s $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"testator@decentrawill.org","password":"SecureP@ssw0rd!2026"}' | jq -r .accessToken)
H="Authorization: Bearer $TOKEN"

ESTATE=$(curl -s $API/estates -H "$H" | jq -r '.[0].id')
VERSION=$(curl -s $API/estates/$ESTATE/will -H "$H" | jq -r '.versions[0].id')

# Edit the draft (autosave), then submit it for verification
curl -s -X PATCH $API/versions/$VERSION -H "$H" -H 'Content-Type: application/json' \
  -d '{"clauses":[{"clauseNo":1,"title":"Executor","content":"I appoint Suresh Menon."}]}'
curl -s -X POST $API/versions/$VERSION/submit -H "$H"

# … advocate and witnesses attest (POST /versions/:id/attestations with contentHash + step-up),
#     the signed legal package is uploaded (POST /versions/:id/documents) …

curl -s $API/versions/$VERSION/readiness -H "$H" | jq '.ready, .requirements'

# Finalize: step-up + idempotency key
STEP=$(curl -s $API/auth/step-up -H "$H" -H 'Content-Type: application/json' \
  -d '{"verificationProof":"SecureP@ssw0rd!2026"}' | jq -r .stepUpToken)
curl -s -X POST $API/versions/$VERSION/finalize -H "$H" -H "x-step-up-token: $STEP" \
  -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: application/json' \
  -d '{"confirmationStatement":"I confirm and finalize this will.","policyAcknowledged":true}'
# → {"versionId":"…","status":"ACTIVE","sha256":"…","blockchainAnchorStatus":"PENDING","correlationId":"…"}

curl -s $API/versions/$VERSION/blockchain-proof -H "$H"     # PENDING → CONFIRMED (or FAILED)
```

## Endpoints

Generated from the OpenAPI document (171 operations). Request and response
schemas, enums and examples are in Swagger.

### Health

| Method | Path | Summary |
|---|---|---|
| `GET` | `/health/live` | Liveness: the process is running |
| `GET` | `/api/v1/health/live` | Liveness: the process is running |
| `GET` | `/health` | Component health summary |
| `GET` | `/api/v1/health` | Component health summary |
| `GET` | `/health/ready` | Readiness: 503 when PostgreSQL, Redis or object storage is unavailable |
| `GET` | `/api/v1/health/ready` | Readiness: 503 when PostgreSQL, Redis or object storage is unavailable |

### Authentication

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/auth/register` | Create an account. The account is PENDING until the email address is verified. |
| `POST` | `/api/v1/auth/verify-email` | Confirm an email address with the single-use token from the verification link |
| `POST` | `/api/v1/auth/resend-verification` | Re-send the verification email (always 202; never reveals whether the account exists) |
| `POST` | `/api/v1/auth/login` | Sign in with email and password. Returns tokens and the profile, or { mfaRequired, mfaToken } when an authenticator app is enabled. |
| `POST` | `/api/v1/auth/login/mfa` | Second sign-in step: authenticator-app code or a single-use recovery code. 5 wrong codes void the mfaToken. |
| `POST` | `/api/v1/auth/passkeys/login-options` | Passwordless sign-in step 1: WebAuthn request options (discoverable credentials) and a flowToken |
| `POST` | `/api/v1/auth/passkeys/login` | Passwordless sign-in step 2: submit the WebAuthn assertion. A user-verified passkey satisfies MFA. |
| `POST` | `/api/v1/auth/refresh` | Rotate the refresh token and obtain a new access token |
| `POST` | `/api/v1/auth/forgot-password` | Request a password reset link (always 202) |
| `POST` | `/api/v1/auth/reset-password` | Set a new password with a reset token. Revokes every session. |
| `POST` | `/api/v1/auth/logout` | Revoke the current session |
| `GET` | `/api/v1/auth/me` | Profile, identity status, wallets and estate memberships of the caller |
| `PATCH` | `/api/v1/auth/me` | Update personal details |
| `POST` | `/api/v1/auth/change-password` | Change password (re-enter the current one). Revokes all other sessions. |
| `GET` | `/api/v1/auth/sessions` | List active sessions / devices |
| `DELETE` | `/api/v1/auth/sessions/{sessionId}` | Revoke one session |
| `POST` | `/api/v1/auth/sessions/revoke-others` | Revoke every session except the current one |
| `POST` | `/api/v1/auth/step-up/otp` | Send a one-time step-up code by email, or by SMS to a verified phone number |
| `POST` | `/api/v1/auth/step-up/passkey-options` | WebAuthn request options limited to the caller's passkeys, for step-up with method PASSKEY |
| `POST` | `/api/v1/auth/step-up` | Re-verify (password, email/SMS code, authenticator code or passkey) and receive a short-lived step-up proof for the x-step-up-token header |
| `POST` | `/api/v1/wallets/nonce` | Wallet linking step 1: get a single-use message to sign |
| `POST` | `/api/v1/wallets/connect` | Wallet linking step 2: submit the signature. The server never sees a private key. |
| `DELETE` | `/api/v1/wallets/{walletAddress}` | Unlink a wallet (step-up required) |
| `POST` | `/api/v1/auth/mfa/totp/setup` | Start authenticator-app setup (step-up required). Returns the secret and an otpauth:// URL; inactive until confirmed. |
| `POST` | `/api/v1/auth/mfa/totp/enable` | Confirm setup with a current code. Returns 10 single-use recovery codes, shown only once. |
| `POST` | `/api/v1/auth/mfa/totp/disable` | Turn off the authenticator app and delete recovery codes (step-up required) |
| `POST` | `/api/v1/auth/mfa/recovery-codes` | Replace all recovery codes (step-up required) |
| `POST` | `/api/v1/auth/phone/send-code` | Send an SMS code to the phone number on the profile (E.164 format) |
| `POST` | `/api/v1/auth/phone/verify` | Confirm the phone number with the SMS code |
| `GET` | `/api/v1/auth/passkeys` | Passkeys registered to the caller |
| `POST` | `/api/v1/auth/passkeys/register-options` | Passkey registration step 1 (step-up required): WebAuthn creation options |
| `POST` | `/api/v1/auth/passkeys/register` | Passkey registration step 2: submit the attestation from navigator.credentials.create() |
| `DELETE` | `/api/v1/auth/passkeys/{passkeyId}` | Remove a passkey (step-up required) |
| `GET` | `/api/v1/auth/oauth/providers` | Sign-in providers that are configured (empty when none) |
| `POST` | `/api/v1/auth/oauth/{provider}/start` | Begin provider sign-in (authorization code + PKCE). Keep flowToken and post it back with the code. |
| `POST` | `/api/v1/auth/oauth/{provider}/callback` | Finish provider sign-in. Same result shape as POST /auth/login (may require MFA). |
| `POST` | `/api/v1/auth/oauth/{provider}/link-start` | Begin connecting a provider account to the signed-in user |
| `POST` | `/api/v1/auth/oauth/{provider}/link` | Finish connecting a provider account |
| `DELETE` | `/api/v1/auth/oauth/{provider}` | Disconnect a provider account (step-up required) |
| `GET` | `/api/v1/dev/oauth/authorize` | DEV ONLY: the mock identity provider's sign-in page. Returns 404 in production. |

### Identity / KYC

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/kyc/start` | Start identity verification with the configured KYC provider |
| `GET` | `/api/v1/kyc/status` | Identity verification status of the caller |
| `POST` | `/api/v1/kyc/webhook` | KYC provider callback. Authenticated by an HMAC signature in x-kyc-signature; de-duplicated by provider event id. |
| `POST` | `/api/v1/kyc/mock-complete` | DEV ONLY: complete the mock KYC check via a signed provider callback. Returns 404 in production. |

### Estates

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/estates` | Create an estate. The caller becomes its testator; a default policy and proof-of-life cycle are created. |
| `GET` | `/api/v1/estates` | Estates the caller belongs to, with the caller's roles in each |
| `GET` | `/api/v1/estates/{estateId}` | Estate overview, scoped to the caller's role |
| `PATCH` | `/api/v1/estates/{estateId}` | Rename / describe an estate (testator) |
| `POST` | `/api/v1/estates/{estateId}/archive` | Archive an estate after its execution case has been closed |
| `GET` | `/api/v1/estates/{estateId}/participants` | Participants and pending invitations |
| `POST` | `/api/v1/estates/{estateId}/participants/invite` | Invite an advocate, witness, executor or beneficiary. The single-use token is emailed, never returned. |
| `DELETE` | `/api/v1/estates/{estateId}/participants/{membershipId}` | Revoke a participant. Their access, grants and pending attestations end immediately. |
| `DELETE` | `/api/v1/estates/{estateId}/invitations/{invitationId}` | Revoke a pending invitation |
| `GET` | `/api/v1/invitations` | Pending invitations addressed to the caller's verified email |
| `POST` | `/api/v1/invitations/{token}/accept` | Accept an invitation using the token from the invitation link |
| `POST` | `/api/v1/invitations/by-id/{invitationId}/accept` | Accept an invitation listed under GET /invitations |
| `POST` | `/api/v1/invitations/by-id/{invitationId}/decline` | Decline an invitation |

### Wills

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/wills` | Create the estate's will with an empty version 1 draft |
| `GET` | `/api/v1/estates/{estateId}/will` | The estate's will and its version timeline (scoped to the caller's role) |
| `POST` | `/api/v1/wills/{willId}/versions` | Create a new draft version (a copy of the latest unless content is supplied) |
| `GET` | `/api/v1/versions/{versionId}` | A will version: content, clauses, attestations, integrity and blockchain state |
| `PATCH` | `/api/v1/versions/{versionId}` | Save a draft (autosave). Finalized versions return 409 WILL_FINALIZED. |
| `DELETE` | `/api/v1/versions/{versionId}` | Discard a draft. Finalized versions can never be deleted. |
| `POST` | `/api/v1/versions/{versionId}/clauses` | Append one clause to a draft |
| `POST` | `/api/v1/versions/{versionId}/submit` | Submit a draft for advocate review and witness attestation |
| `POST` | `/api/v1/versions/{versionId}/request-changes` | Advocate returns the version to draft with a review comment |
| `GET` | `/api/v1/versions/{versionId}/readiness` | Finalization checklist evaluated against the active estate policy |
| `POST` | `/api/v1/versions/{versionId}/finalize` | Finalize a version: freeze it, assign its SHA-256, make it active and queue the blockchain anchor (not awaited). |
| `POST` | `/api/v1/versions/{versionId}/verify` | Recompute the finalized version's SHA-256 from stored data and compare |
| `GET` | `/api/v1/versions/{versionId}/blockchain-proof` | Recorded blockchain anchor state for a finalized version (PENDING is never shown as CONFIRMED) |
| `POST` | `/api/v1/versions/{versionId}/blockchain-proof/verify` | Read the chain now and compare the anchored hash with the version hash |

### Document Vault

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/versions/{versionId}/documents` | Attach a document (default: the legal will package) to a draft version. 202: scanning continues asynchronously. |
| `POST` | `/api/v1/estates/{estateId}/documents` | Upload a document to the estate vault |
| `GET` | `/api/v1/estates/{estateId}/documents` | Documents the caller may see in an estate (cursor paginated) |
| `POST` | `/api/v1/assets/{assetId}/documents` | Upload ownership evidence for an asset |
| `POST` | `/api/v1/activation-cases/{caseId}/evidence` | Upload evidence for an activation case |
| `GET` | `/api/v1/documents/{documentId}` | Document metadata (never storage paths or key material) |
| `DELETE` | `/api/v1/documents/{documentId}` | Archive a document (testator). Not allowed for documents of a finalized version. |
| `GET` | `/api/v1/documents/{documentId}/download` | Controlled download: authorised, integrity-checked, audited. Sensitive documents require step-up. |
| `POST` | `/api/v1/documents/{documentId}/verify` | Recompute the stored object's SHA-256 and compare with the recorded hash |

### Attestations

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/versions/{versionId}/attestations` | Witness attestation / advocate acknowledgement for one specific version and content hash |
| `GET` | `/api/v1/versions/{versionId}/attestations` | Attestations of a version (witnesses see only their own) |
| `GET` | `/api/v1/versions/{versionId}/attestation-message` | Message to sign for a WALLET_SIGNATURE attestation |
| `GET` | `/api/v1/attestations/mine` | Versions awaiting the caller's attestation and receipts of past attestations |
| `POST` | `/api/v1/attestations/{attestationId}/revoke` | Withdraw your own attestation before the version is finalized |
| `POST` | `/api/v1/webhooks/esign` | E-signature provider callback. Authenticated by an HMAC signature in x-esign-signature; de-duplicated by provider event id. |
| `POST` | `/api/v1/attestations/{attestationId}/esign/mock-complete` | DEV ONLY: complete or decline your pending mock e-signature via a signed callback. Returns 404 in production. |

### Assets & Transfer Cases

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/estates/{estateId}/assets` | Register an asset (physical, financial or blockchain-native) |
| `GET` | `/api/v1/estates/{estateId}/assets` | Assets the caller may see (cursor paginated). Beneficiaries see only released assets and their own allocation. |
| `GET` | `/api/v1/assets/{assetId}` | Asset detail: ownership, evidence, allocation, transfer |
| `PATCH` | `/api/v1/assets/{assetId}` | Update an asset |
| `DELETE` | `/api/v1/assets/{assetId}` | Remove an asset that has no transfer cases (testator) |
| `PUT` | `/api/v1/assets/{assetId}/allocations` | Replace all beneficiary allocations of an asset (validated atomically; percentages cannot exceed 100%) |
| `POST` | `/api/v1/assets/{assetId}/allocations` | Add one beneficiary allocation |
| `POST` | `/api/v1/assets/{assetId}/transfer-cases` | Open a transfer case (executor, after controlled release). Physical assets get a PHYSICAL_LEGAL coordination case, never a blockchain transfer. |
| `GET` | `/api/v1/estates/{estateId}/transfer-cases` | Transfer cases of an estate (beneficiaries see only their own) |
| `GET` | `/api/v1/transfer-cases/{caseId}` | One transfer case |
| `PATCH` | `/api/v1/transfer-cases/{caseId}` | Edit a DRAFT transfer case (recipient wallet, amount, external reference) |
| `POST` | `/api/v1/transfer-cases/{caseId}/submit` | Submit for authorisation (opens a governance vote for policy-governed digital transfers) |
| `POST` | `/api/v1/transfer-cases/{caseId}/approve` | Advocate authorises a transfer case (step-up; cannot be the case's executor) |
| `POST` | `/api/v1/transfer-cases/{caseId}/start` | PHYSICAL_LEGAL: mark the external legal process as started |
| `POST` | `/api/v1/transfer-cases/{caseId}/complete` | PHYSICAL_LEGAL: complete with uploaded transfer evidence |
| `POST` | `/api/v1/transfer-cases/{caseId}/execute` | BLOCKCHAIN_NATIVE: initiate the controlled on-chain transfer (202; confirmation is asynchronous) |
| `POST` | `/api/v1/transfer-cases/{caseId}/block` | Block a transfer case with a reason |
| `POST` | `/api/v1/transfer-cases/{caseId}/reopen` | Return a blocked case to DRAFT |
| `POST` | `/api/v1/transfer-cases/{caseId}/acknowledge` | Beneficiary acknowledges receipt of a completed transfer |

### Workflows & Policy

| Method | Path | Summary |
|---|---|---|
| `GET` | `/api/v1/estates/{estateId}/policy` | Active estate policy (typed rule set) and its version history |
| `PUT` | `/api/v1/estates/{estateId}/policy` | Publish a new policy version (testator, step-up required). Returns before/after for every changed rule. |
| `GET` | `/api/v1/workflow-definitions` | The data-driven workflow definitions known to the engine |
| `POST` | `/api/v1/estates/{estateId}/workflow/trigger` | Start a manually-triggerable workflow for an estate |
| `GET` | `/api/v1/estates/{estateId}/workflows` | Workflow instances of an estate with their tasks |
| `GET` | `/api/v1/workflows/{workflowId}` | One workflow instance and its tasks |
| `GET` | `/api/v1/tasks` | Open tasks the caller can act on (cursor paginated) |
| `POST` | `/api/v1/tasks/{taskId}/approve` | Approve a task. A task can be decided exactly once. |
| `POST` | `/api/v1/tasks/{taskId}/reject` | Reject a task with a reason |

### Governance & Voting

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/estates/{estateId}/proposals` | Open a general proposal. Activation and transfer proposals are opened by their workflows. |
| `GET` | `/api/v1/estates/{estateId}/proposals` | Proposals of an estate the caller may see, with tally, quorum, threshold and the caller's vote state |
| `GET` | `/api/v1/proposals/{proposalId}` | One proposal |
| `POST` | `/api/v1/proposals/{proposalId}/vote` | Cast a vote. One vote per participant; high-impact proposals require step-up. |
| `POST` | `/api/v1/proposals/{proposalId}/cancel` | Cancel an open general proposal (author or testator) |

### Proof of Life

| Method | Path | Summary |
|---|---|---|
| `GET` | `/api/v1/estates/{estateId}/proof-of-life` | Proof-of-life status and check history |
| `POST` | `/api/v1/estates/{estateId}/proof-of-life/respond` | Testator check-in: confirms activity and resets the cycle |
| `POST` | `/api/v1/estates/{estateId}/proof-of-life/simulate-missed` | DEV ONLY: advance the escalation ladder one step (testator). Returns 404 in production. |

### Inheritance & Activation

| Method | Path | Summary |
|---|---|---|
| `POST` | `/api/v1/activation-cases` | Submit an activation request (authorised trigger role). Starts in EVIDENCE_PENDING. |
| `GET` | `/api/v1/estates/{estateId}/activation-cases` | Activation cases of an estate |
| `GET` | `/api/v1/activation-cases/{caseId}` | Activation case workspace: evidence, verification, grace, governance, release |
| `POST` | `/api/v1/activation-cases/{caseId}/submit-evidence` | EVIDENCE_PENDING -> VERIFICATION once the required evidence is uploaded and scanned |
| `POST` | `/api/v1/activation-cases/{caseId}/verify` | Advocate verifies (-> GRACE) or rejects the evidence. Cannot be the requester. |
| `POST` | `/api/v1/activation-cases/{caseId}/challenge` | Challenge an activation. A testator challenge rejects the case outright. |
| `POST` | `/api/v1/activation-cases/{caseId}/resolve-challenge` | Advocate upholds (-> REJECTED) or dismisses (-> GRACE restarts) a participant challenge |
| `POST` | `/api/v1/activation-cases/{caseId}/open-approval` | GRACE -> APPROVAL_PENDING: opens the governance vote. 409 GRACE_PERIOD_ACTIVE while the grace period runs. |
| `POST` | `/api/v1/activation-cases/{caseId}/release` | APPROVED -> RELEASED: controlled release of scoped, time-limited grants (executor, step-up) |
| `POST` | `/api/v1/activation-cases/{caseId}/start-execution` | Open transfer cases for every allocation and enter EXECUTION_COORDINATION |
| `POST` | `/api/v1/activation-cases/{caseId}/close` | Close the execution case once all transfers and tasks are complete |
| `POST` | `/api/v1/activation-cases/{caseId}/withdraw` | Withdraw an activation case before approval |
| `GET` | `/api/v1/estates/{estateId}/access-grants` | Controlled-release grants: what was released, to whom, why, until when |
| `DELETE` | `/api/v1/access-grants/{grantId}` | Revoke a release grant (executor / advocate) |
| `GET` | `/api/v1/estates/{estateId}/verification-cases` | Verification cases (proof-of-life inquiries, activation evidence) |

### Search

| Method | Path | Summary |
|---|---|---|
| `GET` | `/api/v1/search` | Search estates, wills, versions, documents, assets, participants and tasks the caller is authorised to see |

### Notifications

| Method | Path | Summary |
|---|---|---|
| `GET` | `/api/v1/notifications` | List the caller's notifications (cursor paginated, newest first) |
| `POST` | `/api/v1/notifications/read-all` | Mark every notification as read |
| `POST` | `/api/v1/notifications/{notificationId}/read` | Mark one notification as read |
| `GET` | `/api/v1/dev/mailbox` | DEV ONLY: messages captured by the mock notification provider. Returns 404 in production. |
| `GET` | `/api/v1/dev/sms` | DEV ONLY: SMS messages captured by the mock provider for one phone number. Returns 404 in production. |

### Audit

| Method | Path | Summary |
|---|---|---|
| `GET` | `/api/v1/estates/{estateId}/audit` | Hash-chained audit trail of an estate (cursor paginated, newest first) |

### Admin & Operations

| Method | Path | Summary |
|---|---|---|
| `GET` | `/api/v1/admin/overview` | System overview: health, queues, outbox, blockchain backlog, security events |
| `GET` | `/api/v1/admin/queues` | Queue depth per queue and outbox status |
| `GET` | `/api/v1/admin/queues/{queue}/failed` | Dead-lettered (failed) jobs of a queue |
| `POST` | `/api/v1/admin/queues/{queue}/jobs/{jobId}/retry` | Retry a failed job |
| `POST` | `/api/v1/admin/outbox/replay` | Re-queue FAILED outbox events, or all events since a timestamp (recovery). Consumers are idempotent. |
| `POST` | `/api/v1/admin/blockchain/reconcile` | Run blockchain reconciliation now |
| `GET` | `/api/v1/admin/blockchain/anchors` | Version anchors, optionally filtered by status |
| `GET` | `/api/v1/admin/blockchain/transactions` | Chain transactions, optionally filtered by status |
| `POST` | `/api/v1/admin/blockchain/anchors/{anchorId}/retry` | Retry an anchor that FAILED or needs reconciliation (never double-anchors) |
| `GET` | `/api/v1/admin/audit/verify` | Recompute and verify the entire audit hash chain |
| `POST` | `/api/v1/admin/audit/checkpoint` | Anchor the verified audit-chain head hash on-chain |
| `GET` | `/api/v1/admin/audit` | Audit inspection across estates (event metadata only) |
| `GET` | `/api/v1/admin/security-events` | Security events (cursor paginated), optionally by severity |
| `GET` | `/api/v1/admin/notifications/failed` | Notifications whose delivery failed |
| `GET` | `/api/v1/admin/kyc/callbacks` | Recent KYC provider callbacks |
| `GET` | `/api/v1/admin/users` | Accounts (support view: state only) |
| `POST` | `/api/v1/admin/users/{userId}/status` | Suspend, reinstate, unlock, or reset two-step sign-in for an account (step-up, audited) |
| `POST` | `/api/v1/admin/users/{userId}/kyc/revoke` | Revoke a user's identity verification (step-up, audited) |
| `GET` | `/api/v1/admin/estates` | Estates (operational metadata only; no names, content or documents) |
| `POST` | `/api/v1/admin/exceptional-access` | Exceptional, reasoned, step-up-protected document access. Always audited (ADMIN_ACCESS) and reported to the estate owner. |
