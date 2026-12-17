# Testnet ignored-spend smoke test — 2026-12-17

Scope: the dedicated project-wallet IOSROUND seller on hosted Catecash Testnet.
No Mainnet transaction was sent. The seller and independent recipient wallet
files stayed in the ignored `.local/catecash-test-wallets/testnet/` directory.
An owner-only backup of the seller wallet was made before the funded run.

- Before the run, the relay reported the expected Testnet genesis with its
  scanned height at the tip, and the dedicated wallet matched Testnet. The
  seller had `4199999999999999999` IOSROUND base units and next nonce `1`;
  the independent recipient had `1` IOSROUND base unit.
- Buyer funding transaction
  `c330ee4b5080eacbb045905a060a214cf65dcc930923b0c29538366c640088fe`
  confirmed. Its change provided a spendable native CATE output after ten blocks.
- Sell intent transaction
  `5b05b259addf6cae0556069b50ae12349f04606dd4264a05eb2276edd6f82ef0`
  was accepted at block 82,373 for one IOSROUND base unit, price 1,000
  catemoto, nonce 1, and inclusive expiry block 82,871. The seller's token
  balance stayed the same and next nonce became `2`.
- With that intent accepted, the seller broadcast a one-unit IOSROUND transfer
  to the independent recipient using nonce 2. Native transaction
  `ff9cac9426d786da1ba4cdb0d690b5648bbb88ec1c40924b55f2af65a56b9fe5`
  confirmed in block
  `032e6e9c47971f9299c2471fe7257ce194a87fc30ccf8385a6ca613a1cbd9fb9`
  with two confirmations at the final check. It spent the intent change
  output. Its 99,975,000-catemoto input and 99,971,000-catemoto output
  imply a 4,000-catemoto native fee.

At relay tip 82,385, equal to scanned height, the seller still had
`4199999999999999999` IOSROUND base units and next nonce `2`. The independent
recipient still had `1` IOSROUND base unit. The intent remained `accepted`.
The native inscription confirmed and paid its fee while the relay ignored its
same-ticker transfer record for CATE-20 accounting. The public relay exposes
the resulting balances and nonce, not a per-record `applied` verdict.

The earlier Testnet funded fill and controlled service restart are recorded in
`source/zingolib/docs/catecash-dex-wallet-testnet-evidence-2026-12-17.md` and
`deploy/testnet-intent-rollout.md`. Focused token tests cover inclusive
expiry, single fill, and reorganization replay; DEX tests cover the Testnet
network gate and stale relay. This smoke did not force a live reorganization.
