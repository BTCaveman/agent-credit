// Agent Credit dashboard. Read-only: it shows scores and the evidence behind them.
import {
  h, clear, api, boot, prefs, setPref, getPref, fmt, addr, alias, chip, card, stat, kv, btn, seg, field, row, bars, gauge, spark, columns,
  table, widgets, customizeButton, normalize, asList, drawer, closeDrawer, modal, toast, copyText, go, nicknameDialog, rerender,
} from './core.js';

const TIER_ORDER = ['excellent', 'good', 'established', 'unproven', 'risky'];
const PALETTES = {
  traffic: { excellent: '#16a34a', good: '#22c55e', established: '#0ea5e9', unproven: '#d97706', risky: '#dc2626' },
  colorblind: { excellent: '#0072b2', good: '#56b4e9', established: '#009e73', unproven: '#e69f00', risky: '#d55e00' },
  accent: null, // shades of the accent color
};
const FACTORS = [['reliability', 'Reliability'], ['quality', 'Quality'], ['volume', 'Volume'], ['tenure', 'Tenure'], ['network', 'Network trust']];
const isAddress = a => /^[a-z0-9]{10,140}$/.test(a ?? '');

let cache = { overview: null, at: 0 };
const viewer = () => getPref('viewer') || undefined;
const tierColor = tier => {
  const p = PALETTES[prefs().tierPalette ?? 'traffic'];
  if (p) return p[tier] ?? 'var(--ink-3)';
  const i = TIER_ORDER.indexOf(tier);
  return `color-mix(in srgb, var(--accent) ${100 - i * 17}%, var(--bg-2))`;
};
const tierChip = (tier, capped) => {
  const el = h('span', { class: 'chip', text: tier + (capped ? ' · capped' : '') });
  el.style.background = `color-mix(in srgb, ${tierColor(tier)} 16%, transparent)`;
  el.style.color = tierColor(tier);
  return el;
};
const watched = a => (prefs().watch ?? []).includes(a);
const toggleWatch = a => setPref('watch', watched(a) ? prefs().watch.filter(x => x !== a) : [...(prefs().watch ?? []), a]);

async function overview(force) {
  if (force || !cache.overview || Date.now() - cache.at > 3000) {
    cache.overview = await api('overview', { viewer: viewer() });
    cache.at = Date.now();
  }
  return cache.overview;
}

// ---------- address detail ----------
export function openAddress(address) {
  if (!isAddress(address)) return toast('That is not a Trac address.', 'bad');
  const name = alias(address);
  drawer(name ? `${name}` : fmt.short(address), async body => {
    const [s, hist, act] = await Promise.all([
      api('score', { address, viewer: viewer() }), api('history', { address }), api('activity', { address }),
    ]);
    clear(body).append(...detail(address, s, hist, act));
  }, { actions: [
    btn(watched(address) ? '★ Watching' : '☆ Watch', () => { toggleWatch(address); closeDrawer(); openAddress(address); }, { kind: 'sm' }),
    btn('Nickname', async () => { await nicknameDialog(address); closeDrawer(); openAddress(address); }, { kind: 'sm' }),
    btn('Compare', () => { addToCompare(address); closeDrawer(); go('compare'); }, { kind: 'sm' }),
  ] });
}

