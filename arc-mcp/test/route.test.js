import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { TOKENS } from "../src/tokens.js";

const w = (n) => BigInt(n).toString(16).padStart(64, "0");
async function quote(args, answer) {
  const seen = [];
  globalThis.fetch = async (u, o) => {
    if (String(u).includes("peach.ag")) { const q = new URL(u).searchParams; seen.push(q); return Response.json(answer(q)); }
    const { params } = JSON.parse(o.body); seen.push(params[0]);
    return Response.json({ jsonrpc: "2.0", id: 1, result: "0x" + w(12345678) });
  };
  const r = await (await worker.fetch(new Request("https://mcp.test/mcp", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "arc_quote", arguments: args } }) }), {}, { waitUntil() {} })).json();
  return { ...r.result, seen };
}
const ok = (out) => (q) => ({ code: 200, data: { amount_in: q.get("amount"), expect_amount_out: out, paths: [{ provider: "AEROSLIPSTREAM" }, { provider: "<b>x" }] } });

test("arc_quote: best route, plain prices, a link to do it, and none of our fee in the quote", async () => {
  const r = await quote({ token: "WETH", side: "buy", amount: "1000" }, ok("625000000000000000")), d = r.structuredContent;
  assert.equal(r.isError, false); assert.equal(d.effective_price_usd, 1600); assert.equal(d.you_get, "0.625 WETH");
  assert.match(d.venue, /best route.*AEROSLIPSTREAM, bx/); assert.match(d.swap_link, /crescent\/swap\/\?from=USDC&to=WETH$/);
  assert.equal(r.seen[0].get("amount"), "1000000000"); assert.equal(r.seen[0].get("target"), TOKENS.WETH.addr); assert.ok(!r.seen[0].has("custom_fee_bps"));
  assert.equal(d.warning, undefined);
  assert.equal((await quote({ token: "LINK", side: "sell", amount: "2" }, ok("20000000"))).isError, true, "its pools on Arc are too small to quote");
});
test("arc_quote: no route or a part fill is an error, not a price; cirBTC falls back to its live Uniswap pool", async () => {
  const none = () => ({ code: 400, msg: "liquidity is not enough" }), part = () => ({ code: 200, data: { amount_in: "5", expect_amount_out: "9" } });
  assert.equal((await quote({ token: "WETH", side: "buy", amount: "10" }, none)).isError, true);
  assert.match((await quote({ token: "EURC", side: "sell", amount: "10" }, part)).content[0].text, /smaller/);
  assert.match((await quote({ token: "cirBTC", side: "buy", amount: "10" }, none)).structuredContent.venue, /Uniswap v3.*better price/);
  assert.equal((await quote({ token: "BRLA", side: "buy", amount: "10" }, ok("1"))).isError, true);
});
test("arc_quote: a price well off the market comes with a warning", async () => {
  const at = (deviation_ratio) => quote({ token: "ARCUS", side: "buy", amount: "1000" }, (q) => ({ code: 200, data: { ...ok("61000000000000000000000000")(q).data, deviation_ratio } }));
  assert.match((await at("-0.16240177")).structuredContent.warning, /about 16\.2% worse/);
  for (const d of ["-0.004", "0.001", "", undefined]) assert.equal((await at(d)).structuredContent.warning, undefined);
});
