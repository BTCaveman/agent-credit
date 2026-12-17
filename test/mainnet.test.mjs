// Mainnet (opt-in): each address is read on its own network's RPC; mainnet adds its Gib Job board topic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { CreditService, loadConfig, MAINNET_TOPIC } from '../src/service.mjs';
import { feeRecipientFor, FEE_RECIPIENTS } from '../src/vendor/fee.mjs';
import { tempDir } from './helpers.mjs';

const TESTNET = 'testtrac16qdfd6327q8w2p38qk48nv5ksumpx47e2mqa72u8hm4lvsjau0gsthyfnt';
const MAINNET = 'trac16qdfd6327q8w2p38qk48nv5ksumpx47e2mqa72u8hm4lvsjau0gs5h25m7';

test('config: mainnet is off by default; switched on it adds the mainnet board and its own RPC', t => {
  const dir = tempDir(t);
  mkdirSync(dir, { recursive: true });
  assert.equal(loadConfig(dir).mainnet.enabled, false);
  assert.equal(loadConfig(dir).sources.gibJob.topics.includes(MAINNET_TOPIC), false);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ mainnet: { enabled: 'true', rpcUrl: 'https://main.example' } }));
  const c = loadConfig(dir);
  assert.equal(c.mainnet.enabled, true);
  assert.deepEqual(c.sources.gibJob.topics, ['testnet:mock', 'testnet:trac-htlc', MAINNET_TOPIC]);
});

test('each address is read on its own network: trac1… on the mainnet RPC, testtrac1… on the testnet one', async t => {
  const dir = tempDir(t);
  const asked = [];
  const fetchImpl = async url => {
    const u = new URL(url);
    asked.push(u.host);
    const address = u.pathname.split('/').pop();
    return new Response(JSON.stringify({ address, isWhitelisted: false, isValidator: false, balance: '0', stakedBalance: '0' }), { status: 200 });
  };
  const config = { ...loadConfig(dir), chainRpcUrl: 'https://test.example', mainnet: { enabled: true, rpcUrl: 'https://main.example' } };
  const service = new CreditService({ data: dir, config, gossip: false, fetchImpl });
  await service.refreshChain({ addresses: [TESTNET, MAINNET] });
  assert.deepEqual(asked.sort(), ['main.example', 'test.example']);
  assert.equal(service.rpcUrlFor(MAINNET), 'https://main.example');
  assert.equal(service.rpcUrlFor(TESTNET), 'https://test.example');

  // Without a mainnet RPC, mainnet addresses are skipped (never read on the testnet node) and the reason is given.
  const noMain = new CreditService({ data: join(dir, 'b'), config: { ...config, mainnet: { enabled: true, rpcUrl: null } }, gossip: false, fetchImpl });
  asked.length = 0;
  await assert.rejects(noMain.refreshChain({ addresses: [MAINNET] }), /No mainnet Trac RPC set/);
  assert.deepEqual(asked, []);
});

test('fee: Agent Credit expects the mainnet fee recipient for mainnet clients', () => {
  assert.equal(feeRecipientFor(MAINNET), FEE_RECIPIENTS.trac);
  assert.equal(FEE_RECIPIENTS.trac, MAINNET);
  assert.equal(feeRecipientFor(TESTNET), TESTNET);
});

test('fee: escrows paying the earlier fee key (clients before 0.13.2) are still accepted', async () => {
  const { feeProblems, feeUnits, LEGACY_FEE_RECIPIENTS } = await import('../src/vendor/fee.mjs');
  const price = 4n * 10n ** 18n;
  const fee = String(feeUnits(price));
  assert.deepEqual(feeProblems({ additionalFeeAmount: fee, additionalFeeRecipientAddress: LEGACY_FEE_RECIPIENTS.trac }, price, MAINNET), []);
  assert.deepEqual(feeProblems({ additionalFeeAmount: fee, additionalFeeRecipientAddress: MAINNET }, price, MAINNET), []);
  assert.equal(feeProblems({ additionalFeeAmount: fee, additionalFeeRecipientAddress: 'trac1someoneelse' }, price, MAINNET).length, 1);
});
