import { createHash } from 'node:crypto';
import { encodeIntent } from './intent-record.mjs';

const DEVNET_GENESIS = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const RAW_HEX = /^[0-9a-f]+$/i;
const HASH = /^[0-9a-f]{64}$/i;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const MIN_ANCHOR = 1_000n;
const MAX_TX_VALIDITY_BLOCKS = 120;
const fail = code => Object.assign(Error(code), { code });

function amount(value) {
  if (typeof value !== 'string' || !DECIMAL.test(value)) throw fail('invalid_anchor');
  const parsed = BigInt(value);
  if (parsed < MIN_ANCHOR || parsed > 0xffffffffffffffffn) throw fail('invalid_anchor');
  return parsed;
}

function inputOwner(scriptHex) {
  if (typeof scriptHex !== 'string' || !RAW_HEX.test(scriptHex))
    throw fail('invalid_seller_signature');
  const script = Buffer.from(scriptHex, 'hex');
  const sigLength = script[0];
  const keyLength = script[sigLength + 1];
  if (sigLength < 8 || sigLength > 73 || keyLength !== 33 ||
      script.length !== sigLength + keyLength + 2 ||
      ![2, 3].includes(script[sigLength + 2]))
    throw fail('invalid_seller_signature');
  const pubkey = script.subarray(sigLength + 2);
  return createHash('ripemd160').update(createHash('sha256').update(pubkey).digest()).digest('hex');
}

export async function submitIntent({ node, relay }, input) {
  if (!input || Object.keys(input).sort().join(',') !== 'anchorCatemoto,rawHex,source,terms' ||
      typeof input.source !== 'string' || typeof input.rawHex !== 'string' ||
      input.rawHex.length > 16_000 || input.rawHex.length % 2 || !RAW_HEX.test(input.rawHex) ||
      !input.terms || Object.keys(input.terms).sort().join(',') !==
        'amount,expiryHeight,nonce,priceCatemoto,ticker')
    throw fail('invalid_intent_request');
  const anchor = amount(input.anchorCatemoto);
  let record;
  try { record = encodeIntent(input.terms); }
  catch { throw fail('invalid_intent_terms'); }
  const [genesis, tip, address, relayStatus, balance, tx] = await Promise.all([
    node.call('getblockhash', [0]), node.call('getblockcount'),
    node.call('validateaddress', [input.source]), relay.status(),
    relay.get(`/balance/${encodeURIComponent(input.source)}`),
    node.call('decoderawtransaction', [input.rawHex]),
  ]);
  if (genesis !== DEVNET_GENESIS) throw fail('wrong_network');
  if (!Number.isSafeInteger(tip) || tip < 1) throw fail('node_unavailable');
  if (relayStatus?.error || relayStatus?.network !== 'devnet' ||
      relayStatus.scannedHeight !== tip || relayStatus.scannedHash !==
        await node.call('getblockhash', [tip]) ||
      balance?.network !== 'devnet' || balance.scannedHeight !== tip)
    throw fail('relay_stale');
  if (balance.nextNonce !== input.terms.nonce) throw fail('stale_nonce');
  if (!address?.isvalid || !/^76a914[0-9a-f]{40}88ac$/i.test(address.scriptPubKey))
    throw fail('invalid_seller');
  const script = address.scriptPubKey.toLowerCase();
  if (!Number.isSafeInteger(Number(input.terms.expiryHeight)) ||
      Number(input.terms.expiryHeight) <= tip ||
      !Number.isSafeInteger(tx?.expiryheight) || tx.expiryheight <= tip ||
      tx.expiryheight > Math.min(tip + MAX_TX_VALIDITY_BLOCKS, Number(input.terms.expiryHeight)))
    throw fail('intent_expired');
  if (!HASH.test(tx?.txid) || !Array.isArray(tx.vin) || tx.vin.length !== 1 ||
      !Array.isArray(tx.vout) || tx.vout.some(out => !Number.isSafeInteger(out?.valueZat) ||
        out.valueZat < 0) ||
      ![2, 3].includes(tx.vout.length) || tx.vout[0]?.scriptPubKey?.hex?.toLowerCase() !==
        `6a33${record.toString('hex')}` || tx.vout[0]?.valueZat !== 0 ||
      tx.vout[1]?.scriptPubKey?.hex?.toLowerCase() !== script ||
      !Number.isSafeInteger(tx.vout[1]?.valueZat) ||
      BigInt(tx.vout[1].valueZat) !== anchor ||
      inputOwner(tx.vin[0]?.scriptSig?.hex) !== script.slice(6, 46) ||
      (tx.vout.length === 3 && (tx.vout[2]?.scriptPubKey?.hex?.toLowerCase() !== script ||
        !Number.isSafeInteger(tx.vout[2]?.valueZat) ||
        BigInt(tx.vout[2].valueZat) < MIN_ANCHOR)))
    throw fail('intent_transaction_mismatch');
  const prev = tx.vin[0];
  if (!HASH.test(prev?.txid) || !Number.isSafeInteger(prev.vout) || prev.vout < 0)
    throw fail('intent_transaction_mismatch');
  const [funding, unspent] = await Promise.all([
    node.call('getrawtransaction', [prev.txid, 1]),
    node.call('gettxout', [prev.txid, prev.vout, true]),
  ]);
  if (funding?.vout?.[prev.vout]?.scriptPubKey?.hex?.toLowerCase() !== script ||
      !Number.isSafeInteger(funding.vout[prev.vout].valueZat) ||
      unspent?.scriptPubKey?.hex?.toLowerCase() !== script ||
      !Number.isSafeInteger(unspent.confirmations) || unspent.confirmations < 10)
    throw fail('seller_funding_invalid');
  const outputs = tx.vout.reduce((sum, out) => sum + BigInt(out.valueZat), 0n);
  if (BigInt(funding.vout[prev.vout].valueZat) <= outputs)
    throw fail('intent_fee_invalid');
  let broadcast;
  try { broadcast = await node.call('sendrawtransaction', [input.rawHex]); }
  catch (error) { throw fail(error?.code === 'node_rejected' ? 'node_rejected' : 'broadcast_unknown'); }
  if (typeof broadcast !== 'string' || broadcast !== tx.txid)
    throw fail('broadcast_unknown');
  return { txid: broadcast };
}
