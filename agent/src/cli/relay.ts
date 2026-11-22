import { readFile } from 'node:fs/promises';
import {
  agentIdentityFile, ALTANA_AGENT_TAG, buildErc8004RegisterCall, CELO, createClient, deserializeSession,
  encodeErc8004AgentUri, erc8004AgentCount, isAltanaError, serializeSession, signerFromPrivateKey,
  type CallsQuote, type ExecuteResult, type SessionLeg, type SessionQuote,
} from '@altananetwork/sdk';
import { formatUnits, isAddressEqual, parseAbi, parseEventLogs, type Address, type Hash } from 'viem';
import { attributionCode } from '../attribution.ts';
import { buildBatch, parsePayouts } from '../batch.ts';
import { address, CONTROLLER, env, IDENTITY, KEYSTORE, sessionSettings, TOKEN_ABI, USDC, USDT, verifyAltana } from '../config.ts';
import { guard } from '../guard.ts';
import { PINCHECK_ABI, preflight } from '../pins.ts';
import { json, redact, safeError } from '../report.ts';
import {
  identityPath, isValidKey, readJson, recordRun, savedSession, sessionPath, usdcBalance, writeJson,
} from '../state.ts';
import { checkerOwner, directContext, mismatchReady, type Rpc } from './direct.ts';
import { ADMIN_FIELD, privateKey, SESSION_FIELD } from './keys.ts';

async function relayContext() {
  const direct = await directContext();
  const { rpc, values } = direct;
  const code = attributionCode(values);
  const checker = address(values.PINCHECK_ADDRESS, 'PinCheck');
  await Promise.all([verifyAltana(rpc), checkerOwner(rpc, checker, direct.metadata.wallet)]);
  // The stock Celo entry also provisions Ethereum. Keep authorization on Celo.
  const network = { ...CELO, provisionAlso: [] };
  const identity = {
    name: 'ProxyPin Payroll Agent',
    description: 'Pays contractors in USDC on Celo from an Altana wallet. Every batch starts with an on-chain PinCheck of the token proxy.',
    endpoint: values.PROXYPIN_PUBLIC_URL || `https://github.com/${values.PROXYPIN_REPO_SLUG}`,
  };
  const endpoint = new URL(identity.endpoint);
  if (endpoint.protocol !== 'https:') throw new Error('Use an HTTPS ERC-8004 endpoint.');
  const client = createClient({ chains: [network], agentIdentity: identity });
  return { ...direct, checker, code, client, network, identity, wallet: { address: direct.metadata.wallet } };
}

type Context = Awaited<ReturnType<typeof relayContext>>;

function loadSigner(context: Context, field: typeof ADMIN_FIELD | typeof SESSION_FIELD) {
  const signer = signerFromPrivateKey(privateKey(env({ secrets: true })[field], field));
  const expected = field === ADMIN_FIELD ? context.metadata.wallet : context.metadata.sessionAddress;
  if (signer.address !== expected) throw new Error(`${field} does not match the saved public address.`);
  return signer;
}

function quotePlan(quote: SessionQuote) {
  return {
    complete: quote.complete,
    lines: quote.lines.map(({ reason, ...line }) => ({ ...line, reason: reason ? redact(reason) : undefined })),
    balances: quote.balances.map(({ symbol, decimals, balance, needed, sufficient, address, chainId }) => ({
      payer: address, chainId, token: symbol, held: formatUnits(balance, decimals),
      needed: formatUnits(needed, decimals), sufficient,
    })),
  };
}

function requireFunded(quote: SessionQuote) {
  if (!quote.complete) throw new Error('The relay could not price every session operation.');
  if (quote.balances.some(row => !row.sufficient)) throw new Error('Add the funds shown in the quote before continuing.');
}

async function recordLegs(rpc: Rpc, kind: string, legs: SessionLeg[], primaryHash?: `0x${string}`) {
  for (const leg of legs) {
    if (leg.rootRegistration) await recordRun(rpc, {
      kind: `${kind}:root`, status: leg.rootRegistration.status, transactionHash: leg.rootRegistration.transactionHash,
      detail: leg.rootRegistration.reason ? redact(leg.rootRegistration.reason) : undefined,
    });
    await recordRun(rpc, { kind: leg.transactionHash === primaryHash && primaryHash ? kind : `${kind}:${leg.kind}`,
      status: leg.status, transactionHash: leg.transactionHash,
      detail: leg.reason ? redact(leg.reason) : undefined });
  }
}

