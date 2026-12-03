import { readFile } from 'node:fs/promises';
import { formatUnits, type Address } from 'viem';
import { parsePayouts } from './batch.ts';
import { address, ROOT, sessionSettings, adminFeeCap } from './config.ts';
import { MAINNET_PROOFS } from './proofs.ts';
import { safeError } from './report.ts';
import type { WalletMetadata } from './state.ts';

export type SafetyReport = {
  mode: 'v1-atomic-batch' | 'v2-strict-router';
  router?: Address;
  routerError?: string;
  weeklyCapUSDC?: string;
  feeCapUSDC?: string;
  adminFeeCapUSDC?: string;
  sessionExpiryHours?: number;
  admin?: Address;
  sessionAddress?: Address;
  keysAreDistinct?: boolean;
  writeLock: boolean;
  revokeLock: boolean;
  rails: string[];
  error?: string;
};

export function safetyReport(
  values: Record<string, string | undefined>,
  wallet: WalletMetadata | undefined,
  locks: { writeLock: boolean; revokeLock: boolean },
): SafetyReport {
  const rails = [
    'Status reads public configuration only. Neither private key is loaded for this page.',
    'Emergency revoke uses the admin key and data/revoke-target.json. It does not take the payment write lock.',
    'A payout batch id is the chain, wallet, token, Unix week, and recipient amounts. A blocking record cannot be paid again.',
  ];
  let router: Address | undefined;
  let routerError: string | undefined;
  if (values.PINCHECK_ROUTER_ADDRESS?.trim()) {
    try {
      router = address(values.PINCHECK_ROUTER_ADDRESS, 'PinCheckRouter');
      rails.push('v2: the session allowlist is only PinCheckRouter.pay. The router calls PinCheck.check before USDC.transferFrom.');
    } catch (error) {
      routerError = safeError(error);
    }
  } else {
    rails.push('v1: the live session allowlists PinCheck.check and USDC.transfer in one atomic batch. A session key can still call USDC.transfer directly inside the cap.');
  }
  const distinct = wallet ? wallet.wallet !== wallet.sessionAddress : undefined;
  if (wallet && !distinct) rails.push('The saved admin and session addresses are the same. Create a new key pair before granting.');
  let settings: SafetyReport = {
    mode: router ? 'v2-strict-router' : 'v1-atomic-batch',
    router, routerError,
    admin: wallet?.wallet,
    sessionAddress: wallet?.sessionAddress,
    keysAreDistinct: distinct,
    ...locks,
    rails,
  };
  try {
    const caps = sessionSettings(values);
    settings = {
      ...settings,
      weeklyCapUSDC: formatUnits(caps.weeklyCap, 6),
      feeCapUSDC: formatUnits(caps.feeCap, 6),
      adminFeeCapUSDC: formatUnits(adminFeeCap(values), 6),
      sessionExpiryHours: caps.hours,
    };
  } catch (error) {
    settings.error = safeError(error);
  }
  return settings;
}

export async function batchPreview(cap: bigint, sender?: Address) {
  const files = [
    ['payouts.csv', false],
    ['payouts.example.csv', true],
  ] as const;
  for (const [name, template] of files) {
    let text: string;
    try {
      text = await readFile(new URL(name, ROOT), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return { source: name, error: safeError(error) };
    }
    try {
      const parsed = parsePayouts(text, cap, sender);
      return {
        source: name,
        template,
        totalUSDC: formatUnits(parsed.total, 6),
        payouts: parsed.payouts.map(row => ({
          name: row.name, to: row.to, amountUSDC: formatUnits(row.amount, 6), memo: row.memo,
        })),
      };
    } catch (error) {
      return {
        source: name,
        template,
        error: safeError(error),
        note: template ? 'The example file is a template. Replace the sample address before paying.' : undefined,
      };
    }
  }
  return { source: 'none', note: 'No payout CSV is present.' };
}

export function proofLinks() {
  return MAINNET_PROOFS;
}
