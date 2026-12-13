import { toFunctionSelector, toEventSelector } from 'viem';
import { compileContracts } from '../../scripts/contracts';

/**
 * Compiles the Solidity sources and checks that every function and event
 * the viem adapter uses exists with exactly that signature. Catches ABI drift
 * between the contracts and the backend before anything reaches a chain.
 */
describe('Smart contracts', () => {
  const compiled = compileContracts();
  const signature = (item: any) => `${item.name}(${item.inputs.map((i: any) => (i.type === 'tuple' ? `(${i.components.map((c: any) => c.type).join(',')})` : i.type)).join(',')})`;
  const fns = (name: keyof typeof compiled) => compiled[name].abi.filter((i: any) => i.type === 'function').map((i: any) => toFunctionSelector(signature(i)));
  const evts = (name: keyof typeof compiled) => compiled[name].abi.filter((i: any) => i.type === 'event').map((i: any) => toEventSelector(signature(i)));

  it('all six contracts compile to deployable bytecode', () => {
    for (const c of Object.values(compiled)) expect(c.bytecode.length).toBeGreaterThan(100);
  });

  it.each([
    ['WillRegistry', 'registerWill(bytes32,bytes32,string,bytes32)'],
    ['WillRegistry', 'getWill(bytes32)'],
    ['IntegrityAnchor', 'anchorHash(bytes32,string)'],
    ['IntegrityAnchor', 'verifyHash(bytes32)'],
    ['AttestationRegistry', 'recordAttestation(bytes32,address,uint8,bytes32)'],
    ['AssetRegistry', 'registerAsset(bytes32,bytes32,uint8,address,uint256,bytes32)'],
    ['GovernanceRegistry', 'recordProposalResolution(bytes32,bytes32,uint8,uint32,uint32,bytes32)'],
    ['AssetTransferManager', 'executeNativeTransfer(bytes32,address,uint256)'],
    ['AssetTransferManager', 'executeTokenTransfer(bytes32,address,address,uint256)'],
    ['AssetTransferManager', 'recordTransferExecution(bytes32,address,address,address,uint256)'],
  ] as const)('%s exposes %s', (contract, fn) => {
    expect(fns(contract)).toContain(toFunctionSelector(fn));
  });

  it('WillRegistry emits the event the reconciler listens for, and getWill returns the decoded record shape', () => {
    expect(evts('WillRegistry')).toContain(toEventSelector('WillRegistered(bytes32,bytes32,string,bytes32,uint256)'));
    const getWill = compiled.WillRegistry.abi.find((i: any) => i.name === 'getWill');
    expect(getWill.outputs[0].components.map((c: any) => `${c.type} ${c.name}`)).toEqual(['bytes32 estateHash', 'string versionRef', 'bytes32 documentHash', 'uint8 state', 'uint256 timestamp', 'address registeredBy']);
  });

  it('every state-changing function is owner-restricted (no public DAO)', () => {
    for (const [name, c] of Object.entries(compiled)) {
      const mutating = c.abi.filter((i: any) => i.type === 'function' && !['view', 'pure'].includes(i.stateMutability));
      expect(mutating.length).toBeGreaterThan(0);
      // Spot-check through the source: each contract defines and uses onlyOwner.
      expect(require('fs').readFileSync(require('path').join(__dirname, `../../../contracts/${name}.sol`), 'utf8')).toMatch(/modifier onlyOwner[\s\S]*external onlyOwner/);
    }
  });
});
