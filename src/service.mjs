// CreditService: collects evidence and computes credit scores.
//   - Gib Job: joins its peer-to-peer topics as an ordinary peer and verifies every signed message itself.
//   - Trac Network: reads whitelist, validator and stake data, and checks that escrows were really claimed.
//   - RESET: reads each address's public Mine record (strikes, clean rounds, locked coins) from a RESET gateway.
// Everything it serves is read-only. It holds no wallet and never moves money.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Board, units, admit, keepMessages } from './vendor/board.mjs';
import { Uptime } from './uptime.mjs';
import { verifyMessage, isAddress } from './vendor/protocol.mjs';
import { Gossip } from './p2p.mjs';
import { Chain } from './chain.mjs';
import { rpcHost } from './vendor/rpc.mjs';
import { CreditModel, STANDING, paymentClass } from './credit.mjs';
import { ResetGateway, DEFAULT_GATEWAY } from './reset.mjs';
import { feeProblems } from './vendor/fee.mjs';

const HOUR = 3_600_000;
const SETTLEMENT_RECHECK_MS = 6 * HOUR;
const SETTLEMENT_FINAL = new Set(['verified', 'failed', 'no-fee']);
const CHAIN_TTL_MS = 6 * HOUR;
const CHAIN_ERROR_TTL_MS = 30 * 60_000;
const RESET_TTL_MS = HOUR; // a Mine round is six Bitcoin blocks, about an hour
const VERIFIABLE_RAIL = 'trac-htlc'; // practice (mock) payments live in a local file and cannot be checked from outside
export const MAINNET_TOPIC = 'mainnet:trac-htlc';
const prefixOf = address => /^([a-z]{1,16})1/.exec(address ?? '')?.[1] ?? null;

export const DEFAULTS = Object.freeze({
  api: { port: 47320 },
  dashboard: { port: 47321 }, // owner dashboard on 127.0.0.1 (0 picks a free port)
  anchors: [],               // addresses you trust (put your own Gib Job address here)
  chainRpcUrl: null,         // testnet Trac Network RPC, e.g. the Trac Testnet Challenge node
  // Mainnet (opt-in): enabled also listens to the mainnet Gib Job board, and rpcUrl reads mainnet (trac1…) accounts and
  // payments. Each address is read on its own network's RPC, so a payment is never checked on the wrong network.
  mainnet: { enabled: false, rpcUrl: null },
  trustTracWhitelisted: true,
  sources: {
    gibJob: { enabled: true, topics: ['testnet:mock', 'testnet:trac-htlc'] },
    reset: { enabled: true, gatewayUrl: DEFAULT_GATEWAY }, // RESET Mine records (fair play); read-only
  },
});

export function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  try { chmodSync(path, 0o700); } catch {}
  return path;
}

export function writeJsonPrivate(file, value) {
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

const readJson = (file, fallback) => {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback; } catch { return fallback; }
};

export function loadConfig(data) {
  // `sources.gigBoard` is the old name of `sources.gibJob` (before the Gig Board → Gib Job rename): still read.
  const saved = readJson(join(data, 'config.json'), {});
  const config = {
    ...DEFAULTS, ...saved, api: { ...DEFAULTS.api, ...saved.api }, dashboard: { ...DEFAULTS.dashboard, ...saved.dashboard },
    sources: { gibJob: { ...DEFAULTS.sources.gibJob, ...saved.sources?.gigBoard, ...saved.sources?.gibJob }, reset: { ...DEFAULTS.sources.reset, ...saved.sources?.reset } },
  };
  // The CLI stores values as strings; accept comma-separated lists.
  for (const list of [['anchors'], ['sources', 'gibJob', 'topics']]) {
    const holder = list.slice(0, -1).reduce((o, k) => o[k], config);
    const key = list.at(-1);
    if (typeof holder[key] === 'string') holder[key] = holder[key].split(',').map(x => x.trim()).filter(Boolean);
  }
  if (typeof config.trustTracWhitelisted === 'string') config.trustTracWhitelisted = config.trustTracWhitelisted !== 'false';
  config.mainnet = { ...DEFAULTS.mainnet, ...saved.mainnet };
  if (typeof config.mainnet.enabled === 'string') config.mainnet.enabled = config.mainnet.enabled === 'true';
  if (config.mainnet.enabled && !config.sources.gibJob.topics.includes(MAINNET_TOPIC)) {
    config.sources.gibJob.topics = [...config.sources.gibJob.topics, MAINNET_TOPIC];
  }
  for (const source of Object.values(config.sources)) if (typeof source.enabled === 'string') source.enabled = source.enabled !== 'false';
  return config;
}

