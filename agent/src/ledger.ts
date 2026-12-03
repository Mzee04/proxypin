import { mkdir, readdir } from 'node:fs/promises';
import { encodeAbiParameters, keccak256, parseAbiParameters, type Address, type Hash, type Hex } from 'viem';
import { readJson, writeJson } from './jsonFile.ts';
import type { Pin } from './pins.ts';

export const WEEK_SECONDS = 604_800n;

/// Statuses that mean a batch may already have paid, so a retry must stop.
export const BLOCKING_BATCH_STATUSES = new Set([
  'INTENT', 'SUBMITTED', 'CONFIRMED', 'SUBMISSION_UNKNOWN', 'PENDING_OR_UNKNOWN',
]);

export type PinBinding = {
  block: string;
  timestamp: string;
  week: string;
  impl: Address;
  admin: Address;
  proxyCodehash: Hex;
  implCodehash: Hex;
  active: boolean;
};

export type BatchRecord = {
  batchId: Hex;
  status: string;
  wallet: Address;
  pinToken: Address;
  week: string;
  payouts: { to: Address; amount: string }[];
  total: string;
  pin: PinBinding;
  transactionHash?: Hash;
  updatedAt: string;
};

export function unixWeek(timestamp: bigint) {
  if (timestamp < 0n) throw new Error('Block timestamp is negative.');
  return timestamp / WEEK_SECONDS;
}

export function pinBinding(live: { block: bigint; timestamp: bigint; pin: Pin }): PinBinding {
  return {
    block: live.block.toString(),
    timestamp: live.timestamp.toString(),
    week: unixWeek(live.timestamp).toString(),
    impl: live.pin.impl,
    admin: live.pin.admin,
    proxyCodehash: live.pin.proxyCodehash,
    implCodehash: live.pin.implCodehash,
    active: live.pin.active,
  };
}

/// Pin fields that PinCheck compares. The block number is allowed to move between quote and execution.
export function samePin(left: PinBinding, right: PinBinding) {
  return left.impl === right.impl && left.admin === right.admin && left.active === right.active &&
    left.proxyCodehash === right.proxyCodehash && left.implCodehash === right.implCodehash;
}

/// Matches `PinCheckRouter._batchId`: chain, payer, token, Unix week, and the payout list.
export function routerBatchId(
  chainId: bigint,
  payer: Address,
  token: Address,
  week: bigint,
  payouts: readonly { to: Address; amount: bigint }[],
): Hex {
  return keccak256(encodeAbiParameters(
    parseAbiParameters('uint256, address, address, uint256, (address to, uint256 amount)[]'),
    [chainId, payer, token, week, payouts.map(row => ({ to: row.to, amount: row.amount }))],
  ));
}

export function batchBlocksRetry(status: string) {
  return BLOCKING_BATCH_STATUSES.has(status);
}

const UNRESOLVED_BATCH_STATUSES = new Set(['INTENT', 'SUBMITTED', 'SUBMISSION_UNKNOWN', 'PENDING_OR_UNKNOWN']);

function samePayoutList(left: BatchRecord['payouts'], right: BatchRecord['payouts']) {
  return left.length === right.length && left.every((row, index) =>
    row.to.toLowerCase() === right[index]?.to.toLowerCase() && row.amount === right[index]?.amount);
}

function batchPath(directory: URL, batchId: Hex) {
  if (!/^0x[0-9a-f]{64}$/i.test(batchId)) throw new Error('Invalid batch id.');
  return new URL(`${batchId.toLowerCase()}.json`, directory);
}

export function createBatchStore(directory: URL) {
  return {
    async read(batchId: Hex) {
      return readJson<BatchRecord>(batchPath(directory, batchId));
    },
    async prepare(record: BatchRecord) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const names = await readdir(directory).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return [] as string[];
      });
      for (const name of names) {
        if (!/^0x[0-9a-f]{64}\.json$/i.test(name)) continue;
        const other = await readJson<BatchRecord>(new URL(name, directory));
        if (!other || other.batchId.toLowerCase() === record.batchId.toLowerCase()) continue;
        if (!UNRESOLVED_BATCH_STATUSES.has(other.status)) continue;
        if (other.wallet.toLowerCase() === record.wallet.toLowerCase() && other.pinToken.toLowerCase() === record.pinToken.toLowerCase()
          && samePayoutList(other.payouts, record.payouts)) {
          throw new Error(`Payout list matches unresolved batch ${other.batchId} (${other.status}). Reconcile data/batches before paying again.`);
        }
      }
      const existing = await readJson<BatchRecord>(batchPath(directory, record.batchId));
      if (existing && batchBlocksRetry(existing.status)) {
        throw new Error(`Batch ${record.batchId} is already ${existing.status}. Reconcile data/batches before retrying so recipients are not paid twice.`);
      }
      if (existing && (existing.wallet !== record.wallet || existing.pinToken !== record.pinToken || existing.total !== record.total)) {
        throw new Error('Batch id collision with a different payout. Payment stopped.');
      }
      await writeJson(batchPath(directory, record.batchId), {
        ...record, status: 'INTENT', updatedAt: new Date().toISOString(),
      });
    },
    async finish(batchId: Hex, status: string, transactionHash?: Hash) {
      const existing = await readJson<BatchRecord>(batchPath(directory, batchId));
      if (!existing) throw new Error('Missing batch intent. Payment evidence was not recorded.');
      if (existing.status === 'CONFIRMED' && status !== 'CONFIRMED') {
        throw new Error('Confirmed batch cannot change status.');
      }
      await writeJson(batchPath(directory, batchId), {
        ...existing,
        status,
        transactionHash: transactionHash ?? existing.transactionHash,
        updatedAt: new Date().toISOString(),
      });
    },
  };
}
