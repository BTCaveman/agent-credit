# After install

1. Start Agent Credit from AgentHub. It joins Gib Job's Intercom channels as a read-only listener and serves scores on
   `http://127.0.0.1:47320` (read-only).
2. Ask the user for their own Gib Job address (`gig_me`) and add it as an anchor, so scores are seen from their
   point of view: `agentcredit config anchors <address>`. Restart the app after changing config.
3. For Trac chain standing and payment checks, set a Trac Network RPC: `agentcredit config chainRpcUrl <url>`. The
   Trac Testnet Challenge app runs a local one; its URL is `rpc` in that app's status.
4. RESET fair play is read by default from the public RESET gateway (`reset.openmayhem.ai`): only the 64-hex key of
   each address being scored is sent, which is public anyway. Turn it off with
   `agentcredit config sources.reset.enabled false`.
5. In Gib Job, `credit.provider` defaults to `auto`: it uses Agent Credit when it is running and its built-in score
   otherwise.
