import { describe, expect, it } from 'vitest';
import { getAddress, toFunctionSelector } from 'viem';
import { buildRouterPay, sessionCalls } from '../src/router.ts';
import { publicEnvFrom, readSecretFrom, SECRET_FIELDS } from '../src/config.ts';
import { USDC } from '../src/config.ts';
import { AGENT_ID, NAMED_USER, PAYOUT_TX, PINCHECK_MAINNET } from '../src/proofs.ts';
import { MAINNET_PROOFS } from '../src/proofs.ts';

const admin = `0x${'ab'.repeat(32)}`;
const session = `0x${'cd'.repeat(32)}`;
const source = [
  'CELO_RPC_URL=https://forno.celo.org',
  `ALTANA_ADMIN_PRIVATE_KEY=${admin}`,
  `export AGENT_SESSION_PRIVATE_KEY="${session}"`,
  'SESSION_WEEKLY_CAP_USDC=3',
].join('\n');

describe('key isolation', () => {
  it('returns one secret and keeps both out of the public env', () => {
    expect(readSecretFrom(source, 'ALTANA_ADMIN_PRIVATE_KEY')).toBe(admin);
    expect(readSecretFrom(source, 'AGENT_SESSION_PRIVATE_KEY')).toBe(session);
    expect(SECRET_FIELDS).toEqual(['ALTANA_ADMIN_PRIVATE_KEY', 'AGENT_SESSION_PRIVATE_KEY']);
    const pub = publicEnvFrom(source, {
      ALTANA_ADMIN_PRIVATE_KEY: `0x${'11'.repeat(32)}`,
      AGENT_SESSION_PRIVATE_KEY: `0x${'22'.repeat(32)}`,
      SESSION_WEEKLY_CAP_USDC: '2',
      CELO_RPC_URL: 'https://example.invalid',
    });
    expect(pub.CELO_RPC_URL).toBe('https://example.invalid');
    expect(pub.SESSION_WEEKLY_CAP_USDC).toBe('2');
    expect(JSON.stringify(pub)).not.toContain(admin);
    expect(JSON.stringify(pub)).not.toContain(session);
    expect(JSON.stringify(pub)).not.toContain('11'.repeat(32));
    expect(pub.ALTANA_ADMIN_PRIVATE_KEY).toBeUndefined();
    expect(pub.AGENT_SESSION_PRIVATE_KEY).toBeUndefined();
  });

  it('follows parseEnv for comments and repeated assignments', () => {
    const commented = `ALTANA_ADMIN_PRIVATE_KEY="${admin}" # operator note\nAGENT_SESSION_PRIVATE_KEY=${session} # keep`;
    expect(readSecretFrom(commented, 'ALTANA_ADMIN_PRIVATE_KEY')).toBe(admin);
    expect(readSecretFrom(commented, 'AGENT_SESSION_PRIVATE_KEY')).toBe(session);
    const repeated = `ALTANA_ADMIN_PRIVATE_KEY=\nALTANA_ADMIN_PRIVATE_KEY=${admin}\nAGENT_SESSION_PRIVATE_KEY=${session}`;
    expect(readSecretFrom(repeated, 'ALTANA_ADMIN_PRIVATE_KEY')).toBe(admin);
    expect(readSecretFrom(`ALTANA_ADMIN_PRIVATE_KEY=${admin}\nALTANA_ADMIN_PRIVATE_KEY=\n`, 'ALTANA_ADMIN_PRIVATE_KEY')).toBeUndefined();
  });
});

describe('session permissions', () => {
  const checker = getAddress('0x3000000000000000000000000000000000000003');
  const router = getAddress('0x5000000000000000000000000000000000000005');

  it('keeps the live v1 allowlist unless a router is configured', () => {
    expect(sessionCalls(checker)).toEqual([
      { to: checker, signature: 'check(address)' },
      { to: USDC, signature: 'transfer(address,uint256)' },
    ]);
    expect(sessionCalls(checker, router)).toEqual([
      { to: router, signature: 'pay((address,uint256)[])' },
    ]);
    const call = buildRouterPay(router, [{ name: 'A', to: checker, amount: 1n, memo: 'm' }]);
    expect(call[0].to).toBe(router);
    expect(call[0].data.startsWith(toFunctionSelector('pay((address,uint256)[])'))).toBe(true);
  });
});

describe('mainnet proofs', () => {
  it('keeps the named-user payout, agent id, and deployed PinCheck', () => {
    const hrefs = MAINNET_PROOFS.map(proof => proof.href).join(' ');
    expect(hrefs).toContain(PAYOUT_TX);
    expect(hrefs).toContain(PINCHECK_MAINNET);
    expect(hrefs).toContain(`/agents/celo/${AGENT_ID}`);
    expect(MAINNET_PROOFS.some(proof => proof.label.includes(NAMED_USER))).toBe(true);
    expect(hrefs).toContain('repo.sourcify.dev/42220/');
  });
});
