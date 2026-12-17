import { createHash } from 'node:crypto';
import { encodeIntent } from './intent-record.mjs';
import { INTENT_NETWORKS, intentNetwork } from './intent-network.mjs';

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

function sellerScript(address, network) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  if (typeof address !== 'string' || !address) throw fail('invalid_seller');
  let value = 0n;
  for (const character of address) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) throw fail('invalid_seller');
    value = value * 58n + BigInt(digit);
  }
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const zeros = address.match(/^1*/)[0].length;
  const bytes = Buffer.concat([Buffer.alloc(zeros), Buffer.from(value === 0n ? '' : hex, 'hex')]);
  if (bytes.length !== 26 || bytes.subarray(0, 2).toString('hex') !== INTENT_NETWORKS[network]?.p2pkh)
    throw fail('invalid_seller');
  const checksum = createHash('sha256').update(
    createHash('sha256').update(bytes.subarray(0, 22)).digest()).digest();
  if (!checksum.subarray(0, 4).equals(bytes.subarray(22))) throw fail('invalid_seller');
  return `76a914${bytes.subarray(2, 22).toString('hex')}88ac`;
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

export async function submitIntent({ node, relay, decode }, input) {
  if (!input || Object.keys(input).sort().join(',') !== 'anchorCatemoto,rawHex,source,terms' ||
      typeof input.source !== 'string' || typeof input.rawHex !== 'string' ||
      input.rawHex.length > 16_000 || input.rawHex.length % 2 || !RAW_HEX.test(input.rawHex) ||
      !input.terms || Object.keys(input.terms).sort().join(',') !==
        'amount,expiryHeight,nonce,priceCatemoto,ticker')
    throw fail('invalid_intent_request');
  const anchor = amount(input.anchorCatemoto);
  const [genesis, tip, address, relayStatus, balance, snapshot, tx] = await Promise.all([
    node.call('getblockhash', [0]), node.call('getblockcount'),
    node.call('validateaddress', [input.source]), relay.status(),
    relay.get(`/balance/${encodeURIComponent(input.source)}`),
    relay.state(),
    decode(input.rawHex),
  ]);
  const network = intentNetwork(genesis);
  if (!network) throw fail('wrong_network');
  let record;
  try { record = encodeIntent(input.terms, network); }
  catch { throw fail('invalid_intent_terms'); }
  if (!Number.isSafeInteger(tip) || tip < 1) throw fail('node_unavailable');
  if (relayStatus?.error || relayStatus?.network !== network ||
      relayStatus.scannedHeight !== tip || relayStatus.scannedHash !==
        await node.call('getblockhash', [tip]) ||
      balance?.network !== network || balance.scannedHeight !== tip ||
      snapshot?.scannedHeight !== tip || snapshot.scannedHash !== relayStatus.scannedHash ||
      !snapshot.state?.activeIntents || !snapshot.state?.intents)
    throw fail('relay_stale');
  if (balance.nextNonce !== input.terms.nonce) throw fail('stale_nonce');
  if (!address?.isvalid || address.address !== input.source || address.isscript !== false)
    throw fail('invalid_seller');
  const script = sellerScript(input.source, network);
  const activeId = snapshot.state.activeIntents[`${script.slice(6, 46)}:${input.terms.ticker}`];
  const active = snapshot.state.intents[activeId];
  if (active?.status === 'accepted' && active.expiryHeight > tip)
    throw fail('active_intent');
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
