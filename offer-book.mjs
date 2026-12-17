import { createHash } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { decodeSale } from './standing-sale.mjs';
import { requireAcceptedIntent } from './intent-gate.mjs';
import { validateAcceptedIntentOffer } from './seller-intent.mjs';

const HEX = /^[0-9a-f]+$/i;
const HASH = /^[0-9a-f]{64}$/i;
const MAX_RAW_HEX = 16_000;
const p2pkh = hash => `76a914${hash}88ac`;
const hash160 = bytes => createHash('ripemd160').update(createHash('sha256').update(bytes).digest()).digest('hex');
const fail = (code, message = code) => Object.assign(Error(message), { code });
const uint = value => {
  if (!Number.isSafeInteger(value) || value < 0) throw fail('invalid_chain_value');
  return BigInt(value);
};
function coinHash(coin) {
  if (!Array.isArray(coin?.pubkey) || coin.pubkey.length !== 33 ||
      !coin.pubkey.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ||
      ![2, 3].includes(coin.pubkey[0])) throw fail('invalid_coin');
  return hash160(Buffer.from(coin.pubkey));
}
function displayTxid(coin) {
  if (!Array.isArray(coin?.txid) || coin.txid.length !== 32 ||
      !coin.txid.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ||
      !Number.isSafeInteger(coin.vout) || coin.vout < 0) throw fail('invalid_coin');
  return Buffer.from(coin.txid).reverse().toString('hex');
}
function saleOf(offer) {
  if (!Array.isArray(offer?.sale_record) || offer.sale_record.length !== 51 ||
      !offer.sale_record.every(b => Number.isInteger(b) && b >= 0 && b <= 255))
    throw fail('invalid_sale');
  const sale = decodeSale(Buffer.from(offer.sale_record));
  if (!sale || sale.network !== 'devnet' || Number(sale.expiryHeight) !== offer.expiry_height)
    throw fail('invalid_sale');
  return sale;
}

// A coin's value is resolved from an integer-zat chain output. gettxout is used
// separately for unspentness; its floating CATE value is never used as an amount.
async function checkCoin(node, coin, expectedHash) {
  const txid = displayTxid(coin);
  const tx = await node.call('getrawtransaction', [txid, 1]);
  const out = tx?.vout?.[coin.vout];
  if (!out || out.scriptPubKey?.hex?.toLowerCase() !== p2pkh(expectedHash) ||
      uint(out.valueZat) !== BigInt(coin.value_zat)) throw fail('prevout_mismatch');
  const live = await node.call('gettxout', [txid, coin.vout, true]);
  if (!live || !Number.isSafeInteger(live.confirmations) || live.confirmations < 1 ||
      live.scriptPubKey?.hex?.toLowerCase() !== p2pkh(expectedHash))
    throw fail('outpoint_spent');
  return `${txid}:${coin.vout}`;
}

