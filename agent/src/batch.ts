import { encodeFunctionData, isAddress, type Address } from 'viem';
import { tag } from './attribution.ts';
import { address, TOKEN_ABI, USDC, usdcUnits } from './config.ts';
import { PINCHECK_ABI } from './pins.ts';

export type Payout = { name: string; to: Address; amount: bigint; memo: string };

const MAX_CSV_CHARS = 256 * 1024;
const MAX_PAYOUTS = 64;

function rejectUnsafeChar(ch: string) {
  const code = ch.codePointAt(0) ?? 0;
  if (code < 32 || code === 127 || code === 0xfeff ||
      (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
    throw new Error('CSV contains a disallowed control or bidi character.');
  }
}

function csvRows(input: string): string[][] {
  const rows: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i <= input.length; i++) {
    const ch = input[i] ?? '\n';
    if (quoted) {
      if (i === input.length) throw new Error('CSV contains an unclosed quoted field.');
      if (ch === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else {
        rejectUnsafeChar(ch);
        field += ch;
      }
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      fields.push(field);
      field = '';
      closed = false;
      if (ch !== ',') {
        if (fields.some(Boolean) || fields.length > 1) rows.push(fields);
        fields = [];
        if (ch === '\r' && input[i + 1] === '\n') i++;
      }
    } else if (ch === '"' && field === '' && !closed) {
      quoted = true;
    } else if (closed || ch === '"') {
      throw new Error('CSV contains an invalid quoted field.');
    } else {
      rejectUnsafeChar(ch);
      field += ch;
    }
  }
  return rows;
}

export function parsePayouts(input: string, cap: bigint, sender?: Address, extraForbidden: readonly Address[] = []) {
  if (input.length > MAX_CSV_CHARS) throw new Error('CSV exceeds the 256 KiB limit.');
  if (input.includes('\0')) throw new Error('CSV contains a null byte.');
  const [headers, ...rows] = csvRows(input.replace(/^\uFEFF/, ''));
  if (headers?.join(',') !== 'name,address,amount_usdc,memo' || rows.length === 0) {
    throw new Error('CSV requires name,address,amount_usdc,memo followed by at least one payout.');
  }
  if (rows.length > MAX_PAYOUTS) throw new Error(`CSV has more than ${MAX_PAYOUTS} payouts.`);
  const forbidden = new Set([USDC, ...extraForbidden, ...(sender ? [sender] : [])].map(item => item.toLowerCase()));
  const seen = new Set<string>();
  const payouts = rows.map(([name, recipient, amount, memo, ...rest], index): Payout => {
    const label = `CSV row ${index + 2}`;
    if (!name?.trim() || memo === undefined || !memo.trim() || rest.length || !recipient || !isAddress(recipient, { strict: true })) {
      throw new Error(`${label} requires four fields and a valid address checksum.`);
    }
    const to = address(recipient, label);
    if (to !== recipient) throw new Error(`${label} requires an EIP-55 checksummed address.`);
    if (/^0x0{40}$/.test(to) || forbidden.has(to.toLowerCase())) {
      throw new Error(`${label} cannot pay the sending, token, or zero address.`);
    }
    const key = to.toLowerCase();
    if (seen.has(key)) throw new Error(`${label} repeats a recipient.`);
    seen.add(key);
    return { name, to, amount: usdcUnits(amount, label), memo };
  });
  const total = payouts.reduce((sum, row) => {
    const next = sum + row.amount;
    if (next >= 2n ** 256n) throw new Error('Payout total exceeds uint256.');
    return next;
  }, 0n);
  if (total > cap) throw new Error('Payout total exceeds the configured USDC cap.');
  return { payouts, total };
}

export function buildBatch(checker: Address, payouts: readonly Payout[], code?: string, pinToken: Address = USDC) {
  return [
    { to: checker, data: tag(encodeFunctionData({ abi: PINCHECK_ABI, functionName: 'check', args: [pinToken] }), code) },
    ...payouts.map(({ to, amount }) => ({
      to: USDC,
      data: tag(encodeFunctionData({ abi: TOKEN_ABI, functionName: 'transfer', args: [to, amount] }), code),
    })),
  ];
}
