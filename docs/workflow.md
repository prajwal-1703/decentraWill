# Workflows, policy and state machines

All state changes are **named transitions** (`submitForVerification`,
`finalizeVersion`, `approveTask`, `submitEvidence`, `verifyEvidence`,
`openApproval`, `release`, `startExecution`, `close`, …). Each validates the
actor, role, current state, evidence, timers and policy, and performs a
guarded `UPDATE … WHERE status IN (…)` so concurrent requests cannot both
succeed. There is no generic "set status" endpoint.

## Policy engine (`backend/src/modules/workflows/policy.ts`)

The estate policy is a typed, versioned rule set stored as JSON
(`WorkflowPolicy.rules`). `parsePolicy` validates and normalises it (unknown
keys are rejected, defaults fill gaps); updates publish a new version under a
row lock, deactivate the old one, and record before/after values.

| Rule | Default | Effect |
|---|---|---|
| `requiredAdvocate` | true | an independent advocate must acknowledge the version |
| `requiredWitnesses` | 2 | distinct accepted witness attestations |
| `requireKyc` | true | testator and attestors must be identity-verified |
| `requireLegalDocument` | true | a scanned `WILL_PACKAGE` document must be attached |
| `approval.quorum` / `approval.threshold` | 2 / 2 | votes cast / votes in favour needed |
| `approval.eligibleRoles` | advocate, beneficiary, executor | who may vote |
| `approval.votingWindowDays` | 7 | proposal deadline |
| `gracePeriodDays` | 30 | grace / challenge window after evidence is verified |
| `proofOfLifeDays` / `reminderEveryDays` / `escalateAfterMissedChecks` | 90 / 7 / 2 | check-in cadence and escalation |
| `activationTriggerRoles` | executor, advocate | who may request activation |
| `minActivationEvidence` | 1 | evidence documents required |
| `releaseGrantDays` | 90 | lifetime of release grants |
| `transferRequiresGovernance` | true | blockchain-native transfers need a passed vote |

The **evaluator** functions are pure and deterministic (same inputs → same
decision) and return the full requirement checklist:
`evaluateFinalization`, `evaluateProposal`, `evaluateRelease`. Every
allow/deny decision at a gate is written to the audit trail as
`POLICY_EVALUATED` with the policy version.

Workflows are **data** (`WORKFLOW_DEFINITIONS`): each has start roles and task
templates whose counts can depend on the policy (e.g. one witness task per
required witness). Current definitions: `WILL_VERIFICATION`,
`INHERITANCE_EXECUTION`, `ESTATE_REVIEW` (manually triggerable).

## Will version lifecycle

```
DRAFT ──submit──► VERIFICATION_PENDING ◄──► READY_TO_FINALIZE ──finalize──► ACTIVE ──(new version finalized)──► SUPERSEDED
  ▲                    │   (requirements met / unmet, recomputed automatically)
  └── edit / advocate "request changes" (attestations on the old content are voided)
```

- Only one open draft per estate. A new version starts as a copy of the latest.
- Every edit recomputes `contentHash` and bumps `revision` (optimistic locking:
  stale saves get `409 STALE_VERSION`).
- **Finalize** (testator, step-up, idempotency key) re-evaluates the policy
  under an estate row lock, then atomically: supersedes the previous active
  version, freezes this one with its SHA-256 (over content hash, available
  documents and the attestations bound to the final content), creates the
  PENDING anchor and outbox event, activates proof-of-life, notifies, audits.

## Governance

```
OPEN ──quorum & threshold met──► PASSED ──(action performed)──► EXECUTED
  │──threshold unreachable──────► REJECTED
  │──deadline──────────────────► EXPIRED
  └──author/testator cancel (general only)──► CANCELLED
```

- Proposals snapshot `policyVersion`, `eligibleRoles`, `quorum`, `threshold`.
- Only participants with an **active** eligible role vote; one vote each
  (`UNIQUE(proposalId, voterId)`), tallied under a row lock.
- High-impact proposals (activation approval, digital transfers) require step-up.
- Resolution performs the workflow transition (activation → APPROVED/REJECTED,
  transfer → READY/BLOCKED) only if the target is still in the expected state,
  and queues an on-chain governance proof.

## Proof of life

```
PAUSED (no active will) ──finalize──► ACTIVE ──due──► DUE ──reminder interval──► REMINDER (second channel)
                                         ▲                         │ missed ≥ escalateAfterMissedChecks
                                         │                         ▼
                                         └──testator check-in── UNDER_VERIFICATION (verification case, trusted participants notified)
```

**A missed check never declares death and never opens an activation case.**
It only notifies people and opens a verification inquiry; the testator's
check-in (or a testator challenge) closes it.

## Activation and inheritance

```
EVIDENCE_PENDING ──submit evidence──► VERIFICATION ──advocate verifies──► GRACE ──grace ends──► APPROVAL_PENDING
       │                                    │ reject                        │ ▲                      │ vote passes
       │                                    ▼                               ▼ │ dismissed             ▼
       │                                 REJECTED                      CHALLENGED                 APPROVED ──release (step-up)──► RELEASED ──close──► CLOSED
       └──── testator challenge / withdrawal at any pre-release stage ──► REJECTED                                  │
                                                                                                         start execution (transfer cases)
```

| Will status mirrors | ACTIVATION_PENDING → VERIFICATION_WINDOW → GRACE_PERIOD → APPROVAL_PENDING → CONTROLLED_RELEASE → EXECUTION_COORDINATION → CLOSED → ARCHIVED |
|---|---|

Rules:

- Trigger roles come from the policy; the testator can never trigger their own activation.
- The verifying advocate cannot be the requester; a challenge is resolved by someone other than the challenger.
- A testator challenge rejects the case immediately and counts as proof of life.
- The approval vote opens only after the grace period (automatically by the deadline sweep, or manually).
- **Controlled release** (executor, step-up) re-checks `evaluateRelease`, then creates grants that are resource-, recipient- and scope-specific, time-limited and revocable: each **active** beneficiary gets READ on the assets allocated to them, DOWNLOAD on those assets' available evidence documents, and READ on the active will version. Nothing else.
- **Start execution** opens one transfer case per allocation; **close** requires every transfer case completed and every execution task decided; **archive** expires remaining grants.

## Transfer cases

| Type | Path |
|---|---|
| `PHYSICAL_LEGAL` (property, accounts, securities, vehicles, …) | DRAFT → submit → AUTHORIZATION_PENDING → advocate authorises (step-up, four-eyes) → READY → start external legal process → IN_PROGRESS → complete with a `TRANSFER_EVIDENCE` document → COMPLETED. **No blockchain transaction is ever involved** (enforced by a CHECK constraint). |
| `BLOCKCHAIN_NATIVE` (registered token assets only) | DRAFT (recipient must be a wallet verified on the beneficiary's own account) → submit → governance vote (or advocate authorisation if the policy allows) → READY → execute (executor, step-up, idempotency key, `202`) → IN_PROGRESS → worker submits → reconciliation → COMPLETED / FAILED. |

Either type can be BLOCKED (with reason) and reopened (re-authorisation
required). The beneficiary acknowledges receipt of completed transfers.
