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
