import { codeFromRepo, fromDataSuffix, toDataSuffix } from '@celo/attribution-tags';
import { describe, expect, it, vi } from 'vitest';
import { zeroAddress } from 'viem';
import { attributionCode, inspectTags, TEST_CODE } from '../src/attribution.ts';
import { buildBatch, parsePayouts } from '../src/batch.ts';
import { CONTROLLER, USDC } from '../src/config.ts';
import { guard } from '../src/guard.ts';
import { redact } from '../src/report.ts';

const suffix = '0x63656c6f5f74657374313233340d0080218021802180218021802180218021';
const csv = 'name,address,amount_usdc,memo\r\n"A, B",' + CONTROLLER + ',1.000001,"work ""done"""';

describe('attribution', () => {
  it('encodes and decodes the supplied vector', () => {
    expect(toDataSuffix(TEST_CODE)).toBe(suffix);
    expect(fromDataSuffix(suffix)).toMatchObject({ codes: [TEST_CODE], schemaId: 0 });
  });
  it('accepts a valid issued code even when it differs from codeFromRepo', () => {
    const slug = 'example/proxypin';
    const issued = 'celo_bfbdb432be74';
    expect(attributionCode({ PROXYPIN_REPO_SLUG: slug, ATTRIBUTION_CODE: issued })).toBe(issued);
    expect(attributionCode({ PROXYPIN_REPO_SLUG: slug, ATTRIBUTION_CODE: codeFromRepo(slug) })).toBe(codeFromRepo(slug));
    expect(codeFromRepo(slug)).not.toBe(issued);
    expect(() => attributionCode({ PROXYPIN_REPO_SLUG: slug, ATTRIBUTION_CODE: TEST_CODE })).toThrow();
    expect(() => attributionCode({ PROXYPIN_REPO_SLUG: slug, ATTRIBUTION_CODE: 'Celo_Bad' })).toThrow();
    expect(() => attributionCode({ PROXYPIN_REPO_SLUG: 'bad', ATTRIBUTION_CODE: issued })).toThrow();
  });
  it('distinguishes a nested marker from an outer tag', async () => {
    const hash = `0x${'ab'.repeat(32)}` as const;
    for (const isOuter of [true, false]) {
      const getTransaction = vi.fn().mockResolvedValue({ input: isOuter ? suffix : suffix + '00' });
      const result = await inspectTags({ getTransaction }, hash);
      expect(result).toMatchObject({ markerAnywhere: true, markerAtEnd: isOuter });
      expect(Boolean(result.verified)).toBe(isOuter);
    }
  });
});

describe('payouts', () => {
  it('validates quoted CSV and encodes a check before transfers with a suffix on each call', () => {
    const { payouts, total } = parsePayouts(csv, 2_000_000n);
    expect(payouts).toEqual([{ name: 'A, B', to: CONTROLLER, amount: 1_000_001n, memo: 'work "done"' }]);
    expect(total).toBe(1_000_001n);
    const batch = buildBatch(CONTROLLER, payouts, TEST_CODE);
    expect(batch[0].to).toBe(CONTROLLER);
    expect(batch[1].to).toBe(USDC);
    expect(batch[0].data.startsWith('0xc23697a8')).toBe(true);
    expect(batch[1].data.startsWith('0xa9059cbb')).toBe(true);
    expect(batch.every(call => call.data.endsWith(suffix.slice(2)))).toBe(true);
  });
  it.each(['0', '-1', '1.0000001', '1e-6', '2.01'])('rejects invalid amount or cap excess for %s', amount => {
    expect(() => parsePayouts(csv.replace('1.000001', amount), 2_000_000n)).toThrow();
  });
  it('rejects malformed fields, checksum errors and unsafe destinations', () => {
    expect(() => parsePayouts(csv.replace(CONTROLLER, CONTROLLER.toLowerCase()), 2_000_000n)).toThrow();
    expect(() => parsePayouts(csv.replace(CONTROLLER, zeroAddress), 2_000_000n)).toThrow();
    expect(() => parsePayouts(csv, 2_000_000n, CONTROLLER)).toThrow();
    expect(() => parsePayouts(csv.slice(0, -1), 2_000_000n)).toThrow();
  });
});

describe('guard and logs', () => {
  it('prints the plan and refuses without env authorization', async () => {
    const plan = vi.fn();
    const prompt = vi.fn();
    await expect(guard(42220, {}, plan, prompt)).rejects.toThrow('PROXYPIN_ALLOW_MAINNET');
    expect(plan).toHaveBeenCalledOnce();
    expect(prompt).not.toHaveBeenCalled();
  });
  it('requires the typed ID and uses a separate testnet flag', async () => {
    await expect(guard(42220, { PROXYPIN_ALLOW_MAINNET: 'yes' }, vi.fn(), async () => '11142220')).rejects.toThrow();
    await expect(guard(11142220, { PROXYPIN_ALLOW_MAINNET: 'yes' }, vi.fn(), async () => '11142220')).rejects.toThrow();
    await expect(guard(11142220, { PROXYPIN_ALLOW_TESTNET: 'yes' }, vi.fn(), async () => '11142220')).resolves.toBeUndefined();
    await expect(guard(42220, { PROXYPIN_ALLOW_MAINNET: 'yes' }, vi.fn(), async () => '42220')).resolves.toBeUndefined();
  });
  it('redacts prefixed and unprefixed long hex while leaving addresses intact', () => {
    expect(redact(`0x${'aa'.repeat(32)} ${'BB'.repeat(33)} ${USDC}`)).toBe(`[redacted] [redacted] ${USDC}`);
  });
});
