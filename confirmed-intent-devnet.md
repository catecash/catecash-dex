# Confirmed intent records for Devnet

**Status:** Devnet intent acceptance, active-intent accounting, DEX readiness,
local seller and buyer signing, relay fill accounting, and the DEX handoff are
implemented.
The token indexer accepts confirmed version 2 intents on Devnet from its
configured start height, or `INTENT_ACTIVATION_HEIGHT` when set. The DEX can
list an accepted intent as `awaiting_signature`. A local seller can build the
intent transaction and partially sign its fill after acceptance. A local buyer
can complete and verify the signed fill. The relay applies a matching confirmed
fill once. The DEX marks a trade complete only after the relay reports that
specific confirmed fill and buyer.
The relay and DEX services are deployed on hosted Devnet for testing. The existing `CATS`
version 1 standing-sale candidate retains its original meaning.

## Transaction sequence and identity

A seller first confirms one intent transaction. Its first transparent input
authenticates the seller's P2PKH account with `SIGHASH_ALL`. Output 0 is the
zero-value intent carrier. Output 1 is a positive-value P2PKH output to that
same seller and is the offer's one-use native anchor. Later outputs may return
change. The intent ID is the complete on-chain outpoint `(intent txid, 1)`;
the txid is encoded in the same displayed byte order returned by Zebra RPC.
The anchor is seller-owned native CATE, not a custody address or a token escrow.
The seller's CATE-20 balance remains in their account.

After the indexer accepts the confirmed intent, the seller can partially sign
a fill. Every fill for that intent must spend its anchor as seller input 0.
Seller input 1 is another distinct P2PKH outpoint owned by the seller. Output
0 pays the seller exactly the two seller input values plus the intent price;
output 1 is the zero-value fill carrier. Seller input 0 signs output 0 and
seller input 1 signs output 1 with `SIGHASH_SINGLE|ANYONECANPAY`. A buyer adds
one P2PKH input at index 2, optionally one change output, and signs the final
transaction with `SIGHASH_ALL`. Its signer receives the tokens. Spending the
same anchor prevents two fills from confirming on one canonical branch.

The fill's Catecash transaction expiry height must equal the intent expiry
height. The indexer will accept a fill only through that height, inclusive;
ordinary token transfers resume at the next height if no fill applied. A
seller can spend the anchor outside a fill and make the offer unfillable, but
that spend must not release tokens before the intent expires. A buyer must
verify accepted intent status and anchor unspentness before signing.

## Binary payloads

Both records use one direct-push `OP_RETURN` output. All integers are unsigned
big-endian. Unknown versions, opcodes, network tags, lengths, noncanonical
ticker padding, and zero values in positive fields are invalid. The network
tag `01` means Devnet. The selected Devnet genesis and activation height must
be pinned by the indexer before these records can affect balances.

### Intent: 51 bytes

| Offset | Bytes | Field |
| --- | ---: | --- |
| 0 | 4 | ASCII `CATS` |
| 4 | 1 | Version `02` |
| 5 | 1 | Intent opcode `01` |
| 6 | 1 | Devnet tag `01` |
| 7 | 8 | Uppercase ticker, zero padded |
| 15 | 16 | Positive token base-unit amount |
| 31 | 8 | Seller's next CATE-20 nonce |
| 39 | 8 | Positive native CATE price in catemoto |
| 47 | 4 | Positive inclusive expiry height |

### Native price naming contract

`priceCatemoto` is the public JSON name for the intent's native CATE
price. It is a canonical positive decimal integer string in atomic catemoto:
`"5000"` means 5,000 catemoto, or 0.00005 CATE. One CATE is 100,000,000
catemoto. The former `priceZat` field contained the same integer, so the JSON
rename requires no multiplication, division, or rounding.

The intent still encodes that integer as an unsigned, eight-byte, big-endian
value at offset 39. This naming change does not alter the CATS version 2
record, existing inscriptions, native transaction amounts, or signatures.
The Devnet relay exposes `priceCatemoto` as its single public JSON price field.
The Devnet parser, indexer, DEX, local signer inputs, and mobile type use that
name together. The Devnet indexer checkpoint and DEX offer store were discarded
and confirmed records replayed from the fixed start height during the rollout.
There are no promoted Testnet or Mainnet intent services and no released mobile
DEX clients that require a compatibility field.

