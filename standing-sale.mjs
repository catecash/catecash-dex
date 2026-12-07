// Candidate standing-sale protocol. This is deliberately separate from CAT2/CATD.
// No network has activated CATS. Native signatures must be verified by Catecash.
const MAGIC = Buffer.from('CATS');
const MAX64 = (1n << 64n) - 1n;
const MAX128 = (1n << 128n) - 1n;
const NETWORK = Object.freeze({ devnet: 1, testnet: 2, mainnet: 3 });
const TICKER = /^[A-Z]{1,8}$/;
const HASH160 = /^[0-9a-f]{40}$/;

function uint(value, max, positive = false) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) throw Error('noncanonical integer');
  const n = BigInt(value);
  if (n > max || (positive && n === 0n)) throw Error('integer out of range');
  return n;
}
function put(n, width) {
  const b = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) { b[i] = Number(n & 255n); n >>= 8n; }
  return b;
}
function get(b, at, width) {
  let n = 0n;
  for (let i = at; i < at + width; i++) n = (n << 8n) | BigInt(b[i]);
  return n.toString();
}
export function encodeSale({ network, ticker, amount, nonce, priceZat, expiryHeight }) {
  if (!(network in NETWORK) || !TICKER.test(ticker)) throw Error('invalid network or ticker');
  const tick = Buffer.alloc(8); tick.write(ticker, 'ascii');
  return Buffer.concat([MAGIC, Buffer.from([1, 1, NETWORK[network]]), tick,
    put(uint(amount, MAX128, true), 16), put(uint(nonce, MAX64), 8),
    put(uint(priceZat, MAX64, true), 8), put(uint(expiryHeight, 0xffffffffn, true), 4)]);
}
export function decodeSale(payload) {
  const b = Buffer.from(payload);
  if (b.length !== 51 || !b.subarray(0, 4).equals(MAGIC) || b[4] !== 1 || b[5] !== 1) return null;
  const network = Object.keys(NETWORK).find(k => NETWORK[k] === b[6]);
  if (!network) return null;
  const tick = b.subarray(7, 15), end = tick.indexOf(0);
  const ticker = tick.subarray(0, end < 0 ? 8 : end).toString('ascii');
  if (!TICKER.test(ticker) || (end >= 0 && tick.subarray(end).some(x => x !== 0))) return null;
  const sale = { network, ticker, amount: get(b, 15, 16), nonce: get(b, 31, 8),
    priceZat: get(b, 39, 8), expiryHeight: get(b, 47, 4) };
  try { return encodeSale(sale).equals(b) ? sale : null; } catch { return null; }
}
export function saleScript(sale) {
  const payload = encodeSale(sale);
  return Buffer.concat([Buffer.from([0x6a, payload.length]), payload]).toString('hex');
}

// This inspects decoded RPC transaction/prevout data. It is a relay rule, not
// proof that a transaction signature or a token balance is valid on chain.
function signer(vin, requiredHashType) {
  const script = vin?.scriptSig?.hex;
  const prev = vin?.prevout?.scriptPubKey?.hex;
  if (typeof script !== 'string' || typeof prev !== 'string' || !/^[0-9a-f]*$/i.test(script)) return null;
  const b = Buffer.from(script, 'hex');
  if (b.length < 70 || b[0] < 9 || b[0] > 75) return null;
  const pubAt = 1 + b[0];
  if (b[pubAt - 1] !== requiredHashType || b[pubAt] !== 33 || b.length !== pubAt + 34) return null;
  const pub = b.subarray(pubAt + 1);
  if (![2, 3].includes(pub[0])) return null;
  const hash = createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest('hex');
  return prev.toLowerCase() === `76a914${hash}88ac` ? hash : null;
}
import { createHash } from 'node:crypto';

function p2pkhOutput(out) {
  const s = out?.scriptPubKey?.hex?.toLowerCase();
  return typeof s === 'string' && /^76a914[0-9a-f]{40}88ac$/.test(s) ? s.slice(6, 46) : null;
}
function zat(value) { return uint(value, MAX64); }

// DEX handoff. The wallet must serialize the V6 transaction and produce real
// 0x83 seller signatures over these exact two input/output positions.
export function offerTemplate(sale, sellerInputs, sellerHash) {
  if (!HASH160.test(sellerHash) || !Array.isArray(sellerInputs) || sellerInputs.length !== 2 ||
      sellerInputs.some(i => !/^[0-9a-f]{64}$/.test(i.txid) || !Number.isInteger(i.vout) || i.vout < 0 ||
        !i.valueZat || i.scriptPubKey?.hex?.toLowerCase() !== `76a914${sellerHash}88ac`) ||
      (sellerInputs[0].txid === sellerInputs[1].txid && sellerInputs[0].vout === sellerInputs[1].vout))
    throw Error('two distinct seller P2PKH outpoints required');
  const deposit = sellerInputs.reduce((n, i) => n + zat(i.valueZat), 0n);
  const payout = deposit + uint(sale.priceZat, MAX64, true);
  if (payout > MAX64) throw Error('payout overflow');
  return { version: 6, expiryHeight: Number(sale.expiryHeight),
    vin: sellerInputs.map(i => ({ txid: i.txid, vout: i.vout, prevout: {
      valueZat: i.valueZat, scriptPubKey: i.scriptPubKey } })),
    vout: [{ valueZat: payout.toString(), scriptPubKey: { hex: `76a914${sellerHash}88ac` } },
      { valueZat: '0', scriptPubKey: { hex: saleScript(sale) } }] };
}

