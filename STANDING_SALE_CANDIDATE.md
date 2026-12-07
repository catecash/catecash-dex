# Public standing CATE-20 sale candidate

**Local prototype only. Not activated, deployed, or compatible with existing CAT2 transfers.**

## Roles and chain boundary

The DEX posts a seller's standing offer, checks a configured open-source relay's token balance, nonce, and indexed tip, coordinates both parties' signatures, and broadcasts only a fully signed transaction. Wallets review the exact offer and sign their own transparent P2PKH inputs. The DEX trusts its configured relay; the user trusts the DEX's trade presentation. The relay does not hold keys or authorize native CATE transactions. Catecash nodes validate the ordinary final transaction and its signatures, not CATE-20 balances. A native payment can therefore confirm while the sale record is inert to a relay. The DEX must disclose that residual risk to the buyer.

## Candidate one-transaction construction

The seller reserves **two distinct P2PKH outpoints** and creates a Catecash V6 transaction template with input 0 and input 1 first. Output 0 pays the seller's P2PKH hash exactly `value(input 0) + value(input 1) + priceZat`. Output 1 is a zero-value direct-push `OP_RETURN` CATS sale record. Both seller inputs must have the same P2PKH owner. Seller input 0 is signed `SIGHASH_SINGLE|ANYONECANPAY` (`0x83`), committing to payout output 0; seller input 1 is signed `0x83`, committing to the sale record in output 1. The signed template fixes transaction version, branch, lock time, and expiry as determined by Catecash V6 signature rules. The buyer later appends **one** P2PKH funding input at index 2, optionally one non-OP_RETURN change output, and signs its input with `SIGHASH_ALL` (`0x01`) over the final transaction. Buyer input 2's P2PKH signer is the token recipient. This derivation allows an unknown buyer to fill the listing without changing the seller's signed sale record. Both parties must verify all transaction fields their signatures cover, funding, fee, and output positions before signing or broadcast.

The exact canonical CATS v1 payload candidate is 51 bytes, all integer fields unsigned big endian:

| Offset | Bytes | Value |
| --- | ---: | --- |
| 0 | 4 | ASCII `CATS` |
| 4 | 1 | version `01` |
| 5 | 1 | sale opcode `01` |
| 6 | 1 | network tag: Devnet `01`, Testnet `02`, Mainnet `03` |
| 7 | 8 | uppercase A–Z ticker, zero padded |
| 15 | 16 | positive CATE-20 base-unit amount |
| 31 | 8 | seller's next relay nonce |
| 39 | 8 | positive native CATE price in zats |
| 47 | 4 | inclusive expiry block height |

No concatenated, second recognized, or trailing protocol record is valid. A full network-genesis binding and exact activation heights must be fixed before any network use; the one-byte network tag is insufficient by itself for final cross-chain replay protection. Existing CAT2 v3 bytes and its first-input `SIGHASH_ALL` rule remain unchanged. `CATS` is a new relay rule, disabled by default in existing relays.

At confirmation the relay checks: canonical CATS record and network; expiry; two distinct seller outpoints and signatures with `0x83`; the same seller P2PKH prevout for both; payout output 0 to that seller for the exact sum plus price; recipient from buyer input 2 signed `0x01`; one protocol record; v3 ticker, seller token balance and next nonce at this transaction's serialized position in confirmed chain order. Exact previous output values must be resolved from chain outputs in integer zats, not from rounded RPC `prevout.value` floats. A successful sale debits the seller's tokens, credits the buyer, and consumes the seller nonce once. Failed relay checks make the token record inert, while real native outputs and fees remain. A later spend of either seller outpoint prevents a fill; token balance/nonce can become stale even while the outpoints remain unspent. A confirmed fill cannot be retroactively canceled. Reorgs roll back and replay relay state on the canonical branch.

## Local code and remaining gates

`writer/src/lib.rs` creates the seller's real V6 `0x83` partial signatures, lets a buyer add funding and sign `0x01`, and verifies all three signatures against the final transaction. `standing-sale.mjs` remains a record/shape prototype; its scriptSig inspection is **not** cryptographic verification. `offer-book.mjs` and `dex-service.mjs` store offers, call the Rust signature verifier, check exact source-output values and unspentness through node RPC, require a current relay state, and submit only a complete raw transaction. A submission with an ambiguous RPC outcome remains `submitting` for manual reconciliation instead of being automatically retried. The token indexer has an optional, Devnet-only CATS activation height; it applies a confirmed canonical sale at its chain position and shares the seller nonce with CAT2. Ordinary CAT2 transfers remain unchanged.

Before Devnet use: connect both wallets to the signed-offer/fill handoff without exposing keys to the DEX, choose the CATS activation height and replay the indexer, verify native policy accepts the exact V6 transaction, test actual broadcast and confirmation with existing Devnet wallets, and handle monitoring and access control for the DEX endpoint. No Mainnet/Testnet activation follows automatically. Proposed node-level OP_RETURN structural typing is documented separately and is not current node behavior or a prerequisite silently imposed by this candidate.
