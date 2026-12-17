import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeIntent } from './intent-record.mjs';
import { submitIntent } from './intent-submit.mjs';
import { makeServer } from './dex-service.mjs';

const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const hash = 'ab'.repeat(32);
const txid = 'cd'.repeat(32);
const pubkey = Buffer.from(`02${'11'.repeat(32)}`, 'hex');
const owner = createHash('ripemd160').update(createHash('sha256').update(pubkey).digest()).digest('hex');
const script = `76a914${owner}88ac`;
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function addressFor(prefix) {
  const payload = Buffer.from(`${prefix}${owner}`, 'hex');
  const checksum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
  let addressValue = BigInt(`0x${Buffer.concat([payload, checksum]).toString('hex')}`);
  let address = '';
  while (addressValue) { address = alphabet[Number(addressValue % 58n)] + address; addressValue /= 58n; }
  return address;
}
const source = addressFor('1fc0');
const terms = { ticker: 'CAT', amount: '1', nonce: '4', priceCatemoto: '5000', expiryHeight: '200' };
const input = { source, terms, anchorCatemoto: '2000', rawHex: 'abcd' };

function fixture() {
  const calls = [];
  const tx = { txid, expiryheight: 150, vin: [{ txid: hash, vout: 0,
    scriptSig: { hex: `08${'30'.repeat(8)}21${pubkey.toString('hex')}` } }], vout: [
    { valueZat: 0, scriptPubKey: { hex: `6a33${encodeIntent(terms).toString('hex')}` } },
    { valueZat: 2000, scriptPubKey: { hex: script } },
    { valueZat: 4000, scriptPubKey: { hex: script } },
  ] };
  const node = { async call(method, args) {
    calls.push(method);
    if (method === 'getblockhash') return args[0] === 0 ? genesis : hash;
    if (method === 'getblockcount') return 100;
    if (method === 'validateaddress') return { isvalid: true, address: source, isscript: false };
    if (method === 'getrawtransaction') return { vout: [{ valueZat: 10000,
      scriptPubKey: { hex: script } }] };
    if (method === 'gettxout') return { confirmations: 10, scriptPubKey: { hex: script } };
    if (method === 'sendrawtransaction') return txid;
    throw Error(`unexpected RPC ${method}`);
  } };
  const relay = { async status() { return { network: 'devnet', scannedHeight: 100,
    scannedHash: hash }; }, async get() { return { network: 'devnet',
    scannedHeight: 100, nextNonce: '4' }; }, async state() { return {
      scannedHeight: 100, scannedHash: hash, state: { activeIntents: {}, intents: {} },
    }; } };
  const decode = async rawHex => {
    assert.equal(rawHex, input.rawHex);
    calls.push('decode_transaction');
    return tx;
  };
  return { node, relay, decode, calls, tx };
}

test('submits a matching intent after checking the relay nonce and seller anchor', async () => {
  const f = fixture();
  assert.deepEqual(await submitIntent(f, input), { txid });
  assert.equal(f.calls.filter(call => call === 'sendrawtransaction').length, 1);
});

test('Testnet intent submission requires Testnet bytes, address, and relay', async () => {
  const f = fixture();
  const testnetSource = addressFor('0784');
  const call = f.node.call;
  f.node.call = (method, args) => method === 'getblockhash' && args[0] === 0
    ? Promise.resolve('15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2')
    : method === 'validateaddress'
      ? Promise.resolve({ isvalid: true, address: testnetSource, isscript: false })
      : call(method, args);
  f.relay.status = async () => ({ network: 'testnet', scannedHeight: 100, scannedHash: hash });
  f.relay.get = async () => ({ network: 'testnet', scannedHeight: 100, nextNonce: '4' });
  f.tx.vout[0].scriptPubKey.hex = `6a33${encodeIntent(terms, 'testnet').toString('hex')}`;
  assert.deepEqual(await submitIntent(f, { ...input, source: testnetSource }), { txid });
  f.relay.status = async () => ({ network: 'devnet', scannedHeight: 100, scannedHash: hash });
  await assert.rejects(submitIntent(f, { ...input, source: testnetSource }), { code: 'relay_stale' });
});

test('Mainnet intent submission requires Mainnet bytes, address, and relay', async () => {
  const f = fixture();
  const mainnetSource = addressFor('0684');
  const call = f.node.call;
  f.node.call = (method, args) => method === 'getblockhash' && args[0] === 0
    ? Promise.resolve('050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323')
    : method === 'validateaddress'
      ? Promise.resolve({ isvalid: true, address: mainnetSource, isscript: false })
      : call(method, args);
  f.relay.status = async () => ({ network: 'mainnet', scannedHeight: 100, scannedHash: hash });
  f.relay.get = async () => ({ network: 'mainnet', scannedHeight: 100, nextNonce: '4' });
  f.tx.vout[0].scriptPubKey.hex = `6a33${encodeIntent(terms, 'mainnet').toString('hex')}`;
  assert.deepEqual(await submitIntent(f, { ...input, source: mainnetSource }), { txid });
  f.relay.status = async () => ({ network: 'testnet', scannedHeight: 100, scannedHash: hash });
  await assert.rejects(submitIntent(f, { ...input, source: mainnetSource }), { code: 'relay_stale' });
});

