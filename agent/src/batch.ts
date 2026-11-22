import { encodeFunctionData, isAddress, type Address } from 'viem';
import { tag } from './attribution.ts';
import { address, TOKEN_ABI, USDC, usdcUnits } from './config.ts';
import { PINCHECK_ABI } from './pins.ts';

export type Payout = { name: string; to: Address; amount: bigint; memo: string };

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
      field += ch;
    }
  }
  return rows;
}

export function parsePayouts(input: string, cap: bigint, sender?: Address) {
  const [headers, ...rows] = csvRows(input.replace(/^\uFEFF/, ''));
  if (headers?.join(',') !== 'name,address,amount_usdc,memo' || rows.length === 0) {
    throw new Error('CSV requires name,address,amount_usdc,memo followed by at least one payout.');
  }
  const payouts = rows.map(([name, recipient, amount, memo, ...rest], index): Payout => {
    const label = `CSV row ${index + 2}`;
    if (!name?.trim() || memo === undefined || rest.length || !recipient || !isAddress(recipient, { strict: true })) {
      throw new Error(`${label} requires four fields and a valid address checksum.`);
    }
    const to = address(recipient, label);
    if (to !== recipient) throw new Error(`${label} requires an EIP-55 checksummed address.`);
    if (to === sender || /^0x0{40}$/.test(to)) throw new Error(`${label} cannot pay the sending or zero address.`);
    return { name, to, amount: usdcUnits(amount, label), memo };
  });
  const total = payouts.reduce((sum, row) => sum + row.amount, 0n);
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
