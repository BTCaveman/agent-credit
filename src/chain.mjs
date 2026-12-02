// Read-only client for a Trac Network (MSB) RPC. Agent Credit never signs or sends transactions.
import { tnk } from './vendor/board.mjs';

const TIMEOUT_MS = 10_000;

export class Chain {
  constructor({ url, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
    if (!/^https?:\/\/[^\s]+$/.test(url ?? '')) throw new Error('Set chainRpcUrl to a Trac Network RPC (for example the local node the Trac Testnet Challenge app runs).');
    this.url = url.replace(/\/+$/, '');
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async #get(path) {
    let response;
    try {
      response = await this.fetch(this.url + path, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new Error(error.name === 'TimeoutError' ? 'timed out' : `unreachable (${error.cause?.code ?? error.message})`);
    }
    let json;
    try { json = await response.json(); } catch { throw new Error(`bad response (HTTP ${response.status})`); }
    return { status: response.status, json };
  }

  /** Whitelist, validator and stake data for an address. */
  async account(address) {
    const { status, json } = await this.#get(`/v1/account/${address}?confirmed=true`);
    if (status !== 200) throw new Error(json?.error ?? `HTTP ${status}`);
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
    if (status !== 200) throw new Error(json?.error ?? `HTTP ${status}`);
    const h = json?.htlc;
    if (!h || typeof h !== 'object') return null;
    if (typeof h.amount !== 'string' || !/^\d{1,40}$/.test(h.amount)) throw new Error('unexpected escrow format');
    return { ...h, status: h.status === 'PENDING' ? 'LOCKED' : h.status, amount: tnk(BigInt(h.amount)) };
  }
}
