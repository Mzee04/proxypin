/// Read-only verification of ProxyPin's public Celo mainnet claims. No keys, no .env, no signing.
import { getKeys as accountKeys } from '@altananetwork/sdk';
import {
  createPublicClient, decodeEventLog, getAddress, http, isAddressEqual, keccak256, parseAbi,
  type Address, type Hex, type Log, type PublicClient, type Transaction, type TransactionReceipt,
} from 'viem';
import { publicKeyToAddress } from 'viem/accounts';
import { celo } from 'viem/chains';
import {
  ALREADY_SETTLED_SELECTOR, AGENT_ID, CHAIN_ID, IDENTITY, KEYSTORE, LIVE_SESSION, ORCHESTRATOR, PAY_SELECTOR, PINCHECK,
  REPLAY, ROUTER, SESSION_KEYS, TX_CLAIMS, USDC, WALLET, celoscanAddress, celoscanTx, type TxClaim,
} from './claims.ts';

export const DEFAULT_RPCS = ['https://forno.celo.org', 'https://rpc.ankr.com/celo', 'https://celo.drpc.org'];
const MARKER = '80218021802180218021802180218021';

const EVENTS = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
  'event PinChecked(address indexed token, address indexed impl, uint256 blockNumber)',
  'event PinSet(address indexed token, (address impl, address admin, bytes32 proxyCodehash, bytes32 implCodehash, bool active) pin)',
  'event PayoutSent(bytes32 indexed batchId, address indexed to, uint256 amount)',
  'event BatchSettled(bytes32 indexed batchId, address indexed payer, uint256 week, uint256 total, uint256 count)',
  'event KeyRegistered(address indexed user, bytes32 indexed keyId, address indexed validator, uint40 expiry, bool isRoot)',
  'event KeyRevoked(address indexed user, bytes32 indexed keyId)',
]);
const ERC721_TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']);
const READS = parseAbi([
  'function checker() view returns (address)',
  'function token() view returns (address)',
  'function settled(bytes32) view returns (bool)',
  'function pay((address to, uint256 amount)[] payouts) returns (bytes32)',
  'error AlreadySettled(bytes32 batchId)',
  'function pins(address) view returns (address impl, address admin, bytes32 proxyCodehash, bytes32 implCodehash, bool active)',
  'function check(address token)',
  'function implementation() view returns (address)',
  'function admin() view returns (address)',
  'function getKeys(address user) view returns (bytes32[])',
  'function getPublicKey(address user, bytes32 keyId) view returns (bytes)',
  'function isValidKey(address user, bytes32 keyId) view returns (bool)',
  'function ownerOf(uint256) view returns (address)',
  'function canExecutePackedInfos(bytes32 keyHash) view returns (bytes32[])',
  'function spendInfos(bytes32 keyHash) view returns ((address token, uint8 period, uint256 limit, uint256 spent, uint256 lastUpdated, uint256 currentSpent, uint256 current)[])',
]);

export type Check = { group: string; name: string; pass: boolean; detail: string; link?: string };

export type FoundTag = { code: string; at: 'end' | 'inner' };

/// Finds every ERC-8021 schema-0 suffix in calldata, at the end of the input or inside a nested call.
export function findTags(input: Hex): FoundTag[] {
  const body = input.slice(2).toLowerCase();
  const found: FoundTag[] = [];
  for (let i = body.indexOf(MARKER); i >= 0; i = body.indexOf(MARKER, i + 1)) {
    if (i % 2 || i < 4) continue;
    if (body.slice(i - 2, i) !== '00') continue; // schema id 0
    const length = parseInt(body.slice(i - 4, i - 2), 16);
    const start = i - 4 - length * 2;
    if (start < 0) continue;
    const code = Buffer.from(body.slice(start, i - 4), 'hex').toString('latin1');
    if (!/^[a-z0-9_,]+$/.test(code)) continue;
    found.push({ code, at: i + MARKER.length === body.length ? 'end' : 'inner' });
  }
  return found;
}

/// Finds the SEC1 session public key inside a grant transaction's calldata whose keccak256 is `keyId`.
export function sessionKeyFromInput(input: Hex, keyId: Hex): Address | undefined {
  const body = input.slice(2).toLowerCase();
  for (let i = body.indexOf('04'); i >= 0 && i + 130 <= body.length; i = body.indexOf('04', i + 1)) {
    if (i % 2) continue;
    const candidate = `0x${body.slice(i, i + 130)}` as Hex;
    if (keccak256(candidate) !== keyId.toLowerCase()) continue;
    return publicKeyToAddress(candidate);
  }
  return undefined;
}

