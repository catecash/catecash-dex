// Local standing-sale coordinator. Wallets retain keys and submit signed data.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { OfferBook } from './offer-book.mjs';
import { submitIntent } from './intent-submit.mjs';
import { INTENT_NETWORKS } from './intent-network.mjs';

export class NodeRpc {
  constructor(url, authFile) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw Error('invalid NODE_RPC_URL');
    if (!authFile && !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' &&
        parsed.port === '34352')) throw Error('NODE_RPC_AUTH_FILE required');
    this.url = url; this.authFile = authFile;
  }
  async call(method, params = []) {
    const headers = { 'content-type': 'application/json' };
    if (this.authFile) {
      const auth = (await readFile(this.authFile, 'utf8')).trim();
      headers.authorization = `Basic ${Buffer.from(auth).toString('base64')}`;
    }
    const response = await fetch(this.url, { method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw Error(`node HTTP ${response.status}`);
    const body = await response.json();
    if (body.error) throw Object.assign(Error(`node ${method} failed`), { code: 'node_rejected' });
    return body.result;
  }
}
export class Relay {
  constructor(url) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw Error('invalid RELAY_URL');
    this.source = url.replace(/\/$/, '');
  }
  async get(path) {
    const response = await fetch(`${this.source}${path}`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw Error(`relay ${path} unavailable`);
    return response.json();
  }
  status() { return this.get('/status'); }
  state() { return this.get('/state'); }
  intent(txid) { return this.get(`/intent/${txid}`); }
}

function writerNetwork(network) {
  if (!Object.hasOwn(INTENT_NETWORKS, network)) throw Error('unsupported Catecash network');
  return network;
}

export async function verifyWithWriter(binary, request, network = 'devnet') {
  if (!['verify_offer', 'verify_fill', 'verify_intent_offer', 'verify_intent_fill'].includes(request.operation)) throw Error('invalid verifier operation');
  writerNetwork(network);
  if (network !== 'devnet' && ['verify_offer', 'verify_fill'].includes(request.operation))
    throw Error('legacy sale is Devnet only');
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 1024) child.kill(); });
    child.stderr.on('data', chunk => { stderr += chunk; if (stderr.length > 1024) child.kill(); });
    child.on('error', reject);
    child.on('close', code => code === 0 && stdout.trim() === 'true'
      ? resolve() : reject(Error(`signature verifier rejected: ${stderr.trim().slice(0, 200)}`)));
    child.stdin.end(JSON.stringify({ ...request, network }));
  });
}
export async function decodeWithWriter(binary, rawHex, network = 'devnet') {
  writerNetwork(network);
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 220_000) child.kill(); });
    child.stderr.on('data', chunk => { stderr += chunk; if (stderr.length > 1024) child.kill(); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(Error(`transaction decoder rejected: ${stderr.trim().slice(0, 200)}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('invalid decoder response')); }
    });
    child.stdin.end(JSON.stringify({ operation: 'decode_transaction', raw_hex: rawHex, network }));
  });
}
async function body(request) {
  let data = '';
  for await (const chunk of request) {
    data += chunk;
    if (data.length > 220_000) throw Object.assign(Error('request too large'), { code: 'request_too_large' });
  }
  return JSON.parse(data);
}
export function makeServer(book) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const id = url.pathname.match(/^\/offers\/([0-9a-f]{64})(?:\/(fill|status))?$/);
    const intentReady = url.pathname.match(/^\/intents\/([0-9a-f]{64})\/ready$/);
    const intentList = url.pathname.match(/^\/intents\/([0-9a-f]{64})\/list$/);
    const send = (code, value) => response.writeHead(code, { 'content-type': 'application/json',
      'cache-control': 'no-store' }).end(JSON.stringify(value));
    try {
      if (request.method === 'GET' && url.pathname === '/offers') return send(200, book.list());
      if (request.method === 'POST' && url.pathname === '/intents')
        return send(201, await submitIntent(book, await body(request)));
      if (request.method === 'GET' && intentReady)
        return send(200, await book.readyToSign(intentReady[1]));
      if (request.method === 'POST' && intentList)
        return send(201, await book.listIntent(intentList[1]));
      if (request.method === 'GET' && id && !id[2]) {
        const offer = book.get(id[1]); return send(offer ? 200 : 404, offer ?? { error: 'offer_not_found' });
      }
      if (request.method === 'GET' && id?.[2] === 'status') return send(200, await book.refresh(id[1]));
      if (request.method === 'POST' && url.pathname === '/offers') {
        const input = await body(request);
        if (!input || Object.keys(input).join(',') !== 'offer') throw Error('offer required');
        if (!Array.isArray(input.offer?.intent_txid))
          throw Object.assign(Error('accepted intent required'), { code: 'accepted_intent_required' });
        return send(201, await book.createIntent(input.offer));
      }
      if (request.method === 'POST' && id?.[2] === 'fill') {
        const row = book.get(id[1]);
        if (row && !row.offer?.intent_txid)
          throw Object.assign(Error('accepted intent required'), { code: 'accepted_intent_required' });
        const input = await body(request);
        if (!input || Object.keys(input).sort().join(',') !== 'buyer,rawHex') throw Error('buyer and rawHex required');
        return send(200, await book.fillIntent(id[1], input.buyer, input.rawHex));
      }
      return send(404, { error: 'not_found' });
    } catch (e) {
      if (request.method === 'POST' && url.pathname === '/intents')
        console.warn('DEX intent rejected', e?.code ?? 'unexpected', e?.message);
      const publicErrors = new Set(['invalid_sale', 'invalid_coin', 'invalid_seller', 'offer_expired',
        'relay_stale', 'relay_sale_inert', 'prevout_mismatch', 'outpoint_spent', 'offer_too_large',
        'offer_not_found', 'offer_not_open', 'invalid_raw_transaction', 'invalid_buyer', 'self_trade',
        'request_too_large', 'invalid_intent_id', 'node_unavailable', 'intent_not_ready',
        'accepted_intent_required', 'intent_signer_not_ready', 'invalid_intent_offer',
        'intent_not_listed', 'intent_offer_mismatch', 'intent_chain_mismatch',
        'wrong_intent_anchor', 'wrong_seller_coin', 'seller_prevout_mismatch',
        'seller_outpoint_spent', 'invalid_intent_request', 'invalid_intent_terms',
        'invalid_anchor', 'stale_nonce', 'active_intent', 'invalid_seller', 'invalid_seller_signature',
        'intent_expired',
        'intent_transaction_mismatch', 'seller_funding_invalid', 'intent_fee_invalid',
        'broadcast_unknown', 'node_rejected', 'wrong_network']);
      if (!publicErrors.has(e?.code))
        console.error('unexpected DEX request failure', e?.name, e?.message);
      return send(e.code === 'offer_not_found' ? 404 : 400,
        { error: publicErrors.has(e.code) ? e.code : 'request_rejected' });
    }
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { NODE_RPC_URL, NODE_RPC_AUTH_FILE, RELAY_URL, OFFER_DB, WRITER_BIN } = process.env;
  if (![NODE_RPC_URL, RELAY_URL, OFFER_DB, WRITER_BIN].every(Boolean))
    throw Error('NODE_RPC_URL, RELAY_URL, OFFER_DB, WRITER_BIN required');
  const network = writerNetwork(process.env.NETWORK ?? 'devnet');
  const book = new OfferBook({ node: new NodeRpc(NODE_RPC_URL, NODE_RPC_AUTH_FILE),
    relay: new Relay(RELAY_URL), path: OFFER_DB,
    verify: request => verifyWithWriter(WRITER_BIN, request, network) });
  book.decode = rawHex => decodeWithWriter(WRITER_BIN, rawHex, network);
  await book.load();
  makeServer(book).listen(Number(process.env.PORT ?? 8090), process.env.HOST ?? '127.0.0.1');
}
