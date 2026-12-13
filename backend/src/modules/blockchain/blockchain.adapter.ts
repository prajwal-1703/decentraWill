/**
 * The ONLY boundary through which the application talks to a chain.
 * Domain services depend on this interface (via BlockchainService); only
 * ViemBlockchainAdapter imports viem. Nothing passed here is raw will
 * content, PII or key material: identifiers are hashed before they leave.
 */

export type TxState = 'PENDING' | 'CONFIRMED' | 'FAILED' | 'NOT_FOUND';

export interface TxInfo {
  state: TxState;
  blockNumber?: bigint;
  /** Lower-cased recipient of the mined transaction, for mismatch detection. */
  to?: string;
}

export interface SubmittedTx {
  txHash: string;
  /** Contract the transaction was sent to. */
  contract: string;
}

export interface VersionAnchorInput {
  estateId: string;
  versionRef: string; // e.g. "v3"
  sha256: string; // hex, no 0x prefix
}

export type TokenStandard = 'NATIVE_ETH' | 'ERC20' | 'ERC721' | 'ERC1155';

export interface BlockchainAdapter {
  /** "live" sends real transactions; "simulated" is a labelled local stand-in. */
  readonly mode: 'live' | 'simulated';
  readonly chainId: number;
  readonly networkName: string;
  signerAddress(): string;

  anchorVersion(input: VersionAnchorInput): Promise<SubmittedTx>;
  anchorEvent(input: { hash: string; ref: string }): Promise<SubmittedTx>;
  registerAttestation(input: { versionSha256: string; attestorRef: string; role: string; signatureHash: string }): Promise<SubmittedTx>;
  registerAsset(input: { assetId: string; estateId: string; standard: TokenStandard; tokenAddress?: string | null; tokenId?: string | null; metadataHash: string }): Promise<SubmittedTx>;
  createGovernanceProof(input: { proposalId: string; estateId: string; passed: boolean; votesFor: number; votesAgainst: number; resolutionHash: string }): Promise<SubmittedTx>;
  initiateAssetTransfer(input: { transferCaseId: string; standard: TokenStandard; tokenAddress?: string | null; from?: string | null; to: string; amount: string }): Promise<SubmittedTx>;

  getTransaction(txHash: string): Promise<TxInfo>;
  waitForConfirmation(txHash: string, timeoutMs: number): Promise<TxInfo>;
  getBlock(): Promise<bigint>;

  /** Reads the chain: is this exact hash registered for this version? */
  verifyVersionAnchor(input: VersionAnchorInput): Promise<{ anchored: boolean; matches: boolean }>;
  /** Finds the registration transaction from contract events (crash recovery). */
  findVersionAnchorTx(input: VersionAnchorInput): Promise<string | null>;
  /** Subscribes to registration events; returns an unsubscribe function. */
  listenToEvents(onVersionAnchored: (txHash: string) => void): () => void;

  healthy(): Promise<boolean>;
}

export const EXPLORERS: Record<number, string> = {
  1: 'https://etherscan.io',
  11155111: 'https://sepolia.etherscan.io',
};
