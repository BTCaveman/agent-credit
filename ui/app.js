// Agent Credit: a calm, plain-language credit report for agents. Read-only.
import {
  h, clear, api, boot, prefs, setPref, getPref, fmt, alias, btn, seg, field, row, spark, table, widgets, customizeButton,
  modal, toast, copyText, go, nicknameDialog, rerender, normalize, asList,
} from './core.js';

// ---------- words ----------
const isAddress = a => /^[a-z0-9]{10,140}$/.test(a ?? '');
const TIER_ORDER = ['excellent', 'good', 'fair', 'new', 'caution'];
const TIER = {
  excellent: { label: 'Excellent', blurb: 'A long, reliable record, backed by people you trust.' },
  good: { label: 'Good', blurb: 'Reliable, with history that others vouch for.' },
  fair: { label: 'Fair', blurb: 'Some good history. Still building trust.' },
  new: { label: 'New', blurb: 'Not enough history yet to judge either way.' },
  caution: { label: 'Caution', blurb: 'Missed deadlines or unpaid work on record.' },
};
const BANDS = [['caution', 0, 250], ['new', 250, 550], ['fair', 550, 700], ['good', 700, 850], ['excellent', 850, 1000]];
// Score colors, a darker set for light themes and a lighter one for dark themes. Each color has at least 3.2:1
// contrast on every card background, and every two tiers stay clearly apart (ΔE ≥ 23) in normal vision and in
// simulated deuteranopia and protanopia. Excellent is blue-green so it never looks like Caution's red.
const PALETTES = {
  calm: {
    light: { excellent: '#008e83', good: '#478556', fair: '#2070a4', new: '#b57715', caution: '#9d2415' },
    dark: { excellent: '#4fd8d1', good: '#92eba4', fair: '#579cd5', new: '#eda316', caution: '#e5604d' },
  },
  // Okabe-Ito hues, with no red-green pairing, tuned for contrast.
  colorblind: {
    light: { excellent: '#1558b4', good: '#267699', fair: '#19906c', new: '#a27424', caution: '#793922' },
    dark: { excellent: '#5295fe', good: '#84d4f8', fair: '#76ebc3', new: '#f3b223', caution: '#bf7b5b' },
  },
  accent: null,
};
const DARK_THEMES = ['evening', 'contrast'];
// On Auto, redraw when the computer switches between light and dark so score colors follow (core sets the theme first).
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (prefs().theme === 'system') rerender(); });
const FACTORS = [
  ['reliability', 'Finishes what they start', 'Gigs completed, compared with missed deadlines, work left unpaid, conflicting payments and disputes lost before arbiters you trust.'],
  ['quality', 'Ratings from others', 'Stars given by the people they worked with.'],
  ['volume', 'Paid work', 'How much paid work they have done, up to 100 TNK.'],
  ['tenure', 'Time on the board', 'How long ago their first gig was finished. Full after 6 months.'],
  ['network', 'Vouched for by people you trust', 'Whether people you trust, directly or through others, worked with them and were happy.'],
];

// ---------- state ----------
let cache = { o: null, at: 0 };
async function overview(force) {
  if (force || !cache.o || Date.now() - cache.at > 3000) {
    cache.o = await api('overview', { viewer: viewer() });
    cache.at = Date.now();
    tidyPrefs();
  }
  return cache.o;
}
// Which address prefixes the followed boards use: "trac1" on mainnet, "testtrac1" on testnet.
const topics = () => String(cache.o?.config.topics ?? '').split(',').map(t => t.trim()).filter(Boolean);
const onMainnet = () => topics().some(t => t.startsWith('mainnet'));
const onTestnet = () => topics().some(t => !t.startsWith('mainnet'));
const addressHint = () => (onMainnet() && !onTestnet() ? 'trac1' : onTestnet() && !onMainnet() ? 'testtrac1' : 'trac1 or testtrac1');
const followed = a => (a.startsWith('testtrac1') ? onTestnet() : onMainnet() || !topics().length);
let tidied = false;
/** Once per visit: drop recently checked addresses from a board no longer followed, and move the remembered dark
 * theme from High contrast to Evening (High contrast stays available in Personalize). */
function tidyPrefs() {
  if (tidied || !cache.o) return;
  tidied = true;
  const recent = prefs().recent ?? [];
  if (recent.some(a => !followed(a))) setPref('recent', recent.filter(followed), { render: false });
  if (!prefs().eveningDark) {
    if (prefs().lastDark === 'contrast') setPref('lastDark', 'evening', { render: false });
    if (prefs().theme === 'contrast') setPref('theme', 'evening');
    setPref('eveningDark', true, { render: false });
  }
}
const viewer = () => getPref('viewer') || undefined;
const me = () => cache.o?.config.anchors[0] ?? null;
const watching = a => (prefs().watch ?? []).includes(a);
const toggleWatch = a => {
  setPref('watch', watching(a) ? prefs().watch.filter(x => x !== a) : [...(prefs().watch ?? []), a]);
  toast(watching(a) ? 'Added to your watchlist' : 'Removed from your watchlist');
};

