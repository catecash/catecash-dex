# CATE-20 DEX v1: draft specification

**Status:** historical, inactive AMM draft. The [DEX roadmap direction](DEX_DIRECTION.md) is now standing CATE-20 sale offers with native CATE payment and requires atomic node-enforced settlement. This two-CATE-20 pool design is superseded for DEX work. Its reference parser and reducer remain installed with activation disabled; no pool exists. This document defines a constant-product AMM for pairs of version 3 CATE-20 tokens. It does not trade native CATE, shielded assets, legacy CATE-20 tokens, or assets on another chain.

## 1. Execution and trust boundary

Each operation is carried by one Catecash transparent transaction. A CATE-20 DEX indexer replays confirmed blocks and changes token, pool, and LP state deterministically. Catecash miners validate the carrier transaction and its signature, but **do not validate DEX state transitions**. Every participant must use an indexer that implements the same version, network genesis, and activation height. A website or quote server has no settlement authority.

Pool reserves are protocol state, not coins held by a P2PKH key. A successful operation moves CATE-20 base units between an account balance and a pool reserve in one indexer transition. There is no operator key that can withdraw pool tokens. The accounting identity for each ticker is:

`issued supply = sum(account balances) + sum(pool reserves)`

LP shares are recorded in DEX state and are nontransferable in v1. They are claims on a pool's reserves, not a separately issued CATE-20 token.

## 2. Network and asset identity

- A deployment chooses a Catecash network genesis hash, an activation block height, and a DEX protocol version. These values are published and pinned by indexers and wallets before the first pool operation. Records before activation are inert. A DEX record on another network is unrelated state.
- Only version 3, fixed-supply CATE-20 tickers are eligible. Each ticker is 1–8 uppercase ASCII letters and has eight decimals. The existing CATE-20 indexer must recognize the token deployment before the pool operation.
- A pair contains two distinct tickers, sorted in ascending byte order as `token0` and `token1`. The ordered 16-byte ticker tuple uniquely identifies a pool on that network. Exactly one pool may exist per pair in v1.
- All token amounts and LP shares are unsigned integer base units. No floating-point arithmetic or display decimals enter protocol decisions. A v1 operation is inert if any encoded amount, resulting balance, reserve, or LP supply exceeds `2^64 - 1`.

## 3. Carrier and authorization

The DEX uses a distinct versioned `CATD` record in one zero-value transparent `OP_RETURN` output with a single direct data push. Every v1 payload is at most 58 bytes. A transaction with zero or more than one syntactically valid DEX record is inert for DEX purposes. A transaction containing both a valid CATE-20 record and a valid DEX record is inert for **both** protocols, preventing disagreement about which transition to apply.

The owner is the HASH160 of the compressed public key in the first transparent input. That input must spend a P2PKH output to the same HASH160 and use `SIGHASH_ALL`, as in CATE-20 v3. This binds the owner signature to every transaction output, including the DEX record. The owner must have a spendable native CATE UTXO to pay the chain fee, but native CATE is never deposited into the pool.

Every operation contains the owner's next CATE-20 account nonce. A successful DEX operation consumes that nonce; an inert operation consumes nothing. Existing CATE-20 transfers and DEX operations share the same nonce sequence. A height deadline is also encoded. An operation is inert if mined after its deadline. A deadline is inclusive at its encoded block height. A wallet must choose a deadline that allows for ordinary confirmation delay; the deadline is not a promise of inclusion.

The operations are `create`, `add`, `remove`, and `swap-exact-in`. All integers are unsigned big-endian. An integer field must use its exact width; a ticker is uppercase ASCII followed by zero padding to eight bytes. Reject extra bytes, noncanonical padding, zero values in positive-only fields, an unordered pair, and unknown versions or opcodes.

| Offset | Bytes | Field |
| --- | ---: | --- |
| 0 | 4 | ASCII `CATD` |
| 4 | 1 | Version `01` |
| 5 | 1 | Opcode: create `01`, add `02`, remove `03`, swap exact input `04` |
| 6 | 8 | `token0` |
| 14 | 8 | `token1` |
| 22 | 8 | Owner's next CATE-20 nonce |
| 30 | 4 | Inclusive expiry block height |

For create and add, offsets 34, 42, and 50 are `amount0`, `amount1`, and `minShares`, each u64; total payload length is 58. For remove, these positions are `shares`, `min0`, and `min1`, also totaling 58 bytes. For swap, byte 34 is direction (`00` means token0 input, `01` means token1 input); offsets 35 and 43 are u64 `amountIn` and `minOut`; total length is 51 bytes. All amount and share fields are positive except remove's `min0` and `min1`, which may be zero. Reject every other length.

## 4. Pool creation

`create(token0, token1, amount0, amount1, minShares, nonce, deadline)` is the only way to establish a pool. Both token amounts must be positive. Pool creation and initial funding are one transition: reject an empty pool or a second pool for the pair. The creator must own both token amounts at the point the record is applied.

Let `root = floor(sqrt(amount0 × amount1))`, using arbitrary-precision integer intermediate arithmetic and the greatest integer square root. Require `root > MINIMUM_LIQUIDITY`, where `MINIMUM_LIQUIDITY = 1000` LP base units. Mint `root - MINIMUM_LIQUIDITY` LP shares to the creator and permanently lock `MINIMUM_LIQUIDITY` shares. Require the creator's minted shares to be at least `minShares`, and require `minShares > 0`.

