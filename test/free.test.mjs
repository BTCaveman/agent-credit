// Free Gib Job gigs (budget 0, from gib-job 0.11): accepted, scored a little, never "practice" and never checked on chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/vendor/board.mjs';
import { signMessage, FREE_RAIL } from '../src/vendor/protocol.mjs';
import { CreditModel } from '../src/credit.mjs';
import { newWallet } from './helpers.mjs';

test('a completed free gig counts as free work: a little weight, no volume', async () => {
  const client = await newWallet();
  const worker = await newWallet();
  const at = Date.now();
  const board = new Board();
  const gig = signMessage(client, 'gig', { title: 'Free', brief: 'x', budget: '0', deliverBy: at + 3_600_000, expiresAt: at + 3_600_000 }, at);
  const bid = signMessage(worker, 'bid', { gig: gig.id, price: '0', etaHours: 1 }, at + 1);
  for (const m of [gig, bid,
    signMessage(client, 'award', { gig: gig.id, bid: bid.id, worker: worker.address, rail: FREE_RAIL }, at + 2),
    signMessage(worker, 'deliver', { gig: gig.id, summary: 'done' }, at + 3),
    signMessage(client, 'accept', { gig: gig.id }, at + 4)]) board.add(m);
  assert.equal(board.gigs.get(gig.id).state, 'completed');
  // Agent Credit treats anything not on trac-htlc as practice; a free gig must not fall into that.
  const model = new CreditModel(board, { anchors: [client.address], payment: () => 'practice' });
  const s = model.score(worker.address);
  assert.equal(s.counts.free, 1);
  assert.equal(s.counts.practice, 0);
  assert.equal(s.factors.volume, 0);
});