function decode(log: Log) {
  try {
    return decodeEventLog({ abi: EVENTS, data: log.data, topics: log.topics });
  } catch {
    return undefined;
  }
}

const same = (a: string | undefined, b: string) => !!a && isAddressEqual(a as Address, b as Address);
const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-4)}`;

/// Pure: evaluates one claimed transaction against its fetched transaction and receipt.
export function evaluateTx(claim: TxClaim, tx: Pick<Transaction, 'from' | 'to' | 'input' | 'value'>, receipt: Pick<TransactionReceipt, 'status' | 'blockNumber' | 'contractAddress' | 'logs'>): Check[] {
  const group = `${claim.label} ${short(claim.hash)}`;
  const link = celoscanTx(claim.hash);
  const out: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => out.push({ group, name, pass, detail, link });

  add('receipt status', receipt.status === 'success', `${receipt.status}, block ${receipt.blockNumber}`);
  if (claim.direct) add('sent by the Altana wallet', same(tx.from, WALLET), `from ${tx.from}`);
  else add('relayed through the Altana Orchestrator', same(tx.to ?? undefined, ORCHESTRATOR), `to ${tx.to}`);

  const tags = findTags(tx.input);
  if (claim.tag === 'none') {
    add('attribution', tags.length === 0, tags.length ? `unexpected ${tags.map(t => `${t.code}@${t.at}`).join(', ')}` : 'none expected (relay-built outer transaction)');
  } else {
    const want = claim.tag;
    const hit = tags.some(t => t.code === want.code && t.at === want.at);
    add(`celo_ attribution suffix (${want.at === 'end' ? 'end of input' : 'inner router/batch call'})`, hit,
      tags.length ? tags.map(t => `${t.code}@${t.at}`).join(', ') : 'no ERC-8021 suffix found');
  }

  const events = receipt.logs.map(log => ({ log, event: decode(log) }));
  const expect = claim.expect;
  switch (expect.kind) {
    case 'create':
      add('contract created at the claimed address', same(receipt.contractAddress ?? undefined, expect.address), `created ${receipt.contractAddress}`);
      break;
    case 'pinSet': {
      const hit = events.find(e => same(e.log.address, PINCHECK) && e.event?.eventName === 'PinSet' && same((e.event.args as { token: string }).token, expect.token));
      add(`PinCheck.PinSet for ${expect.token}`, !!hit, hit ? 'PinSet emitted by PinCheck' : 'no PinSet for that token');
      break;
    }
    case 'approval': {
      const hit = events.find(e => same(e.log.address, USDC) && e.event?.eventName === 'Approval');
      const args = hit?.event?.args as { owner: string; spender: string; value: bigint } | undefined;
      add('USDC Approval(wallet → router, cap)', !!args && same(args.owner, WALLET) && same(args.spender, expect.spender) && args.value === expect.value,
        args ? `${args.owner} → ${args.spender}, ${args.value}` : 'no Approval');
      break;
    }
    case 'celo':
      add('native CELO value to recipient', same(tx.to ?? undefined, expect.to) && tx.value === expect.value, `to ${tx.to}, value ${tx.value} wei`);
      break;
    case 'payout': {
      const pin = events.find(e => same(e.log.address, PINCHECK) && e.event?.eventName === 'PinChecked' && same((e.event.args as { token: string }).token, USDC));
      const transfer = events.find(e => {
        if (!same(e.log.address, USDC) || e.event?.eventName !== 'Transfer') return false;
        const a = e.event.args as { from: string; to: string; value: bigint };
        return same(a.from, WALLET) && same(a.to, expect.to) && a.value === expect.amount;
      });
      add('PinCheck.check(USDC) passed in this transaction', !!pin, pin ? `PinChecked(USDC, impl ${(pin.event!.args as { impl: string }).impl})` : 'no PinChecked event');
      add(`USDC moved wallet → ${expect.to}, ${Number(expect.amount) / 1e6} USDC`, !!transfer, transfer ? 'Transfer event matches' : 'no matching USDC Transfer');
      add('pin check ran before the payout transfer', !!pin && !!transfer && pin.log.logIndex! < transfer.log.logIndex!,
        pin && transfer ? `PinChecked log ${pin.log.logIndex} < Transfer log ${transfer.log.logIndex}` : 'n/a');
      if (expect.router) {
        const sent = events.find(e => same(e.log.address, ROUTER) && e.event?.eventName === 'PayoutSent' && same((e.event.args as { to: string }).to, expect.to));
        const settled = events.find(e => same(e.log.address, ROUTER) && e.event?.eventName === 'BatchSettled');
        const s = settled?.event?.args as { payer: string; batchId: Hex; week: bigint } | undefined;
        add('PinCheckRouter transferFrom: PayoutSent + BatchSettled(payer = wallet)', !!sent && !!s && same(s.payer, WALLET),
          s ? `batch ${short(s.batchId)}, Unix week ${s.week}` : 'no router events');
      }
      break;
    }
    case 'grant': {
      const session = SESSION_KEYS.find(k => isAddressEqual(k.address, expect.key))!;
      const reg = events.find(e => same(e.log.address, KEYSTORE) && e.event?.eventName === 'KeyRegistered'
        && (e.event.args as { keyId: Hex }).keyId === session.keyId);
      const derived = sessionKeyFromInput(tx.input, session.keyId);
      add(`KeyStore.KeyRegistered for session key ${expect.key}`, !!reg && !!derived && isAddressEqual(derived, expect.key),
        reg ? `keyId ${short(session.keyId)} → public key in calldata derives ${derived ?? 'nothing'}, expiry ${(reg.event!.args as { expiry: number }).expiry}` : 'no KeyRegistered for that keyId');
      break;
    }
    case 'revoke': {
      const session = SESSION_KEYS.find(k => isAddressEqual(k.address, expect.key))!;
      const hit = events.find(e => same(e.log.address, KEYSTORE) && e.event?.eventName === 'KeyRevoked'
        && (e.event.args as { keyId: Hex }).keyId === session.keyId);
      add(`KeyStore.KeyRevoked for ${expect.key}`, !!hit, hit ? `keyId ${short(session.keyId)}` : 'no KeyRevoked for that keyId');
      break;
    }
    case 'identity': {
      const mint = receipt.logs.find(log => same(log.address, IDENTITY) && log.topics.length === 4 && (() => {
        try {
          const d = decodeEventLog({ abi: ERC721_TRANSFER, data: log.data, topics: log.topics });
          return d.args.tokenId === expect.agentId && same(d.args.to, WALLET);
        } catch { return false; }
      })());
      add(`ERC-8004 identity #${expect.agentId} minted to the wallet`, !!mint, mint ? 'Identity Registry Transfer(0 → wallet)' : 'no matching mint');
      break;
    }
  }
  return out;
}

