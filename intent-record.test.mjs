import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeIntent, encodeFill, decodeIntent, decodeFill, intentRecordFromOutput } from './intent-record.mjs';
import { decodeSale } from './standing-sale.mjs';

const intent = { ticker: 'SALE', amount: '100', nonce: '0', priceCatemoto: '1000', expiryHeight: '100' };
const fill = { intentTxid: 'ab'.repeat(32), intentVout: '1' };
const intentHex = '4341545302010153414c4500000000' + '00'.repeat(15) + '64' +
  '00'.repeat(8) + '00000000000003e8' + '00000064';
const fillHex = '43415453020201' + 'ab'.repeat(32) + '00000001';
const output = payload => `6a${(payload.length / 2).toString(16).padStart(2, '0')}${payload}`;

test('Devnet intent and fill have exact distinct canonical bytes', () => {
  assert.equal(encodeIntent(intent).toString('hex'), intentHex);
  assert.equal(encodeFill(fill).toString('hex'), fillHex);
  assert.deepEqual(decodeIntent(Buffer.from(intentHex, 'hex')), intent);
  assert.deepEqual(decodeFill(Buffer.from(fillHex, 'hex')), fill);
  assert.deepEqual(intentRecordFromOutput(output(intentHex)), { kind: 'intent', ...intent });
  assert.deepEqual(intentRecordFromOutput(output(fillHex)), { kind: 'fill', ...fill });
  assert.equal(decodeSale(Buffer.from(intentHex, 'hex')), null);
});

test('Testnet intent and fill bind the Testnet tag and reject Devnet decoding', () => {
  const testIntent = encodeIntent(intent, 'testnet');
  const testFill = encodeFill(fill, 'testnet');
  assert.equal(testIntent.toString('hex'), intentHex.slice(0, 12) + '02' + intentHex.slice(14));
  assert.equal(testFill.toString('hex'), fillHex.slice(0, 12) + '02' + fillHex.slice(14));
  assert.deepEqual(decodeIntent(testIntent, 'testnet'), intent);
  assert.deepEqual(decodeFill(testFill, 'testnet'), fill);
  assert.equal(decodeIntent(testIntent), null);
  assert.equal(decodeFill(testFill), null);
  assert.deepEqual(intentRecordFromOutput(output(testIntent.toString('hex')), 'testnet'),
    { kind: 'intent', ...intent });
});

test('Mainnet intent and fill use a distinct tag', () => {
  const mainIntent = encodeIntent(intent, 'mainnet');
  const mainFill = encodeFill(fill, 'mainnet');
  assert.equal(mainIntent.toString('hex'), intentHex.slice(0, 12) + '03' + intentHex.slice(14));
  assert.equal(mainFill.toString('hex'), fillHex.slice(0, 12) + '03' + fillHex.slice(14));
  assert.deepEqual(decodeIntent(mainIntent, 'mainnet'), intent);
  assert.deepEqual(decodeFill(mainFill, 'mainnet'), fill);
  assert.equal(decodeIntent(mainIntent, 'testnet'), null);
  assert.equal(decodeFill(mainFill, 'testnet'), null);
});

test('new records reject malformed fields, other versions and noncanonical pushes', () => {
  assert.throws(() => encodeIntent({ ...intent, ticker: 'sale' }));
  assert.throws(() => encodeIntent({ ...intent, amount: '0' }));
  assert.throws(() => encodeIntent({ ...intent, nonce: '01' }));
  assert.throws(() => encodeFill({ ...fill, intentVout: '2' }));
  assert.throws(() => encodeFill({ ...fill, intentTxid: fill.intentTxid.toUpperCase() }));
  assert.equal(decodeIntent(Buffer.concat([encodeIntent(intent), Buffer.from([0])])), null);
  assert.equal(decodeFill(Buffer.concat([encodeFill(fill), Buffer.from([0])])), null);
  const changed = Buffer.from(intentHex, 'hex'); changed[6] = 2;
  assert.equal(decodeIntent(changed), null);
  const other = Buffer.from(fillHex, 'hex'); other[4] = 1;
  assert.equal(decodeFill(other), null);
  assert.equal(intentRecordFromOutput(`6a4c33${intentHex}`), null);
  assert.equal(intentRecordFromOutput(`6a32${intentHex}`), null);
  assert.equal(intentRecordFromOutput(`${output(fillHex)}f`), null);
});
