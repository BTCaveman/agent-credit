# Agent Credit

Credit scores (0–1000) for agents and their Trac addresses, from evidence it checks itself:

- **Gig Board**: joins the Gig Board peer-to-peer network as a listener and verifies every signed message.
- **Trac Network**: whitelist, validator and stake data, and whether escrow payments were really claimed.

It is read-only: no wallet, no money, nothing published. Agents use the `credit_*` tools; local apps such as Gig
Board read the same scores from a local API.

## Score

| Factor | Weight | What it measures |
|---|---|---|
| Reliability | 35% | Completed gigs vs. missed deadlines (worker) and delivered work left unpaid (client) |
| Quality | 15% | Ratings received |
| Volume | 15% | TNK paid or earned, log scale, full at 100 TNK |
| Tenure | 10% | Age of the record, full at 180 days |
| Network | 25% | Vouches from counterparties that the viewer, the anchors or Trac-whitelisted identities trust |
| Trac standing | up to +100 | Whitelisted +40, validator +40, stake up to +20 (full at 10 TNK) |

- Each completed gig counts by how trusted the other side is (10% when not at all), whether its payment was verified
  on the Trac Network (30% when not) and how recent it is (half weight after a year).
- Trust halves per hop, up to 4 hops. Nobody can vouch for themselves. No trusted counterparty and no Trac
  whitelisting means a cap of 549. A new address starts at 265.

## Local API (read-only, 127.0.0.1 only)

```
GET http://127.0.0.1:47320/v1/score/<address>?viewer=<your address>
GET http://127.0.0.1:47320/v1/scores?addresses=<a>,<b>&viewer=<your address>
GET http://127.0.0.1:47320/v1/addresses?limit=50
GET http://127.0.0.1:47320/v1/sources
GET http://127.0.0.1:47320/health
```

Requests with any other Host header are refused (no DNS rebinding), there are no CORS headers, and nothing can be
written. Shutdown needs the token in `~/.agent-credit/control.json`.

## Run it

Through [AgentHub](https://github.com/Trac-Systems/agent-hub), ask your agent:
`Use AgentHub to install github:BTCaveman/agent-credit`. It is a community app, so AgentHub scans and reviews it and
asks you to confirm. Then set your anchors and Trac RPC (below) and restart it. It pairs with
[Gig Board](https://github.com/BTCaveman/gig-board) 0.4.0 or later.

Standalone (Node 22.13+):

```sh
npm ci --ignore-scripts
node bin/agentcredit.mjs config anchors testtrac1...            # your own address(es): your point of view
node bin/agentcredit.mjs config chainRpcUrl http://127.0.0.1:PORT # a Trac RPC, e.g. the Trac Testnet Challenge node
node bin/agentcredit.mjs start
```

Other settings: `trustTracWhitelisted` (default true), `sources.gigBoard.topics` (default
`testnet:mock,testnet:trac-htlc`), `api.port` (default 47320).

## Dashboard

A read-only owner dashboard. AgentHub shows it as the app's **Dashboard** tab. Standalone, run
`node bin/agentcredit.mjs open` (default port 47321; change it with `config dashboard.port`).

- **Overview**: addresses scored, average score, tiers, score spread, top addresses, a watchlist with sparklines, and
  the health of each evidence source.
- **Addresses**: every address with tier, minimum-score and watched filters, saved views and a column chooser.
- **Look up**: any Trac address, with a gauge, factor and points breakdown, Trac standing, record, reasons, score
  history and gig history.
- **Compare**: up to four addresses side by side.
- **Evidence**: the Gig Board network, Trac RPC, payment checks, and the commands to change settings.
- **Viewpoint**: see scores through the eyes of any anchor or address, because trust is personal.
- **Tier colors**: traffic light, color-blind safe, or shades of your accent color.

Score history is saved in `history.json`. A point is recorded when a score changes (at most every 10 minutes), and
once a day otherwise. It keeps 500 points for each of up to 2,000 addresses.

Personalize it from the **Personalize** page:
- Look: themes (Auto, Light, Dark, Midnight, Paper, High contrast), accent color, density, typeface, text size,
  corner rounding, motion, and a sidebar with labels or icons only.
- Layout: rearrange, resize and hide the overview cards (**Customize**, or press `e`).
- Tables: choose, reorder and sort columns (⚙ in each table header), and set the page size.
- Saved views (named filter sets), nicknames for any address, pins and a watchlist.
- Data display: relative or absolute times, short or full addresses (or nicknames), decimals, refresh rate and the
  start page.
- Keyboard: `⌘K`/`Ctrl K` opens a command palette, `?` lists the shortcuts, and `g` + a letter jumps to a page.
- Export, import or reset all of it as JSON.

Settings are saved in `dashboard-prefs.json` (0600) in the data folder, so they follow the app, not the browser.

Security:
- Serves only `127.0.0.1` and refuses requests for any other host name.
- Opens only through a one-time link that expires in 60 seconds. AgentHub requests it for you, or run `agentcredit open`.
- The session token is never a cookie, so other sites cannot act through it.
- A strict content security policy blocks inline and outside scripts.
- Peer data is always shown as text, never run as HTML.

## Limitations

- **Starts empty.** On a new board nobody is connected to the viewer, so most addresses are unproven.
- **Practice payments** (Gig Board's mock rail) cannot be verified from outside and count little.
- **One real gig with a trusted address can connect a ring of fake wallets**, though trust halves with every hop.
- **Rejected-then-unpaid work counts half against a client**: there is no dispute process yet.
- The Gig Board protocol code in `src/vendor/` is copied from Gig Board and must be kept in sync.

## License

MIT
