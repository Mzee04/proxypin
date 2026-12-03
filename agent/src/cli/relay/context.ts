import { CELO, createClient, signerFromPrivateKey } from '@altananetwork/sdk';
import { attributionCode } from '../../attribution.ts';
import { address, USDC, verifyAltana } from '../../config.ts';
import { ROUTER_ABI } from '../../router.ts';
import { checkerOwner, directContext, type Rpc } from '../direct.ts';
import { ADMIN_FIELD, SESSION_FIELD, signingKey } from '../keys.ts';

async function assertRouter(rpc: Rpc, router: ReturnType<typeof address>, checker: ReturnType<typeof address>) {
  const [boundChecker, token] = await Promise.all([
    rpc.readContract({ address: router, abi: ROUTER_ABI, functionName: 'checker' }),
    rpc.readContract({ address: router, abi: ROUTER_ABI, functionName: 'token' }),
  ]);
  if (boundChecker !== checker || token !== USDC) {
    throw new Error('PinCheckRouter token or checker does not match this deployment.');
  }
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
    router ? assertRouter(rpc, router, checker) : undefined,
  ]);
  // The stock Celo entry also provisions Ethereum. Keep authorization on Celo.
  const network = { ...CELO, provisionAlso: [] };
  const identity = {
    name: 'ProxyPin Payroll Agent',
    description: 'Pays contractors in USDC on Celo from an Altana wallet. Every batch starts with an on-chain PinCheck of the token proxy.',
    endpoint: values.PROXYPIN_PUBLIC_URL || `https://github.com/${values.PROXYPIN_REPO_SLUG}`,
  };
  const endpoint = new URL(identity.endpoint);
  if (endpoint.protocol !== 'https:') throw new Error('Use an HTTPS ERC-8004 endpoint.');
  const client = createClient({ chains: [network], agentIdentity: identity });
  return { ...direct, checker, router, code, client, network, identity, wallet: { address: direct.metadata.wallet } };
}

export type Context = Awaited<ReturnType<typeof relayContext>>;

export function loadSigner(context: Context, field: typeof ADMIN_FIELD | typeof SESSION_FIELD) {
  const signer = signerFromPrivateKey(signingKey(field));
  const expected = field === ADMIN_FIELD ? context.metadata.wallet : context.metadata.sessionAddress;
  if (signer.address !== expected) throw new Error(`${field} does not match the saved public address.`);
  return signer;
}