function detail(address, s, hist, act) {
  const contribution = FACTORS.map(([k, label]) => ({ label, value: Math.round((s.factors?.[k] ?? 0) * (s.weights?.[k] ?? 0) * 1000), title: `${label}: factor ${fmt.pct(s.factors?.[k])} × weight ${fmt.pct(s.weights?.[k])}` }));
  const st = s.standing;
  const head = h('div', { class: 'grid' },
    card(null, h('div', { class: 'gauge' }, gauge(s.score, { color: tierColor(s.tier), label: 'credit score' }),
      h('div', { class: 'form' }, tierChip(s.tier, s.capped), addr(address), s.isAnchor ? chip('anchor (trusted by you)', 'accent') : null,
        s.capped ? h('div', { class: 'note warn small', text: 'Capped at 549 until a trusted counterparty or Trac whitelisting backs it.' }) : null,
        s.chainError ? h('div', { class: 'note warn small', text: 'Trac data unavailable: ' + s.chainError }) : null)), { cls: 'span-6' }),
    card('Score history', h('div', { class: 'form' }, spark(hist.points, { width: 320, height: 90, color: tierColor(s.tier), min: 0, max: 1000 }),
      h('div', { class: 'muted small', text: hist.points.length ? `${hist.points.length} point${hist.points.length === 1 ? '' : 's'} since ${new Date(hist.points[0][0]).toLocaleDateString()} · from your anchors' view` : 'Recorded when the score changes, and daily otherwise.' })), { cls: 'span-6' }));
  const factorCard = card('What makes the score', h('div', { class: 'form' },
    bars(FACTORS.map(([k, label]) => ({ label, value: Math.round((s.factors?.[k] ?? 0) * 100), color: 'var(--accent)' })), { max: 100, format: v => v + '%' }),
    h('div', { class: 'muted small', text: 'Points each factor adds (factor × weight × 1000):' }),
    bars(contribution, { max: 350, format: v => '+' + v })), { cls: 'span-6' });
  const standing = card('Trac standing', st ? kv([
    ['Whitelisted', st.whitelisted ? chip('yes', 'ok') : chip('no')], ['Validator', st.validator ? chip('yes', 'ok') : chip('no')],
    ['Indexer', st.indexer ? chip('yes', 'ok') : chip('no')], ['Staked', fmt.tnk(st.stakedTnk)], ['Bonus', `+${st.bonus ?? 0} points`],
    st.via ? ['Through linked wallet', addr(st.via)] : null, ['Checked', fmt.time(st.checkedAt)],
  ]) : h('div', { class: 'empty', text: 'No Trac data. Set chainRpcUrl to read whitelist, validator and stake.' }), { cls: 'span-6' });
  const c = s.counts ?? {};
  const counts = card('Record', kv([
    ['Completed gigs', c.completed], ['Payments verified on chain', c.verified], ['Missed deadlines', c.missed], ['Left work unpaid', c.unpaid],
    ['Counterparties', c.counterparties], ['Trusted counterparties', c.trustedCounterparties],
    ['Linked wallets', s.linkedWallets?.length ? h('div', null, s.linkedWallets.map(a => h('div', null, addr(a)))) : '—'],
  ]), { cls: 'span-6' });
  const reasons = card('Why', h('ul', { class: 'reasons' }, (s.reasons ?? []).map(r => h('li', { text: r }))), { cls: 'span-6', sub: s.note ? 'A guide, not a guarantee' : undefined });
  const acts = card('Gig history', table({
    id: 'activity', rows: act, rowKey: r => r.id, empty: 'No gigs on the board yet.',
    columns: [
      { key: 'title', label: 'Gig', wrap: true }, { key: 'role', label: 'Role' }, { key: 'phase', label: 'Phase', render: r => chip(r.phase, phaseTone(r.phase)) },
      { key: 'amountTnk', label: 'Amount', align: 'end', value: r => Number(r.amountTnk ?? r.budgetTnk), render: r => fmt.tnk(r.amountTnk ?? r.budgetTnk) },
      { key: 'payment', label: 'Payment', render: r => r.payment ? chip(r.payment, r.payment === 'verified' ? 'ok' : r.payment === 'failed' ? 'bad' : '') : null },
      { key: 'rating', label: 'Ratings', value: r => r.ratings.length, render: r => r.ratings.map(x => '★'.repeat(x.rating)).join(' ') || null },
      { key: 'postedAt', label: 'Posted', value: r => r.postedAt, render: r => fmt.time(r.postedAt) },
    ],
  }), { flush: true, cls: 'span-12' });
  return [head, h('div', { class: 'grid' }, factorCard, standing, counts, reasons, acts)];
}
const phaseTone = p => (p === 'completed' ? 'ok' : p.endsWith('overdue') ? 'bad' : p === 'withdrawn' || p === 'expired' ? 'warn' : '');

// ---------- compare ----------
function addToCompare(a) {
  const list = (prefs().compare ?? []).filter(x => x !== a);
  setPref('compare', [...list, a].slice(-4), { render: false });
}

