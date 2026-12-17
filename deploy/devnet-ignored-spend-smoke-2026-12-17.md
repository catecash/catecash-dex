# Devnet ignored-spend smoke test — 2026-12-17

Scope: one project-wallet IOSDVQ sell intent and one same-ticker transfer
attempt on hosted Catecash Devnet. No Testnet or Mainnet transaction was sent.

- The public relay and Devnet node reported the same genesis and tip before
  submission. The seller had IOSDVQ and confirmed native CATE funding.
- The DEX accepted the seller's one-base-unit IOSDVQ intent transaction
  `f27be759056aa56a2af77821d2d59f8b678a469cb876a144edab781b4efbde76`.
  The relay accepted it at block 82,893 with nonce 14 and inclusive expiry
  height 82,992. The seller's next CATE-20 nonce became 15.
- While that intent was accepted, the project seller broadcast a one-base-unit
  IOSDVQ transfer record using nonce 15. Native transaction
  `f04e7d86d6730bd72a25d4a3ad921027bd36ca32ffd7c980791b56e3b097a4ff`
  confirmed with two confirmations. The writer reported a 20,000-catemoto
  native fee.
- At relay tip 82,905, which matched the node tip, the seller's IOSDVQ
  balance was unchanged at `4199999999799999994` base units, the seller's
  next token nonce was still 15, and the recipient's IOSDVQ balance was
  unchanged at `200000000` base units. The intent remained `accepted`.

Result: the native transaction confirmed and incurred a native fee, while the
relay gave its same-ticker transfer record no CATE-20 accounting effect. The
private loopback `/state` endpoint exposes aggregate state, not a per-record
`applied` verdict; unchanged balances and nonce at a caught-up tip are the
observed accounting evidence.

This test did not exercise the wallet warning UI. Intent expiry, cancellation,
fills, and reorganizations were outside this smoke test.
