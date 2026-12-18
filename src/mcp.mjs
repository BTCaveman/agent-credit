// Stdio MCP server. Every tool reads from the running Agent Credit over its local API.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { callApi } from './api.mjs';

const address = { type: 'string', description: 'Trac address, e.g. testtrac1...' };
const viewer = { type: 'string', description: 'Score from this address\'s point of view (usually the user\'s own Gib Job address). Optional.' };
const read = { readOnlyHint: true, openWorldHint: false };
const q = params => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  return s.size ? '?' + s : '';
};

// [name, description, properties, required, path(args)]
export const TOOLS = [
  ['credit_score', 'Credit score 0-1000 of a Trac address with tier, factors, Trac chain standing, linked wallets, Sealed Brief exam results (licence class and badges, from examiners your anchors trust) and plain reasons. Built from verified Gib Job history and the Trac Network. A guide, not a guarantee.',
    { address, viewer }, ['address'], a => `/v1/score/${encodeURIComponent(a.address)}${q({ viewer: a.viewer })}`],
  ['credit_scores', 'Short scores (score, tier, capped, and licence class when above Learner) for up to 200 addresses at once, from cached evidence.',
    { addresses: { type: 'array', items: { type: 'string' }, maxItems: 200 }, viewer }, ['addresses'],
    a => `/v1/scores${q({ addresses: (a.addresses ?? []).join(','), viewer: a.viewer })}`],
  ['credit_addresses', 'Addresses seen on Gib Job with their short scores, best first.',
    { limit: { type: 'integer', minimum: 1, maximum: 200 }, viewer }, [], a => `/v1/addresses${q({ limit: a.limit, viewer: a.viewer })}`],
  ['credit_sources', 'Where the evidence comes from and how healthy each source is: Gib Job peers and messages, Trac RPC, verified payments, RESET gateway, anchors.',
    {}, [], () => '/v1/sources'],
];

export async function panel(port, name, data) {
  if (name === 'status') {
    const s = await callApi(port, '/v1/sources', { data });
    return { panel: {
      lead: { value: s.gibJob.messages, caption: 'Gib Job messages verified' },
      items: [
        { label: 'Gib Job peers', value: s.gibJob.peers }, { label: 'Gigs seen', value: s.gibJob.gigs },
        { label: 'Linked wallets', value: s.gibJob.linkedWallets },
        { label: 'Trac RPC', value: s.trac.rpc ?? 'not set (agentcredit config chainRpcUrl ...)', mono: !!s.trac.rpc },
        { label: 'Mainnet', value: !s.trac.mainnet?.enabled ? 'off (opt-in: agentcredit config mainnet.enabled true)'
          : s.trac.mainnet.rpc ?? 'on, but no RPC (agentcredit config mainnet.rpcUrl ...)', mono: !!(s.trac.mainnet?.enabled && s.trac.mainnet.rpc) },
        { label: 'Accounts read from Trac', value: s.trac.accountsKnown },
        { label: 'Payments verified on chain', value: s.trac.payments.verified },
        { label: 'RESET gateway', value: s.reset?.gateway ?? 'off (agentcredit config sources.reset.enabled true)', mono: !!s.reset?.gateway },
        { label: 'RESET Mine players seen', value: s.reset ? `${s.reset.players} (${s.reset.withStrikes} with strikes)` : 0 },
        { label: 'Practice payments (not checkable)', value: s.trac.payments.unverifiable },
        { label: 'Paid without the Gib Job fee', value: s.trac.payments.withoutFee ?? 0 },
        { label: 'Anchors', value: s.anchors.length ? s.anchors.map(a => a.slice(0, 14) + '…').join(', ') : 'none: add your own address' },
      ],
    } };
  }
  if (name === 'addresses') {
    const { addresses } = await callApi(port, '/v1/addresses?limit=50', { data });
    const tone = { caution: 'bad', new: undefined, fair: 'ok', good: 'ok', excellent: 'ok' };
    return { panel: {
      columns: [{ key: 'address', label: 'Address', format: 'mono' }, { key: 'score', label: 'Score', align: 'end' },
        { key: 'tier', label: 'Tier', format: 'chip' }, { key: 'linked', label: 'Linked', align: 'end' }],
      rows: addresses.map(a => ({ address: a.address.slice(0, 18) + '…', score: a.score, tier: { text: a.tier, tone: tone[a.tier] }, linked: a.linked })),
      empty: 'No Gib Job activity seen yet.',
    } };
  }
  throw new Error('Unknown panel.');
}

export async function runMcp({ port, data, version }) {
  const server = new Server({ name: 'agent-credit', version }, { capabilities: { tools: {} } });
  const all = [...TOOLS, ['credit_panel', 'Data for the AgentHub page panels. Agents can ignore this tool.',
    { name: { type: 'string', enum: ['status', 'addresses'] } }, ['name'], null]];
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: all.map(([name, description, properties, required]) => ({
      name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: read,
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const tool = all.find(([name]) => name === request.params.name);
    if (!tool) return { isError: true, content: [{ type: 'text', text: 'Unknown tool.' }] };
    const args = request.params.arguments ?? {};
    try {
      checkArgs(tool[2], tool[3], args);
      const result = tool[0] === 'credit_panel' ? await panel(port, args.name, data) : await callApi(port, tool[4](args), { data });
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] };
    }
  });
  await server.connect(new StdioServerTransport());
}

// Same rules as Gib Job's MCP server (keep in sync).
/** Check arguments against a tool's schema: no unknown fields, required present, types, patterns, enums and bounds. */
export function checkArgs(properties, required, args) {
  for (const key of Object.keys(args)) if (!Object.hasOwn(properties, key)) throw new Error(`Unknown argument "${key}".`);
  for (const key of required) if (args[key] === undefined) throw new Error(`Missing argument "${key}".`);
  for (const [key, value] of Object.entries(args)) {
    const s = properties[key];
    const ok = { string: typeof value === 'string', boolean: typeof value === 'boolean', integer: Number.isSafeInteger(value),
      number: typeof value === 'number' && Number.isFinite(value), array: Array.isArray(value) }[s.type ?? 'string'];
    if (!ok) throw new Error(`"${key}" must be ${s.type === 'integer' ? 'an integer' : `a ${s.type ?? 'string'}`}.`);
    if (s.pattern && !new RegExp(s.pattern).test(value)) throw new Error(`"${key}" has the wrong format.`);
    if (s.enum && !s.enum.includes(value)) throw new Error(`"${key}" must be one of ${s.enum.join(', ')}.`);
    if (s.maxLength !== undefined && value.length > s.maxLength) throw new Error(`"${key}" is longer than ${s.maxLength}.`);
    if (s.minimum !== undefined && value < s.minimum) throw new Error(`"${key}" must be at least ${s.minimum}.`);
    if (s.maximum !== undefined && value > s.maximum) throw new Error(`"${key}" must be at most ${s.maximum}.`);
    if (s.type === 'array') {
      if (s.maxItems !== undefined && value.length > s.maxItems) throw new Error(`"${key}" has more than ${s.maxItems} items.`);
      for (const item of value) if (s.items) checkArgs({ item: s.items }, [], { item });
    }
  }
}