// createWallet signs an EIP-7702 authorization and registers it with the relay.
// The authorization is counterfactual. The first account action pays on-chain gas.
export async function prepareSession() {
  const context = await relayContext();
  const { chainId, values, client, wallet } = context;
  await guard(chainId, values, () => console.log(json({
    chainId, from: wallet.address, calls: [],
    relay: CELO.relayUrl, action: 'Prepare and sign the Celo EIP-7702 authorization',
    estimatedOnChainGas: '0', CELO: '0', USDC: '0',
  })));
  const prepared = await client.createWallet({ signer: loadSigner(context, ADMIN_FIELD) });
  if (prepared.address !== wallet.address) throw new Error('The relay prepared a different wallet address.');
  console.log(`Altana wallet prepared on Celo at ${wallet.address}`);
}

export async function grantSession(write: boolean) {
  const context = await relayContext();
  const { rpc, chainId, values, client, wallet, checker, network, identity } = context;
  const existing = await readJson<Awaited<ReturnType<typeof savedSession>>>(sessionPath);
  if (existing && await isValidKey(rpc, existing)) throw new Error('Revoke the active saved session before granting another.');
  await preflight(rpc, checker);
  const { weeklyCap, feeCap, hours } = sessionSettings(values);
  const signer = loadSigner(context, ADMIN_FIELD);
  const sessionSigner = loadSigner(context, SESSION_FIELD);
  const expiry = Math.floor(Date.now() / 1000) + hours * 3600;
  const options = {
    chainId, wallet, signer, sessionSigner, expiry, feeToken: USDC, feeSpendLimit: feeCap,
    permissions: {
      calls: [{ to: checker, signature: 'check(address)' }, { to: USDC, signature: 'transfer(address,uint256)' }],
      spend: [{ token: USDC, limit: weeklyCap, period: 'week' as const }],
    },
  };
  const [quote, activeKeys, agentCount] = await Promise.all([
    client.quoteGrantSession(options),
    rpc.readContract({
      address: KEYSTORE, abi: parseAbi(['function getKeys(address) view returns (bytes32[])']),
      functionName: 'getKeys', args: [wallet.address],
    }),
    erc8004AgentCount(network, wallet.address),
  ]);
  const firstIdentity = agentCount === 0n;
  const registryArgs = (keyAddress: Address, expiry: number) => ({
    keyId: 'derived from public key', validator: '0x0000000000000000000000000000000000000000',
    validatorData: '0x', publicKeyAddress: keyAddress, expiry,
  });
  const agentUri = encodeErc8004AgentUri(agentIdentityFile(network, wallet.address, identity));
  const identityQuote = firstIdentity && quote.complete ? await client.quoteExecute({
    wallet, signer, calls: [buildErc8004RegisterCall(chainId, agentUri, [ALTANA_AGENT_TAG])], feeToken: USDC,
  }).then(quote => ({ quote }), error => ({ error: safeError(error) })) : undefined;
  const show = () => console.log(json({
    chainId, from: wallet.address, sessionAddress: sessionSigner.address, expiry,
    calls: [
      ...(activeKeys.length === 0 ? [
        { to: CONTROLLER, function: 'initialRegisterKey', args: registryArgs(wallet.address, 0) },
      ] : []),
      { to: CONTROLLER, function: 'registerKey', args: registryArgs(sessionSigner.address, expiry) },
      { to: wallet.address, function: 'Altana account session authorization',
        args: { sessionAddress: sessionSigner.address, expiry, permissions: options.permissions } },
      ...(firstIdentity ? [{ to: IDENTITY, function: 'register(string,(string,bytes)[])',
        args: [agentUri, [ALTANA_AGENT_TAG]] }] : []),
    ],
    quote: quotePlan(quote), identityQuote,
    weeklyUSDC: formatUnits(weeklyCap, 6), localFeeQuoteLimitUSDC: formatUnits(feeCap, 6),
    note: 'Altana builds registry and account calldata internally. The weekly USDC cap covers payments and fees.',
  }));
  if (!write) {
    show();
    return;
  }
  show();
  requireFunded(quote);
  if (firstIdentity && (!identityQuote || 'error' in identityQuote || identityQuote.quote.feeTokenDeficit > 0n)) {
    throw new Error('The relay did not provide a funded ERC-8004 registration quote.');
  }
  if (identityQuote && 'quote' in identityQuote) {
    const main = quote.balances.find(balance => balance.token === USDC && balance.chainId === chainId);
    const held = main?.balance ?? await usdcBalance(rpc, wallet.address);
    if (held < (main?.needed ?? 0n) + identityQuote.quote.fee) {
      throw new Error('Add USDC to cover the combined grant and ERC-8004 quotes.');
    }
  }
  await guard(chainId, values, () => undefined);
  const result = await client.grantSession(options);
  if (result.status === 'granted' || result.legs.some(leg => leg.kind === 'account' && leg.status === 'CONFIRMED')) {
    await writeJson(sessionPath, serializeSession(result));
  }
  for (const agent of result.agentIdentities ?? []) {
    if (agent.status === 'registered') {
      await writeJson(identityPath, { agentId: agent.agentId, transactionHash: agent.transactionHash });
      await recordRun(rpc, { kind: 'erc8004', status: agent.status, transactionHash: agent.transactionHash,
        detail: { agentId: agent.agentId } });
    } else {
      console.log(json({ kind: 'erc8004', status: agent.status, reason: redact(agent.reason) }));
    }
  }
  await recordLegs(rpc, 'session:grant', result.legs, result.transactionHash);
  console.log(json({ status: result.status, permissions: result.permissions }));
  if (result.status !== 'granted') throw new Error('Session grant did not fully confirm.');
}

