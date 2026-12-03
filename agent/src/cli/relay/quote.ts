import { formatUnits, isAddressEqual } from 'viem';
import type { CallsQuote, SessionQuote } from '@altananetwork/sdk';
import { USDC } from '../../config.ts';
import { redact } from '../../report.ts';

export function quotePlan(quote: SessionQuote) {
  return {
    complete: quote.complete,
    lines: quote.lines.map(({ reason, ...line }) => ({ ...line, reason: reason ? redact(reason) : undefined })),
    balances: quote.balances.map(({ symbol, decimals, balance, needed, sufficient, address, chainId }) => ({
      payer: address, chainId, token: symbol, held: formatUnits(balance, decimals),
      needed: formatUnits(needed, decimals), sufficient,
    })),
  };
}

export function requireFunded(quote: SessionQuote) {
  if (!quote.complete) throw new Error('The relay could not price every session operation.');
  if (quote.balances.some(row => !row.sufficient)) throw new Error('Add the funds shown in the quote before continuing.');
}

export function feeAboveAdminCap(
  { fee, feeToken }: Pick<SessionQuote['lines'][number], 'fee' | 'feeToken'>,
  cap: bigint,
) {
  return fee !== undefined && isAddressEqual(feeToken, USDC) && fee > cap ? fee : undefined;
}

export function requireAdminFeeLimit(lines: SessionQuote['lines'], cap: bigint, identityQuote?: CallsQuote) {
  if (lines.some(line => feeAboveAdminCap(line, cap) !== undefined) ||
      (identityQuote && feeAboveAdminCap(identityQuote, cap) !== undefined)) {
    throw new Error('A quoted admin USDC fee exceeds ADMIN_FEE_CAP_USDC.');
  }
}

export function checkQuote(quote: CallsQuote, total: bigint, cap: bigint, feeCap: bigint, held: bigint) {
  if (quote.feeToken !== USDC || quote.fundedFromChainId !== undefined || quote.value !== 0n) {
    throw new Error('The quote requests unexpected funding.');
  }
  if (quote.fee > feeCap) throw new Error('The quoted USDC fee exceeds the local fee limit.');
  if (quote.fee + total > cap) throw new Error('Payments and the quoted fee exceed the session cap.');
  if (quote.feeTokenDeficit > 0n || held < total + quote.fee) {
    throw new Error('The wallet needs more USDC for these payments and the quoted fee.');
  }
}

export function aboveCap(lines: SessionQuote['lines'], cap: bigint) {
  return lines.map(line => feeAboveAdminCap(line, cap)).filter((fee): fee is bigint => fee !== undefined);
}
