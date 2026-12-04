import { AltanaError, type CallsQuote, type SessionQuote } from '@altananetwork/sdk';
import { encodeAbiParameters, encodeEventTopics, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enforceProof, grantSession, pay, revokeSession } from '../src/cli/relay.ts';
import { TOKEN_ABI, USDC } from '../src/config.ts';
import { routerBatchId, unixWeek } from '../src/ledger.ts';
import { BASELINE, PINCHECK_ABI } from '../src/pins.ts';

const mocks = vi.hoisted(() => ({
  client: {
    quoteExecute: vi.fn(),
    execute: vi.fn(),
    quoteGrantSession: vi.fn(),
    grantSession: vi.fn(),
    quoteRevokeSession: vi.fn(),
    revokeSession: vi.fn(),
  },
  rpc: {
    getBalance: vi.fn(),
    getTransactionReceipt: vi.fn(),
    readContract: vi.fn(),
    simulateContract: vi.fn(),
  },
  isValidKey: vi.fn(),
  usdcBalance: vi.fn(),
  recordRun: vi.fn(),
  savedSession: vi.fn(),
  signer: vi.fn(),
  agentCount: vi.fn(),
  guard: vi.fn(),
  preflight: vi.fn(),
  readFile: vi.fn(),
  directContext: vi.fn(),
  signingKey: vi.fn(() => '0x'),
  prepareBatch: vi.fn(),
  finishBatch: vi.fn(),
  revokeInProgress: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile }));
vi.mock('@altananetwork/sdk', async importOriginal => ({
  ...await importOriginal<typeof import('@altananetwork/sdk')>(),
  createClient: () => mocks.client,
  signerFromPrivateKey: mocks.signer,
  erc8004AgentCount: mocks.agentCount,
  deserializeSession: () => ({}),
  serializeSession: () => ({}),
}));
vi.mock('../src/config.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/config.ts')>(),
  env: () => ({}),
  verifyAltana: async () => undefined,
}));
vi.mock('../src/attribution.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/attribution.ts')>(),
  attributionCode: () => 'celo_test1234',
}));
vi.mock('../src/cli/direct.ts', () => ({
  directContext: mocks.directContext,
  checkerOwner: async () => undefined,
  mismatchReady: async () => undefined,
}));
vi.mock('../src/pins.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/pins.ts')>(),
  preflight: mocks.preflight,
}));
vi.mock('../src/router.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/router.ts')>(),
  assertDeployedRouter: async () => undefined,
}));
vi.mock('../src/cli/keys.ts', () => ({
  ADMIN_FIELD: 'ALTANA_ADMIN_PRIVATE_KEY',
  SESSION_FIELD: 'AGENT_SESSION_PRIVATE_KEY',
  privateKey: () => '0x',
  signingKey: mocks.signingKey,
}));
vi.mock('../src/guard.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/guard.ts')>(),
  guard: mocks.guard,
}));
vi.mock('../src/state.ts', () => ({
  identityPath: new URL('file:///fixture/agent.json'),
  sessionPath: new URL('file:///fixture/session.json'),
  revokeTargetPath: new URL('file:///fixture/revoke-target.json'),
  isValidKey: mocks.isValidKey,
  usdcBalance: mocks.usdcBalance,
  recordRun: mocks.recordRun,
  savedSession: mocks.savedSession,
  revokeTarget: mocks.savedSession,
  readJson: async () => undefined,
  writeJson: async () => undefined,
  prepareBatch: mocks.prepareBatch,
  finishBatch: mocks.finishBatch,
  revokeInProgress: mocks.revokeInProgress,
  submitPayment: async (execute: () => Promise<unknown>) => execute(),
}));

const WALLET = '0x1000000000000000000000000000000000000000' as const;
const SESSION = '0x2000000000000000000000000000000000000000';
const CHECKER = '0x3000000000000000000000000000000000000000';
const RECIPIENT = '0x4000000000000000000000000000000000000000';
const HASH = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OVER_FEE_ERROR = 'Relay charged more than the local fee limit. Stop and run npm run session:revoke.';
const ONE_USDC = 1_000_000n;
const PAYOUT = 10_000n;
const HELD = 5n * ONE_USDC;

let values: Record<string, string>;