#### Local signer JSON contract

- `buildSellerIntent` receives `terms.priceCatemoto` as a canonical positive
  decimal string. It encodes that integer into the existing eight-byte CATS
  version 2 price field.
- `signAcceptedIntentOffer` and `completeAcceptedIntentFill` read
  `priceCatemoto` from the accepted relay intent. Their returned `intent`
  object preserves that string. The buyer completion result also exposes a
  top-level `priceCatemoto` decimal string.
- The Rust writer receives `intent_hex` or an offer containing `intent_record`
  bytes. It does not receive a separate JSON price field. Its transaction
  format and the existing `anchor_zat`, `fee_zat`, and coin-value fields are
  unchanged by this price-name contract.

At confirmation, the Devnet indexer requires sufficient seller balance and
the exact next nonce, then records an accepted intent and consumes that nonce.
From that transaction's position through its expiry block, a CAT2 transfer of
the same ticker by the seller is inert, regardless of the transfer amount.
The same rule blocks an older CATS sale and any CATD operation that would debit
that ticker from the seller. Credits to the seller and operations on other
tickers remain valid. An inert record changes no balance or nonce. A transfer
that precedes the intent in the same block retains its normal effect and may
make the intent itself inert. At height `expiry + 1`, ordinary transfers resume.

The intent does not remove, escrow, or freeze any tokens in the seller's
balance. The relay's accounting rule decides which CATE-20 records have an
effect. During an active intent, it ignores every other outgoing record for
that seller and ticker, even when the attempted amount is smaller than the
offered amount. The native transaction carrying such a record may still
confirm and cost a CATE fee. Its ignored CATE-20 record changes neither the
seller's token balance nor nonce, and it does not cancel or shorten the intent.
The current rule applies to the seller's entire balance of that ticker, not
only the amount offered for sale.

### Wallet warning for ignored inscriptions

Before the wallet signs a same-ticker transfer, older CATS sale, or CATD debit
while an accepted intent is active, it must show the intent and expiry height
and warn that the relay will ignore the attempted CATE-20 operation if it
confirms before the intent expires, even though the native transaction may
confirm and charge a CATE fee. Suggested copy:
"Accounting says no: this token has an active sale intent. You can inscribe
this transfer, but if it confirms during the intent the relay will ignore it
and you may still pay the CATE network fee." The wallet should offer a clear
way to stop before signing and must not show an ignored operation as a
completed token transfer. This warning is a wallet aid; relay accounting
remains authoritative for transactions broadcast by any wallet.

## Local seller signing

The local `seller-cli.mjs` has two commands. `build-intent` reads the seller's
confirmed source coin and intent terms from JSON files, verifies the Devnet
chain and source outpoint, and asks the Rust writer to sign an intent
transaction. It outputs raw transaction hex for review; it does not broadcast.
The intent transaction has the carrier at output 0 and the seller-owned anchor
at output 1. The seller chooses a positive network-appropriate fee and an
anchor of at least 1,000 zats.

The mobile wallet fetches the next nonce from the relay, proposes a 2,000-catemoto
anchor, and lets the seller change it. Its Rust binding builds and signs the
intent without sending it to a node. The app submits `{ "source": ADDRESS,
"terms": { "ticker": TICKER, "amount": AMOUNT, "nonce": NONCE,
"priceCatemoto": PRICE, "expiryHeight": HEIGHT }, "anchorCatemoto": ANCHOR,
"rawHex": SIGNED_TRANSACTION }` to `POST /intents`. The DEX checks the relay
nonce, signed transaction fields, seller funding and anchor against its current
node tip, then forwards the transaction to node `sendrawtransaction`. It returns
`{ "txid": TXID }`. A definite node rejection returns `node_rejected`; an
uncertain response returns `broadcast_unknown` and requires reconciliation
before any retry.

After the intent confirms and the relay reports it accepted, `sign-offer`
checks the relay's indexed block against the node tip, re-reads the exact
on-chain intent bytes, and verifies both seller outpoints are unspent and
owned by the same key. It then asks the Rust writer for two real partial
signatures and verifies the signed offer. The first seller coin supplied to
this command must be intent output 1. The second is a distinct confirmed
seller coin. The seller can submit this signed offer to the DEX after the
intent is listed.

