// Run the seller's Rust signer on the local machine. The key is read from an
// owner-only ignored file and passed through stdin, never argv or the relay.
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const SIGNING = new Set(['fund_buyer', 'build_intent', 'seller_sign_intent_fill', 'buyer_fill_intent']);
const VERIFYING = new Set(['verify_intent_offer', 'verify_intent_fill']);

export async function runLocalWriter(binary, request, keyFile = null) {
  if (typeof binary !== 'string' || !binary || !request ||
      ![...SIGNING, ...VERIFYING].includes(request.operation))
    throw Error('invalid local writer request');
  const input = { ...request };
  if (SIGNING.has(input.operation)) {
    if (typeof keyFile !== 'string' || !keyFile) throw Error('local key file required');
    const info = await stat(keyFile);
    if (!info.isFile() || (info.mode & 0o077) !== 0 ||
        (typeof process.getuid === 'function' && info.uid !== process.getuid()))
      throw Error('local key file must be owner-only');
    const key = (await readFile(keyFile, 'utf8')).trim();
    if (!/^[0-9a-f]{64}$/i.test(key)) throw Error('invalid local key file');
    input.secret_hex = key;
  } else if ('secret_hex' in input) throw Error('verification must not include a key');
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.length > 150_000) child.kill();
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      if (stderr.length > 2_000) child.kill();
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) { reject(Error(`local signer rejected: ${stderr.trim().slice(0, 200)}`)); return; }
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('invalid local signer response')); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
