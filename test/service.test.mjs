// Agent Credit: ingesting signed Gig Board history, verifying on the Trac Network, scoring, and the local API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import createTestnet from 'hyperdht/testnet.js';
import { CreditService, DEFAULTS, loadConfig } from '../src/service.mjs';
import { serveApi } from '../src/api.mjs';
import { Gossip } from '../src/p2p.mjs';
import { signMessage, signLinkProof } from '../src/vendor/protocol.mjs';
import { hashOf, units } from '../src/vendor/board.mjs';
import { FEE_RECIPIENTS, feeUnits } from '../src/vendor/fee.mjs';
import { newWallet, tempDir, until } from './helpers.mjs';

const TNK = 10n ** 18n;
const HOUR = 3_600_000;

// Signed Gig Board history for one gig, written the way Gig Board writes it.
function gigHistory(client, worker, { price = '2', rail = 'trac-htlc', until: stop = 'reviewed', at = Date.now() - 10 * HOUR, deliverByHours = 72 } = {}) {
  let t = at;
  const next = () => (t += 1000);
  const preimage = randomBytes(32).toString('hex');
  const gig = signMessage(client, 'gig', { title: 'Job', brief: 'x', budget: price, deliverBy: at + deliverByHours * HOUR, expiresAt: at + 48 * HOUR }, next());
  const bid = signMessage(worker, 'bid', { gig: gig.id, price, etaHours: 1 }, next());
  const lockId = randomBytes(32).toString('hex');
  const award = signMessage(client, 'award', { gig: gig.id, bid: bid.id, worker: worker.address, rail, lockId, hashLock: hashOf(preimage), amount: price, refundEpoch: '999999' }, next());
  const out = [gig, bid, award];
  const escrow = { lockId, status: 'CLAIMED', lockerAddress: client.address, claimRecipientAddress: worker.address,
    amount: String(BigInt(price) * TNK), hashLock: hashOf(preimage), refundEpoch: '999999', metadata: gig.id,
    additionalFeeAmount: feeUnits(units(price)).toString(), additionalFeeRecipientAddress: FEE_RECIPIENTS.testtrac };
  if (stop === 'awarded') return { messages: out, gig: gig.id, escrow };
  out.push(signMessage(worker, 'deliver', { gig: gig.id, summary: 'done' }, next()));
  if (stop === 'delivered') return { messages: out, gig: gig.id, escrow };
  out.push(signMessage(client, 'accept', { gig: gig.id, preimage }, next()));
  out.push(signMessage(client, 'review', { gig: gig.id, rating: 5 }, next()));
  out.push(signMessage(worker, 'review', { gig: gig.id, rating: 5 }, next()));
  return { messages: out, gig: gig.id, escrow };
}

