# Mainnet intent DEX rollout

Status: preparation only. Mainnet relay intent activation is unset and public
`/intent/*` and `/dex/*` routes are closed. The first Mainnet intent transaction
has not been sent.

The current live Mainnet token indexer uses image tag `dex-74aa8c4`. The
tracked `cate20-indexer-mainnet.service` names an older image. Capture the
running unit and image ID before replacing any service configuration.
This release uses the intent DEX: the relay applies CATE-20 accounting from
confirmed records. A competing same-ticker inscription during an accepted
intent can confirm and pay a CATE fee while its token transfer is ignored.

## Private preparation evidence (2026-12-17)

- The shadow Mainnet token replay used future intent activation height `80311`.
  At the same tip as the live indexer, height `79875`, both reported block hash
  `0260a3ba9dc4dcf213f3c9495a93ca9d0ce4ebd75312118243685e884aefd5f6`.
  Their canonical ledger SHA-256 matched at
  `bc246bef3cd9b0a8d84d965ea66b39cba0960cb369b08fe30d0f35152c511e6b`,
  and their confirmed-block prefix JSON SHA-256 matched at
  `1ed44f248e0cc392c35e214d0ba83173c84f5112a73a8a856c074c664f59aa86`.
- A source-only ARM64 DEX image was built and verified locally from reviewed
  source commit `0e8f335`. Its OCI archive SHA-256 is
  `7c5271f3345f1cad34c8f163a0749c9ac942d1bc0accd8c9c57097fa7d21dc7b`,
  OCI index digest is
  `sha256:800b32435feeb30b9f4f1952368c4dbc7e65270bed8e5874cf7e8e24c49813c9`,
  and imported image config ID is
  `eba1b38a389543f9f4e76c082b22b71ef29605f3bbd71954fb3f1678ca2a771d`.
  The local provenance manifest is
  `/private/tmp/catecash-dex-mainnet-arm64-0e8f335-provenance.json` (SHA-256
  `56ee51f82f31e8f698e4ec7092cd395964c393df6563423532a4dcad011cd8df`).
- The private DEX candidate returned `200` and `[]` from loopback
  `/offers`, and `404` for an unknown offer. Public `/dex/offers` and
  `/intent/zero-ID` still returned `404`.
- The iOS binding prerelease `ios-binding-90ad1ce70` was built locally with
  Xcode 27.2; its release asset SHA-256 is
  `36c291dba5a4f27df03ffd84ec559997c7e7da840e57e84ba9d7db092bdcbe8f`.
  This does not establish a mobile Release build or funded trade.
- Live Mainnet services and the live indexer's unset intent activation remain
  unchanged. The Mainnet project wallets are unfunded, and the mobile PR #5
  funded Testnet ignored-spend smoke is blocked. No public cutover has occurred.

## Private promotion gates

1. Merge reviewed relay, DEX writer, wallet binding, and mobile revisions.
   Record each source commit, image ID, binding checksum, and network tag `03`.
   Build source-only images; keep wallet material and credentials outside build
   contexts. Mount the node RPC cookie read-only into each container.
2. Choose a future intent activation height. Replay Mainnet from block one
   into a separate owner-restricted checkpoint with that height configured.
   Keep the shadow relay on loopback port `18083`. Compare genesis, tip and
   hash, balances, nonces, and a canonical digest of tokens, nonces, pools,
   and standard activation against the current indexer at the same tip and
   again after new blocks. Keep the live activation unset during the replay.
3. Back up the current Mainnet indexer unit, image ID, checkpoint and state,
   plus the explorer Caddyfile. Create a restricted DEX data directory for
   UID `999` and GID `988`. Stage the DEX candidate on loopback port `18090`
   against the shadow relay at `18083`; validate the read-only RPC cookie
   mount. Keep the public DEX route closed.
4. Switch the live indexer to the reviewed candidate and its replayed
   checkpoint when the shadow matches the current tip. Point the private DEX
   candidate at the live relay after cutover. Confirm node, relay, DEX, and
   explorer health before any funded submission.
5. Use the dedicated Mainnet project test wallets for a small seller intent,
   signed listing, competing same-ticker spend while accepted, then buyer fill.
   Record native
   confirmations and fees, relay balances and nonce, one fill, and intent
   status. Check persistence by restarting the indexer and DEX one at a time.
   Run wrong-network, expiry, and reorganization regression tests; do not
   force a live chain reorganization.
6. Publish `/intent/*` and `/dex/*` only after the funded evidence and mobile
   Release build pass. Validate CORS, public status, offer and fill responses,
   and rejection of `/state` and direct RPC paths. Monitor sync and offers.

Before the first accepted Mainnet intent, rollback restores the fresh live
unit, checkpoint, image, and Caddyfile. After an accepted intent, preserve its
chain history and close new submissions while diagnosing an accounting fault.
For a DEX offer left `submitting` without a transaction ID after an ambiguous
RPC result or crash, inspect the node transaction and relay fill state before
any manual reconciliation. Never blindly resubmit that fill.