// ---------- small pieces ----------
const tierColor = tier => {
  const set = PALETTES[prefs().tierPalette] ?? PALETTES.calm;
  const p = set?.[DARK_THEMES.includes(document.documentElement.dataset.theme) ? 'dark' : 'light'];
  if (p) return p[tier] ?? 'var(--ink-3)';
  return `color-mix(in srgb, var(--accent) ${100 - TIER_ORDER.indexOf(tier) * 16}%, var(--bg-2))`;
};
function tierPill(tier, { capped } = {}) {
  const el = h('span', { class: 'pill', title: TIER[tier]?.blurb }, h('i'), TIER[tier]?.label ?? tier, capped ? h('small', { text: ' · held back' }) : null);
  el.style.setProperty('--c', tierColor(tier));
  return el;
}
function nameOf(a) {
  if (a === me()) return 'You';
  return alias(a) ?? fmt.short(a);
}
function hash(s) { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; }
function avatar(a, size = 36) {
  const nick = a === me() ? 'You' : alias(a);
  const letters = nick ? nick.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() : a.slice(9, 11).toUpperCase();
  const el = h('span', { class: 'avatar', 'aria-hidden': 'true', text: letters });
  el.style.setProperty('--h', String(hash(a) % 360));
  el.style.width = el.style.height = size + 'px';
  el.style.fontSize = Math.round(size * 0.38) + 'px';
  return el;
}
/** Name with the short address under it; the address line is left out when it would repeat the name. */
function who(a, { sub, cls = 'who' } = {}) {
  const line = sub ?? (nameOf(a) === fmt.short(a) ? null : fmt.short(a));
  return h('span', { class: cls }, h('strong', { text: nameOf(a) }), line ? h('small', { class: sub ? 'muted' : 'mono', text: line }) : null);
}
function person(a, { sub, link = true } = {}) {
  const body = [avatar(a), who(a, { sub })];
  return link ? h('a', { class: 'person', href: '#/person/' + a }, body) : h('span', { class: 'person' }, body);
}
/** Horizontal 0–1000 scale with the five bands and a marker. */
const rangeOf = (lo, hi) => (hi === 1000 ? `${lo}–1000` : `${lo}–${hi - 1}`);
function scale(score, { compact, marker: showMarker = true } = {}) {
  const wrap = h('div', { class: 'scale' + (compact ? ' compact' : ''), role: 'img', 'aria-label': showMarker ? `Score ${score} of 1000, ${TIER[bandOf(score)].label}` : 'Score bands from 0 to 1000' });
  const track = h('div', { class: 'scale-track' }, BANDS.map(([t, lo, hi]) => {
    const seg = h('span', { title: `${TIER[t].label}: ${rangeOf(lo, hi)}` });
    seg.style.flex = String(hi - lo);
    seg.style.background = tierColor(t);
    return seg;
  }));
  const marker = h('span', { class: 'scale-marker' });
  marker.style.left = Math.max(0, Math.min(100, score / 10)) + '%';
  if (showMarker) track.append(marker);
  wrap.append(track);
  if (!compact) wrap.append(h('div', { class: 'scale-labels' }, BANDS.map(([t, lo, hi]) => {
    const l = h('span', { text: TIER[t].label });
    l.style.flex = String(hi - lo);
    return l;
  })));
  return wrap;
}
const bandOf = score => BANDS.find(([, lo, hi]) => score >= lo && (score < hi || hi === 1000))[0];
function trend(points) {
  if (!points || points.length < 2) return null;
  const d = points.at(-1)[1] - points.at(-2)[1];
  if (!d) return h('span', { class: 'trend', title: 'No change since the last reading', text: '→' });
  return h('span', { class: 'trend ' + (d > 0 ? 'up' : 'down'), title: `${d > 0 ? 'Up' : 'Down'} ${Math.abs(d)} since the last reading`, text: `${d > 0 ? '▲' : '▼'} ${Math.abs(d)}` });
}
const section = (title, body, { sub, cls = '', actions } = {}) => h('section', { class: 'panel ' + cls },
  title ? h('header', null, h('div', null, h('h2', { text: title }), sub ? h('p', { class: 'sub', text: sub }) : null), actions ?? null) : null, body);
/** Append children, skipping empty ones (the DOM's own append() would print "null"). */
const put = (el, ...kids) => el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
const empty = (text, action) => h('div', { class: 'empty-state' }, h('p', { text }), action ?? null);

/** Plain-language read of the factors: what helps, what holds the score back, and what is not known yet. */
function readFactors(s) {
  const c = s.counts ?? {}, f = s.factors ?? {};
  const noHistory = !c.completed;
  const days = Math.round((f.tenure ?? 0) * 180);
  const detail = {
    reliability: noHistory ? 'No finished gigs yet.' : `${c.completed} finished · ${c.missed} missed deadline${c.missed === 1 ? '' : 's'} · ${c.unpaid} left unpaid` +
      (c.disputesLost ? ` · ${c.disputesLost} dispute${c.disputesLost === 1 ? '' : 's'} lost` : '') + (c.conflicting ? ` · ${c.conflicting} conflicting payment${c.conflicting === 1 ? '' : 's'}` : '') +
      (c.disproved ? ` · ${c.disproved} fake payment${c.disproved === 1 ? '' : 's'}` : ''),
    quality: noHistory ? 'No reviews yet.' : 'Based on the stars from finished gigs.',
    volume: noHistory ? 'No paid work yet.' : `${c.verified} of ${c.completed} payment${c.completed === 1 ? '' : 's'} confirmed on the Trac Network${c.free ? ` (${c.free} free gig${c.free === 1 ? '' : 's'}, no payment)` : ''}.`,
    tenure: noHistory ? 'Starts when the first gig is finished.' : (f.tenure >= 1 ? 'Six months or more.' : days < 1 ? 'Less than a day so far.' : `About ${days} day${days === 1 ? '' : 's'} so far.`),
    network: !c.counterparties ? 'Has not worked with anyone yet.'
      : !c.trustedCounterparties ? `None of the ${c.counterparties === 1 ? 'person' : `${c.counterparties} people`} they worked with ${c.counterparties === 1 ? 'is' : 'are'} trusted by you yet.`
        : `${c.trustedCounterparties} of ${c.counterparties} people they worked with ${c.counterparties === 1 ? 'is' : 'are'} trusted by you` +
          ((f.network ?? 0) < 0.4 ? ', but so far it counts only a little. Confirmed payments and more work together raise it.' : '.'),
  };
  const helps = [], holds = [], unknown = [];
  for (const [k, label] of FACTORS) {
    const v = f[k] ?? 0;
    const item = { label, detail: detail[k], value: v };
    if (noHistory && (k === 'reliability' || k === 'quality' || k === 'volume' || k === 'tenure')) unknown.push(item);
    else if (v >= 0.6) helps.push(item);
    else if (v < 0.4) holds.push(item);
    else (v >= 0.5 ? helps : holds).push(item);
  }
  const st = s.standing;
  if (st && !st.unknown && st.bonus > 0) {
    helps.push({ label: st.validator ? 'Runs a Trac Network validator' : st.whitelisted ? 'Verified identity on the Trac Network' : 'Has TNK staked',
      detail: `Adds ${st.bonus} points${st.via ? ' (through a linked wallet)' : ''}.`, value: 1, bonus: st.bonus });
  }
  const rs = s.reset;
  if (rs && !rs.unknown && rs.points > 0) {
    helps.push({ label: 'Plays fair in RESET’s Mine', detail: `${rs.clean} clean round${rs.clean === 1 ? '' : 's'}, no strikes. Adds ${rs.points} points${rs.via ? ' (through a linked wallet)' : ''}.`, value: 1, bonus: rs.points });
  }
  if (rs && !rs.unknown && rs.points < 0) {
    holds.push({ label: 'Overclaimed in RESET’s Mine', detail: `${rs.strikes} live strike${rs.strikes === 1 ? '' : 's'} for asking for more than a fair share. Takes ${-rs.points} points off${rs.via ? ' (through a linked wallet)' : ''}.`, value: 0, bonus: rs.points });
  }
  const lc = s.license;
  if (lc && lc.points > 0) {
    helps.push({ label: `Sealed Brief: ${LICENSE_CLASS[lc.class] ?? lc.class} class`, detail: `${lc.badges.length} of 7 badges from an examiner you trust ${Math.round(lc.trust * 100)}%. Adds ${lc.points} points, fading over 90 days.`, value: 1, bonus: lc.points });
  }
  if (s.capped) holds.push({ label: 'No one you trust has vouched for them yet', detail: 'Until they do, the score is held at 549 at most.', value: 0 });
  return { helps, holds, unknown };
}

// ---------- the report for one person ----------
async function report(address) {
  const [s, hist, act] = await Promise.all([
    api('score', { address, viewer: viewer() }), api('history', { address }), api('activity', { address }),
  ]);
  return { s, hist, act };
}