On success, debit the creator's two balances, initialize reserves to the exact deposited amounts, set total LP supply to `root`, assign the creator's shares, and consume the nonce. The initial reserve ratio sets the initial market price; the protocol supplies no external price oracle. Locked shares can never be withdrawn or transferred.

## 5. Add liquidity

`add(token0, token1, max0, max1, minShares, nonce, deadline)` uses positive maximum spend amounts and a positive minimum number of LP shares. Let existing reserves be `r0`, `r1` and total LP supply be `L`; all must be positive.

Calculate `shares = min(floor(max0 × L / r0), floor(max1 × L / r1))`. Require `shares > 0` and `shares >= minShares`. Calculate the actual debits as `used0 = ceil(shares × r0 / L)` and `used1 = ceil(shares × r1 / L)`. Require both `used` values positive, within their respective maxima and the owner's balances. Ceil division is `(numerator + denominator - 1) // denominator` for positive integers.

On success, debit `used0` and `used1`, add them to reserves, mint `shares` to the owner, increase `L` by `shares`, and consume the nonce. Unused maxima remain in the owner's balances. There is no fee for adding liquidity. Integer rounding can slightly change the reserve ratio; the same calculations apply on every indexer.

## 6. Remove liquidity

`remove(token0, token1, shares, min0, min1, nonce, deadline)` burns a positive number of the owner's unlocked LP shares. Let existing reserves be `r0`, `r1` and total LP supply be `L`.

Calculate `out0 = floor(shares × r0 / L)` and `out1 = floor(shares × r1 / L)`. Require both outputs positive and at least their respective encoded minima. Require the owner to hold at least `shares`. The permanent `MINIMUM_LIQUIDITY` shares are not owned by any account and cannot be burned.

On success, burn the owner's shares, decrease total LP supply and both reserves, credit both output amounts to the owner, and consume the nonce. The locked shares keep both reserves nonzero.

## 7. Swap exact input

`swap-exact-in(token0, token1, direction, amountIn, minOut, nonce, deadline)` takes a positive exact input amount, a positive minimum output, and a direction that selects input token 0 or 1. Let `reserveIn` and `reserveOut` be the pre-swap reserves in that direction. The fixed v1 fee is **30 basis points**, entirely retained by the pool for LPs. Let `FEE_DENOMINATOR = 10000` and `FEE_NUMERATOR = 9970`.

Calculate with arbitrary-precision integer intermediates:

```text
inAfterFee = amountIn × 9970
amountOut = floor(reserveOut × inAfterFee /
                  (reserveIn × 10000 + inAfterFee))
```

Require the input balance to cover `amountIn`; require `amountOut > 0`, `amountOut >= minOut`, and `amountOut < reserveOut`. On success, debit the owner's input token, add the **full** `amountIn` to its reserve, subtract `amountOut` from the output reserve, credit the output token to the owner, and consume the nonce. The retained fee increases the pool's value; it does not mint LP shares or pay an administrator.

`minOut` is the user's slippage bound. It is checked against the actual pool state at the transaction's position in the confirmed block. A quote is informational until the transaction is mined. A swap may become inert if earlier transactions move the price or if the deadline passes. The native Catecash transaction fee can still be paid for an inert DEX operation.

## 8. Ordering, failure, and reorganization

An indexer applies blocks in canonical height order and transactions in serialized block order. It first classifies CATE-20 and DEX records, then applies at most one token-state transition per transaction. Every operation reads the state produced by all earlier valid operations. A transaction's nonce, balances, pool state, slippage limits, deadline, and arithmetic bounds are checked before changing state. If any check fails, the whole DEX operation is inert: no token, reserve, LP, or nonce change occurs.

Mempool order and quote-server order are not authoritative. A chain reorganization rolls back disconnected blocks and replays the replacement canonical blocks in their order. Clients should show confirmation depth and not treat an unconfirmed quote or operation as final. Replay from genesis or the agreed protocol start must produce exactly the same balances, reserves, shares, and accepted/inert record decisions.

## 9. Required invariants and test vectors

An implementation must check after every accepted transition:

1. Every account balance, pool reserve, owned LP balance, and LP total is a nonnegative integer within the v1 bound.
2. For each token, issued supply equals all account balances plus all pool reserves. No DEX operation changes issued supply.
3. For each pool, total LP shares equal all owned shares plus the permanently locked shares.
4. A swap's `reserveIn × reserveOut` does not decrease, using the pre-swap and post-swap reserve pairs and arbitrary-precision arithmetic.
5. Failed operations make no state change, including no nonce change.

Before activation, publish byte-level records and expected state roots for creation, add, remove, swaps in both directions, exact rounding boundaries, depleted balances, expired deadlines, duplicate nonces, pool creation races, block-order changes, and reorganizations. Run the same vectors through two independent implementations.

## 10. Launch decisions still open

This draft fixes the v1 economic arithmetic and byte layout but **does not authorize a network launch**. The following remain open: network genesis and activation height, independent implementation vectors and state roots, and an agreed state snapshot format. Review initial-price manipulation, transaction ordering, small-pool price impact, chain reorganizations, and wallet recovery. Public liquidity requires independent security review and a funded testnet rehearsal.
