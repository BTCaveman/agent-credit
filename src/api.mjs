// Local API on 127.0.0.1. Read-only routes are open to local apps (Gib Job uses them):
//   GET /health
//   GET /v1/score/<address>?viewer=<address>
//   GET /v1/scores?addresses=<a>,<b>,...&viewer=<address>     (up to 200)
//   GET /v1/sources
//   GET /v1/addresses?limit=50&viewer=<address>
// Shutdown and dashboard sign-in links (POST /v1/ticket) need the bearer token in control.json (0600), which only
// this user can read.
// Requests whose Host header is not this loopback address are refused, so a web page cannot read scores through
// DNS rebinding. No CORS headers are sent, so browsers cannot read responses cross-origin either.
// Every answer carries x-agent-credit-proof: HMAC-SHA256 of the request path with a key kept in service.json (0600,
// separate from the control token). Gib Job checks it, so another program that grabs this port while Agent Credit
// is off cannot pass off its own scores.
import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonPrivate } from './service.mjs';

const controlFile = data => join(data, 'control.json');
const serviceFile = data => join(data, 'service.json');

/** Proof for an answer to `path` (request path with its query, as sent). */
export const answerProof = (keyHex, path) => createHmac('sha256', Buffer.from(keyHex, 'hex')).update(path).digest('hex');

export async function serveApi(service, { data, port, onShutdown, onTicket }) {
  const token = randomBytes(32).toString('base64url');
  const proofKey = randomBytes(32).toString('hex');
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'x-agent-credit-proof': answerProof(proofKey, req.url ?? '/') });
      res.end(JSON.stringify(body));
    };
    if (!allowedHosts.has(req.headers.host ?? '')) return reply(403, { error: 'Forbidden host.' });
    try {
      const url = new URL(req.url, `http://127.0.0.1:${port}`); // inside the try: a malformed URL answers 400, never crashes
      if (req.method === 'POST' && (url.pathname === '/v1/shutdown' || url.pathname === '/v1/ticket')) {
        const auth = Buffer.from(req.headers.authorization ?? '');
        const want = Buffer.from('Bearer ' + token);
        if (auth.length !== want.length || !timingSafeEqual(auth, want)) return reply(401, { error: 'Unauthorized.' });
        if (url.pathname === '/v1/ticket') {
          if (!onTicket) return reply(404, { error: 'The dashboard is off.' });
          return reply(200, onTicket());
        }
        reply(200, { stopping: true });
        return onShutdown?.();
      }
      if (req.method !== 'GET') return reply(405, { error: 'Read-only API: use GET.' });
      const viewer = url.searchParams.get('viewer') || undefined;
      if (url.pathname === '/health') return reply(200, { ok: true, running: true, app: 'agent-credit' });
      if (url.pathname === '/v1/sources') return reply(200, service.sources());
      if (url.pathname === '/v1/addresses') return reply(200, { addresses: service.addresses({ limit: url.searchParams.get('limit'), viewer }) });
      if (url.pathname === '/v1/scores') {
        const addresses = (url.searchParams.get('addresses') ?? '').split(',').filter(Boolean);
        return reply(200, service.scores({ addresses, viewer }));
      }
      const match = /^\/v1\/score\/([a-z0-9]{1,140})$/.exec(url.pathname);
      if (match) return reply(200, await service.score({ address: match[1], viewer }));
      return reply(404, { error: 'Not found.' });
    } catch (error) {
      return reply(400, { error: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', error => reject(error.code === 'EADDRINUSE'
      ? new Error(`Port ${port} is in use. Stop the other program or run: agentcredit config api.port <port>`) : error));
    server.listen(port, '127.0.0.1', resolve);
  });
  writeJsonPrivate(controlFile(data), { pid: process.pid, port, token });
  writeJsonPrivate(serviceFile(data), { pid: process.pid, port, proofKey });
  return {
    port,
    close: () => new Promise(resolve => {
      try { rmSync(controlFile(data)); } catch {}
      try { rmSync(serviceFile(data)); } catch {}
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}

export function readControl(data) {
  if (!existsSync(controlFile(data))) return null;
  try { return JSON.parse(readFileSync(controlFile(data), 'utf8')); } catch { return null; }
}

export function readService(data) {
  if (!existsSync(serviceFile(data))) return null;
  try { return JSON.parse(readFileSync(serviceFile(data), 'utf8')); } catch { return null; }
}

/**
 * GET a route of a running Agent Credit (used by the MCP server and the CLI). Pass `data` to verify the answer's
 * x-agent-credit-proof against the key in service.json, so a program that grabbed the port while Agent Credit is off
 * cannot pass off its own answers.
 */
export async function callApi(port, path, { timeoutMs = 30_000, data } = {}) {
  // With `data`, read the proof key from service.json (0600) and verify the answer's x-agent-credit-proof, so a
  // program that grabbed the port while Agent Credit is off cannot pass off its own answers.
  const service = data !== undefined ? readService(data) : null;
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new Error(`Agent Credit is not reachable (${error.cause?.code ?? error.message}). Start it from AgentHub or run: agentcredit start`);
  }
  if (data !== undefined) {
    const proof = Buffer.from(response.headers.get('x-agent-credit-proof') ?? '');
    const want = Buffer.from(service?.proofKey ? answerProof(service.proofKey, path) : '');
    if (!service?.proofKey || proof.length !== want.length || !timingSafeEqual(proof, want)) {
      throw new Error('The answer on the Agent Credit port is not signed by your Agent Credit.');
    }
  }
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? `HTTP ${response.status}`);
  return json;
}
