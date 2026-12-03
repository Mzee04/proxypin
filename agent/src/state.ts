import { mkdir, open, readdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { agentPageUrl, type SerializedSession } from '@altananetwork/sdk';
import { formatEther, formatUnits, isAddressEqual, keccak256, parseAbi, type Address, type Hash, type PublicClient } from 'viem';
import { inspectTags } from './attribution.ts';
import { address, env, KEYSTORE, publicClient, ROOT, sessionSettings, TOKEN_ABI, USDC, verifyChain } from './config.ts';
import { readJson, writeJson } from './jsonFile.ts';
import { createBatchStore } from './ledger.ts';
import { livePin, pinDifferences, storedPin } from './pins.ts';
import { json, safeError } from './report.ts';
import { assertDeployedRouter, ROUTER_PAY_SIGNATURE } from './router.ts';
import { batchPreview, proofLinks, safetyReport, type RouterCheck } from './safety.ts';

export { readJson, writeJson };

const data = new URL('data/', ROOT);
const runs = new URL('runs/', data);
export const CELOSCAN = 'https://celoscan.io/tx/';
const KEYSTORE_ABI = parseAbi(['function isValidKey(address user, bytes32 keyId) view returns (bool)']);

export type WalletMetadata = { wallet: Address; sessionAddress: Address };
export type Identity = { agentId: string; transactionHash?: Hash };
type Run = {
  kind: string;
  status: string;
  transactionHash?: Hash;
  statusCode?: number;
  detail?: unknown;
};

export const walletPath = new URL('wallet.json', data);
export const sessionPath = new URL('session.json', data);
export const identityPath = new URL('agent.json', data);
export const revokeTargetPath = new URL('revoke-target.json', data);
export const writeLockPath = new URL('.write.lock', data);
export const revokeLockPath = new URL('.revoke.lock', data);
export const stopGatePath = new URL('.stop.gate', data);
const batches = createBatchStore(new URL('batches/', data));
export const prepareBatch = batches.prepare.bind(batches);
export const finishBatch = batches.finish.bind(batches);

export type SavedSession = SerializedSession & { generation?: number };

export function selectRevokeTarget(dedicated?: SavedSession, session?: SavedSession) {
  const dedicatedOk = Boolean(dedicated?.walletAddress && dedicated.publicKey);
  const sessionOk = Boolean(session?.walletAddress && session.publicKey);
  if (dedicatedOk && sessionOk && dedicated!.publicKey !== session!.publicKey) {
    const dedicatedGeneration = dedicated!.generation ?? 0;
    const sessionGeneration = session!.generation ?? 0;
    if (sessionGeneration > dedicatedGeneration) return { source: 'session' as const, session: session! };
    if (dedicatedGeneration > sessionGeneration) return { source: 'revoke-target' as const, session: dedicated! };
    throw new Error('Revoke target and session.json name different keys with the same generation. Reconcile those files before revoking.');
  }
  if (dedicatedOk) return { source: 'revoke-target' as const, session: dedicated! };
  if (sessionOk) return { source: 'session' as const, session: session! };
  throw new Error('No saved session. Run npm run session:grant first.');
}

export async function walletMetadata() {
  const result = await readJson<WalletMetadata>(walletPath);
  if (!result) throw new Error('Run npm run keys:new to create public wallet metadata.');
  return result;
}

export async function savedSession() {
  const result = await readJson<SerializedSession>(sessionPath);
  if (!result) throw new Error('No saved session. Run npm run session:grant first.');
  return result;
}

/// The grant writes this copy. Payment commands do not update it, so revoke does not trust session.json.
export async function revokeTarget() {
  const [dedicated, session] = await Promise.all([
    readJson<SerializedSession>(revokeTargetPath),
    readJson<SerializedSession>(sessionPath),
  ]);
  const selected = selectRevokeTarget(dedicated, session);
  if (selected.source === 'session') {
    console.warn('WARNING: No independent revoke target is saved. Using session.json. The next grant writes data/revoke-target.json, which payment commands do not update.');
  }
  return selected.session;
}

export function isValidKey(rpc: PublicClient, session: SerializedSession) {
  return rpc.readContract({
    address: KEYSTORE, abi: KEYSTORE_ABI, functionName: 'isValidKey',
    args: [session.walletAddress, keccak256(session.publicKey)],
  });
}

export function usdcBalance(rpc: PublicClient, wallet: Address) {
  return rpc.readContract({ address: USDC, abi: TOKEN_ABI, functionName: 'balanceOf', args: [wallet] });
}

export async function balances(rpc: PublicClient, wallet: Address) {
  const [celo, usdc] = await Promise.all([rpc.getBalance({ address: wallet }), usdcBalance(rpc, wallet)]);
  return { CELO: formatEther(celo), USDC: formatUnits(usdc, 6) };
}

export async function lockHeld(path: URL) {
  try {
    const handle = await open(path, 'r');
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function withFileLock<T>(path: URL, busy: string, work: () => Promise<T>) {
  const handle = await open(path, 'wx', 0o600).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error(busy);
  });
  try {
    return await work();
  } finally {
    await handle.close();
    await unlink(path);
  }
}

export function withWriteLock<T>(work: () => Promise<T>) {
  return withFileLock(writeLockPath, 'Another write command is active. If it stopped unexpectedly, reconcile its chain status before clearing data/.write.lock.', work);
}

export function withRevokeLock<T>(work: () => Promise<T>) {
  return withFileLock(stopGatePath, 'A payment submission is in progress. The emergency stop continues when that submission settles.', () =>
    withFileLock(revokeLockPath, 'Another emergency stop is active. If it stopped unexpectedly, confirm the session and the router allowance before clearing data/.revoke.lock.', work));
}

/// Holds the stop gate for the submission itself so revoke cannot start in the gap before execute.
export function submitPayment<T>(execute: () => Promise<T>) {
  return withFileLock(stopGatePath, 'An emergency stop is starting. Payment was not submitted.', async () => {
    if (await lockHeld(revokeLockPath)) throw new Error('Emergency revoke is in progress. Payment is paused.');
    return execute();
  });
}

export function revokeInProgress() {
  return lockHeld(revokeLockPath);
}

export async function recordRun(rpc: PublicClient, run: Run) {
  await mkdir(runs, { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString();
  const path = new URL(`${timestamp.replaceAll(':', '-')}-${randomUUID()}.json`, runs);
  const hash = run.transactionHash;
  const receipt = { timestamp, ...run, celoscan: hash ? CELOSCAN + hash : undefined };
  await writeJson(path, receipt);
  const tags = hash ? await inspectTags(rpc, hash).catch(error => ({ error: safeError(error) })) : undefined;
  await writeJson(path, { ...receipt, tags });
  console.log(json({ ...receipt, tags }));
}

export async function recentRuns(limit = 12) {
  const names = await readdir(runs).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  });
  const sorted = names.filter(name => name.endsWith('.json')).sort().reverse();
  const entries = await Promise.all(sorted.map(name => readJson<Run & { timestamp: string; celoscan?: string; tags?: unknown }>(
    new URL(name, runs),
  )));
  return { lastRuns: entries.slice(0, limit), revoke: entries.find(run => run?.kind === 'session:revoke' && run.transactionHash) };
}

async function readRouterCheck(
  rpc: PublicClient,
  config: Record<string, string | undefined>,
  session: SerializedSession | undefined,
): Promise<RouterCheck> {
  if (!config.PINCHECK_ROUTER_ADDRESS?.trim()) {
    return { bytecodeMatches: false, sessionRouterOnly: false, sessionSaved: Boolean(session) };
  }
  try {
    const router = address(config.PINCHECK_ROUTER_ADDRESS, 'PinCheckRouter');
    const checker = address(config.PINCHECK_ADDRESS, 'PinCheck');
    await assertDeployedRouter(rpc, router, checker);
    const calls = session?.permissions.calls ?? [];
    const only = calls.length === 1 && 'to' in calls[0] && 'signature' in calls[0]
      && Boolean(calls[0].to && isAddressEqual(calls[0].to, router) && calls[0].signature === ROUTER_PAY_SIGNATURE);
    return { bytecodeMatches: true, sessionRouterOnly: only, sessionSaved: Boolean(session) };
  } catch (error) {
    return { bytecodeMatches: false, sessionRouterOnly: false, sessionSaved: Boolean(session), error: safeError(error) };
  }
}

export async function status() {
  const rpc = publicClient();
  await verifyChain(rpc);
  const config = env();
  const [wallet, session, identity, history, writeLock, emergencyLock] = await Promise.all([
    readJson<WalletMetadata>(walletPath),
    readJson<SerializedSession>(sessionPath),
    readJson<Identity>(identityPath),
    recentRuns(),
    lockHeld(writeLockPath),
    lockHeld(revokeLockPath),
  ]);
  const live = await livePin(rpc).catch(error => ({ error: safeError(error) }));
  let pin: unknown = live;
  if (config.PINCHECK_ADDRESS && 'block' in live) {
    try {
      const stored = await storedPin(rpc, address(config.PINCHECK_ADDRESS, 'PinCheck'), live.block);
      const differences = pinDifferences(stored, live.pin);
      pin = { ...live, stored, matches: differences.length === 0, differences };
    } catch (error) {
      pin = { ...live, error: safeError(error) };
    }
  }
  const routerCheck = await readRouterCheck(rpc, config, session);
  const safety = safetyReport(config, wallet, { writeLock, revokeLock: emergencyLock }, routerCheck);
  let weeklyCap = safety.weeklyCapUSDC ? sessionSettings(config).weeklyCap : 0n;
  const spend = session?.permissions.spend?.find(item =>
    item.period === 'week' && Boolean(item.token && isAddressEqual(item.token, USDC)));
  if (spend) {
    try {
      const limit = BigInt(spend.limit);
      if (limit < weeklyCap) weeklyCap = limit;
    } catch {
      weeklyCap = 0n;
    }
  }
  return {
    chain: 42220,
    wallet: wallet?.wallet,
    sessionAddress: wallet?.sessionAddress,
    balances: wallet ? await balances(rpc, wallet.wallet) : undefined,
    pin,
    session: session ? {
      expiry: new Date(session.expiry * 1000).toISOString(),
      isValidKey: await isValidKey(rpc, session),
    } : undefined,
    identity: identity ? { ...identity, page: agentPageUrl(42220, identity.agentId) } : undefined,
    safety,
    proofs: proofLinks(),
    batchPreview: await batchPreview(weeklyCap, wallet?.wallet).catch(error => ({ error: safeError(error) })),
    ...history,
  };
}
