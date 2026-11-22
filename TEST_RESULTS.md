# ProxyPin test results

Run on 21 November 2026 with Node 24.12.0, Vitest 4.1.0, Foundry 1.10.0 and Solidity 0.8.24. The compiler used for these runs was installed inside this checkout at `.tools/solc-v0.8.24`.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Foundry with Celo RPC | 13 (10 unit, 3 fork) | 0 | 0 |
| Foundry without a configured RPC | 10 | 0 | 1 fork suite setup |
| Vitest with network tests enabled | 16 (13 local, 3 network) | 0 | 0 |
| Vitest default | 13 | 0 | 3 network |
| TypeScript type check and Foundry formatting | Pass | — | — |
| Local status HTTP smoke check | Pass | — | — |

## Commands

```sh
npm run typecheck
npm test
forge fmt --root contracts --check
node --check web/status.js

FOUNDRY_CACHE_PATH="$PWD/contracts/cache" forge test --root contracts \
  --use "$PWD/.tools/solc-v0.8.24" -vv

CELO_RPC_URL=https://forno.celo.org FOUNDRY_CACHE_PATH="$PWD/contracts/cache" \
  sandbox-exec -p '(version 1)(allow default)(deny file-write* (require-not (subpath "/Users/mzee/proxypin")))' \
  forge test --root contracts --no-storage-caching --offline \
  --use "$PWD/.tools/solc-v0.8.24" -vv

PROXYPIN_NETWORK_TESTS=yes CELO_RPC_URL=https://forno.celo.org npm test
CELO_RPC_URL=https://forno.celo.org npm run pins:show
cast gas-price --rpc-url https://forno.celo.org
```

The macOS wrapper restricts Forge file writes to this workspace. The RPC-enabled suite runs the fork at block **83,385,240**. It verifies the USDC public getters from a non-admin caller, compares them with the ZeppelinOS slots, and checks the expected code hashes. The suffixes work on both the first check and the USDC transfer. A modified implementation slot causes the check and batch to revert, and the balances stay unchanged. The network suite also reproduces the block header hash at block 83,385,086. The standalone pin inspection matched the baseline at block 83,396,790.

An initial Vitest run against PublicNode received HTTP 403 for historical contract reads. A first Forno run received a transient head-block range error. Reading the live snapshot three blocks behind the head resolved that error in the final Forno run.

## Gas

The fork harness measured **51,621 gas** around `PinCheck.check(USDC)`. The observed Forno price was 202,500,000,000 wei per gas. This estimates the check at **0.0104532525 CELO**, about **USD 0.000564** at the supplied reference rate of USD 0.054 per CELO. The estimate excludes the rest of the batch, relay fees and KeyStore registration.

## Read-only web smoke check

Started `node --import tsx web/server.ts` with the Forno RPC. The root, stylesheet, browser script and live status JSON returned HTTP 200. The server returned 405 for POST and 404 for direct requests to `/.env` and `/data/session.json`. Browser rendering and populated wallet history were outside this smoke check.

## Owner-run verification

- The live relay flows, deployment, pin writes, payout, mismatch, revocation and ERC-8004 registration require the owner-run mainnet demo. There are no recorded relay funding quotes or mainnet receipts for ProxyPin yet.
- Inner-call tags appear inside the relay transaction's input but not at its end, and whether the hackathon's indexer credits them is unconfirmed. The fork verified suffixed calls. Local tests checked both marker positions and `verifyTx` behavior with fixture input.
- The chain guard has unit coverage for both chain IDs. The mainnet payment configuration was exercised only with read-only calls. Celo Sepolia execution is outside the demo.
- On-chain storage-proof verification is a stretch item. The network suite verifies header encoding only.
