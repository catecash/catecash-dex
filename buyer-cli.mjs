#!/usr/bin/env node
// Completes a seller's accepted intent offer locally and prints raw transaction
// bytes for review. It does not broadcast.
import { readFile } from 'node:fs/promises';
import { NodeRpc, Relay } from './dex-service.mjs';
import { completeAcceptedIntentFill } from './buyer-fill.mjs';
import { runLocalWriter } from './local-writer.mjs';

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length % 2) throw Error('expected --name value options');
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || opts[argv[i]] !== undefined)
      throw Error('bad or duplicate option');
    opts[argv[i]] = argv[i + 1];
  }
  for (const name of ['--rpc-url', '--rpc-auth-file', '--relay-url', '--writer-bin',
    '--key-file', '--offer-file', '--buyer-coin-file', '--fee-zat'])
    if (!opts[name]) throw Error(`${name} required`);
  const feeZat = Number(opts['--fee-zat']);
  const load = async path => JSON.parse(await readFile(path, 'utf8'));
  const node = new NodeRpc(opts['--rpc-url'], opts['--rpc-auth-file']);
  const relay = new Relay(opts['--relay-url']);
  const binary = opts['--writer-bin'];
  const result = await completeAcceptedIntentFill({ node, relay,
    offer: await load(opts['--offer-file']), buyer: await load(opts['--buyer-coin-file']),
    feeZat, sign: request => runLocalWriter(binary, request, opts['--key-file']),
    verify: request => runLocalWriter(binary, request) });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().catch(error => { process.stderr.write(`${error.code ?? error.message}\n`); process.exitCode = 1; });
