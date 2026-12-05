# Mainnet demo

## Verify without keys (judges start here)

You do not need any funded key, `.env` or secret to check the mainnet claims. From a fresh clone:

```sh
npm ci
npm run verify
```

`npm run verify` only reads public Celo mainnet state (`https://forno.celo.org`, falling back to `https://rpc.ankr.com/celo` and `https://celo.drpc.org`; `--rpc <url>` or `CELO_RPC_URL` is tried first). It prints PASS or FAIL for each check and exits 1 on any failure. It checks:

- the pin the router reads (`router.checker()`, `router.token()`, `PinCheck.pins(USDC)` against the live USDC implementation, admin and code hashes, and a simulated `PinCheck.check(USDC)`);
- the live v3 session key `0xA04fc4A6F0267EfDF0b66cCf1d72d9957fBe04a4` (Altana SDK `getKeys` and KeyStore `getKeys` / `getPublicKey` / `isValidKey`, expiry 2026-12-18 18:56 WAT, on-chain allowlist `PinCheckRouter.pay` only for ProxyPin, 3 USDC per week spend limit), and that the superseded v1 and v2 keys are revoked;
- every transaction hash in the README, this file and the static page: receipt status, sender, the claimed event (for payouts, `PinChecked` before the USDC transfer to the claimed payee), and the `celo_` attribution suffix;
- the replay refusal: `router.settled(batchId)` for every router payout, and an archive `eth_call` replay of the v3 session payout that reverts with `AlreadySettled`;
- ERC-8004 identity #10235 owned by the wallet.

