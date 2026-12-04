import { ERC_8021_MARKER, toDataSuffix, verifyTx } from '@celo/attribution-tags';
import { concatHex, type Hash, type Hex, type PublicClient } from 'viem';

export const TEST_CODE = 'celo_test1234';
export const ISSUED_ATTRIBUTION_CODE = 'celo_bfbdb432be74';
const CODE_PATTERN = /^[a-z0-9_]{1,32}$/;
const SLUG_PATTERN = /^[a-z\d_.-]+\/[a-z\d_.-]+$/i;

/// Accepts a Loops-issued or other valid ERC-8021 code.
/// A hostname/repo-derived code is a different value and is not required to match.
export function attributionCode(values: Record<string, string | undefined>) {
  const { PROXYPIN_REPO_SLUG: slug, ATTRIBUTION_CODE: code } = values;
  if (!slug || !SLUG_PATTERN.test(slug) || !code || code === TEST_CODE || !CODE_PATTERN.test(code)) {
    throw new Error('Set PROXYPIN_REPO_SLUG and a valid ATTRIBUTION_CODE (the Loops-issued tag).');
  }
  return code;
}

export function tag(data: Hex, code?: string) {
  return code ? concatHex([data, toDataSuffix(code)]) : data;
}

export async function inspectTags(client: Pick<PublicClient, 'getTransaction'>, hash: Hash) {
  const transaction = await client.getTransaction({ hash });
  const marker = ERC_8021_MARKER.slice(2);
  const input = transaction.input.toLowerCase();
  const body = input.slice(2);
  return {
    verified: await verifyTx({ client: { getTransaction: async () => transaction }, hash }),
    markerAtEnd: input.endsWith(marker),
    markerAnywhere: new RegExp(`^(?:[0-9a-f]{2})*${marker}`).test(body),
  };
}
