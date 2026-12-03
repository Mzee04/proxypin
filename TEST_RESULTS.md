# ProxyPin test results

Local checks were rerun on 22 November 2026 with Node 24.12.0, Vitest 4.1.0, Foundry 1.10.0 and Solidity 0.8.24. The compiler used for these runs was installed inside this checkout at `.tools/solc-v0.8.24`. Fork and network results below are from the 21 November run at `66128a2`.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Foundry with Celo RPC at `66128a2` | 13 (10 unit, 3 fork) | 0 | 0 |
| Foundry unit tests | 10 | 0 | 0 |
| Vitest with network tests enabled at `66128a2` | 33 (30 local, 3 network) | 0 | 0 |
| Vitest default | 33 | 0 | 3 network |
| TypeScript type check and Foundry formatting | Pass | — | — |
| Local status HTTP smoke check from the initial run | Pass | — | — |

## Commands

```sh
npm run typecheck
npm test
forge fmt --root contracts --check

CELO_RPC_URL= FOUNDRY_CACHE_PATH="$PWD/contracts/cache" forge test --root contracts \
  --offline --use "$PWD/.tools/solc-v0.8.24" --match-contract '^PinCheckTest$'

CELO_RPC_URL=https://forno.celo.org FOUNDRY_CACHE_PATH="$PWD/contracts/cache" \
  sandbox-exec -p "(version 1)(allow default)(deny file-write* (require-not (subpath \"$PWD\")))" \
  forge test --root contracts --no-storage-caching --offline \
  --use "$PWD/.tools/solc-v0.8.24" -vv

PROXYPIN_NETWORK_TESTS=yes CELO_RPC_URL=https://forno.celo.org npm_config_cache="$PWD/.npm-cache" npm test
```

The macOS wrapper restricts Forge file writes to the checkout. The RPC-enabled suite runs the fork at block **83,385,240**. It verifies the USDC public getters from a non-admin caller, compares them with the ZeppelinOS slots, and checks the expected code hashes. The suffixes work on both the first check and the USDC transfer. A modified implementation slot causes the check and batch to revert, and the balances stay unchanged. The network suite also reproduces the block header hash at block 83,385,086.

The 20 relay tests use mocked quotes, submissions and balances. They cover fresh quotes after approval, fee observations after confirmed payments, admin quote limits and balance warnings, and recipient-balance evidence for reverted and refused demo attempts. The emergency revoke tests verify that an above-cap quote requires both confirmations and preserves the balance audit. Quotes at or below the cap require one confirmation. These tests exercised no live relay operations.

## Gas

The fork harness measured **51,621 gas** around `PinCheck.check(USDC)`. The previously observed Forno price was 202,500,000,000 wei per gas. At that price, the check costs an estimated **0.0104532525 CELO**, about **USD 0.000564** at the supplied reference rate of USD 0.054 per CELO. The estimate covers the check call alone.

## Read-only web smoke check

Started `node --import tsx web/server.ts` with the Forno RPC. The root, stylesheet, browser script and live status JSON returned HTTP 200. The server returned 405 for POST and 404 for direct requests to `/.env` and `/data/session.json`. Browser rendering and populated wallet history were outside this smoke check.

## Owner-run verification

- The live relay flows, deployment, pin writes, payout, mismatch, revocation and ERC-8004 registration were later completed by the owner. The transaction hashes, the ERC-8004 agent id, the Sourcify match, and the named-user payout are recorded in the README. This file's November counts describe the local suites from that date.
- Inner-call tags appear inside the relay transaction's input but not at its end, and whether the hackathon's indexer credits them is unconfirmed. The fork verified suffixed calls. Local tests checked both marker positions and `verifyTx` behavior with fixture input.
- The chain guard has unit coverage for both chain IDs. The mainnet payment configuration was exercised only with read-only calls. Celo Sepolia execution is outside the demo.
- On-chain storage-proof verification is a stretch item. The network suite verifies header encoding only.