`npm run verify -- --json docs/verify-report.json` refreshes the report that the static page in `docs/` displays. Who enforces what: the Altana session (SDK, relay and the account's on-chain key permissions) enforces the call allowlist and the weekly cap; `PinCheckRouter` enforces the pin and one-time settlement.

## Owner-run sequence (needs keys)

Run these steps in the repository as the wallet owner. The signing commands show a plan and require `PROXYPIN_ALLOW_MAINNET=yes` and an interactive `42220`. Use the Celo mainnet address printed by the key command throughout.

Altana SDK 1.1.0 re-prices at execute. ProxyPin checks a fresh quote after approval, and the SDK sets the signed maximum from its own pricing. The weekly cap is the on-chain bound for session payments and their USDC fees. Admin-signed grant and revoke fees are bounded only by the wallet balance, so fund the wallet with demo amounts only.

`ADMIN_FEE_CAP_USDC` blocks a grant when a quoted USDC fee exceeds the cap. If a revoke quote exceeds the cap, the plan shows a warning and asks you to type `REVOKE` after confirming `42220`.

1. Install and build, then create the keys.

   ```sh
   npm ci
   forge build --root contracts
   npm run keys:new
   ```

   Create the public repository and enroll on Loops before running `npm run deploy:pincheck`. Set `PROXYPIN_REPO_SLUG` and the assigned `ATTRIBUTION_CODE` in `.env`. Set `PROXYPIN_ALLOW_MAINNET=yes`. [Loops event page](https://loops.house/agents-open-for-business)

2. Fund the wallet on Celo. KeyStore registration is about 9.3 CELO per key (oracle-priced, about USD 0.50). The first grant needs two keys and a 10% margin that is refunded. Hold about 21 CELO for registration plus about 0.2 CELO for direct transactions. A balance of 5 USDC covers the demo. Confirm these estimates against the live quotes before sending.

   ```sh
   npm run deploy:plan
   npm run status
   ```

3. Deploy and copy the confirmed contract address into `PINCHECK_ADDRESS` in `.env`.

   ```sh
   npm run deploy:pincheck
   npm run pins:show
   npm run pins:set
   ```

   Review the approved USDC implementation, admin and hashes in the pin plan before confirming.

4. Prepare and grant the session.

   ```sh
   npm run session:prepare
   npm run session:plan
   npm run session:grant
   ```

   The prepare command signs an off-chain Celo delegation authorization. The first grant uses it on-chain. Show the CELO and USDC needed versus held in the quote. Top up any shortfall and rerun the quote. Show the confirmed grant, returned permissions, the ERC-8004 agent ID and its 8004scan link. Use the KeyStore wallet address as the XP address.

5. Edit a copy of `payouts.example.csv`. Use a real contractor outside the team, their EIP-55 checksummed address, and an amount that leaves room for fees inside the session cap.

   ```sh
   npm run pay:plan -- payouts.csv
   npm run pay:run -- payouts.csv
   ```

   Show the receipt, the first check and the contractor transfer.

6. Create `demo-payout.csv` with one real recipient and no more than 0.01 USDC. Set a separate deliberately mismatched pin entry for the existing USD₮ proxy. The USD₮ pin uses a zero proxy hash so the first check reverts before it needs any getter. The transaction leaves the USDC pin intact.

   ```sh
   npm run demo:pin
   npm run demo:mismatch -- demo-payout.csv
   ```

   Show the before and after USDC balances. An unchanged recipient balance is the payment-blocked evidence. An on-chain revert can still charge the wallet a relay fee. A quote refusal stops submission, and a pre-inclusion relay rejection can return without a receipt. Record the relay status and inspect the receipt when a transaction hash is available. The fork test separately demonstrates an actual USDC implementation-slot change.

7. Revoke and attempt the tiny payout again before the original expiry.

   ```sh
   npm run session:revoke
   npm run agent:try-after-revoke -- demo-payout.csv
   npm run status
   ```

   Show the revoke transaction, the refusal phase and `isValidKey = false`. A quote refusal can stop the attempt before signing. Record a pending result as pending until its status is known.

8. Verify every observed hash for deployment, pinning, grant legs, identity registration, payouts, the demo pin and revocation.

   ```sh
   npm run tags:verify -- <txHash>
   ```

   The inner-call marker can appear inside a relay transaction. Hackathon credit for that placement is unconfirmed.

9. Verify the deployed contract with Sourcify using the same compiler and settings as deployment.

   ```sh
   forge verify-contract --root contracts --verifier sourcify --chain 42220 \
     --constructor-args "$(cast abi-encode 'constructor(address)' <walletAddress>)" \
     <pinCheckAddress> src/PinCheck.sol:PinCheck
   ```

   Substitute both addresses before running. Add the resulting public links and IDs to the README placeholders.

10. Remove `PROXYPIN_ALLOW_MAINNET=yes` from `.env`.

The steps above are the first, v1 recording. The live Celo mainnet session is v2, the strict router. It was run on 4 December 2026 as follows. Every direct transaction now carries the Loops-issued tag `celo_bfbdb432be74`. Earlier v2 setup transactions carried `celo_036f1d881df3`.

```sh
npm run deploy:router:plan
npm run deploy:router            # PinCheckRouter(PinCheck, USDC), tagged
# set PINCHECK_ROUTER_ADDRESS in .env to the printed address
npm run router:plan
npm run router:approve           # USDC.approve(router, SESSION_WEEKLY_CAP_USDC), tagged
npm run session:plan             # allowlist is only PinCheckRouter.pay
npm run session:grant            # needs a fresh AGENT_SESSION_PRIVATE_KEY, see below
npm run pay:run -- router-demo.csv
npm run enforce:proof -- router-demo.csv
```

Notes from the run:

- **New session key.** A revoked KeyStore key cannot be registered again ("key already registered"). After a revoke, put a new `AGENT_SESSION_PRIVATE_KEY` in `.env` and update `sessionAddress` in `data/wallet.json` before `session:grant`.
- **Funding.** The relay quoted about 10.1 CELO for the key registration (most of it is refunded) and under 0.03 USDC in fees. The wallet had about 26.6 CELO and ended at about 17.4 CELO.
- **Payout list.** The router stores a batch id per payout list and Unix week, so `router.pay` with the same list and amounts reverts with `AlreadySettled` until the next Unix week. Use a different amount for a second demo payout in the same week.
- **Allowance.** `pay:run` reads the USDC allowance of the router before it submits and stops if it is below the payout.
- **Proof.** `enforce:proof` only quotes. It shows that a direct `USDC.transfer` and a same-week replay are refused. It cannot spend funds.

The router deployment and approval do not change the PinCheck address or the v1 hashes in the README.