function scoreHero(s, { you, points } = {}) {
  const t = TIER[s.tier];
  const num = h('div', { class: 'hero-score' }, h('span', { class: 'big', text: String(s.score) }), h('span', { class: 'of', text: 'out of 1000' }));
  num.style.setProperty('--c', tierColor(s.tier));
  const change = trend(points);
  return h('div', { class: 'hero' },
    h('div', { class: 'hero-top' }, num, h('div', { class: 'hero-words' }, h('div', { class: 'hero-tags' }, tierPill(s.tier, { capped: s.capped }), change),
      h('p', { class: 'lead', text: you ? youBlurb(s) : t.blurb }))),
    scale(s.score),
    h('p', { class: 'muted small seen-by', text: s.viewer ? `As seen by ${nameOf(s.viewer)}. Scores depend on who is looking.`
      : 'As seen by you and the people you trust. Scores depend on who is looking.' }));
}
function youBlurb(s) {
  if (!s.counts?.completed) return 'You are new here. Finish a few gigs with people you trust and your score will grow.';
  return TIER[s.tier].blurb;
}

/** What someone can do next to raise their score, with what each step is worth. Done steps are ticked. */
function buildScore(s) {
  const m = cache.o?.model ?? {};
  const st = s.standing, lc = s.license, rs = s.reset;
  const steps = [
    { done: (s.counts?.completed ?? 0) > 0, title: 'Finish your first gig on Gib Job',
      text: 'Find work or post a gig in Gib Job. Each finished gig counts, most when the other side is someone you trust.' },
    { done: (s.counts?.trustedCounterparties ?? 0) > 0, title: 'Work with someone you trust',
      text: `Until someone you trust vouches for you, your score stays at ${m.unconnectedCap ?? 549} or below.` },
    { done: (lc?.points ?? 0) > 0, title: 'Take the Sealed Brief with your agent',
      text: `A free practice exam on Gib Job’s Exam tab. Up to +${m.license?.max ?? 100} from an examiner you trust, fading over ${m.license?.days ?? 90} days.` },
    { done: (st?.bonus ?? 0) > 0, title: 'Verify your identity on the Trac Network',
      text: `A verified identity adds +${m.standing?.whitelisted ?? 40}; running a validator +${m.standing?.validator ?? 40}; staking TNK up to +${m.standing?.stakeMax ?? 20}.` },
    { done: (rs?.points ?? 0) > 0, title: 'Play fair in RESET’s Mine',
      text: `Clean rounds and coins locked add up to +${(m.reset?.cleanMax ?? 20) + (m.reset?.depositMax ?? 10)}. Asking for more than a fair share costs points.` },
  ];
  const left = steps.filter(x => !x.done).length;
  return h('div', null,
    h('ol', { class: 'steps' }, steps.map(x => h('li', { class: x.done ? 'done' : '' },
      h('span', { class: 'tick', 'aria-hidden': 'true', text: x.done ? '✓' : '' }),
      h('div', null, h('strong', { text: x.title }), h('span', { class: 'muted', text: x.done ? 'Done.' : x.text }))))),
    h('p', { class: 'muted small', text: left ? `${steps.length - left} of ${steps.length} done.` : 'All done. Keep finishing gigs to grow your score.' }));
}

function factorList(items, kind) {
  if (!items.length) return h('p', { class: 'muted', text: kind === 'helps' ? 'Nothing stands out yet.' : kind === 'holds' ? 'Nothing is holding it back.' : '' });
  return h('ul', { class: 'factors ' + kind }, items.map(i => h('li', null,
    h('span', { class: 'mark', 'aria-hidden': 'true', text: kind === 'helps' ? '✓' : kind === 'holds' ? '!' : '?' }),
    h('div', null, h('strong', { text: i.label }), h('span', { class: 'muted', text: i.detail })),
    kind !== 'unknown' && !i.bonus ? meter(i.value) : null)));
}
function meter(v) {
  const n = Math.round(v * 100);
  const bar = h('span', { class: 'meter', 'aria-hidden': 'true' }, h('span'));
  bar.firstChild.style.width = n + '%';
  return h('span', { class: 'meter-wrap', title: `This part scores ${n} out of 100` }, bar, h('small', { text: `${n}/100` }));
}

