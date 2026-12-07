# DEX direction: standing CATE-20 sale offers

Canonical [Catecash Roadmap item](https://github.com/orgs/catecash/projects/1?pane=issue&itemId=318742144).

**Decision:** The DEX roadmap item uses an inscription-marketplace-style standing-offer flow, similar in interaction to a Bitcoin Ordinals marketplace. It does not use a liquidity pool or automated market maker. This decision supersedes the [CATD two-CATE-20 AMM draft](SPEC.md) **for DEX roadmap work**. The CATD specification and inactive indexer code remain historical prototypes; this decision does not activate, remove, or reinterpret them.

## Intended sale flow

1. A seller chooses a CATE-20 asset, amount, native CATE price, expiry, and sale terms. The seller posts a partially signed offer while retaining control of their keys.
2. A buyer reviews the exact asset, amount, price, fees, expiry, seller authorization, and token state. The buyer adds native CATE funding and signs the completed transaction.
3. A fully signed fill is broadcast. A confirmed fill consumes the offer exactly once. Conflicting fills, cancellation, expiry, and reorganization recovery need explicit rules.

The DEX may list offers and coordinate transaction construction. It must not hold either party's keys or funds. Wallets must verify the signed terms and chain state independently of the listing service.

## Nonnegotiable atomicity requirement

Native CATE payment and CATE-20 ownership transfer must settle **all-or-nothing under Catecash node rules**. A native transaction containing both payment and token bytes is insufficient by itself. Today a node can confirm the CATE payment while a CATE-20 relay later treats the token record as inert because of a stale nonce, insufficient token balance, malformed record, or another token-state rule. The buyer could pay and receive no tokens.

The local CATS standing-sale candidate demonstrates partial signing and relay-side checks, but **does not meet this atomicity requirement**. It is local prototype work, not a ready or deployed DEX. Its proposed CATS activation must remain disabled. A relay's pre-broadcast approval cannot substitute for node-enforced token validity because chain state may change before inclusion and the node does not consult that relay.

## Release gate and open design choices

Before any funded activation, specify and implement node-enforced token ownership, balances, nonces, sale-record validity, and native payment in one state transition. A failure of either leg must reject the whole fill, including its native payment and fee effects. Define the new token namespace or migration boundary against historical CAT2 overlay balances; full network-genesis binding; offer expiry, cancellation and replay protection; seller outpoint reservation; buyer funding and fee rules; same-block ordering and competing fills; and rollback after reorganizations. Demonstrate invalid-token rejection of the **entire** proposed fill, funded local and Testnet fills, restart and reorg recovery, independent state agreement, and security review before any public launch.

The separate prospective [WCATECASH wrapper and pool/launchpad architecture](https://github.com/catecash/catecash-launchpad/blob/main/docs/architecture-and-boundaries.md) remains documented. It is a different product and design track; this decision does not delete or silently change it. The fixed-rate Catecash–Solana Catecoin swap and optional Solana USDC market are separate products as well.