function quote(fee = 100_000n): CallsQuote {
  return {
    fee, feeToken: USDC, value: 0n, feeTokenDeficit: 0n, legs: [],
    nativeNeeded: 0n, nativeNeededFromRelay: false, charges: [], needs: [],
  };
}

function adminQuote(fee: bigint, feeToken = USDC): SessionQuote {
  const account = {
    chainId: 42220, kind: 'account' as const, payer: WALLET, value: 0n, needed: 0n, neededFromRelay: false,
  };
  return {
    complete: true,
    lines: [
      { ...account, fee: 10n ** 18n, feeToken: zeroAddress },
      { ...account, fee, feeToken },
    ],
    balances: [],
  };
}

function mockBalances(wallet: bigint[], recipient: bigint[] = []) {
  mocks.usdcBalance.mockImplementation(async (_rpc, address) => {
    const balance = (address === WALLET ? wallet : recipient).shift();
    if (balance === undefined) throw new Error('Unexpected balance read in relay test.');
    return balance;
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  values = { PINCHECK_ADDRESS: CHECKER };
  mocks.directContext.mockImplementation(async () => ({
    rpc: mocks.rpc, values, chainId: 42220, metadata: { wallet: WALLET, sessionAddress: SESSION },
  }));
  mocks.savedSession.mockResolvedValue({
    walletAddress: WALLET, publicKey: '0x', expiry: Math.floor(Date.now() / 1000) + 3600,
    permissions: { spend: [{ token: USDC, period: 'week', limit: '3000000' }] },
  });
  mocks.readFile.mockResolvedValue(`name,address,amount_usdc,memo\nContractor,${RECIPIENT},0.01,Test\n`);
  mocks.signer.mockReturnValue({ address: SESSION });
  mocks.guard.mockImplementation(async (_chain, _values, show) => show());
  mocks.isValidKey.mockResolvedValue(true);
  mocks.signingKey.mockReturnValue('0x');
  mocks.prepareBatch.mockResolvedValue(undefined);
  mocks.finishBatch.mockResolvedValue(undefined);
  mocks.revokeInProgress.mockResolvedValue(false);
  mocks.preflight.mockResolvedValue({
    block: 84_435_070n,
    timestamp: 1_699_488_000n,
    pin: { ...BASELINE },
  });
  mocks.client.quoteExecute.mockResolvedValue(quote());
  mocks.rpc.readContract.mockResolvedValue(['0x']);
  mocks.agentCount.mockResolvedValue(1n);
});

afterEach(() => vi.restoreAllMocks());

describe('session payment fees', () => {
  it('refreshes the quote after approval and preflight, and blocks execution if the fee rose', async () => {
    mockBalances([HELD, HELD]);
    mocks.client.quoteExecute.mockResolvedValueOnce(quote()).mockResolvedValueOnce(quote(ONE_USDC + 1n));

    await expect(pay('run', 'test.csv')).rejects.toThrow('quoted USDC fee exceeds the local fee limit');

    expect(mocks.client.quoteExecute).toHaveBeenCalledTimes(2);
    expect(mocks.client.quoteExecute.mock.calls[1]).toEqual(mocks.client.quoteExecute.mock.calls[0]);
    const approved = mocks.guard.mock.invocationCallOrder[0];
    const preflight = mocks.preflight.mock.invocationCallOrder[1];
    expect(approved).toBeLessThan(preflight);
    expect(preflight).toBeLessThan(mocks.client.quoteExecute.mock.invocationCallOrder[1]);
    expect(mocks.client.execute).not.toHaveBeenCalled();
  });

  it('uses the current USDC balance when checking the fresh quote', async () => {
    mockBalances([HELD, PAYOUT]);

    await expect(pay('run', 'test.csv')).rejects.toThrow('wallet needs more USDC');

    expect(mocks.client.quoteExecute).toHaveBeenCalledTimes(2);
    expect(mocks.client.execute).not.toHaveBeenCalled();
  });

  it.each([ONE_USDC, ONE_USDC + 1n])('records the fee after confirmation and checks the boundary at %s units',
    async charged => {
      const before = HELD - 500_000n;
      mockBalances([HELD, before, before - PAYOUT - charged]);
      mocks.client.execute.mockResolvedValue({ status: 'CONFIRMED', transactionHash: HASH });
      mocks.rpc.getTransactionReceipt.mockResolvedValue({
        status: 'success', gasUsed: 1n, blockNumber: 1n,
        logs: [
          {
            address: CHECKER, logIndex: 0,
            topics: encodeEventTopics({ abi: PINCHECK_ABI, eventName: 'PinChecked', args: { token: USDC, impl: CHECKER } }),
            data: encodeAbiParameters([{ type: 'uint256' }], [1n]),
          },
          {
            address: USDC, logIndex: 1,
            topics: encodeEventTopics({ abi: TOKEN_ABI, eventName: 'Transfer', args: { from: WALLET, to: RECIPIENT } }),
            data: encodeAbiParameters([{ type: 'uint256' }], [PAYOUT]),
          },
        ],
      });

      const result = pay('run', 'test.csv');
      if (charged > ONE_USDC) await expect(result).rejects.toThrow(OVER_FEE_ERROR);
      else await expect(result).resolves.toBeUndefined();

      expect(mocks.client.quoteExecute.mock.invocationCallOrder[1]).toBeLessThan(mocks.client.execute.mock.invocationCallOrder[0]);
      expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
        kind: 'pay:run', status: 'CONFIRMED', transactionHash: HASH,
        detail: expect.objectContaining({
          walletBefore: '4.5',
          chargedUSDC: charged > ONE_USDC ? '1.000001' : '1',
          feeLimitExceeded: charged > ONE_USDC,
          settlement: expect.objectContaining({ paymentTransfers: 1 }),
        }),
      }));
    });
});

