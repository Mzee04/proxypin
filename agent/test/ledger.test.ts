import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeAbiParameters, keccak256, parseAbiParameters } from 'viem';
import { USDC } from '../src/config.ts';
import {
  batchBlocksRetry, createBatchStore, pinBinding, routerBatchId, samePin, unixWeek, type BatchRecord,
} from '../src/ledger.ts';
import { BASELINE } from '../src/pins.ts';
import type { SerializedSession } from '@altananetwork/sdk';
import { selectRevokeTarget, withFileLock } from '../src/state.ts';

const payer = '0x1000000000000000000000000000000000000001' as const;
const recipient = '0x4000000000000000000000000000000000000004' as const;
const weekStamp = 1_699_488_000n;

function record(batchId: `0x${string}`, status = 'INTENT'): BatchRecord {
  return {
    batchId, status, wallet: payer, pinToken: USDC, week: '2810', total: '10000',
    payouts: [{ to: recipient, amount: '10000' }],
    pin: pinBinding({ block: 84_435_070n, timestamp: weekStamp, pin: { ...BASELINE } }),
    updatedAt: '2026-12-03T00:00:00.000Z',
  };
}

describe('batch identity', () => {
  it('binds the pin hashes and ignores a later block with the same pin', () => {
    const first = pinBinding({ block: 1n, timestamp: weekStamp, pin: { ...BASELINE } });
    const moved = pinBinding({ block: 9n, timestamp: weekStamp + 20n, pin: { ...BASELINE } });
    expect(first.week).toBe('2810');
    expect(unixWeek(weekStamp)).toBe(2810n);
    expect(samePin(first, moved)).toBe(true);
    expect(samePin(first, { ...moved, proxyCodehash: `0x${'ab'.repeat(32)}` })).toBe(false);
  });

  it('matches the Solidity abi.encode used by PinCheckRouter', () => {
    const payouts = [{ to: recipient, amount: 10_000n }];
    const id = routerBatchId(42220n, payer, USDC, 2810n, payouts);
    expect(id).toBe('0xac9c37c0449a94b69103e519a59a374c8a2fe8db4084f70e90d03e4480f5fac6');
    expect(id).toBe(keccak256(encodeAbiParameters(
      parseAbiParameters('uint256, address, address, uint256, (address,uint256)[]'),
      [42220n, payer, USDC, 2810n, payouts.map(row => [row.to, row.amount] as const)],
    )));
    expect(routerBatchId(42220n, payer, USDC, 2811n, payouts)).not.toBe(id);
  });

  it.each(['INTENT', 'SUBMITTED', 'CONFIRMED', 'SUBMISSION_UNKNOWN', 'PENDING_OR_UNKNOWN'])('blocks %s', status => {
    expect(batchBlocksRetry(status)).toBe(true);
  });

  it.each(['REVERTED', 'REJECTED_BEFORE_SUBMISSION', 'REJECTED_BEFORE_INCLUSION', 'FAILED'])('allows %s', status => {
    expect(batchBlocksRetry(status)).toBe(false);
  });
});

describe('batch store', () => {
  let directory: URL;

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('refuses a second intent after a crash or a confirmation and allows a reverted retry', async () => {
    directory = pathToFileURL(`${await mkdtemp(join(tmpdir(), 'proxypin-batch-'))}/`);
    const store = createBatchStore(directory);
    const id = routerBatchId(42220n, payer, USDC, 2810n, [{ to: recipient, amount: 10_000n }]);
    await store.prepare(record(id));
    await expect(store.prepare(record(id))).rejects.toThrow('already INTENT');
    await store.finish(id, 'SUBMISSION_UNKNOWN');
    await expect(store.prepare(record(id))).rejects.toThrow('already SUBMISSION_UNKNOWN');
    const nextWeek = record(routerBatchId(42220n, payer, USDC, 2811n, [{ to: recipient, amount: 10_000n }]));
    await expect(store.prepare(nextWeek)).rejects.toThrow('unresolved batch');
    await store.finish(id, 'REVERTED');
    await store.prepare(record(id));
    await store.finish(id, 'CONFIRMED', `0x${'cd'.repeat(32)}`);
    await expect(store.prepare(record(id))).rejects.toThrow('already CONFIRMED');
    await expect(store.finish(id, 'REVERTED')).rejects.toThrow('Confirmed batch cannot change status');
    expect((await store.read(id))?.transactionHash).toBe(`0x${'cd'.repeat(32)}`);
  });
});

describe('revoke target and locks', () => {
  it('prefers the grant copy and falls back only when that copy is absent', () => {
    const grant = { walletAddress: payer, publicKey: '0x01', expiry: 1, permissions: {} } as SerializedSession;
    const session = { walletAddress: payer, publicKey: '0x02', expiry: 1, permissions: {} } as SerializedSession;
    const blank = { walletAddress: payer, publicKey: '0x', expiry: 1, permissions: {} } as SerializedSession;
    blank.publicKey = '' as SerializedSession['publicKey'];
    expect(selectRevokeTarget({ ...grant, generation: 2 }, { ...session, generation: 1 }).source).toBe('revoke-target');
    expect(selectRevokeTarget({ ...grant, generation: 1 }, { ...session, generation: 2 }).session.publicKey).toBe(session.publicKey);
    expect(() => selectRevokeTarget(grant, session)).toThrow('different keys');
    expect(selectRevokeTarget(undefined, session).source).toBe('session');
    expect(selectRevokeTarget(blank, session).source).toBe('session');
    expect(() => selectRevokeTarget(undefined, undefined)).toThrow('No saved session');
  });

  it('uses a separate lock file from the payment write lock', async () => {
    const root = await mkdtemp(join(tmpdir(), 'proxypin-lock-'));
    const lock = pathToFileURL(join(root, 'emergency.lock'));
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { started = resolve; });
    const first = withFileLock(lock, 'busy', async () => {
      started();
      await held;
      return 'first';
    });
    await ready;
    await expect(withFileLock(lock, 'busy', async () => 'second')).rejects.toThrow('busy');
    release();
    await expect(first).resolves.toBe('first');
    await rm(root, { recursive: true, force: true });
  });
});
