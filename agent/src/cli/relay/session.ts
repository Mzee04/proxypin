import {
  agentIdentityFile, ALTANA_AGENT_TAG, buildErc8004RegisterCall, CELO, encodeErc8004AgentUri, erc8004AgentCount,
  serializeSession, type SessionLeg,
} from '@altananetwork/sdk';
import { formatEther, formatUnits, parseAbi } from 'viem';
import { adminFeeCap, CONTROLLER, IDENTITY, KEYSTORE, sessionSettings, USDC } from '../../config.ts';
import { guard, terminalPrompt } from '../../guard.ts';
import { preflight } from '../../pins.ts';
import { json, redact, safeError } from '../../report.ts';
import { sessionCalls } from '../../router.ts';
import {
  identityPath, isValidKey, readJson, recordRun, revokeTarget, revokeTargetPath, savedSession, sessionPath,
  usdcBalance, writeJson,
} from '../../state.ts';
import { loadSigner, relayContext, revokeRelayContext, type Context } from './context.ts';
import { aboveCap, quotePlan, requireAdminFeeLimit, requireFunded } from './quote.ts';
import { ADMIN_FIELD, SESSION_FIELD } from '../keys.ts';
import type { Rpc } from '../direct.ts';

async function recordLegs(rpc: Rpc, run: {
  kind: string; status: string; transactionHash?: `0x${string}`; detail: object;
}, legs: SessionLeg[]) {
  const { kind, transactionHash, detail } = run;
  if (!legs.length || (transactionHash && !legs.some(leg => leg.transactionHash === transactionHash))) {
    await recordRun(rpc, run);
  }
  for (const leg of legs) {
    if (leg.rootRegistration) await recordRun(rpc, {
      kind: `${kind}:root`, status: leg.rootRegistration.status, transactionHash: leg.rootRegistration.transactionHash,
      detail: { ...detail, reason: leg.rootRegistration.reason ? redact(leg.rootRegistration.reason) : undefined },
    });
    await recordRun(rpc, { kind: leg.transactionHash === transactionHash && transactionHash ? kind : `${kind}:${leg.kind}`,
      status: leg.status, transactionHash: leg.transactionHash,
      detail: { ...detail, reason: leg.reason ? redact(leg.reason) : undefined } });
  }
}