// Buyer wallet may add funding inputs and change outputs, then signs its inputs
// SIGHASH_ALL. The DEX must not mutate the seller prefix or re-sign for either party.
export function assembleFill(signedOffer, buyerInputs, changeOutputs = []) {
  if (!Array.isArray(signedOffer?.vin) || signedOffer.vin.length !== 2 ||
      !Array.isArray(signedOffer.vout) || signedOffer.vout.length !== 2 ||
      !Array.isArray(buyerInputs) || !buyerInputs.length || !Array.isArray(changeOutputs) ||
      changeOutputs.some(o => o?.scriptPubKey?.hex?.toLowerCase().startsWith('6a')))
    throw Error('invalid fill template');
  // A JSON copy prevents the coordinator from mutating the posted offer object.
  const result = structuredClone(signedOffer);
  result.vin.push(...structuredClone(buyerInputs));
  result.vout.push(...structuredClone(changeOutputs));
  return result;
}

export function inspectFill(tx, network, height, tokenState) {
  if (!(network in NETWORK) || !Number.isSafeInteger(height) || height < 0) return { status: 'invalid_context' };
  const vin = tx?.vin, vout = tx?.vout;
  if (!Array.isArray(vin) || vin.length < 3 || !Array.isArray(vout) || vout.length < 2)
    return { status: 'invalid_structure' };
  if (vin[0].txid === vin[1].txid && vin[0].vout === vin[1].vout)
    return { status: 'invalid_structure' };
  const seller = signer(vin[0], 0x83);
  if (!seller || signer(vin[1], 0x83) !== seller) return { status: 'invalid_seller_signature_shape' };
  const buyer = signer(vin[2], 0x01);
  if (!buyer || buyer === seller) return { status: 'invalid_buyer_signature_shape' };
  const op = vout[1];
  const script = op?.scriptPubKey?.hex;
  if (typeof script !== 'string' || !/^6a[0-4b][0-9a-f]*$/i.test(script)) return { status: 'invalid_sale_record' };
  const bytes = Buffer.from(script, 'hex');
  if (bytes.length !== bytes[1] + 2) return { status: 'invalid_sale_record' };
  const sale = decodeSale(bytes.subarray(2));
  if (!sale || sale.network !== network || height > Number(sale.expiryHeight) ||
      (tx.expiryheight ?? tx.expiryHeight) !== Number(sale.expiryHeight) || op.valueZat !== '0')
    return { status: 'invalid_sale_record' };
  if (vout.slice(2).some(out => out?.scriptPubKey?.hex?.toLowerCase().startsWith('6a')))
    return { status: 'invalid_structure' };
  if (p2pkhOutput(vout[0]) !== seller) return { status: 'invalid_payout' };
  let sellerIn, payout;
  try {
    sellerIn = zat(vin[0].prevout.valueZat) + zat(vin[1].prevout.valueZat);
    payout = zat(vout[0].valueZat);
  } catch { return { status: 'invalid_amount' }; }
  if (payout !== sellerIn + BigInt(sale.priceZat)) return { status: 'invalid_payout' };
  if (!tokenState || tokenState.indexedHeight < height - 1 || tokenState.stale)
    return { status: 'token_state_unavailable', sale, seller, buyer };
  const relay = { source: tokenState.source ?? null, indexedHeight: tokenState.indexedHeight,
    indexedHash: tokenState.indexedHash ?? null };
  const token = tokenState.tokens?.[sale.ticker];
  if (token?.version !== 3) return { status: 'token_state_inert', sale, seller, buyer, relay };
  const account = token.balances?.[seller] ?? '0';
  const nonce = tokenState.nonces?.[seller] ?? '0';
  if (BigInt(account) < BigInt(sale.amount) || BigInt(nonce) !== BigInt(sale.nonce))
    return { status: 'token_state_inert', sale, seller, buyer, relay };
  return { status: 'candidate', sale, seller, buyer, relay };
}

// Relay accounting runs only after a confirmed, ordinarily valid chain transaction.
export function applyFill(state, inspected) {
  if (inspected.status !== 'candidate') return false;
  const { sale, seller, buyer } = inspected;
  const token = state.tokens?.[sale.ticker];
  if (!token || token.version !== 3 || BigInt(state.nonces?.[seller] ?? '0') !== BigInt(sale.nonce) ||
      BigInt(token.balances?.[seller] ?? '0') < BigInt(sale.amount)) return false;
  token.balances[seller] = (BigInt(token.balances[seller]) - BigInt(sale.amount)).toString();
  token.balances[buyer] = (BigInt(token.balances[buyer] ?? '0') + BigInt(sale.amount)).toString();
  state.nonces[seller] = (BigInt(sale.nonce) + 1n).toString();
  return true;
}