describe.each(['grant', 'revoke'] as const)('admin fees for %s', action => {
  const run = () => action === 'grant' ? grantSession(true) : revokeSession();
  const quoteMock = action === 'grant' ? mocks.client.quoteGrantSession : mocks.client.quoteRevokeSession;
  const actionMock = action === 'grant' ? mocks.client.grantSession : mocks.client.revokeSession;

  beforeEach(() => {
    mocks.signer.mockReturnValueOnce({ address: WALLET });
    mocks.isValidKey.mockResolvedValue(false);
  });

  it.each([250_000n, 250_001n])('audits both balances and checks the configured warning boundary at %s units', async drop => {
    values.ADMIN_FEE_CAP_USDC = '0.25';
    quoteMock.mockResolvedValue(adminQuote(250_000n));
    mockBalances([HELD, HELD - drop]);
    mocks.rpc.getBalance.mockResolvedValueOnce(21n * 10n ** 18n).mockResolvedValueOnce(2n * 10n ** 18n);
    actionMock.mockResolvedValue({
      status: action === 'grant' ? 'granted' : 'revoked',
      transactionHash: HASH, legs: [{ kind: 'account', status: 'CONFIRMED', transactionHash: HASH }],
    });

    await run();

    const exceeded = drop > 250_000n;
    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      kind: `session:${action}`, transactionHash: HASH,
      detail: expect.objectContaining({
        walletBefore: { USDC: '5', CELO: '21' },
        walletAfter: { USDC: exceeded ? '4.749999' : '4.75', CELO: '2' },
        usdcDrop: exceeded ? '0.250001' : '0.25', feeLimitExceeded: exceeded,
      }),
    }));
    if (exceeded) expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('above ADMIN_FEE_CAP_USDC'));
    else expect(console.warn).not.toHaveBeenCalled();
  });

  it('records the balance audit if the admin call throws', async () => {
    quoteMock.mockResolvedValue(adminQuote(100_000n));
    mockBalances([HELD, HELD - 100_000n]);
    mocks.rpc.getBalance.mockResolvedValueOnce(2n * 10n ** 18n).mockResolvedValueOnce(10n ** 18n);
    actionMock.mockRejectedValue(new Error('Relay status unavailable'));

    await expect(run()).rejects.toThrow('Relay status unavailable');

    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      kind: `session:${action}`, status: 'SUBMISSION_UNKNOWN',
      detail: expect.objectContaining({
        walletBefore: { USDC: '5', CELO: '2' },
        walletAfter: { USDC: '4.9', CELO: '1' },
      }),
    }));
  });
});

