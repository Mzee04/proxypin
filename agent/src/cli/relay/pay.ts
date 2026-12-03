import { readFile } from 'node:fs/promises';
import { deserializeSession, type CallsQuote, type ExecuteResult } from '@altananetwork/sdk';
import { formatUnits, isAddressEqual, parseEventLogs, type Address, type Hash } from 'viem';
import { buildBatch, parsePayouts, type Payout } from '../../batch.ts';
import { sessionSettings, TOKEN_ABI, USDC, USDT } from '../../config.ts';
import { expectedQuoteRejection, permissionRefusal, pinErrorName, refusalStatus } from '../../errors.ts';
import { guard } from '../../guard.ts';
import { pinBinding, routerBatchId, samePin, unixWeek, type BatchRecord } from '../../ledger.ts';
import { PINCHECK_ABI, preflight } from '../../pins.ts';
import { json, safeError } from '../../report.ts';
import { ALLOWANCE_ABI, buildRouterPay, ROUTER_ABI } from '../../router.ts';
import {
  finishBatch, isValidKey, prepareBatch, recordRun, revokeInProgress, savedSession, submitPayment, usdcBalance,
} from '../../state.ts';
import { mismatchReady, type Rpc } from '../direct.ts';
import { SESSION_FIELD } from '../keys.ts';
import { loadSigner, relayContext } from './context.ts';
import { assertTinyDemo, demoDetail } from './demo.ts';
import { checkQuote } from './quote.ts';

const FEE_LIMIT_EXCEEDED = 'Relay charged more than the local fee limit. Stop and run npm run session:revoke.';

function refusedBeforeInclusion(result: ExecuteResult) {
  return result.status === 'FAILED' && !result.transactionHash &&
    result.statusCode !== undefined && result.statusCode >= 300 && result.statusCode < 500;
}

async function revertedOnChain(rpc: Rpc, result: ExecuteResult) {
  if (result.status !== 'FAILED') return false;
  // SDK 1.1.0 can report an on-chain revert without returning its receipt hash.
  if (result.statusCode !== undefined) return result.statusCode >= 500 && result.statusCode < 600;
  if (!result.transactionHash) return false;
  return rpc.getTransactionReceipt({ hash: result.transactionHash })
    .then(receipt => receipt.status === 'reverted', () => false);
}

function batchStatusFor(result: ExecuteResult, reverted: boolean, demo: boolean) {
  if (result.status === 'CONFIRMED') return 'CONFIRMED';
  if (refusedBeforeInclusion(result)) return 'REJECTED_BEFORE_INCLUSION';
  if (reverted || (demo && result.status === 'FAILED')) return 'REVERTED';
  return 'SUBMISSION_UNKNOWN';
}

