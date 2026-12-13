import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  isAddress,
  verifyMessage,
  type Address,
  type Hex,
} from 'viem';
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { AppConfig } from '../../config/configuration';
import { BlockchainAdapter, SubmittedTx, TokenStandard, TxInfo, VersionAnchorInput } from './blockchain.adapter';

const WILL_REGISTRY_ABI = parseAbi([
  'function registerWill(bytes32 versionHash, bytes32 estateHash, string versionRef, bytes32 documentHash)',
  'function getWill(bytes32 versionHash) view returns ((bytes32 estateHash, string versionRef, bytes32 documentHash, uint8 state, uint256 timestamp, address registeredBy))',
  'event WillRegistered(bytes32 indexed versionHash, bytes32 indexed estateHash, string versionRef, bytes32 documentHash, uint256 timestamp)',
]);
const INTEGRITY_ANCHOR_ABI = parseAbi(['function anchorHash(bytes32 docHash, string versionRef)']);
const ATTESTATION_REGISTRY_ABI = parseAbi([
  'function recordAttestation(bytes32 versionHash, address attestor, uint8 attestationType, bytes32 signatureHash) returns (bytes32)',
]);
const ASSET_REGISTRY_ABI = parseAbi([
  'function registerAsset(bytes32 assetHash, bytes32 estateHash, uint8 assetType, address tokenAddress, uint256 tokenId, bytes32 metadataHash)',
]);
const GOVERNANCE_REGISTRY_ABI = parseAbi([
  'function recordProposalResolution(bytes32 proposalHash, bytes32 estateHash, uint8 state, uint32 votesFor, uint32 votesAgainst, bytes32 resolutionHash)',
]);
const TRANSFER_MANAGER_ABI = parseAbi([
  'function executeNativeTransfer(bytes32 transferCaseHash, address to, uint256 amount)',
  'function executeTokenTransfer(bytes32 transferCaseHash, address token, address to, uint256 amount)',
  'function recordTransferExecution(bytes32 transferCaseHash, address token, address from, address to, uint256 amount)',
]);

const ATTESTATION_TYPES: Record<string, number> = { ADVOCATE: 0, WITNESS: 1, EXECUTOR: 2, TESTATOR: 3 };
const ASSET_TYPES: Record<TokenStandard, number> = { NATIVE_ETH: 0, ERC20: 1, ERC721: 2, ERC1155: 3 };

/** Opaque on-chain identifier for an off-chain id. No PII ever leaves as plaintext. */
const idHash = (value: string): Hex => keccak256(toHex(value));
const sha = (hex: string): Hex => `0x${hex.replace(/^0x/, '')}` as Hex;
/** A stable pseudonymous address for participants without a linked wallet. */
const refAddress = (ref: string): Address => (isAddress(ref) ? (ref as Address) : (`0x${keccak256(toHex(ref)).slice(26)}` as Address));

function requireAddress(name: string, value: string): Address {
  if (!isAddress(value)) throw new Error(`BLOCKCHAIN_MODE=live requires a valid address in ${name}`);
  return value as Address;
}

/** Real EVM adapter (Ethereum Sepolia, or a local Anvil/Hardhat node). */
export class ViemBlockchainAdapter implements BlockchainAdapter {
  readonly mode = 'live' as const;
  readonly chainId: number;
  readonly networkName: string;
  private readonly account: PrivateKeyAccount;
  // viem's client generics are chain-specific; the adapter only needs the methods.
  private readonly publicClient: any;
  private readonly wallet: any;
  private readonly contracts: Record<keyof AppConfig['blockchain']['contracts'], Address>;

