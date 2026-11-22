import { describe, expect, it } from 'vitest';
import { getAddress, numberToHex, type Hex } from 'viem';
import { publicClient, requireCode, rpcUrl, TOKEN_ABI, USDT, verifyAltana, verifyChain } from '../src/config.ts';
import { BASELINE, livePin, SLOTS } from '../src/pins.ts';
import { headerHash } from '../src/header.ts';

describe.skipIf(process.env.PROXYPIN_NETWORK_TESTS !== 'yes')('Celo network', () => {
  const rpc = publicClient();
  const pinnedBlock = 83_385_240n;

  it('checks USDC getters, slots, code hashes and Altana contracts', async () => {
    await verifyChain(rpc);
    await verifyAltana(rpc);
    expect((await livePin(rpc, pinnedBlock)).pin).toEqual(BASELINE);
    expect((await livePin(rpc)).pin).toEqual(BASELINE);
  }, 30_000);

  it('checks the other referenced fee token addresses', async () => {
    const tokens = [
      [USDT, 'USD₮', 6],
      ['0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771', 'USAT', 6],
      ['0xD8763CBa276a3738E6DE85b4b3bF5FDed6D6cA73', 'EURm', 18],
    ] as const;
    await Promise.all(tokens.map(async ([address, symbol, decimals]) => {
      await requireCode(rpc, address, symbol, pinnedBlock);
      const read = { address, abi: TOKEN_ABI, blockNumber: pinnedBlock } as const;
      expect(await rpc.readContract({ ...read, functionName: 'symbol' })).toBe(symbol);
      expect(await rpc.readContract({ ...read, functionName: 'decimals' })).toBe(decimals);
    }));
    const slot = await rpc.getStorageAt({
      address: USDT, slot: SLOTS.eip1967Impl, blockNumber: pinnedBlock,
    });
    const impl = getAddress(`0x${slot?.slice(-40)}`);
    expect(impl.toLowerCase()).toBe('0xbf83f8436ac46a8b1da5a9348ed84f68aee07b98');
    await requireCode(rpc, impl, 'USD₮ implementation', pinnedBlock);
  }, 30_000);

  it('recomputes a Celo block hash from its raw RPC header', async () => {
    const response = await fetch(rpcUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [numberToHex(83_385_086n), false],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const { result } = await response.json() as { result: Record<string, Hex | null> };
    expect(result?.hash).toMatch(/^0x[\da-f]{64}$/i);
    expect(headerHash(result)).toBe(result.hash);
  }, 30_000);
});