export async function revokeSession() {
  const context = await relayContext();
  const { rpc, chainId, values, client, wallet } = context;
  const session = await savedSession();
  if (session.walletAddress !== wallet.address) throw new Error('Saved session belongs to another wallet.');
  const options = { chainId, wallet, signer: loadSigner(context, ADMIN_FIELD), session: session.publicKey, feeToken: USDC };
  const quote = await client.quoteRevokeSession(options);
  await guard(chainId, values, () => {
    console.log(json({
      chainId, from: wallet.address,
      calls: [
        { to: wallet.address, function: 'Altana account session revocation', args: [context.metadata.sessionAddress] },
        { to: KEYSTORE, function: 'revokeKey(address,bytes32)',
          args: [wallet.address, { keyIdFromPublicKeyAddress: context.metadata.sessionAddress }] },
      ],
      quote: quotePlan(quote), payoutUSDC: '0',
    }));
    requireFunded(quote);
  });
  try {
    const result = await client.revokeSession(options);
    await recordLegs(rpc, 'session:revoke', result.legs, result.transactionHash);
    if (result.status !== 'revoked' || await isValidKey(rpc, session)) {
      throw new Error('The session revocation was not fully confirmed.');
    }
    console.log('KeyStore isValidKey = false');
  } catch (error) {
    const legs = (error as { legs?: SessionLeg[] }).legs;
    if (Array.isArray(legs)) await recordLegs(rpc, 'session:revoke', legs);
    throw error;
  }
}

function refusedBeforeInclusion(result: ExecuteResult) {
  return result.status === 'FAILED' && !result.transactionHash &&
    result.statusCode !== undefined && result.statusCode >= 300 && result.statusCode < 500;
}

function refusalStatus(error: unknown) {
  if (!(error instanceof Error)) return undefined;
  const status = error.message.match(/FAILED \((?:status code) ([34]\d\d)\) with no receipt on any chain/);
  return status ? Number(status[1]) : undefined;
}

function permissionRefusal(error: unknown) {
  return isAltanaError(error) && ['call_not_permitted', 'spend_limit_exceeded'].includes(error.code);
}

function expectedQuoteRejection(error: unknown) {
  const text = safeError(error);
  return /revert|simulation|keynot|keydoesnotexist|invalid key|not authori[sz]ed|not found in the account|not permitted/i.test(text) ||
    permissionRefusal(error);
}

function checkQuote(quote: CallsQuote, total: bigint, cap: bigint, feeCap: bigint, held: bigint) {
  if (quote.feeToken !== USDC || quote.fundedFromChainId !== undefined || quote.value !== 0n) {
    throw new Error('The quote requests unexpected funding.');
  }
  if (quote.fee > feeCap) throw new Error('The quoted USDC fee exceeds the local fee limit.');
  if (quote.fee + total > cap) throw new Error('Payments and the quoted fee exceed the session cap.');
  if (quote.feeTokenDeficit > 0n || held < total + quote.fee) {
    throw new Error('The wallet needs more USDC for these payments and the quoted fee.');
  }
}

