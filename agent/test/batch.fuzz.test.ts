import { describe, expect, it } from 'vitest';
import { getAddress, zeroAddress } from 'viem';
import { parsePayouts } from '../src/batch.ts';
import { CONTROLLER, USDC } from '../src/config.ts';

const header = 'name,address,amount_usdc,memo';
const cap = 10_000_000n;

function row(address = CONTROLLER, amount = '1.25', name = 'Ada Lovelace', memo = 'March invoice') {
  return `${header}\n${name},${address},${amount},${memo}`;
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('payout CSV edges', () => {
  it('accepts a BOM, CRLF, unicode text, and escaped quotes', () => {
    const csv = `\uFEFF${header}\r\n"José, ""Ada""","${CONTROLLER}",0.000001,"café \u2014 week"\r\n`;
    const parsed = parsePayouts(csv, cap);
    expect(parsed.payouts).toEqual([{ name: 'José, "Ada"', to: CONTROLLER, amount: 1n, memo: 'café \u2014 week' }]);
    expect(parsed.total).toBe(1n);
  });

  it.each([
    ['scientific notation', row(CONTROLLER, '1e-6')],
    ['negative', row(CONTROLLER, '-1')],
    ['overflow', row(CONTROLLER, '9'.repeat(80))],
    ['padded amount', row(CONTROLLER, ' 1.00')],
    ['trailing comma', `${row()},\n`],
    ['duplicate recipient', `${row()}\nSecond,${CONTROLLER},0.50,again`],
    ['blank memo', row(CONTROLLER, '1.00', 'Ada', '   ')],
    ['malformed quote', `${header}\n"Ada,${CONTROLLER},1,memo`],
    ['quote before close', `${header}\nAda" Lovelace,${CONTROLLER},1,memo`],
    ['control character', `${header}\nAda,${CONTROLLER},1,memo\u0007`],
    ['bidi override', `${header}\nAda\u202eme,${CONTROLLER},1,memo`],
    ['null byte', `${row()}\u0000`],
    ['token address', row(USDC)],
    ['zero address', row(getAddress(zeroAddress))],
    ['too many columns', `${row()},extra`],
  ])('rejects %s', (_label, csv) => {
    expect(() => parsePayouts(csv, cap)).toThrow(Error);
  });

  it('keeps accepted payouts inside the cap, unique, and checksummed', () => {
    const random = mulberry32(0x50494e);
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789-_.,;:!?';
    for (let i = 0; i < 200; i++) {
      const length = Math.floor(random() * 80);
      let garbage = '';
      for (let j = 0; j < length; j++) garbage += alphabet[Math.floor(random() * alphabet.length)];
      const samples = [
        garbage,
        `${header}\n${garbage}`,
        `${header}\n"unclosed,${CONTROLLER},1,memo`,
        row(CONTROLLER, `${Math.floor(random() * 5)}.${String(Math.floor(random() * 1_000_000)).padStart(6, '0')}`),
        `${row()}\n${garbage},${CONTROLLER},${random() > 0.5 ? '1.00' : '1e2'},memo`,
      ];
      for (const sample of samples) {
        try {
          const { payouts, total } = parsePayouts(sample, cap);
          const seen = new Set<string>();
          let sum = 0n;
          for (const payout of payouts) {
            expect(payout.amount > 0n && payout.amount < 2n ** 256n).toBe(true);
            expect(payout.to).toBe(getAddress(payout.to));
            expect(payout.to).not.toBe(USDC);
            expect(payout.to).not.toBe(getAddress(zeroAddress));
            expect(payout.name.trim().length).toBeGreaterThan(0);
            expect(payout.memo.trim().length).toBeGreaterThan(0);
            expect(seen.has(payout.to.toLowerCase())).toBe(false);
            seen.add(payout.to.toLowerCase());
            sum += payout.amount;
          }
          expect(sum).toBe(total);
          expect(total <= cap).toBe(true);
          expect(payouts.length).toBeLessThanOrEqual(64);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
        }
      }
    }
  });
});
