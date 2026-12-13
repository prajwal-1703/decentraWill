# Development

## Daily workflow

```bash
docker compose up -d postgres redis      # infrastructure
cd backend && npm run start:dev          # API + workers on :4000 (WORKERS_IN_API=true)
cd frontend && npm run dev               # SPA on :3000
```

- Swagger: http://localhost:4000/api/docs
- Dev mailbox (mock email): `GET /api/v1/dev/mailbox?email=<address>` — verification links, invitations, OTP codes.
- Mock KYC: profile page → "Complete mock verification", or `POST /api/v1/kyc/mock-complete`. It goes through the real signed-webhook path.
- Proof-of-life: "Simulate a missed check" advances the escalation ladder one step (dev only).
- Logs are JSON lines; pipe through `jq` for reading.

## Demo walkthrough

With the seeded accounts (password `SecureP@ssw0rd!2026`):

1. **Testator** — *My Will*: review the draft, step 11 *Verification* → **Submit for verification**; step 9 *Documents* → upload the signed PDF.
2. **Advocate** — *Will Review* → open the version → **Approve & acknowledge** (re-verify).
3. **Witness 1** and **Witness 2** — dashboard → **Review & attest** → **Attest** (re-verify).
4. **Testator** — step 12 *Finalization* → acknowledge → **Finalize will** (re-verify). The SHA-256 appears immediately; the blockchain proof moves from Queued to Confirmed (simulated).
5. **Testator** — *Rules*: set the grace window to 0 days for the demo (re-verify).
6. **Executor** — *Activation*: submit a request, upload evidence, **Submit evidence for verification**. The testator's dashboard now shows a red alert with a **Challenge** button.
7. **Advocate** — *Activation Evidence* → notes → **Evidence verified**.
8. **Executor** — **Open approval vote**; **Advocate** and **Executor** vote *For* in *Governance*.
9. **Executor** — **Release resources** (re-verify) → **Start execution**.
10. **Beneficiaries** — dashboard shows only their released assets and documents.
11. **Executor** — *Transfers*: submit each case. **Advocate** authorises the physical ones; for the digital ETH case, beneficiary 1 links a wallet (profile) and the advocate and beneficiary 1 vote. Executor starts the legal process, uploads *Transfer evidence*, records completion, and executes the digital transfer.
12. **Beneficiaries** acknowledge receipt; executor and advocate approve their *Tasks*; executor **Closes** and **Archives**.
13. **Admin** — *Audit* → **Verify entire audit chain**.

## Adding a provider

| Provider | Interface | Register in |
|---|---|---|
| KYC | `KycProvider` (`modules/identity/kyc.provider.ts`) | `IdentityService` constructor (`KYC_PROVIDER`) |
| Email / SMS / push | `NotificationProvider` (one adapter, `channel` per message) | `NotificationService` (`NOTIFICATION_PROVIDER`) |
| E-signature | `ESignProvider` (`modules/attestations/esign.provider.ts`) | `AttestationsService` (`ESIGN_PROVIDER`) |
| IPFS mirror | `IpfsProvider` (`modules/documents/storage.service.ts`) | `ipfsProvider()` (`IPFS_PROVIDER`) |
| Sign-in provider | `OAuthProvider` (`modules/auth/oauth.service.ts`) | `OAuthService` (any OIDC issuer via `OIDC_*`) |
| Malware scanner (ClamAV, …) | `MalwareScanner` | `MalwareScannerService` (`MALWARE_SCANNER`) |
| Object storage | `StorageProvider` | `StorageService` (`STORAGE_PROVIDER`) |
| Key management | `KeyProvider` (development key, AWS KMS) | `CryptoService` (`KEY_PROVIDER`) |
| Chain | `BlockchainAdapter` | `createBlockchainAdapter()` (`BLOCKCHAIN_MODE`) |

Unknown provider names fail at startup, so a typo never silently falls back to a mock.

## Adding a workflow or policy rule

- New rule: add it to `EstatePolicy`, `DEFAULT_POLICY` and `parsePolicy` in
  `workflows/policy.ts` (older stored policies get the default automatically),
  use it in an evaluator, add a unit test.
- New workflow: add an entry to `WORKFLOW_DEFINITIONS`; start it with
  `WorkflowsService.start(tx, estateId, type, userId, ref)`.

## Conventions

- Controllers do HTTP only; services own authorisation and logic.
- Every state change: one transaction containing the change, `audit.log(..., tx)`
  (last), notifications and outbox events.
- Guarded transitions: `updateMany({ where: { id, status: { in: [...] } } })` and check `count`.
- Errors: throw `DomainException` subclasses with a stable code.
- Never log secrets, tokens or document content.
