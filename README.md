# ProxyPin

**A payroll agent that stops paying the moment the USDC contract changes.**

- **Contractor:** Telegram user [`@porshtohbad`](#named-user), outside the team.
- **Job:** review the ProxyPin README and send honest feedback (the session-key diagram below was added because of it). Paid **2.00 USDC** on Celo mainnet by the agent's session key, with `PinCheck.check(USDC)` passing first in the same transaction: [0x330cfae7…9594](https://celoscan.io/tx/0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594).
- **Saving:** Celo USDC is an upgradeable proxy. If its implementation, admin or code changes after you reviewed it, ProxyPin's payout reverts and **no USDC moves**, instead of an unattended agent paying out through code nobody approved. On mainnet a deliberately mismatched pin was refused with `ProxyCodehashMismatch` before submission (a test pin on USD₮; wallet and recipient balances unchanged, no fee), and the fork tests show the same revert when the USDC implementation slot is changed.
- **Check it yourself, no keys:** `npm ci && npm run verify` (see [Verify without keys](#verify-without-keys)).

```text
Payout CSV -> read slots, getters and code hashes at one Celo block
           -> compare with the pin stored in PinCheck -> get an Altana quote
           -> Altana session call, the only call the session key may make:
                PinCheckRouter.pay(payouts)
                  1. PinCheck.check(USDC)          reverts the whole call on a pin mismatch
                  2. USDC.transferFrom(wallet, recipient, amount) for each recipient
```

**Demo video:** [https://youtu.be/4XL05Stgfq0](https://youtu.be/4XL05Stgfq0) (unlisted 1080p walkthrough)

**Live URL:** [https://proxypin-allahumuhyy767-3163s-projects.vercel.app](https://proxypin-allahumuhyy767-3163s-projects.vercel.app)

- **PinCheck** — [0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19](https://celoscan.io/address/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19)
- **PinCheckRouter** — [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD)
- **Live session key (v3)** — `0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4`: may call only `PinCheckRouter.pay`, 3 USDC per Altana week, expires 18 December 2026 18:56 WAT. Earlier keys `0xCa44Fb…E590` (v1) and `0x17D02d…4586` (v2) are superseded and revoked on-chain.
- **ERC-8004 agent** — [#10235](https://8004scan.io/agents/celo/10235)
- **Attribution tag** — `celo_bfbdb432be74` (Loops-issued entry tag). Transactions sent before submission used `celo_036f1d881df3` and cannot be retagged.

## Who enforces what

- **Altana session (SDK, relay and the Altana account's on-chain key permissions)** enforces the **call allowlist** and the **weekly cap**. The v3 grant set exactly one ProxyPin rule, `PinCheckRouter.pay` (selector `0x3526f65b`), and a 3 USDC per week USDC spend limit. A direct `USDC.transfer` by the session key is refused by the relay at quote time ("This session key is not allowed to make this call"). ProxyPin's contracts do not enforce the cap or the allowlist.
- **PinCheckRouter** enforces the **pin** (`PinCheck.check(USDC)` runs inside `pay` before any `transferFrom`) and **one-time settlement** (the same payout list settles once per Unix week; a replay reverts with `AlreadySettled`).

## Verify without keys

`npm run verify` needs **no funded keys, no `.env` and no secrets**. It only reads public Celo mainnet state through public RPCs (`https://forno.celo.org`, then `https://rpc.ankr.com/celo`, then `https://celo.drpc.org`; pass `--rpc <url>` or set `CELO_RPC_URL` to try your own first). It never signs or sends anything.

```sh
npm ci
npm run verify                                  # prints PASS/FAIL per check, exits 1 on any FAIL
npm run verify -- --json docs/verify-report.json  # also writes the report the static page shows
```

What it checks (109 checks, all passing on 5 December 2026 at 07:23 WAT):

1. **Pin read from the router.** `router.checker()` is PinCheck, `router.token()` is native USDC, `PinCheck.pins(USDC)` is active and equals the live USDC `implementation()`, `admin()`, proxy code hash and implementation code hash, and `PinCheck.check(USDC)` simulates without a revert.
2. **Session key.** Through the Altana SDK `getKeys` account read and KeyStore `getKeys` / `getPublicKey` / `isValidKey`: the v3 key `0xA04fc4…e4a4` is registered and valid, is not super-admin, expires 2026-12-18 17:56:53 UTC (18:56:53 WAT), its on-chain allowlist contains `PinCheckRouter.pay` and nothing on USDC, and its USDC spend limit is 3 USDC per week. The superseded v1 and v2 keys read `isValidKey = false`.
3. **Every transaction hash in this README, DEMO.md and the static page.** For each of the 18 hashes: receipt status `success`, sender (the wallet for direct sends, the Altana Orchestrator for relay-built ones), the expected event (contract creation, `PinSet`, `Approval`, `KeyRegistered` for the claimed key, `KeyRevoked`, ERC-8004 mint of #10235, or `PinChecked` then the USDC `Transfer`/`transferFrom` to the claimed payee with `PayoutSent` and `BatchSettled`), and the `celo_` attribution suffix (at the end of the input for direct sends, inside the `router.pay` call for session payouts, none for relay-built grants and revokes).
4. **Replay refused.** `router.settled(batchId)` is `true` for all four router payouts, and an `eth_call` of `router.pay` from the wallet with the v3 session payout list at block 84,506,323 (the block after it settled) reverts with `AlreadySettled` (`0xb196a44a`). Archive state makes this re-checkable after the Unix week rolls over.
5. **ERC-8004.** The Identity Registry's `ownerOf(10235)` is the wallet.

The [static page](docs/index.html) shows the same checks from [`docs/verify-report.json`](docs/verify-report.json), each linked to its Celoscan page.

## Session-key and pin-check flow

Added after README feedback from our first named user, who asked for a diagram of the session-key steps. The diagram shows the v1 flow that the named-user payout used. The v2 router flow is under [Payment enforcement](#payment-enforcement).

```mermaid
sequenceDiagram
    autonumber
    participant O as Owner (admin key)
    participant P as PinCheck
    participant K as Altana KeyStore + relay
    participant A as Payroll agent (session key)
    participant U as Celo USDC proxy
    O->>P: deploy PinCheck, setPin(USDC impl, admin, code hashes)
    O->>K: session:grant (register keys, allowlist check + transfer, 3 USDC/week, 72 h expiry)
    K-->>O: ERC-8004 agent ID 10235
    A->>K: quote batch [PinCheck.check(USDC), USDC.transfer]
    K->>P: check(USDC) inside the same batch
    P->>U: compare proxy codehash, implementation(), admin(), impl codehash
    alt pin matches
        P-->>K: ok
        K->>U: transfer(contractor, amount)
    else pin mismatch
        P-->>K: revert ProxyCodehashMismatch / ImplMismatch
        K-->>A: batch refused, no USDC moves
    end
    O->>K: session:revoke
    A->>K: any later batch
    K-->>A: refused, key unknown (isValidKey = false)
```

```text
owner: deploy PinCheck -> setPin(USDC) -> grant session (allowlist + cap + expiry) -> ERC-8004 identity
agent: payout CSV -> off-chain pin preflight -> Altana quote -> [ PinCheck.check(USDC) ; USDC.transfer ]
                                                                     |
                                       pin mismatch -> whole batch reverts, nothing is paid
owner: revoke session -> agent's next quote is refused -> isValidKey = false
```

## What the first check covers

- **On-chain.** PinCheck verifies the proxy's bytecode hash, calls the public `implementation()` and `admin()` getters, and verifies the implementation's bytecode hash. The batch reverts if the pin does not match. A zero pinned admin skips the admin comparison. The owner can set or clear a pin.
- **Off-chain.** The agent reads the legacy ZeppelinOS implementation and admin slots, compares them with the getters, checks that the EIP-1967 implementation, admin and beacon slots are empty, and compares live values with the on-chain pin. The reads use a common block three blocks behind the RPC head. The on-chain check runs at execution.
- **Session policy.** The live session (granted 4 December 2026 at 18:57 WAT, key `0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4`) allowlists exactly one call, `PinCheckRouter.pay((address,uint256)[])` on [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD). `pay` calls `PinCheck.check(USDC)` and then `transferFrom`, so the check cannot be skipped. The session has a 3 USDC per Altana week spend limit and expires 18 December 2026 at 18:56 WAT, and the owner can revoke it. The earlier v2 router session (`0x17D02d17f7D711c576127ae1fCE24D45c8c74586`) was revoked before this grant because it expired at 07:07 WAT on 7 December, three hours before the submission deadline. The v1 session, which allowlisted `PinCheck.check` and `USDC.transfer` separately, was revoked earlier.
- **Scope.** The first check covers the current getters and bytecode hashes. It does not review token behavior or detect a change that was made and reversed before execution. The fork tests demonstrate the batch behavior with a local atomic batcher. Live relay behavior is part of the mainnet demo.

## Payment enforcement

`PinCheck.sol` is unchanged and remains the contract at [0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19](https://celoscan.io/address/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19). On 4 December 2026 the v2 `PinCheckRouter` was deployed on Celo mainnet at [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD) (Sourcify [exact match](https://repo.sourcify.dev/42220/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD)), bound to that PinCheck and to USDC. The demo wallet approved it for the 3 USDC weekly cap and granted a session that may call only `pay`. The router deployment and approval are direct transactions. Their calldata ends with the then-current tag `celo_036f1d881df3`. After Loops issued the submission tag `celo_bfbdb432be74`, later owner-direct transactions use that new suffix. Session grants and session payouts are built and submitted by the Altana relay: the suffix is appended to the inner `router.pay` call (not the outer `Orchestrator.execute` input). `verifyTx` / `verifyIntents` decode that inner suffix. Credit the smart-wallet sender `0xe64FAA6682f6adeaC39323B05094CEE843Fe9718`, not the relay's outer `from`.

### v1 atomic batch (recorded first, now revoked)

```text
session allowlist: PinCheck.check(address), USDC.transfer(address,uint256)
batch:             1. PinCheck.check(USDC)
                   2. USDC.transfer(recipient, amount)
```

Altana executes that batch atomically. The named-user payout, the mismatched USD₮ quote refusal, the revoke, and the post-revoke refusal all used this path. Its weakness was a session key that calls `USDC.transfer` without putting `PinCheck.check` in the same batch. v2 closes that gap.

### v2 strict router (live)

`PinCheckRouter` is allowlisted alone. `pay` calls `PinCheck.check(token)` and then `transferFrom` for each recipient. A repeated list of recipient amounts settles once per Unix week. The week, chain, payer, and token are part of the batch id, so a retried or crashed batch cannot pay those recipients twice in that week.

```text
owner:  deploy PinCheckRouter(PinCheck, USDC)
        USDC.approve(router, weekly cap)          admin key, direct transaction
        session allowlist: PinCheckRouter.pay only
agent:  payout CSV -> pin preflight -> router.pay(payouts)
router: PinCheck.check(USDC) then USDC.transferFrom(wallet, recipient, amount)
owner:  USDC.approve(router, 0)                   stops pulls without the session key
        session:revoke                            stops the key without the session key
```

```mermaid
sequenceDiagram
    autonumber
    participant O as Owner (admin key)
    participant K as Altana KeyStore + relay
    participant A as Payroll agent (session key)
    participant R as PinCheckRouter
    participant P as PinCheck
    participant U as Celo USDC proxy
    O->>R: deploy PinCheckRouter(PinCheck, USDC)
    O->>U: approve(router, 3 USDC)
    O->>K: session:grant (allowlist PinCheckRouter.pay only, 3 USDC/week, 72 h)
    A->>K: quote router.pay(payouts)
    K->>R: pay(payouts) from the wallet
    R->>P: check(USDC)
    P->>U: compare proxy codehash, implementation(), admin(), impl codehash
    alt pin matches
        R->>U: transferFrom(wallet, recipient, amount)
    else pin mismatch or batch already settled this week
        R-->>K: revert, nothing is paid
    end
    A->>K: direct USDC.transfer
    K-->>A: refused, call not in the session allowlist
```

After Loops issued the submission tag `celo_bfbdb432be74` on 4 December 2026 (evening, Africa/Lagos):

| Step | Transaction | Attribution |
| --- | --- | --- |
| Owner calls `router.pay([0.006 USDC])` directly (new batch id for this Unix week), 108,049 gas, 18:55:47 WAT | [0xee8d4ad4…418e](https://celoscan.io/tx/0xee8d4ad4e2589eb2d5eefffd2249734ad3a12e0cce910676fb46c3032fa9418e) (block 84506189) | `celo_bfbdb432be74`, marker at end, `from` is the agent wallet |
| Owner 0.01 CELO tagged transfer to the same demo recipient, 22,370 gas, 18:55:49 WAT | [0xaae36152…f911](https://celoscan.io/tx/0xaae36152ba19b72e640f77b974f60e952968fbae93a47b2561793263996bf911) (block 84506191) | `celo_bfbdb432be74`, marker at end, `from` is the agent wallet |
| **v2 session revoke** of `0x17D02d17f7D711c576127ae1fCE24D45c8c74586` (`isValidKey = false`), 0.004756 USDC relay fee, 18:56:37 WAT | [0x43c34398…5d73](https://celoscan.io/tx/0x43c3439851a9cd08e9f09e9e0ff839784d4286b6b5fab62f3d1efc0d11cf5d73) (block 84506239) | none (relay-built `Orchestrator.execute`) |
| **v3 session grant** for key `0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4`: allowlist `PinCheckRouter.pay` only, 3 USDC per week, expiry 2026-12-18 18:56 WAT, 0.010886 USDC + 9.492 CELO, 18:57:04 WAT | [0x5a4eb1e2…e970](https://celoscan.io/tx/0x5a4eb1e21e8615381080da1c50cf8103b3bccb7e0e10892235985f26e21fe970) (block 84506266) | none (relay-built `Orchestrator.execute`) |
| **v3 session payout** `router.pay([0.007 USDC])`, inner call tagged, 248,180 gas, 18:58:00 WAT | [0x5cdb35e6…0cfd](https://celoscan.io/tx/0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd) (block 84506322) | inner-call suffix `celo_bfbdb432be74` present, not at end of the outer input |

Earlier v2 state on Celo mainnet (all times 4 December 2026, morning; tag `celo_036f1d881df3`):

| Step | Transaction | Attribution (`verifyTx`) |
| --- | --- | --- |
| Deploy `PinCheckRouter(PinCheck, USDC)` at `0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD`, 611,725 gas | [0x807a48a7…d3de](https://celoscan.io/tx/0x807a48a7f50571ef22e738321c0fdf3c7a2a2fbc14fa6f67ac275e278791d3de) (block 84462591) | `celo_036f1d881df3`, marker at end |
| `USDC.approve(router, 3 USDC)` from the demo wallet, 55,991 gas | [0xed81bfd5…44de](https://celoscan.io/tx/0xed81bfd5a3dc01e1c7eb0c2053223315e7b7fae594c9336cca1867bec9a344de) (block 84462608) | `celo_036f1d881df3`, marker at end |
| Owner calls `router.pay([0.01 USDC])` directly: `PinCheck.check(USDC)` then `transferFrom`, 125,149 gas | [0x459f1ff6…64c1](https://celoscan.io/tx/0x459f1ff65a907f745afcdc4845655666382a328132d03cdba5584c49f35564c1) (block 84462688) | `celo_036f1d881df3`, marker at end |
| **v2 session grant (superseded)** for key `0x17D02d17f7D711c576127ae1fCE24D45c8c74586`: allowlist `PinCheckRouter.pay` only, 3 USDC per week, expiry 2026-12-07 07:07 WAT (72 h), relay-built, 621,635 gas, relay fee about 0.0109 USDC | [0xd002016e…24be](https://celoscan.io/tx/0xd002016e645f4522bd9c1cc39cdb167e01a0b7d1ed1986595c8a5b4d649e24be) (block 84463719) | none (the relay builds the outer transaction) |
| **Session payout** `router.pay([0.005 USDC])`, submitted by the session key through the relay: `Transfer` (relay fee), `PinCheck` event, `Transfer` (payout), `PayoutSent`, `BatchSettled` in one transaction, 248,180 gas, relay fee 0.005893 USDC | [0x58cd8e0d…6eb6](https://celoscan.io/tx/0x58cd8e0d9bab9b425182fdff0c625773c1f16c1b446afa62bba7419522726eb6) (block 84463925) | inner-call marker present, not at end of input |

### Enforcement proof

`npm run enforce:proof -- <payouts.csv>` asks the relay to quote two calls with the live session key and never submits them. It records the result as a run and exits non-zero unless both are refused. Recorded result on 4 December 2026 at 07:13 WAT (06:13 UTC), with the router session that was live then (v2 `0x17D02d17f7D711c576127ae1fCE24D45c8c74586`, now superseded and revoked; the live v3 key has the same single-rule allowlist, which `npm run verify` reads on-chain):

| Probe | Result |
| --- | --- |
| Direct `USDC.transfer(recipient, 1)` by the session key | Refused by the relay: "This session key is not allowed to make this call. Grant a new session key that allows it, as permissions cannot be widened." Nothing was signed or submitted. |
| `router.pay` with the payout list that settled earlier in the same Unix week | Refused: `PinCheckRouter` reverted with `AlreadySettled` (`0xb196a44a`). A repeated payout cannot pay twice in one week. |

Both refusals happen at quote time, so there is no reverted transaction to link: the relay simulates the call, sees the revert or the missing permission, and submits nothing. The replay refusal can be re-checked on-chain without keys:

- `router.settled(batchId)` reads `true` for the batch of each router payout ([0x459f1ff6…64c1](https://celoscan.io/tx/0x459f1ff65a907f745afcdc4845655666382a328132d03cdba5584c49f35564c1), [0x58cd8e0d…6eb6](https://celoscan.io/tx/0x58cd8e0d9bab9b425182fdff0c625773c1f16c1b446afa62bba7419522726eb6), [0xee8d4ad4…418e](https://celoscan.io/tx/0xee8d4ad4e2589eb2d5eefffd2249734ad3a12e0cce910676fb46c3032fa9418e), [0x5cdb35e6…0cfd](https://celoscan.io/tx/0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd)); read it on the router's [Celoscan read tab](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD#readContract).
- `npm run verify` sends an `eth_call` of `router.pay([(0xc4084949…18cF, 0.007 USDC)])` from the wallet at block 84,506,323, the block after the v3 session payout [0x5cdb35e6…0cfd](https://celoscan.io/tx/0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd) settled. It reverts with `AlreadySettled` (`0xb196a44a`).

The weekly cap and the allowlist are enforced by the Altana SDK/relay session (the grant writes them into the Altana account's key permissions), while `PinCheckRouter` enforces the pin and one-time settlement.

The pin check itself is covered by the Foundry tests for `PinCheckRouter` (a changed implementation, admin or code hash reverts `pay` and moves nothing) and by the earlier mainnet USD₮ mismatch demo. After the session payout the recipient `0xc4084949C8d5Be40d111665f579f6556cD4618cF` held 0.015 USDC (0.01 from the owner call and 0.005 from the session), and the router allowance had 2.985 USDC left.

### Spend windows

Three separate limits apply to v2 payments, and their windows do not line up.

- **Altana session spend limit.** `SESSION_WEEKLY_CAP_USDC` (3 USDC by default) is granted to Altana as a USDC spend limit with period `week`, and covers payments plus the session's USDC relay fees. The Altana account enforces it on-chain and decides where its week starts and ends. ProxyPin does not compute that boundary, so the cap is per Altana week, not per Unix week or per 7 days from the grant.
- **Router settle-once window.** `PinCheckRouter` stores a batch id per Unix week, `block.timestamp / 604800`, which rolls over at Thursday 00:00 UTC (01:00 WAT). The same payout list can settle once in each Unix week.
- **Router allowance.** `router:approve` sets a USDC allowance of the weekly cap. Each `pay` spends it, and it does not reset weekly. The owner tops it up with another `router:approve` or clears it with `router:revoke-allowance`.

A payout list that settled late in one Unix week can be paid again after Thursday 00:00 UTC only if the Altana spend window and the allowance both have room.

`PINCHECK_ROUTER_ADDRESS` selects v2. With it set, a grant allowlists only `pay`, and payments go through the router. With it empty, the v1 allowlist applies. `npm run deploy:router:plan`, `npm run router:plan`, `npm run router:approve`, and `npm run router:revoke-allowance` are the owner commands. Revoke and the allowance clear take `data/.revoke.lock`, which is separate from the payment write lock, and both load only `ALTANA_ADMIN_PRIVATE_KEY`.

Grant writes `data/revoke-target.json`. Payment commands do not update that file. Revoke reads it first and uses `session.json` only when the grant copy is missing.

Before `pay:run` submits, ProxyPin writes `data/batches/<batchId>.json` with the preflight pin hashes. `INTENT`, `SUBMITTED`, `CONFIRMED`, `SUBMISSION_UNKNOWN`, and `PENDING_OR_UNKNOWN` block another attempt with the same id. An unresolved record also blocks the same recipient list in a later Unix week. A confirmed batch can be paid again in a later week. A quote refusal or an on-chain revert with a reverted receipt can be retried. Delete a blocking file only after the wallet and recipient balances show that the batch did not pay.

## Setup

Use Node.js 20.19 or later and Foundry. The Solidity project is rooted in `contracts/`.

```sh
npm ci
forge build --root contracts
npm test
npm run typecheck
```

Run `npm run keys:new` as the wallet owner. It creates or fills empty key fields in `.env`, sets mode 600, and prints the two derived addresses and the Altana wallet address. Its public wallet metadata is used by the status page. The SDK needs the relevant signer to construct its quote request. ProxyPin's quote commands use the SDK's quote methods, which prepare the request without signing or submitting it.

| Environment setting | Use |
| --- | --- |
| `CELO_RPC_URL` | Defaults to `https://forno.celo.org`. |
| `ALTANA_ADMIN_PRIVATE_KEY`, `AGENT_SESSION_PRIVATE_KEY` | Separate keys saved only in `.env`. |
| `PINCHECK_ADDRESS` | Set to the deployed PinCheck address. |
| `PINCHECK_ROUTER_ADDRESS` | v2 router, `0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD` on Celo mainnet. When set, grants allowlist only `PinCheckRouter.pay` and payments go through it. Empty uses the v1 allowlist. |
| `PROXYPIN_REPO_SLUG`, `ATTRIBUTION_CODE` | Set the public repository slug and the Loops-issued attribution code (currently `celo_bfbdb432be74`). The issued code is what Loops credits. A `codeFromRepo` or `codeFromHostname` value is a different code and will not be credited on its own. |
| `PROXYPIN_PUBLIC_URL` | Optional HTTPS identity endpoint. The repository URL is the default. |
| `SESSION_WEEKLY_CAP_USDC` | USDC spend cap per Altana week, including relay fees. Also the router approval amount. Defaults to 3. See [Spend windows](#spend-windows). |
| `SESSION_FEE_CAP_USDC` | Local per-payment relay quote limit. Defaults to 1. |
| `ADMIN_FEE_CAP_USDC` | Blocks grant if a quoted USDC fee exceeds this cap. Revoke warns and requires an extra `REVOKE` confirmation. Defaults to 1. |
| `SESSION_EXPIRY_HOURS` | Session lifetime. Defaults to 72 hours. |
| `PROXYPIN_ALLOW_MAINNET` | Set to `yes` for owner-run signing commands. Type `42220` at the terminal prompt for each plan. |
| `PROXYPIN_ALLOW_TESTNET` | Separate guard for chain `11142220`. The payment workflow is configured for Celo mainnet. |

Altana SDK 1.1.0 re-prices at execute. ProxyPin checks a fresh quote after approval. The SDK sets the signed maximum from its own pricing, and the local fee limit applies only to ProxyPin's quote check. The weekly cap is the on-chain bound for session payments and their USDC fees. The wallet balance is the only funding bound for admin-signed grant and revoke fees, so fund the wallet with demo amounts only.

ProxyPin records USDC balance changes after confirmed payouts and records USDC and CELO balance changes after grant and revoke. Other wallet activity can affect these balance comparisons.

## Commands

| Command | Use |
| --- | --- |
| `npm run verify` | Keyless, read-only check of the pin, the live session key, every documented transaction and the replay refusal against Celo mainnet. No `.env` or keys. See [Verify without keys](#verify-without-keys). |
| `npm run status`, `npm run web` | Read wallet balances, pins, slots, session validity, identity and recent runs. The web page listens on `127.0.0.1:4318`. |
| `npm run pins:show`, `npm run deploy:plan` | Inspect the current USDC values or estimate PinCheck creation gas and print a Foundry simulation command. |
| `npm run deploy:pincheck` | Confirm and send a tagged PinCheck creation transaction. |
| `npm run pins:set`, `npm run pins:clear` | Confirm and send tagged owner calls on the USDC pin. |
| `npm run session:prepare` | Confirm and sign the counterfactual Celo wallet authorization for the relay. |
| `npm run session:plan`, `npm run session:grant` | Quote and, with confirmation, grant the session. |
| `npm run pay:plan -- payouts.csv`, `npm run pay:run -- payouts.csv` | Validate the CSV and pin, quote the batch and, with confirmation, submit it. |
| `npm run demo:pin`, `npm run demo:mismatch -- demo-payout.csv` | Set up a separate deliberately mismatched USD₮ pin and attempt a tiny batch that starts with that check. |
| `npm run session:revoke`, `npm run agent:try-after-revoke -- demo-payout.csv` | Quote and revoke the session, then record a tiny payout attempt against the revoked session. Revoke does not wait on the payment write lock. |
| `npm run deploy:router:plan`, `npm run router:plan` | Print the v2 router deployment plan, or the approve and independent allowance-clear plan. |
| `npm run deploy:router`, `npm run router:approve`, `npm run router:revoke-allowance` | Owner-confirmed, tagged v2 deployment, weekly-cap approval, and allowance clear. The deployment and approval are recorded above. |
| `npm run enforce:proof -- payouts.csv` | Quote a direct `USDC.transfer` and a same-week replay with the live router session. Both must be refused. Nothing is submitted. |
| `npm run tags:verify -- <hash>` | Print `verifyTx`, whether the marker ends the input, and whether the marker appears anywhere in the input. |

See [DEMO.md](DEMO.md) for the owner-run sequence. Quote amounts depend on the wallet and current relay prices. Direct sends cost CELO. KeyStore registration uses CELO, with two registrations for a new wallet. The agent requests USDC for its relay fee. The SDK quote shows the funding token for each leg. At the tested fork block the check call used 51,621 gas, estimated at 0.0104532525 CELO (about USD 0.00056) using 202.5 gwei and USD 0.054 per CELO. This estimate covers the check call. [Test results](TEST_RESULTS.md)

## ERC-8004 and ERC-8021

The first Altana grant can register the wallet in the ERC-8004 identity registry in a separate transaction. ProxyPin saves the returned agent ID and shows the 8004scan link. Altana builds some account and registry calldata internally. The grant and revoke plans show the operations, permission settings and quoted costs exposed by the SDK. [Altana ERC-8004 reference](https://docs.altana.network/sdk/erc8004)

Direct PinCheck transactions use `withAttribution` to append the code at the end of the outer input. ProxyPin appends ERC-8021 suffixes to the `router.pay` call, or in v1 to the PinCheck and USDC calls inside its payment batch. Inner-call tags appear inside the relay transaction's input but not at its end, and whether the hackathon's indexer credits them is unconfirmed. The relay builds the outer transaction. If tagged calls are refused before inclusion, the CLI announces a fallback and shows a new untagged plan for approval. Pending and ambiguous results require reconciliation before any retry. [Celo attribution SDK](https://github.com/celo-org/attribution-tags)

## Celo addresses

Verified against Celo mainnet (42220). The network tests cross-check bytecode, token symbols and decimals, slots, and SDK addresses. The USDC baseline is pinned to block 83,385,240. [Altana network reference](https://docs.altana.network/concepts/networks) · [Celo block](https://celoscan.io/block/83385240)

| Contract | Address |
| --- | --- |
| Circle USDC proxy | [0xcebA9300f2b948710d2653dD7B07f33A8B32118C](https://celoscan.io/address/0xcebA9300f2b948710d2653dD7B07f33A8B32118C) |
| USDC implementation | [0xdA06D4e3F59fE2C8ff3077A9D50D5BE5E231BEcD](https://celoscan.io/address/0xdA06D4e3F59fE2C8ff3077A9D50D5BE5E231BEcD) |
| USDC admin | [0x2973D27f9873babb7f2c48716234b901D4E7b494](https://celoscan.io/address/0x2973D27f9873babb7f2c48716234b901D4E7b494) |
| USD₮ proxy | [0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e](https://celoscan.io/address/0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e) |
| USD₮ implementation | [0xbf83f8436ac46a8b1da5a9348ed84f68aee07b98](https://celoscan.io/address/0xbf83f8436ac46a8b1da5a9348ed84f68aee07b98) |
| USA₮ | [0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771](https://celoscan.io/address/0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771) |
| EURm | [0xD8763CBa276a3738E6DE85b4b3bF5FDed6D6cA73](https://celoscan.io/address/0xD8763CBa276a3738E6DE85b4b3bF5FDed6D6cA73) |
| Altana KeyStore | [0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c](https://celoscan.io/address/0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c) |
| Altana KeyStoreController | [0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6](https://celoscan.io/address/0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6) |
| Altana Orchestrator | [0xaf140d0416a994aebb3fa6212b16ce6700f09751](https://celoscan.io/address/0xaf140d0416a994aebb3fa6212b16ce6700f09751) |
| ERC-8004 Identity Registry | [0x8004A169FB4a3325136EB29fA0ceB6D2e539a432](https://celoscan.io/address/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) |
| ERC-8004 Reputation Registry | [0x8004BAa17C55a88189AE136b182e5fdA19dE9b63](https://celoscan.io/address/0x8004BAa17C55a88189AE136b182e5fdA19dE9b63) |
| ProxyPin PinCheck | [0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19](https://celoscan.io/address/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19) |
| ProxyPin PinCheckRouter (v2) | [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD) |

## For judges

The owner's EOA acts as the Altana wallet through EIP-7702 delegation. Every action is signed under that wallet's authority. The owner signs admin actions, and the agent signs payments with its session key. The Altana relay submits the outer transaction and pays its gas. ProxyPin pays the relay fee in USDC from the wallet. Relayed gas is excluded from builder contribution. The owner wallet sends and pays for direct PinCheck deployment, `setPin`, `clearPin`, router deployment, router approval, the owner's direct router payout and a 1 CELO transfer, each with the attribution tag at the end of the transaction input. The relay builds the session grant, the session payout, the identity registration and the revoke, so those cannot carry an outer tag.

Inner-call tags sit inside relayed payment transactions before the end of the outer input, and credit for them is unconfirmed. The outer-tagged transactions above are the ones `verifyTx` resolves.

### Named user

- **Who:** Telegram user `@porshtohbad`, outside the team.
- **How reached:** Telegram.
- **Job:** read the ProxyPin README and give honest feedback. Feedback: "the proxy pin-check before agent USDC payouts makes sense, though a quick flow diagram would make the session-key steps even clearer". The flow diagram above was added in response.
- **Payment:** 2.00 USDC from the agent's session key to `0x150d208025B6785B77c557e31dD8051eA3d91364`, in a batch that ran `PinCheck.check(USDC)` first: [0x330cfae7…9594](https://celoscan.io/tx/0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594) (confirmed, block 84435070, relay fee 0.00559 USDC).

- [x] Altana wallet on Celo mainnet — [0xe64FAA6682f6adeaC39323B05094CEE843Fe9718](https://celoscan.io/address/0xe64FAA6682f6adeaC39323B05094CEE843Fe9718)
- [x] Live v3 session that can call only `PinCheckRouter.pay`, with a 3 USDC weekly cap, expiring 2026-12-18 18:56 WAT — session key `0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4`, grant [0x5a4eb1e2…e970](https://celoscan.io/tx/0x5a4eb1e21e8615381080da1c50cf8103b3bccb7e0e10892235985f26e21fe970), session payout [0x5cdb35e6…0cfd](https://celoscan.io/tx/0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd). The earlier v2 key `0x17D02d17f7D711c576127ae1fCE24D45c8c74586` (grant [0xd002016e…24be](https://celoscan.io/tx/0xd002016e645f4522bd9c1cc39cdb167e01a0b7d1ed1986595c8a5b4d649e24be)) is superseded and revoked
- [x] Payment through the router with a session key, `PinCheck.check(USDC)` first — v3 [0x5cdb35e6…0cfd](https://celoscan.io/tx/0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd), v2 [0x58cd8e0d…6eb6](https://celoscan.io/tx/0x58cd8e0d9bab9b425182fdff0c625773c1f16c1b446afa62bba7419522726eb6)
- [x] Direct `USDC.transfer` by the session key refused by the relay, and a same-week replay refused by the router — see [Enforcement proof](#enforcement-proof)
- [x] Earlier v1 session revoked, `isValidKey = false`, and the agent's next attempt refused — revoke [0xe984c9cb…3c32](https://celoscan.io/tx/0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32)
- [x] ERC-8004 identity registered from the wallet — agent ID **10235**, registry tx [0x9422c13a…2a9a](https://celoscan.io/tx/0x9422c13a1a14a7fc8e10184d3f677b7ef4255a7713a70dbe657ed17574332a9a), [8004scan](https://8004scan.io/agents/celo/10235)

## Submission details

- Live URL — [https://proxypin-allahumuhyy767-3163s-projects.vercel.app](https://proxypin-allahumuhyy767-3163s-projects.vercel.app)
- Demo video — [https://youtu.be/4XL05Stgfq0](https://youtu.be/4XL05Stgfq0) (unlisted 1080p walkthrough)
- PinCheck contract — [0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19](https://celoscan.io/address/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19), Sourcify **exact match** ([repo.sourcify.dev](https://repo.sourcify.dev/42220/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19))
- PinCheckRouter contract — [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD), Sourcify **exact match** ([repo.sourcify.dev](https://repo.sourcify.dev/42220/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD))
- ERC-8004 agent ID — 10235
- KeyStore wallet address for Altana XP — 0xe64FAA6682f6adeaC39323B05094CEE843Fe9718

### Celo mainnet transactions

Direct transactions from the wallet (outer attribution tag verified):

  - Deploy PinCheck (attribution `celo_036f1d881df3` verified): [0xf3e8d449…987d](https://celoscan.io/tx/0xf3e8d449d983a2723454b244878541ce741d78b7d9a18f97a88ad34c419a987d)
  - Set USDC pin (attribution verified): [0xffa28d3e…60bf](https://celoscan.io/tx/0xffa28d3e4aa70fcb434395fc630ffdd5674051f311359053fb8afaceef8760bf)
  - Deliberately mismatched USD₮ demo pin (attribution verified): [0x102ec99c…5cbf](https://celoscan.io/tx/0x102ec99c7c3a223f8e084e24891eab3551903bf50dada99d15c9bf134aae5cbf)
  - Deploy PinCheckRouter: [0x807a48a7…d3de](https://celoscan.io/tx/0x807a48a7f50571ef22e738321c0fdf3c7a2a2fbc14fa6f67ac275e278791d3de)
  - Approve PinCheckRouter for 3 USDC: [0xed81bfd5…44de](https://celoscan.io/tx/0xed81bfd5a3dc01e1c7eb0c2053223315e7b7fae594c9336cca1867bec9a344de)
  - Owner's direct `router.pay`, 0.01 USDC to the owner-controlled address `0xc4084949C8d5Be40d111665f579f6556cD4618cF`, `PinCheck.check(USDC)` then `transferFrom`: [0x459f1ff6…64c1](https://celoscan.io/tx/0x459f1ff65a907f745afcdc4845655666382a328132d03cdba5584c49f35564c1)
  - Tagged transfer of 1 CELO to the same address: [0xe1496c58…87c0](https://celoscan.io/tx/0xe1496c58d7452b2fcb4de0f8d1feecd7115b023ddc43fbd8b766ffe57b3887c0)
  - Owner's direct `router.pay`, 0.006 USDC, Loops tag `celo_bfbdb432be74` at end: [0xee8d4ad4…418e](https://celoscan.io/tx/0xee8d4ad4e2589eb2d5eefffd2249734ad3a12e0cce910676fb46c3032fa9418e)
  - Tagged 0.01 CELO transfer, Loops tag `celo_bfbdb432be74` at end: [0xaae36152…f911](https://celoscan.io/tx/0xaae36152ba19b72e640f77b974f60e952968fbae93a47b2561793263996bf911)

Relay-built transactions (no outer tag possible):

  - v1 session grant with KeyStore registration (superseded key `0xCa44Fb689D6FFE83006dbDA8415529418E3De590`, relay-built, no attribution marker): [0x3ddc9bde…0853](https://celoscan.io/tx/0x3ddc9bde15ffc2ad8ccd6af0851182ac266346336e766322d32178e67e580853)
  - ERC-8004 registration (relay-built, no attribution marker): [0x9422c13a…2a9a](https://celoscan.io/tx/0x9422c13a1a14a7fc8e10184d3f677b7ef4255a7713a70dbe657ed17574332a9a)
  - Contractor payout, 2.00 USDC to `@porshtohbad` (session-signed relay batch; inner-call attribution marker present, not at end of input): [0x330cfae7…9594](https://celoscan.io/tx/0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594)
  - v1 session revoke (relay-built, no attribution marker): [0xe984c9cb…3c32](https://celoscan.io/tx/0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32); fee 0.005168 USDC; `isValidKey = false` afterwards
  - **v2 session grant, router-only allowlist (superseded)** (key `0x17D02d17f7D711c576127ae1fCE24D45c8c74586`): [0xd002016e…24be](https://celoscan.io/tx/0xd002016e645f4522bd9c1cc39cdb167e01a0b7d1ed1986595c8a5b4d649e24be)
  - **v2 session payout through the router**, 0.005 USDC to `0xc4084949…18cF`: [0x58cd8e0d…6eb6](https://celoscan.io/tx/0x58cd8e0d9bab9b425182fdff0c625773c1f16c1b446afa62bba7419522726eb6)
  - v2 session revoke (relay-built): [0x43c34398…5d73](https://celoscan.io/tx/0x43c3439851a9cd08e9f09e9e0ff839784d4286b6b5fab62f3d1efc0d11cf5d73)
  - **v3 session grant (live key `0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4`)**, router-only allowlist, 3 USDC per week, expires 2026-12-18 18:56 WAT: [0x5a4eb1e2…e970](https://celoscan.io/tx/0x5a4eb1e21e8615381080da1c50cf8103b3bccb7e0e10892235985f26e21fe970)
  - **v3 session payout through the router**, 0.007 USDC, inner-call tag `celo_bfbdb432be74`: [0x5cdb35e6…0cfd](https://celoscan.io/tx/0x5cdb35e652968f301155bfefdd4ca5173e229e0fd6d25d200a91b3faf69d0cfd)

All of the above are re-checked by `npm run verify` (no keys).

Refusals recorded before submission (no transaction, no fee):

  - Blocked mismatch attempt (USD₮ pin deliberately wrong, 0.01 USDC): the relay's simulation reverted with `ProxyCodehashMismatch` (selector `0x8c8e763b`) at quote time, so nothing was submitted and no fee was charged. Wallet 3.031393 → 3.031393 USDC, recipient 2 → 2 USDC. Recorded as `REJECTED_BEFORE_SUBMISSION` at 2026-12-03 22:12:29 UTC.
  - Post-revoke attempt (0.01 USDC): refused at quote time, key unknown; recipient unchanged; recorded as `REJECTED_BEFORE_SUBMISSION` at 2026-12-03 22:13:32 UTC
  - Direct `USDC.transfer` by the router session key, and a same-week router replay: refused, see [Enforcement proof](#enforcement-proof).

### Attribution tag check (`npm run tags:verify`)

| Transaction | `verifyTx` code | Marker at end | Marker anywhere |
|---|---|---|---|
| Deploy PinCheck `0xf3e8d449…` | `celo_036f1d881df3` | yes | yes |
| Set USDC pin `0xffa28d3e…` | `celo_036f1d881df3` | yes | yes |
| Demo USD₮ pin `0x102ec99c…` | `celo_036f1d881df3` | yes | yes |
| Deploy PinCheckRouter `0x807a48a7…` | `celo_036f1d881df3` | yes | yes |
| Approve PinCheckRouter `0xed81bfd5…` | `celo_036f1d881df3` | yes | yes |
| Owner `router.pay` `0x459f1ff6…` | `celo_036f1d881df3` | yes | yes |
| 1 CELO transfer `0xe1496c58…` | `celo_036f1d881df3` | yes | yes |
| Contractor payout `0x330cfae7…` | none (outer input) | no | yes (inner call) |
| Session payout through router `0x58cd8e0d…` | none (outer input) | no | yes (inner call) |
| Session grant, v1 `0x3ddc9bde…` | none | no | no |
| Session grant, router-only `0xd002016e…` | none | no | no |
| ERC-8004 registration `0x9422c13a…` | none | no | no |
| Session revoke `0xe984c9cb…` | none | no | no |
| Owner `router.pay` 0.006 USDC `0xee8d4ad4…` | `celo_bfbdb432be74` | yes | yes |
| 0.01 CELO transfer `0xaae36152…` | `celo_bfbdb432be74` | yes | yes |
| v3 session payout `0x5cdb35e6…` | none (outer input) | no | yes (inner call, `celo_bfbdb432be74`) |
| v3 session grant `0x5a4eb1e2…` | none | no | no |
| v2 session revoke `0x43c34398…` | none | no | no |

The relay builds the grant, session payout, identity and revoke transactions itself, so ProxyPin cannot append the outer tag to them.

## Next steps

- The walkthrough video is at [https://youtu.be/4XL05Stgfq0](https://youtu.be/4XL05Stgfq0). The public demo page is at [https://proxypin-allahumuhyy767-3163s-projects.vercel.app](https://proxypin-allahumuhyy767-3163s-projects.vercel.app).
- The live v3 router session expires on 2026-12-18 at 18:56 WAT. After that `isValidKey` reads false and a new grant needs a new session key and about 9 CELO for KeyStore registration. `npm run verify` reports the days left.
- Add storage-proof verification for EIP-1967 tokens such as USD₮. The core release uses callable getters for its on-chain check. The live block-header hash test provides a starting point for the proof work.
