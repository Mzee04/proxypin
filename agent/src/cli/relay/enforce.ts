import { readFile } from 'node:fs/promises';
import { deserializeSession } from '@altananetwork/sdk';
import { encodeFunctionData, type Address, type Hex } from 'viem';
import { parsePayouts } from '../../batch.ts';
import { sessionSettings, TOKEN_ABI, USDC } from '../../config.ts';
import { permissionRefusal, pinErrorName } from '../../errors.ts';
import { json, safeError } from '../../report.ts';
import { isValidKey, recordRun, savedSession } from '../../state.ts';
import { buildRouterPay } from '../../router.ts';
import { SESSION_FIELD } from '../keys.ts';
import { loadSigner, relayContext } from './context.ts';

const ALREADY_SETTLED = '0xb196a44a';

/// Router-mode enforcement proof. Quotes calls with the live session key and never submits them.
/// 1. A direct `USDC.transfer` is outside the session allowlist and must be refused.
/// 2. Replaying a payout list that already settled this Unix week must be refused by the router.
export async function enforceProof(path: string) {
  const context = await relayContext();
  const { rpc, values, client, router, wallet, chainId } = context;
  if (!router) throw new Error('Set PINCHECK_ROUTER_ADDRESS. The enforcement proof applies to the v2 router session.');
  const stored = await savedSession();
  if (stored.walletAddress !== wallet.address) throw new Error('Saved session belongs to another wallet.');
  if (!await isValidKey(rpc, stored)) throw new Error('The KeyStore session key is invalid. Grant a session first.');
  const allowed = (stored.permissions.calls ?? []).map(call => JSON.stringify(call));
  const session = deserializeSession(stored, loadSigner(context, SESSION_FIELD));
  const { payouts } = parsePayouts(await readFile(path, 'utf8'), sessionSettings(values).weeklyCap, wallet.address, [router]);
  const recipient: Address = payouts[0].to;

  const probes: { name: string; calls: { to: Address; data: Hex }[]; accepted: (reason: string, error: unknown) => boolean }[] = [{
    name: 'direct USDC.transfer by the session key',
    calls: [{ to: USDC, data: encodeFunctionData({ abi: TOKEN_ABI, functionName: 'transfer', args: [recipient, 1n] }) }],
    accepted: (_reason, error) => permissionRefusal(error),
  }, {
    name: 'router.pay replay of a payout list that already settled this Unix week',
    calls: buildRouterPay(router, payouts),
    accepted: reason => reason.includes(ALREADY_SETTLED),
  }];

  const results: { probe: string; refused: boolean; reason: string }[] = [];
  for (const probe of probes) {
    let reason = 'The relay quoted this call. It would have been submitted.';
    let refused = false;
    try {
      await client.quoteExecute({ chainId, session, calls: probe.calls, feeToken: USDC });
    } catch (error) {
      const raw = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? '')}` : '';
      const text = raw.replace(/(0x[\da-f]{8})[\da-f]{56,}/gi, '$1');
      reason = pinErrorName(error) ? `PinCheck error ${pinErrorName(error)}`
        : text.includes(ALREADY_SETTLED) ? `PinCheckRouter reverted with AlreadySettled (${ALREADY_SETTLED})` : safeError(error);
      refused = probe.accepted(`${reason} ${text}`, error);
    }
    results.push({ probe: probe.name, refused, reason: reason.slice(0, 300) });
  }
  const detail = { sessionAllowlist: allowed, session: stored.publicKey, results };
  console.log(json(detail));
  const ok = results.every(result => result.refused);
  await recordRun(rpc, { kind: 'enforce:proof', status: ok ? 'REJECTED_BEFORE_SUBMISSION' : 'NOT_REFUSED', detail });
  if (!ok) throw new Error('A probe was not refused. Review the session allowlist.');
}
