import { encodeFunctionData, parseAbi, type Address } from 'viem';
import { tag } from './attribution.ts';
import type { Payout } from './batch.ts';
import { USDC } from './config.ts';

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