Both commands read the seller's 32-byte hex key from an owner-only file through
the local adapter. The DEX repository ignores `local/` and `writer/target/`.
Keys travel only to the local Rust process over stdin. No private key is sent
to the relay, DEX service, or node RPC.

## Local buyer completion

`buyer-cli.mjs` takes the seller's signed offer JSON, a confirmed buyer funding
coin, a positive fee in zats, and the buyer's local key file. It rechecks the
accepted intent against the current Devnet relay and node tip, verifies both
seller outpoints and the buyer outpoint on chain, and rejects a self trade,
insufficient funding, or change below 1,000 zats. The Rust writer verifies the
seller's two partial signatures, appends the buyer input at index 2, signs it
with `SIGHASH_ALL`, and verifies the complete raw transaction. The command
prints the raw hex and amounts for review; it does not broadcast. Its options
are `--rpc-url`, `--rpc-auth-file`, `--relay-url`, `--writer-bin`, `--key-file`,
`--offer-file`, `--buyer-coin-file`, and `--fee-zat`.

## DEX handoff and completion

The public DEX flow is `POST /intents/INTENT_TXID/list`, then `POST /offers`
with `{ "offer": SIGNED_OFFER }`. The latter verifies the accepted intent,
exact confirmed seller outpoints, payout, and both partial signatures before
the listing becomes `open`. `GET /offers/INTENT_TXID` returns the signed offer
for the buyer to review and complete locally.

The buyer submits `{ "buyer": BUYER_COIN, "rawHex": COMPLETE_TRANSACTION_HEX }`
to `POST /offers/INTENT_TXID/fill`. The DEX checks the current relay and node
tip, all three funding outpoints, and all three transaction signatures before
calling node `sendrawtransaction`. It stores `submitting` before that call;
an ambiguous RPC result stays in that state for reconciliation rather than
being retried automatically.

`GET /offers/INTENT_TXID/status` reports `broadcast` before native
confirmation, `pending_relay` when the transaction confirms but the relay has
not caught up, and `complete` only after a current relay state says this same
fill transaction and buyer applied. A confirmed native transaction that the
current relay did not apply is `relay_inert`; a competing applied fill is
`spent`. Reorganization can move a previously complete trade back to
`broadcast`. The older version 1 sale is still rejected by the public DEX
routes.

### Fill: 43 bytes

| Offset | Bytes | Field |
| --- | ---: | --- |
| 0 | 4 | ASCII `CATS` |
| 4 | 1 | Version `02` |
| 5 | 1 | Fill opcode `02` |
| 6 | 1 | Devnet tag `01` |
| 7 | 32 | Full intent transaction ID, RPC display byte order |
| 39 | 4 | Anchor output index, exactly `00000001` |

The fill contains no copied amount, price, or nonce. The indexer reads those
from the accepted intent and does not check the seller's live token balance or
nonce again at fill time. A reference to an absent, invalid,
expired, or already filled intent has no token effect.

## Fixed byte vectors

For ticker `SALE`, amount `100`, nonce `0`, price `1000` zats, and expiry
height `100`, the intent payload is:

```text
4341545302010153414c4500000000 00000000000000000000000000000064
0000000000000000 00000000000003e8 00000064
```

For an intent txid of 32 bytes of `ab`, the fill payload is:

```text
43415453020201 abababababababababababababababababababababababababababababababab 00000001
```

Spaces in these vectors are for reading and are not transmitted. Both payloads
fit the current 75-byte direct-push carrier. The DEX and token-indexer
implementations test the same exact vectors independently.

## Deployment and review

Ordered extraction and replay now accept one intent per seller and ticker.
The relay exposes an accepted-intent query with indexed block identity; the
DEX compares it with the node tip before showing signing readiness or listing
the intent. The indexer rescans older checkpoints from its fixed start height
when enabling fill extraction because their stored records omitted fills.

The hosted Devnet relay and DEX are running the intent flow. Before a funded
Devnet trade, operators should review the configured node and relay endpoints
and exercise the transaction with a Devnet wallet. The DEX does not mark native
confirmation alone as a completed token swap. The
[Devnet rollout record](deploy/devnet-intent-rollout-2026-12-06.md) lists image
IDs, endpoints, checks, and rollback locations.

The [offline rehearsal](devnet-rehearsal.md) exercises the real Rust signer,
DEX, and relay reducer with synthetic keys. A funded Devnet confirmation is
still pending.
