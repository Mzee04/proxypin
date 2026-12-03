import { formatUnits } from 'viem';

export function assertTinyDemo(count: number, total: bigint) {
  if (count !== 1 || total > 10_000n) throw new Error('Use one demo payment of at most 0.01 USDC.');
}

export function demoDetail(input: {
  before: bigint;
  after: bigint;
  recipientBefore: bigint;
  recipientAfter: bigint;
  valid: boolean;
  reverted: boolean;
  feeCap: bigint;
}) {
  const { before, after, recipientBefore, recipientAfter, valid, reverted, feeCap } = input;
  const recipientUnchanged = recipientBefore === recipientAfter;
  const drop = before - after;
  const fee = reverted && recipientUnchanged && drop >= 0n ? formatUnits(drop, 6) : undefined;
  return {
    walletBefore: formatUnits(before, 6),
    walletAfter: formatUnits(after, 6),
    recipientBefore: formatUnits(recipientBefore, 6),
    recipientAfter: formatUnits(recipientAfter, 6),
    recipientUnchanged,
    isValidKey: valid,
    ...(reverted ? {
      outcome: fee === undefined ? 'reverted on-chain' : `reverted on-chain, fee charged ${fee} USDC`,
      chargedUSDC: fee,
      feeLimitExceeded: fee !== undefined && drop > feeCap,
    } : {}),
  };
}
