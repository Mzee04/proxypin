# ProxyPin

ProxyPin pays contractors in USDC from an Altana wallet on Celo. Celo USDC uses an upgradeable proxy. If its implementation or admin changes after review, an unattended payment agent can otherwise keep using the changed contract.

ProxyPin makes the on-chain pinned values a first check for every payment batch.

```text
Payout CSV -> read slots, getters and code hashes at one Celo block
           -> compare with the pin stored in PinCheck -> get an Altana quote
           -> Altana session batch
                1. PinCheck.check(USDC)
                2. USDC.transfer(recipient, amount)
               ...
```

## Session-key and pin-check flow

Added after README feedback from our first named user, who asked for a diagram of the session-key steps.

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
- **Session policy.** The v1 grant (now revoked) authorized `PinCheck.check(address)` and `USDC.transfer(address,uint256)` at their configured targets. The CLI puts the check first. A holder of that session key could also call USDC directly within the session policy. The allowlist, spend cap, expiry and owner revocation bounded that authority until the revoke. The v2 `PinCheckRouter` is deployed at [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD) and approved. A v2 session allowlists only `PinCheckRouter.pay`, so a direct `USDC.transfer` is outside its policy.
- **Scope.** The first check covers the current getters and bytecode hashes. It does not review token behavior or detect a change that was made and reversed before execution. The fork tests demonstrate the batch behavior with a local atomic batcher. Live relay behavior is part of the mainnet demo.

## Payment enforcement

