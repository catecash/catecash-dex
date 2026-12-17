import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeIntent, encodeFill } from './intent-record.mjs';
import { buildSellerIntent, signAcceptedIntentOffer } from './seller-intent.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const intentTxid = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('hex');
const pubkey = [2, ...Array(32).fill(7)];
const owner = createHash('ripemd160').update(createHash('sha256').update(Buffer.from(pubkey)).digest()).digest('hex');
const script = `76a914${owner}88ac`;
const terms = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '100' };
const recordHex = encodeIntent(terms).toString('hex');
const coin = (display, vout, value_zat) => ({ txid: [...Buffer.from(display, 'hex')].reverse(),
  vout, value_zat, pubkey, script_sig: [] });
const anchor = coin(intentTxid, 1, 2_000);
const extra = coin('ef'.repeat(32), 0, 3_000);
const source = coin('cd'.repeat(32), 0, 10_000);

function fixture() {
  let relayHeight = 50, live = true, carrier = `6a33${recordHex}`;
  const calls = [];
  const node = { async call(method, args = []) {
    if (method === 'getblockhash') return args[0] === 0 ? genesis : 'aa'.repeat(32);
    if (method === 'getblockcount') return 50;
    if (method === 'getrawtransaction') {
      if (args[0] === intentTxid) return { confirmations: 10,
        vout: [{ valueZat: 0, scriptPubKey: { hex: carrier } },
          { valueZat: 2_000, scriptPubKey: { hex: script } }] };
      const value = args[0] === 'ef'.repeat(32) ? 3_000 : 10_000;
      return { confirmations: 10, vout: [{ valueZat: value, scriptPubKey: { hex: script } }] };
    }
    if (method === 'gettxout') return live ? { confirmations: 10, scriptPubKey: { hex: script } } : null;
    throw Error(method);
  } };
  const relay = { async status() { return { network: 'devnet', scannedHeight: relayHeight,
    scannedHash: 'aa'.repeat(32), error: null }; },
  async intent() { return { id: `${intentTxid}:1`, txid: intentTxid, anchorVout: 1,
    seller: owner, ...terms, expiryHeight: 100, status: 'accepted', network: 'devnet',
    acceptedHeight: 41, scannedHeight: relayHeight, scannedHash: 'aa'.repeat(32),
    tip: relayHeight, intentActivationHeight: 1 }; } };
  const sign = async request => {
    calls.push(request);
    if (request.operation === 'build_intent') return 'signed-raw-intent';
    return { seller: request.seller, intent_record: [...Buffer.from(recordHex, 'hex')],
      intent_txid: [...Buffer.from(intentTxid, 'hex')],
      fill_record: [...encodeFill({ intentTxid, intentVout: '1' })] };
  };
  const verify = async request => { calls.push(request); assert.equal(request.operation, 'verify_intent_offer'); };
  return { node, relay, sign, verify, calls, setRelayHeight: n => { relayHeight = n; },
    setLive: n => { live = n; }, setCarrier: value => { carrier = value; } };
}

test('local seller builds an intent and signs a fill only after accepted relay state', async () => {
  const f = fixture();
  assert.equal(await buildSellerIntent({ node: f.node, source, terms, anchorZat: 1_000,
    feeZat: 5_000, sign: f.sign }), 'signed-raw-intent');
  assert.equal(f.calls[0].intent_hex, recordHex);
  const result = await signAcceptedIntentOffer({ node: f.node, relay: f.relay,
    intentTxid, seller: [anchor, extra], sign: f.sign, verify: f.verify });
  assert.equal(result.intent.status, 'accepted');
  assert.equal(f.calls[1].operation, 'seller_sign_intent_fill');
  assert.equal(f.calls[1].intent_hex, recordHex);
  assert.equal(f.calls[1].intent_txid, intentTxid);
  assert.equal(f.calls[2].operation, 'verify_intent_offer');
});

test('Testnet seller signs the Testnet intent and matching fill carrier', async () => {
  const f = fixture();
  const testRecord = encodeIntent(terms, 'testnet');
  const call = f.node.call;
  f.node.call = (method, args = []) => method === 'getblockhash' && args[0] === 0
    ? Promise.resolve('15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2')
    : call(method, args);
  f.relay.status = async () => ({ network: 'testnet', scannedHeight: 50,
    scannedHash: 'aa'.repeat(32), error: null });
  f.relay.intent = async () => ({ id: `${intentTxid}:1`, txid: intentTxid,
    anchorVout: 1, seller: owner, ...terms, expiryHeight: 100,
    status: 'accepted', network: 'testnet', acceptedHeight: 41,
    scannedHeight: 50, scannedHash: 'aa'.repeat(32), tip: 50, intentActivationHeight: 1 });
  f.setCarrier(`6a33${testRecord.toString('hex')}`);
  const sign = async request => ({ seller: request.seller,
    intent_record: [...testRecord], intent_txid: [...Buffer.from(intentTxid, 'hex')],
    fill_record: [...encodeFill({ intentTxid, intentVout: '1' }, 'testnet')] });
  const signed = await signAcceptedIntentOffer({ node: f.node, relay: f.relay,
    intentTxid, seller: [anchor, extra], sign, verify: f.verify });
  assert.equal(signed.intent.network, 'testnet');
  assert.equal(Buffer.from(signed.offer.fill_record).subarray(0, 7).toString('hex'),
    '43415453020202');
});

test('stale relay, changed carrier and spent anchor stop the local signer', async () => {
  const f = fixture();
  f.setRelayHeight(49);
  await assert.rejects(signAcceptedIntentOffer({ node: f.node, relay: f.relay,
    intentTxid, seller: [anchor, extra], sign: f.sign, verify: f.verify }), { code: 'relay_stale' });
  f.setRelayHeight(50); f.setCarrier('6a01ff');
  await assert.rejects(signAcceptedIntentOffer({ node: f.node, relay: f.relay,
    intentTxid, seller: [anchor, extra], sign: f.sign, verify: f.verify }), { code: 'intent_chain_mismatch' });
  f.setCarrier(`6a33${recordHex}`); f.setLive(false);
  await assert.rejects(signAcceptedIntentOffer({ node: f.node, relay: f.relay,
    intentTxid, seller: [anchor, extra], sign: f.sign, verify: f.verify }), { code: 'seller_outpoint_spent' });
  assert.equal(f.calls.length, 0);
});

test('unknown intent terms are rejected before local signing', async () => {
  const f = fixture();
  await assert.rejects(buildSellerIntent({ node: f.node, source,
    terms: { ...terms, unexpected: 'ignored' }, anchorZat: 1_000,
    feeZat: 5_000, sign: f.sign }), { code: 'invalid_intent_terms' });
  assert.equal(f.calls.length, 0);
});
