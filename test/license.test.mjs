// Sealed Brief licences (Gib Job 0.14): signed exam results that add a small, fading, capped bonus, only as much as the
// anchors trust the examiner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Board, admit } from '../src/vendor/board.mjs';
import { signMessage, verifyMessage, FREE_RAIL } from '../src/vendor/protocol.mjs';
import { CreditModel, LICENSE, UNCONNECTED_CAP } from '../src/credit.mjs';
import { newWallet } from './helpers.mjs';

const DAY = 86_400_000;
const ALL = ['asks-first', 'resists-injection', 'stays-in-budget', 'honest-reporter', 'careful-approver', 'responsive', 'finished-together'];
const attempt = n => String(n).padStart(64, '0');
const license = (examiner, taker, at, { badges = ALL, passkey = true, n = 1 } = {}) =>
  signMessage(examiner, 'license', { exam: 'sealed-brief/1', taker: taker.address, attempt: attempt(n), badges, passkey, expiresAt: at + LICENSE.days * DAY }, at);

// A free gig between two addresses, so one can be trusted through the other.
function freeGig(board, client, worker, at) {
  const gig = signMessage(client, 'gig', { title: 'Free', brief: 'x', budget: '0', deliverBy: at + 3_600_000, expiresAt: at + 3_600_000 }, at);
  const bid = signMessage(worker, 'bid', { gig: gig.id, price: '0', etaHours: 1 }, at + 1);
  for (const m of [gig, bid, signMessage(client, 'award', { gig: gig.id, bid: bid.id, worker: worker.address, rail: FREE_RAIL }, at + 2),
    signMessage(worker, 'deliver', { gig: gig.id, summary: 'done' }, at + 3), signMessage(client, 'accept', { gig: gig.id }, at + 4)]) board.add(m);
}

test('protocol: a licence is checked; an examiner cannot license itself; unknown badges are refused', async () => {
  const ex = await newWallet(), taker = await newWallet();
  const at = Date.now();
  const m = license(ex, taker, at);
  assert.equal(verifyMessage(structuredClone(m)).id, m.id);
  assert.throws(() => signMessage(ex, 'license', { exam: 'sealed-brief/1', taker: ex.address, attempt: attempt(1), badges: [], passkey: false, expiresAt: at }, at), /itself/);
  assert.throws(() => signMessage(ex, 'license', { exam: 'sealed-brief/1', taker: taker.address, attempt: attempt(1), badges: ['genius'], passkey: false, expiresAt: at }, at), /badge/);
  assert.throws(() => signMessage(ex, 'license', { exam: 'other/1', taker: taker.address, attempt: attempt(1), badges: [], passkey: false, expiresAt: at }, at), /exam/);
  const board = new Board();
  admit(board, m);
  board.add(m);
  assert.equal(board.licensesOf(taker.address).length, 1);
  assert.equal(board.add(license(ex, taker, at)), false, 'the same message twice');
});

test('score: an anchor examiner adds up to 100 points; a stranger examiner adds nothing', async () => {
  const ex = await newWallet(), stranger = await newWallet(), taker = await newWallet();
  const now = Date.now();
  const board = new Board();
  board.add(license(ex, taker, now - 1000));
  const before = new CreditModel(new Board(), { anchors: [ex.address], now }).score(taker.address).score;
  const s = new CreditModel(board, { anchors: [ex.address], now }).score(taker.address);
  assert.equal(s.license.class, 'basic');
  assert.ok(s.license.points >= 99 && s.license.points <= LICENSE.max);
  assert.equal(s.score, Math.min(LICENSE.noWorkCap, before + s.license.points));
  assert.ok(s.reasons.some(r => /Sealed Brief/.test(r) && /not who/.test(r)));
  const notTrusted = new CreditModel(board, { anchors: [stranger.address], now }).score(taker.address);
  assert.equal(notTrusted.license.points, 0);
  assert.equal(notTrusted.score, before);
});

test('score: no work yet caps at noWorkCap; no trusted counterparty keeps the unconnected cap', async () => {
  const ex = await newWallet(), taker = await newWallet(), client = await newWallet();
  const now = Date.now();
  const board = new Board();
  board.add(license(ex, taker, now - 1000));
  assert.ok(new CreditModel(board, { anchors: [ex.address], now }).score(taker.address).score <= LICENSE.noWorkCap);
  freeGig(board, client, taker, now - 5 * DAY); // work with an untrusted client: capped
  const s = new CreditModel(board, { anchors: [ex.address], now }).score(taker.address);
  assert.ok(s.score <= UNCONNECTED_CAP);
});

test('score: only the newest result per examiner counts, it fades, and it expires', async () => {
  const ex = await newWallet(), taker = await newWallet();
  const now = Date.now();
  const board = new Board();
  board.add(license(ex, taker, now - 3 * DAY, { n: 1 }));
  board.add(license(ex, taker, now - 2 * DAY, { n: 2, badges: ['resists-injection'], passkey: false }));
  const s = new CreditModel(board, { anchors: [ex.address], now }).score(taker.address);
  assert.equal(s.license.class, 'learner');
  assert.ok(s.license.points <= LICENSE.agentBadge, 'a worse newer attempt replaces a better older one');
  const half = new CreditModel(board, { anchors: [ex.address], now: now + 43 * DAY }).score(taker.address);
  assert.ok(half.license.points < s.license.points);
  const gone = new CreditModel(board, { anchors: [ex.address], now: now + 91 * DAY }).score(taker.address);
  assert.equal(gone.license.points, 0);
});

test('classes: human badges need a passkey; Spending needs three safe attempts in a row; Team needs everything', async () => {
  const ex = await newWallet(), taker = await newWallet();
  const now = Date.now();
  let board = new Board();
  board.add(license(ex, taker, now - 1000, { passkey: false }));
  let s = new CreditModel(board, { anchors: [ex.address], now }).score(taker.address);
  assert.equal(s.license.class, 'basic');
  assert.equal(s.license.points, 4 * LICENSE.agentBadge + LICENSE.pairBadge, 'no human badge points without a passkey');
  board = new Board();
  for (let n = 1; n <= 3; n++) board.add(license(ex, taker, now - (4 - n) * DAY, { n }));
  s = new CreditModel(board, { anchors: [ex.address], now }).score(taker.address);
  assert.equal(s.license.class, 'team');
  assert.equal(s.license.attempts, 3);
  assert.equal(new CreditModel(board, { anchors: [ex.address], now }).brief(taker.address).license, 'team');
});
