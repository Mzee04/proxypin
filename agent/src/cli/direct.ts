import { withAttribution } from '@celo/attribution-tags';
import {
  createWalletClient, encodeDeployData, encodeFunctionData, formatEther, formatUnits, http, keccak256, zeroHash,
  type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { celo } from 'viem/chains';
import { attributionCode, tag } from '../attribution.ts';
import { address, env, publicClient, requireCode, ROOT, rpcUrl, sessionSettings, USDC, USDT, verifyChain } from '../config.ts';
import { guard } from '../guard.ts';
import { BASELINE, livePin, PINCHECK_ABI, requireMatchingPin, type Pin } from '../pins.ts';
import { json } from '../report.ts';
import { ALLOWANCE_ABI, ROUTER_ABI, sessionCalls } from '../router.ts';
import { readJson, recordRun, walletMetadata } from '../state.ts';
import { ADMIN_FIELD, signingKey } from './keys.ts';

export type Rpc = ReturnType<typeof publicClient>;
type Artifact = {
  bytecode: { object: Hex };
  deployedBytecode: { object: Hex; immutableReferences: Record<string, { start: number; length: number }[]> };
};

async function pinCheckArtifact() {
  const artifact = await readJson<Artifact>(new URL('contracts/out/PinCheck.sol/PinCheck.json', ROOT));
  if (!artifact) throw new Error('Build PinCheck first with forge build --root contracts.');
  return artifact;
}

export async function directContext() {
  const [metadata, rpc] = [await walletMetadata(), publicClient()];
  await verifyChain(rpc);
  return { rpc, metadata, values: env(), chainId: celo.id };
}

async function gasPlan(rpc: Rpc, from: Address, data: Hex, to?: Address) {
  const [gas, gasPrice, held] = await Promise.all([
    rpc.estimateGas({ account: from, to, data }),
    rpc.getGasPrice(),
    rpc.getBalance({ address: from }),
  ]);
  return { gas, gasPrice, estimatedCELO: formatEther(gas * gasPrice), heldCELO: formatEther(held) };
}

async function send(
  context: Awaited<ReturnType<typeof directContext>>,
  kind: string,
  code: string,
  call: { to?: Address; function: string; args: unknown[]; data: Hex },
) {
  const { rpc, metadata, values, chainId } = context;
  const gas = await gasPlan(rpc, metadata.wallet, tag(call.data, code), call.to);
  await guard(chainId, values, () => console.log(json({
    chainId, from: metadata.wallet, calls: [{ to: call.to ?? 'contract creation', function: call.function, args: call.args }],
    gas, USDC: '0', attribution: code,
  })));
  const account = privateKeyToAccount(signingKey(ADMIN_FIELD));
  if (account.address !== metadata.wallet) throw new Error('Admin key does not match the saved wallet address.');
  const wallet = createWalletClient({ account, chain: celo, transport: http(rpcUrl(values.CELO_RPC_URL)) })
    .extend(withAttribution(code));
  const hash = await wallet.sendTransaction({ to: call.to, data: call.data, value: 0n });
  console.log(`Submitted ${hash}`);
  const receipt = await rpc.waitForTransactionReceipt({ hash, timeout: 90_000 }).catch(async error => {
    await recordRun(rpc, { kind, status: 'PENDING_OR_UNKNOWN', transactionHash: hash });
    throw error;
  });
  await recordRun(rpc, { kind, status: receipt.status, transactionHash: hash,
    detail: { gasUsed: receipt.gasUsed, contractAddress: receipt.contractAddress } });
  if (receipt.status !== 'success') throw new Error('The transaction reverted.');
  return receipt;
}

export async function deploy(write: boolean) {
  const context = await directContext();
  const { metadata, rpc, values, chainId } = context;
  const artifact = await pinCheckArtifact();
  const data = encodeDeployData({ abi: PINCHECK_ABI, bytecode: artifact.bytecode.object, args: [metadata.wallet] });
  if (write) {
    await send(context, 'deploy:pincheck', attributionCode(values),
      { function: 'PinCheck constructor(address)', args: [metadata.wallet], data });
    return;
  }
  const code = values.ATTRIBUTION_CODE || values.PROXYPIN_REPO_SLUG ? attributionCode(values) : undefined;
  console.log(json({ chainId, from: metadata.wallet, constructor: [metadata.wallet], USDC: '0',
    gas: await gasPlan(rpc, metadata.wallet, tag(data, code)),
    forgeSimulation: `forge script --root contracts script/DeployPinCheck.s.sol:DeployPinCheck --rpc-url "$CELO_RPC_URL" --sig 'run(address)' ${metadata.wallet}`,
    guardedDeployment: 'npm run deploy:pincheck',
  }));
}

export async function checkerOwner(rpc: Rpc, checker: Address, expected: Address) {
  const [code, { deployedBytecode }] = await Promise.all([
    requireCode(rpc, checker, 'PinCheck'), pinCheckArtifact(),
  ]);
  const owner = await rpc.readContract({ address: checker, abi: PINCHECK_ABI, functionName: 'owner' });
  if (owner !== expected) throw new Error('PinCheck owner differs from the wallet address.');
  const references = Object.values(deployedBytecode.immutableReferences);
  if (references.length !== 1) throw new Error('The PinCheck artifact must contain one immutable owner.');
  let expectedCode: string = deployedBytecode.object;
  for (const { start, length } of references[0]) {
    if (length !== 32) throw new Error('The PinCheck artifact has an invalid owner reference.');
    const offset = 2 + start * 2;
    expectedCode = `${expectedCode.slice(0, offset)}${expected.slice(2).padStart(length * 2, '0')}${expectedCode.slice(offset + length * 2)}`;
  }
  if (expectedCode.toLowerCase() !== code.toLowerCase()) {
    throw new Error('Deployed PinCheck bytecode differs from the local build.');
  }
}

export async function setPin(mode: 'set' | 'clear' | 'mismatch') {
  const context = await directContext();
  const { rpc, values, metadata } = context;
  const code = attributionCode(values);
  const checker = address(values.PINCHECK_ADDRESS, 'PinCheck');
  await checkerOwner(rpc, checker, metadata.wallet);
  const token = mode === 'mismatch' ? USDT : USDC;
  if (mode === 'clear') {
    const data = encodeFunctionData({ abi: PINCHECK_ABI, functionName: 'clearPin', args: [token] });
    return send(context, 'pins:clear', code, { to: checker, function: 'clearPin(address)', args: [token], data });
  }
  let pin: Pin;
  if (mode === 'mismatch') {
    await requireCode(rpc, USDT, 'USD₮ proxy');
    pin = { ...BASELINE, proxyCodehash: zeroHash };
  } else {
    ({ pin } = await livePin(rpc));
    requireMatchingPin(BASELINE, pin);
  }
  const args = [token, pin] as const;
  const data = encodeFunctionData({ abi: PINCHECK_ABI, functionName: 'setPin', args });
  return send(context, mode === 'mismatch' ? 'demo:pin' : 'pins:set', code,
    { to: checker, function: 'setPin(address,Pin)', args: [...args], data });
}

async function boundRouter(context: Awaited<ReturnType<typeof directContext>>) {
  const { rpc, values, metadata } = context;
  const checker = address(values.PINCHECK_ADDRESS, 'PinCheck');
  const router = address(values.PINCHECK_ROUTER_ADDRESS, 'PinCheckRouter');
  await checkerOwner(rpc, checker, metadata.wallet);
  await requireCode(rpc, router, 'PinCheckRouter');
  const [boundChecker, token] = await Promise.all([
    rpc.readContract({ address: router, abi: ROUTER_ABI, functionName: 'checker' }),
    rpc.readContract({ address: router, abi: ROUTER_ABI, functionName: 'token' }),
  ]);
  if (boundChecker !== checker || token !== USDC) throw new Error('PinCheckRouter token or checker does not match this deployment.');
  return { checker, router };
}

export async function routerPlan() {
  const context = await directContext();
  const { metadata, values, chainId } = context;
  const { checker, router } = await boundRouter(context);
  const amount = sessionSettings(values).weeklyCap;
  console.log(json({
    chainId, from: metadata.wallet, enforcement: 'v2-strict-router', checker, router,
    sessionCalls: sessionCalls(checker, router),
    approve: { to: USDC, function: 'approve(address,uint256)', spender: router, amount: formatUnits(amount, 6) },
    independentStop: { to: USDC, function: 'approve(address,uint256)', spender: router, amount: '0' },
    note: 'Leave PINCHECK_ROUTER_ADDRESS unset to keep the live v1 session. Approval uses the admin key and does not use the session key.',
  }));
}

export async function deployRouter(write: boolean) {
  const context = await directContext();
  const { metadata, rpc, values, chainId } = context;
  const checker = address(values.PINCHECK_ADDRESS, 'PinCheck');
  await checkerOwner(rpc, checker, metadata.wallet);
  const artifact = await readJson<Artifact>(new URL('contracts/out/PinCheckRouter.sol/PinCheckRouter.json', ROOT));
  if (!artifact) throw new Error('Build PinCheckRouter first with forge build --root contracts.');
  const data = encodeDeployData({ abi: ROUTER_ABI, bytecode: artifact.bytecode.object, args: [checker, USDC] });
  if (!write) {
    console.log(json({
      chainId, from: metadata.wallet, constructor: [checker, USDC], USDC: '0',
      gas: await gasPlan(rpc, metadata.wallet, data),
      note: 'Deploying the router does not change the deployed PinCheck contract.',
    }));
    return;
  }
  await send(context, 'deploy:router', attributionCode(values), {
    function: 'PinCheckRouter constructor(address,address)', args: [checker, USDC], data,
  });
}

export async function approveRouter(clear: boolean) {
  const context = await directContext();
  const { values } = context;
  const { router } = await boundRouter(context);
  const amount = clear ? 0n : sessionSettings(values).weeklyCap;
  const data = encodeFunctionData({ abi: ALLOWANCE_ABI, functionName: 'approve', args: [router, amount] });
  return send(context, clear ? 'router:revoke-allowance' : 'router:approve', attributionCode(values), {
    to: USDC, function: 'approve(address,uint256)', args: [router, formatUnits(amount, 6)], data,
  });
}

export async function mismatchReady(rpc: Rpc, checker: Address) {
  const code = await requireCode(rpc, USDT, 'USD₮ proxy');
  const [,, hash,, active] = await rpc.readContract({
    address: checker, abi: PINCHECK_ABI, functionName: 'pins', args: [USDT],
  });
  if (!active || hash !== zeroHash || hash === keccak256(code)) throw new Error('Run npm run demo:pin first.');
}