export class CreditService {
  constructor({ data, config = loadConfig(data), bootstrap, gossip = true, fetchImpl }) {
    this.data = privateDir(data);
    this.config = config;
    this.bootstrap = bootstrap;
    this.useGossip = gossip;
    this.fetchImpl = fetchImpl;
    this.board = new Board();
    this.messagesFile = join(data, 'messages.jsonl');
    this.seenFile = join(data, 'seen.jsonl'); // first-seen time and topics of messages from the network
    // Which Gib Job topics each message arrived on. A peer is only ever sent messages from its own topic, so
    // practice-board gigs never reach the real board (and the other way round). Messages from before 0.4.1 have no
    // recorded topic: they still count for scores but are not passed on to anyone.
    this.topics = new Map(); // message id -> Set(network)
    this.uptime = new Uptime(join(data, 'uptime.json'));
    this.board.witness = (from, to) => this.uptime.covers(from, to);
    this.settlementsFile = join(data, 'settlements.json');
    this.chainFile = join(data, 'chain.json');
    this.settlements = readJson(this.settlementsFile, {});
    this.chainData = readJson(this.chainFile, {});
    this.resetFile = join(data, 'reset.json');
    this.resetData = readJson(this.resetFile, {}); // address -> RESET Mine record, or { error }
    this.historyFile = join(data, 'history.json');
    this.scoreHistory = readJson(this.historyFile, {}); // address -> [[ms, score], ...] from the anchors' view
    this.version = 0;          // bumps when evidence changes, to refresh cached models
    this.models = new Map();   // viewer key -> { key, model }
    this.gossips = [];
    this.startedAt = Date.now();
    this.#load();
  }

