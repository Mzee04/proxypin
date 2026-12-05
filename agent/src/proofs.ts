/// Public mainnet facts already recorded in the README. These strings are display links, not deployment inputs.
/// The live session key is v3 (0xA04fc4…). The v1 key 0xCa44Fb… and the v2 key 0x17D02d… are superseded and revoked on-chain.
/// `npm run verify` re-checks every value here against Celo mainnet without keys (see agent/src/verify/claims.ts).
import { LIVE_SESSION, ROUTER, SESSION_KEYS } from './verify/claims.ts';

export const PINCHECK_MAINNET = '0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19';
export const ROUTER_MAINNET = ROUTER;
export const WALLET_MAINNET = '0xe64FAA6682f6adeaC39323B05094CEE843Fe9718';
/// Live v3 router session key: allowlist PinCheckRouter.pay only, 3 USDC per Altana week, expires 2026-12-18 18:56 WAT.
export const SESSION_MAINNET = LIVE_SESSION.address;
/// Superseded v1 session key (PinCheck.check + USDC.transfer allowlist). Revoked; it signed the named-user payout.
export const SESSION_V1_SUPERSEDED = SESSION_KEYS.find(key => key.label.startsWith('v1'))!.address;
/// Superseded v2 router session key. Revoked before the v3 grant.
export const SESSION_V2_SUPERSEDED = SESSION_KEYS.find(key => key.label.startsWith('v2'))!.address;
export const NAMED_USER = '@porshtohbad';
export const NAMED_USER_RECIPIENT = '0x150d208025B6785B77c557e31dD8051eA3d91364';
export const AGENT_ID = '10235';
export const PAYOUT_TX = '0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594';

export type MainnetProof = { label: string; href: string; detail: string };

const tx = (hash: string) => `https://celoscan.io/tx/${hash}`;
const address = (value: string) => `https://celoscan.io/address/${value}`;

export const MAINNET_PROOFS: MainnetProof[] = [
  { label: 'Altana wallet', href: address(WALLET_MAINNET), detail: WALLET_MAINNET },
  { label: 'PinCheck', href: address(PINCHECK_MAINNET), detail: 'Deployed checker, interface unchanged' },
  { label: 'PinCheckRouter', href: address(ROUTER_MAINNET), detail: 'pay() runs PinCheck.check(USDC) then transferFrom' },
  { label: 'Sourcify exact match', href: `https://repo.sourcify.dev/42220/${PINCHECK_MAINNET}`, detail: 'Celo mainnet 42220' },
  { label: `ERC-8004 agent ${AGENT_ID}`, href: `https://8004scan.io/agents/celo/${AGENT_ID}`, detail: 'Registered from the wallet' },
  { label: 'v3 session grant (live key)', href: tx(LIVE_SESSION.grantTx), detail: `Session key ${SESSION_MAINNET}, router.pay only, 3 USDC/week, expires 2026-12-18 18:56 WAT` },
  { label: 'v3 session payout (live key)', href: tx('0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd'), detail: '0.007 USDC via router.pay, inner tag celo_bfbdb432be74' },
  { label: 'Owner router.pay (Loops tag)', href: tx('0xee8d4ad4e2589eb2d5eefffd2249734ad3a12e0cce910676fb46c3032fa9418e'), detail: 'celo_bfbdb432be74 at end of input' },
  { label: 'Deploy PinCheck', href: tx('0xf3e8d449d983a2723454b244878541ce741d78b7d9a18f97a88ad34c419a987d'), detail: 'Attribution celo_036f1d881df3 at end of input' },
  { label: 'Set USDC pin', href: tx('0xffa28d3e4aa70fcb434395fc630ffdd5674051f311359053fb8afaceef8760bf'), detail: 'Attribution verified' },
  { label: 'v1 session grant (superseded)', href: tx('0x3ddc9bde15ffc2ad8ccd6af0851182ac266346336e766322d32178e67e580853'), detail: `Superseded v1 key ${SESSION_V1_SUPERSEDED}, revoked` },
  { label: 'ERC-8004 registration', href: tx('0x9422c13a1a14a7fc8e10184d3f677b7ef4255a7713a70dbe657ed17574332a9a'), detail: `Agent ${AGENT_ID}` },
  { label: `Payout to ${NAMED_USER}`, href: tx(PAYOUT_TX), detail: `2.00 USDC to ${NAMED_USER_RECIPIENT} (signed by the superseded v1 key)` },
  { label: 'Mismatched USD₮ pin', href: tx('0x102ec99c7c3a223f8e084e24891eab3551903bf50dada99d15c9bf134aae5cbf'), detail: 'Deliberate mismatch demo' },
  { label: 'v1 session revoke', href: tx('0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32'), detail: `isValidKey = false for ${SESSION_V1_SUPERSEDED}` },
];