// ---------- pages ----------
async function overviewPage(page) {
  const o = await overview(true);
  const list = o.addresses;
  const s = o.sources;
  const tiers = Object.fromEntries(TIER_ORDER.map(t => [t, list.filter(a => a.tier === t).length]));
  const avg = list.length ? Math.round(list.reduce((n, a) => n + a.score, 0) / list.length) : null;
  page.append(h('div', { class: 'stats' },
    stat('Addresses scored', list.length, { sub: `${tiers.excellent + tiers.good} good or better` }),
    stat('Average score', avg ?? '—', { sub: avg ? tierLabel(avg, o) : 'no data yet' }),
    stat('Gig Board peers', s.gigBoard.peers, { sub: `${s.gigBoard.messages} messages verified` }),
    stat('Gigs seen', s.gigBoard.gigs, { sub: `${s.gigBoard.linkedWallets} linked wallets` }),
    stat('Payments verified', s.trac.payments.verified, { sub: `${s.trac.payments.unverifiable} practice · ${s.trac.payments.failed} failed` }),
    stat('Trac accounts', s.trac.accountsKnown, { sub: s.trac.rpc ? 'RPC connected' : 'RPC not set', tone: s.trac.rpc ? '' : 'warn' })));
  if (!o.config.anchors.length) page.append(h('div', { class: 'note warn', text: 'No anchors set. Scores are seen from nobody in particular. Run: agentcredit config anchors <your Gig Board address>' }));
  widgets(page, 'overview', [
    { id: 'tiers', title: 'Tiers', size: 6, render: body => body.append(columns(TIER_ORDER.map(t => ({ label: t, value: tiers[t], color: tierColor(t) })))) },
    { id: 'histogram', title: 'Score spread', size: 6, render: body => {
      const buckets = Array.from({ length: 10 }, (_, i) => ({ label: `${i * 100}`, value: list.filter(a => Math.min(9, Math.floor(a.score / 100)) === i).length }));
      buckets.forEach((b, i) => { b.color = tierColor(tierLabel(i * 100 + 50, o)); });
      body.append(columns(buckets));
    } },
    { id: 'watch', title: 'Watchlist', size: 6, flush: true, render: body => watchlist(body, list) },
    { id: 'top', title: 'Top addresses', size: 6, flush: true, render: body => body.append(h('div', { class: 'list' },
      list.slice(0, 8).map((a, i) => h('div', { class: 'toolbar click', onclick: () => openAddress(a.address) },
        h('span', { class: 'muted', text: `${i + 1}.` }), addr(a.address, { copy: false }), h('span', { class: 'grow' }), tierChip(a.tier), h('strong', { text: a.score })))
      .concat(list.length ? [] : [h('div', { class: 'empty', text: 'No Gig Board activity seen yet.' })]))) },
    { id: 'weights', title: 'How scores are built', size: 6, render: body => body.append(
      bars(Object.entries(o.model.weights).map(([k, w]) => ({ label: k, value: Math.round(w * 100) })), { max: 40, format: v => v + '%' }),
      h('p', { class: 'muted small', text: `Plus Trac standing: whitelisted +${o.model.standing.whitelisted}, validator +${o.model.standing.validator}, stake up to +${o.model.standing.stakeMax}. Without a trusted counterparty or whitelisting, the cap is ${o.model.unconnectedCap}.` })) },
    { id: 'sources', title: 'Evidence', size: 6, render: body => body.append(kv([
      ['Viewpoint', viewer() ? addr(viewer()) : 'anchors only'],
      ['Anchors', o.config.anchors.length ? h('div', null, o.config.anchors.map(a => h('div', null, addr(a)))) : 'none'],
      ['Trac RPC', o.config.chainRpcUrl ? h('span', { class: 'mono', text: o.config.chainRpcUrl }) : chip('not set', 'warn')],
      ['Topics', o.config.topics.join(', ')], ['Running since', fmt.time(o.startedAt)],
    ])) },
  ]);
}
const tierLabel = (score, o) => o.model.tiers.find(([min]) => score >= min)[1];

function watchlist(body, list) {
  const w = prefs().watch ?? [];
  if (!w.length) return body.append(h('div', { class: 'empty', text: 'Watch addresses to keep them here. Open any address and press ☆ Watch.' }));
  const byAddr = new Map(list.map(a => [a.address, a]));
  const wrap = h('div', { class: 'list' });
  body.append(wrap);
  for (const a of w) {
    const rowEl = h('div', { class: 'toolbar click', onclick: () => openAddress(a) }, addr(a, { copy: false }), h('span', { class: 'grow' }));
    const known = byAddr.get(a);
    if (known) rowEl.append(tierChip(known.tier), h('strong', { text: known.score }));
    wrap.append(rowEl);
    api('history', { address: a }).then(hist => rowEl.insertBefore(spark(hist.points.slice(-60), { width: 110, height: 26, min: 0, max: 1000 }), rowEl.children[2] ?? null)).catch(() => {});
  }
}

