import {
  getAddress, keccak256, parseAbi, stringToHex, zeroHash, type Address, type Hex, type PublicClient,
} from 'viem';
import { requireCode, TOKEN_ABI, USDC } from './config.ts';

export const PINCHECK_ABI = parseAbi([
  'struct Pin { address impl; address admin; bytes32 proxyCodehash; bytes32 implCodehash; bool active; }',
  'constructor(address owner_)',
  'function owner() view returns (address)',
  'function pins(address token) view returns (address impl, address admin, bytes32 proxyCodehash, bytes32 implCodehash, bool active)',
  'function setPin(address token, Pin pin)',
  'function clearPin(address token)',
  'function check(address token)',
  'event PinChecked(address indexed token, address indexed impl, uint256 blockNumber)',
  'error NoPin(address token)',
  'error ProxyCodehashMismatch(address token, bytes32 expected, bytes32 actual)',
  'error ImplMismatch(address token, address expected, address actual)',
  'error ImplCodehashMismatch(address token, bytes32 expected, bytes32 actual)',
  'error AdminMismatch(address token, address expected, address actual)',
  'error GetterFailed(address token)',
  'error Unauthorized(address caller)',
  'error InvalidOwner()',
]);
const GETTERS = parseAbi([
  'function implementation() view returns (address)',
  'function admin() view returns (address)',
]);
export const SLOTS = {
  zosImpl: keccak256(stringToHex('org.zeppelinos.proxy.implementation')),
  zosAdmin: keccak256(stringToHex('org.zeppelinos.proxy.admin')),
  eip1967Impl: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
  eip1967Beacon: '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50',
  eip1967Admin: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103',
} as const;
export const BASELINE = {
  impl: '0xdA06D4e3F59fE2C8ff3077A9D50D5BE5E231BEcD',
  admin: '0x2973D27f9873babb7f2c48716234b901D4E7b494',
  proxyCodehash: '0x14254a76b7b2554180021c6390e814e73dee647ae91b7198da08de5145214493',
  implCodehash: '0x890d68bf730a782527f375e398501e45fb397df58571497d2c11678c24e1d903',
  active: true,
} as const;

export type Pin = {
  impl: Address;
  admin: Address;
  proxyCodehash: Hex;
  implCodehash: Hex;
  active: boolean;
};

function slotAddress(word: Hex): Address {
  if (!/^0x0{24}[0-9a-f]{40}$/i.test(word)) throw new Error('A proxy slot contains a malformed address.');
  return getAddress(`0x${word.slice(26)}`);
}

export async function livePin(client: PublicClient, blockNumber?: bigint) {
  const block = blockNumber ?? (await client.getBlockNumber({ cacheTime: 0 })) - 3n;
  const read = { address: USDC, blockNumber: block } as const;
  const [header, impl, admin, symbol, decimals, proxyCode, words] = await Promise.all([
    client.getBlock({ blockNumber: block }),
    client.readContract({ ...read, abi: GETTERS, functionName: 'implementation' }),
    client.readContract({ ...read, abi: GETTERS, functionName: 'admin' }),
    client.readContract({ ...read, abi: TOKEN_ABI, functionName: 'symbol' }),
    client.readContract({ ...read, abi: TOKEN_ABI, functionName: 'decimals' }),
    requireCode(client, USDC, 'USDC proxy', block),
    Promise.all(Object.values(SLOTS).map(slot => client.getStorageAt({ ...read, slot }))),
  ]);
  const [zosImpl, zosAdmin, eip1967Impl, eip1967Beacon, eip1967Admin] = words.map(word => word ?? zeroHash);
  if (slotAddress(zosImpl) !== impl || slotAddress(zosAdmin) !== admin) {
    throw new Error('USDC getters differ from the ZeppelinOS storage slots.');
  }
  if ([eip1967Impl, eip1967Beacon, eip1967Admin].some(word => word !== zeroHash)) {
    throw new Error('USDC has a nonzero EIP-1967 slot.');
  }
  if (symbol !== 'USDC' || decimals !== 6) throw new Error('USDC symbol or decimals differ from the expected values.');
  const code = await requireCode(client, impl, 'USDC implementation', block);
  return {
    block,
    timestamp: header.timestamp,
    slots: { zosImpl, zosAdmin, eip1967Impl, eip1967Beacon, eip1967Admin },
    pin: { impl, admin, proxyCodehash: keccak256(proxyCode), implCodehash: keccak256(code), active: true } satisfies Pin,
  };
}

export function pinDifferences(expected: Pin, actual: Pin) {
  return (Object.keys(expected) as (keyof Pin)[]).filter(key => expected[key] !== actual[key]);
}

export function requireMatchingPin(expected: Pin, actual: Pin) {
  const differences = pinDifferences(expected, actual);
  if (differences.length) throw new Error(`USDC pin differs in ${differences.join(', ')}. Payment stopped.`);
}

export async function storedPin(client: PublicClient, checker: Address, blockNumber?: bigint) {
  await requireCode(client, checker, 'PinCheck', blockNumber);
  const [impl, admin, proxyCodehash, implCodehash, active] = await client.readContract({
    address: checker, abi: PINCHECK_ABI, functionName: 'pins', args: [USDC], blockNumber,
  });
  return { impl, admin, proxyCodehash, implCodehash, active };
}

export async function preflight(client: PublicClient, checker: Address) {
  const live = await livePin(client);
  const stored = await storedPin(client, checker, live.block);
  requireMatchingPin(stored, live.pin);
  return live;
}