it('rejects a grant quote above the default admin fee cap before requesting approval', async () => {
  mocks.signer.mockReturnValueOnce({ address: WALLET });
  mocks.client.quoteGrantSession.mockResolvedValue(adminQuote(ONE_USDC + 1n, USDC.toLowerCase() as typeof USDC));

  await expect(grantSession(true)).rejects.toThrow('quoted admin USDC fee exceeds ADMIN_FEE_CAP_USDC');

  expect(mocks.guard).not.toHaveBeenCalled();
  expect(mocks.client.grantSession).not.toHaveBeenCalled();
});

it('applies the admin cap to the identity operation quoted alongside the first grant', async () => {
  mocks.signer.mockReturnValueOnce({ address: WALLET });
  mocks.agentCount.mockResolvedValue(0n);
  mocks.client.quoteGrantSession.mockResolvedValue(adminQuote(100_000n));
  mocks.client.quoteExecute.mockResolvedValue(quote(ONE_USDC + 1n));

  await expect(grantSession(true)).rejects.toThrow('quoted admin USDC fee exceeds ADMIN_FEE_CAP_USDC');

  expect(mocks.guard).not.toHaveBeenCalled();
  expect(mocks.client.grantSession).not.toHaveBeenCalled();
});

describe('emergency revoke approval', () => {
  const chainPrompt = 'Type 42220 to approve this plan: ';
  const revokePrompt = 'Type REVOKE to approve the above-cap fee: ';
  const warning = 'WARNING: revoke fee 1.000001 USDC is above ADMIN_FEE_CAP_USDC 1';

  beforeEach(async () => {
    const { guard } = await vi.importActual<typeof import('../src/guard.ts')>('../src/guard.ts');
    mocks.guard.mockImplementation(guard);
    values.PROXYPIN_ALLOW_MAINNET = 'yes';
    mocks.signer.mockReturnValueOnce({ address: WALLET });
    mocks.isValidKey.mockResolvedValue(false);
    mocks.client.revokeSession.mockResolvedValue({
      status: 'revoked', transactionHash: HASH, legs: [{ kind: 'account', status: 'CONFIRMED', transactionHash: HASH }],
    });
  });

  it('prints the plan and stops if the second answer is wrong', async () => {
    mocks.client.quoteRevokeSession.mockResolvedValue(adminQuote(ONE_USDC + 1n));
    const prompt = vi.fn().mockResolvedValueOnce('42220').mockResolvedValueOnce('revoke');

    await expect(revokeSession(prompt)).rejects.toThrow('Revoke confirmation did not match.');

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('revokeKey'));
    expect(console.warn).toHaveBeenCalledWith(warning);
    expect(vi.mocked(console.warn).mock.invocationCallOrder[0]).toBeLessThan(prompt.mock.invocationCallOrder[0]);
    expect(prompt.mock.calls).toEqual([[chainPrompt], [revokePrompt]]);
    expect(mocks.client.revokeSession).not.toHaveBeenCalled();
    expect(mocks.usdcBalance).not.toHaveBeenCalled();
  });

  it('proceeds with the revoke and balance audit after the second confirmation', async () => {
    mocks.client.quoteRevokeSession.mockResolvedValue(adminQuote(ONE_USDC + 1n));
    mockBalances([HELD, HELD - ONE_USDC - 1n]);
    mocks.rpc.getBalance.mockResolvedValueOnce(2n * 10n ** 18n).mockResolvedValueOnce(10n ** 18n);
    const prompt = vi.fn().mockResolvedValueOnce('42220').mockResolvedValueOnce('REVOKE');

    await revokeSession(prompt);

    expect(prompt.mock.calls).toEqual([[chainPrompt], [revokePrompt]]);
    expect(mocks.client.revokeSession).toHaveBeenCalledOnce();
    expect(mocks.client.revokeSession.mock.invocationCallOrder[0]).toBeGreaterThan(prompt.mock.invocationCallOrder[1]);
    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      kind: 'session:revoke', transactionHash: HASH,
      detail: expect.objectContaining({
        walletBefore: { USDC: '5', CELO: '2' },
        walletAfter: { USDC: '3.999999', CELO: '1' },
        usdcDrop: '1.000001', feeLimitExceeded: true,
      }),
    }));
  });

  it.each([ONE_USDC - 1n, ONE_USDC])('uses only the chain confirmation for a quote of %s units', async fee => {
    mocks.client.quoteRevokeSession.mockResolvedValue(adminQuote(fee));
    mockBalances([HELD, HELD - fee]);
    mocks.rpc.getBalance.mockResolvedValue(2n * 10n ** 18n);
    const prompt = vi.fn().mockResolvedValueOnce('42220');

    await revokeSession(prompt);

    expect(prompt.mock.calls).toEqual([[chainPrompt]]);
    expect(mocks.client.revokeSession).toHaveBeenCalledOnce();
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('demo balance evidence', () => {
  beforeEach(() => {
    mocks.rpc.simulateContract.mockRejectedValue(new Error('ProxyCodehashMismatch'));
  });

  it('records a reverted attempt with a fee at the cap and no recipient payment', async () => {
    mockBalances([HELD, HELD, HELD - ONE_USDC], [1n, 1n, 1n]);
    mocks.client.execute.mockResolvedValue({ status: 'FAILED', statusCode: 500 });

    await expect(pay('mismatch', 'test.csv')).resolves.toBeUndefined();

    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      kind: 'demo:mismatch', status: 'FAILED', statusCode: 500,
      detail: expect.objectContaining({
        recipientUnchanged: true, walletBefore: '5', walletAfter: '4',
        outcome: 'reverted on-chain, fee charged 1 USDC', chargedUSDC: '1', feeLimitExceeded: false,
      }),
    }));
  });

  it('rejects the demo as evidence if the recipient USDC balance changed', async () => {
    mockBalances([HELD, HELD, HELD - PAYOUT], [0n, 0n, PAYOUT]);
    mocks.client.execute.mockResolvedValue({ status: 'FAILED', statusCode: 500 });

    await expect(pay('mismatch', 'test.csv')).rejects.toThrow('Unexpected demo result');

    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      detail: expect.objectContaining({ recipientUnchanged: false }),
    }));
  });

  it('records blocked payment evidence before reporting a revert fee above the cap', async () => {
    mockBalances([HELD, HELD, HELD - ONE_USDC - 1n], [1n, 1n, 1n]);
    mocks.client.execute.mockResolvedValue({ status: 'FAILED', statusCode: 500 });

    await expect(pay('mismatch', 'test.csv')).rejects.toThrow(OVER_FEE_ERROR);

    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      detail: expect.objectContaining({ recipientUnchanged: true, chargedUSDC: '1.000001', feeLimitExceeded: true }),
    }));
  });

  it('records a refusal of the fresh quote without attributing a wallet change to relay fees', async () => {
    mockBalances([HELD, HELD, HELD - 1n], [1n, 1n, 1n]);
    mocks.client.quoteExecute.mockResolvedValueOnce(quote()).mockRejectedValueOnce(new Error('PinCheck reverted with ProxyCodehashMismatch.'));

    await expect(pay('mismatch', 'test.csv')).resolves.toBeUndefined();

    expect(mocks.client.execute).not.toHaveBeenCalled();
    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      status: 'REJECTED_BEFORE_SUBMISSION',
      detail: expect.objectContaining({ recipientUnchanged: true, phase: 'fresh-quote', walletAfter: '4.999999' }),
    }));
    expect(mocks.recordRun.mock.calls[0][1].detail).not.toHaveProperty('chargedUSDC');
  });

  it('does not record a bare simulation revert on the fresh quote as blocked evidence', async () => {
    mockBalances([HELD, HELD, HELD], [1n, 1n, 1n]);
    mocks.client.quoteExecute.mockResolvedValueOnce(quote()).mockRejectedValueOnce(new Error('Simulation reverted'));

    await expect(pay('mismatch', 'test.csv')).rejects.toThrow('Simulation reverted');

    expect(mocks.client.execute).not.toHaveBeenCalled();
    expect(mocks.recordRun).not.toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({ status: 'REJECTED_BEFORE_SUBMISSION' }));
  });
});

