# Blockchain integration

Contract-level interfaces are documented in [smart-contracts.md](smart-contracts.md)
and formalised in [mathematical-model.md](mathematical-model.md).

## Principles

- PostgreSQL is authoritative for application state; the chain is
  authoritative only for proofs. No chain read ever authorises an action.
- Nothing sensitive goes on-chain: version hashes (SHA-256) and keccak hashes
  of opaque internal ids only.
- RPC calls never run inside a database transaction; finalization never waits
  for confirmation.
- A failed, reverted, missing or mismatching transaction is never shown as
  confirmed.

## Adapter boundary

Domain code depends on `BlockchainAdapter` (`modules/blockchain/blockchain.adapter.ts`);
only `viem.adapter.ts` imports viem.

| Capability | Contract call |
|---|---|
| `anchorVersion` | `WillRegistry.registerWill(versionHash, estateHash, versionRef, documentHash)` |
| `anchorEvent` | `IntegrityAnchor.anchorHash(hash, ref)` (audit-chain checkpoints) |
| `registerAttestation` | `AttestationRegistry.recordAttestation(...)` |
| `registerAsset` | `AssetRegistry.registerAsset(...)` (blockchain-native assets) |
| `createGovernanceProof` | `GovernanceRegistry.recordProposalResolution(...)` |
| `initiateAssetTransfer` | `AssetTransferManager.executeNativeTransfer` / `executeTokenTransfer` / `recordTransferExecution` |
| `getTransaction`, `waitForConfirmation`, `getBlock` | receipts with N confirmations |
| `verifyVersionAnchor`, `findVersionAnchorTx`, `listenToEvents` | reads `getWill`, scans/watches `WillRegistered` events |

Every write is simulated first (`simulateContract`) so reverts surface before
gas is spent. Nonces are managed by viem's nonce manager — run **one**
blockchain worker per signer.

## Modes

| `BLOCKCHAIN_MODE` | Behaviour |
|---|---|
| `simulated` (default) | `SimulatedBlockchainAdapter`: no network I/O; transaction hashes are synthetic; every record has `mode = simulated`; API responses include `simulated: true`; the UI shows "simulated, no chain connected". `verifyVersionOnChain` always answers "not verifiable". |
| `live` | `ViemBlockchainAdapter` against `BLOCKCHAIN_RPC_URL` (Sepolia 11155111, Anvil/Hardhat 31337, …). Requires `BLOCKCHAIN_SIGNER_KEY` and all six `CONTRACT_*` addresses; startup fails fast otherwise. |

## Version anchor lifecycle

1. Finalization inserts `BlockchainAnchor(PENDING)` + outbox `WILL_VERSION.FINALIZED`.
2. Worker claims the anchor atomically (`submittedAt`), sends the transaction,
   stores `txHash` and a `ChainTransaction(PENDING)` row
   (`UNIQUE(idempotencyKey, operationType)` prevents duplicates).
   Send errors retry with backoff; after `BLOCKCHAIN_MAX_ATTEMPTS` the anchor is `FAILED`.
3. Reconciliation (every 10 s, plus immediately on a `WillRegistered` event):
   - successful receipt with ≥ `BLOCKCHAIN_CONFIRMATIONS` → for anchors, read
     the contract and compare the stored hash → `CONFIRMED` (block number recorded);
   - reverted → `FAILED`;
   - receipt to a different contract, or on-chain hash mismatch → `RECONCILIATION_REQUIRED` (CRITICAL security event);
   - unknown to the node for `BLOCKCHAIN_MISSING_TX_TIMEOUT_SECONDS` → `RECONCILIATION_REQUIRED`.
4. Crash recovery: an anchor claimed but never saved is looked up via contract
   events; if found it is adopted, otherwise re-queued. Retrying a FAILED anchor
   (admin) checks the chain first, so a registration is never duplicated.

The owner is notified when a proof is confirmed or needs attention. Finalized
wills remain valid application state regardless of chain outcome.

## Deploying the contracts

```bash
cd backend
BLOCKCHAIN_RPC_URL=… BLOCKCHAIN_CHAIN_ID=… BLOCKCHAIN_SIGNER_KEY=0x… npm run contracts:deploy
```

Compiles all six contracts with solc 0.8.24 (optimizer 200 runs, EVM `paris`),
deploys them from the signer (who becomes the only authorised caller), writes
`backend/deployments/<chainId>.json` and prints the `.env` lines including
`BLOCKCHAIN_DEPLOY_BLOCK`. `npm run test:unit` compiles the contracts and checks
every function/event signature the backend relies on.

For a local chain: `docker compose --profile chain up -d anvil` (chain id
31337, RPC `http://127.0.0.1:8545`) and use one of Anvil's public development
keys. The full lifecycle has been run against Anvil in live mode; see
[testing.md](testing.md#against-a-real-chain-anvil).
