import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { encodeIntent, encodeFill } from './intent-record.mjs';
import { OfferBook } from './offer-book.mjs';
import { makeServer } from './dex-service.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const intentTxid = 'ab'.repeat(32), fillTxid = 'cd'.repeat(32), tipHash = 'ee'.repeat(32);
const pub = n => [2, ...Array(32).fill(n)];
const owner = p => createHash('ripemd160').update(createHash('sha256')
  .update(Buffer.from(p)).digest()).digest('hex');
const seller = owner(pub(1)), buyerOwner = owner(pub(2));
const script = hash => `76a914${hash}88ac`;
const coin = (display, vout, value_zat, p) => ({ txid: [...Buffer.from(display, 'hex')].reverse(),
  vout, value_zat, pubkey: pub(p), script_sig: [] });
const terms = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '100' };
const record = encodeIntent(terms);
const offer = { seller: [coin(intentTxid, 1, 2_000, 1),
  coin('11'.repeat(32), 0, 3_000, 1)],
intent_txid: [...Buffer.from(intentTxid, 'hex')], intent_record: [...record],
fill_record: [...encodeFill({ intentTxid, intentVout: '1' })],
payout_zat: 6_000, expiry_height: 100 };
const buyer = coin('22'.repeat(32), 0, 10_000, 2);

async function fixture() {
  const calls = [];
  let relayHeight = 50, confirmations = 0, intentStatus = 'accepted',
    relayFillTxid = fillTxid, live = true, valid = true;
  const node = { async call(method, args = []) {
    calls.push(method);
    if (method === 'getblockhash') return args[0] === 0 ? genesis : tipHash;
    if (method === 'getblockcount') return 50;
    if (method === 'getrawtransaction') {
      if (args[0] === fillTxid) return { confirmations };
      if (args[0] === intentTxid) return { confirmations: 10, vout: [
        { valueZat: 0, scriptPubKey: { hex: `6a33${record.toString('hex')}` } },
        { valueZat: 2_000, scriptPubKey: { hex: script(seller) } }] };
      return { vout: [{ valueZat: args[0] === '11'.repeat(32) ? 3_000 : 10_000,
        scriptPubKey: { hex: script(args[0] === '11'.repeat(32) ? seller : buyerOwner) } }] };
    }
    if (method === 'gettxout') return live ? { confirmations: 10, scriptPubKey: {
      hex: script(args[0] === '22'.repeat(32) ? buyerOwner : seller) } } : null;
    if (method === 'sendrawtransaction') return fillTxid;
    throw Error(method);
  } };
  const relay = { source: 'http://relay.example',
    async status() { return { network: 'devnet', scannedHeight: relayHeight,
      scannedHash: tipHash, error: null }; },
    async intent() { return { id: `${intentTxid}:1`, txid: intentTxid, anchorVout: 1,
      status: intentStatus, network: 'devnet', acceptedHeight: 40,
      seller, ...terms, expiryHeight: 100, fillTxid: relayFillTxid,
      buyer: buyerOwner, scannedHeight: relayHeight, scannedHash: tipHash,
      tip: relayHeight, intentActivationHeight: 1 }; } };
  const verify = async request => { calls.push(request.operation);
    if (!valid) throw Error('signature invalid'); return true; };
  const path = join(await mkdtemp(join(tmpdir(), 'cate-intent-offer-')), 'offers.json');
  const book = new OfferBook({ node, relay, verify, path });
  await book.load();
  return { book, node, relay, verify, path, calls,
    setRelayHeight: n => { relayHeight = n; },
    setConfirmations: n => { confirmations = n; },
    setIntentStatus: s => { intentStatus = s; },
    setRelayFillTxid: id => { relayFillTxid = id; },
    setLive: flag => { live = flag; }, setValid: flag => { valid = flag; } };
}

test('concurrent saves persist every offer and a failed save remains retryable', async () => {
  const f = await fixture();
  const saves = [];
  for (let index = 0; index < 16; index++) {
    const id = index.toString(16).padStart(64, '0');
    f.book.offers.set(id, { id, seller, status: 'awaiting_signature' });
    saves.push(f.book.save());
  }
  await Promise.all(saves);
  const reopened = new OfferBook({ node: f.node, relay: f.relay,
    verify: f.verify, path: f.path });
  await reopened.load();
  assert.equal(reopened.offers.size, 16);

  await rm(dirname(f.path), { recursive: true, force: true });
  await assert.rejects(f.book.save(), { code: 'ENOENT' });
  await mkdir(dirname(f.path));
  await f.book.save();
  const recovered = new OfferBook({ node: f.node, relay: f.relay,
    verify: f.verify, path: f.path });
  await recovered.load();
  assert.equal(recovered.offers.size, 16);
});

