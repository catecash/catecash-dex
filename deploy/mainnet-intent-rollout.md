# Mainnet intent DEX rollout

Status: the private relay and DEX cutover is complete, and the public intent
and DEX routes are open. The live relay accepts intent records from height
`80311`. No funded Mainnet intent or fill had been sent at this checkpoint.

This release uses the intent DEX: the relay applies CATE-20 accounting from
confirmed records. A competing same-ticker inscription during an accepted
intent can confirm and pay a CATE fee while its token transfer is ignored.

## Public release checkpoint (2026-12-17)

- The operator opened `https://relay.catecash.com/intent/*` and
  `https://relay.catecash.com/dex/*` after the private cutover. Public
  `/dex/offers` returned `200` with `[]`, unknown intent IDs returned
  `intent_not_found`, and `/state` remained closed. The public Caddyfile
  candidate SHA-256 was
  `655268eaf9f4d7789dccbc3961b0aba711be43efd70be114e4e7cd84ba918740`.
  The previous configuration was backed up on the host.
- The relay reported Mainnet genesis
  `050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323`,
  scanned height and tip `80285`, and intent activation height `80311` at the
  last recorded public check. The open HTTP route did not yet make intent
  records active.
- Catecash iOS 1.4 build 348, including its first Apple Watch companion,
  was uploaded from a locally signed IPA. App Store Connect accepted the
  submission at 2:39 p.m. Pacific on December 17, 2026, under ID
  `bb25a656-9e40-47e5-854f-13ca000b09a2`. Its status was Waiting for Review,
  with automatic release selected after approval.
- The funded local Mainnet vault wallet copy reached height `80286` and
  reported 4,999.99664 spendable CATE in Ironwood. Its Nym-backed sync was
  stopped after high CPU use. The original vault file was unchanged. The
  dedicated DEX seller and buyer wallets remained unfunded, and the vault
  address held no CATE-20 token. No funded Mainnet swap was submitted.
- The operator requested the public route and app submission before a funded
  Mainnet smoke trade. A funded intent, listing, fill, and competing-transfer
  accounting check remain open rollout evidence.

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
- At this preparation checkpoint, live Mainnet services and the live indexer's
  unset intent activation were unchanged. The Mainnet project wallets were
  unfunded, and the mobile PR #5 funded Testnet ignored-spend smoke was blocked.

## Private cutover evidence (2026-12-17)

- Preflight reached height `80060`. The promoted shadow checkpoint was captured
  at height `80062`; its database SHA-256 is
  `64c38723870fba10e20f48477eeefb4a646b3fad726d4b3a59ce80b0dc97949a`
  and state SHA-256 is
  `7765c924fc61735787a212c9cbae07afba3b36a5ee516118cafefd1f996090b9`.
  After promotion, the live relay and node matched at height `80065`. A later
  check matched Mainnet genesis and both tips at height `80067`, hash
  `01ad3c39f2d5834f648a9d00495ff56a7df74a3aef858c55a3ee0eb768b97115`;
  relay scan height equaled tip, `/status` returned `200` with no error, and
  systemd reported no service errors.
- The live indexer is pinned to image ID
  `4e3cf0d280ea7ef151a71aeb9449b7fad3e99dab137c47f095cd27743ab02ade`
  and unit SHA-256
  `8f59612129e8092e2518073d9c57aa78472bbc9003060b73f5542ae7bbf9e244`.
  The private DEX uses the verified image config ID above and unit SHA-256
  `bd86120377737036c3b4b7d45a4af9517382585b6614b418adbf9027aad12516`.
  Immediate and earlier rollback backups are under
  `/root/catecash-mainnet-immediate-precutover-20261217-cf34062` and
  `/root/catecash-mainnet-preintent-20261217-cf34062` on the Mainnet host.
- The private DEX at loopback port `18090` now uses the live relay at `18081`.
  Its `/offers` returned `200` and `[]`. Public `/dex/offers` and
  `/intent/zero-id` still returned `404`. No intent was accepted
  and no funded Mainnet transaction was submitted. Funded validation, mobile
  Release build, and public route publication remain pending.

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