  constructor(private readonly cfg: AppConfig['blockchain']) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(cfg.signerKey)) {
      throw new Error('BLOCKCHAIN_MODE=live requires BLOCKCHAIN_SIGNER_KEY (0x-prefixed 32-byte hex)');
    }
    this.chainId = cfg.chainId;
    this.networkName = cfg.chainId === 11155111 ? 'Ethereum Sepolia' : cfg.chainId === 31337 ? 'Local EVM (Anvil/Hardhat)' : `EVM chain ${cfg.chainId}`;
    const chain = defineChain({
      id: cfg.chainId,
      name: this.networkName,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: [cfg.rpcUrl] } },
    });
    // The nonce manager serialises nonces for this signer inside one process.
    // ponytail: run a single blockchain worker; a shared (Redis) nonce source
    // is needed before running several.
    this.account = privateKeyToAccount(cfg.signerKey as Hex, { nonceManager });
    const transport = http(cfg.rpcUrl, { timeout: 15_000, retryCount: 2 });
    this.publicClient = createPublicClient({ chain, transport });
    this.wallet = createWalletClient({ chain, transport, account: this.account });
    this.contracts = {
      willRegistry: requireAddress('CONTRACT_WILL_REGISTRY', cfg.contracts.willRegistry),
      integrityAnchor: requireAddress('CONTRACT_INTEGRITY_ANCHOR', cfg.contracts.integrityAnchor),
      attestationRegistry: requireAddress('CONTRACT_ATTESTATION_REGISTRY', cfg.contracts.attestationRegistry),
      assetRegistry: requireAddress('CONTRACT_ASSET_REGISTRY', cfg.contracts.assetRegistry),
      governanceRegistry: requireAddress('CONTRACT_GOVERNANCE_REGISTRY', cfg.contracts.governanceRegistry),
      assetTransferManager: requireAddress('CONTRACT_ASSET_TRANSFER_MANAGER', cfg.contracts.assetTransferManager),
    };
  }

  signerAddress() {
    return this.account.address;
  }

  private versionHash(input: VersionAnchorInput): Hex {
    return idHash(`${input.estateId}:${input.versionRef}`);
  }

  private async send(contract: Address, abi: any, functionName: string, args: unknown[]): Promise<SubmittedTx> {
    // simulateContract surfaces a revert reason before any gas is spent.
    const { request } = await this.publicClient.simulateContract({ account: this.account, address: contract, abi, functionName, args });
    const txHash: string = await this.wallet.writeContract(request);
    return { txHash, contract };
  }

  anchorVersion(input: VersionAnchorInput) {
    return this.send(this.contracts.willRegistry, WILL_REGISTRY_ABI, 'registerWill', [
      this.versionHash(input),
      idHash(input.estateId),
      input.versionRef,
      sha(input.sha256),
    ]);
  }

  anchorEvent(input: { hash: string; ref: string }) {
    return this.send(this.contracts.integrityAnchor, INTEGRITY_ANCHOR_ABI, 'anchorHash', [sha(input.hash), input.ref]);
  }

  registerAttestation(input: { versionSha256: string; attestorRef: string; role: string; signatureHash: string }) {
    return this.send(this.contracts.attestationRegistry, ATTESTATION_REGISTRY_ABI, 'recordAttestation', [
      sha(input.versionSha256),
      refAddress(input.attestorRef),
      ATTESTATION_TYPES[input.role] ?? 1,
      sha(input.signatureHash),
    ]);
  }

  registerAsset(input: { assetId: string; estateId: string; standard: TokenStandard; tokenAddress?: string | null; tokenId?: string | null; metadataHash: string }) {
    return this.send(this.contracts.assetRegistry, ASSET_REGISTRY_ABI, 'registerAsset', [
      idHash(input.assetId),
      idHash(input.estateId),
      ASSET_TYPES[input.standard],
      input.tokenAddress && isAddress(input.tokenAddress) ? input.tokenAddress : zeroAddress,
      BigInt(input.tokenId || '0'),
      sha(input.metadataHash),
    ]);
  }

  createGovernanceProof(input: { proposalId: string; estateId: string; passed: boolean; votesFor: number; votesAgainst: number; resolutionHash: string }) {
    return this.send(this.contracts.governanceRegistry, GOVERNANCE_REGISTRY_ABI, 'recordProposalResolution', [
      idHash(input.proposalId),
      idHash(input.estateId),
      input.passed ? 1 : 2, // ProposalState.PASSED / REJECTED
      input.votesFor,
      input.votesAgainst,
      sha(input.resolutionHash),
    ]);
  }

  initiateAssetTransfer(input: { transferCaseId: string; standard: TokenStandard; tokenAddress?: string | null; from?: string | null; to: string; amount: string }) {
    const caseHash = idHash(input.transferCaseId);
    const to = requireAddress('transfer recipient', input.to);
    const amount = BigInt(input.amount);
    const manager = this.contracts.assetTransferManager;
    if (input.standard === 'NATIVE_ETH') {
      return this.send(manager, TRANSFER_MANAGER_ABI, 'executeNativeTransfer', [caseHash, to, amount]);
    }
    const token = requireAddress('token address', input.tokenAddress || '');
    if (input.standard === 'ERC20') {
      return this.send(manager, TRANSFER_MANAGER_ABI, 'executeTokenTransfer', [caseHash, token, to, amount]);
    }
    // NFTs are moved by their holder; the manager records the authorised execution.
    const from = input.from && isAddress(input.from) ? (input.from as Address) : zeroAddress;
    return this.send(manager, TRANSFER_MANAGER_ABI, 'recordTransferExecution', [caseHash, token, from, to, amount]);
  }

  async getTransaction(txHash: string): Promise<TxInfo> {
    try {
      const receipt = await this.publicClient.getTransactionReceipt({ hash: txHash as Hex });
      if (receipt.status !== 'success') return { state: 'FAILED', blockNumber: receipt.blockNumber, to: receipt.to?.toLowerCase() };
      const head: bigint = await this.publicClient.getBlockNumber();
      const mined: bigint = receipt.blockNumber;
      const confirmations = head - mined + 1n;
      return {
        state: confirmations >= BigInt(this.cfg.confirmations) ? 'CONFIRMED' : 'PENDING',
        blockNumber: receipt.blockNumber,
        to: receipt.to?.toLowerCase(),
      };
    } catch (err: any) {
      if (err?.name !== 'TransactionReceiptNotFoundError') throw err;
    }
    try {
      await this.publicClient.getTransaction({ hash: txHash as Hex });
      return { state: 'PENDING' }; // known to the node, not mined yet
    } catch (err: any) {
      if (err?.name === 'TransactionNotFoundError') return { state: 'NOT_FOUND' };
      throw err;
    }
  }

  async waitForConfirmation(txHash: string, timeoutMs: number): Promise<TxInfo> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const info = await this.getTransaction(txHash);
      if (info.state === 'CONFIRMED' || info.state === 'FAILED' || Date.now() >= deadline) return info;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  getBlock() {
    return this.publicClient.getBlockNumber();
  }

  async verifyVersionAnchor(input: VersionAnchorInput) {
    const record = (await this.publicClient.readContract({
      address: this.contracts.willRegistry,
      abi: WILL_REGISTRY_ABI,
      functionName: 'getWill',
      args: [this.versionHash(input)],
    })) as { documentHash: Hex; timestamp: bigint };
    const anchored = record.timestamp > 0n;
    return { anchored, matches: anchored && record.documentHash.toLowerCase() === sha(input.sha256).toLowerCase() };
  }

  async findVersionAnchorTx(input: VersionAnchorInput): Promise<string | null> {
    const logs = await this.publicClient.getContractEvents({
      address: this.contracts.willRegistry,
      abi: WILL_REGISTRY_ABI,
      eventName: 'WillRegistered',
      args: { versionHash: this.versionHash(input) },
      fromBlock: BigInt(this.cfg.deployBlock),
      toBlock: 'latest',
    });
    return logs[0]?.transactionHash ?? null;
  }

  listenToEvents(onVersionAnchored: (txHash: string) => void) {
    return this.publicClient.watchContractEvent({
      address: this.contracts.willRegistry,
      abi: WILL_REGISTRY_ABI,
      eventName: 'WillRegistered',
      onLogs: (logs: { transactionHash?: string }[]) => logs.forEach((log) => log.transactionHash && onVersionAnchored(log.transactionHash)),
    });
  }

  async healthy() {
    try {
      return (await this.publicClient.getChainId()) === this.chainId;
    } catch {
      return false;
    }
  }
}

/** Pure signature checks: no RPC, usable in every mode. */
export const walletCrypto = {
  isAddress: (value: string) => isAddress(value),
  verifyMessage: (address: string, message: string, signature: string) =>
    verifyMessage({ address: address as Address, message, signature: signature as Hex }).catch(() => false),
};
