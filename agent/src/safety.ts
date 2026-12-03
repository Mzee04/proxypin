import { readFile } from 'node:fs/promises';
import { formatUnits, type Address } from 'viem';
import { parsePayouts } from './batch.ts';
import { address, ROOT, sessionSettings, adminFeeCap } from './config.ts';
import { MAINNET_PROOFS } from './proofs.ts';
import { safeError } from './report.ts';
import type { WalletMetadata } from './state.ts';

export type RouterCheck = {
  bytecodeMatches: boolean;
  sessionRouterOnly: boolean;
  sessionSaved: boolean;
  error?: string;
};

export type SafetyReport = {
  mode: 'v1-atomic-batch' | 'v2-strict-router' | 'router-unverified';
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
  routerCheck?: RouterCheck,
): SafetyReport {
  const rails = [
    'Status reads public configuration only. Neither private key is loaded for this page.',
    'Emergency revoke uses the admin key and data/revoke-target.json. It does not take the payment write lock.',
    'An unresolved payout list blocks another payment of those recipients until it is reconciled, including after the Unix week changes.',
  ];
  let router: Address | undefined;
  let routerError = routerCheck?.error;
  let mode: SafetyReport['mode'] = 'v1-atomic-batch';
  if (values.PINCHECK_ROUTER_ADDRESS?.trim()) {
    try {
      router = address(values.PINCHECK_ROUTER_ADDRESS, 'PinCheckRouter');
    } catch (error) {
      routerError = safeError(error);
    }
    if (router && routerCheck?.bytecodeMatches && routerCheck.sessionRouterOnly) {
      mode = 'v2-strict-router';
      rails.push('v2: the saved session allowlist is only PinCheckRouter.pay, and the deployed router bytecode matches this build.');
    } else {
      mode = 'router-unverified';
      rails.push(routerCheck?.bytecodeMatches && !routerCheck.sessionSaved
        ? 'Router bytecode matches this build. No saved session is available to confirm a router-only allowlist.'
        : routerCheck?.bytecodeMatches
          ? 'The saved session is not limited to PinCheckRouter.pay. Payments stay on the v1 allowlist until a router-only session is granted.'
          : `Router enforcement is not verified. ${routerError ?? 'The deployed code does not match this build.'}`);
    }
  } else {
    rails.push('v1: the live session allowlists PinCheck.check and USDC.transfer in one atomic batch. A session key can still call USDC.transfer directly inside the cap.');
  }
  const distinct = wallet ? wallet.wallet !== wallet.sessionAddress : undefined;
  if (wallet && !distinct) rails.push('The saved admin and session addresses are the same. Create a new key pair before granting.');
  let settings: SafetyReport = {
    mode,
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
        count: parsed.payouts.length,
        totalUSDC: formatUnits(parsed.total, 6),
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
