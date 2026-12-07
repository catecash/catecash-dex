import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLocalWriter } from './local-writer.mjs';

test('local writer reads only owner-only key files and does not need a key to verify', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cate-local-writer-'));
  try {
    const binary = join(dir, 'fake-writer');
    const keyFile = join(dir, 'key');
    await writeFile(binary, '#!/usr/bin/env node\nlet data=""; process.stdin.on("data", x => data += x); process.stdin.on("end", () => { const v=JSON.parse(data); process.stdout.write(JSON.stringify({ operation: v.operation, hasKey: typeof v.secret_hex === "string" })); });\n', { mode: 0o700 });
    await writeFile(keyFile, '01'.repeat(32), { mode: 0o600 });
    assert.deepEqual(await runLocalWriter(binary, { operation: 'build_intent' }, keyFile),
      { operation: 'build_intent', hasKey: true });
    assert.deepEqual(await runLocalWriter(binary, { operation: 'verify_intent_offer' }),
      { operation: 'verify_intent_offer', hasKey: false });
    await chmod(keyFile, 0o644);
    await assert.rejects(runLocalWriter(binary, { operation: 'seller_sign_intent_fill' }, keyFile),
      /owner-only/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
