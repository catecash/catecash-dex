# Catecash DEX protocol

The Devnet [confirmed-intent flow](confirmed-intent-devnet.md) has record
parsers, relay intent acceptance, active-intent accounting, and local seller
and buyer signing. The DEX waits for relay acceptance before a seller partially
signs the fill; a buyer can then complete and verify it locally. The public
handoff accepts signed intent offers and fully signed buyer fills. It reports
`complete` only after the relay applies the same confirmed fill. The public
DEX service rejects the older standing-sale offer submission and fill route.

The earlier local [public standing sale candidate](STANDING_SALE_CANDIDATE.md) for one native CATE payment and CATE-20 transfer remains a reference prototype.

The older [CATE-20 DEX v1 specification](SPEC.md) describes an inactive automated pool between two CATE-20 tokens. A [reference record parser and pool reducer](https://github.com/catecash/catecash-token/blob/main/src/dex.mjs) is installed in the Catecash token indexers with activation disabled. No funded pool or live trading is included.

The design records operations in Catecash transparent transactions and applies them through deterministic CATE-20 indexers. Catecash consensus does not currently validate CATE-20 balances or pool arithmetic. The protocol therefore depends on independently reproducible indexer rules and a clearly chosen activation height. It does not support native CATE as a pool asset.

The design is a review draft. Its transaction format, activation parameters, and economic rules must be finalized and tested before any network launch.

## Related protocol

- [CATE-20 transparent protocol](https://github.com/catecash/catecash-token/blob/main/SPEC.md)
- [CATE-20 writer and indexer](https://github.com/catecash/catecash-token)
