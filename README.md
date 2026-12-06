# Catecash DEX protocol

This repository contains a draft protocol for a native Catecash automated market maker between two CATE-20 tokens. The first deliverable is the [CATE-20 DEX v1 specification](SPEC.md). A [reference record parser and pool reducer](https://github.com/catecash/catecash-token/blob/main/src/dex.mjs) is installed in the Catecash token indexers with activation disabled. No funded pool or live trading is included.

The design records operations in Catecash transparent transactions and applies them through deterministic CATE-20 indexers. Catecash consensus does not currently validate CATE-20 balances or pool arithmetic. The protocol therefore depends on independently reproducible indexer rules and a clearly chosen activation height. It does not support native CATE as a pool asset.

The design is a review draft. Its transaction format, activation parameters, and economic rules must be finalized and tested before any network launch.

## Related protocol

- [CATE-20 transparent protocol](https://github.com/catecash/catecash-token/blob/main/SPEC.md)
- [CATE-20 writer and indexer](https://github.com/catecash/catecash-token)
