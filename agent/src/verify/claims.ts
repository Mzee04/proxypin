/// Public Celo mainnet facts that `npm run verify` checks. Nothing here is a secret.
/// Every transaction hash quoted in README.md, DEMO.md, docs/index.html and agent/src/proofs.ts must appear in TX_CLAIMS
/// (agent/test/verify.test.ts enforces this), so a judge can re-check each one without keys.
import type { Address, Hex } from 'viem';

export const CHAIN_ID = 42220;
export const WALLET: Address = '0xe64FAA6682f6adeaC39323B05094CEE843Fe9718';
export const PINCHECK: Address = '0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19';
export const ROUTER: Address = '0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD';
export const USDC: Address = '0xcebA9300f2b948710d2653dD7B07f33A8B32118C';
export const USDT: Address = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e';
export const KEYSTORE: Address = '0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c';
export const ORCHESTRATOR: Address = '0xaf140d0416a994aebb3fa6212b16ce6700f09751';
export const IDENTITY: Address = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
export const AGENT_ID = 10235n;
export const DEMO_RECIPIENT: Address = '0xc4084949C8d5Be40d111665f579f6556cD4618cF';
export const NAMED_USER_RECIPIENT: Address = '0x150d208025B6785B77c557e31dD8051eA3d91364';
export const TAG_NEW = 'celo_bfbdb432be74';
export const TAG_OLD = 'celo_036f1d881df3';
export const PAY_SELECTOR: Hex = '0x3526f65b';
export const ALREADY_SETTLED_SELECTOR: Hex = '0xb196a44a';

export type SessionKey = { label: string; address: Address; keyId: Hex; expiry: number; live: boolean; grantTx: Hex; revokeTx?: Hex };

/// The live session key is v3. v1 and v2 are superseded and were revoked on-chain.
export const SESSION_KEYS: SessionKey[] = [
  {
    label: 'v3 router session (live)', address: '0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4',
    keyId: '0x4a5c0c21e07b9ae304743a5a56f5516a1fbceb2a2d436717f19eb3dd57f90283', expiry: 1797616613, live: true,
    grantTx: '0x5a4eb1e21e8615381080da1c50cf8103b3bccb7e0e10892235985f26e21fe970',
  },
  {
    label: 'v2 router session (superseded, revoked)', address: '0x17D02d17f7D711c576127ae1fCE24D45c8c74586',
    keyId: '0xc6994fa861ac1968266cebf55a128c0356b035c2c53864e5a3d033dc2ae3cdf2', expiry: 1796623665, live: false,
    grantTx: '0xd002016e645f4522bd9c1cc39cdb167e01a0b7d1ed1986595c8a5b4d649e24be',
    revokeTx: '0x43c3439851a9cd08e9f09e9e0ff839784d4286b6b5fab62f3d1efc0d11cf5d73',
  },
  {
    label: 'v1 check+transfer session (superseded, revoked)', address: '0xCa44Fb689D6FFE83006dbDA8415529418E3De590',
    keyId: '0x9ca0b80241b48a1c02c1a6fcea077db694479f0f20e086fcd61bee63dbcc9209', expiry: 1796589681, live: false,
    grantTx: '0x3ddc9bde15ffc2ad8ccd6af0851182ac266346336e766322d32178e67e580853',
    revokeTx: '0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32',
  },
];
export const LIVE_SESSION = SESSION_KEYS[0];

export type Tag = { code: string; at: 'end' | 'inner' } | 'none';
export type Expect =
  | { kind: 'create'; address: Address }
  | { kind: 'pinSet'; token: Address }
  | { kind: 'approval'; spender: Address; value: bigint }
  | { kind: 'celo'; to: Address; value: bigint }
  | { kind: 'payout'; to: Address; amount: bigint; router: boolean }
  | { kind: 'grant'; key: Address }
  | { kind: 'revoke'; key: Address }
  | { kind: 'identity'; agentId: bigint };

export type TxClaim = { hash: Hex; label: string; era: 'v1' | 'v2' | 'v3'; direct: boolean; tag: Tag; expect: Expect };

const key = (label: string) => SESSION_KEYS.find(k => k.label.startsWith(label))!.address;