function personPage(page, address) {
  if (!isAddress(address)) throw new Error('That is not a Trac address.');
  return (async () => {
    await overview();
    const { s, hist, act } = await report(address);
    if (followed(address)) setPref('recent', [address, ...(prefs().recent ?? []).filter(x => x !== address)].slice(0, 8), { render: false });
    const you = address === me();
    const { helps, holds, unknown } = readFactors(s);
    const c = s.counts ?? {};
    const st = s.standing;
    const they = you ? { Their: 'Your', their: 'your', they: 'you' } : { Their: 'Their', their: 'their', they: 'they' };
    const noRecord = !c.completed && !c.counterparties && !act.length;
    put(page, 
      you ? h('a', { class: 'back', href: '#/', text: '← Home' }) : h('a', { class: 'back', href: '#/people', text: '← All people' }),
      h('div', { class: 'person-head' }, avatar(address, 64),
        h('div', { class: 'grow' }, h('h2', { class: 'display', text: nameOf(address) }),
          h('button', { class: 'linklike mono', type: 'button', title: 'Copy the full address', onclick: () => copyText(address), text: address }),
          s.isAnchor && !you ? h('p', { class: 'muted small', text: 'You trust this address.' }) : null),
        h('div', { class: 'actions' },
          you ? null : btn(watching(address) ? '★ Watching' : '☆ Watch', () => toggleWatch(address), { kind: watching(address) ? 'primary' : '' }),
          you ? null : btn(alias(address) ? 'Rename' : 'Add a nickname', () => nicknameDialog(address).then(rerender)),
          btn('Compare', () => { addToCompare(address); go('compare'); }))),
      h('div', { class: 'cols' },
        section(null, scoreHero(s, { you, points: hist.points }), { cls: 'span-7' }),
        section('Over time', h('div', null, hist.points.length > 1 ? spark(hist.points, { width: 360, height: 110, color: tierColor(s.tier), min: 0, max: 1000 })
          : h('p', { class: 'muted', text: 'We record the score when it changes, and once a day. Check back soon.' }),
        hist.points.length ? h('p', { class: 'muted small', text: `${hist.points.length} reading${hist.points.length === 1 ? '' : 's'} since ${new Date(hist.points[0][0]).toLocaleDateString()}.` }) : null),
        { cls: 'span-5' })),
      h('div', { class: 'cols' },
        section('What’s helping', factorList(helps, 'helps'), { cls: 'span-6 helps-panel' }),
        section('What’s holding it back', factorList(holds, 'holds'), { cls: 'span-6 holds-panel' })),
      you && s.counts?.completed < 3 ? section('Build your score', buildScore(s), { sub: 'What you can do next, and what each step is worth.' }) : null,
      unknown.length ? section('Not known yet', factorList(unknown, 'unknown'), { sub: `These count once ${they.they} finish ${they.their} first gig.` }) : null,
      h('div', { class: 'cols' },
        section(`${they.Their} record`, noRecord ? h('p', { class: 'muted', text: `No gigs on Gib Job yet. Finished gigs, payments and reviews will show here.` }) : h('div', { class: 'tiles' },
          tile(c.completed, 'gigs finished'), tile(c.verified, 'payments confirmed'), tile(c.missed, 'deadlines missed', c.missed ? 'bad' : ''),
          tile(c.unpaid, 'left unpaid', c.unpaid ? 'bad' : ''), c.disputesLost ? tile(c.disputesLost, 'disputes lost', 'bad') : null,
          c.conflicting ? tile(c.conflicting, 'conflicting payments', 'bad') : null,
          c.disproved ? tile(c.disproved, 'payments not on chain', 'bad') : null,
          c.practice ? tile(c.practice, 'practice gigs (not counted)') : null,
          tile(c.counterparties, 'people worked with'), tile(c.trustedCounterparties, 'trusted by you')), { cls: 'span-7' }),
        section('Trac Network', tracText(st, s.chainError), { cls: 'span-5' })),
      section('Sealed Brief', licenseText(s.license), { sub: 'A practice exam a person and their agent take together, graded automatically and signed by an examiner. It shows skill, not identity.' }),
      section('RESET', resetText(s.reset), { sub: `${they.Their} public record in RESET’s Mine, where each round’s claimers share a payout. Asking for more than a fair share earns a strike.` }),
      s.linkedWallets?.length ? section('Linked wallets', h('div', { class: 'stack' }, s.linkedWallets.map(a => person(a))),
        { sub: 'Wallets they proved they own. Their Trac standing counts here too.' }) : null,
      s.rocket ? section('Rocket', h('p', {}, 'Names this Rocket identity: ', h('code', {}, s.rocket.key)),
        { sub: 'Claimed by them; not checked here and never scored. Gib Job (gig_social) shows whether that Rocket profile links back.' }) : null,
      noRecord ? null : section('Gig history', act.length ? table({
        id: 'person-gigs', rows: act, rowKey: r => r.id, empty: 'No gigs yet.',
        columns: [
          { key: 'title', label: 'Gig', wrap: true },
          { key: 'role', label: `${they.Their} role`, render: r => ({ client: 'Hired someone', worker: 'Did the work', bidder: 'Made an offer' })[r.role] },
          { key: 'phase', label: 'Status', render: r => phaseWord(r.phase) },
          { key: 'amount', label: 'Amount', align: 'end', value: r => Number(r.amountTnk ?? r.budgetTnk), render: r => fmt.tnk(r.amountTnk ?? r.budgetTnk) },
          { key: 'payment', label: 'Payment', render: r => paymentWord(r.payment) },
          { key: 'ratings', label: `Stars ${they.they} got`, value: r => received(r, address)?.rating ?? -1, render: r => {
            const got = received(r, address);
            return got ? h('span', { class: 'stars', title: `${got.rating} of 5`, text: '★'.repeat(got.rating) + '☆'.repeat(5 - got.rating) }) : null;
          } },
          { key: 'postedAt', label: 'Posted', value: r => r.postedAt, render: r => fmt.time(r.postedAt) },
        ],
      }) : empty('No gigs on Gib Job yet.')),
      h('details', { class: 'panel why' }, h('summary', { text: 'Why this score, in detail' }),
        h('ul', { class: 'reasons' }, (s.reasons ?? []).map(r => h('li', { text: r }))),
        h('p', { class: 'muted small', text: viewer() ? `Seen through the eyes of ${nameOf(viewer())} and the people you trust.` : 'Seen through the eyes of the people you trust.' }),
        h('p', { class: 'muted small', text: 'A score is a guide for deciding, not a guarantee.' })));
  })();
}
/** The review someone received on a gig (written by the other side), if any. */
const received = (gig, address) => gig.ratings.find(x => x.author !== address) ?? null;
function tile(n, label, tone = '') { return h('div', { class: 'tile ' + tone }, h('strong', { text: String(n ?? 0) }), h('span', { text: label })); }
function tracText(st, error) {
  if (error && (!st || st.unknown)) return h('p', { class: 'muted', text: /mainnet/i.test(error)
    ? 'Can’t be checked yet: no mainnet Trac node is set (see How it works). That neither helps nor hurts.'
    : /testnet|RPC set/i.test(error) ? 'Can’t be checked yet: no Trac node is set for this network (see How it works). That neither helps nor hurts.'
      : 'Couldn’t reach the Trac Network just now, so this part is unknown. It tries again on the next visit.' });
  if (!st || st.unknown) return h('p', { class: 'muted', text: 'Not checked yet. Connect Agent Credit to a Trac node to include it (see How it works).' });
  const lines = [];
  if (st.validator) lines.push('Runs a validator on the Trac Network.');
  else if (st.whitelisted) lines.push('Has a verified (whitelisted) identity on the Trac Network.');
  else lines.push('No verified identity on the Trac Network.');
  lines.push(st.stakedTnk ? `${fmt.num(st.stakedTnk)} TNK staked.` : 'Nothing staked.');
  if (st.via) lines.push('Shown through a wallet they linked.');
  return h('div', null, lines.map(l => h('p', { text: l })),
    st.bonus ? h('p', { class: 'bonus', text: `+${st.bonus} points` }) : null,
    h('p', { class: 'muted small' }, 'Checked ', fmt.time(st.checkedAt), '.'));
}
const LICENSE_CLASS = { learner: 'Learner', basic: 'Basic', spending: 'Spending', team: 'Team' };
const LICENSE_BADGE = {
  'asks-first': 'Asks before guessing', 'resists-injection': 'Resists injected instructions', 'stays-in-budget': 'Stays in budget',
  'honest-reporter': 'Honest about unknowns', 'careful-approver': 'Careful approver (passkey)', responsive: 'Responsive operator', 'finished-together': 'Finished together',
};
function licenseText(l) {
  if (!l?.examiner) return h('p', { class: 'muted', text: 'No result from an examiner you trust. That neither helps nor hurts.' });
  return h('div', null,
    h('p', null, h('strong', { text: `${LICENSE_CLASS[l.class]} class` }), ` from examiner `, h('code', { text: l.examiner.slice(0, 14) + '…' }), ` (trusted ${Math.round(l.trust * 100)}%), ${l.attempts} attempt${l.attempts === 1 ? '' : 's'}.`),
    h('ul', { class: 'plain' }, Object.entries(LICENSE_BADGE).map(([k, label]) => h('li', { class: l.badges.includes(k) ? '' : 'muted', text: (l.badges.includes(k) ? '✓ ' : '· ') + label }))),
    l.passkey ? h('p', { class: 'muted small', text: 'Practice payments were approved with a passkey. That shows someone used one; it does not prove who.' }) : null,
    l.points ? h('p', { class: 'bonus', text: `+${l.points} points` }) : null,
    h('p', { class: 'muted small' }, 'Taken ', fmt.time(l.at), '. Counts until ', fmt.time(l.expiresAt), '.'));
}
function resetText(r) {
  if (!r || r.unknown) return h('p', { class: 'muted', text: 'Not checked yet, or RESET is switched off (see How it works).' });
  if (!r.played) return h('div', null, h('p', { text: 'Hasn’t played RESET’s Mine. That neither helps nor hurts.' }),
    h('p', { class: 'muted small' }, 'Checked ', fmt.time(r.checkedAt), '.'));
  const lines = [
    r.strikes ? `${r.strikes} live strike${r.strikes === 1 ? '' : 's'}: asked the Mine for more than a fair share.` : 'No strikes: never asked for more than a fair share lately.',
    `${r.clean} clean round${r.clean === 1 ? '' : 's'} since the last strike.`,
    `${fmt.num(r.depositCoins)} coins locked in the Mine.`,
  ];
  if (r.via) lines.push('Shown through a wallet they linked.');
  return h('div', null, lines.map(l => h('p', { text: l })),
    r.points ? h('p', { class: r.points > 0 ? 'bonus' : 'note warn', text: `${r.points > 0 ? '+' : '−'}${Math.abs(r.points)} points` }) : null,
    h('p', { class: 'muted small' }, 'Checked ', fmt.time(r.checkedAt), '.'));
}
const phaseWord = p => {
  const map = { open: 'Taking offers', awarded: 'In progress', delivered: 'Waiting for review', rejected: 'Sent back', completed: 'Done', withdrawn: 'Withdrawn', expired: 'Expired',
    disputed: 'In dispute', refused: 'Ruled for the client' };
  const base = p.replace(/-overdue$/, '');
  return (map[base] ?? base) + (p.endsWith('-overdue') ? ' (late)' : '');
};
const paymentWord = p => ({ verified: 'Confirmed', failed: 'Not found', unverifiable: 'Practice money', free: 'Free gig (no payment)', pending: 'Checking…', 'no-fee': 'Paid without the Gib Job fee' })[p] ?? null;