The recorded Celo mainnet session demo used v1. `PinCheck.sol` is unchanged and remains the contract at [0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19](https://celoscan.io/address/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19). On 4 December 2026 the v2 `PinCheckRouter` was deployed on Celo mainnet at [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD) (Sourcify [exact match](https://repo.sourcify.dev/42220/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD)), bound to that PinCheck and to USDC, and the demo wallet approved it for the 3 USDC weekly cap. A tagged payout through the router ran `PinCheck.check(USDC)` before the USDC pull. Every one of these direct transactions carries the `celo_036f1d881df3` attribution tag at the end of its input.

### v1 atomic batch (live)

```text
session allowlist: PinCheck.check(address), USDC.transfer(address,uint256)
batch:             1. PinCheck.check(USDC)
                   2. USDC.transfer(recipient, amount)
```

Altana executes that batch atomically. The named-user payout, the mismatched USD₮ quote refusal, the revoke, and the post-revoke refusal all used this path. The residual case is a session key that calls `USDC.transfer` without putting `PinCheck.check` in the same batch. The weekly cap, expiry, and owner revoke still apply.

### v2 strict router (deployed and approved)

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

Live v2 state on Celo mainnet:

| Step | Transaction | Attribution |
| --- | --- | --- |
| Deploy `PinCheckRouter(PinCheck, USDC)` at `0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD` | [0x807a48a7…d3de](https://celoscan.io/tx/0x807a48a7f50571ef22e738321c0fdf3c7a2a2fbc14fa6f67ac275e278791d3de) (block 84462591) | `celo_036f1d881df3` verified, marker at end |
| `USDC.approve(router, 3 USDC)` from the demo wallet | [0xed81bfd5…44de](https://celoscan.io/tx/0xed81bfd5a3dc01e1c7eb0c2053223315e7b7fae594c9336cca1867bec9a344de) (block 84462608) | `celo_036f1d881df3` verified, marker at end |
| `router.pay([0.01 USDC])` from the demo wallet: `PinCheck.check(USDC)` passed, then `transferFrom` | [0x459f1ff6…64c1](https://celoscan.io/tx/0x459f1ff65a907f745afcdc4845655666382a328132d03cdba5584c49f35564c1) (block 84462688) | `celo_036f1d881df3` verified, marker at end |
| v2 session grant allowlisting only `PinCheckRouter.pay` | pending | relay-built |

The v2 session grant is pending. The Altana quote for it on 4 December 2026 needs about 10.11 CELO for the new KeyStore key registration, and the wallet holds about 2.6 CELO. The previous v1 session is already revoked (`isValidKey = false`), so no session can call `USDC.transfer` directly today. The router payout above was sent by the wallet owner directly, which shows the on-chain order: the `PinCheck` event, then the USDC `Transfer`, `PayoutSent` and `BatchSettled` in one transaction. Once the wallet holds enough CELO, `npm run session:grant` with `PINCHECK_ROUTER_ADDRESS` set grants a session whose only allowed call is `pay`.

### Spend windows

Three separate limits apply to v2 payments, and their windows do not line up.

- **Altana session spend limit.** `SESSION_WEEKLY_CAP_USDC` (3 USDC by default) is granted to Altana as a USDC spend limit with period `week`, and covers payments plus the session's USDC relay fees. The Altana account enforces it on-chain and decides where its week starts and ends. ProxyPin does not compute that boundary, so the cap is per Altana week, not per Unix week or per 7 days from the grant.
- **Router settle-once window.** `PinCheckRouter` stores a batch id per Unix week, `block.timestamp / 604800`, which rolls over at Thursday 00:00 UTC (01:00 WAT). The same payout list can settle once in each Unix week.
- **Router allowance.** `router:approve` sets a USDC allowance of the weekly cap. Each `pay` spends it, and it does not reset weekly. The owner tops it up with another `router:approve` or clears it with `router:revoke-allowance`.

A payout list that settled late in one Unix week can be paid again after Thursday 00:00 UTC only if the Altana spend window and the allowance both have room.

Set `PINCHECK_ROUTER_ADDRESS` only after that router is deployed and approved. Leave it empty to keep the live v1 session. `npm run deploy:router:plan`, `npm run router:plan`, `npm run router:approve`, and `npm run router:revoke-allowance` are the owner commands. Revoke and the allowance clear take `data/.revoke.lock`, which is separate from the payment write lock, and both load only `ALTANA_ADMIN_PRIVATE_KEY`.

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
| `PINCHECK_ROUTER_ADDRESS` | v2 router. The deployed router is `0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD`. When set, grants allowlist only `PinCheckRouter.pay`. Empty uses the v1 allowlist. |
| `PROXYPIN_REPO_SLUG`, `ATTRIBUTION_CODE` | Set the registered repository slug and its assigned code. The SDK must derive the same code from the slug. |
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
| `npm run tags:verify -- <hash>` | Print `verifyTx`, whether the marker ends the input, and whether the marker appears anywhere in the input. |

See [DEMO.md](DEMO.md) for the owner-run sequence. Quote amounts depend on the wallet and current relay prices. Direct sends cost CELO. KeyStore registration uses CELO, with two registrations for a new wallet. The agent requests USDC for its relay fee. The SDK quote shows the funding token for each leg. At the tested fork block the check call used 51,621 gas, estimated at 0.0104532525 CELO (about USD 0.00056) using 202.5 gwei and USD 0.054 per CELO. This estimate covers the check call. [Test results](TEST_RESULTS.md)

## ERC-8004 and ERC-8021

The first Altana grant can register the wallet in the ERC-8004 identity registry in a separate transaction. ProxyPin saves the returned agent ID and shows the 8004scan link. Altana builds some account and registry calldata internally. The grant and revoke plans show the operations, permission settings and quoted costs exposed by the SDK. [Altana ERC-8004 reference](https://docs.altana.network/sdk/erc8004)

Direct PinCheck transactions use `withAttribution` to append the code at the end of the outer input. ProxyPin appends ERC-8021 suffixes to the PinCheck and USDC calls inside its payment batch. Inner-call tags appear inside the relay transaction's input but not at its end, and whether the hackathon's indexer credits them is unconfirmed. The relay builds the outer transaction. If tagged calls are refused before inclusion, the CLI announces a fallback and shows a new untagged plan for approval. Pending and ambiguous results require reconciliation before any retry. [Celo attribution SDK](https://github.com/celo-org/attribution-tags)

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

The owner's EOA acts as the Altana wallet through EIP-7702 delegation. Every action is signed under that wallet's authority. The owner signs admin actions, and the agent signs payments with its session key. The Altana relay submits the outer transaction and pays its gas. ProxyPin pays the relay fee in USDC from the wallet. Relayed gas is excluded from builder contribution. The owner wallet sends and pays for direct PinCheck deployment, `setPin`, `clearPin`, router deployment, router approval and the router demo payout, with the attribution tag at the end of the transaction input.

Inner-call tags sit inside relayed payment transactions before the end of the outer input, and credit for them is unconfirmed.

### Named user

- **Who:** Telegram user `@porshtohbad`, outside the team.
- **How reached:** Telegram.
- **Job:** read the ProxyPin README and give honest feedback. Feedback: "the proxy pin-check before agent USDC payouts makes sense, though a quick flow diagram would make the session-key steps even clearer". The flow diagram above was added in response.
- **Payment:** 2.00 USDC from the agent's session key to `0x150d208025B6785B77c557e31dD8051eA3d91364`, in a batch that ran `PinCheck.check(USDC)` first: [0x330cfae7…9594](https://celoscan.io/tx/0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594) (confirmed, block 84435070, relay fee 0.00559 USDC).

- [x] Altana wallet on Celo mainnet — [0xe64FAA6682f6adeaC39323B05094CEE843Fe9718](https://celoscan.io/address/0xe64FAA6682f6adeaC39323B05094CEE843Fe9718)
- [x] Session key with a 3 USDC weekly cap, a contract allowlist for `PinCheck.check` and `USDC.transfer`, and a 72-hour expiry — session key `0xCa44Fb689D6FFE83006dbDA8415529418E3De590`, grant [0x3ddc9bde…0853](https://celoscan.io/tx/0x3ddc9bde15ffc2ad8ccd6af0851182ac266346336e766322d32178e67e580853); first payment under it [0x330cfae7…9594](https://celoscan.io/tx/0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594)
- [x] Revoke transaction and the agent being stopped — revoke [0xe984c9cb…3c32](https://celoscan.io/tx/0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32); KeyStore `isValidKey = false`; the agent's next 0.01 USDC attempt was refused by the relay before submission ("key hash … is unknown"), recipient balance unchanged
- [x] ERC-8004 identity registered from the wallet — agent ID **10235**, registry tx [0x9422c13a…2a9a](https://celoscan.io/tx/0x9422c13a1a14a7fc8e10184d3f677b7ef4255a7713a70dbe657ed17574332a9a), [8004scan](https://8004scan.io/agents/celo/10235)

## Demo placeholders

- Live URL — pending
- Demo video — pending
- PinCheck contract — [0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19](https://celoscan.io/address/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19), Sourcify **exact match** ([repo.sourcify.dev](https://repo.sourcify.dev/42220/0xc7612f9452ED579fBA57eD00Aefd315Ac5741B19))
- PinCheckRouter contract — [0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD](https://celoscan.io/address/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD), Sourcify **exact match** ([repo.sourcify.dev](https://repo.sourcify.dev/42220/0x2180Ae292B92c5a1AC6440572a4c4aAc582Db6cD))
- Celo mainnet transaction hashes:
  - Deploy PinCheck (attribution `celo_036f1d881df3` verified): [0xf3e8d449…987d](https://celoscan.io/tx/0xf3e8d449d983a2723454b244878541ce741d78b7d9a18f97a88ad34c419a987d)
  - Set USDC pin (attribution verified): [0xffa28d3e…60bf](https://celoscan.io/tx/0xffa28d3e4aa70fcb434395fc630ffdd5674051f311359053fb8afaceef8760bf)
  - Session grant with KeyStore registration (relay-built, no attribution marker): [0x3ddc9bde…0853](https://celoscan.io/tx/0x3ddc9bde15ffc2ad8ccd6af0851182ac266346336e766322d32178e67e580853)
  - ERC-8004 registration (relay-built, no attribution marker): [0x9422c13a…2a9a](https://celoscan.io/tx/0x9422c13a1a14a7fc8e10184d3f677b7ef4255a7713a70dbe657ed17574332a9a)
  - Deliberately mismatched USD₮ demo pin (attribution verified): [0x102ec99c…5cbf](https://celoscan.io/tx/0x102ec99c7c3a223f8e084e24891eab3551903bf50dada99d15c9bf134aae5cbf)
  - Contractor payout, 2.00 USDC to `@porshtohbad` (session-signed relay batch; inner-call attribution marker present, not at end of input): [0x330cfae7…9594](https://celoscan.io/tx/0x330cfae7136e3a571b36fe5b4287a6a41885718b418786eaa7cd0ba51bb39594)
  - Blocked mismatch attempt (USD₮ pin deliberately wrong, 0.01 USDC): the relay's simulation reverted with `ProxyCodehashMismatch` (selector `0x8c8e763b`) at quote time, so nothing was submitted and no fee was charged. Wallet 3.031393 → 3.031393 USDC, recipient 2 → 2 USDC. Recorded as `REJECTED_BEFORE_SUBMISSION` at 2026-12-03 22:12:29 UTC.
  - Session revoke (relay-built, no attribution marker): [0xe984c9cb…3c32](https://celoscan.io/tx/0xe984c9cb2569efae325b1138e15c4b963ca1a8399c1b5ec44240b98a68d43c32); fee 0.005168 USDC; `isValidKey = false` afterwards
  - Post-revoke attempt (0.01 USDC): refused at quote time, key unknown; recipient unchanged; recorded as `REJECTED_BEFORE_SUBMISSION` at 2026-12-03 22:13:32 UTC
  - Deploy PinCheckRouter (attribution verified): [0x807a48a7…d3de](https://celoscan.io/tx/0x807a48a7f50571ef22e738321c0fdf3c7a2a2fbc14fa6f67ac275e278791d3de)
  - Approve PinCheckRouter for 3 USDC (attribution verified): [0xed81bfd5…44de](https://celoscan.io/tx/0xed81bfd5a3dc01e1c7eb0c2053223315e7b7fae594c9336cca1867bec9a344de)
  - Router demo payout, 0.01 USDC to the team-controlled address `0xc4084949C8d5Be40d111665f579f6556cD4618cF`, `PinCheck.check(USDC)` then `transferFrom` in one transaction (attribution verified): [0x459f1ff6…64c1](https://celoscan.io/tx/0x459f1ff65a907f745afcdc4845655666382a328132d03cdba5584c49f35564c1)
  - v2 session grant (only `PinCheckRouter.pay` allowlisted) — pending, needs about 10.11 CELO for KeyStore registration

### Attribution tag check (`npm run tags:verify`)

| Transaction | `verifyTx` code | Marker at end | Marker anywhere |
|---|---|---|---|
| Deploy PinCheck `0xf3e8d449…` | `celo_036f1d881df3` | yes | yes |
| Set USDC pin `0xffa28d3e…` | `celo_036f1d881df3` | yes | yes |
| Demo USD₮ pin `0x102ec99c…` | `celo_036f1d881df3` | yes | yes |
| Contractor payout `0x330cfae7…` | none (outer input) | no | yes (inner call) |
| Session grant `0x3ddc9bde…` | none | no | no |
| ERC-8004 registration `0x9422c13a…` | none | no | no |
| Session revoke `0xe984c9cb…` | none | no | no |
| Deploy PinCheckRouter `0x807a48a7…` | `celo_036f1d881df3` | yes | yes |
| Approve PinCheckRouter `0xed81bfd5…` | `celo_036f1d881df3` | yes | yes |
| Router demo payout `0x459f1ff6…` | `celo_036f1d881df3` | yes | yes |

The relay builds the grant, identity and revoke transactions itself, so ProxyPin cannot append the tag to them.
- ERC-8004 agent ID — 10235
- KeyStore wallet address for Altana XP — 0xe64FAA6682f6adeaC39323B05094CEE843Fe9718

## Next steps

- Fund the wallet with about 10.2 CELO and grant the v2 session that allowlists only `PinCheckRouter.pay`. The router is deployed and approved. The v1 session is revoked.
- Add storage-proof verification for EIP-1967 tokens such as USD₮. The core release uses callable getters for its on-chain check. The live block-header hash test provides a starting point for the proof work.