describe('batch idempotency and key use', () => {
  it('does not execute when the batch record already blocks a retry', async () => {
    mockBalances([HELD, HELD]);
    mocks.prepareBatch.mockRejectedValue(new Error('Batch 0xabc is already CONFIRMED. Reconcile data/batches before retrying so recipients are not paid twice.'));

    await expect(pay('run', 'test.csv')).rejects.toThrow('already CONFIRMED');

    expect(mocks.client.execute).not.toHaveBeenCalled();
    expect(mocks.prepareBatch).toHaveBeenCalledOnce();
  });

  it('stops when the pin changes between the quote and execution', async () => {
    mockBalances([HELD]);
    mocks.preflight
      .mockResolvedValueOnce({ block: 1n, timestamp: 1_699_488_000n, pin: { ...BASELINE } })
      .mockResolvedValueOnce({
        block: 2n, timestamp: 1_699_488_000n,
        pin: { ...BASELINE, proxyCodehash: `0x${'11'.repeat(32)}` },
      });

    await expect(pay('run', 'test.csv')).rejects.toThrow('pin or payout week changed');

    expect(mocks.client.quoteExecute).toHaveBeenCalledOnce();
    expect(mocks.client.execute).not.toHaveBeenCalled();
    expect(mocks.prepareBatch).not.toHaveBeenCalled();
  });

  it('records a confirmed batch only after the intent is stored', async () => {
    mockBalances([HELD, HELD, HELD - PAYOUT - 100_000n]);
    mocks.client.execute.mockResolvedValue({ status: 'CONFIRMED', transactionHash: HASH });
    mocks.rpc.getTransactionReceipt.mockResolvedValue({
      status: 'success', gasUsed: 1n, blockNumber: 1n,
      logs: [
        {
          address: CHECKER, logIndex: 0,
          topics: encodeEventTopics({ abi: PINCHECK_ABI, eventName: 'PinChecked', args: { token: USDC, impl: CHECKER } }),
          data: encodeAbiParameters([{ type: 'uint256' }], [1n]),
        },
        {
          address: USDC, logIndex: 1,
          topics: encodeEventTopics({ abi: TOKEN_ABI, eventName: 'Transfer', args: { from: WALLET, to: RECIPIENT } }),
          data: encodeAbiParameters([{ type: 'uint256' }], [PAYOUT]),
        },
      ],
    });

    await pay('run', 'test.csv');

    expect(mocks.prepareBatch.mock.invocationCallOrder[0]).toBeLessThan(mocks.client.execute.mock.invocationCallOrder[0]);
    expect(mocks.client.execute.mock.invocationCallOrder[0]).toBeLessThan(mocks.finishBatch.mock.invocationCallOrder[0]);
    expect(mocks.finishBatch).toHaveBeenCalledWith(expect.stringMatching(/^0x[0-9a-f]{64}$/), 'CONFIRMED', HASH);
  });
});

