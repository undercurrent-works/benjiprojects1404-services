import { test } from "node:test";
import assert from "node:assert/strict";
import { toUnits, fromUnits, plain, amountOut, priceImpactPct, depth, linkSwap, linkOffer, linkLock, isAddr } from "../src/lib.js";
import { handle } from "../src/index.js";
import { TOOLS } from "../src/tools.js";

test("toUnits / fromUnits round-trip", () => {
  assert.equal(toUnits("1.5", 18), 1500000000000000000n);
  assert.equal(toUnits("1000", 6), 1000000000n);
  assert.equal(fromUnits(1234567890000000000000n, 18), "1,234.56789");
  assert.equal(plain(1500000000000000000n, 18), "1.5");
  assert.throws(() => toUnits("0", 18));
  assert.throws(() => toUnits("-1", 18));
  assert.throws(() => toUnits("1.1234567", 6));
  assert.throws(() => toUnits("abc", 18));
});

test("amountOut matches Uniswap v2 with 0.30% fee", () => {
  // 1 in, 100/100 pool: 997*100/(100000+997) = 0.987...
  assert.equal(amountOut(10n ** 18n, 100n * 10n ** 18n, 100n * 10n ** 18n), 987158034397061298n);
  assert.equal(amountOut(0n, 1n, 1n), 0n);
});

test("price impact excludes the fee", () => {
  const out = Number(amountOut(10n ** 18n, 10n ** 24n, 10n ** 24n)) / 1e18;
  assert.ok(priceImpactPct(1, out, [{ reserveIn: 1e6, reserveOut: 1e6 }]) < 0.001);
  const big = Number(amountOut(10n ** 23n, 10n ** 24n, 10n ** 24n)) / 1e18;
  const imp = priceImpactPct(1e5, big, [{ reserveIn: 1e6, reserveOut: 1e6 }]);
  assert.ok(imp > 8 && imp < 10, String(imp));
});

test("depth: buying that much BDAG moves the price by p", () => {
  const x = 1e6, y = 5e6, p = 0.05;
  const { buyBdag, sellToken } = depth(x, y, p);
  const inEff = buyBdag * 0.997, x2 = x + inEff, y2 = (x * y) / x2;
  assert.ok(Math.abs((x2 / y2) / (x / y) - 1 - p) < 1e-9);
  const tEff = sellToken * 0.997, y3 = y + tEff, x3 = (x * y) / y3;
  assert.ok(Math.abs(1 - (x3 / y3) / (x / y) - p) < 1e-9);
});

test("links", () => {
  assert.equal(linkSwap("reef", "BDAG", "REEF", "100"), "https://reefdex.fyi/?from=BDAG&to=REEF&amount=100");
  assert.equal(linkSwap("nodal", "BDAG", "REEF", "1e9"), "https://nodaldex.fyi/?from=BDAG&to=REEF");
  assert.equal(linkOffer(12), "https://handshakeotc.fyi/#c=4.1&offer=12");
  assert.equal(linkLock(), "https://reefdex.fyi/lock/");
  assert.ok(isAddr("0x62ba5c4F067989a7f6644488C875bEa69Bfa1FBA"));
  assert.ok(!isAddr("0x62ba"));
});

test("MCP handshake and tool list", async () => {
  const init = await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.serverInfo.name, "reef-mcp");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const list = await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = list.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["reef_quote", "reef_top_pools", "reef_pool_depth", "reef_positions", "reef_token_safety", "nodal_route", "handshake_offers", "chain_status", "reef_prepare"]);
  for (const t of list.result.tools) { assert.ok(t.description.length > 40); assert.equal(t.inputSchema.type, "object"); assert.equal(t.run, undefined); }
  assert.equal(TOOLS.length, 9);
  const bad = await handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nope" } });
  assert.equal(bad.error.code, -32602);
  const badArgs = await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "reef_prepare", arguments: { action: "steal" } } });
  assert.equal(badArgs.result.isError, true);
});
