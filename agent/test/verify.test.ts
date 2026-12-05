import { readFileSync } from 'node:fs';
import { toDataSuffix } from '@celo/attribution-tags';
import { concatHex, encodeFunctionData, keccak256, parseAbi, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { MAINNET_PROOFS, SESSION_MAINNET } from '../src/proofs.ts';
import { LIVE_SESSION, PINCHECK, SESSION_KEYS, TX_CLAIMS, USDC, WALLET, ORCHESTRATOR, DEMO_RECIPIENT, ROUTER } from '../src/verify/claims.ts';
import { evaluateTx, findTags, sessionKeyFromInput, verifyAll } from '../src/verify/checks.ts';

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const DOCS = ['README.md', 'DEMO.md', 'docs/index.html', 'agent/src/proofs.ts'];

describe('verify: attribution parsing', () => {
  it('finds a suffix at the end of the input and inside a nested call', () => {
    const inner = concatHex(['0x3526f65b', '0x' + '00'.repeat(64) as Hex, toDataSuffix('celo_bfbdb432be74')]);
    const outer = concatHex(['0xdeadbeef', inner, '0x' + '11'.repeat(32) as Hex]);
    expect(findTags(concatHex(['0x1234', toDataSuffix('celo_036f1d881df3')]))).toEqual([{ code: 'celo_036f1d881df3', at: 'end' }]);
    expect(findTags(outer)).toEqual([{ code: 'celo_bfbdb432be74', at: 'inner' }]);
    expect(findTags('0x1234')).toEqual([]);
  });

  it('recovers the session key address registered in grant calldata', () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const keyId = keccak256(account.publicKey);
    const input = concatHex(['0xabcdef01', '0x' + '00'.repeat(31) + '41' as Hex, account.publicKey, '0x' + '00'.repeat(31) as Hex]);
    expect(sessionKeyFromInput(input, keyId)).toBe(account.address);
    expect(sessionKeyFromInput(input, keccak256('0x01'))).toBeUndefined();
  });
});

describe('verify: transaction evaluation', () => {
  const events = parseAbi([
    'event PinChecked(address indexed token, address indexed impl, uint256 blockNumber)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
  ]);
  const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
  const claim = { ...TX_CLAIMS.find(c => c.label.startsWith('Named-user'))! };
  const input = concatHex([encodeFunctionData({ abi: parseAbi(['function execute(bytes)']), functionName: 'execute', args: [toDataSuffix('celo_036f1d881df3')] })]);
  const logs = (amount: bigint) => [
    { address: PINCHECK, topics: [keccak256(new TextEncoder().encode('PinChecked(address,address,uint256)')), pad(USDC), pad(ROUTER)], data: pad('0x01'), logIndex: 1 },
    { address: USDC, topics: [keccak256(new TextEncoder().encode('Transfer(address,address,uint256)')), pad(WALLET), pad(claim.expect.kind === 'payout' ? claim.expect.to : DEMO_RECIPIENT)], data: pad(`0x${amount.toString(16)}`), logIndex: 2 },
  ] as never;
  void events;

  it('passes a matching payout and fails a wrong amount', () => {
    const tx = { from: '0x0000000000000000000000000000000000000001', to: ORCHESTRATOR, input, value: 0n } as never;
    const ok = evaluateTx(claim, tx, { status: 'success', blockNumber: 1n, contractAddress: null, logs: logs(2_000_000n) } as never);
    expect(ok.every(c => c.pass)).toBe(true);
    const bad = evaluateTx(claim, tx, { status: 'success', blockNumber: 1n, contractAddress: null, logs: logs(1n) } as never);
    expect(bad.some(c => !c.pass)).toBe(true);
    const reverted = evaluateTx(claim, tx, { status: 'reverted', blockNumber: 1n, contractAddress: null, logs: logs(2_000_000n) } as never);
    expect(reverted.find(c => c.name === 'receipt status')!.pass).toBe(false);
  });
});

describe('verify: documentation consistency', () => {
  it('lists every Celoscan transaction link from the docs in the keyless verifier', () => {
    const claimed = new Set(TX_CLAIMS.map(c => c.hash.toLowerCase()));
    for (const file of DOCS) {
      for (const match of read(file).matchAll(/celoscan\.io\/tx\/(0x[0-9a-fA-F]{64})/g)) {
        expect(claimed.has(match[1].toLowerCase()), `${file}: ${match[1]}`).toBe(true);
      }
    }
    for (const proof of MAINNET_PROOFS) {
      const hash = proof.href.match(/\/tx\/(0x[0-9a-f]{64})/i)?.[1];
      if (hash) expect(claimed.has(hash.toLowerCase()), proof.label).toBe(true);
    }
  });

  it('uses the live v3 session key everywhere and labels older keys as superseded', () => {
    expect(SESSION_MAINNET).toBe(LIVE_SESSION.address);
    expect(LIVE_SESSION.address).toBe('0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4');
    for (const file of ['README.md', 'docs/index.html', 'DEMO.md']) expect(read(file)).toContain(LIVE_SESSION.address);
    for (const old of SESSION_KEYS.filter(k => !k.live)) {
      for (const file of DOCS) {
        for (const line of read(file).split('\n').filter(l => l.includes(old.address))) {
          expect(/superseded|revoked|v1|v2|earlier/i.test(line), `${file}: ${line.slice(0, 120)}`).toBe(true);
        }
      }
    }
  });
});

describe.skipIf(process.env.PROXYPIN_NETWORK_TESTS !== 'yes')('verify: Celo mainnet (keyless)', () => {
  it('passes every check', async () => {
    const report = await verifyAll();
    expect(report.checks.filter(c => !c.pass)).toEqual([]);
  }, 120_000);
});