export async function pay(mode: 'plan' | 'run' | 'mismatch' | 'revoked', path: string) {
  if (!path) throw new Error('Pass a payout CSV path.');
  const context = await relayContext();
  const { rpc, values, client, checker, wallet, chainId, code } = context;
  const stored = await savedSession();
  if (stored.walletAddress !== wallet.address) throw new Error('Saved session belongs to another wallet.');
  const valid = await isValidKey(rpc, stored);
  if (valid === (mode === 'revoked')) throw new Error(mode === 'revoked' ?
    'The session key is still valid. Revoke it before testing.' : 'The KeyStore session key is invalid.');
  const storedCap = stored.permissions.spend?.find(cap => cap.token === USDC && cap.period === 'week');
  if (!storedCap) throw new Error('The saved session has no weekly USDC cap.');
  const config = sessionSettings(values);
  const cap = BigInt(storedCap.limit) < config.weeklyCap ? BigInt(storedCap.limit) : config.weeklyCap;
  const { payouts, total } = parsePayouts(await readFile(path, 'utf8'), cap, wallet.address);
  if (stored.expiry <= Date.now() / 1000) throw new Error('The saved session has expired.');
  const demo = mode === 'mismatch' || mode === 'revoked';
  if (demo && (payouts.length !== 1 || total > 10_000n)) {
    throw new Error('Use one demo payment of at most 0.01 USDC.');
  }
  await preflight(rpc, checker);
  const pinToken = mode === 'mismatch' ? USDT : USDC;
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
  const before = await usdcBalance(rpc, wallet.address);
  const recipientBefore = demo ? await usdcBalance(rpc, payouts[0].to) : undefined;
  const afterDemo = async () => {
    const [after, recipientAfter] = await Promise.all([usdcBalance(rpc, wallet.address), usdcBalance(rpc, payouts[0].to)]);
    return { walletBefore: formatUnits(before, 6), walletAfter: formatUnits(after, 6),
      recipientBefore: formatUnits(recipientBefore!, 6), recipientAfter: formatUnits(recipientAfter, 6),
      balancesUnchanged: before === after && recipientBefore === recipientAfter, isValidKey: await isValidKey(rpc, stored) };
  };

  for (const includeSuffix of [true, false]) {
    const calls = buildBatch(checker, payouts, includeSuffix ? code : undefined, pinToken);
    const options = { chainId, session, calls, feeToken: USDC };
    const plan = {
      chainId, from: wallet.address, taggedInnerCalls: includeSuffix,
      calls: [
        { to: checker, function: 'check(address)', args: [pinToken] },
        ...payouts.map(({ to, amount }) => ({ to: USDC, function: 'transfer(address,uint256)', args: [to, amount] })),
      ],
      payoutUSDC: formatUnits(total, 6), heldUSDC: formatUnits(before, 6),
    };
    let quote: CallsQuote;
    try {
      quote = await client.quoteExecute(options);
    } catch (error) {
      if (demo && expectedQuoteRejection(error)) {
        console.log(json({ ...plan, relayQuote: 'refused', reason: safeError(error) }));
        const detail = { ...(await afterDemo()), reason: safeError(error), phase: 'quote' };
        await recordRun(rpc, { kind, status: 'REJECTED_BEFORE_SUBMISSION', detail });
        if (!detail.balancesUnchanged) throw new Error('USDC balances changed during the demo.');
        return;
      }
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
    if (mode !== 'revoked') await preflight(rpc, checker);
    if (mode === 'mismatch') await mismatchReady(rpc, checker);
    let result: ExecuteResult;
    try {
      result = await client.execute(options);
    } catch (error) {
      const statusCode = refusalStatus(error);
      const evidence = demo ? await afterDemo() : undefined;
      await recordRun(rpc, { kind, status: statusCode ? 'REJECTED_BEFORE_INCLUSION' : 'SUBMISSION_UNKNOWN',
        statusCode, detail: { taggedInnerCalls: includeSuffix, reason: safeError(error), ...evidence } });
      if (demo && statusCode) {
        if (!evidence?.balancesUnchanged) throw new Error('USDC balances changed during the demo.');
        return;
      }
      if (!demo && includeSuffix && statusCode) {
        console.warn('Tagged inner calls were rejected before inclusion. A fresh quote and approval are required to try without tags.');
        continue;
      }
      throw error;
    }
    const evidence = demo ? await afterDemo() : undefined;
    const settlement = result.status === 'CONFIRMED' && result.transactionHash && !demo
      ? await paymentReceipt(rpc, result.transactionHash, checker, wallet.address, payouts)
        .catch(error => ({ error: safeError(error) }))
      : undefined;
    await recordRun(rpc, { kind, status: result.status, transactionHash: result.transactionHash,
      statusCode: result.statusCode, detail: { taggedInnerCalls: includeSuffix, ...evidence, settlement } });
    if (!demo && result.status === 'CONFIRMED' && (!settlement || 'error' in settlement)) {
      throw new Error('The relay reported confirmation. Check the saved run to verify settlement before any retry.');
    }
    if (demo && (result.status === 'CONFIRMED' || !evidence?.balancesUnchanged)) {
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
  payouts: ReturnType<typeof parsePayouts>['payouts'],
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
