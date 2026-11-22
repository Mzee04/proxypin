import { keccak256, numberToHex, toRlp, type Hash, type Hex } from 'viem';

const required = [
  'parentHash', 'sha3Uncles', 'miner', 'stateRoot', 'transactionsRoot', 'receiptsRoot',
  'logsBloom', 'difficulty', 'number', 'gasLimit', 'gasUsed', 'timestamp', 'extraData',
  'mixHash', 'nonce',
];
const optional = ['baseFeePerGas', 'withdrawalsRoot', 'blobGasUsed', 'excessBlobGas', 'parentBeaconBlockRoot', 'requestsHash'];
const quantities = new Set([
  'difficulty', 'number', 'gasLimit', 'gasUsed', 'timestamp', 'baseFeePerGas', 'blobGasUsed', 'excessBlobGas',
]);

export function headerHash(block: Record<string, Hex | null | undefined>): Hash {
  const fields = [...required, ...optional.filter(key => block[key] != null)].map((key): Hex => {
    const value = block[key];
    if (value == null) throw new Error(`Block header is missing ${key}.`);
    if (!quantities.has(key)) return value;
    const integer = BigInt(value);
    if (integer === 0n) return '0x';
    const hex = numberToHex(integer);
    return hex.length % 2 === 0 ? hex : `0x0${hex.slice(2)}`;
  });
  return keccak256(toRlp(fields));
}
