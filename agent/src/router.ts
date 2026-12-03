import { encodeFunctionData, isAddressEqual, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { tag } from './attribution.ts';
import type { Payout } from './batch.ts';
import { requireCode, ROOT, USDC } from './config.ts';
import { readJson } from './jsonFile.ts';

export const ROUTER_ABI = parseAbi([
  'struct Payout { address to; uint256 amount; }',
  'constructor(address checker_, address token_)',
  'function pay(Payout[] payouts) returns (bytes32 batchId)',
  'function preview(address payer, Payout[] payouts) view returns (bytes32)',
  'function checker() view returns (address)',
  'function token() view returns (address)',
  'function settled(bytes32 batchId) view returns (bool)',
  'event BatchSettled(bytes32 indexed batchId, address indexed payer, uint256 week, uint256 total, uint256 count)',
  'error AlreadySettled(bytes32 batchId)',
]);

export const ALLOWANCE_ABI = parseAbi([
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);

export const ROUTER_PAY_SIGNATURE = 'pay((address,uint256)[])';

/// v1 allowlists the check and the token transfer. v2 allowlists only the router.
export function sessionCalls(checker: Address, router?: Address) {
  if (router) return [{ to: router, signature: ROUTER_PAY_SIGNATURE }];
  return [
    { to: checker, signature: 'check(address)' },
    { to: USDC, signature: 'transfer(address,uint256)' },
  ];
}

type RouterArtifact = {
  deployedBytecode: {
    object: Hex;
    immutableReferences: Record<string, { start: number; length: number }[]>;
  };
};

/// The compiler's lower immutable id is `checker` and the higher one is `token`.
export function routerRuntimeBytecode(
  bytecode: string,
  references: Record<string, { start: number; length: number }[]>,
  checker: Address,
  token: Address,
) {
  const ids = Object.keys(references).sort((left, right) => Number(left) - Number(right));
  if (ids.length !== 2) throw new Error('The PinCheckRouter artifact must contain the checker and token immutables.');
  const values = [checker, token];
  let code = bytecode.toLowerCase();
  ids.forEach((id, index) => {
    for (const { start, length } of references[id]) {
      if (length !== 32) throw new Error('The PinCheckRouter artifact has an invalid immutable reference.');
      const offset = 2 + start * 2;
      const word = values[index].slice(2).toLowerCase().padStart(length * 2, '0');
      code = `${code.slice(0, offset)}${word}${code.slice(offset + length * 2)}`;
    }
  });
  return code;
}

export async function assertDeployedRouter(rpc: PublicClient, router: Address, checker: Address) {
  const [code, artifact] = await Promise.all([
    requireCode(rpc, router, 'PinCheckRouter'),
    readJson<RouterArtifact>(new URL('contracts/out/PinCheckRouter.sol/PinCheckRouter.json', ROOT)),
  ]);
  if (!artifact) throw new Error('Build PinCheckRouter first with forge build --root contracts.');
  const [boundChecker, boundToken] = await Promise.all([
    rpc.readContract({ address: router, abi: ROUTER_ABI, functionName: 'checker' }),
    rpc.readContract({ address: router, abi: ROUTER_ABI, functionName: 'token' }),
  ]);
  if (!isAddressEqual(boundChecker, checker) || !isAddressEqual(boundToken, USDC)) {
    throw new Error('PinCheckRouter token or checker does not match this deployment.');
  }
  const expected = routerRuntimeBytecode(
    artifact.deployedBytecode.object, artifact.deployedBytecode.immutableReferences, checker, USDC,
  );
  if (expected !== code.toLowerCase()) throw new Error('Deployed PinCheckRouter bytecode differs from the local build.');
}

export function buildRouterPay(router: Address, payouts: readonly Payout[], code?: string) {
  return [{
    to: router,
    data: tag(encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: 'pay',
      args: [payouts.map(({ to, amount }) => ({ to, amount }))],
    }), code),
  }];
}
