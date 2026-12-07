const TXID = /^[0-9a-f]{64}$/;
const POSITIVE_DECIMAL = /^[1-9][0-9]*$/;
const MAX_PRICE = (1n << 64n) - 1n;
const DEVNET_GENESIS = '6b9c4d783359202111571c123309b2c0511d1bf9036f74dee4921f04e1f0a9cf';
const fail = code => Object.assign(Error(code), { code });

/** Check one accepted Devnet intent against the node's current canonical tip. */
export async function requireAcceptedIntent(node, relay, txid, minConfirmations = 1) {
  if (!TXID.test(txid) || !Number.isSafeInteger(minConfirmations) || minConfirmations < 1)
    throw fail('invalid_intent_id');
  if (await node.call('getblockhash', [0]) !== DEVNET_GENESIS) throw fail('wrong_network');
  const height = await node.call('getblockcount');
  if (!Number.isSafeInteger(height) || height < 1) throw fail('node_unavailable');
  const hash = await node.call('getblockhash', [height]);
  const [status, intent] = await Promise.all([relay.status(), relay.intent(txid)]);
  if (status?.error || status?.network !== 'devnet' || status.scannedHeight !== height ||
      status.scannedHash !== hash || intent?.network !== 'devnet' ||
      intent.scannedHeight !== height || intent.scannedHash !== hash || intent.tip !== height)
    throw fail('relay_stale');
  if (intent.id !== `${txid}:1` || intent.txid !== txid || intent.anchorVout !== 1 ||
      intent.status !== 'accepted' || !Number.isSafeInteger(intent.acceptedHeight) ||
      !Number.isSafeInteger(intent.expiryHeight) || height >= intent.expiryHeight ||
      typeof intent.priceCatemoto !== 'string' ||
      !POSITIVE_DECIMAL.test(intent.priceCatemoto) ||
      BigInt(intent.priceCatemoto) > MAX_PRICE ||
      !Number.isSafeInteger(intent.intentActivationHeight) ||
      intent.acceptedHeight < intent.intentActivationHeight ||
      height - intent.acceptedHeight + 1 < minConfirmations)
    throw fail('intent_not_ready');
  return intent;
}
