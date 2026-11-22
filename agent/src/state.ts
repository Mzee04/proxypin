import { mkdir, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { agentPageUrl, type SerializedSession } from '@altananetwork/sdk';
import { formatEther, formatUnits, keccak256, parseAbi, type Address, type Hash, type PublicClient } from 'viem';
import { inspectTags } from './attribution.ts';
import { address, env, KEYSTORE, publicClient, ROOT, TOKEN_ABI, USDC, verifyChain } from './config.ts';
import { livePin, pinDifferences, storedPin } from './pins.ts';
import { json, safeError } from './report.ts';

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

export async function readJson<T>(path: URL): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function writeJson(path: URL, value: unknown) {
  const temporary = new URL(`.${randomUUID()}.tmp`, path);
  try {
    await writeFile(temporary, json(value) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export const walletPath = new URL('wallet.json', data);
export const sessionPath = new URL('session.json', data);
export const identityPath = new URL('agent.json', data);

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

export async function withWriteLock<T>(work: () => Promise<T>) {
  const path = new URL('.write.lock', data);
  const handle = await open(path, 'wx', 0o600).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error('Another write command is active. If it stopped unexpectedly, reconcile its chain status before clearing data/.write.lock.');
  });
  try {
    return await work();
  } finally {
    await handle.close();
    await unlink(path);
  }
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
    new URL(encodeURIComponent(name), runs),
  )));
  return { lastRuns: entries.slice(0, limit), revoke: entries.find(run => run?.kind === 'session:revoke' && run.transactionHash) };
}

export async function status() {
  const rpc = publicClient();
  await verifyChain(rpc);
  const config = env();
  const [wallet, session, identity, history] = await Promise.all([
    readJson<WalletMetadata>(walletPath),
    readJson<SerializedSession>(sessionPath),
    readJson<Identity>(identityPath),
    recentRuns(),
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
  return {
    chain: 42220,
    wallet: wallet?.wallet,
    balances: wallet ? await balances(rpc, wallet.wallet) : undefined,
    pin,
    session: session ? {
      expiry: new Date(session.expiry * 1000).toISOString(),
      isValidKey: await isValidKey(rpc, session),
    } : undefined,
    identity: identity ? { ...identity, page: agentPageUrl(42220, identity.agentId) } : undefined,
    ...history,
  };
}
