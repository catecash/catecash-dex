// Local buyer completion. This produces a fully signed transaction for review;
// no transaction is broadcast here.
import { coinOwner, coinOutpoint, coinValue, confirmedCoin,
  validateAcceptedIntentOffer } from './seller-intent.mjs';

const fail = code => Object.assign(Error(code), { code });

export async function completeAcceptedIntentFill({ node, relay, offer, buyer,
  feeZat, sign, verify, minConfirmations = 1 }) {
  if (!Number.isSafeInteger(feeZat) || feeZat <= 0 ||
      typeof sign !== 'function' || typeof verify !== 'function')
    throw fail('invalid_buyer_request');
  const intent = await validateAcceptedIntentOffer({ node, relay, offer, verify,
    minConfirmations });
  const buyerOwner = coinOwner(buyer);
  if (buyerOwner === intent.seller) throw fail('self_trade');
  const funding = coinOutpoint(buyer);
  for (const seller of offer.seller) {
    const outpoint = coinOutpoint(seller);
    if (funding.txid === outpoint.txid && funding.vout === outpoint.vout)
      throw fail('duplicate_funding_outpoint');
  }
  const value = coinValue(buyer);
  const price = Number(intent.priceCatemoto);
  if (!Number.isSafeInteger(price) || price <= 0 ||
      !Number.isSafeInteger(price + feeZat) || value < price + feeZat)
    throw fail('insufficient_funding');
  const change = value - price - feeZat;
  if (change > 0 && change < 1_000) throw fail('dust_change');
  await confirmedCoin(node, buyer, buyerOwner);
  const rawHex = await sign({ operation: 'buyer_fill_intent', offer, buyer,
    fee_zat: feeZat });
  if (typeof rawHex !== 'string' || !/^[0-9a-f]+$/i.test(rawHex) || rawHex.length % 2)
    throw fail('invalid_signed_fill');
  await verify({ operation: 'verify_intent_fill', offer, buyer, raw_hex: rawHex });
  return { raw_hex: rawHex, intent, buyer: buyerOwner, fee_zat: feeZat,
    priceCatemoto: intent.priceCatemoto, change_zat: change };
}
