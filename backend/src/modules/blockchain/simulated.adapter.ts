import { createHash, randomBytes } from 'crypto';
import { BlockchainAdapter, SubmittedTx, TxInfo, VersionAnchorInput } from './blockchain.adapter';

const SIM_CONTRACT = '0x0000000000000000000000000000000000000000';
/** Simulated transactions whose hash carries this prefix behave as reverted. */
const REVERT_PREFIX = '0xdead';

/**
 * Local development stand-in used when BLOCKCHAIN_MODE=simulated. It performs
 * no network I/O and proves nothing: every record it produces is stored with
 * mode = "simulated" and the API / UI label it as such. It exists so the
 * finalise -> anchor -> reconcile pipeline can be exercised without a chain.
 *
 * It is stateless (the API and worker processes each have their own copy);
 * failure injection for tests is encoded in the transaction hash.
 */
export class SimulatedBlockchainAdapter implements BlockchainAdapter {
  readonly mode = 'simulated' as const;
  readonly chainId = 0;
  readonly networkName = 'Simulated (no chain connected)';

  /** Test hook: make the next submission throw, or mine as reverted. */
  failNext: 'send' | 'revert' | null = null;

  signerAddress() {
    return SIM_CONTRACT;
  }

  private submit(key: string): SubmittedTx {
    const mode = this.failNext;
    this.failNext = null;
    if (mode === 'send') throw new Error('Simulated RPC failure');
    const digest = createHash('sha256').update(`sim:${key}:${randomBytes(4).toString('hex')}`).digest('hex');
    const txHash = mode === 'revert' ? REVERT_PREFIX + digest.slice(4) : `0x${digest}`.replace(/^0xdead/, '0xbeef');
    return { txHash, contract: SIM_CONTRACT };
  }

  async anchorVersion(input: VersionAnchorInput) {
    return this.submit(`version:${input.estateId}:${input.versionRef}:${input.sha256}`);
  }
  async anchorEvent(input: { hash: string; ref: string }) {
    return this.submit(`event:${input.ref}:${input.hash}`);
  }
  async registerAttestation(input: { versionSha256: string; attestorRef: string; role: string }) {
    return this.submit(`attestation:${input.versionSha256}:${input.attestorRef}:${input.role}`);
  }
  async registerAsset(input: { assetId: string }) {
    return this.submit(`asset:${input.assetId}`);
  }
  async createGovernanceProof(input: { proposalId: string }) {
    return this.submit(`proposal:${input.proposalId}`);
  }
  async initiateAssetTransfer(input: { transferCaseId: string }) {
    return this.submit(`transfer:${input.transferCaseId}`);
  }

  async getTransaction(txHash: string): Promise<TxInfo> {
    if (txHash.startsWith(REVERT_PREFIX)) return { state: 'FAILED', blockNumber: await this.getBlock() };
    return { state: 'CONFIRMED', blockNumber: await this.getBlock() };
  }
  async waitForConfirmation(txHash: string) {
    return this.getTransaction(txHash);
  }
  async getBlock() {
    return BigInt(Math.floor(Date.now() / 12_000));
  }
  async verifyVersionAnchor() {
    // Nothing is on a chain in simulated mode, so nothing can be verified.
    return { anchored: false, matches: false };
  }
  async findVersionAnchorTx() {
    return null;
  }
  listenToEvents() {
    return () => undefined;
  }
  async healthy() {
    return true;
  }
}