test('public handoff lists signed intent, broadcasts buyer fill, and completes only after relay applies it', async () => {
  const f = await fixture();
  await f.book.listIntent(intentTxid);
  const row = await f.book.createIntent(offer);
  assert.equal(row.status, 'open');
  assert.equal(row.id, intentTxid);
  assert.equal(row.intent.priceCatemoto, '1000');
  assert(f.calls.includes('verify_intent_offer'));
  const reopened = new OfferBook({ node: f.node, relay: f.relay,
    verify: f.verify, path: f.path });
  await reopened.load();
  assert.equal(reopened.get(intentTxid).status, 'open');
  assert.equal(reopened.get(intentTxid).intent.priceCatemoto, '1000');
  const result = await reopened.fillIntent(intentTxid, buyer, 'aa');
  assert.equal(result.status, 'broadcast');
  assert.equal(f.calls.filter(x => x === 'sendrawtransaction').length, 1);
  assert(f.calls.includes('verify_intent_fill'));
  f.setConfirmations(1); f.setRelayHeight(49);
  assert.equal((await reopened.refresh(intentTxid)).status, 'pending_relay');
  f.setRelayHeight(50); f.setIntentStatus('filled');
  assert.equal((await reopened.refresh(intentTxid)).status, 'complete');
  f.setConfirmations(0);
  assert.equal((await reopened.refresh(intentTxid)).status, 'broadcast');
});

test('confirmed native fill without matching relay application is never complete', async () => {
  const f = await fixture();
  await f.book.listIntent(intentTxid);
  await f.book.createIntent(offer);
  await f.book.fillIntent(intentTxid, buyer, 'aa');
  f.setConfirmations(1);
  assert.equal((await f.book.refresh(intentTxid)).status, 'relay_inert');
  f.setIntentStatus('filled'); f.setRelayFillTxid('ff'.repeat(32));
  assert.equal((await f.book.refresh(intentTxid)).status, 'spent');
});

test('an open intent offer recovers from relay lag and reports spent seller funding', async () => {
  const f = await fixture();
  await f.book.listIntent(intentTxid);
  await f.book.createIntent(offer);
  f.setRelayHeight(49);
  assert.equal((await f.book.refresh(intentTxid)).status, 'stale');
  f.setRelayHeight(50);
  assert.equal((await f.book.refresh(intentTxid)).status, 'open');
  f.setLive(false);
  assert.equal((await f.book.refresh(intentTxid)).status, 'spent');
  assert.equal(f.book.list().find(row => row.id === intentTxid).status, 'spent');
});

test('stale relay and spent funding prevent submission through HTTP', async () => {
  const f = await fixture();
  const server = makeServer(f.book);
  const invoke = (method, url, input) => new Promise(resolve => {
    const request = Readable.from(input === undefined ? [] : [JSON.stringify(input)]);
    Object.assign(request, { method, url });
    const response = { status: null, writeHead(code) { this.status = code; return this; },
      end(data) { resolve({ status: this.status, body: JSON.parse(data) }); } };
    server.emit('request', request, response);
  });
  assert.equal((await invoke('POST', `/intents/${intentTxid}/list`)).status, 201);
  f.setRelayHeight(49);
  const stale = await invoke('POST', '/offers', { offer });
  assert.equal(stale.status, 400);
  assert.equal(stale.body.error, 'relay_stale');
  f.setRelayHeight(50);
  assert.equal((await invoke('POST', '/offers', { offer })).status, 201);
  f.setLive(false);
  const spent = await invoke('POST', `/offers/${intentTxid}/fill`, { buyer, rawHex: 'aa' });
  assert.equal(spent.status, 400);
  assert.equal(f.calls.includes('sendrawtransaction'), false);
  f.setLive(true); f.setValid(false);
  const invalidSignature = await invoke('POST', `/offers/${intentTxid}/fill`,
    { buyer, rawHex: 'aa' });
  assert.equal(invalidSignature.status, 400);
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});