test('decodes an unbroadcast intent locally when the node lacks decoderawtransaction', async () => {
  const f = fixture();
  f.decode = async rawHex => {
    assert.equal(rawHex, input.rawHex);
    return f.tx;
  };
  assert.deepEqual(await submitIntent(f, input), { txid });
  assert.equal(f.calls.includes('decoderawtransaction'), false);
});

test('rejects a stale nonce before node broadcast', async () => {
  const f = fixture();
  await assert.rejects(submitIntent(f, { ...input, terms: { ...terms, nonce: '5' } }),
    { code: 'stale_nonce' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('rejects a competing same-ticker intent before node broadcast', async () => {
  const f = fixture();
  const id = `${hash}:1`;
  f.relay.state = async () => ({ scannedHeight: 100, scannedHash: hash, state: {
    activeIntents: { [`${owner}:CAT`]: id },
    intents: { [id]: { seller: owner, ticker: 'CAT', status: 'accepted', expiryHeight: 150 } },
  } });
  await assert.rejects(submitIntent(f, input), { code: 'active_intent' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('allows a new intent after the prior intent expires', async () => {
  const f = fixture();
  const id = `${hash}:1`;
  f.relay.state = async () => ({ scannedHeight: 100, scannedHash: hash, state: {
    activeIntents: { [`${owner}:CAT`]: id },
    intents: { [id]: { seller: owner, ticker: 'CAT', status: 'accepted', expiryHeight: 100 } },
  } });
  assert.deepEqual(await submitIntent(f, input), { txid });
});

test('rejects a bad seller address checksum before node broadcast', async () => {
  const f = fixture();
  const altered = `${source.slice(0, -1)}${source.endsWith('1') ? '2' : '1'}`;
  const call = f.node.call;
  f.node.call = (method, args) => method === 'validateaddress'
    ? Promise.resolve({ isvalid: true, address: altered, isscript: false })
    : call(method, args);
  await assert.rejects(submitIntent(f, { ...input, source: altered }), { code: 'invalid_seller' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('rejects a relay snapshot behind the node before broadcast', async () => {
  const f = fixture();
  f.relay.status = async () => ({ network: 'devnet', scannedHeight: 99, scannedHash: hash });
  await assert.rejects(submitIntent(f, input), { code: 'relay_stale' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('rejects a changed anchor before node broadcast', async () => {
  const f = fixture();
  await assert.rejects(submitIntent(f, { ...input, anchorCatemoto: '3000' }),
    { code: 'intent_transaction_mismatch' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('rejects malformed terms before node broadcast', async () => {
  const f = fixture();
  await assert.rejects(submitIntent(f, { ...input, terms: { ...terms, ticker: 'cat' } }),
    { code: 'invalid_intent_terms' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('rejects funding from another seller before node broadcast', async () => {
  const f = fixture();
  f.tx.vin[0].scriptSig.hex = `08${'30'.repeat(8)}21${'03'.repeat(33)}`;
  await assert.rejects(submitIntent(f, input), { code: 'intent_transaction_mismatch' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('rejects insufficient confirmed funding before node broadcast', async () => {
  const f = fixture();
  const call = f.node.call;
  f.node.call = (method, args) => method === 'gettxout'
    ? Promise.resolve({ confirmations: 1, scriptPubKey: { hex: script } })
    : call(method, args);
  await assert.rejects(submitIntent(f, input), { code: 'seller_funding_invalid' });
  assert.equal(f.calls.includes('sendrawtransaction'), false);
});

test('reports an uncertain node result without resubmitting', async () => {
  const f = fixture();
  f.node.call = async (method, args) => {
    f.calls.push(method);
    if (method === 'sendrawtransaction') throw Error('timeout');
    return fixture().node.call(method, args);
  };
  await assert.rejects(submitIntent(f, input), { code: 'broadcast_unknown' });
  assert.equal(f.calls.filter(call => call === 'sendrawtransaction').length, 1);
});

test('reports a definite node rejection', async () => {
  const f = fixture();
  const call = f.node.call;
  f.node.call = (method, args) => method === 'sendrawtransaction'
    ? Promise.reject(Object.assign(Error('rejected'), { code: 'node_rejected' }))
    : call(method, args);
  await assert.rejects(submitIntent(f, input), { code: 'node_rejected' });
});

test('the DEX route forwards an accepted intent and reports its transaction ID', async () => {
  const f = fixture();
  const server = makeServer(f);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/intents`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { txid });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
