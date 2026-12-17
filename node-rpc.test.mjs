import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRpc, verifyWithWriter, decodeWithWriter } from './dex-service.mjs';

test('Testnet loopback RPC works without a cookie and other endpoints require one', async () => {
  const original = globalThis.fetch;
  let headers;
  globalThis.fetch = async (_url, options) => {
    headers = options.headers;
    return { ok: true, json: async () => ({ result: 12 }) };
  };
  try {
    assert.equal(await new NodeRpc('http://127.0.0.1:34352').call('getblockcount'), 12);
    assert.deepEqual(headers, { 'content-type': 'application/json' });
    assert.throws(() => new NodeRpc('http://127.0.0.1:34342'), /NODE_RPC_AUTH_FILE/);
    assert.throws(() => new NodeRpc('https://example.test:34352'), /NODE_RPC_AUTH_FILE/);
  } finally { globalThis.fetch = original; }
});

test('DEX sends its selected network to verification and decoding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'catecash-writer-network-'));
  const binary = join(dir, 'writer');
  await writeFile(binary, `#!/usr/bin/env node
let text = '';
process.stdin.on('data', chunk => { text += chunk; });
process.stdin.on('end', () => {
  const request = JSON.parse(text);
  if (!['testnet', 'mainnet'].includes(request.network)) process.exit(1);
  process.stdout.write(request.operation === 'decode_transaction'
    ? JSON.stringify({ network: request.network }) : 'true');
});
`);
  await chmod(binary, 0o700);
  try {
    await verifyWithWriter(binary, { operation: 'verify_intent_offer' }, 'testnet');
    assert.deepEqual(await decodeWithWriter(binary, '00', 'testnet'), { network: 'testnet' });
    await assert.rejects(verifyWithWriter(binary, { operation: 'verify_offer' }, 'testnet'),
      /Devnet only/);
    await verifyWithWriter(binary, { operation: 'verify_intent_offer' }, 'mainnet');
    assert.deepEqual(await decodeWithWriter(binary, '00', 'mainnet'), { network: 'mainnet' });
    await assert.rejects(verifyWithWriter(binary, { operation: 'verify_offer' }, 'mainnet'),
      /Devnet only/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