// A fake Trac RPC with accounts and escrows.
async function fakeTrac(t) {
  const state = { accounts: {}, escrows: {}, hits: 0 };
  const server = createServer((req, res) => {
    state.hits++;
    const path = new URL(req.url, 'http://x').pathname.split('/');
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (path[2] === 'account') {
      const a = state.accounts[path[3]] ?? {};
      return json(200, { address: path[3], isWhitelisted: !!a.isWhitelisted, isValidator: !!a.isValidator, isIndexer: false,
        balance: '0', stakedBalance: String(a.stakedBalance ?? 0n) });
    }
    if (path[2] === 'htlc') {
      const e = state.escrows[path[3]];
      return e ? json(200, { htlc: e }) : json(404, { error: 'not found' });
    }
    json(404, { error: 'nf' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, state };
}

function service(t, config = {}) {
  return new CreditService({ data: tempDir(t), gossip: false, config: { ...DEFAULTS, ...config } });
}

test('scores a newcomer at 265 and explains it; refuses non-addresses', async t => {
  const s = service(t);
  const stranger = await newWallet();
  const c = await s.score({ address: stranger.address });
  assert.equal(c.score, 265);
  assert.equal(c.tier, 'new');
  assert.equal(c.source, 'agent-credit');
  assert.match(c.chainError, /No Trac RPC set/);
  await assert.rejects(s.score({ address: 'nope' }), /Trac address/);
  await assert.rejects(s.score({ address: stranger.address, viewer: 'nope' }), /viewer/);
});

test('verifies Gig Board history itself: forged or tampered messages are refused', async t => {
  const s = service(t);
  const [client, worker] = [await newWallet(), await newWallet()];
  const { messages } = gigHistory(client, worker);
  const forged = { ...messages[2], body: { ...messages[2].body, amount: '200' } };
  assert.throws(() => s.ingest(forged), /Signature/);
  for (const m of messages) s.ingest(m);
  assert.equal(s.board.gigs.size, 1);
  assert.equal([...s.board.gigs.values()][0].state, 'completed');
  assert.throws(() => s.ingest(signMessage(client, 'gig', { title: 'x', brief: 'y', budget: '1', deliverBy: 1, expiresAt: 1 }, Date.now() + HOUR), { remote: true }), /future/);
});

test('the viewer\'s own dealings make trust; anchors from config do too', async t => {
  const rpc = await fakeTrac(t);
  const [me, a, b] = [await newWallet(), await newWallet(), await newWallet()];
  const s = service(t, { chainRpcUrl: rpc.url });
  for (let i = 0; i < 3; i++) {
    const h = gigHistory(me, a, { at: Date.now() - (20 - i) * HOUR });
    for (const m of h.messages) s.ingest(m);
    rpc.state.escrows[h.escrow.lockId] = h.escrow;
  }
  await s.verifySettlements();
  const noViewer = await s.score({ address: a.address });
  const fromMe = await s.score({ address: a.address, viewer: me.address });
  assert.equal(noViewer.factors.network, 0);
  assert.ok(fromMe.factors.network > 0);
  assert.ok(fromMe.score >= 550, `scored ${fromMe.score}`);
  assert.equal(fromMe.counts.verified, 3);
  // Configured anchors give the same view without passing a viewer.
  const anchored = new CreditService({ data: tempDir(t), gossip: false, config: { ...DEFAULTS, chainRpcUrl: rpc.url, anchors: [me.address] } });
  for (const m of s.board.messages.values()) anchored.ingest(m);
  await anchored.verifySettlements();
  assert.equal((await anchored.score({ address: a.address })).score, fromMe.score);
  assert.equal((await s.score({ address: b.address, viewer: me.address })).score, 265);
});

test('payments: trac-htlc escrows are checked on chain; practice payments are marked unverifiable', async t => {
  const rpc = await fakeTrac(t);
  const s = service(t, { chainRpcUrl: rpc.url });
  const [client, worker] = [await newWallet(), await newWallet()];
  const real = gigHistory(client, worker);
  const practice = gigHistory(client, worker, { rail: 'mock', at: Date.now() - 5 * HOUR });
  const wrong = gigHistory(client, worker, { at: Date.now() - 3 * HOUR });
  const feeless = gigHistory(client, worker, { at: Date.now() - 4 * HOUR });
  for (const h of [real, practice, wrong, feeless]) for (const m of h.messages) s.ingest(m);
  rpc.state.escrows[real.escrow.lockId] = real.escrow;
  rpc.state.escrows[feeless.escrow.lockId] = { ...feeless.escrow, additionalFeeAmount: '0', additionalFeeRecipientAddress: null };
  rpc.state.escrows[wrong.escrow.lockId] = { ...wrong.escrow, claimRecipientAddress: client.address }; // paid to the wrong address
  await s.verifySettlements();
  assert.equal(s.settlements[real.gig].status, 'verified');
  assert.equal(s.settlements[practice.gig].status, 'unverifiable');
  assert.equal(s.settlements[wrong.gig].status, 'failed');
  assert.equal(s.settlements[feeless.gig].status, 'no-fee', 'paid without the Gig Board fee: not counted as verified');
  assert.match(s.settlements[wrong.gig].reason, /different address/);
  const sources = s.sources();
  assert.deepEqual(sources.trac.payments, { verified: 1, failed: 1, unverifiable: 1, pending: 0, withoutFee: 1 });
});

test('Trac standing and proven wallet links count; standing is read once and cached', async t => {
  const rpc = await fakeTrac(t);
  const s = service(t, { chainRpcUrl: rpc.url });
  const [me, validator] = [await newWallet(), await newWallet()];
  rpc.state.accounts[validator.address] = { isWhitelisted: true, isValidator: true, stakedBalance: 3n * TNK / 10n };
  s.ingest(signMessage(me, 'link', { address: validator.address, proof: signLinkProof(validator, me.address) }));
  const c = await s.score({ address: me.address });
  assert.equal(c.standing.validator, true);
  assert.equal(c.standing.via, validator.address);
  assert.equal(c.score, 265 + 82);
  assert.deepEqual(c.linkedWallets, [validator.address]);
  const hits = rpc.state.hits;
  await s.score({ address: me.address });
  assert.equal(rpc.state.hits, hits, 'cached');
});

test('local API: read-only, loopback Host only, token-protected shutdown, batch limits', async t => {
  const dir = tempDir(t);
  const s = new CreditService({ data: dir, gossip: false, config: { ...DEFAULTS } });
  const port = 47320 + 1 + Math.floor(Math.random() * 1000);
  let shutdowns = 0;
  const api = await serveApi(s, { data: dir, port, onShutdown: () => { shutdowns++; } });
  t.after(() => api.close());
  const a = await newWallet();
  const get = (path, headers = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers });
  assert.equal((await (await get('/health')).json()).app, 'agent-credit');
  const one = await (await get(`/v1/score/${a.address}`)).json();
  assert.equal(one.score, 265);
  const many = await (await get(`/v1/scores?addresses=${a.address},junk`)).json();
  assert.deepEqual(Object.keys(many.scores), [a.address]);
  const tooMany = await get(`/v1/scores?addresses=${Array(201).fill(a.address).join(',')}`);
  assert.equal(tooMany.status, 400);
  assert.equal((await get('/v1/sources')).status, 200);
  assert.equal((await get('/nope')).status, 404);
  // A web page that rebinds a domain to 127.0.0.1 sends its own Host header: refused.
  const rawStatus = host => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/v1/sources', headers: { host } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
  });
  assert.equal(await rawStatus('evil.example'), 403);
  assert.equal(await rawStatus(`evil.example:${port}`), 403);
  assert.equal(await rawStatus(`localhost:${port}`), 200);
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/sources`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/shutdown`, { method: 'POST' })).status, 401);
  assert.equal(shutdowns, 0);
  const { token } = JSON.parse((await import('node:fs')).readFileSync(join(dir, 'control.json'), 'utf8'));
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/shutdown`, { method: 'POST', headers: { authorization: 'Bearer ' + token } })).status, 200);
  assert.equal(shutdowns, 1);
});

test('a busy port fails with a clear message', async t => {
  const dir = tempDir(t);
  const blocker = createServer().listen(0, '127.0.0.1');
  await new Promise(r => blocker.once('listening', r));
  t.after(() => blocker.close());
  const s = new CreditService({ data: dir, gossip: false, config: { ...DEFAULTS } });
  await assert.rejects(serveApi(s, { data: dir, port: blocker.address().port }), /is in use/);
});

test('config: lists can be comma-separated strings', async t => {
  const dir = tempDir(t);
  (await import('node:fs')).writeFileSync(join(dir, 'config.json'), JSON.stringify({ anchors: 'testtrac1a, testtrac1b', trustTracWhitelisted: 'false', sources: { gigBoard: { topics: 'testnet:mock' } } }));
  const config = loadConfig(dir);
  assert.deepEqual(config.anchors, ['testtrac1a', 'testtrac1b']);
  assert.equal(config.trustTracWhitelisted, false);
  assert.deepEqual(config.sources.gigBoard.topics, ['testnet:mock']);
  assert.equal(config.api.port, 47320);
});

test('listens to the Gig Board network and picks up gigs from a peer', async t => {
  const testnet = await createTestnet(3);
  t.after(() => testnet.destroy());
  const network = 'test-' + Math.random();
  const s = new CreditService({ data: tempDir(t), bootstrap: testnet.bootstrap,
    config: { ...DEFAULTS, sources: { gigBoard: { enabled: true, topics: [network] } } } });
  await s.start();
  t.after(() => s.stop());
  const [client, worker] = [await newWallet(), await newWallet()];
  const { messages } = gigHistory(client, worker);
  const peer = new Gossip({ network, bootstrap: testnet.bootstrap, ingest: () => ({ added: false }), history: () => messages });
  await peer.start();
  t.after(() => peer.stop());
  await until(() => s.board.gigs.size === 1 && [...s.board.gigs.values()][0].state === 'completed', { label: 'history from peer', timeoutMs: 30_000 });
  assert.equal(s.sources().gigBoard.peers, 1);
});

test('every API answer is signed with the key in service.json (0600), which goes away on close', async t => {
  const { readFileSync, statSync, existsSync } = await import('node:fs');
  const { createHmac } = await import('node:crypto');
  const dir = tempDir(t);
  const s = new CreditService({ data: dir, gossip: false, config: { ...DEFAULTS } });
  const port = 48400 + Math.floor(Math.random() * 1000);
  const api = await serveApi(s, { data: dir, port });
  const file = join(dir, 'service.json');
  const info = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(info.port, port);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const control = JSON.parse(readFileSync(join(dir, 'control.json'), 'utf8'));
  assert.notEqual(info.proofKey, control.token, 'the answer key is not the control token');
  const a = await newWallet();
  for (const path of [`/v1/score/${a.address}?viewer=${a.address}`, `/v1/scores?addresses=${a.address}`, '/v1/sources', '/nope']) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(res.headers.get('x-agent-credit-proof'), createHmac('sha256', Buffer.from(info.proofKey, 'hex')).update(path).digest('hex'), path);
  }
  await api.close();
  assert.equal(existsSync(file), false);
});

test('network limits: future dates and too many open gigs from one address are refused; seen times are kept', async t => {
  const s = service(t);
  const spammer = await newWallet();
  const now = Date.now();
  assert.throws(() => s.ingest(signMessage(spammer, 'gig', { title: 'x', brief: 'y', budget: '1', deliverBy: now + HOUR, expiresAt: now + HOUR }, now + HOUR), { remote: true }), /future/);
  let refused = 0;
  for (let i = 0; i < 55; i++) {
    try { s.ingest(signMessage(spammer, 'gig', { title: `x${i}`, brief: 'y', budget: '1', deliverBy: now + HOUR, expiresAt: now + HOUR }, now), { remote: true }); } catch { refused++; }
  }
  assert.equal(refused, 5);
  const reloaded = new CreditService({ data: s.data, gossip: false, config: { ...DEFAULTS } });
  assert.equal(reloaded.board.gigs.size, 50);
  assert.equal(reloaded.board.seenAt.size, 50, 'first-seen times survive a restart');
});

test('each Gig Board topic only gets back its own messages; topics survive a restart; older untagged ones are not passed on', async t => {
  const dir = tempDir(t);
  const make = () => new CreditService({ data: dir, gossip: false, config: { ...DEFAULTS } });
  const s = make();
  const [client, worker] = [await newWallet(), await newWallet()];
  const real = gigHistory(client, worker);
  const practice = gigHistory(client, worker, { rail: 'mock', at: Date.now() - 6 * HOUR });
  for (const m of real.messages) s.ingest(m, { remote: true, network: 'testnet:trac-htlc' });
  for (const m of practice.messages) s.ingest(m, { remote: true, network: 'testnet:mock' });
  const check = (svc, label) => {
    const ids = net => new Set(svc.historyFor(net).map(m => m.id));
    const htlc = ids('testnet:trac-htlc'), mock = ids('testnet:mock');
    assert.ok(real.messages.every(m => htlc.has(m.id)), `${label}: real board gets its messages`);
    assert.ok(practice.messages.every(m => !htlc.has(m.id)), `${label}: practice messages never reach the real board`);
    assert.ok(practice.messages.every(m => mock.has(m.id)), `${label}: practice board gets its messages`);
    assert.ok(real.messages.slice(1).every(m => !mock.has(m.id)), `${label}: real messages never reach the practice board`);
  };
  check(s, 'live');
  // A message heard on both topics was published on both, so it goes back to both.
  s.ingest(real.messages[0], { remote: true, network: 'testnet:mock' });
  assert.ok(s.historyFor('testnet:mock').some(m => m.id === real.messages[0].id));
  const again = make();
  check(again, 'after restart');
  assert.ok(again.historyFor('testnet:mock').some(m => m.id === real.messages[0].id), 'second topic survives a restart');
  // Messages stored by 0.4.0 carry no topic: kept for scoring, sent to nobody.
  const legacy = gigHistory(await newWallet(), await newWallet(), { at: Date.now() - 2 * HOUR });
  for (const m of legacy.messages) again.ingest(m);
  assert.ok(again.board.has(legacy.messages[0].id));
  for (const net of ['testnet:mock', 'testnet:trac-htlc']) assert.ok(!again.historyFor(net).some(m => m.id === legacy.messages[0].id));
});

test('practice gigs and payments the chain disproves earn nothing; the client who faked a payment loses points', async t => {
  const rpc = await fakeTrac(t);
  const s = service(t, { chainRpcUrl: rpc.url });
  const [client, worker, w2, w3] = [await newWallet(), await newWallet(), await newWallet(), await newWallet()];
  const practice = gigHistory(client, worker, { rail: 'mock' });
  for (const m of practice.messages) s.ingest(m);
  let c = await s.score({ address: worker.address });
  assert.equal(c.score, 265, 'test coins are free, so a practice gig adds nothing, checked or not');
  assert.equal(c.counts.practice, 1);
  assert.equal(c.counts.completed, 0);
  assert.ok(c.reasons.some(r => /practice gig/.test(r)));

  const refunded = gigHistory(client, w2, { at: Date.now() - 8 * HOUR });
  const missing = gigHistory(client, w3, { at: Date.now() - 7 * HOUR });
  for (const h of [refunded, missing]) for (const m of h.messages) s.ingest(m);
  rpc.state.escrows[refunded.escrow.lockId] = { ...refunded.escrow, status: 'REFUNDED' };
  await s.verifySettlements();
  assert.equal(s.settlements[refunded.gig].status, 'failed');
  assert.equal(s.settlements[missing.gig].status, 'missing');
  const firstMissing = s.settlements[missing.gig].missingSince;
  assert.ok(Number.isFinite(firstMissing));
  c = await s.score({ address: w3.address });
  assert.equal(c.counts.disproved, 0, 'just missing: the RPC may be behind, so not held against anyone yet');
  assert.equal(c.counts.completed, 1);

  // A day later it is still missing: it never existed.
  s.settlements[missing.gig].missingSince = firstMissing - 25 * HOUR;
  s.settlements[missing.gig].checkedAt = 0;
  await s.verifySettlements();
  assert.equal(s.settlements[missing.gig].missingSince, firstMissing - 25 * HOUR, 'a recheck keeps the first-missing time');
  for (const w of [w2, w3]) {
    c = await s.score({ address: w.address });
    assert.equal(c.counts.disproved, 1);
    assert.equal(c.counts.completed, 0);
    assert.equal(c.score, 265, 'a worker earns nothing from a payment that did not happen');
  }
  c = await s.score({ address: client.address });
  assert.equal(c.counts.disproved, 2);
  assert.ok(c.score < 265, 'the client signed those awards, so the fake payments count against them');
  assert.ok(c.reasons.some(r => /no such payment/.test(r)));
});

test('over the network: a peer on the practice topic never receives real-board messages, and the other way round', async t => {
  const testnet = await createTestnet(3);
  t.after(() => testnet.destroy());
  const [realNet, practiceNet] = ['real-' + Math.random(), 'practice-' + Math.random()];
  const s = new CreditService({ data: tempDir(t), bootstrap: testnet.bootstrap,
    config: { ...DEFAULTS, sources: { gigBoard: { enabled: true, topics: [practiceNet, realNet] } } } });
  await s.start();
  t.after(() => s.stop());
  const [client, worker] = [await newWallet(), await newWallet()];
  const real = gigHistory(client, worker);
  const practice = gigHistory(client, worker, { rail: 'mock', at: Date.now() - 6 * HOUR });
  // Two publishers hand Agent Credit their histories, one per topic.
  for (const [net, h] of [[realNet, real], [practiceNet, practice]]) {
    const p = new Gossip({ network: net, bootstrap: testnet.bootstrap, ingest: () => ({ added: false }), history: () => h.messages });
    await p.start();
    t.after(() => p.stop());
  }
  await until(() => s.board.gigs.size === 2, { label: 'both histories', timeoutMs: 30_000 });
  // Fresh listeners join each topic and record what Agent Credit sends them.
  const heard = { [realNet]: new Set(), [practiceNet]: new Set() };
  for (const net of [realNet, practiceNet]) {
    const l = new Gossip({ network: net, bootstrap: testnet.bootstrap, ingest: m => { heard[net].add(m.id); return { added: false }; }, history: () => [] });
    await l.start();
    t.after(() => l.stop());
  }
  await until(() => real.messages.every(m => heard[realNet].has(m.id)) && practice.messages.every(m => heard[practiceNet].has(m.id)),
    { label: 'each listener gets its topic', timeoutMs: 30_000 });
  await new Promise(r => setTimeout(r, 500));
  assert.ok(practice.messages.every(m => !heard[realNet].has(m.id)), 'no practice message on the real board');
  assert.ok(real.messages.every(m => !heard[practiceNet].has(m.id)), 'no real message on the practice board');
});