it('pauses a payment that reaches submission after emergency revoke starts', async () => {
  mockBalances([HELD, HELD]);
  mocks.revokeInProgress.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  await expect(pay('run', 'test.csv')).rejects.toThrow('Emergency revoke is in progress');

  expect(mocks.client.execute).not.toHaveBeenCalled();
  expect(mocks.prepareBatch).toHaveBeenCalledOnce();
});

it('reads the router allowance from the USDC token, not from the router', async () => {
  const router = '0x5000000000000000000000000000000000000005';
  values.PINCHECK_ROUTER_ADDRESS = router;
  mockBalances([HELD, HELD]);
  const batchId = routerBatchId(42220n, WALLET, USDC, unixWeek(1_699_488_000n), [{ to: RECIPIENT, amount: PAYOUT }]);
  mocks.rpc.readContract.mockImplementation(async ({ address, functionName }: { address: string; functionName: string }) => {
    if (functionName === 'preview') return batchId;
    if (functionName === 'allowance') {
      if (address !== USDC) throw new Error('allowance read on the wrong contract');
      return 3n * ONE_USDC;
    }
    return ['0x'];
  });
  mocks.prepareBatch.mockRejectedValue(new Error('stop after the allowance check'));

  await expect(pay('run', 'test.csv')).rejects.toThrow('stop after the allowance check');

  const allowanceCall = mocks.rpc.readContract.mock.calls.find(([call]) => call.functionName === 'allowance');
  expect(allowanceCall?.[0]).toMatchObject({ address: USDC, args: [WALLET, router] });
  expect(mocks.prepareBatch).toHaveBeenCalledOnce();
  expect(mocks.client.execute).not.toHaveBeenCalled();
});

