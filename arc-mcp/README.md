# Cadence (Arc MCP)

**Cadence** is the public name of this server. Landing page and how to connect: https://chordotc.com/cadence/

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server for Circle's Arc mainnet (chain 5042).
Plug it into an AI assistant and it can answer questions like "what's in this Arc wallet?", "what would $1,000 of
cirBTC cost on Arc right now?", "any rug alarms on Arc today?", "make me a payment link for 25 USDC", "what's open on
Chord OTC?" or "set up an offer to sell 50 EURC for 54 USDC".

No wallet, no keys, nothing signed or sent. Every tool reads public data, builds a link, or prepares an unsigned
Chord OTC transaction that the user reviews and signs in their own wallet.

## Tools

| Tool | What it does |
|---|---|
| `arc_balances` | Balances of the ten Chord-listed tokens for any Arc address |
| `arc_quote` | What a swap would really return (buy or sell) through the best route across Arc's exchanges, incl. pool fees and slippage: EURC, WETH, cirBTC, XAUm, VIRTUAL, ARGUS, ARCUS, GBPA, ZARU. Says so when the amount is too big for the liquidity on Arc. With a Crescent Swap link for the tokens it lists |
| `riptide_latest` | Riptide's latest price-gap check (Arc vs Coinbase, ARGUS v3 vs v4) after fees |
| `riptide_rug_alarms` | Riptide's rug-alarm events (sudden price drops, liquidity pulled) |
| `crescent_payment_link` | A Crescent payment link or invoice (line items, due date) that anyone can pay straight to an address; same link format as the Crescent page |
| `crescent_check_payment` | Whether one or up to 20 Crescent links are paid, unpaid or overdue, with part payments and overpayments flagged (via the Arc explorer) |
| `chord_offers` | Open Chord OTC offers, newest first: price, token (listed or not), private taker, expiry, fillable right now |
| `chord_offer` | One offer by id, plus what a taker must approve first |
| `chord_stats` | Chord OTC usage from the chain (v1, v2, v2.1): fills and USDC volume by month, offers made, active wallets, repeat wallets and repeat counterparties, each fill with maker, taker and tx. Optional `exclude` list. Also at `GET /stats?exclude=0x..,0x..` |
| `chord_prepare` | Unsigned transactions to create, fill or cancel an offer (approval first when needed), with a plain-English summary. Checks balance, approval, caps, private taker and pause first. Create and fill need `eligibility_confirmed: true` (the user isn't a US/UK person or in the US, UK, mainland China, Cuba, Iran, North Korea or Syria) and are refused from those countries; cancel always works |
| `chord_token_check` | Is the token really the one its name says? Warns when a name copies a listed token or a launch people are waiting for (send `VAR` to ask about Variational's token, due on Arc on 20 January 2027). Then the same code check Chord's site runs on unlisted tokens: upgradeable (every proxy kind seen on Arc, including the older one EURC and cirBTC use, with the implementation's address), mint/pause/block/tax powers, live transfer tax. Follows minimal clones; for Argus launchpad tokens, also the token kind, its buy/sell tax on pool trades and what the creator can still change |

## Pro tools (paid per call with x402)

| Tool | Price | What it does |
|---|---|---|
| `pro_wallet_report` | $0.005 | Every ERC-20 an address holds (with the explorer's USD estimate and scam flags), wallet or contract (e.g. a Safe), creator, its 20 latest token transfers with counterparties, and its open Chord OTC offers |
| `pro_token_report` | $0.005 | The `chord_token_check` code check plus holders count, supply, 24h volume, top 10 holders by type (burn, pool, Uniswap v4's shared pool contract, other contract, wallet), concentration outside burns and pools, and Riptide rug alarms in the last 30 days. Supply and holder balances are read from the chain at one block, given in `read_at`, so anyone can repeat them; the holder count and the list of top holders are the explorer's own. A holder only counts as a pool when the exchange's factory confirms on-chain that it made it, never by its name |

The agent pays in USDC on Arc or Base with [x402](https://x402.org) v2, scheme `exact` (an EIP-3009 authorization it signs),
networks `eip155:5042` (Arc) and `eip155:8453` (Base), settled by [Circle's Facilitator Service](https://developers.circle.com/facilitator-service),
which broadcasts the transfer and pays the gas. Every `402` lists both, Arc first; the agent signs one of them. The reports
are about Arc whichever way they're paid.

- **Over MCP:** call the tool; the result is `isError: true` with the `PaymentRequired` object in `structuredContent`.
  Retry with the signed payment in `params._meta["x402/payment"]`. The settlement comes back in
  `result._meta["x402/payment-response"]` ([x402 MCP transport](https://github.com/coinbase/x402/blob/main/specs/transports-v2/mcp.md)).
- **Over plain HTTP:** `GET` or `POST /x402/<tool>` (arguments as query or JSON body). The first answer is `402` with a
  `PAYMENT-REQUIRED` header; retry with `PAYMENT-SIGNATURE`; the `200` carries `PAYMENT-RESPONSE`. Works with standard
  x402 clients.
- **Discovery:** `GET /openapi.json` (also `/.well-known/openapi.json`) describes both paid routes with their price in
  `x-payment-info`; `GET /.well-known/x402` lists them; every `402` carries x402 Bazaar metadata
  (`extensions.bazaar`: input, output example, input schema). This is what Circle's Agent Marketplace and other x402
  catalogs read to list Cadence.
- **Never charged for nothing:** the payment is checked (amount, payee, expiry, signature, the payer's USDC balance)
  before any work; the report is built before settling, so a failed report charges nothing; and the report is only
  released once Circle confirms the transfer.

**Where the money goes.** Circle's facilitator needs every request signed by the wallet being paid (a "seller proof"),
so payments go to a receive-only wallet whose key is the Worker secret `SELLER_PRIVATE_KEY`. The key is created by the
one-off GitHub Action *Cadence payment wallet*, straight into Cloudflare: nobody ever sees it. Each Monday the Worker
sweeps that wallet's USDC (when there's at least 1 USDC on that network) to the Chord Treasury Safe `0xc3FC…d4B6`, the
only place it can send to. The Safe has the same address on Arc and Base. Moving USDC on Base costs gas in ETH, so the
wallet needs a few cents of ETH there first; until then its Base income simply waits. Anyone can trigger a sweep early with `POST /sweep`. Optional: a Circle API key as `CIRCLE_API_KEY` is
sent alongside the proof (needed once Circle's keyless allowance runs out).

Tests: `npm test` (price signals, payment checks on both networks, seller proof, settlement success/pending/failure, plain HTTP
x402), with every outside service mocked.

## Deploy (Cloudflare Workers, free tier)

Automatic: the GitHub Action *Deploy Cadence* tests and deploys on every change to `arc-mcp/` on main (needs the
repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`). By hand, from this folder:

```bash
npm ci && npx wrangler deploy
```

It prints the address, e.g. `https://arc-mcp.<your-subdomain>.workers.dev`. The MCP endpoint is that address + `/mcp`.

Optional, for reliable Arc reads (same as Riptide): `npx wrangler secret put ARC_RPC_URL` with your Alchemy Arc **mainnet** HTTPS URL.

## Connect it

- **Claude Code:** `claude mcp add --transport http arc https://arc-mcp.<your-subdomain>.workers.dev/mcp`
- **Claude (web / desktop) and other MCP apps:** add a custom connector / remote MCP server with the `/mcp` URL.
- **Check it by hand:** `curl -s -X POST <url>/mcp -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`

## Notes

- Transport: MCP Streamable HTTP, stateless (each POST is answered with JSON; no sessions, no streaming).
- Tokens are matched by contract address, because Arc has look-alike tokens with the same names.
- Quotes are a snapshot; prices move every block. Not financial advice.
- Chord OTC v2 (`0x41a2…78e8`) never holds funds: an offer is an approval, and a fill moves both sides wallet to
  wallet in one transaction. `chord_prepare` only returns `{to, value, data}`; the user's wallet signs.
- For tests, the `CHORD_OTC` variable points the Chord tools at another deployment.
