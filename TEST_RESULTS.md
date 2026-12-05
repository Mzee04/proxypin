# ProxyPin test results

Local checks were rerun on 4 December 2026 at 07:16 WAT (06:16 UTC) on the `main` tree after `54cafcd`. The tree adds the narrowed quote-refusal classifier, the router allowance fix, and the `enforce:proof` command with their tests. Tooling: Node 24.22.1, Vitest 4.1.0, TypeScript 5.9.3, Foundry 1.10.0 and Solidity 0.8.24 (`shanghai`, optimizer 200 runs). The fork suite runs at block **83,385,240** over `https://forno.celo.org`.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Foundry with Celo RPC | 24 (10 PinCheck, 11 PinCheckRouter, 3 fork) | 0 | 0 |
| Foundry without RPC | 21 | 0 | 1 (fork suite) |
| Vitest with network tests enabled | 86 (83 local, 3 network) | 0 | 0 |
| Vitest default | 83 | 0 | 3 network |
| `npm run typecheck` | Pass | — | — |
| `forge fmt --root contracts --check` | Pass | — | — |
| Local status HTTP smoke check from the initial run | Pass | — | — |

The November table counted 13 Foundry and 33 Vitest tests. It predated `PinCheckRouter`, the batch ledger, the relay retry tests and the error classifier tests, which were added in PR #2.

The relay tests include a regression test for the router allowance read, which first targeted the router instead of USDC and made the first live `pay:run` fail, and tests for `enforce:proof` (passes only when both probes are refused for the expected reason, and never submits).

## Commands

```sh
npm run typecheck
npm test
forge fmt --root contracts --check

CELO_RPC_URL= forge test --root contracts
CELO_RPC_URL=https://forno.celo.org forge test --root contracts

CELO_RPC_URL=https://forno.celo.org FOUNDRY_CACHE_PATH="$PWD/contracts/cache" \
  sandbox-exec -p "(version 1)(allow default)(deny file-write* (require-not (subpath \"$PWD\")))" \
  forge test --root contracts --no-storage-caching --offline \
  --use "$PWD/.tools/solc-v0.8.24" -vv

PROXYPIN_NETWORK_TESTS=yes CELO_RPC_URL=https://forno.celo.org npm_config_cache="$PWD/.npm-cache" npm test
```

The macOS wrapper restricts Forge file writes to the checkout. The RPC-enabled suite runs the fork at block **83,385,240**. It verifies the USDC public getters from a non-admin caller, compares them with the ZeppelinOS slots, and checks the expected code hashes. The suffixes work on both the first check and the USDC transfer. A modified implementation slot causes the check and batch to revert, and the balances stay unchanged. The network suite also reproduces the block header hash at block 83,385,086.

The relay tests use mocked quotes, submissions and balances. They cover fresh quotes after approval, fee observations after confirmed payments, admin quote limits and balance warnings, and recipient-balance evidence for reverted and refused demo attempts. The emergency revoke tests verify that an above-cap quote requires both confirmations and preserves the balance audit. Quotes at or below the cap require one confirmation. Demo refusals are recorded as blocked only for a PinCheck error, an Altana permission or expiry code, or an unknown or invalid session key. A bare simulation revert, an empty balance or an RPC fault is raised instead of being recorded as blocked evidence. These tests exercised no live relay operations.

## Gas

The fork harness measured **51,621 gas** around `PinCheck.check(USDC)`. The previously observed Forno price was 202,500,000,000 wei per gas. At that price, the check costs an estimated **0.0104532525 CELO**, about **USD 0.000564** at the supplied reference rate of USD 0.054 per CELO. The estimate covers the check call alone.

Measured on Celo mainnet on 4 December 2026 at 202.5 gwei: `PinCheckRouter` deployment used 611,725 gas (0.1239 CELO), `USDC.approve(router)` used 55,991 gas (0.0113 CELO), and a one-recipient `router.pay` including `PinCheck.check(USDC)` used 125,149 gas (0.0253 CELO). The relay-submitted session grant used 621,635 gas and the session `router.pay` used 248,180 gas, both paid by the relay and charged to the wallet in USDC (about 0.0109 and 0.0059 USDC).

## Read-only web smoke check

Started `node --import tsx web/server.ts` with the Forno RPC. The root, stylesheet, browser script and live status JSON returned HTTP 200. The server returned 405 for POST and 404 for direct requests to `/.env` and `/data/session.json`. Browser rendering and populated wallet history were outside this smoke check.

## Owner-run verification

- The live relay flows, deployment, pin writes, payout, mismatch, revocation and ERC-8004 registration were later completed by the owner. The transaction hashes, the ERC-8004 agent id, the Sourcify match, and the named-user payout are recorded in the README. The router deployment, approval and router payout on 4 December 2026 are also recorded in the README with their Celoscan links and attribution checks.
- Inner-call tags appear inside the relay transaction's input but not at its end, and whether the hackathon's indexer credits them is unconfirmed. The fork verified suffixed calls. Local tests checked both marker positions and `verifyTx` behavior with fixture input.
- The chain guard has unit coverage for both chain IDs. The mainnet payment configuration was exercised only with read-only calls. Celo Sepolia execution is outside the demo.
- On-chain storage-proof verification is a stretch item. The network suite verifies header encoding only.

## Keyless mainnet verification (`npm run verify`)

Run on 5 December 2026 at 07:23 WAT from a checkout with no `.env` and no keys, using public RPCs only (`forno.celo.org`, with `rpc.ankr.com/celo` and `celo.drpc.org` as fallbacks; some public nodes intermittently return "receipt not found" for older blocks, which is why the verifier tries the next RPC). Result: **109/109 checks passed**. The report is saved as `docs/verify-report.json` and shown on the static page. It covers the router pin read and live comparison, the v3 session key (valid, expiry 2026-12-18 18:56 WAT, allowlist and 3 USDC weekly cap read from the Altana account), revocation of the superseded v1 and v2 keys, all 18 documented transaction hashes (status, sender, claimed event, `celo_` suffix), `router.settled` for all four router batches, an archive `eth_call` replay that reverts with `AlreadySettled`, and ERC-8004 `ownerOf(10235)`. `agent/test/verify.test.ts` adds offline tests for suffix parsing, key recovery and evaluation, and fails if any Celoscan transaction link in the docs is missing from the verifier or an old session key appears without a superseded label. With `PROXYPIN_NETWORK_TESTS=yes` it also runs the full mainnet verification.
