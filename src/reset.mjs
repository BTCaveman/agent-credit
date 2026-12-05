// Read-only client for a RESET gateway (the coin game whose Mine pays each round's claimers their fair share).
// Agent Credit never signs, mines or sends anything to RESET: it only reads public per-address records.
//
// A RESET address is the same 32-byte key as a Trac address (trac1… or testtrac1…, bech32m), so any address Agent
// Credit scores maps to exactly one RESET account. What the record says about the agent behind it:
//   - strikes: rounds where it asked the Mine for more than its fair share (an overclaim). The game forgives one
//     strike after 24 clean rounds, so a live strike is a recent, on-record grab.
//   - clean:   rounds it claimed honestly since its last strike.
//   - deposit: coins locked in the Mine, which an overclaim puts at risk.
// The gateway is a trust decision (it is RESET's own advice too): a dishonest gateway could misreport a record, so
// the RESET adjustment is kept small next to the gig record, and it is never a reason to trust an address.
import { normalizeRpcUrl, rpcFetch, rpcErrorReason } from './vendor/rpc.mjs';

const TIMEOUT_MS = 10_000;
const COIN_UNITS = 100_000_000n; // RESET amounts are integer strings with 8 decimals
export const DEFAULT_GATEWAY = 'https://reset.openmayhem.ai';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M = 0x2bc830a3;
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

/** The 64-hex key behind a Trac address (any prefix, bech32m, 32-byte key), or null when it is not one. */
export function tracKeyHex(address) {
  if (typeof address !== 'string' || address.length > 120 || address !== address.toLowerCase()) return null;
  const sep = address.lastIndexOf('1');
  if (sep < 1) return null;
  const hrp = address.slice(0, sep);
  const data = [];
  for (const ch of address.slice(sep + 1)) { const v = CHARSET.indexOf(ch); if (v < 0) return null; data.push(v); }
  const codes = [...hrp].map(c => c.charCodeAt(0));
  if (data.length < 7 || polymod([...codes.map(c => c >> 5), 0, ...codes.map(c => c & 31), ...data]) !== BECH32M) return null;
  let acc = 0, bits = 0;
  const bytes = [];
  for (const v of data.slice(0, -6)) {
    acc = ((acc << 5) | v) & 0xfff;
    bits += 5;
    while (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
  }
  if (bits >= 5 || (acc & ((1 << bits) - 1)) !== 0 || bytes.length !== 32) return null;
  return Buffer.from(bytes).toString('hex');
}

const COUNT = v => Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000;
const AMOUNT = v => typeof v === 'string' && /^\d{1,30}$/.test(v);
const coins = v => Number(BigInt(v) * 1000n / COIN_UNITS) / 1000; // 3 decimals is plenty for scoring

export class ResetGateway {
  constructor({ url = DEFAULT_GATEWAY, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
    try { this.url = normalizeRpcUrl(url); } catch { throw new Error('The RESET gateway URL must be https, or http on localhost.'); }
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  /**
   * The public Mine record of a Trac address: { played, strikes, clean, depositCoins, lastRound }.
   * `played` is false for a key that never held coins or claimed (the gateway answers zeros for any key).
   */
  async account(address) {
    const key = tracKeyHex(address);
    if (!key) throw new Error('not a Trac address');
    let status, text;
    try {
      ({ status, text } = await rpcFetch(this.fetch, `${this.url}/v1/account/${key}`, { timeoutMs: this.timeoutMs }));
    } catch (error) {
      throw new Error(rpcErrorReason(error)); // no URL or upstream text in the message
    }
    if (status !== 200) throw new Error(`HTTP ${status}`);
    let json;
    try { json = JSON.parse(text); } catch { throw new Error('bad response'); }
    const mine = json?.mine;
    if (!AMOUNT(json?.balance) || !AMOUNT(json?.deposit) || !Array.isArray(json?.exits) || !mine || typeof mine !== 'object' ||
      !COUNT(mine.strikes) || !COUNT(mine.clean) || (mine.last_result !== null && typeof mine.last_result !== 'object')) {
      throw new Error('unexpected account format');
    }
    const last = mine.last_result;
    if (last && (last.address !== key || !COUNT(last.r) || !AMOUNT(last.fair) || !AMOUNT(last.amount) || !AMOUNT(last.penalty))) {
      throw new Error('unexpected account format');
    }
    const played = json.balance !== '0' || json.deposit !== '0' || json.exits.length > 0 || mine.strikes > 0 || mine.clean > 0 || !!last;
    return {
      played, strikes: mine.strikes, clean: mine.clean, depositCoins: coins(json.deposit),
      lastRound: last ? { round: last.r, overclaimed: BigInt(last.amount) > BigInt(last.fair) || last.penalty !== '0' } : null,
    };
  }
}
