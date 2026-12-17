// Local seller handoff. The signing callbacks run in the seller's wallet;
// neither the DEX service nor the relay receives a private key.
import { createHash } from 'node:crypto';
import { encodeIntent, encodeFill } from './intent-record.mjs';
import { requireAcceptedIntent } from './intent-gate.mjs';
import { intentNetwork } from './intent-network.mjs';

const TXID = /^[0-9a-f]{64}$/;
const ACCOUNT = /^[0-9a-f]{40}$/;
const fail = code => Object.assign(Error(code), { code });
const hash160 = bytes => createHash('ripemd160').update(createHash('sha256').update(bytes).digest()).digest('hex');

export function coinOwner(coin) {
  if (!Array.isArray(coin?.pubkey) || coin.pubkey.length !== 33 ||
      !coin.pubkey.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ||
      ![2, 3].includes(coin.pubkey[0])) throw fail('invalid_seller_coin');
  return hash160(Buffer.from(coin.pubkey));
}
export function coinOutpoint(coin) {
  if (!Array.isArray(coin?.txid) || coin.txid.length !== 32 ||
      !coin.txid.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ||
      !Number.isSafeInteger(coin.vout) || coin.vout < 0) throw fail('invalid_seller_coin');
  return { txid: Buffer.from(coin.txid).reverse().toString('hex'), vout: coin.vout };
}
export function coinValue(coin) {
  if (!Number.isSafeInteger(coin?.value_zat) || coin.value_zat <= 0)
    throw fail('invalid_seller_coin');
  return coin.value_zat;
}
export async function confirmedCoin(node, coin, seller) {
  const { txid, vout } = coinOutpoint(coin);
  if (coinOwner(coin) !== seller) throw fail('wrong_seller_coin');
  const parent = await node.call('getrawtransaction', [txid, 1]);
  const output = parent?.vout?.[vout];
  if (parent?.vin?.[0]?.coinbase || !output ||
      output.scriptPubKey?.hex?.toLowerCase() !== `76a914${seller}88ac` ||
      output.valueZat !== coinValue(coin)) throw fail('seller_prevout_mismatch');
  const live = await node.call('gettxout', [txid, vout, true]);
  if (!live || !Number.isSafeInteger(live.confirmations) || live.confirmations < 1 ||
      live.scriptPubKey?.hex?.toLowerCase() !== `76a914${seller}88ac`)
    throw fail('seller_outpoint_spent');
  return { txid, vout };
}

/** Build signed raw intent bytes locally; the caller reviews before broadcast. */
export async function buildSellerIntent({ node, source, terms, anchorZat, feeZat, sign }) {
  if (typeof sign !== 'function' || !Number.isSafeInteger(anchorZat) || anchorZat < 1_000 ||
      !Number.isSafeInteger(feeZat) || feeZat <= 0) throw fail('invalid_intent_request');
  if (!terms || Object.keys(terms).sort().join(',') !==
      'amount,expiryHeight,nonce,priceCatemoto,ticker') throw fail('invalid_intent_terms');
  const network = intentNetwork(await node.call('getblockhash', [0]));
  if (!network) throw fail('wrong_network');
  const tip = await node.call('getblockcount');
  const record = encodeIntent(terms, network);
  if (!Number.isSafeInteger(tip) || tip < 1 || tip >= Number(terms.expiryHeight))
    throw fail('intent_expired');
  await confirmedCoin(node, source, coinOwner(source));
  return sign({ operation: 'build_intent', source, intent_hex: record.toString('hex'),
    tip_height: tip, anchor_zat: anchorZat, fee_zat: feeZat });
}