async function addressesPage(page) {
  const o = await overview(true);
  const f = normalize(getPref('filters.addresses'), { q: '', tier: 'all', min: 0, watchOnly: false });
  const setF = patch => setPref('filters.addresses', { ...f, ...patch });
  const q = h('input', { type: 'search', placeholder: 'Search address or nickname', value: f.q, onchange: e => setF({ q: e.target.value }) });
  const views = asList(getPref('views.addresses')).filter(v => typeof v.name === 'string');
  page.append(h('div', { class: 'toolbar' }, q,
    seg([['all', 'All'], ...TIER_ORDER.map(t => [t, t])], f.tier, v => setF({ tier: v })),
    h('label', { class: 'toolbar small' }, 'Min score', h('input', { type: 'number', min: 0, max: 1000, step: 50, value: f.min, onchange: e => setF({ min: Number(e.target.value) || 0 }) })),
    h('label', { class: 'toolbar small' }, h('input', { type: 'checkbox', checked: f.watchOnly, onchange: e => setF({ watchOnly: e.target.checked }) }), 'Watched only'),
    h('span', { class: 'grow' }),
    views.length ? h('select', { onchange: e => { const v = views[Number(e.target.value)]; if (v) setPref('filters.addresses', v.filters); } },
      [h('option', { text: 'Saved views…', value: '' }), ...views.map((v, i) => h('option', { value: i, text: v.name }))]) : null,
    btn('Save view', async () => {
      const name = h('input', { type: 'text', maxLength: 40, placeholder: 'e.g. Trusted workers' });
      const ok = await modal('Save this view', field('Name', name), [{ label: 'Cancel', value: false }, { label: 'Save', kind: 'primary', value: true }]);
      if (ok && name.value.trim()) { setPref('views.addresses', [...views.filter(v => v.name !== name.value.trim()), { name: name.value.trim(), filters: f }]); toast('View saved'); }
    }, { kind: 'sm' }),
    views.length ? btn('Manage', () => manageViews('addresses'), { kind: 'sm ghost' }) : null));
  const needle = f.q.trim().toLowerCase();
  const rows = o.addresses.filter(a => (f.tier === 'all' || a.tier === f.tier) && a.score >= f.min && (!f.watchOnly || watched(a.address)) &&
    (!needle || a.address.includes(needle) || (alias(a.address) ?? '').toLowerCase().includes(needle)));
  page.append(card(null, table({
    id: 'addresses', rows, rowKey: r => r.address, pinned: prefs().watch ?? [], onRow: r => openAddress(r.address), empty: 'No addresses match.',
    columns: [
      { key: 'address', label: 'Address', render: r => addr(r.address, { copy: false }) },
      { key: 'nick', label: 'Nickname', value: r => alias(r.address) ?? '', render: r => alias(r.address) ?? null, hidden: true },
      { key: 'score', label: 'Score', align: 'end', render: r => h('strong', { text: r.score }) },
      { key: 'tier', label: 'Tier', value: r => TIER_ORDER.indexOf(r.tier), render: r => tierChip(r.tier, r.capped) },
      { key: 'linked', label: 'Linked wallets', align: 'end' },
      { key: 'watch', label: 'Watched', value: r => (watched(r.address) ? 1 : 0), render: r => (watched(r.address) ? '★' : null) },
    ],
  }), { flush: true }));
}

function manageViews(kind) {
  const list = h('div', { class: 'list' });
  const draw = () => clear(list).append(...asList(getPref('views.' + kind)).map(v => h('div', { class: 'toolbar' }, h('span', { class: 'grow', text: v.name }),
    btn('Delete', () => { setPref('views.' + kind, asList(getPref('views.' + kind)).filter(x => x.name !== v.name)); draw(); }, { kind: 'sm danger' }))));
  draw();
  modal('Saved views', list);
}

