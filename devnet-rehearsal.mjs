// Run explicitly after building the Rust writer:
// node --test devnet-rehearsal.mjs
// Synthetic keys and a simulated Devnet node exercise the real local signer,
// DEX verifier, and relay reducer without broadcasting or using wallet funds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { encodeIntent, encodeFill } from './intent-record.mjs';
import { buildSellerIntent, signAcceptedIntentOffer } from './seller-intent.mjs';
import { completeAcceptedIntentFill } from './buyer-fill.mjs';
import { runLocalWriter } from './local-writer.mjs';
import { verifyWithWriter } from './dex-service.mjs';
import { OfferBook } from './offer-book.mjs';
import { encodeRecord } from '../catecash-token/src/carrier.mjs';
import { replay } from '../catecash-token/src/chain-reducer.mjs';
import { intentView, DEVNET_GENESIS } from '../catecash-token/src/intent.mjs';

const binary = join(dirname(fileURLToPath(import.meta.url)), 'writer/target/debug/catecash-standing-sale-writer');
const sellerSecret = '01'.repeat(32), buyerSecret = '02'.repeat(32);
const pub = secret => { const ecdh = createECDH('secp256k1');
  ecdh.setPrivateKey(Buffer.from(secret, 'hex')); return [...ecdh.getPublicKey(null, 'compressed')]; };
const owner = key => createHash('ripemd160').update(createHash('sha256')
  .update(Buffer.from(key)).digest()).digest('hex');
const sellerPub = pub(sellerSecret), buyerPub = pub(buyerSecret);
const sellerHash = owner(sellerPub), buyerHash = owner(buyerPub);
const script = hash => `76a914${hash}88ac`;
const intentTxid = 'ab'.repeat(32), fillTxid = 'cd'.repeat(32);
const sourceTxid = '11'.repeat(32), extraTxid = '12'.repeat(32), buyerTxid = '13'.repeat(32);
const coin = (txid, vout, value_zat, pubkey) => ({
  txid: [...Buffer.from(txid, 'hex')].reverse(), vout, value_zat, pubkey, script_sig: [] });
const terms = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '100' };
const record = encodeIntent(terms);
const anchor = coin(intentTxid, 1, 2000, sellerPub);
const extra = coin(extraTxid, 0, 3000, sellerPub);
const buyerCoin = coin(buyerTxid, 0, 10000, buyerPub);

function tokenState(fill = false) {
  const deploy = { sender: sellerHash, hex: encodeRecord({ op: 'deploy-standard', tick: 'SALE' }).toString('hex') };
  const intent = { kind: 'intent', txid: intentTxid, anchorVout: 1, sender: sellerHash,
    hex: record.toString('hex') };
  const records = [{ height: 1, records: [deploy] }, { height: 40, records: [intent] }];
  if (fill) records.push({ height: 51, records: [{ kind: 'fill', txid: fillTxid,
    sender: sellerHash, buyer: buyerHash, intentTxid, anchorVout: 1,
    expiryHeight: 100, priceCatemoto: '1000',
    hex: encodeFill({ intentTxid, intentVout: '1' }).toString('hex') }] });
  return replay(records, DEVNET_GENESIS, null, null, 1);
}

