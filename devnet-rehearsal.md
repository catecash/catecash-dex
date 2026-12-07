# Step 4 rehearsal status

The local end-to-end rehearsal uses synthetic keys and a simulated Devnet node.
It runs the real Rust transaction writer and verifier, the DEX offer book, and
the CATE-20 relay reducer. It does not broadcast a transaction or use a project
wallet.

Run from `source/catecash-dex`:

```sh
cd writer && cargo +1.91.0 build --offline
cd .. && node --test devnet-rehearsal.mjs
node --test *.test.mjs
cd ../catecash-token && npm test
```

The rehearsal covers intent transaction signing, acceptance gating, seller
partial signatures, buyer funding and signature, DEX pre-broadcast checks,
native confirmation before relay completion, applied token movement, DEX
restart, and reorganization rollback. The focused suites cover wrong payout
and intent, expiry, duplicate fills, spent anchor, invalid signatures, and
indexer checkpoint recovery.

The funded Devnet rehearsal completed on December 6, 2026 using the standard
iOS Devnet wallet: index 0 sold 1 IOSDVQ to index 1 for 5,000 zats. Docker was
down on the local workstation; the hosted Devnet relay and DEX handled the
transaction. See the [rollout record](deploy/devnet-intent-rollout-2026-12-06.md).

| Stage | Devnet transaction | Observed result |
| --- | --- | --- |
| Fund index 1 | `558784a1b5ce6c61d53ed1812130ffc409f6e1da1cbd8c51aa5fb16eff90ced0` | Confirmed 30,000-zat buyer output, 99,959,000-zat index 0 change; 5,000-zat fee |
| Inscribe intent | `b4a274a5ae48e4848b4c8147f0730c7ef0222f1545b262613e075406422aeb7a` | Relay accepted index 0's 1 IOSDVQ offer at 5,000 zats, expiry height 47,137 |
| Atomic fill | `ee3537e754b3b78a7d24f6b13a1e9d039297da0b491e2427c9a7c00d8d82feea` | DEX `complete` with 1 confirmation; relay `filled` at height 46,143 |

The relay reduced index 0's IOSDVQ balance from 41,999,999,999 to
41,999,999,998 tokens and increased index 1's balance from 1 to 2 tokens.
Seller and buyer signatures were produced with separate owner-only local key
files. The key files and one-off transaction scripts remain under ignored
`local/`; no key material was sent to the DEX or relay.
