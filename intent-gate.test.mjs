import test from 'node:test';
import assert from 'node:assert/strict';
import { requireAcceptedIntent } from './intent-gate.mjs';

const txid = 'ab'.repeat(32), hash = 'cd'.repeat(32);
const genesis = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const accepted = { id: `${txid}:1`, txid, anchorVout: 1, status: 'accepted',
  network: 'devnet', acceptedHeight: 8, expiryHeight: 20,
  priceCatemoto: '1000',
  scannedHeight: 10, scannedHash: hash, tip: 10, intentActivationHeight: 1 };
function fixture() {
  let height = 10, relayHeight = 10, intent = { ...accepted };
  const node = { async call(method, params = []) {
    if (method === 'getblockcount') return height;
    if (method === 'getblockhash') return params[0] === 0 ? genesis : hash;
    throw Error(method);
  } };
  const relay = { async status() { return { network: 'devnet', scannedHeight: relayHeight,
    scannedHash: hash, error: null }; }, async intent() { return intent; } };
  return { node, relay, setHeight: n => { height = n; },
    setRelayHeight: n => { relayHeight = n; }, setIntent: value => { intent = value; } };
}

test('DEX signing readiness requires an accepted intent at the node tip', async () => {
  const f = fixture();
  assert.deepEqual(await requireAcceptedIntent(f.node, f.relay, txid), accepted);
  assert.deepEqual(await requireAcceptedIntent(f.node, f.relay, txid, 3), accepted);
  await assert.rejects(requireAcceptedIntent(f.node, f.relay, txid, 4), { code: 'intent_not_ready' });
  f.setRelayHeight(9);
  await assert.rejects(requireAcceptedIntent(f.node, f.relay, txid), { code: 'relay_stale' });
});

test('Testnet signing accepts only a Testnet relay and genesis', async () => {
  const node = { async call(method, params = []) {
    if (method === 'getblockcount') return 10;
    if (method === 'getblockhash') return params[0] === 0
      ? '15999c77e978a180c2f3fe2ec8478f8123e5c923f20bedaaf1b156fc38c4dda2' : hash;
    throw Error(method);
  } };
  let network = 'testnet';
  const relay = { async status() { return { network, scannedHeight: 10, scannedHash: hash }; },
    async intent() { return { ...accepted, network }; } };
  assert.equal((await requireAcceptedIntent(node, relay, txid)).network, 'testnet');
  network = 'devnet';
  await assert.rejects(requireAcceptedIntent(node, relay, txid), { code: 'relay_stale' });
});

test('Mainnet signing accepts only a Mainnet relay and genesis', async () => {
  const node = { async call(method, params = []) {
    if (method === 'getblockcount') return 10;
    if (method === 'getblockhash') return params[0] === 0
      ? '050bf7476db81684aeb38337fc931bd8bc4480fde43fb0a14fef172f85c5c323' : hash;
    throw Error(method);
  } };
  let network = 'mainnet';
  const relay = { async status() { return { network, scannedHeight: 10, scannedHash: hash }; },
    async intent() { return { ...accepted, network }; } };
  assert.equal((await requireAcceptedIntent(node, relay, txid)).network, 'mainnet');
  network = 'testnet';
  await assert.rejects(requireAcceptedIntent(node, relay, txid), { code: 'relay_stale' });
});

test('expired, absent, or differently identified intent cannot authorize signing', async () => {
  const f = fixture();
  f.setIntent({ ...accepted, status: 'expired' });
  await assert.rejects(requireAcceptedIntent(f.node, f.relay, txid), { code: 'intent_not_ready' });
  f.setIntent({ ...accepted, id: `${'ef'.repeat(32)}:1` });
  await assert.rejects(requireAcceptedIntent(f.node, f.relay, txid), { code: 'intent_not_ready' });
  f.setIntent({ ...accepted, expiryHeight: 10 });
  await assert.rejects(requireAcceptedIntent(f.node, f.relay, txid), { code: 'intent_not_ready' });
  await assert.rejects(requireAcceptedIntent(f.node, f.relay, 'bad'), { code: 'invalid_intent_id' });
});

test('DEX requires a canonical decimal priceCatemoto from the relay', async () => {
  const f = fixture();
  for (const priceCatemoto of [undefined, null, 1000, '', '0', '01', '-1',
    '1.5', '1e3', '18446744073709551616']) {
    f.setIntent({ ...accepted, priceCatemoto });
    await assert.rejects(requireAcceptedIntent(f.node, f.relay, txid),
      { code: 'intent_not_ready' });
  }
  f.setIntent({ ...accepted, priceCatemoto: '18446744073709551615' });
  assert.equal((await requireAcceptedIntent(f.node, f.relay, txid)).priceCatemoto,
    '18446744073709551615');
});