test('synthetic Devnet intent, real partial signatures, buyer fill, DEX and relay completion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cate-dex-rehearsal-'));
  try {
    const sellerKeyFile = join(dir, 'seller-key');
    const buyerKeyFile = join(dir, 'buyer-key');
    await writeFile(sellerKeyFile, sellerSecret, { mode: 0o600 });
    await writeFile(buyerKeyFile, buyerSecret, { mode: 0o600 });
    let height = 50, hash = 'aa'.repeat(32), confirmations = 0, broadcasts = 0;
    let relayHeight = 50, relayHash = hash, state = tokenState();
    const previous = new Map([
      [sourceTxid, { valueZat: 10000, owner: sellerHash }],
      [extraTxid, { valueZat: 3000, owner: sellerHash }],
      [buyerTxid, { valueZat: 10000, owner: buyerHash }]
    ]);
    const node = { async call(method, args = []) {
      if (method === 'getblockcount') return height;
      if (method === 'getblockhash') return args[0] === 0 ? DEVNET_GENESIS : hash;
      if (method === 'getrawtransaction') {
        if (args[0] === fillTxid) return { confirmations };
        if (args[0] === intentTxid) return { confirmations: 11,
          vout: [{ valueZat: 0, scriptPubKey: { hex: `6a33${record.toString('hex')}` } },
            { valueZat: 2000, scriptPubKey: { hex: script(sellerHash) } }] };
        const prior = previous.get(args[0]);
        if (!prior) throw Error('unknown parent');
        return { vout: [{ valueZat: prior.valueZat, scriptPubKey: { hex: script(prior.owner) } }] };
      }
      if (method === 'gettxout') return { confirmations: 11, scriptPubKey: { hex:
        script(args[0] === buyerTxid ? buyerHash : sellerHash) } };
      if (method === 'sendrawtransaction') { broadcasts++; assert.match(args[0], /^[0-9a-f]+$/); return fillTxid; }
      throw Error(method);
    } };
    const relay = { source: 'synthetic-devnet',
      async status() { return { network: 'devnet', scannedHeight: relayHeight,
        scannedHash: relayHash, error: null }; },
      async intent() { return intentView({ state, scannedHeight: relayHeight,
        scannedHash: relayHash, tip: relayHeight, intentActivationHeight: 1 }, intentTxid); } };
    const verify = request => verifyWithWriter(binary, request);
    const sellerSign = request => runLocalWriter(binary, request, sellerKeyFile);
    const buyerSign = request => runLocalWriter(binary, request, buyerKeyFile);
    const rawIntent = await buildSellerIntent({ node, source: coin(sourceTxid, 0, 10000, sellerPub),
      terms, anchorZat: 2000, feeZat: 1000, sign: sellerSign });
    assert.match(rawIntent, /^[0-9a-f]+$/);
    assert.equal(createHash('sha256').update(Buffer.from(rawIntent, 'hex')).digest('hex'),
      '07c86ae36a6cbd168eee875ed849a7850531e96d4fc8f183b8aa4aaae64afc09');
    const signed = await signAcceptedIntentOffer({ node, relay, intentTxid,
      seller: [anchor, extra], sign: sellerSign, verify });
    const book = new OfferBook({ node, relay, verify, path: join(dir, 'offers.json') });
    await book.load();
    await book.listIntent(intentTxid);
    await book.createIntent(signed.offer);
    const completed = await completeAcceptedIntentFill({ node, relay,
      offer: signed.offer, buyer: buyerCoin, feeZat: 1000,
      sign: buyerSign, verify });
    assert.equal(signed.offer.payout_zat, 6000);
    assert.equal(completed.priceCatemoto, '1000');
    assert.equal(createHash('sha256').update(Buffer.from(completed.raw_hex, 'hex')).digest('hex'),
      '1be6882d2b624c0ccf408e77a3304f0f957df1d7b792c911201089b9da8e7e8a');
    assert.equal(completed.change_zat, 8000);
    assert.equal((await book.fillIntent(intentTxid, buyerCoin, completed.raw_hex)).status, 'broadcast');
    assert.equal(broadcasts, 1);
    height = 51; hash = 'bb'.repeat(32); confirmations = 1;
    assert.equal((await book.refresh(intentTxid)).status, 'pending_relay');
    relayHeight = 51; relayHash = hash; state = tokenState(true);
    assert.equal(state.tokens.SALE.balances[buyerHash], '100');
    assert.equal((await book.refresh(intentTxid)).status, 'complete');
    const restarted = new OfferBook({ node, relay, verify, path: book.path });
    await restarted.load();
    assert.equal((await restarted.refresh(intentTxid)).status, 'complete');
    confirmations = 0; hash = 'cc'.repeat(32); relayHash = hash; state = tokenState();
    assert.equal((await restarted.refresh(intentTxid)).status, 'broadcast');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