async function adminAction<T>(
  context: { rpc: Rpc; wallet: { address: Context['wallet']['address'] } },
  kind: string,
  cap: bigint,
  action: () => Promise<T>,
) {
  const { rpc, wallet } = context;
  const readBalances = () => Promise.all([usdcBalance(rpc, wallet.address), rpc.getBalance({ address: wallet.address })]);
  const [beforeUSDC, beforeCELO] = await readBalances();
  const before = { USDC: formatUnits(beforeUSDC, 6), CELO: formatEther(beforeCELO) };
  const audit = async () => {
    const balances = await readBalances().catch(error => {
      console.warn(`WARNING: Could not check wallet balances after ${kind}. Review the wallet before another admin action.`);
      return { error: safeError(error) };
    });
    if ('error' in balances) return { walletBefore: before, feeAuditError: balances.error };
    const [afterUSDC, afterCELO] = balances;
    const drop = beforeUSDC - afterUSDC;
    if (drop > cap) {
      console.warn(`WARNING: The wallet lost ${formatUnits(drop, 6)} USDC during ${kind}, above ADMIN_FEE_CAP_USDC. Review the run before another admin action.`);
    }
    return {
      walletBefore: before,
      walletAfter: { USDC: formatUnits(afterUSDC, 6), CELO: formatEther(afterCELO) },
      usdcDrop: formatUnits(drop, 6),
      adminFeeLimitUSDC: formatUnits(cap, 6),
      feeLimitExceeded: drop > cap,
    };
  };
  const result = await action().catch(async error => {
    const legs = (error as { legs?: SessionLeg[] } | null)?.legs;
    await recordLegs(rpc, { kind, status: 'SUBMISSION_UNKNOWN', detail: { ...await audit(), error: safeError(error) } },
      Array.isArray(legs) ? legs : []);
    throw error;
  });
  return { result, detail: await audit() };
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
  const { rpc, chainId, values, client, wallet, checker, router, network, identity } = context;
  const existing = await readJson<Awaited<ReturnType<typeof savedSession>>>(sessionPath);
  if (existing && await isValidKey(rpc, existing)) throw new Error('Revoke the active saved session before granting another.');
  await preflight(rpc, checker);
  const { weeklyCap, feeCap, hours } = sessionSettings(values);
  const adminCap = adminFeeCap(values);
  const signer = loadSigner(context, ADMIN_FIELD);
  const sessionSigner = loadSigner(context, SESSION_FIELD);
  if (signer.address === sessionSigner.address) throw new Error('Admin and session keys must be different.');
  const expiry = Math.floor(Date.now() / 1000) + hours * 3600;
  const permissions = {
    calls: sessionCalls(checker, router),
    spend: [{ token: USDC, limit: weeklyCap, period: 'week' as const }],
  };
  const options = {
    chainId, wallet, signer, sessionSigner, expiry, feeToken: USDC, feeSpendLimit: feeCap, permissions,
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
  const registryArgs = (keyAddress: typeof wallet.address, keyExpiry: number) => ({
    keyId: 'derived from public key', validator: '0x0000000000000000000000000000000000000000',
    validatorData: '0x', publicKeyAddress: keyAddress, expiry: keyExpiry,
  });
  const agentUri = encodeErc8004AgentUri(agentIdentityFile(network, wallet.address, identity));
  const identityQuote = firstIdentity && quote.complete ? await client.quoteExecute({
    wallet, signer, calls: [buildErc8004RegisterCall(chainId, agentUri, [ALTANA_AGENT_TAG])], feeToken: USDC,
  }).then(quoted => ({ quote: quoted }), error => ({ error: safeError(error) })) : undefined;
  const show = () => console.log(json({
    chainId, from: wallet.address, sessionAddress: sessionSigner.address, expiry,
    enforcement: router ? 'v2-strict-router' : 'v1-atomic-batch',
    calls: [
      ...(activeKeys.length === 0 ? [
        { to: CONTROLLER, function: 'initialRegisterKey', args: registryArgs(wallet.address, 0) },
      ] : []),
      { to: CONTROLLER, function: 'registerKey', args: registryArgs(sessionSigner.address, expiry) },
      { to: wallet.address, function: 'Altana account session authorization',
        args: { sessionAddress: sessionSigner.address, expiry, permissions } },
      ...(firstIdentity ? [{ to: IDENTITY, function: 'register(string,(string,bytes)[])',
        args: [agentUri, [ALTANA_AGENT_TAG]] }] : []),
    ],
    quote: quotePlan(quote), identityQuote,
    weeklyUSDC: formatUnits(weeklyCap, 6), localFeeQuoteLimitUSDC: formatUnits(feeCap, 6),
    adminFeeQuoteLimitUSDC: formatUnits(adminCap, 6),
    note: router
      ? 'The session can call only PinCheckRouter.pay. Altana builds registry and account calldata internally.'
      : 'Altana builds registry and account calldata internally. The weekly USDC cap covers payments and fees.',
  }));
  show();
  requireAdminFeeLimit(quote.lines, adminCap, identityQuote && 'quote' in identityQuote ? identityQuote.quote : undefined);
  if (!write) return;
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
  const kind = 'session:grant';
  const { result, detail } = await adminAction(context, kind, adminCap, () => client.grantSession(options));
  if (result.status === 'granted' || result.legs.some(leg => leg.kind === 'account' && leg.status === 'CONFIRMED')) {
    const prior = await readJson<{ generation?: number }>(revokeTargetPath);
    const stored = { ...serializeSession(result), generation: (prior?.generation ?? 0) + 1 };
    await writeJson(revokeTargetPath, stored);
    await writeJson(sessionPath, stored);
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
  await recordLegs(rpc, { kind, status: result.status, transactionHash: result.transactionHash, detail }, result.legs);
  console.log(json({ status: result.status, permissions: result.permissions }));
  if (result.status !== 'granted') throw new Error('Session grant did not fully confirm.');
}

export async function revokeSession(prompt = terminalPrompt) {
  const context = await revokeRelayContext();
  const { rpc, chainId, values, client, wallet } = context;
  const session = await revokeTarget();
  if (session.walletAddress !== wallet.address) throw new Error('Saved session belongs to another wallet.');
  const adminCap = adminFeeCap(values);
  const options = { chainId, wallet, signer: loadSigner(context, ADMIN_FIELD), session: session.publicKey, feeToken: USDC };
  const quote = await client.quoteRevokeSession(options);
  const feesAboveCap = aboveCap(quote.lines, adminCap);
  await guard(chainId, values, () => {
    console.log(json({
      chainId, from: wallet.address,
      calls: [
        { to: wallet.address, function: 'Altana account session revocation', args: [context.metadata.sessionAddress] },
        { to: KEYSTORE, function: 'revokeKey(address,bytes32)',
          args: [wallet.address, { keyIdFromPublicKeyAddress: context.metadata.sessionAddress }] },
      ],
      quote: quotePlan(quote), payoutUSDC: '0', adminFeeQuoteLimitUSDC: formatUnits(adminCap, 6),
    }));
    for (const fee of feesAboveCap) {
      console.warn(`WARNING: revoke fee ${formatUnits(fee, 6)} USDC is above ADMIN_FEE_CAP_USDC ${formatUnits(adminCap, 6)}`);
    }
    requireFunded(quote);
  }, prompt);
  if (feesAboveCap.length && await prompt('Type REVOKE to approve the above-cap fee: ') !== 'REVOKE') {
    throw new Error('Revoke confirmation did not match.');
  }
  const kind = 'session:revoke';
  const { result, detail } = await adminAction(context, kind, adminCap, () => client.revokeSession(options));
  await recordLegs(rpc, { kind, status: result.status, transactionHash: result.transactionHash, detail }, result.legs);
  if (result.status !== 'revoked' || await isValidKey(rpc, session)) {
    throw new Error('The session revocation was not fully confirmed.');
  }
  console.log('KeyStore isValidKey = false');
}
