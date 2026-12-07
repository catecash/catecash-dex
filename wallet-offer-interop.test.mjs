import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { decodeIntent } from './intent-record.mjs';
import { OfferBook } from './offer-book.mjs';
import { makeServer, verifyWithWriter } from './dex-service.mjs';

const offer = JSON.parse(readFileSync(new URL('./fixtures/wallet-signed-offer.json', import.meta.url)));
const fill = JSON.parse(readFileSync(new URL('./fixtures/wallet-completed-fill.json', import.meta.url)));
const txid = Buffer.from(offer.intent_txid).toString('hex');
const secondTxid = Buffer.from(offer.seller[1].txid).reverse().toString('hex');
const buyerTxid = Buffer.from(fill.buyer.txid).reverse().toString('hex');
const terms = decodeIntent(offer.intent_record);
const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const hash = 'aa'.repeat(32);
const seller = createHash('ripemd160').update(createHash('sha256')
  .update(Buffer.from(offer.seller[0].pubkey)).digest()).digest('hex');
const script = `76a914${seller}88ac`;
const buyer = createHash('ripemd160').update(createHash('sha256')
  .update(Buffer.from(fill.buyer.pubkey)).digest()).digest('hex');
const buyerScript = `76a914${buyer}88ac`;

async function fixture() {
  let height = 60, relayHeight = 60, status = 'accepted', live = true, amount = terms.amount;
  const node = { async call(method, args = []) {
    if (method === 'getblockhash') return args[0] === 0 ? genesis : hash;
    if (method === 'getblockcount') return height;
    if (method === 'getrawtransaction') {
      if (args[0] === txid) return { confirmations: 10, vout: [
        { valueZat: 0, scriptPubKey: { hex: `6a33${Buffer.from(offer.intent_record).toString('hex')}` } },
        { valueZat: offer.seller[0].value_zat, scriptPubKey: { hex: script } }] };
      if (args[0] === secondTxid) return { confirmations: 10, vout: [
        { valueZat: offer.seller[1].value_zat, scriptPubKey: { hex: script } }] };
      if (args[0] === buyerTxid) return { confirmations: 10, vout: [
        { valueZat: fill.buyer.value_zat, scriptPubKey: { hex: buyerScript } }] };
      throw Error(method);
    }
    if (method === 'gettxout') return live ? { confirmations: 10,
      scriptPubKey: { hex: args[0] === buyerTxid ? buyerScript : script } } : null;
    if (method === 'sendrawtransaction') {
      assert.equal(args[0], fill.rawHex);
      return 'dd'.repeat(32);
    }
    throw Error(method);
  } };
  const relay = { source: 'http://relay.example',
    async status() { return { network: 'devnet', scannedHeight: relayHeight,
      scannedHash: hash, error: null }; },
    async intent() { return { network: 'devnet', id: `${txid}:1`, txid,
      anchorVout: 1, seller, ticker: terms.ticker, amount,
      priceCatemoto: terms.priceCatemoto, nonce: terms.nonce,
      expiryHeight: Number(terms.expiryHeight), acceptedHeight: 51,
      scannedHeight: relayHeight, scannedHash: hash, tip: relayHeight,
      confirmations: relayHeight - 50, intentActivationHeight: 1, status }; } };
  const verify = request => process.env.CATE20_WRITER_BIN
    ? verifyWithWriter(process.env.CATE20_WRITER_BIN, request)
    : Promise.resolve(assert(['verify_intent_offer', 'verify_intent_fill']
      .includes(request.operation)));
  const path = join(mkdtempSync(join(tmpdir(), 'cate-wallet-offer-')), 'offers.json');
  const book = new OfferBook({ node, relay, verify, path });
  const server = makeServer(book);
  const invoke = (method, url, input) => new Promise(resolve => {
    const request = Readable.from(input === undefined ? [] : [JSON.stringify(input)]);
    Object.assign(request, { method, url });
    const response = { status: 0, writeHead(code) { this.status = code; return this; },
      end(body) { resolve({ status: this.status, body: JSON.parse(body) }); } };
    server.emit('request', request, response);
  });
  return { invoke, setTip: next => { height = next; relayHeight = next; },
    setNodeHeight: next => { height = next; },
    setStatus: next => { status = next; }, setAmount: next => { amount = next; },
    setLive: next => { live = next; } };
}

test('the wallet signed offer reaches the DEX unchanged after readiness', async () => {
  const f = await fixture();
  const ready = await f.invoke('GET', `/intents/${txid}/ready`);
  assert.equal(ready.status, 200);
  assert.equal(ready.body.status, 'accepted');
  assert.equal(ready.body.amount, terms.amount);
  if (process.env.CATE20_READY_INTENT_FIXTURE)
    writeFileSync(process.env.CATE20_READY_INTENT_FIXTURE, JSON.stringify(ready.body));
  assert.equal((await f.invoke('POST', `/intents/${txid}/list`)).status, 201);
  const posted = await f.invoke('POST', '/offers', { offer });
  assert.equal(posted.status, 201);
  assert.equal(posted.body.status, 'open');
  assert.deepEqual(posted.body.offer, offer);
});

test('the DEX rejects changed, expired, stale, and spent wallet offers', async () => {
  for (const [change, code] of [
    [f => f.setAmount('2'), 'intent_chain_mismatch'],
    [f => f.setStatus('expired'), 'intent_not_ready'],
    [f => f.setTip(100), 'intent_not_ready'],
    [f => f.setNodeHeight(61), 'relay_stale'],
    [f => f.setLive(false), 'seller_outpoint_spent'],
  ]) {
    const f = await fixture();
    assert.equal((await f.invoke('POST', `/intents/${txid}/list`)).status, 201);
    change(f);
    const posted = await f.invoke('POST', '/offers', { offer });
    assert.equal(posted.status, 400);
    assert.equal(posted.body.error, code);
  }
});

test('the wallet completed fill reaches the DEX unchanged with exact seller payment', async () => {
  const f = await fixture();
  assert.equal(offer.payout_zat, offer.seller[0].value_zat +
    offer.seller[1].value_zat + Number(terms.priceCatemoto));
  assert.equal((await f.invoke('POST', `/intents/${txid}/list`)).status, 201);
  assert.equal((await f.invoke('POST', '/offers', { offer })).status, 201);
  const posted = await f.invoke('POST', `/offers/${txid}/fill`, fill);
  assert.equal(posted.status, 200);
  assert.equal(posted.body.status, 'broadcast');
  assert.equal(posted.body.txid, 'dd'.repeat(32));
});

test('the writer rejects an altered wallet signature before the DEX opens an offer',
  { skip: !process.env.CATE20_WRITER_BIN }, async () => {
    const f = await fixture();
    assert.equal((await f.invoke('POST', `/intents/${txid}/list`)).status, 201);
    const altered = structuredClone(offer);
    altered.seller[0].script_sig[1] ^= 1;
    const posted = await f.invoke('POST', '/offers', { offer: altered });
    assert.equal(posted.status, 400);
    assert.equal(posted.body.error, 'request_rejected');
  });
