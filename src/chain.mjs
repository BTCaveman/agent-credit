// Read-only client for a Trac Network (MSB) RPC. Agent Credit never signs or sends transactions.
import { tnk } from './vendor/board.mjs';
import { normalizeRpcUrl, rpcFetch, rpcErrorReason } from './vendor/rpc.mjs';

const TIMEOUT_MS = 10_000;

export class Chain {
  constructor({ url, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
    this.url = normalizeRpcUrl(url); // https anywhere, or http on localhost; refuses other schemes/hosts
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async #get(path) {
    let status, text;
    try {
      ({ status, text } = await rpcFetch(this.fetch, this.url + path, { timeoutMs: this.timeoutMs }));
    } catch (error) {
      throw new Error(rpcErrorReason(error)); // no URL or upstream text in the message
    }
    let json;
    try { json = JSON.parse(text); } catch { throw new Error(`bad response (HTTP ${status})`); }
    return { status, json };
  }

  /** Whitelist, validator and stake data for an address. */
  async account(address) {
    const { status, json } = await this.#get(`/v1/account/${address}?confirmed=true`);
    if (status !== 200) throw new Error(`HTTP ${status}`);
    if (json?.address !== address || typeof json.isWhitelisted !== 'boolean' || typeof json.isValidator !== 'boolean') {
      throw new Error('unexpected account format');
    }
    const amount = value => (typeof value === 'string' && /^\d{1,40}$/.test(value) ? Number(tnk(BigInt(value))) : 0);
    return { isWhitelisted: json.isWhitelisted, isValidator: json.isValidator, isIndexer: json.isIndexer === true,
      stakedTnk: amount(json.stakedBalance), balanceTnk: amount(json.balance) };
  }

  /** A native HTLC escrow, or null when it does not exist. Status PENDING is reported as LOCKED. */
  async htlc(lockId) {
    const { status, json } = await this.#get(`/v1/htlc/${lockId}`);
    if (status === 404) return null;
    if (status !== 200) throw new Error(`HTTP ${status}`);
    const h = json?.htlc;
    if (!h || typeof h !== 'object') return null;
    if (typeof h.amount !== 'string' || !/^\d{1,40}$/.test(h.amount)) throw new Error('unexpected escrow format');
    return { ...h, status: h.status === 'PENDING' ? 'LOCKED' : h.status, amount: tnk(BigInt(h.amount)) };
  }
}