export const TX_CLAIMS: TxClaim[] = [
  { hash: '0xf3e8d449d983a2723454b244878541ce741d78b7d9a18f97a88ad34c419a987d', label: 'Deploy PinCheck', era: 'v1', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'create', address: PINCHECK } },
  { hash: '0xffa28d3e4aa70fcb434395fc630ffdd5674051f311359053fb8afaceef8760bf', label: 'Set USDC pin', era: 'v1', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'pinSet', token: USDC } },
  { hash: '0x102ec99c7c3a223f8e084e24891eab3551903bf50dada99d15c9bf134aae5cbf', label: 'Deliberately mismatched USD₮ demo pin', era: 'v1', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'pinSet', token: USDT } },
  { hash: '0x3ddc9bde15ffc2ad8ccd6af0851182ac266346336e766322d32178e67e580853', label: 'v1 session grant (superseded)', era: 'v1', direct: false,
    tag: 'none', expect: { kind: 'grant', key: key('v1') } },
  { hash: '0x9422c13a1a14a7fc8e10184d3f677b7ef4255a7713a70dbe657ed17574332a9a', label: 'ERC-8004 identity registration', era: 'v1', direct: false,
    tag: 'none', expect: { kind: 'identity', agentId: AGENT_ID } },
  { hash: '0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594', label: 'Named-user payout, 2.00 USDC to @porshtohbad', era: 'v1', direct: false,
    tag: { code: TAG_OLD, at: 'inner' }, expect: { kind: 'payout', to: NAMED_USER_RECIPIENT, amount: 2_000_000n, router: false } },
  { hash: '0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32', label: 'v1 session revoke', era: 'v1', direct: false,
    tag: 'none', expect: { kind: 'revoke', key: key('v1') } },
  { hash: '0x807a48a7f50571ef22e738321c0fdf3c7a2a2fbc14fa6f67ac275e278791d3de', label: 'Deploy PinCheckRouter', era: 'v2', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'create', address: ROUTER } },
  { hash: '0xed81bfd5a3dc01e1c7eb0c2053223315e7b7fae594c9336cca1867bec9a344de', label: 'USDC.approve(router, 3 USDC)', era: 'v2', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'approval', spender: ROUTER, value: 3_000_000n } },
  { hash: '0x459f1ff65a907f745afcdc4845655666382a328132d03cdba5584c49f35564c1', label: 'Owner router.pay 0.01 USDC', era: 'v2', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'payout', to: DEMO_RECIPIENT, amount: 10_000n, router: true } },
  { hash: '0xe1496c58d7452b2fcb4de0f8d1feecd7115b023ddc43fbd8b766ffe57b3887c0', label: 'Tagged 1 CELO transfer', era: 'v2', direct: true,
    tag: { code: TAG_OLD, at: 'end' }, expect: { kind: 'celo', to: DEMO_RECIPIENT, value: 10n ** 18n } },
  { hash: '0xd002016e645f4522bd9c1cc39cdb167e01a0b7d1ed1986595c8a5b4d649e24be', label: 'v2 router session grant (superseded)', era: 'v2', direct: false,
    tag: 'none', expect: { kind: 'grant', key: key('v2') } },
  { hash: '0x58cd8e0d9bab9b425182fdff0c625773c1f16c1b446afa62bba7419522726eb6', label: 'v2 session router.pay 0.005 USDC', era: 'v2', direct: false,
    tag: { code: TAG_OLD, at: 'inner' }, expect: { kind: 'payout', to: DEMO_RECIPIENT, amount: 5_000n, router: true } },
  { hash: '0xee8d4ad4e2589eb2d5eefffd2249734ad3a12e0cce910676fb46c3032fa9418e', label: 'Owner router.pay 0.006 USDC (Loops tag)', era: 'v3', direct: true,
    tag: { code: TAG_NEW, at: 'end' }, expect: { kind: 'payout', to: DEMO_RECIPIENT, amount: 6_000n, router: true } },
  { hash: '0xaae36152ba19b72e640f77b974f60e952968fbae93a47b2561793263996bf911', label: 'Tagged 0.01 CELO transfer (Loops tag)', era: 'v3', direct: true,
    tag: { code: TAG_NEW, at: 'end' }, expect: { kind: 'celo', to: DEMO_RECIPIENT, value: 10n ** 16n } },
  { hash: '0x43c3439851a9cd08e9f09e9e0ff839784d4286b6b5fab62f3d1efc0d11cf5d73', label: 'v2 session revoke', era: 'v3', direct: false,
    tag: 'none', expect: { kind: 'revoke', key: key('v2') } },
  { hash: '0x5a4eb1e21e8615381080da1c50cf8103b3bccb7e0e10892235985f26e21fe970', label: 'v3 session grant (live key)', era: 'v3', direct: false,
    tag: 'none', expect: { kind: 'grant', key: key('v3') } },
  { hash: '0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd', label: 'v3 session router.pay 0.007 USDC (live key)', era: 'v3', direct: false,
    tag: { code: TAG_NEW, at: 'inner' }, expect: { kind: 'payout', to: DEMO_RECIPIENT, amount: 7_000n, router: true } },
];

/// Replay proof: the v3 session payout list, simulated from the wallet at the block after it settled.
/// Archive state makes this re-checkable forever, not only inside the same Unix week.
export const REPLAY = {
  payouts: [{ to: DEMO_RECIPIENT, amount: 7_000n }],
  settledTx: '0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd' as Hex,
  blockAfter: 84506323n,
};

export const celoscanTx = (hash: string) => `https://celoscan.io/tx/${hash}`;
export const celoscanAddress = (address: string) => `https://celoscan.io/address/${address}`;
