# Testnet intent DEX rollout

Status: preparation. The Devnet intent protocol remains active only on Devnet. Do not enable Testnet submissions until the Testnet codec, indexer, DEX, wallet signer, and checks below agree.

## Preparation record, 2026-12-17

- DEX source revision: `d86d7ddc3c5fac658cd8e40be5f1a5c616ba2336` on `test/cate20-buyer-fill-interop`.
- Token indexer source revision: `054808d20c7ec83e907a3c55bd2cb3b1dc1e963e` on `test/testnet-intent-indexer`.
- DEX source-only build context: 143 files, SHA-256 manifest digest `0c7ab35f597358ff952fc3cc493cec3e7d5b33ed315226daa273396fe277bc90`.
- Token source-only build context: 15 files, SHA-256 manifest digest `9fd78d8c9c7e72dd10a5e4c0abe1c764acf4fa5e9e50d7a0b66404295d3aee05`.
- Token image staged on node two as `localhost/catecash-token:intent-testnet-candidate`, image ID `b40cc081d10f857bff57874be437aace0d8cd1be52f0cf1ba4bbb058b01033e4`. No service uses it yet.
- DEX image staged on node two as `localhost/catecash-dex:intent-testnet-candidate`, image ID `fd9ce32b5cbdcbbb6554f1a5f4dbe833af162cee2e5cfd921d2d4e74b09a7ba7`. No service uses it yet.
- Native signer source revision: `443889e43a29a2256760e8cceb65b866a113ddb5` on `integration/cate20-testnet-intent`. The three-slice iOS binding prerelease is `ios-binding-443889e43`, SHA-256 `08616002da177dc179ffa8e51e4ce59d2f4cfb497b10c9c951d5976582d09f2e`. The mobile candidate fetched and verified the archive and passed a Release simulator build.
- The Testnet game wallet's public address `EMFqxgGMwzAV36V1HiP9M5U4gY981x7CNMD` held 100,000,000 catemoto and 4,200,000,000,000,000,000 `IOSROUND` base units at relay tip 81,074. Wallet material remains in the ignored local test wallet directory.
- Existing node and indexer were healthy at the read-only audit: Testnet genesis matched, relay tip matched node tip, DEX activation was unset. Testnet DEX port `18090` and explorer forwarding port `3033` were free. The existing tunnel account needs a restricted `18090` forwarding permission.
- Combined Testnet Caddy candidate passed `caddy validate` locally. No hosted Caddy route or unit was changed.
- At live tip 81,079, Testnet intent activation height 81,160 was selected. A null-activation shadow independently replayed through block 41,268, then stopped. The candidate loader discards legacy checkpoints missing fill accounting data, so a separate fresh shadow with activation 81,160 is replaying from block one on private loopback port 18083. The live 18081 indexer and public routes remain unchanged pending matched-tip parity.

## Network and service layout

- Testnet genesis: `15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2`.
- Intent and fill records use the distinct Testnet network tag `02` after an explicit future activation height. The seller and ticker reservation rule stays unchanged.
- The CATE-20 indexer and DEX run as separate Podman containers on Testnet node two. The DEX reads the indexer and Zebra RPC over loopback. Its offer database has a dedicated restricted host directory.
- The explorer VM's `relay-testnet.catecash.com` route serves the indexer. The DEX route uses the restricted SSH tunnel in `catecash-dex-testnet-tunnel.service`. The node must allow forwarding to `127.0.0.1:18090` from that tunnel account before starting it.
- Testnet Zebra currently disables RPC cookie authentication. The DEX must support an unauthenticated loopback RPC connection before this service unit can start. Keep the node RPC bound to loopback.

## Pre-activation checks

1. Freeze reviewed source revisions for the indexer, DEX, Rust writer, and wallet bindings. Build source-only images; record image IDs and confirm the build contexts exclude wallet material, local files, and credentials.
2. Replay Testnet CATE-20 history from block one into a separate checkpoint with the future intent height configured. Compare genesis, tip height/hash, balances, nonces, and a ledger digest with the current Testnet indexer. Back up the current checkpoint and units.
3. Run the token, DEX, writer, and wallet tests with Testnet positive and wrong-network vectors. Verify an accepted intent blocks later same-seller, same-ticker debits through expiry, while other sellers and tickers remain usable.
4. Check node two loopback ports `18081` and `18090`, Testnet RPC at `34352`, host UID/GID ownership of `/var/lib/catecash-dex-testnet`, and the restricted tunnel's `18090` forwarding permission.
5. Start the new indexer and compare its status with the node tip. Start the DEX on loopback. Verify its rejected, stale, and read-only offer routes before opening public writes.
6. Validate the combined Caddyfile and start the explorer-VM tunnel. Check public Testnet `/status`, `/intent/ID`, `/dex/offers`, CORS preflight, and rejection of `/state` and direct RPC paths. Verify node and explorer health.
7. Use dedicated Testnet game wallets for a funded seller intent, listing, buyer fill, confirmation, and reorganization/restart checks. Record exact transactions, block hashes, image IDs, and observed final balances. Keep Mainnet unchanged.

If an infrastructure check fails before the first Testnet intent, restore the prior relay route, units, and checkpoint. After an intent confirms, preserve its history and close new DEX submissions while diagnosing any accounting fault.