/// Tries each public RPC in turn. Some public Celo nodes intermittently return "receipt not found" for older blocks.
export class Rpcs {
  readonly clients: PublicClient[];
  constructor(urls: string[]) {
    this.clients = urls.map(url => createPublicClient({ chain: celo, transport: http(url, { timeout: 15_000, retryCount: 1 }) }) as PublicClient);
  }
  async any<T>(fn: (client: PublicClient) => Promise<T>): Promise<T> {
    let last: unknown;
    for (const client of this.clients) {
      try { return await fn(client); } catch (error) { last = error; }
    }
    throw last;
  }
}

async function txChecks(rpcs: Rpcs): Promise<Check[]> {
  const out: Check[] = [];
  for (const claim of TX_CLAIMS) {
    try {
      const [tx, receipt] = await rpcs.any(client => Promise.all([
        client.getTransaction({ hash: claim.hash }), client.getTransactionReceipt({ hash: claim.hash }),
      ]));
      out.push(...evaluateTx(claim, tx, receipt));
    } catch (error) {
      out.push({ group: `${claim.label} ${short(claim.hash)}`, name: 'fetch transaction', pass: false, detail: (error as Error).message.split('\n')[0], link: celoscanTx(claim.hash) });
    }
  }
  return out;
}

async function stateChecks(rpcs: Rpcs, now: number): Promise<Check[]> {
  const out: Check[] = [];
  const add = (group: string, name: string, pass: boolean, detail: string, link?: string) => out.push({ group, name, pass, detail, link });
  const read = <T>(address: Address, functionName: string, args: unknown[] = [], blockNumber?: bigint) =>
    rpcs.any(client => client.readContract({ address, abi: READS, functionName, args, blockNumber } as never) as Promise<T>);

  const chainId = await rpcs.any(client => client.getChainId());
  add('Network', 'chain id is Celo mainnet', chainId === CHAIN_ID, String(chainId));

  // Pin read from the router.
  const pinGroup = 'Pin read from the router';
  const [checker, token] = await Promise.all([read<Address>(ROUTER, 'checker'), read<Address>(ROUTER, 'token')]);
  add(pinGroup, 'router.checker() is PinCheck', same(checker, PINCHECK), checker, celoscanAddress(ROUTER) + '#readContract');
  add(pinGroup, 'router.token() is native USDC', same(token, USDC), token, celoscanAddress(ROUTER) + '#readContract');
  const [impl, admin, proxyCodehash, implCodehash, active] = await read<[Address, Address, Hex, Hex, boolean]>(checker, 'pins', [token]);
  add(pinGroup, 'PinCheck.pins(USDC) is active', active, `impl ${impl}, admin ${admin}`, celoscanAddress(PINCHECK) + '#readContract');
  const [liveImpl, liveAdmin, proxyCode] = await Promise.all([
    read<Address>(USDC, 'implementation'), read<Address>(USDC, 'admin'), rpcs.any(client => client.getCode({ address: USDC })),
  ]);
  const implCode = await rpcs.any(client => client.getCode({ address: liveImpl }));
  add(pinGroup, 'pinned implementation = live USDC implementation()', same(impl, liveImpl), liveImpl);
  add(pinGroup, 'pinned admin = live USDC admin()', admin === '0x0000000000000000000000000000000000000000' || same(admin, liveAdmin), liveAdmin);
  add(pinGroup, 'pinned proxy code hash = live', !!proxyCode && keccak256(proxyCode) === proxyCodehash, proxyCodehash);
  add(pinGroup, 'pinned implementation code hash = live', !!implCode && keccak256(implCode) === implCodehash, implCodehash);
  try {
    await rpcs.any(client => client.simulateContract({ address: PINCHECK, abi: READS, functionName: 'check', args: [USDC], account: WALLET }));
    add(pinGroup, 'PinCheck.check(USDC) simulated now: passes', true, 'no revert');
  } catch (error) {
    add(pinGroup, 'PinCheck.check(USDC) simulated now: passes', false, (error as Error).message.split('\n')[0]);
  }

  // Session keys via the Altana account (SDK read) and the KeyStore.
  const keyGroup = 'Session key (Altana SDK + KeyStore reads)';
  const storeKeys = await read<Hex[]>(KEYSTORE, 'getKeys', [WALLET]);
  const account = await rpcs.any(client => accountKeys(client as never, WALLET));
  for (const session of SESSION_KEYS) {
    const valid = await read<boolean>(KEYSTORE, 'isValidKey', [WALLET, session.keyId]);
    if (session.live) {
      const publicKey = await read<Hex>(KEYSTORE, 'getPublicKey', [WALLET, session.keyId]);
      const derived = publicKey && publicKey.length === 132 ? publicKeyToAddress(publicKey) : undefined;
      add(keyGroup, `KeyStore holds ${session.address} for the wallet`, storeKeys.map(k => k.toLowerCase()).includes(session.keyId) && !!derived && isAddressEqual(derived, session.address),
        `keyId ${short(session.keyId)} → ${derived}`, celoscanAddress(KEYSTORE) + '#readContract');
      add(keyGroup, 'KeyStore.isValidKey(wallet, keyId) = true', valid, String(valid));
      const index = account.keys.findIndex(k => k.publicKey.length === 66 && isAddressEqual(getAddress(`0x${k.publicKey.slice(-40)}`), session.address));
      const key = account.keys[index];
      const keyHash = account.keyHashes[index];
      add(keyGroup, 'Altana account getKeys(): session key present, not super-admin', !!key && !key.isSuperAdmin,
        key ? `keyHash ${short(keyHash)}, keyType ${key.keyType}` : 'not on the account');
      const expiry = key?.expiry ?? 0;
      add(keyGroup, 'session expiry matches the grant and is in the future', expiry === session.expiry && expiry > now,
        `${new Date(expiry * 1000).toISOString()} (${((expiry - now) / 86400).toFixed(1)} days left)`);
      if (keyHash) {
        const packed = await read<Hex[]>(WALLET, 'canExecutePackedInfos', [keyHash]);
        const rules = packed.map(p => ({ target: getAddress(`0x${p.slice(2, 42)}`), selector: `0x${p.slice(-8)}` }));
        const routerPay = rules.some(r => isAddressEqual(r.target, ROUTER) && r.selector === PAY_SELECTOR);
        const noToken = !rules.some(r => isAddressEqual(r.target, USDC));
        const other = rules.filter(r => !isAddressEqual(r.target, ROUTER)).map(r => `${isAddressEqual(r.target, ORCHESTRATOR) ? 'Orchestrator' : r.target}:${r.selector}`);
        add(keyGroup, 'allowlist: PinCheckRouter.pay allowed, no direct USDC call', routerPay && noToken,
          `rules: ${rules.map(r => `${isAddressEqual(r.target, ROUTER) ? 'router' : isAddressEqual(r.target, ORCHESTRATOR) ? 'Orchestrator' : r.target}:${r.selector}`).join(', ')}${other.length ? ' (ProxyPin requested only router.pay; the Orchestrator entry was added by the Altana grant)' : ''}`);
        const spends = await read<{ token: Address; period: number; limit: bigint; currentSpent: bigint }[]>(WALLET, 'spendInfos', [keyHash]);
        const usdc = spends.find(s => isAddressEqual(s.token, USDC));
        add(keyGroup, 'weekly cap: 3 USDC per Altana week (period 3)', !!usdc && usdc.period === 3 && usdc.limit === 3_000_000n,
          usdc ? `limit ${Number(usdc.limit) / 1e6} USDC, spent this week ${Number(usdc.currentSpent) / 1e6} USDC` : 'no USDC spend limit');
      }
    } else {
      add(keyGroup, `superseded ${session.address} is revoked (isValidKey = false)`, !valid, `${session.label}, revoke ${session.revokeTx ? short(session.revokeTx) : 'n/a'}`,
        session.revokeTx ? celoscanTx(session.revokeTx) : undefined);
    }
  }

  // One-time settlement / replay.
  const replayGroup = 'Replay refused by PinCheckRouter (one-time settlement)';
  for (const claim of TX_CLAIMS.filter(c => c.expect.kind === 'payout' && c.expect.router)) {
    const receipt = await rpcs.any(client => client.getTransactionReceipt({ hash: claim.hash }));
    const settledLog = receipt.logs.map(decode).find(e => e?.eventName === 'BatchSettled');
    const batchId = (settledLog?.args as { batchId: Hex } | undefined)?.batchId;
    const stored = batchId ? await read<boolean>(ROUTER, 'settled', [batchId]) : false;
    add(replayGroup, `router.settled(batch of ${short(claim.hash)}) = true`, stored, batchId ? short(batchId) : 'no batch id', celoscanTx(claim.hash));
  }
  try {
    await rpcs.any(client => client.simulateContract({
      address: ROUTER, abi: READS, functionName: 'pay', args: [REPLAY.payouts], account: WALLET, blockNumber: REPLAY.blockAfter,
    }));
    add(replayGroup, `replaying the v3 session payout list at block ${REPLAY.blockAfter} reverts AlreadySettled`, false, 'simulation succeeded');
  } catch (error) {
    const text = String((error as Error).message);
    const ok = text.includes('AlreadySettled') || text.includes(ALREADY_SETTLED_SELECTOR);
    add(replayGroup, `replaying the v3 session payout list at block ${REPLAY.blockAfter} reverts AlreadySettled`, ok,
      ok ? `AlreadySettled (${ALREADY_SETTLED_SELECTOR}), eth_call from the wallet` : text.split('\n')[0], celoscanTx(REPLAY.settledTx));
  }

  // ERC-8004 identity.
  const owner = await read<Address>(IDENTITY, 'ownerOf', [AGENT_ID]);
  add('ERC-8004 identity', `Identity Registry ownerOf(${AGENT_ID}) is the wallet`, same(owner, WALLET), owner, `https://8004scan.io/agents/celo/${AGENT_ID}`);
  return out;
}

export async function verifyAll(urls = DEFAULT_RPCS, now = Math.floor(Date.now() / 1000)) {
  const rpcs = new Rpcs(urls);
  const checks = [...await stateChecks(rpcs, now), ...await txChecks(rpcs)];
  return { checkedAt: new Date(now * 1000).toISOString(), liveSessionKey: LIVE_SESSION.address, checks, pass: checks.every(c => c.pass) };
}
