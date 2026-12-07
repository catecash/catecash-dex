import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeSale, decodeSale, saleScript, offerTemplate, assembleFill, inspectFill, applyFill } from './standing-sale.mjs';

const pub = (byte) => Buffer.concat([Buffer.from([2]), Buffer.alloc(32, byte)]);
const hash = p => createHash('ripemd160').update(createHash('sha256').update(p).digest()).digest('hex');
const seller = hash(pub(1)), buyer = hash(pub(2));
const p2pkh = h => `76a914${h}88ac`;
// Signature bytes in this test only exercise decoded-chain shape. They are not
// cryptographic signatures; a node-accepted transaction supplies that proof.
const vin = (p, type, value, vout) => ({ txid: 'ab'.repeat(32), vout,
  prevout: { valueZat: String(value), scriptPubKey: { hex: p2pkh(hash(p)) } },
  scriptSig: { hex: Buffer.concat([Buffer.from([71]), Buffer.alloc(70, 1), Buffer.from([type, 33]), p]).toString('hex') } });
const sale = { network: 'devnet', ticker: 'CATE', amount: '400', nonce: '0', priceZat: '1000', expiryHeight: '100' };
const state = () => ({ source: 'operator-selected relay', indexedHeight: 99,
  indexedHash: 'ab'.repeat(32), tokens: { CATE: { version: 3, balances: { [seller]: '500' } } }, nonces: {} });
function tx() { return { expiryheight: 100,
  vin: [vin(pub(1), 0x83, 100, 0), vin(pub(1), 0x83, 200, 1), vin(pub(2), 0x01, 1100, 2)],
  vout: [{ valueZat: '1300', scriptPubKey: { hex: p2pkh(seller) } },
    { valueZat: '0', scriptPubKey: { hex: saleScript(sale) } }]
}; }

test('closed CATS encoding and boundaries', () => {
  assert.equal(encodeSale(sale).length, 51);
  assert.deepEqual(decodeSale(encodeSale(sale)), sale);
  assert.equal(decodeSale(Buffer.concat([encodeSale(sale), Buffer.from([0])])), null);
  assert.equal(decodeSale(Buffer.from('CAT2')), null);
  for (const [offset, value] of [[4, 2], [5, 2], [6, 9], [7, 97]]) {
    const changed = Buffer.from(encodeSale(sale)); changed[offset] = value;
    assert.equal(decodeSale(changed), null);
  }
  assert.throws(() => encodeSale({ ...sale, amount: '0' }));
  assert.throws(() => encodeSale({ ...sale, ticker: 'cate' }));
});
test('standing offer fixes two seller outputs before later buyer funding', () => {
  const inputs = [vin(pub(1), 0x83, 100, 0), vin(pub(1), 0x83, 200, 1)]
    .map(i => ({ txid: i.txid, vout: i.vout, valueZat: i.prevout.valueZat,
      scriptPubKey: i.prevout.scriptPubKey }));
  const offer = offerTemplate(sale, inputs, seller);
  assert.equal(offer.vout[0].valueZat, '1300');
  assert.equal(offer.vout[1].scriptPubKey.hex, saleScript(sale));
  offer.vin[0].scriptSig = vin(pub(1), 0x83, 100, 0).scriptSig;
  offer.vin[1].scriptSig = vin(pub(1), 0x83, 200, 1).scriptSig;
  const filled = assembleFill(offer, [vin(pub(2), 0x01, 1100, 2)]);
  assert.equal(filled.vin.length, 3);
  assert.equal(inspectFill(filled, 'devnet', 100, state()).status, 'candidate');
  assert.equal(offer.vin.length, 2);
  assert.throws(() => assembleFill(offer, [], []));
});
test('completed sale accounts for real payout and token transfer separately', () => {
  const s = state();
  const result = inspectFill(tx(), 'devnet', 100, s);
  assert.equal(result.status, 'candidate');
  assert.equal(result.buyer, buyer);
  assert.equal(result.relay.source, 'operator-selected relay');
  assert.equal(applyFill(s, result), true);
  assert.equal(s.tokens.CATE.balances[seller], '100');
  assert.equal(s.tokens.CATE.balances[buyer], '400');
  assert.equal(s.nonces[seller], '1');
  assert.equal(applyFill(s, result), false);
});
test('native and relay failure cases are distinct', () => {
  const t = tx(); t.vin.pop();
  assert.equal(inspectFill(t, 'devnet', 100, state()).status, 'invalid_structure');
  t.vin.push(vin(pub(2), 0x01, 1100, 2));
  t.vout[0].valueZat = '1299';
  assert.equal(inspectFill(t, 'devnet', 100, state()).status, 'invalid_payout');
  t.vout[0].valueZat = '1300';
  const stale = state(); stale.tokens.CATE.balances[seller] = '399';
  assert.equal(inspectFill(t, 'devnet', 100, stale).status, 'token_state_inert');
  assert.equal(inspectFill(t, 'testnet', 100, state()).status, 'invalid_sale_record');
  assert.equal(inspectFill(t, 'devnet', 101, state()).status, 'invalid_sale_record');
});