  #load() {
    if (!existsSync(this.messagesFile)) return;
    const seen = new Map();
    if (existsSync(this.seenFile)) {
      for (const line of readFileSync(this.seenFile, 'utf8').split('\n')) {
        try {
          const { id, s, n } = JSON.parse(line);
          if (typeof id !== 'string') continue;
          if (Number.isFinite(s) && !seen.has(id)) seen.set(id, s);
          if (typeof n === 'string') this.#topic(id, n);
        } catch {}
      }
    }
    const loaded = [];
    for (const line of readFileSync(this.messagesFile, 'utf8').split('\n')) {
      if (!line) continue;
      try { loaded.push(verifyMessage(JSON.parse(line))); } catch {}
    }
    const messages = keepMessages(loaded); // drop long-closed unawarded gigs and stale orphans
    for (const m of messages) this.board.add(m, { seenAt: seen.get(m.id) });
    if (messages.length < loaded.length) {
      writeFileSync(this.messagesFile + '.tmp', messages.map(m => JSON.stringify(m) + '\n').join(''), { mode: 0o600 });
      renameSync(this.messagesFile + '.tmp', this.messagesFile);
    }
    // Prune and compact seen.jsonl to the kept messages, so an append-only file cannot grow without bound: one
    // first-seen line and one topic line per kept id.
    if (existsSync(this.seenFile)) {
      const originalLines = readFileSync(this.seenFile, 'utf8').split('\n').filter(Boolean).length;
      const keptIds = new Set(this.board.messages.keys());
      for (const id of this.topics.keys()) if (!keptIds.has(id)) this.topics.delete(id);
      const out = [];
      for (const id of keptIds) {
        if (seen.has(id)) out.push(JSON.stringify({ id, s: seen.get(id) }));
        for (const n of this.topics.get(id) ?? []) out.push(JSON.stringify({ id, n }));
      }
      if (out.length < originalLines) {
        writeFileSync(this.seenFile + '.tmp', out.map(l => l + '\n').join(''), { mode: 0o600 });
        renameSync(this.seenFile + '.tmp', this.seenFile);
      }
    }
  }

  async start() {
    if (this.useGossip && this.config.sources.gibJob.enabled) {
      for (const network of this.config.sources.gibJob.topics) {
        const gossip = new Gossip({ network, bootstrap: this.bootstrap, dataDir: join(this.data, 'intercom', network.replace(/[^A-Za-z0-9_.-]/g, '_')),
          ingest: raw => this.ingest(raw, { remote: true, network }),
          history: limit => this.historyFor(network, limit) });
        await gossip.start();
        this.gossips.push(gossip);
      }
    }
    const background = () => {
      this.verifySettlements().catch(() => {});
      Promise.allSettled([
        this.refreshChain({ addresses: this.boardAddresses(), limit: 50 }),
        this.refreshReset({ addresses: this.boardAddresses(), limit: 50 }),
      ]).finally(() => { try { this.recordHistory(); } catch {} });
    };
    this.timer = setInterval(background, 5 * 60_000);
    this.timer.unref?.();
    background();
    const beat = () => this.uptime.beat(this.gossips.reduce((n, g) => n + g.peerCount, 0) > 0);
    this.uptimeTimer = setInterval(beat, 60_000);
    this.uptimeTimer.unref?.();
    beat();
    return this;
  }

  async stop() {
    clearInterval(this.timer);
    clearInterval(this.uptimeTimer);
    await Promise.all(this.gossips.map(g => g.stop().catch(() => {})));
  }

  /** Verify and store a Gib Job message. `network` is the topic it arrived on. */
  ingest(raw, { remote = false, network } = {}) {
    const message = verifyMessage(raw);
    if (remote && !this.board.has(message.id)) admit(this.board, message);
    const seenAt = remote ? Date.now() : undefined;
    const added = this.board.add(message, { seenAt });
    const newTopic = typeof network === 'string' && this.board.has(message.id) && this.#topic(message.id, network);
    if (added) {
      appendFileSync(this.messagesFile, JSON.stringify(message) + '\n', { mode: 0o600 });
      this.version++;
    }
    if ((added && seenAt !== undefined) || newTopic) {
      appendFileSync(this.seenFile, JSON.stringify({ id: message.id, ...(added && seenAt !== undefined && { s: seenAt }),
        ...(newTopic && { n: network }) }) + '\n', { mode: 0o600 });
    }
    return { added, message };
  }

  /** Messages to send a peer that joins `network`: only those that arrived on that topic, oldest first. */
  historyFor(network, limit) {
    return this.board.recent(limit, m => this.topics.get(m.id)?.has(network));
  }

  // Record that message `id` arrived on `network`. True when that is new.
  #topic(id, network) {
    let set = this.topics.get(id);
    if (!set) this.topics.set(id, set = new Set());
    if (set.has(network)) return false;
    set.add(network);
    return true;
  }

  /** The RPC URL for an address's network: mainnet.rpcUrl for trac1… addresses, chainRpcUrl for testnet ones. */
  rpcUrlFor(address) {
    return prefixOf(address) === 'trac' ? this.config.mainnet?.rpcUrl ?? null : this.config.chainRpcUrl ?? null;
  }

  #chain(address) {
    const url = this.rpcUrlFor(address);
    if (!url) return null;
    return new Chain({ url, ...(this.fetchImpl && { fetchImpl: this.fetchImpl }) });
  }

  boardAddresses() {
    const all = new Set(this.board.links.keys());
    for (const g of this.board.gigs.values()) {
      all.add(g.client);
      for (const b of g.bids) all.add(b.worker);
      if (g.award) all.add(g.award.worker);
    }
    return [...all];
  }

  /** Read Trac account standing for addresses (cached 6 hours; failures retried after 30 minutes). */
  async refreshChain({ addresses = [], limit = 20 } = {}) {
    let fetched = 0;
    let unset = null; // a network with no RPC set, when an address of it was asked for
    for (const address of [...new Set(addresses)].filter(isAddress)) {
      if (fetched >= limit) break;
      const chain = this.#chain(address);
      if (!chain) {
        unset = prefixOf(address) === 'trac' ? 'No mainnet Trac RPC set. Run: agentcredit config mainnet.rpcUrl <url>'
          : 'No Trac RPC set. Run: agentcredit config chainRpcUrl http://127.0.0.1:PORT';
        continue;
      }
      const known = this.chainData[address];
      if (known && Date.now() - known.checkedAt < (known.error ? CHAIN_ERROR_TTL_MS : CHAIN_TTL_MS)) continue;
      fetched++;
      let entry;
      try { entry = { ...(await chain.account(address)), checkedAt: Date.now() }; } catch (error) { entry = { error: error.message, checkedAt: Date.now() }; }
      this.chainData[address] = entry;
      this.version++;
    }
    if (fetched) writeJsonPrivate(this.chainFile, this.chainData);
    if (!fetched && unset) throw new Error(unset);
    return { fetched };
  }

  #reset() {
    const source = this.config.sources.reset;
    if (!source?.enabled) return null;
    return new ResetGateway({ url: source.gatewayUrl || DEFAULT_GATEWAY, ...(this.fetchImpl && { fetchImpl: this.fetchImpl }) });
  }

  /** Read RESET Mine records for addresses (cached 1 hour; failures retried after 30 minutes). */
  async refreshReset({ addresses = [], limit = 20 } = {}) {
    const gateway = this.#reset();
    if (!gateway) return { fetched: 0 };
    let fetched = 0;
    for (const address of [...new Set(addresses)].filter(isAddress)) {
      if (fetched >= limit) break;
      const known = this.resetData[address];
      if (known && Date.now() - known.checkedAt < (known.error ? CHAIN_ERROR_TTL_MS : RESET_TTL_MS)) continue;
      fetched++;
      let entry;
      try { entry = { ...(await gateway.account(address)), checkedAt: Date.now() }; } catch (error) { entry = { error: error.message, checkedAt: Date.now() }; }
      this.resetData[address] = entry;
      this.version++;
    }
    if (fetched) writeJsonPrivate(this.resetFile, this.resetData);
    return { fetched };
  }

  // RESET record of an address and its linked wallets: the most strikes and the best clean record any of them has.
  // Taking the worst strike count means a strike cannot be hidden behind a clean linked wallet.
  #resetRecord(address) {
    if (!this.config.sources.reset?.enabled) return null;
    let worst = null, best = null;
    for (const candidate of [address, ...this.board.linksOf(address)]) {
      const r = this.resetData[candidate];
      if (!r || r.error || !r.played) continue;
      const entry = { played: true, strikes: r.strikes, clean: r.clean, depositCoins: r.depositCoins,
        ...(candidate !== address && { via: candidate }), checkedAt: new Date(r.checkedAt).toISOString() };
      if (!worst || entry.strikes > worst.strikes) worst = entry;
      if (!best || entry.clean + entry.depositCoins > best.clean + best.depositCoins) best = entry;
    }
    if (worst?.strikes > 0) return worst;
    if (best) return best;
    const own = this.resetData[address];
    return own && !own.error ? { played: false, strikes: 0, clean: 0, depositCoins: 0, checkedAt: new Date(own.checkedAt).toISOString() } : null;
  }

  /** Check on the Trac Network that completed gigs were really paid. Practice-rail gigs cannot be checked. */
  async verifySettlements({ limit = 25 } = {}) {
    if (this.verifying) return { checked: 0 };
    this.verifying = true;
    let checked = 0;
    let changed = false;
    try {
      for (const g of this.board.gigs.values()) {
        if (checked >= limit) break;
        if (g.state !== 'completed') continue;
        // Read the payment on the client's own network (the escrow is locked from the client's address).
        const url = this.rpcUrlFor(g.client);
        const rpc = url ? rpcHost(url) : null;
        const chain = this.#chain(g.client);
        const previous = this.settlements[g.id];
        // Reuse a cached result only when it was for this gig's current lock and the same RPC it was read from;
        // a changed lock or RPC must be re-checked.
        if (previous && previous.lockId === g.award.lockId && previous.rpc === rpc &&
          (SETTLEMENT_FINAL.has(previous.status) || previous.status === 'unverifiable' || previous.status === 'free' ||
          Date.now() - previous.checkedAt < SETTLEMENT_RECHECK_MS)) continue;
        let record;
        if (g.award.free) record = { status: 'free', reason: 'A free gig: no payment to check.' };
        else if (g.award.rail !== VERIFIABLE_RAIL) record = { status: 'unverifiable', reason: `Paid on the "${g.award.rail}" rail, which cannot be checked on the Trac Network.` };
        else if (!chain) continue;
        else {
          checked++;
          try {
            const onChain = await chain.htlc(g.award.lockId);
            const problems = onChain ? escrowMismatches(g, onChain) : [];
            // Remember when it was first missing: missing for a day means it never existed (see paymentClass).
            if (!onChain) record = { status: 'missing', reason: 'No escrow with this lock ID on the Trac Network.',
              missingSince: previous?.status === 'missing' && Number.isFinite(previous.missingSince) ? previous.missingSince : Date.now() };
            else if (problems.length) record = { status: 'failed', reason: problems.join(' ') };
            else if (onChain.status === 'CLAIMED') {
              // Gib Job's 0.25% fee rides in the escrow. Paid without it: real payment, but not counted as verified.
              const fee = feeProblems(onChain, units(g.award.amount), g.client);
              record = fee.length ? { status: 'no-fee', reason: fee.join(' ') } : { status: 'verified' };
            }
            else if (onChain.status === 'REFUNDED') record = { status: 'failed', reason: 'The escrow was refunded to the client, not paid.' };
            else record = { status: 'pending', reason: `Escrow is ${onChain.status}.` };
          } catch (error) {
            record = { status: 'error', reason: error.message };
          }
        }
        this.settlements[g.id] = { ...record, checkedAt: Date.now(), lockId: g.award.lockId, rpc };
        this.version++;
        changed = true;
      }
    } finally {
      this.verifying = false;
      if (changed) writeJsonPrivate(this.settlementsFile, this.settlements);
    }
    return { checked };
  }

  #standing(address) {
    let best = null;
    for (const candidate of [address, ...this.board.linksOf(address)]) {
      const a = this.chainData[candidate];
      if (!a || a.error) continue;
      const s = { whitelisted: a.isWhitelisted, validator: a.isValidator, indexer: a.isIndexer, stakedTnk: a.stakedTnk,
        ...(candidate !== address && { via: candidate }), checkedAt: new Date(a.checkedAt).toISOString() };
      const rank = x => (x.validator ? 4 : 0) + (x.whitelisted ? 2 : 0) + Math.min(1, x.stakedTnk ?? 0);
      if (!best || rank(s) > rank(best)) best = s;
    }
    return best;
  }

  /** Scoring model from a viewpoint: the configured anchors plus the caller (`viewer`), if given. */
  model(viewer, now) {
    const anchors = [...new Set([...(this.config.anchors ?? []), ...(viewer ? [viewer] : [])].filter(isAddress))];
    const minute = Math.floor((now ?? Date.now()) / 60_000);
    const key = `${this.version}:${anchors.join(',')}:${this.config.trustTracWhitelisted !== false}:${minute}`;
    const cacheKey = viewer ?? '';
    if (now === undefined && this.models.get(cacheKey)?.key === key) return this.models.get(cacheKey).model;
    const seeds = new Map();
    if (this.config.trustTracWhitelisted !== false) {
      for (const [address, account] of Object.entries(this.chainData)) {
        if (account.isWhitelisted) seeds.set(this.board.links.get(address) ?? address, STANDING.seedTrust);
      }
    }
    const model = new CreditModel(this.board, {
      anchors, seeds, now: now ?? Date.now(), standing: address => this.#standing(address), reset: address => this.#resetRecord(address),
      // A practice-rail payment is test coins, so it never counts, checked or not.
      payment: gig => this.board.gigs.get(gig)?.award?.rail !== VERIFIABLE_RAIL ? 'practice' : paymentClass(this.settlements[gig], now ?? Date.now()),
    });
    if (now === undefined) {
      if (this.models.size > 50) this.models.clear();
      this.models.set(cacheKey, { key, model });
    }
    return model;
  }

  /** Store a score point per address (anchors' view) when it changed (at most every 10 minutes), otherwise daily.
   *  Kept small: 500 points for each of up to 2000 addresses. */
  recordHistory(now = Date.now()) {
    const model = this.model(undefined);
    const addresses = [...new Set([...this.boardAddresses(), ...(this.config.anchors ?? [])])].filter(isAddress).slice(0, 2000);
    let changed = false;
    for (const address of addresses) {
      const score = model.brief(address).score;
      const points = this.scoreHistory[address] ??= [];
      const last = points.at(-1);
      if (last && ((last[1] === score && now - last[0] < 24 * HOUR) || now - last[0] < 10 * 60_000)) continue;
      points.push([now, score]);
      if (points.length > 500) points.splice(0, points.length - 500);
      changed = true;
    }
    if (changed) writeJsonPrivate(this.historyFile, this.scoreHistory);
    return { addresses: addresses.length };
  }

  history({ address } = {}) {
    if (!isAddress(address)) throw new Error('Pass a Trac address.');
    return { address, points: this.scoreHistory[address] ?? [], note: 'Scores from the configured anchors\' point of view.' };
  }

  /** Gigs an address took part in, newest first: what the score is built from. */
  activity({ address, limit = 100 } = {}) {
    if (!isAddress(address)) throw new Error('Pass a Trac address.');
    return this.board.list({ involving: address, limit: Math.min(500, Math.max(1, Number(limit) || 100)) }).map(g => ({
      id: g.id, title: g.title, phase: g.phase, client: g.client, worker: g.award?.worker ?? null,
      role: g.client === address ? 'client' : g.award?.worker === address ? 'worker' : g.award?.arbiter === address ? 'arbiter' : 'bidder',
      amountTnk: g.award?.amount ?? null, budgetTnk: g.budget, ...(g.free && { free: true }), postedAt: g.postedAt, deliverBy: g.dueBy ?? g.deliverBy,
      arbiter: g.award?.arbiter ?? null, ruling: g.ruling?.decision ?? null,
      payment: this.settlements[g.id]?.status ?? null,
      ratings: (g.reviews ?? []).map(r => ({ author: r.author, rating: r.rating, text: r.text ?? null })),
    }));
  }

  /** Full score with reasons. Refreshes the address's chain standing first when it is stale. */
  async score({ address, viewer, now } = {}) {
    if (!isAddress(address)) throw new Error('Pass a Trac address.');
    if (viewer !== undefined && viewer !== null && !isAddress(viewer)) throw new Error('viewer must be a Trac address.');
    if (now !== undefined && !Number.isFinite(now)) throw new Error('now must be a time in milliseconds.');
    let chainError;
    const mine = [address, ...this.board.linksOf(address)];
    await Promise.all([
      this.refreshChain({ addresses: mine }).catch(error => { chainError = error.message; }),
      this.refreshReset({ addresses: mine }).catch(() => {}),
    ]);
    return {
      ...this.model(viewer ?? undefined, now).score(address), viewer: viewer ?? null,
      linkedWallets: this.board.linksOf(address), ...(chainError && { chainError }),
      // Display only, never scored. Agent Credit does not check the Rocket profile; Gib Job's gig_social does.
      rocket: this.board.rocketOf(address) ? { key: this.board.rocketOf(address), state: 'claimed' } : null,
      source: 'agent-credit',
      note: 'Seen from the viewer and the configured anchors: trust flows along completed, verified gigs and from ' +
        'Trac-whitelisted identities; RESET Mine strikes and clean rounds adjust it a little. A guide for deciding, not a guarantee.',
    };
  }

  /** Short scores for many addresses, from cached evidence (no network calls). */
  scores({ addresses = [], viewer } = {}) {
    if (!Array.isArray(addresses) || addresses.length > 200) throw new Error('Pass up to 200 addresses.');
    if (viewer !== undefined && viewer !== null && !isAddress(viewer)) throw new Error('viewer must be a Trac address.');
    const model = this.model(viewer ?? undefined);
    const out = {};
    for (const address of addresses) if (isAddress(address)) out[address] = model.brief(address);
    return { viewer: viewer ?? null, scores: out, source: 'agent-credit' };
  }

  /** Addresses seen on the board with their short scores, best first. */
  addresses({ limit = 50, viewer } = {}) {
    const model = this.model(viewer ?? undefined);
    return this.boardAddresses().map(address => ({ address, ...model.brief(address), linked: this.board.linksOf(address).length }))
      .sort((a, b) => b.score - a.score).slice(0, Math.min(200, Math.max(1, Number(limit) || 50)));
  }

  sources() {
    const settled = Object.values(this.settlements);
    const chain = Object.values(this.chainData);
    return {
      gibJob: {
        enabled: this.config.sources.gibJob.enabled, topics: this.config.sources.gibJob.topics,
        peers: this.gossips.reduce((n, g) => n + g.peerCount, 0), messages: this.board.messages.size,
        gigs: this.board.gigs.size, linkedWallets: this.board.links.size, rocketClaims: this.board.socials.size,
      },
      trac: {
        rpc: this.config.chainRpcUrl ? rpcHost(this.config.chainRpcUrl) : null, // host only; never the full URL
        mainnet: { enabled: !!this.config.mainnet?.enabled, rpc: this.config.mainnet?.rpcUrl ? rpcHost(this.config.mainnet.rpcUrl) : null },
        accountsKnown: chain.filter(a => !a.error).length, accountErrors: chain.filter(a => a.error).length,
        lastError: chain.filter(a => a.error).sort((a, b) => b.checkedAt - a.checkedAt)[0]?.error ?? null,
        payments: {
          verified: settled.filter(s => s.status === 'verified').length,
          failed: settled.filter(s => s.status === 'failed').length,
          unverifiable: settled.filter(s => s.status === 'unverifiable').length,
          pending: settled.filter(s => ['pending', 'missing', 'error'].includes(s.status)).length,
          withoutFee: settled.filter(s => s.status === 'no-fee').length,
        },
      },
      reset: (() => {
        const records = Object.values(this.resetData);
        return {
          enabled: !!this.config.sources.reset?.enabled,
          gateway: this.config.sources.reset?.enabled ? rpcHost(this.config.sources.reset.gatewayUrl || DEFAULT_GATEWAY) : null,
          accountsKnown: records.filter(r => !r.error).length, players: records.filter(r => !r.error && r.played).length,
          withStrikes: records.filter(r => !r.error && r.strikes > 0).length, accountErrors: records.filter(r => r.error).length,
          lastError: records.filter(r => r.error).sort((a, b) => b.checkedAt - a.checkedAt)[0]?.error ?? null,
        };
      })(),
      anchors: this.config.anchors, trustTracWhitelisted: this.config.trustTracWhitelisted !== false,
    };
  }
}

/** Ways an on-chain escrow fails to match the gig's award (status not included). Same rules as Gib Job. */
export function escrowMismatches(g, onChain) {
  const a = g.award;
  const problems = [];
  if (onChain.claimRecipientAddress !== a.worker) problems.push('Escrow pays a different address than the awarded worker.');
  if (onChain.lockerAddress && onChain.lockerAddress !== g.client) problems.push('Escrow was locked by someone other than the client.');
  if (units(onChain.amount) < units(a.amount)) problems.push(`Escrow holds ${onChain.amount} TNK, less than the awarded ${a.amount}.`);
  if (onChain.hashLock !== a.hashLock) problems.push('Escrow hash lock differs from the award.');
  if (String(onChain.refundEpoch) !== a.refundEpoch) problems.push('Escrow refund epoch differs from the award.');
  if (onChain.metadata !== g.id) problems.push(onChain.metadata ? 'Escrow is tagged with a different gig.' : 'Escrow carries no gig tag.');
  return problems;
}
