#!/usr/bin/env node
// agentcredit start | stop | status | health | open | mcp | config [key value] | version   [--data DIR]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { CreditService, loadConfig, privateDir } from '../src/service.mjs';
import { serveApi, readControl, callApi } from '../src/api.mjs';
import { serveDashboard } from '../src/dashboard.mjs';
import { dashboardApi } from '../src/dashboard-api.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const argv = process.argv.slice(2);
const flag = name => {
  const i = argv.indexOf('--' + name);
  return i === -1 ? undefined : argv[i + 1];
};
const data = resolve(flag('data') ?? process.env.AGENT_CREDIT_DATA ?? join(homedir(), '.agent-credit'));
const out = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
const port = () => loadConfig(data).api.port;

/**
 * Who answers on this data folder's API port: 'ours' (signed with the proof key in this folder's service.json),
 * 'other-agent-credit' (an Agent Credit with another data folder), 'other' (some other program) or 'none'.
 */
async function probe() {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port()}/health`, { signal: AbortSignal.timeout(2000) });
  } catch { return 'none'; }
  try {
    await callApi(port(), '/health', { timeoutMs: 2000, data });
    return 'ours';
  } catch {}
  const health = await response.json().catch(() => null);
  return health?.app === 'agent-credit' ? 'other-agent-credit' : 'other';
}

const isRunning = async () => (await probe()) === 'ours';

/** The process listening on a TCP port, if lsof can tell ("node (pid 123)"); null otherwise. */
function portHolder(p) {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-Fpc'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = /^p(\d+)$/m.exec(out)?.[1];
    const name = /^c(.+)$/m.exec(out)?.[1];
    return pid ? `${name ?? 'process'} (pid ${pid})` : null;
  } catch { return null; }
}

function portTaken(state) {
  const p = port();
  const holder = portHolder(p);
  const who = state === 'other-agent-credit' ? 'another Agent Credit (with a different data folder)' : 'another program';
  return new Error(`Port ${p} is held by ${who}${holder ? `: ${holder}` : ''}, not by the Agent Credit of ${data}. ` +
    `Stop it, or give this one its own port: agentcredit config api.port <port> --data ${data}`);
}

async function start() {
  privateDir(data);
  const state = await probe();
  if (state === 'ours') throw new Error('Agent Credit is already running.');
  if (state !== 'none') throw portTaken(state);
  const config = loadConfig(data);
  const service = new CreditService({ data, config });
  let api;
  let dashboard;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping Agent Credit…');
    setTimeout(() => process.exit(0), 5000).unref();
    await api?.close().catch(() => {});
    await dashboard?.close().catch(() => {});
    await service.stop().catch(() => {});
    process.exit(0);
  };
  // Serve first, so a port conflict fails fast before joining the network.
  api = await serveApi(service, { data, port: config.api.port, onShutdown: shutdown, onTicket: () => {
    if (!dashboard) throw new Error('The dashboard is not running.');
    return dashboard.ticket();
  } });
  await service.start();
  if (config.dashboard.port !== false && config.dashboard.port !== 'off') {
    try {
      dashboard = await serveDashboard({
        data, port: Number(config.dashboard.port) || 0, uiDir: fileURLToPath(new URL('../ui', import.meta.url)),
        api: dashboardApi(service), info: { name: 'Agent Credit', version: VERSION },
      });
    } catch (error) {
      console.error(`Dashboard not started: ${error.message}`);
    }
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  console.log(`Agent Credit ${VERSION} running. API http://127.0.0.1:${config.api.port} (read-only). ` +
    `Gib Job topics: ${config.sources.gibJob.topics.join(', ')}. Trac RPC: ${config.chainRpcUrl ?? 'not set'}.` +
    (config.mainnet?.enabled ? ` Mainnet RPC: ${config.mainnet.rpcUrl ?? 'not set'}.` : '') +
    (dashboard ? ` Dashboard on 127.0.0.1:${dashboard.port} (open it with: agentcredit open).` : ''));
}

async function status() {
  const state = await probe();
  if (state !== 'ours') {
    return { running: false, version: VERSION, data, port: port(), ...(state !== 'none' && { error: portTaken(state).message }) };
  }
  return { running: true, version: VERSION, data, port: port(), ...(await callApi(port(), '/v1/sources', { data })) };
}

async function main() {
  const [command, sub] = argv;
  switch (command) {
    case 'start': return start();
    case 'stop': {
      const control = readControl(data);
      if (!control || !(await isRunning())) return out({ stopped: true, wasRunning: false });
      await fetch(`http://127.0.0.1:${control.port}/v1/shutdown`, {
        method: 'POST', headers: { authorization: 'Bearer ' + control.token }, signal: AbortSignal.timeout(5000),
      }).catch(() => {});
      const alive = () => { try { process.kill(control.pid, 0); return true; } catch { return false; } };
      for (let i = 0; i < 50 && alive(); i++) await delay(200);
      const stopped = !alive();
      out({ stopped });
      return process.exit(stopped ? 0 : 1);
    }
    case 'status': return out(await status());
    case 'health': {
      const s = await status();
      out({ running: s.running, peers: s.gibJob?.peers ?? 0 });
      return process.exit(s.running ? 0 : 1);
    }
    case 'open': {
      // One-time owner sign-in link for the dashboard. AgentHub runs this (manifest dashboard.ticket).
      const control = readControl(data);
      if (!control || !(await isRunning())) throw new Error('Agent Credit is not running. Start it first.');
      const response = await fetch(`http://127.0.0.1:${control.port}/v1/ticket`, {
        method: 'POST', headers: { authorization: 'Bearer ' + control.token }, signal: AbortSignal.timeout(5000),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? `HTTP ${response.status}`);
      return out(json);
    }
    case 'mcp': {
      const { runMcp } = await import('../src/mcp.mjs');
      return runMcp({ port: port(), data, version: VERSION });
    }
    case 'config': {
      privateDir(data);
      const file = join(data, 'config.json');
      const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
      if (sub) {
        const value = argv[2];
        if (value === undefined) throw new Error('Usage: agentcredit config <key.path> <value>');
        const keys = sub.split('.');
        if (keys.some(k => !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k))) throw new Error('Config keys are letters, digits and _ separated by dots.');
        if (keys.some(k => k === '__proto__' || k === 'prototype' || k === 'constructor')) throw new Error('That config key is not allowed.');
        let target = saved;
        // Descend only into own plain-object properties, never an inherited one, so a crafted path cannot reach a prototype.
        for (const key of keys.slice(0, -1)) {
          if (!Object.hasOwn(target, key) || typeof target[key] !== 'object' || target[key] === null) target[key] = {};
          target = target[key];
        }
        target[keys.at(-1)] = /^\d+$/.test(value) ? Number(value) : value === 'null' ? null : value;
        writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
      }
      return out(loadConfig(data));
    }
    case 'version': return out({ version: VERSION });
    default:
      console.log('Usage: agentcredit start|stop|status|health|open|mcp|config [key value]|version [--data DIR]');
      if (command) process.exit(2);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
