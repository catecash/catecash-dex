import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeIntent, encodeFill } from './intent-record.mjs';
import { completeAcceptedIntentFill } from './buyer-fill.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const intentTxid = 'ab'.repeat(32);
const sellerKey = [2, ...Array(32).fill(7)];
const buyerKey = [3, ...Array(32).fill(8)];
const owner = key => createHash('ripemd160').update(createHash('sha256')
  .update(Buffer.from(key)).digest()).digest('hex');
const sellerOwner = owner(sellerKey), buyerOwner = owner(buyerKey);
const script = hash => `76a914${hash}88ac`;
const coin = (txid, vout, value_zat, pubkey) => ({ txid: [...Buffer.from(txid, 'hex')].reverse(),
  vout, value_zat, pubkey, script_sig: [] });
const terms = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '100' };
const record = encodeIntent(terms);
const seller = [coin(intentTxid, 1, 2_000, sellerKey),
  coin('cd'.repeat(32), 0, 3_000, sellerKey)];
const buyer = coin('ef'.repeat(32), 0, 10_000, buyerKey);
const offer = { seller, intent_txid: [...Buffer.from(intentTxid, 'hex')],
  intent_record: [...record], fill_record: [...encodeFill({ intentTxid, intentVout: '1' })],
  payout_zat: 6_000, expiry_height: 100 };

function fixture() {
  const calls = [];
  let spent = false, height = 50;
  const node = { async call(method, args = []) {
    if (method === 'getblockhash') return args[0] === 0 ? genesis : 'aa'.repeat(32);
    if (method === 'getblockcount') return 50;
    if (method === 'getrawtransaction') {
      if (args[0] === intentTxid) return { confirmations: 10, vout: [
        { valueZat: 0, scriptPubKey: { hex: `6a33${record.toString('hex')}` } },
        { valueZat: 2_000, scriptPubKey: { hex: script(sellerOwner) } }] };
      const isBuyer = args[0] === 'ef'.repeat(32);
      return { confirmations: 10, vout: [{ valueZat: isBuyer ? 10_000 : 3_000,
        scriptPubKey: { hex: script(isBuyer ? buyerOwner : sellerOwner) } }] };
    }
    if (method === 'gettxout') return spent && args[0] === 'ef'.repeat(32) ? null :
      { confirmations: 10, scriptPubKey: { hex: script(args[0] === 'ef'.repeat(32) ?
        buyerOwner : sellerOwner) } };
    throw Error(method);
  } };
  const relay = { async status() { return { network: 'devnet', scannedHeight: height,
    scannedHash: 'aa'.repeat(32), error: null }; }, async intent() { return {
    id: `${intentTxid}:1`, txid: intentTxid, anchorVout: 1, seller: sellerOwner,
    ...terms, expiryHeight: 100, status: 'accepted', network: 'devnet',
    acceptedHeight: 41, scannedHeight: height, scannedHash: 'aa'.repeat(32),
    tip: height, intentActivationHeight: 1 }; } };
  const verify = async request => { calls.push(request.operation); return true; };
  const sign = async request => { calls.push(request.operation); return 'abcd'; };
  return { node, relay, verify, sign, calls, setSpent: () => { spent = true; },
    setStale: () => { height = 49; } };
}

test('buyer completes accepted intent only after checking relay and funding', async () => {
  const f = fixture();
  const result = await completeAcceptedIntentFill({ ...f, offer, buyer, feeZat: 1_000 });
  assert.equal(result.raw_hex, 'abcd');
  assert.equal(result.priceCatemoto, '1000');
  assert.equal(typeof result.priceCatemoto, 'string');
  assert.equal(result.change_zat, 8_000);
  assert.deepEqual(f.calls, ['verify_intent_offer', 'buyer_fill_intent', 'verify_intent_fill']);
});

test('stale relay, spent buyer coin, changed offer and dust stop buyer signing', async () => {
  const f = fixture();
  f.setStale();
  await assert.rejects(completeAcceptedIntentFill({ ...f, offer, buyer, feeZat: 1_000 }),
    { code: 'relay_stale' });
  assert.deepEqual(f.calls, []);
  const spent = fixture(); spent.setSpent();
  await assert.rejects(completeAcceptedIntentFill({ ...spent, offer, buyer, feeZat: 1_000 }),
    { code: 'seller_outpoint_spent' });
  assert(!spent.calls.includes('buyer_fill_intent'));
  const changed = fixture();
  await assert.rejects(completeAcceptedIntentFill({ ...changed,
    offer: { ...offer, payout_zat: 6_001 }, buyer, feeZat: 1_000 }),
  { code: 'intent_offer_mismatch' });
  assert.deepEqual(changed.calls, []);
  const dust = fixture();
  await assert.rejects(completeAcceptedIntentFill({ ...dust, offer, buyer, feeZat: 8_500 }),
    { code: 'dust_change' });
  assert(!dust.calls.includes('buyer_fill_intent'));
});