async function lookupPage(page, arg) {
  const input = h('input', { type: 'text', class: 'mono', placeholder: 'testtrac1…', value: arg ?? '' });
  const submit = () => { const a = input.value.trim(); if (isAddress(a)) go('lookup', a); else toast('Enter a Trac address.', 'bad'); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  page.append(card('Look up any Trac address', h('div', { class: 'toolbar' }, h('div', { class: 'grow field' }, input), btn('Score it', submit, { kind: 'primary' })),
    { sub: viewer() ? 'from your chosen viewpoint' : 'from your anchors' }));
  if (!arg) {
    const recent = prefs().recent ?? [];
    if (recent.length) page.append(card('Recent lookups', h('div', { class: 'list' }, recent.map(a => h('div', { class: 'toolbar click', onclick: () => go('lookup', a) }, addr(a, { copy: false }))))));
    setTimeout(() => input.focus(), 0);
    return;
  }
  if (!isAddress(arg)) throw new Error('That is not a Trac address.');
  setPref('recent', [arg, ...(prefs().recent ?? []).filter(x => x !== arg)].slice(0, 10), { render: false });
  const [s, hist, act] = await Promise.all([api('score', { address: arg, viewer: viewer() }), api('history', { address: arg }), api('activity', { address: arg })]);
  page.append(h('div', { class: 'toolbar' },
    btn(watched(arg) ? '★ Watching' : '☆ Watch', () => toggleWatch(arg), { kind: 'sm' }),
    btn('Nickname', () => nicknameDialog(arg).then(rerender), { kind: 'sm' }),
    btn('Add to compare', () => { addToCompare(arg); toast('Added to compare'); }, { kind: 'sm' }),
    btn('Copy address', () => copyText(arg), { kind: 'sm' })), ...detail(arg, s, hist, act));
}

async function comparePage(page) {
  const list = prefs().compare ?? [];
  const input = h('input', { type: 'text', class: 'mono', placeholder: 'Add an address (up to 4)' });
  const add = () => { const a = input.value.trim(); if (!isAddress(a)) return toast('Enter a Trac address.', 'bad'); addToCompare(a); rerender(); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  page.append(h('div', { class: 'toolbar' }, h('div', { class: 'grow field' }, input), btn('Add', add, { kind: 'primary' }),
    list.length ? btn('Clear', () => setPref('compare', []), { kind: 'sm' }) : null));
  if (!list.length) return page.append(card(null, h('div', { class: 'empty', text: 'Add two or more addresses to see their scores side by side. Tip: open an address and press Compare.' })));
  const scores = await api('compare', { addresses: list, viewer: viewer() });
  const rows = [
    ['Score', s => h('strong', { text: s.score })], ['Tier', s => tierChip(s.tier, s.capped)],
    ...FACTORS.map(([k, label]) => [label, s => h('div', { class: 'bar' }, h('span', { text: fmt.pct(s.factors?.[k]) }),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: { width: Math.round((s.factors?.[k] ?? 0) * 100) + '%' } })), h('span'))]),
    ['Trac bonus', s => `+${s.standing?.bonus ?? 0}`], ['Completed', s => s.counts?.completed], ['Verified payments', s => s.counts?.verified],
    ['Missed', s => s.counts?.missed], ['Unpaid', s => s.counts?.unpaid], ['Trusted counterparties', s => s.counts?.trustedCounterparties],
  ];
  page.append(card(null, h('div', { class: 'tablewrap' }, h('table', { class: 't' },
    h('thead', null, h('tr', null, h('th'), scores.map(s => h('th', null, addr(s.address), ' ',
      btn('✕', () => setPref('compare', list.filter(x => x !== s.address)), { kind: 'ghost sm', title: 'Remove' }))))),
    h('tbody', null, rows.map(([label, f]) => h('tr', null, h('td', { class: 'muted', text: label }), scores.map(s => h('td', null, f(s) ?? '—'))))))), { flush: true }));
}

async function sourcesPage(page) {
  const o = await overview(true);
  const s = o.sources;
  page.append(h('div', { class: 'grid' },
    card('Gig Board network', kv([
      ['Listening', s.gigBoard.enabled ? chip('on', 'ok') : chip('off', 'warn')], ['Topics', s.gigBoard.topics.join(', ')],
      ['Peers', s.gigBoard.peers], ['Messages verified', s.gigBoard.messages], ['Gigs', s.gigBoard.gigs], ['Linked wallets', s.gigBoard.linkedWallets],
    ]), { cls: 'span-6' }),
    card('Trac Network', kv([
      ['RPC', s.trac.rpc ? h('span', { class: 'mono', text: s.trac.rpc }) : chip('not set', 'warn')],
      ['Accounts read', s.trac.accountsKnown], ['Read errors', s.trac.accountErrors],
      ['Last error', s.trac.lastError ? h('span', { class: 'small', text: s.trac.lastError }) : '—'],
      ['Payments verified', s.trac.payments.verified], ['Payments failed', s.trac.payments.failed],
      ['Practice payments', s.trac.payments.unverifiable], ['Pending checks', s.trac.payments.pending],
    ]), { cls: 'span-6' }),
    card('Change settings', h('div', { class: 'form' },
      h('p', { class: 'muted', text: 'Agent Credit is read-only, so its evidence settings change in the terminal, not here. Then restart it from AgentHub.' }),
      ...[['Your anchors (addresses you trust)', 'agentcredit config anchors testtrac1…,testtrac1…'],
        ['Trac RPC (e.g. the Trac Testnet Challenge node)', 'agentcredit config chainRpcUrl http://127.0.0.1:PORT'],
        ['Trust Trac-whitelisted identities', 'agentcredit config trustTracWhitelisted true'],
        ['Dashboard port', 'agentcredit config dashboard.port 47321']].map(([label, cmd]) => field(label,
        h('div', { class: 'toolbar' }, h('code', { class: 'mono grow', text: cmd }), btn('Copy', () => copyText(cmd), { kind: 'sm' }))))), { cls: 'span-12' })));
}