export async function pay(mode: 'plan' | 'run' | 'mismatch' | 'revoked', path: string) {
  if (!path) throw new Error('Pass a payout CSV path.');
  if (await revokeInProgress()) throw new Error('Emergency revoke is in progress. Payment is paused.');
  const context = await relayContext();
  const { rpc, values, client, checker, router, wallet, chainId, code } = context;
  const stored = await savedSession();
  if (stored.walletAddress !== wallet.address) throw new Error('Saved session belongs to another wallet.');
  const valid = await isValidKey(rpc, stored);
  if (valid === (mode === 'revoked')) throw new Error(mode === 'revoked' ?
    'The session key is still valid. Revoke it before testing.' : 'The KeyStore session key is invalid.');
  const storedCap = stored.permissions.spend?.find(cap => cap.token === USDC && cap.period === 'week');
  if (!storedCap) throw new Error('The saved session has no weekly USDC cap.');
  const config = sessionSettings(values);
  const cap = BigInt(storedCap.limit) < config.weeklyCap ? BigInt(storedCap.limit) : config.weeklyCap;
  const { payouts, total } = parsePayouts(await readFile(path, 'utf8'), cap, wallet.address, [checker, ...(router ? [router] : [])]);
  if (stored.expiry <= Date.now() / 1000) throw new Error('The saved session has expired.');
  const demo = mode === 'mismatch' || mode === 'revoked';
  if (router && mode === 'mismatch') throw new Error('The strict router checks its bound USDC pin. The USD₮ mismatch demo uses the v1 batch.');
  if (demo) assertTinyDemo(payouts.length, total);
  const opened = await preflight(rpc, checker);
  let bound = pinBinding(opened);
  const pinToken = mode === 'mismatch' ? USDT : USDC;
  const batchId = routerBatchId(BigInt(chainId), wallet.address, pinToken, unixWeek(opened.timestamp), payouts);
  if (mode === 'mismatch') {
    await mismatchReady(rpc, checker);
    try {
      await rpc.simulateContract({ address: checker, abi: PINCHECK_ABI, functionName: 'check', args: [USDT],
        account: wallet.address });
      throw new Error('The demo pin unexpectedly passed.');
    } catch (error) {
      if (!safeError(error).includes('ProxyCodehashMismatch')) throw error;
    }
  }
  const session = deserializeSession(stored, loadSigner(context, SESSION_FIELD));
  const kind = mode === 'mismatch' ? 'demo:mismatch' : mode === 'revoked' ? 'agent:try-after-revoke' : 'pay:run';
  let before = await usdcBalance(rpc, wallet.address);
  let recipientBefore = demo ? await usdcBalance(rpc, payouts[0].to) : undefined;
  const afterDemo = async (reverted = false) => {
    const [after, recipientAfter] = await Promise.all([
      usdcBalance(rpc, wallet.address), usdcBalance(rpc, payouts[0].to),
    ]);
    return demoDetail({
      before, after, recipientBefore: recipientBefore!, recipientAfter,
      valid: await isValidKey(rpc, stored), reverted, feeCap: config.feeCap,
    });
  };
  const recordDemoQuoteRefusal = async (error: unknown, phase: string, plan: object) => {
    const pinError = pinErrorName(error);
    const reason = pinError ? `PinCheck reverted with ${pinError}. ${safeError(error)}` : safeError(error);
    console.log(json({ ...plan, relayQuote: 'refused', reason, phase }));
    const detail = { ...(await afterDemo()), reason, phase, batchId, pin: bound };
    await recordRun(rpc, { kind, status: 'REJECTED_BEFORE_SUBMISSION', detail });
    if (!detail.recipientUnchanged) throw new Error('Recipient USDC balance changed during the demo.');
  };
  const remember = async (status: string, transactionHash?: Hash) => {
    await finishBatch(batchId, status, transactionHash).catch(error => {
      console.warn(`WARNING: Could not update batch ${batchId}. ${safeError(error)}`);
    });
  };

  for (const includeSuffix of [true, false]) {
    const calls = router
      ? buildRouterPay(router, payouts, includeSuffix ? code : undefined)
      : buildBatch(checker, payouts, includeSuffix ? code : undefined, pinToken);
    const options = { chainId, session, calls, feeToken: USDC };
    const plan = {
      chainId, from: wallet.address, taggedInnerCalls: includeSuffix, enforcement: router ? 'v2-strict-router' : 'v1-atomic-batch',
      batchId, pin: bound,
      calls: router ? [{
        to: router, function: 'pay((address,uint256)[])',
        args: payouts.map(({ to, amount }) => [to, amount]),
        enforces: { check: checker, token: pinToken },
      }] : [
        { to: checker, function: 'check(address)', args: [pinToken] },
        ...payouts.map(({ to, amount }) => ({ to: USDC, function: 'transfer(address,uint256)', args: [to, amount] })),
      ],
      payoutUSDC: formatUnits(total, 6), heldUSDC: formatUnits(before, 6),
    };
    let quote: CallsQuote;
    try {
      quote = await client.quoteExecute(options);
    } catch (error) {
      if (demo && expectedQuoteRejection(error)) return recordDemoQuoteRefusal(error, 'quote', plan);
      if (!demo && includeSuffix && permissionRefusal(error)) {
        console.warn('Tagged inner calls were rejected during quoting. Trying a quote without inner tags.');
        continue;
      }
      throw error;
    }
    const show = () => {
      console.log(json({ ...plan, relayQuote: quote, feeUSDC: formatUnits(quote.fee, 6) }));
      checkQuote(quote, total, cap, config.feeCap, before);
    };
    if (mode === 'plan') {
      show();
      return;
    }
    await guard(chainId, values, show);
    if (mode !== 'revoked') {
      const again = pinBinding(await preflight(rpc, checker));
      if (!samePin(bound, again) || bound.week !== again.week) {
        throw new Error('The pin or payout week changed after the quote. Payment stopped.');
      }
      bound = again;
    }
    if (mode === 'mismatch') await mismatchReady(rpc, checker);
    [before, recipientBefore] = await Promise.all([
      usdcBalance(rpc, wallet.address),
      demo ? usdcBalance(rpc, payouts[0].to) : undefined,
    ]);
    let freshQuote: CallsQuote;
    try {
      freshQuote = await client.quoteExecute(options);
    } catch (error) {
      if (demo && expectedQuoteRejection(error)) return recordDemoQuoteRefusal(error, 'fresh-quote', plan);
      if (!demo && includeSuffix && permissionRefusal(error)) {
        console.warn('Tagged inner calls were rejected during the fresh quote. A new plan requires approval.');
        continue;
      }
      throw error;
    }
    checkQuote(freshQuote, total, cap, config.feeCap, before);
    if (router) {
      const [onchain, allowance] = await Promise.all([
        rpc.readContract({
          address: router, abi: ROUTER_ABI, functionName: 'preview',
          args: [wallet.address, payouts.map(({ to, amount }) => ({ to, amount }))],
        }),
        rpc.readContract({
          address: router, abi: ALLOWANCE_ABI, functionName: 'allowance', args: [wallet.address, router],
        }),
      ]);
      if (onchain !== batchId) throw new Error('Router batch id does not match the local payout hash. Quote again.');
      if (allowance < total) throw new Error('Approve PinCheckRouter for at least this payout before running it.');
    }
    const intent: BatchRecord = {
      batchId, status: 'INTENT', wallet: wallet.address, pinToken, week: bound.week,
      payouts: payouts.map(({ to, amount }) => ({ to, amount: amount.toString() })),
      total: total.toString(), pin: bound, updatedAt: new Date().toISOString(),
    };
    await prepareBatch(intent);
    if (await revokeInProgress()) throw new Error('Emergency revoke is in progress. Payment is paused.');
    let result: ExecuteResult;
    try {
      result = await submitPayment(() => client.execute(options));
    } catch (error) {
      const statusCode = refusalStatus(error);
      await remember(statusCode ? 'REJECTED_BEFORE_INCLUSION' : 'SUBMISSION_UNKNOWN');
      const evidence = demo ? await afterDemo() : undefined;
      await recordRun(rpc, { kind, status: statusCode ? 'REJECTED_BEFORE_INCLUSION' : 'SUBMISSION_UNKNOWN',
        statusCode, detail: { batchId, pin: bound, taggedInnerCalls: includeSuffix, reason: safeError(error), ...evidence } });
      if (demo && statusCode) {
        if (!evidence?.recipientUnchanged) throw new Error('Recipient USDC balance changed during the demo.');
        return;
      }
      if (!demo && includeSuffix && statusCode) {
        console.warn('Tagged inner calls were rejected before inclusion. A fresh quote and approval are required to try without tags.');
        continue;
      }
      throw error;
    }
    const relayReverted = result.status === 'FAILED' ? await revertedOnChain(rpc, result) : false;
    const receiptReverted = result.status === 'FAILED' && result.transactionHash
      ? await rpc.getTransactionReceipt({ hash: result.transactionHash }).then(receipt => receipt.status === 'reverted', () => false)
      : false;
    const evidence = demo ? await afterDemo(relayReverted) : undefined;
    const settlement = result.status === 'CONFIRMED' && result.transactionHash && !demo
      ? await paymentReceipt(rpc, result.transactionHash, checker, wallet.address, payouts)
        .catch(error => ({ error: safeError(error) }))
      : undefined;
    const feeAudit = mode === 'run' && result.status === 'CONFIRMED'
      ? await usdcBalance(rpc, wallet.address).then(after => {
        const charged = before - after - total;
        return { walletBefore: formatUnits(before, 6), walletAfter: formatUnits(after, 6),
          chargedUSDC: formatUnits(charged, 6), feeLimitExceeded: charged > config.feeCap };
      }, error => ({ feeAuditError: safeError(error) }))
      : undefined;
    await remember(batchStatusFor(result, receiptReverted, demo), result.transactionHash);
    await recordRun(rpc, { kind, status: result.status, transactionHash: result.transactionHash,
      statusCode: result.statusCode, detail: { batchId, pin: bound, taggedInnerCalls: includeSuffix, ...evidence, settlement, ...feeAudit } });
    if (evidence?.feeLimitExceeded || (feeAudit && 'feeLimitExceeded' in feeAudit && feeAudit.feeLimitExceeded)) {
      throw new Error(FEE_LIMIT_EXCEEDED);
    }
    if (feeAudit && 'feeAuditError' in feeAudit) {
      throw new Error('Could not check the USDC fee after confirmation. Review the saved run before any retry.');
    }
    if (!demo && result.status === 'CONFIRMED' && (!settlement || 'error' in settlement)) {
      throw new Error('The relay reported confirmation. Check the saved run to verify settlement before any retry.');
    }
    if (demo && (result.status === 'CONFIRMED' || !evidence?.recipientUnchanged)) {
      throw new Error('Unexpected demo result. Inspect the receipt and balances.');
    }
    if (!demo && includeSuffix && refusedBeforeInclusion(result)) {
      console.warn('Tagged inner calls were rejected before inclusion. A fresh quote and approval are required to try without tags.');
      continue;
    }
    if (result.status !== 'CONFIRMED' && !(demo && result.status === 'FAILED')) {
      throw new Error(`Payment status is ${result.status}. Inspect the receipt before any retry.`);
    }
    return;
  }
}

async function paymentReceipt(
  rpc: Rpc,
  hash: Hash,
  checker: Address,
  wallet: Address,
  payouts: readonly Payout[],
) {
  const receipt = await rpc.getTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The chain receipt reports a revert.');
  const checks = parseEventLogs({ abi: PINCHECK_ABI, eventName: 'PinChecked', logs: receipt.logs });
  const check = checks.find(log => isAddressEqual(log.address, checker) && isAddressEqual(log.args.token, USDC));
  if (!check) throw new Error('The receipt has no matching PinChecked event.');
  const transfers = parseEventLogs({ abi: TOKEN_ABI, eventName: 'Transfer', logs: receipt.logs });
  let previous = check.logIndex;
  for (const { to, amount } of payouts) {
    const transfer = transfers.find(log => log.logIndex > previous && isAddressEqual(log.address, USDC) &&
      isAddressEqual(log.args.from, wallet) && isAddressEqual(log.args.to, to) && log.args.value === amount);
    if (!transfer) throw new Error('The receipt is missing an expected USDC transfer after PinChecked.');
    previous = transfer.logIndex;
  }
  return { blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed, paymentTransfers: payouts.length };
}
