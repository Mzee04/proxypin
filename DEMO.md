# Mainnet demo

Run these steps in the repository as the wallet owner. The signing commands show a plan and require `PROXYPIN_ALLOW_MAINNET=yes` and an interactive `42220`. Use the Celo mainnet address printed by the key command throughout.

1. Install and build, then create the keys.

   ```sh
   npm ci
   forge build --root contracts
   npm run keys:new
   ```

   Set `PROXYPIN_REPO_SLUG` and the assigned `ATTRIBUTION_CODE` in `.env`. Set `PROXYPIN_ALLOW_MAINNET=yes`. Confirm the enrollment details on the [event page](https://loops.house/agents-open-for-business).

2. Fund the wallet on Celo. Start with 3–5 USDC for the demo. Use the deployment estimate for the initial CELO gas budget and top up to the grant quote before confirming the grant. Keep some CELO for the direct transactions and enough USDC for the payout and relay quotes.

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

   Show the before and after USDC balances. A quote rejection has no submission. An execute rejection without a receipt has no inclusion when the relay reports a pre-inclusion status. An included attempt has a transaction hash. Record the observed outcome and check the receipt and balances. The fork test separately demonstrates an actual USDC implementation-slot change.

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
