import { CELO, createClient, signerFromPrivateKey } from '@altananetwork/sdk';
import type { Address } from 'viem';
import { attributionCode } from '../../attribution.ts';
import { address, verifyAltana } from '../../config.ts';
import { assertDeployedRouter } from '../../router.ts';
import { checkerOwner, directContext } from '../direct.ts';
import { ADMIN_FIELD, SESSION_FIELD, signingKey } from '../keys.ts';

async function relayClient(direct: Awaited<ReturnType<typeof directContext>>) {
  const { values } = direct;
  const network = { ...CELO, provisionAlso: [] };
  const identity = {
    name: 'ProxyPin Payroll Agent',
    description: 'Pays contractors in USDC on Celo from an Altana wallet. Every batch starts with an on-chain PinCheck of the token proxy.',
    endpoint: values.PROXYPIN_PUBLIC_URL || `https://github.com/${values.PROXYPIN_REPO_SLUG}`,
  };
  const endpoint = new URL(identity.endpoint);
  if (endpoint.protocol !== 'https:') throw new Error('Use an HTTPS ERC-8004 endpoint.');
  const client = createClient({ chains: [network], agentIdentity: identity });
  return { network, identity, client };
}

/// Revoke uses the admin key and the saved target. It does not depend on the router setting.
export async function revokeRelayContext() {
  const direct = await directContext();
  await verifyAltana(direct.rpc);
  const relay = await relayClient(direct);
  return { ...direct, ...relay, wallet: { address: direct.metadata.wallet } };
}

export async function relayContext() {
  const direct = await directContext();
  const { rpc, values } = direct;
  const code = attributionCode(values);
  const checker = address(values.PINCHECK_ADDRESS, 'PinCheck');
  const router = values.PINCHECK_ROUTER_ADDRESS?.trim()
    ? address(values.PINCHECK_ROUTER_ADDRESS, 'PinCheckRouter') : undefined;
  await Promise.all([
    verifyAltana(rpc),
    checkerOwner(rpc, checker, direct.metadata.wallet),
    router ? assertDeployedRouter(rpc, router, checker) : undefined,
  ]);
  const relay = await relayClient(direct);
  return { ...direct, checker, router, code, ...relay, wallet: { address: direct.metadata.wallet } };
}

export type Context = Awaited<ReturnType<typeof relayContext>>;

export function loadSigner(
  context: { metadata: { wallet: Address; sessionAddress: Address } },
  field: typeof ADMIN_FIELD | typeof SESSION_FIELD,
) {
  const signer = signerFromPrivateKey(signingKey(field));
  const expected = field === ADMIN_FIELD ? context.metadata.wallet : context.metadata.sessionAddress;
  if (signer.address !== expected) throw new Error(`${field} does not match the saved public address.`);
  return signer;
}