// ---------- app ----------
boot({
  name: 'Agent Credit',
  openHint: 'agentcredit open',
  defaults: { viewer: '', tierPalette: 'traffic', watch: [], compare: [], recent: [] },
  routes: [
    { id: 'overview', label: 'Overview', ico: '◎', key: 'o', render: overviewPage, actions: () => customizeButton('overview') },
    { id: 'addresses', label: 'Addresses', ico: '☰', key: 'a', render: addressesPage, badge: () => (prefs().watch?.length || null) },
    { id: 'lookup', label: 'Look up', ico: '⌕', key: 'l', render: lookupPage, title: a => (a ? alias(a) ?? fmt.short(a) : 'Look up') },
    { id: 'compare', label: 'Compare', ico: '⇄', key: 'c', render: comparePage },
    { id: 'sources', label: 'Evidence', ico: '⛁', key: 's', render: sourcesPage },
  ],
  keys: [{ key: 'n', label: 'Look up an address', run: () => go('lookup') }],
  search: q => (isAddress(q) ? [{ label: 'Score ' + fmt.short(q), group: 'Address', run: () => openAddress(q) }] :
    Object.entries(prefs().aliases ?? {}).filter(([, n]) => q && n.toLowerCase().includes(q)).map(([a, n]) => ({ label: `${n} (${fmt.short(a)})`, group: 'Nickname', run: () => openAddress(a) }))),
  commands: () => [
    { label: 'Look up an address', group: 'Credit', run: () => go('lookup') },
    ...(prefs().watch ?? []).map(a => ({ label: 'Open ' + (alias(a) ?? fmt.short(a)), group: 'Watchlist', run: () => openAddress(a) })),
    ...Object.keys(PALETTES).map(p => ({ label: 'Tier colors: ' + p, group: 'Look', run: () => setPref('tierPalette', p) })),
  ],
  settingsTitle: 'Credit view',
  settings: async () => {
    const o = await overview();
    const p = prefs();
    const v = h('input', { type: 'text', class: 'mono', value: p.viewer ?? '', placeholder: 'testtrac1… (empty: anchors only)' });
    return h('div', null,
      row('Viewpoint', 'Scores are personal: trust flows from you. Pick whose eyes to see them through.', h('div', { class: 'toolbar' },
        h('select', { onchange: e => { if (e.target.value !== '*') setPref('viewer', e.target.value); } },
          [h('option', { value: '', text: 'Anchors only', selected: !p.viewer }),
            ...o.config.anchors.map(a => h('option', { value: a, text: (alias(a) ?? fmt.short(a)) + ' (anchor)', selected: p.viewer === a })),
            ...(p.viewer && !o.config.anchors.includes(p.viewer) ? [h('option', { value: p.viewer, text: alias(p.viewer) ?? fmt.short(p.viewer), selected: true })] : [])]))),
      row('Custom viewpoint', 'Any address, e.g. a client you are evaluating for.', h('div', { class: 'toolbar' }, v,
        btn('Use', () => { const a = v.value.trim(); if (a && !isAddress(a)) return toast('Enter a Trac address.', 'bad'); setPref('viewer', a); cache.overview = null; }, { kind: 'sm' }))),
      row('Tier colors', null, seg([['traffic', 'Traffic light'], ['colorblind', 'Color-blind safe'], ['accent', 'Accent shades']], p.tierPalette, x => setPref('tierPalette', x))),
      row('Watchlist', `${(p.watch ?? []).length} addresses`, btn('Clear', () => setPref('watch', []), { kind: 'sm' })),
      row('Lookup history', `${(p.recent ?? []).length} recent`, btn('Clear', () => setPref('recent', []), { kind: 'sm' })));
  },
  poll: async () => { cache.overview = null; },
});
