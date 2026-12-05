// The CLI tells its own running Agent Credit apart from another one (or another program) on the same port.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bin = new URL('../bin/agentcredit.mjs', import.meta.url).pathname;
const run = (...args) => new Promise(resolve => execFile(process.execPath, [bin, ...args], { timeout: 20_000 },
  (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));

async function fakeOnPort(t, body) {
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  return server.address().port;
}

function dataDir(t, port) {
  const d = mkdtempSync(join(tmpdir(), 'agentcredit-cli-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  writeFileSync(join(d, 'config.json'), JSON.stringify({ api: { port }, dashboard: { port: 'off' } }), { mode: 0o600 });
  return d;
}

test('start refuses, naming the holder, when another Agent Credit holds the port; status says it is not ours', async t => {
  const port = await fakeOnPort(t, { ok: true, running: true, app: 'agent-credit' });
  const d = dataDir(t, port);
  const started = await run('start', '--data', d);
  assert.notEqual(started.code, 0);
  assert.doesNotMatch(started.stderr, /already running/);
  assert.match(started.stderr, new RegExp(`Port ${port} is held by another Agent Credit`));
  assert.match(started.stderr, /pid \d+/, 'names the process holding the port');
  const status = JSON.parse((await run('status', '--data', d)).stdout);
  assert.equal(status.running, false);
  assert.match(status.error, /another Agent Credit/);
});

test('start names another program on the port', async t => {
  const port = await fakeOnPort(t, { hello: 'world' });
  const started = await run('start', '--data', dataDir(t, port));
  assert.match(started.stderr, new RegExp(`Port ${port} is held by another program`));
});