export class OfferBook {
  constructor({ node, relay, verify, path }) {
    this.node = node; this.relay = relay; this.verify = verify; this.path = path;
    this.offers = new Map();
    this.busy = new Set();
    this.saveTail = Promise.resolve();
  }
  async load() {
    try {
      const saved = JSON.parse(await readFile(this.path, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.offers)) throw fail('invalid_offer_store');
      for (const row of saved.offers) {
        if (!HASH.test(row.id) || !['awaiting_signature', 'open', 'submitting', 'broadcast',
          'confirmed', 'pending_relay', 'complete', 'relay_inert', 'expired', 'spent', 'stale'].includes(row.status))
          throw fail('invalid_offer_store');
        this.offers.set(row.id, row);
      }
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  async save() {
    const snapshot = JSON.stringify({ version: 1, offers: [...this.offers.values()] });
    const save = this.saveTail.then(async () => {
      const temp = `${this.path}.tmp`;
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, this.path);
    });
    this.saveTail = save.catch(() => {});
    return save;
  }
  list() { return [...this.offers.values()].map(({ id, sale, intent, seller, status, txid, relayTip }) =>
    ({ id, sale: sale ?? null, intent: intent ?? null, seller, status, txid: txid ?? null, relayTip })); }
  get(id) { return this.offers.get(id) ?? null; }
  readyToSign(intentTxid) {
    return requireAcceptedIntent(this.node, this.relay, intentTxid);
  }
  async listIntent(intentTxid) {
    const intent = await this.readyToSign(intentTxid);
    const existing = this.get(intentTxid);
    if (existing) return existing;
    const row = { id: intentTxid, intent, seller: intent.seller,
      relayTip: { height: intent.scannedHeight, hash: intent.scannedHash,
        source: this.relay.source }, status: 'awaiting_signature' };
    this.offers.set(intentTxid, row);
    await this.save();
    return row;
  }
  async createIntent(offer) {
    if (JSON.stringify(offer).length > 20_000) throw fail('offer_too_large');
    if (!Array.isArray(offer?.intent_txid) || offer.intent_txid.length !== 32 ||
        !offer.intent_txid.every(x => Number.isInteger(x) && x >= 0 && x <= 255))
      throw fail('invalid_intent_offer');
    const id = Buffer.from(offer.intent_txid).toString('hex');
    const row = this.get(id);
    if (!row) throw fail('intent_not_listed');
    if (row.status === 'open' && JSON.stringify(row.offer) === JSON.stringify(offer)) return row;
    if (row.status !== 'awaiting_signature') throw fail('offer_not_open');
    const intent = await validateAcceptedIntentOffer({ node: this.node, relay: this.relay,
      offer, verify: this.verify });
    Object.assign(row, { offer, intent, seller: intent.seller, status: 'open',
      relayTip: { height: intent.scannedHeight, hash: intent.scannedHash,
        source: this.relay.source } });
    await this.save();
    return row;
  }
  async context(offer) {
    const sale = saleOf(offer);
    const seller = coinHash(offer.seller?.[0]);
    if (coinHash(offer.seller?.[1]) !== seller ||
        displayTxid(offer.seller[0]) === displayTxid(offer.seller[1]) &&
          offer.seller[0].vout === offer.seller[1].vout) throw fail('invalid_seller');
    const height = await this.node.call('getblockcount');
    const tipHash = await this.node.call('getblockhash', [height]);
    if (!Number.isSafeInteger(height) || height >= Number(sale.expiryHeight)) throw fail('offer_expired');
    const [status, snapshot] = await Promise.all([
      this.relay.status(), this.relay.state()]);
    if (status?.error || status?.network !== 'devnet' ||
        status.saleActivationHeight === null || !Number.isSafeInteger(status.saleActivationHeight) ||
        status.saleActivationHeight > height + 1 || status.scannedHeight !== height ||
        status.scannedHash !== tipHash || snapshot?.scannedHeight !== height ||
        snapshot?.scannedHash !== tipHash) throw fail('relay_stale');
    const token = snapshot.state?.tokens?.[sale.ticker];
    if (token?.version !== 3 || BigInt(token.balances?.[seller] ?? '0') < BigInt(sale.amount) ||
        BigInt(snapshot.state?.nonces?.[seller] ?? '0') !== BigInt(sale.nonce))
      throw fail('relay_sale_inert');
    for (const coin of offer.seller) await checkCoin(this.node, coin, seller);
    return { sale, seller, relayTip: { height, hash: tipHash, source: this.relay.source } };
  }
  async create(offer) {
    if (JSON.stringify(offer).length > 20_000) throw fail('offer_too_large');
    await this.verify({ operation: 'verify_offer', offer });
    const { sale, seller, relayTip } = await this.context(offer);
    const id = createHash('sha256').update(JSON.stringify(offer)).digest('hex');
    if (this.offers.has(id)) return this.get(id);
    const row = { id, offer, sale, seller, relayTip, status: 'open' };
    this.offers.set(id, row); await this.save();
    return row;
  }
  async fill(id, buyer, rawHex) {
    const row = this.get(id);
    if (!row) throw fail('offer_not_found');
    if (row.status !== 'open' || this.busy.has(id)) throw fail('offer_not_open');
    this.busy.add(id);
    try {
    if (typeof rawHex !== 'string' || rawHex.length === 0 || rawHex.length > MAX_RAW_HEX ||
        rawHex.length % 2 || !HEX.test(rawHex)) throw fail('invalid_raw_transaction');
    if (JSON.stringify(buyer).length > 4_000) throw fail('invalid_buyer');
    const buyerHash = coinHash(buyer);
    if (buyerHash === row.seller) throw fail('self_trade');
    await this.verify({ operation: 'verify_fill', offer: row.offer, buyer, raw_hex: rawHex });
    const { relayTip } = await this.context(row.offer);
    await checkCoin(this.node, buyer, buyerHash);
    row.status = 'submitting';
    await this.save();
    const txid = await this.node.call('sendrawtransaction', [rawHex]);
    if (!HASH.test(txid)) throw fail('invalid_broadcast_response');
    Object.assign(row, { status: 'broadcast', txid, buyer: buyerHash, relayTip });
    await this.save();
    return { id, status: row.status, txid, relayTip };
    } finally { this.busy.delete(id); }
  }
  async fillIntent(id, buyer, rawHex) {
    const row = this.get(id);
    if (!row) throw fail('offer_not_found');
    if (row.status !== 'open' || !row.offer || this.busy.has(id)) throw fail('offer_not_open');
    this.busy.add(id);
    try {
      if (typeof rawHex !== 'string' || rawHex.length === 0 || rawHex.length > MAX_RAW_HEX ||
          rawHex.length % 2 || !HEX.test(rawHex)) throw fail('invalid_raw_transaction');
      if (JSON.stringify(buyer).length > 4_000) throw fail('invalid_buyer');
      const buyerHash = coinHash(buyer);
      if (buyerHash === row.seller) throw fail('self_trade');
      const intent = await validateAcceptedIntentOffer({ node: this.node, relay: this.relay,
        offer: row.offer, verify: this.verify });
      await checkCoin(this.node, buyer, buyerHash);
      await this.verify({ operation: 'verify_intent_fill', offer: row.offer,
        buyer, raw_hex: rawHex });
      row.status = 'submitting';
      await this.save();
      const txid = await this.node.call('sendrawtransaction', [rawHex]);
      if (!HASH.test(txid)) throw fail('invalid_broadcast_response');
      Object.assign(row, { status: 'broadcast', txid, buyer: buyerHash,
        relayTip: { height: intent.scannedHeight, hash: intent.scannedHash,
          source: this.relay.source } });
      await this.save();
      return { id, status: row.status, txid, relayTip: row.relayTip };
    } finally { this.busy.delete(id); }
  }
  async refreshIntentFill(row) {
    const id = row.id;
    if (row.txid) {
      let tx;
      try { tx = await this.node.call('getrawtransaction', [row.txid, 1]); }
      catch { tx = null; }
      if (!Number.isSafeInteger(tx?.confirmations) || tx.confirmations < 1) {
        row.status = 'broadcast'; row.confirmations = 0;
      } else {
        row.confirmations = tx.confirmations;
        row.status = 'pending_relay';
        const height = await this.node.call('getblockcount');
        const hash = await this.node.call('getblockhash', [height]);
        try {
          const [status, intent] = await Promise.all([this.relay.status(), this.relay.intent(id)]);
          if (!status.error && status.network === row.intent.network &&
              status.scannedHeight === height && status.scannedHash === hash &&
              intent?.scannedHeight === height && intent.scannedHash === hash &&
              intent.id === `${id}:1` && intent.txid === id) {
            if (intent.status === 'filled')
              row.status = intent.fillTxid === row.txid && intent.buyer === row.buyer
                ? 'complete' : 'spent';
            else row.status = 'relay_inert';
          }
        } catch { /* Keep native confirmation visible while the relay catches up. */ }
      }
    } else if (row.status === 'awaiting_signature' || row.status === 'open' ||
               row.status === 'stale') {
      try {
        const intent = await this.readyToSign(id);
        if (row.offer) await validateAcceptedIntentOffer({ node: this.node,
          relay: this.relay, offer: row.offer, verify: this.verify });
        row.intent = intent;
        row.status = row.offer ? 'open' : 'awaiting_signature';
      } catch (e) {
        const height = await this.node.call('getblockcount');
        row.status = height >= row.intent.expiryHeight ? 'expired' : 'stale';
        if (row.status === 'stale' && row.offer) {
          try {
            for (const coin of row.offer.seller) {
              if (!await this.node.call('gettxout', [displayTxid(coin), coin.vout, true])) {
                row.status = 'spent';
                break;
              }
            }
          } catch { /* Keep stale status if the node cannot check the outpoints. */ }
        }
      }
    }
    await this.save();
    return { id, status: row.status, txid: row.txid ?? null,
      confirmations: row.confirmations ?? 0, relayTip: row.relayTip };
  }
  async refresh(id) {
    const row = this.get(id);
    if (!row) throw fail('offer_not_found');
    if (row.intent) return this.refreshIntentFill(row);
    if (row.txid) {
      try {
        const tx = await this.node.call('getrawtransaction', [row.txid, 1]);
        if (Number.isSafeInteger(tx.confirmations) && tx.confirmations > 0) {
          row.status = 'confirmed'; row.confirmations = tx.confirmations;
        } else if (row.status === 'confirmed') { row.status = 'broadcast'; row.confirmations = 0; }
      } catch { row.status = 'broadcast'; row.confirmations = 0; }
    } else if (row.status === 'awaiting_signature') {
      try { row.intent = await this.readyToSign(row.id); }
      catch (e) {
        const height = await this.node.call('getblockcount');
        row.status = e.code === 'intent_not_ready' && height >= row.intent.expiryHeight
          ? 'expired' : 'stale';
      }
    } else if (row.status === 'open') {
      try { await this.context(row.offer); }
      catch (e) {
        row.status = e.code === 'offer_expired' ? 'expired' : e.code === 'outpoint_spent' ? 'spent' : 'stale';
      }
    }
    await this.save();
    return { id, status: row.status, txid: row.txid ?? null,
      confirmations: row.confirmations ?? 0, relayTip: row.relayTip };
  }
}
