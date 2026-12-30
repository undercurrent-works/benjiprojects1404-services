# Reef MCP

An MCP server for BlockDAG chain 1404 (the community-run side): Reef DEX, Nodal, Handshake OTC and Reef Lock.
Free, no key. Read-and-prepare only: it never signs or sends; actions come back as links the person confirms in their own wallet.

- Endpoint: `https://mcp.reefdex.fyi/mcp` (streamable HTTP, stateless JSON-RPC)
- Docs: https://reefdex.fyi/mcp/

| Tool | What it does |
|---|---|
| `reef_quote` | Swap quote on Reef: amount out, 0.5% minimum, price impact, route, pre-filled link |
| `reef_top_pools` | BDAG pools by liquidity, 24h volume or 24h change |
| `reef_pool_depth` | Trade size that moves a pool 1/2/5/10% each way |
| `reef_positions` | A wallet's balances, LP positions, Handshake offers and Reef Lock locks |
| `reef_token_safety` | Verified/Kitchen, owner powers, transfer tax, LP locked or burned |
| `nodal_route` | Best route across Nodal's exchanges |
| `handshake_offers` | Open Handshake v4.1 offers, or one by id |
| `chain_status` | Latest block and age, which public RPCs answer, gas price |
| `reef_prepare` | Pre-filled link + steps + rough gas for swap, nodal_swap, add/remove liquidity, fill/create offer, limit order (your price, filled by another trader), lock |

## Develop and deploy

```
npm ci
npm test
npx wrangler deploy   # creates mcp.reefdex.fyi (custom domain) and keeps the workers.dev address
```

No secrets or environment variables are needed.