describe('enforcement proof', () => {
  const ROUTER = '0x5000000000000000000000000000000000000005';
  const SETTLED = new Error('The relay could not price this.', {
    cause: new Error(`Reason: 0xb196a44a${'ab'.repeat(32)}`),
  });
  const refusal = new AltanaError({
    code: 'call_not_permitted', statement: 'This session key is not allowed to make this call.',
    action: 'Grant a new session.', relayMessage: 'not permitted',
  });

  beforeEach(() => {
    values.PINCHECK_ROUTER_ADDRESS = ROUTER;
    mocks.savedSession.mockResolvedValue({
      walletAddress: WALLET, publicKey: '0x04', expiry: Math.floor(Date.now() / 1000) + 3600,
      permissions: { calls: [{ to: ROUTER, signature: 'pay((address,uint256)[])' }] },
    });
  });

  it('passes only when the direct transfer and the replay are both refused, and never submits', async () => {
    mocks.client.quoteExecute.mockRejectedValueOnce(refusal).mockRejectedValueOnce(SETTLED);

    await enforceProof('test.csv');

    expect(mocks.client.execute).not.toHaveBeenCalled();
    const [direct, replay] = mocks.client.quoteExecute.mock.calls.map(([options]) => options.calls);
    expect(direct).toHaveLength(1);
    expect(direct[0].to).toBe(USDC);
    expect(replay[0].to).toBe(ROUTER);
    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({
      kind: 'enforce:proof', status: 'REJECTED_BEFORE_SUBMISSION',
    }));
  });

  it('fails when the relay would accept the direct transfer', async () => {
    mocks.client.quoteExecute.mockResolvedValueOnce(quote()).mockRejectedValueOnce(SETTLED);

    await expect(enforceProof('test.csv')).rejects.toThrow('A probe was not refused');

    expect(mocks.recordRun).toHaveBeenCalledWith(mocks.rpc, expect.objectContaining({ status: 'NOT_REFUSED' }));
  });

  it('does not accept an unrelated failure as proof', async () => {
    mocks.client.quoteExecute.mockRejectedValueOnce(new Error('socket hang up')).mockRejectedValueOnce(SETTLED);

    await expect(enforceProof('test.csv')).rejects.toThrow('A probe was not refused');
  });
});

it('revokes when the configured router cannot be validated', async () => {
  values.PINCHECK_ROUTER_ADDRESS = '0x5000000000000000000000000000000000000005';
  mocks.signer.mockReturnValueOnce({ address: WALLET });
  mocks.isValidKey.mockResolvedValue(false);
  mocks.rpc.readContract.mockRejectedValue(new Error('router unavailable'));
  mocks.client.quoteRevokeSession.mockResolvedValue(adminQuote(100_000n));
  mocks.client.revokeSession.mockResolvedValue({
    status: 'revoked', transactionHash: HASH, legs: [{ kind: 'account', status: 'CONFIRMED', transactionHash: HASH }],
  });
  mockBalances([HELD, HELD]);
  mocks.rpc.getBalance.mockResolvedValue(10n ** 18n);

  await revokeSession(async () => '42220');

  expect(mocks.client.revokeSession).toHaveBeenCalledOnce();
});

it('loads only the admin signing key when revoking', async () => {
  mocks.signer.mockReturnValueOnce({ address: WALLET });
  mocks.isValidKey.mockResolvedValue(false);
  mocks.client.quoteRevokeSession.mockResolvedValue(adminQuote(100_000n));
  mocks.client.revokeSession.mockResolvedValue({
    status: 'revoked', transactionHash: HASH, legs: [{ kind: 'account', status: 'CONFIRMED', transactionHash: HASH }],
  });
  mockBalances([HELD, HELD]);
  mocks.rpc.getBalance.mockResolvedValue(10n ** 18n);

  await revokeSession(async () => '42220');

  expect(mocks.signingKey).toHaveBeenCalledWith('ALTANA_ADMIN_PRIVATE_KEY');
  expect(mocks.signingKey).not.toHaveBeenCalledWith('AGENT_SESSION_PRIVATE_KEY');
});
