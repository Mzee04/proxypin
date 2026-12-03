import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { CELO, ERC8004_ADDRESSES } from '@altananetwork/sdk';
import {
  createPublicClient, getAddress, http, isAddress, parseAbi, type Address, type PublicClient,
} from 'viem';

export const USDC: Address = '0xcebA9300f2b948710d2653dD7B07f33A8B32118C';
export const USDT = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e';
export const KEYSTORE = '0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c';
export const CONTROLLER = '0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6';
export const IDENTITY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
export const REPUTATION = '0x8004BAa17C55a88189AE136b182e5fdA19dE9b63';
export const ORCHESTRATOR = '0xaf140d0416a994aebb3fa6212b16ce6700f09751';
export const TOKEN_ABI = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address,uint256) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
export const ROOT = new URL('../../', import.meta.url);
export const ENV_PATH = new URL('.env', ROOT);
export const SECRET_FIELDS = ['ALTANA_ADMIN_PRIVATE_KEY', 'AGENT_SESSION_PRIVATE_KEY'] as const;
const SECRET_FIELD_SET = new Set<string>(SECRET_FIELDS);

export function stripSecretLines(source: string) {
  return source.split(/\r?\n/).filter(line =>
    !/^\s*(?:export\s+)?(?:ALTANA_ADMIN_PRIVATE_KEY|AGENT_SESSION_PRIVATE_KEY)\s*=/.test(line),
  ).join('\n');
}

/// Public configuration. Private keys are never copied into the result, including values injected by the process environment.
export function publicEnvFrom(source: string, processEnv: NodeJS.ProcessEnv = {}) {
  const file = parseEnv(stripSecretLines(source));
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined && !SECRET_FIELD_SET.has(key)) file[key] = value;
  }
  for (const field of SECRET_FIELDS) delete file[field];
  return file;
}

/// One named secret from an env file. The other key is not returned.
export function readSecretFrom(source: string, field: typeof SECRET_FIELDS[number]) {
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] !== field) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
        (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
      value = value.slice(1, -1);
    }
    return value;
  }
}

export function readSecret(field: typeof SECRET_FIELDS[number]) {
  let source: string;
  try {
    source = readFileSync(ENV_PATH, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(`Set ${field} in .env.`);
  }
  const value = readSecretFrom(source, field);
  if (!value) throw new Error(`Set ${field} in .env.`);
  return value;
}

export function env() {
  try {
    return publicEnvFrom(readFileSync(ENV_PATH, 'utf8'), process.env);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return publicEnvFrom('', process.env);
  }
}

export function address(value: string | undefined, label: string): Address {
  if (!value || !isAddress(value)) throw new Error(`Set a valid ${label} address.`);
  return getAddress(value);
}

export function rpcUrl(value = env().CELO_RPC_URL) {
  const url = new URL(value || 'https://forno.celo.org');
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Use an HTTP or HTTPS Celo RPC URL.');
  return url.href;
}

export function publicClient() {
  return createPublicClient({ transport: http(rpcUrl(), { timeout: 15_000, retryCount: 1 }) });
}

export async function verifyChain(client: PublicClient) {
  if (await client.getChainId() !== 42220) throw new Error('RPC must connect to Celo mainnet (42220).');
}

export async function requireCode(client: PublicClient, target: Address, label: string, blockNumber?: bigint) {
  const code = await client.getCode({ address: target, blockNumber });
  if (!code || code === '0x') throw new Error(`${label} has no contract code at ${target}.`);
  return code;
}

export async function verifyAltana(client: PublicClient) {
  if (CELO.chainId !== 42220 || CELO.keyStore !== KEYSTORE || CELO.keyStoreController !== CONTROLLER ||
      CELO.relayUrl !== 'https://relay.altana.network' || ERC8004_ADDRESSES[42220] !== IDENTITY) {
    throw new Error('The Altana SDK network configuration differs from the expected Celo configuration.');
  }
  await Promise.all([
    requireCode(client, KEYSTORE, 'Altana KeyStore'),
    requireCode(client, CONTROLLER, 'Altana KeyStoreController'),
    requireCode(client, IDENTITY, 'ERC-8004 identity registry'),
    requireCode(client, REPUTATION, 'ERC-8004 reputation registry'),
    requireCode(client, ORCHESTRATOR, 'Altana Orchestrator'),
  ]);
}

export function usdcUnits(value: string, label: string): bigint {
  if (value.length > 80) throw new Error(`${label} is too long.`);
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)) throw new Error(`${label} must have up to six decimal places.`);
  const [whole, fraction = ''] = value.split('.');
  const units = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (units <= 0n || units >= 2n ** 256n) throw new Error(`${label} must be positive and fit in uint256.`);
  return units;
}

export function sessionSettings(values = env()) {
  const hours = Number(values.SESSION_EXPIRY_HOURS || '72');
  if (!Number.isSafeInteger(hours) || hours < 1 || hours * 3600 >= 2 ** 40) {
    throw new Error('SESSION_EXPIRY_HOURS must be a positive integer within the supported range.');
  }
  return {
    weeklyCap: usdcUnits(values.SESSION_WEEKLY_CAP_USDC || '3', 'Weekly cap'),
    feeCap: usdcUnits(values.SESSION_FEE_CAP_USDC || '1', 'Fee cap'),
    hours,
  };
}

export function adminFeeCap(values = env()) {
  return usdcUnits(values.ADMIN_FEE_CAP_USDC || '1', 'Admin fee cap');
}
