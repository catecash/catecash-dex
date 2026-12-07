#!/usr/bin/env node
// Seller-only local flow. Prints signed intent raw bytes for review or a
// partially signed offer; never sends the private key to the DEX or relay.
import { readFile } from 'node:fs/promises';
import { NodeRpc, Relay } from './dex-service.mjs';
import { buildSellerIntent, signAcceptedIntentOffer } from './seller-intent.mjs';
import { runLocalWriter } from './local-writer.mjs';

function options(argv) {
  const [command, ...rest] = argv;
  if (!['build-intent', 'sign-offer'].includes(command) || rest.length % 2)
    throw Error('usage: seller-cli.mjs build-intent|sign-offer --rpc-url URL --rpc-auth-file FILE --writer-bin FILE --key-file FILE [command options]');
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    if (!name.startsWith('--') || opts[name] !== undefined) throw Error('bad or duplicate option');
    opts[name] = rest[i + 1];
  }
  for (const name of ['--rpc-url', '--rpc-auth-file', '--writer-bin', '--key-file'])
    if (!opts[name]) throw Error(`${name} required`);
  return { command, opts };
}
const load = async path => JSON.parse(await readFile(path, 'utf8'));
function positiveZat(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('invalid native amount');
  return n;
}

async function main() {
  const { command, opts } = options(process.argv.slice(2));
  const node = new NodeRpc(opts['--rpc-url'], opts['--rpc-auth-file']);
  const binary = opts['--writer-bin'], keyFile = opts['--key-file'];
  const sign = request => runLocalWriter(binary, request, keyFile);
  if (command === 'build-intent') {
    if (!opts['--source-file'] || !opts['--terms-file'] ||
        !opts['--anchor-zat'] || !opts['--fee-zat'])
      throw Error('build-intent needs source-file, terms-file, anchor-zat and fee-zat');
    const raw = await buildSellerIntent({ node, source: await load(opts['--source-file']),
      terms: await load(opts['--terms-file']), anchorZat: positiveZat(opts['--anchor-zat']),
      feeZat: positiveZat(opts['--fee-zat']), sign });
    process.stdout.write(`${JSON.stringify({ raw_hex: raw })}\n`);
    return;
  }
  if (!opts['--relay-url'] || !opts['--intent-txid'] || !opts['--seller-coins-file'])
    throw Error('sign-offer needs relay-url, intent-txid and seller-coins-file');
  const relay = new Relay(opts['--relay-url']);
  const result = await signAcceptedIntentOffer({ node, relay,
    intentTxid: opts['--intent-txid'], seller: await load(opts['--seller-coins-file']),
    sign, verify: request => runLocalWriter(binary, request) });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().catch(error => { process.stderr.write(`${error.code ?? error.message}\n`); process.exitCode = 1; });