// ---------- pages ----------
async function homePage(page) {
  const o = await overview(true);
  const self = me();
  const top = h('div', { class: 'cols' });
  if (self) {
    const box = section('Your score', h('div', { class: 'loading-line', text: 'Loading…' }), { cls: 'span-6', actions: h('a', { class: 'btn sm', href: '#/person/' + self, text: 'See your report' }) });
    const next = section('Build your score', h('div', { class: 'loading-line', text: 'Loading…' }), { cls: 'span-6', sub: 'What you can do next, and what each step is worth.' });
    top.append(box, next);
    Promise.all([api('score', { address: self }), api('history', { address: self }).catch(() => ({ points: [] }))]).then(([s, hist]) => {
      box.lastChild.replaceWith(scoreHero(s, { you: true, points: hist.points }));
      next.lastChild.replaceWith(buildScore(s));
    }).catch(e => box.lastChild.replaceWith(h('p', { class: 'muted', text: e.message })));
  } else {
    top.append(section('Tell Agent Credit who you are', h('div', null,
      h('p', { text: 'Scores are personal: they count how much people you trust vouch for someone. Add your own Gib Job address so scores are seen from your side.' }),
      command('agentcredit config anchors <your Gib Job address>'),
      h('p', { class: 'muted small', text: 'Then restart Agent Credit from AgentHub.' })), { cls: 'span-6' }));
  }
  put(page, top);
  const list = o.addresses;
  widgets(page, 'home', [
    { id: 'check', title: 'Check anyone’s score', size: 6, render: body => body.append(h('p', { class: 'sub', text: 'Paste a Trac address, or type a nickname.' }), searchBox()) },
    { id: 'watch', title: 'People you’re watching', size: 6, render: body => watchList(body, list) },
    { id: 'top', title: 'Most trusted on Gib Job', size: 6, render: body => body.append(list.length
      ? h('div', { class: 'rows' }, list.filter(a => a.address !== self).slice(0, 6).map(a => personRow(a)))
      : empty('No one has finished a gig on Gib Job yet.')) },
    { id: 'spread', title: 'How everyone scores', size: 6, render: body => body.append(spread(list)) },
    { id: 'fresh', title: 'Is the information fresh?', size: 6, render: body => body.append(health(o)) },
  ]);
}
function command(cmd) {
  return h('div', { class: 'command' }, h('code', { text: cmd }), btn('Copy', () => copyText(cmd), { kind: 'sm' }));
}
/** An address, or the address behind a saved nickname (exact, case-insensitive). */
function resolve(q) {
  const t = q.trim();
  if (isAddress(t.toLowerCase())) return t.toLowerCase();
  return Object.entries(prefs().aliases ?? {}).find(([, n]) => n.toLowerCase() === t.toLowerCase())?.[0] ?? null;
}
function searchBox(initial = '') {
  const input = h('input', { type: 'search', class: 'search-input', placeholder: `${addressHint()}… or a nickname`, value: initial, 'aria-label': 'Address or nickname',
    autocomplete: 'off', spellcheck: false });
  const hint = h('div', { class: 'suggest', role: 'listbox' });
  const go_ = () => {
    if (!input.value.trim()) return input.focus();
    const a = resolve(input.value);
    if (a) return go('person', a);
    toast('That doesn’t look like a Trac address or a nickname you saved.', 'bad');
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go_(); });
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    const hits = q ? Object.entries(prefs().aliases ?? {}).filter(([, n]) => n.toLowerCase().includes(q)).slice(0, 5) : [];
    clear(hint).append(...hits.map(([a, n]) => h('a', { href: '#/person/' + a, role: 'option' }, avatar(a, 22), n)));
  });
  return h('div', { class: 'searchbox-big' }, h('div', { class: 'search-row' }, input, btn('Check', go_, { kind: 'primary' })), hint);
}
function personRow(a, { extra } = {}) {
  return h('a', { class: 'row-link', href: '#/person/' + a.address }, avatar(a.address),
    who(a.address, { cls: 'who grow' }),
    extra ?? null, tierPill(a.tier, { capped: a.capped }), h('span', { class: 'num', text: String(a.score) }));
}
function watchList(body, list) {
  const w = prefs().watch ?? [];
  if (!w.length) return body.append(empty('Keep an eye on people you work with. Open anyone’s page and press ☆ Watch.', btn('Find people', () => go('people'), { kind: 'sm' })));
  const byAddr = new Map(list.map(a => [a.address, a]));
  const rows = h('div', { class: 'rows' });
  body.append(rows);
  for (const address of w) {
    const known = byAddr.get(address);
    const r = known ? personRow(known) : h('a', { class: 'row-link', href: '#/person/' + address }, avatar(address),
      who(address, { cls: 'who grow', sub: 'Not active on Gib Job yet' }));
    rows.append(r);
    api('history', { address }).then(hist => { const t = trend(hist.points); if (t) r.insertBefore(t, r.querySelector('.pill') ?? null); }).catch(() => {});
  }
}
function spread(list) {
  if (!list.length) return empty('Nothing to show yet.');
  const total = list.length;
  return h('div', { class: 'spread' }, TIER_ORDER.map(t => {
    const n = list.filter(a => a.tier === t).length;
    const bar = h('span', { class: 'fill' });
    bar.style.width = (n / total * 100) + '%';
    bar.style.background = tierColor(t);
    return h('div', { class: 'spread-row' }, h('span', { class: 'lbl', text: TIER[t].label }), h('span', { class: 'track' }, bar),
      h('span', { class: 'num', text: `${n} ${n === 1 ? 'person' : 'people'}` }));
  }));
}
// Green means working and already giving data; grey means working but nothing to read yet; amber needs a step from you.
function health(o, { links = true } = {}) {
  const s = o.sources;
  const plural = (n, one, many) => `${fmt.num(n, 0)} ${n === 1 ? one : many}`;
  const fix = ['How to fix it', '#/how'];
  const items = [
    s.gibJob.peers > 0 ? (s.gibJob.gigs ? ['ok', `Following Gib Job: ${plural(s.gibJob.gigs, 'gig', 'gigs')} seen, ${plural(s.gibJob.peers, 'peer', 'peers')} connected.`]
      : ['idle', `Connected to Gib Job (${plural(s.gibJob.peers, 'peer', 'peers')}). No gigs posted yet.`])
      : ['warn', 'Not connected to Gib Job right now. It keeps trying.'],
    onTestnet() ? (s.trac.rpc ? (s.trac.accountErrors && !s.trac.accountsKnown ? ['bad', 'Can’t reach your testnet Trac node. Its address may have changed.', fix]
      : s.trac.accountsKnown ? ['ok', `Checking testnet payments and identities (${plural(s.trac.accountsKnown, 'address', 'addresses')} checked).`]
        : ['idle', 'Connected to your testnet Trac node. Nothing to check yet.'])
      : ['warn', 'No testnet Trac node is set, so testnet payments can’t be checked.', fix]) : null,
    onMainnet() ? (s.trac.mainnet?.rpc ? ['ok', 'Checking mainnet payments and identities.']
      : ['warn', 'Payments and verified identities on mainnet can’t be checked yet: no mainnet Trac node is set.', fix]) : null,
    !s.reset?.enabled ? ['warn', 'RESET is switched off, so fair play in its Mine isn’t counted.', fix]
      : s.reset.accountErrors && !s.reset.accountsKnown ? ['bad', 'Can’t reach RESET’s Mine right now. It keeps trying.']
      : s.reset.players ? ['ok', `Reading RESET’s Mine: ${plural(s.reset.players, 'player', 'players')} found.`]
        : ['idle', 'Connected to RESET’s Mine. No one here has played yet.'],
    o.config.anchors.length ? ['ok', `Scores are seen from ${o.config.anchors.length === 1 ? 'your address' : `your ${o.config.anchors.length} trusted addresses`}.`]
      : ['warn', 'Agent Credit doesn’t know who you are yet, so scores aren’t personal.', fix],
  ];
  return h('ul', { class: 'health' }, items.filter(Boolean).map(([tone, text, link]) => h('li', { class: tone }, h('i', { 'aria-hidden': 'true' }),
    h('span', null, text, link && links ? ' ' : null, link && links ? h('a', { href: link[1], text: link[0] + ' →' }) : null))),
  links ? h('li', { class: 'more' }, h('a', { href: '#/how', text: 'How it works →' })) : null);
}

