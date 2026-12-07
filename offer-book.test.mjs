import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { encodeSale } from './standing-sale.mjs';
import { OfferBook } from './offer-book.mjs';
import { makeServer } from './dex-service.mjs';

const pub = n => [2, ...Array(32).fill(n)];
const hash = p => createHash('ripemd160').update(createHash('sha256').update(Buffer.from(p)).digest()).digest('hex');
const seller = hash(pub(1)), buyer = hash(pub(2));
const p2pkh = h => `76a914${h}88ac`;
const tipHash = 'ff'.repeat(32);
const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const coin = (n, owner, value) => ({ txid: Array(32).fill(n), vout: 0,
  value_zat: value, pubkey: pub(owner), script_sig: [] });
const sale = { network: 'devnet', ticker: 'SALE', amount: '100', nonce: '0',
  priceZat: '1000', expiryHeight: '100' };
const offer = { seller: [coin(1, 1, 500), coin(2, 1, 200)],
  sale_record: [...encodeSale(sale)], payout_zat: 1700, expiry_height: 100 };

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'dex-book-'));
  const calls = [];
  let live = true, height = 50, relayHeight = 50, confirmations = 0;
  const node = { async call(method, args = []) {
    calls.push(method);
    if (method === 'getblockcount') return height;
    if (method === 'getblockhash') return args[0] === 0 ? genesis : tipHash;
    if (method === 'getrawtransaction') {
      if (args[0] === 'ab'.repeat(32)) return { confirmations };
      const n = parseInt(args[0].slice(0, 2), 16);
      return { vout: [{ valueZat: n === 1 ? 500 : n === 2 ? 200 : 5000,
        scriptPubKey: { hex: p2pkh(n === 3 ? buyer : seller) } }] };
    }
    if (method === 'gettxout') return live ? { confirmations: 1, scriptPubKey: {
      hex: p2pkh(args[0].startsWith('03') ? buyer : seller) } } : null;
    if (method === 'sendrawtransaction') return 'ab'.repeat(32);
    throw Error(method);
  } };
  const relay = { source: 'http://relay.example',
    async status() { return { network: 'devnet', saleActivationHeight: 1,
      scannedHeight: relayHeight, scannedHash: tipHash }; },
    async intent(txid) { return { id: `${txid}:1`, txid, anchorVout: 1,
      status: 'accepted', network: 'devnet', acceptedHeight: 40, expiryHeight: 100,
      seller, ticker: 'SALE', amount: '100', priceCatemoto: '1000', nonce: '0',
      scannedHeight: relayHeight, scannedHash: tipHash, tip: relayHeight,
      intentActivationHeight: 1 }; },
    async state() { return { scannedHeight: relayHeight, scannedHash: tipHash, state: {
      tokens: { SALE: { version: 3, balances: { [seller]: '500' } } }, nonces: {} } }; } };
  let valid = true;
  const verify = async request => { if (!valid) throw Error('signature invalid');
    assert.ok(['verify_offer', 'verify_fill'].includes(request.operation)); };
  const path = join(dir, 'offers.json');
  const book = new OfferBook({ node, relay, verify, path });
  await book.load();
  return { book, path, calls, setLive: x => { live = x; }, setHeight: x => { height = x; },
    setRelayHeight: x => { relayHeight = x; }, setConfirmations: x => { confirmations = x; },
    setValid: x => { valid = x; } };
}

test('listed offer persists, verifies both parties, broadcasts complete raw and confirms', async () => {
  const f = await fixture();
  const row = await f.book.create(offer);
  assert.equal(f.book.list()[0].sale.ticker, 'SALE');
  const reopened = new OfferBook({ node: f.book.node, relay: f.book.relay,
    verify: f.book.verify, path: f.path });
  await reopened.load();
  assert.equal(reopened.get(row.id).status, 'open');
  const result = await reopened.fill(row.id, coin(3, 2, 5000), 'aa');
  assert.equal(result.status, 'broadcast');
  assert.equal(f.calls.filter(x => x === 'sendrawtransaction').length, 1);
  f.setConfirmations(1);
  assert.equal((await reopened.refresh(row.id)).status, 'confirmed');
  f.setConfirmations(0);
  assert.equal((await reopened.refresh(row.id)).status, 'broadcast');
});

test('stale relay, spent funding and invalid signatures never broadcast', async () => {
  const f = await fixture();
  f.setRelayHeight(49);
  await assert.rejects(f.book.create(offer), { code: 'relay_stale' });
  f.setRelayHeight(50);
  f.setLive(false);
  await assert.rejects(f.book.create(offer), { code: 'outpoint_spent' });
  f.setLive(true);
  const row = await f.book.create(offer);
  f.setValid(false);
  await assert.rejects(f.book.fill(row.id, coin(3, 2, 5000), 'aa'));
  f.setValid(true);
  f.setRelayHeight(49);
  await assert.rejects(f.book.fill(row.id, coin(3, 2, 5000), 'aa'), { code: 'relay_stale' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('HTTP handoff exposes accepted intent readiness and rejects legacy listings', async () => {
  const f = await fixture();
  const server = makeServer(f.book);
  const invoke = (method, url, input) => new Promise(resolve => {
    const request = Readable.from(input === undefined ? [] : [JSON.stringify(input)]);
    Object.assign(request, { method, url });
    const response = { status: null, writeHead(code) { this.status = code; return this; },
      end(data) { resolve({ status: this.status, body: JSON.parse(data) }); } };
    server.emit('request', request, response);
  });
  const ready = await invoke('GET', `/intents/${'ab'.repeat(32)}/ready`);
  assert.equal(ready.status, 200);
  assert.equal(ready.body.status, 'accepted');
  const listing = await invoke('POST', `/intents/${'ab'.repeat(32)}/list`);
  assert.equal(listing.status, 201);
  assert.equal(listing.body.status, 'awaiting_signature');
  assert.equal((await invoke('GET', '/offers')).body[0].intent.ticker, 'SALE');
  const created = await invoke('POST', '/offers', { offer });
  assert.equal(created.status, 400);
  assert.equal(created.body.error, 'accepted_intent_required');
  assert.equal((await invoke('GET', '/offers')).status, 200);
  const bad = await invoke('POST', `/offers/${'ab'.repeat(32)}/fill`,
    { buyer: coin(3, 2, 5000), rawHex: 'aa', extra: true });
  assert.equal(bad.status, 400);
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});