/** Check accepted relay state and exact chain UTXOs before local partial signing. */
async function acceptedSellerContext({ node, relay, intentTxid, seller, minConfirmations = 1 }) {
  if (!TXID.test(intentTxid) || !Array.isArray(seller) || seller.length !== 2)
    throw fail('invalid_intent_request');
  const accepted = await requireAcceptedIntent(node, relay, intentTxid, minConfirmations);
  if (!ACCOUNT.test(accepted.seller) || coinOwner(seller[0]) !== accepted.seller ||
      coinOwner(seller[1]) !== accepted.seller) throw fail('wrong_seller_coin');
  const record = encodeIntent({ ticker: accepted.ticker, amount: accepted.amount,
    nonce: accepted.nonce, priceCatemoto: accepted.priceCatemoto,
    expiryHeight: String(accepted.expiryHeight) }, accepted.network);
  const intentTx = await node.call('getrawtransaction', [intentTxid, 1]);
  if (!Number.isSafeInteger(intentTx?.confirmations) || intentTx.confirmations < minConfirmations ||
      intentTx.vout?.[0]?.valueZat !== 0 ||
      intentTx.vout[0].scriptPubKey?.hex?.toLowerCase() !== `6a33${record.toString('hex')}`)
    throw fail('intent_chain_mismatch');
  const anchor = coinOutpoint(seller[0]);
  const extra = coinOutpoint(seller[1]);
  if (anchor.txid !== intentTxid || anchor.vout !== 1 ||
      (extra.txid === anchor.txid && extra.vout === anchor.vout))
    throw fail('wrong_intent_anchor');
  await confirmedCoin(node, seller[0], accepted.seller);
  await confirmedCoin(node, seller[1], accepted.seller);
  return { accepted, record };
}

export async function signAcceptedIntentOffer({ node, relay, intentTxid, seller,
  sign, verify, minConfirmations = 1 }) {
  if (typeof sign !== 'function' || typeof verify !== 'function')
    throw fail('invalid_intent_request');
  const { accepted, record } = await acceptedSellerContext({ node, relay, intentTxid,
    seller, minConfirmations });
  const offer = await sign({ operation: 'seller_sign_intent_fill', seller,
    intent_hex: record.toString('hex'), intent_txid: intentTxid });
  const expectedFill = encodeFill({ intentTxid, intentVout: '1' }, accepted.network);
  if (!offer || !Array.isArray(offer.intent_record) ||
      !Buffer.from(offer.intent_record).equals(record) ||
      !Array.isArray(offer.intent_txid) ||
      !Buffer.from(offer.intent_txid).equals(Buffer.from(intentTxid, 'hex')) ||
      !Array.isArray(offer.fill_record) ||
      !Buffer.from(offer.fill_record).equals(expectedFill) ||
      !Array.isArray(offer.seller) || offer.seller.length !== 2 ||
      offer.seller.some((coin, i) => coinOutpoint(coin).txid !== coinOutpoint(seller[i]).txid ||
        coin.vout !== seller[i].vout || coinValue(coin) !== coinValue(seller[i]) ||
        coinOwner(coin) !== accepted.seller))
    throw fail('signed_offer_mismatch');
  await verify({ operation: 'verify_intent_offer', offer });
  return { offer, intent: accepted };
}

/** Independently recheck an imported seller offer against accepted relay and chain state. */
export async function validateAcceptedIntentOffer({ node, relay, offer, verify,
  minConfirmations = 1 }) {
  if (!offer || !Array.isArray(offer.intent_txid) || offer.intent_txid.length !== 32 ||
      !offer.intent_txid.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ||
      typeof verify !== 'function') throw fail('invalid_intent_offer');
  const intentTxid = Buffer.from(offer.intent_txid).toString('hex');
  const { accepted, record } = await acceptedSellerContext({ node, relay, intentTxid,
    seller: offer.seller, minConfirmations });
  const fill = encodeFill({ intentTxid, intentVout: '1' }, accepted.network);
  const price = Number(accepted.priceCatemoto);
  const payout = offer.seller[0].value_zat + offer.seller[1].value_zat + price;
  if (!Array.isArray(offer.intent_record) || !Buffer.from(offer.intent_record).equals(record) ||
      !Array.isArray(offer.fill_record) || !Buffer.from(offer.fill_record).equals(fill) ||
      offer.expiry_height !== accepted.expiryHeight ||
      !Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(payout) ||
      offer.payout_zat !== payout) throw fail('intent_offer_mismatch');
  await verify({ operation: 'verify_intent_offer', offer });
  return accepted;
}