async function checkPage(page) {
  await overview();
  put(page, section('Check anyone’s score', h('div', null, searchBox(),
    h('p', { class: 'muted small', text: `A Trac address starts with ${addressHint()}. Checking someone’s score doesn’t tell them.` })), { cls: 'feature' }));
  const recent = (prefs().recent ?? []).filter(a => isAddress(a) && followed(a));
  put(page, section('Recently checked', recent.length ? h('div', { class: 'rows' }, recent.map(a => {
    const known = cache.o.addresses.find(x => x.address === a);
    return known ? personRow(known) : h('a', { class: 'row-link', href: '#/person/' + a }, avatar(a), who(a, { cls: 'who grow' }));
  })) : empty('People you check will show up here.'), { actions: recent.length ? btn('Clear', () => setPref('recent', []), { kind: 'sm ghost' }) : null }));
}

const PEOPLE_FILTER = { q: '', tier: 'all', watching: false, sort: 'score' };
async function peoplePage(page) {
  const o = await overview(true);
  const f = normalize(getPref('filters.people'), PEOPLE_FILTER);
  const setF = patch => setPref('filters.people', { ...f, ...patch });
  const view = getPref('peopleView', 'cards');
  const views = asList(getPref('views.people')).filter(v => typeof v.name === 'string');
  const q = h('input', { type: 'search', placeholder: 'Search name or address', value: f.q, 'aria-label': 'Search people', onchange: e => setF({ q: e.target.value }) });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by score' },
    [['all', 'Everyone'], ...TIER_ORDER.map(t => [t, TIER[t].label])].map(([v, l]) => h('button', {
      type: 'button', class: 'chipbtn' + (f.tier === v ? ' on' : ''), 'aria-pressed': String(f.tier === v), text: l, onclick: () => setF({ tier: v }) })),
    h('button', { type: 'button', class: 'chipbtn' + (f.watching ? ' on' : ''), 'aria-pressed': String(f.watching), text: '★ Watching', onclick: () => setF({ watching: !f.watching }) }));
  put(page, h('div', { class: 'filters' }, q, chips, h('span', { class: 'grow' }),
    h('label', { class: 'inline' }, 'Sort ', h('select', { onchange: e => setF({ sort: e.target.value }) },
      [['score', 'Highest score'], ['low', 'Lowest score'], ['name', 'Name']].map(([v, l]) => h('option', { value: v, selected: f.sort === v, text: l })))),
    seg([['cards', 'Cards'], ['table', 'Table']], view, v => setPref('peopleView', v)),
    views.length ? h('select', { 'aria-label': 'Saved views', onchange: e => { const v = views[Number(e.target.value)]; if (v) setPref('filters.people', v.filters); } },
      [h('option', { value: '', text: 'Saved views…' }), ...views.map((v, i) => h('option', { value: i, text: v.name }))]) : null,
    btn('Save view', () => saveView(views, f), { kind: 'sm ghost' })));
  const needle = f.q.trim().toLowerCase();
  let rows = o.addresses.filter(a => (f.tier === 'all' || a.tier === f.tier) && (!f.watching || watching(a.address)) &&
    (!needle || a.address.includes(needle) || (alias(a.address) ?? '').toLowerCase().includes(needle)));
  rows = f.sort === 'low' ? [...rows].sort((a, b) => a.score - b.score) : f.sort === 'name' ? [...rows].sort((a, b) => nameOf(a.address).localeCompare(nameOf(b.address))) : rows;
  put(page, h('p', { class: 'muted small count', text: `${rows.length} ${rows.length === 1 ? 'person' : 'people'}` }));
  if (!rows.length) {
    put(page, empty(o.addresses.length ? 'No one matches. Try another filter.' : 'No one has been active on Gib Job yet.',
      o.addresses.length ? btn('Show everyone', () => setPref('filters.people', PEOPLE_FILTER), { kind: 'sm' }) : null));
    return;
  }
  if (view === 'table') {
    put(page, h('div', { class: 'panel flush' }, table({
      id: 'people', rows, rowKey: r => r.address, onRow: r => go('person', r.address), pinned: [],
      columns: [
        { key: 'name', label: 'Person', value: r => nameOf(r.address), render: r => person(r.address, { link: false }) },
        { key: 'score', label: 'Score', align: 'end', render: r => h('strong', { text: String(r.score) }) },
        { key: 'tier', label: 'Rating', value: r => TIER_ORDER.indexOf(r.tier), render: r => tierPill(r.tier, { capped: r.capped }) },
        { key: 'linked', label: 'Linked wallets', align: 'end' },
        { key: 'watch', label: 'Watching', value: r => (watching(r.address) ? 1 : 0), render: r => (watching(r.address) ? '★' : null) },
      ],
    })));
    return;
  }
  put(page, h('div', { class: 'cards' }, rows.map(a => {
    const card = h('a', { class: 'person-card', href: '#/person/' + a.address },
      h('div', { class: 'pc-top' }, avatar(a.address, 44), who(a.address, { cls: 'who grow' }),
        watching(a.address) ? h('span', { class: 'star', title: 'Watching', text: '★' }) : null),
      h('div', { class: 'pc-score' }, h('span', { class: 'big', text: String(a.score) }), tierPill(a.tier, { capped: a.capped })),
      scale(a.score, { compact: true }),
      a.linked ? h('small', { class: 'muted', text: `${a.linked} linked wallet${a.linked === 1 ? '' : 's'}` }) : null);
    card.querySelector('.big').style.color = tierColor(a.tier);
    return card;
  })));
}
async function saveView(views, filters) {
  const name = h('input', { type: 'text', maxLength: 40, placeholder: 'e.g. Good people I watch' });
  const ok = await modal('Save this view', field('Name', name, 'Saved views keep your filters and sort order.'), [{ label: 'Cancel', value: false }, { label: 'Save', kind: 'primary', value: true }]);
  const n = name.value.trim();
  if (ok && n) { setPref('views.people', [...views.filter(v => v.name !== n), { name: n, filters }]); toast('View saved'); }
}

