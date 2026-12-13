import * as fs from 'fs';
import * as path from 'path';

export const CONTRACT_NAMES = ['WillRegistry', 'IntegrityAnchor', 'AttestationRegistry', 'AssetRegistry', 'GovernanceRegistry', 'AssetTransferManager'] as const;
export type ContractName = (typeof CONTRACT_NAMES)[number];
export interface Compiled {
  abi: any[];
  bytecode: `0x${string}`;
}

export const CONTRACTS_DIR = path.resolve(__dirname, '../../contracts');

/** Compiles every contract with solc-js 0.8.24. Throws on any compiler error. */
export function compileContracts(): Record<ContractName, Compiled> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const solc = require('solc');
  const sources = Object.fromEntries(CONTRACT_NAMES.map((n) => [`${n}.sol`, { content: fs.readFileSync(path.join(CONTRACTS_DIR, `${n}.sol`), 'utf8') }]));
  const output = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: 'Solidity',
        sources,
        settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
      }),
    ),
  );
  const errors = (output.errors ?? []).filter((e: any) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e: any) => e.formattedMessage).join('\n'));
  return Object.fromEntries(
    CONTRACT_NAMES.map((n) => {
      const c = output.contracts[`${n}.sol`][n];
      return [n, { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` }];
    }),
  ) as Record<ContractName, Compiled>;
}
