import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeRpc } from './dex-service.mjs';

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