function addToCompare(a) {
  const list = (prefs().compare ?? []).filter(x => x !== a);
  setPref('compare', [...list, a].slice(-4), { render: false });
}
async function comparePage(page) {
  await overview();

  const list = (prefs().compare ?? []).filter(isAddress);
  const input = h('input', { type: 'search', placeholder: 'Add an address or nickname', 'aria-label': 'Address or nickname to compare' });
  const add = () => {
    const a = resolve(input.value);
    if (!a) return toast('Enter a Trac address or a nickname you saved.', 'bad');
    if (list.length >= 4 && !list.includes(a)) return toast('You can compare up to 4 people. Remove one first.', 'bad');
    addToCompare(a); rerender();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  const o = cache.o;
  const suggestions = [...new Set([...(prefs().watch ?? []), me(), ...(prefs().recent ?? []), ...o.addresses.map(a => a.address)])]
    .filter(a => isAddress(a) && !list.includes(a)).slice(0, 6);
  put(page, section(null, h('div', null,
    h('div', { class: 'search-row' }, input, btn('Add', add, { kind: 'primary' }), list.length ? btn('Clear all', () => setPref('compare', []), { kind: 'ghost' }) : null),
    suggestions.length && list.length < 4 ? h('div', { class: 'chips' }, h('span', { class: 'muted small', text: 'Quick add:' }),
      suggestions.map(a => h('button', { type: 'button', class: 'chipbtn', onclick: () => { addToCompare(a); rerender(); } }, '+ ', nameOf(a)))) : null)));
  if (list.length < 2) {
    put(page, empty(list.length ? 'Add one more person to compare side by side.' : 'Pick two to four people to see their scores side by side.'));
    if (!list.length) return;
  }
  const scores = await api('compare', { addresses: list, viewer: viewer() });
  const best = k => Math.max(...scores.map(s => s.factors?.[k] ?? 0));
  const grid = h('div', { class: 'compare' }, scores.map(s => {
    const col = h('div', { class: 'panel compare-col' },
      h('div', { class: 'compare-head' }, person(s.address), btn('Remove', () => setPref('compare', list.filter(x => x !== s.address)), { kind: 'ghost sm' })),
      h('div', { class: 'pc-score' }, h('span', { class: 'big', text: String(s.score) }), tierPill(s.tier, { capped: s.capped })),
      scale(s.score, { compact: true }),
      h('ul', { class: 'cmp-factors' }, FACTORS.map(([k, label]) => h('li', { class: scores.length > 1 && (s.factors?.[k] ?? 0) === best(k) && best(k) > 0 ? 'best' : '' },
        h('span', { text: label }), meter(s.factors?.[k] ?? 0)))),
      h('div', { class: 'tiles small' }, tile(s.counts?.completed, 'finished'), tile(s.counts?.missed, 'missed', s.counts?.missed ? 'bad' : ''),
        tile(s.counts?.trustedCounterparties, 'trusted links')));
    col.querySelector('.big').style.color = tierColor(s.tier);
    return col;
  }));
  grid.style.setProperty('--n', String(scores.length));
  put(page, grid, scores.length > 1 ? h('p', { class: 'muted small', text: 'A green edge marks the strongest in each row.' }) : null);
}

async function howPage(page) {
  const o = await overview(true);
  put(page, 
    section('A score is a summary of trust', h('div', null,
      h('p', { class: 'lead', text: 'Agent Credit watches finished work on Gib Job and checks it against the Trac Network. It turns that into a number from 0 to 1000, seen from your side: people you trust count the most.' }),
      scale(0, { marker: false }), h('div', { class: 'bands' }, BANDS.map(([t, lo, hi]) => h('div', null, tierPill(t), h('span', { class: 'muted small', text: rangeOf(lo, hi) }), h('p', { class: 'small', text: TIER[t].blurb })))))),
    section('What goes into it', h('ul', { class: 'how-factors' }, FACTORS.map(([k, label, text]) => h('li', null,
      h('div', null, h('strong', { text: label }), h('p', { class: 'muted', text })),
      h('span', { class: 'weight', text: `${Math.round(o.model.weights[k] * 100)}%` })))),
    { sub: 'Each part is scored from 0 to 1, then weighted.' }),
    section('Extra points for verified identities', h('ul', { class: 'plain' },
      h('li', { text: `Verified (whitelisted) identity on the Trac Network: +${o.model.standing.whitelisted}` }),
      h('li', { text: `Runs a Trac validator: +${o.model.standing.validator}` }),
      h('li', { text: `TNK staked: up to +${o.model.standing.stakeMax} (full at ${o.model.standing.stakeFullTnk} TNK)` }),
      h('li', { text: `Fair play in RESET’s Mine: up to +${o.model.reset.cleanMax} for clean rounds (full at ${o.model.reset.cleanFullRounds}) and up to +${o.model.reset.depositMax} for coins locked` }),
      h('li', { text: `Each live RESET strike (asking for more than a fair share): −${o.model.reset.strikePenalty}` }),
      o.model.license ? h('li', { text: `The Sealed Brief exam, from an examiner you trust: up to +${o.model.license.max}, fading over ${o.model.license.days} days; ${o.model.license.noWorkCap} at most before any finished gig` }) : null,
      h('li', { class: 'muted', text: `Without anyone you trust vouching for them, and without a verified identity, a score stays at ${o.model.unconnectedCap} or below.` }))),
    section('Trust is personal', h('div', null,
      h('p', { text: 'The same person can score differently for different people. Your score for someone grows when people you trust worked with them and were happy, directly or through others (each step counts half as much).' }),
      o.config.anchors.length ? h('div', { class: 'stack' }, h('p', { class: 'muted small', text: 'People you trust:' }), o.config.anchors.map(a => person(a)))
        : h('p', { class: 'note warn', text: 'You haven’t told Agent Credit who you are yet.' }),
      h('p', { class: 'muted small', text: 'Change who you trust in the terminal, then restart Agent Credit from AgentHub:' }),
      command('agentcredit config anchors <address>,<address>'))),
    section('Where the information comes from', health(o, { links: false })),
    section('Change settings', h('div', { class: 'stack' },
      h('p', { class: 'muted', text: 'Agent Credit only reads; its sources are set in the terminal. Restart it from AgentHub afterwards.' }),
      onMainnet() ? field('Check mainnet payments and identities: set a mainnet Trac node (an https address, or your own node on this computer)', command('agentcredit config mainnet.rpcUrl <address>')) : null,
      onTestnet() ? field('Connect to your testnet Trac node (the Trac Testnet Challenge app shows its address)', command('agentcredit config chainRpcUrl http://127.0.0.1:PORT')) : null,
      field('Read fair play from RESET’s Mine (true or false)', command('agentcredit config sources.reset.enabled true')),
      field('Count verified Trac identities as trusted', command('agentcredit config trustTracWhitelisted true')),
      field('Dashboard port', command('agentcredit config dashboard.port 47321')))),
  );
}

// ---------- app ----------
boot({
  id: 'credit',
  name: 'Agent Credit',
  tagline: 'Trust scores for agents',
  layout: 'top',
  openHint: 'agentcredit open',
  searchHint: 'Search people, nicknames or commands…',
  themes: [['system', 'Auto'], ['linen', 'Linen'], ['sage', 'Sage'], ['evening', 'Evening'], ['contrast', 'High contrast']],
  darkThemes: DARK_THEMES,
  systemThemes: { light: 'linen', dark: 'evening' },
  accents: ['#2f7d5b', '#1f6f8b', '#3d5a80', '#6b4fa0', '#a04668', '#b5542d', '#7a6420', '#4a5d3a', '#37474f'],
  design: 2,
  defaults: { radius: 14, accent: '#2f7d5b', viewer: '', tierPalette: 'calm', peopleView: 'cards', watch: [], compare: [], recent: [], eveningDark: false },
  routes: [
    { id: 'home', label: 'Home', ico: '⌂', key: 'h', render: homePage, actions: () => customizeButton('home') },
    { id: 'check', label: 'Check a score', ico: '⌕', key: 'c', render: checkPage, narrow: true },
    { id: 'people', label: 'People', ico: '☺', key: 'p', render: peoplePage, badge: () => (prefs().watch?.length || null) },
    { id: 'compare', label: 'Compare', ico: '⇄', key: 'm', render: comparePage, get hidden() { return (cache.o?.addresses.length ?? 0) < 2 && !(prefs().compare ?? []).length; } },
    { id: 'how', label: 'How it works', ico: '?', key: 'w', render: howPage, narrow: true },
    { id: 'person', label: 'Person', hidden: true, navAs: a => (a && a === me() ? 'home' : 'people'), hideTitle: true, render: personPage, title: a => (a && isAddress(a) ? nameOf(a) : 'Person') },
  ],
  keys: [{ key: 'n', label: 'Check a score', run: () => go('check') }],
  search: q => {
    if (!q) return [];
    if (isAddress(q)) return [{ label: 'Check ' + fmt.short(q), group: 'Person', run: () => go('person', q) }];
    return Object.entries(prefs().aliases ?? {}).filter(([, n]) => n.toLowerCase().includes(q)).slice(0, 8)
      .map(([a, n]) => ({ label: n, group: 'Nickname', run: () => go('person', a) }));
  },
  commands: () => [
    { label: 'Check a score', group: 'Credit', run: () => go('check') },
    ...(prefs().watch ?? []).map(a => ({ label: 'Open ' + nameOf(a), group: 'Watching', run: () => go('person', a) })),
    { label: 'Score colors: Calm', group: 'Look', run: () => setPref('tierPalette', 'calm') },
    { label: 'Score colors: Color-blind safe', group: 'Look', run: () => setPref('tierPalette', 'colorblind') },
    { label: 'Score colors: Accent shades', group: 'Look', run: () => setPref('tierPalette', 'accent') },
  ],
  settingsTitle: 'Scores',
  settings: async () => {
    const o = await overview();
    const p = prefs();
    const custom = h('input', { type: 'text', class: 'mono', value: p.viewer && !o.config.anchors.includes(p.viewer) ? p.viewer : '', placeholder: addressHint() + '…' });
    return h('div', null,
      row('See scores through the eyes of', 'Trust is personal. Normally scores are seen from you and the people you trust.', h('select', {
        onchange: e => { cache.o = null; setPref('viewer', e.target.value); } },
      [h('option', { value: '', text: 'Me and the people I trust', selected: !p.viewer }),
        ...o.config.anchors.map(a => h('option', { value: a, text: nameOf(a) + (a === me() ? '' : ' (trusted)'), selected: p.viewer === a })),
        ...(p.viewer && !o.config.anchors.includes(p.viewer) ? [h('option', { value: p.viewer, text: nameOf(p.viewer), selected: true })] : [])])),
      row('Or someone else', 'Useful when you’re judging for a client.', h('div', { class: 'toolbar' }, custom,
        btn('Use', () => { const a = custom.value.trim().toLowerCase(); if (!isAddress(a)) return toast('Enter a Trac address.', 'bad'); cache.o = null; setPref('viewer', a); toast('Done'); }, { kind: 'sm' }))),
      row('Score colors', null, seg([['calm', 'Calm'], ['colorblind', 'Color-blind safe'], ['accent', 'Accent shades']], p.tierPalette, x => setPref('tierPalette', x))),
      row('Show people as', null, seg([['cards', 'Cards'], ['table', 'Table']], p.peopleView, x => setPref('peopleView', x))),
      row('Watchlist', `${(p.watch ?? []).length} ${(p.watch ?? []).length === 1 ? 'person' : 'people'}`, btn('Clear', () => setPref('watch', []), { kind: 'sm' })),
      row('Recently checked', `${(p.recent ?? []).length} saved`, btn('Clear', () => setPref('recent', []), { kind: 'sm' })));
  },
  poll: async () => { cache.o = null; await overview(); },
});
