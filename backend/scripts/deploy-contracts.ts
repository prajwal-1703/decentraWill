/**
 * Compiles and deploys the six DecentraWill contracts with the platform
 * signer, then prints the CONTRACT_* environment lines to paste into .env.
 *
 *   BLOCKCHAIN_RPC_URL=http://127.0.0.1:8545 BLOCKCHAIN_CHAIN_ID=31337 \
 *   BLOCKCHAIN_SIGNER_KEY=0x... npm run contracts:deploy
 *
 * The signer becomes the owner (only authorised caller) of every contract.
 * Use a dedicated key with only the gas it needs; never a personal wallet.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CONTRACT_NAMES, compileContracts } from './contracts';

const ENV_KEYS: Record<string, string> = {
  WillRegistry: 'CONTRACT_WILL_REGISTRY',
  IntegrityAnchor: 'CONTRACT_INTEGRITY_ANCHOR',
  AttestationRegistry: 'CONTRACT_ATTESTATION_REGISTRY',
  AssetRegistry: 'CONTRACT_ASSET_REGISTRY',
  GovernanceRegistry: 'CONTRACT_GOVERNANCE_REGISTRY',
  AssetTransferManager: 'CONTRACT_ASSET_TRANSFER_MANAGER',
};

async function main() {
  const rpcUrl = process.env.BLOCKCHAIN_RPC_URL;
  const chainId = Number(process.env.BLOCKCHAIN_CHAIN_ID);
  const key = process.env.BLOCKCHAIN_SIGNER_KEY as Hex | undefined;
  if (!rpcUrl || !chainId || !key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('Set BLOCKCHAIN_RPC_URL, BLOCKCHAIN_CHAIN_ID and BLOCKCHAIN_SIGNER_KEY');
  }
  const chain = defineChain({ id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
  const account = privateKeyToAccount(key);
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  // viem's generics cannot resolve a runtime-loaded ABI; the call shape is checked by the contract tests.
  const wallet: any = createWalletClient({ chain, transport: http(rpcUrl), account });
  if ((await publicClient.getChainId()) !== chainId) throw new Error('BLOCKCHAIN_CHAIN_ID does not match the RPC endpoint');

  const compiled = compileContracts();
  const startBlock = await publicClient.getBlockNumber();
  const lines = [`# Deployed by ${account.address} on chain ${chainId}`, `BLOCKCHAIN_DEPLOY_BLOCK=${startBlock}`];
  const deployment: Record<string, string> = {};

  for (const name of CONTRACT_NAMES) {
    const hash = await wallet.deployContract({ abi: compiled[name].abi, bytecode: compiled[name].bytecode, args: [] });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`${name} deployment failed (${hash})`);
    deployment[name] = receipt.contractAddress;
    lines.push(`${ENV_KEYS[name]}=${receipt.contractAddress}`);
    console.error(`${name}: ${receipt.contractAddress} (tx ${hash})`);
  }

  const out = path.resolve(__dirname, `../deployments/${chainId}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ chainId, deployer: account.address, deployBlock: startBlock.toString(), contracts: deployment, at: new Date().toISOString() }, null, 2));
  console.log(['BLOCKCHAIN_MODE=live', ...lines].join('\n'));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
