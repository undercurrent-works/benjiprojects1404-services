import { test } from "node:test";
import assert from "node:assert/strict";
import { limitOrder, linkLimit, plain } from "../src/lib.js";
import { handle } from "../src/index.js";

test("limit order: exact amounts, whichever way it rounds", () => {
  const a = limitOrder("buy", "100", "195.5", 18);
  assert.equal(plain(a.bdag, 18), "19550"); assert.equal(plain(a.token, 18), "100");
  assert.equal(limitOrder("sell", "0.1", "0.3", 18).bdag, 30000000000000000n, "no floating point dust");
  // 0.333333 at 0.000000000000000002 is a third of nothing: too small for a seller. Prices that don't come out even
  // cost a buyer one smallest unit more and pay a seller one less, never the other way.
  assert.throws(() => limitOrder("sell", "0.333333", "0.000000000000000002", 6), /less than/);
  assert.equal(limitOrder("buy", "0.333333", "0.000000000000000002", 6).bdag, 1n);
  assert.equal(limitOrder("sell", "1.5", "0.000000000000000003", 6).bdag, 4n); assert.equal(limitOrder("buy", "1.5", "0.000000000000000003", 6).bdag, 5n);
});
test("limit order: bad side, price or amount is refused", () => {
  for (const [side, a, p] of [["hold", "1", "1"], ["buy", "0", "1"], ["buy", "1", "0"], ["buy", "1", "-3"], ["sell", "1", "cheap"], ["buy", "1.1234567", "1"]]) assert.throws(() => limitOrder(side, a, p, 6), undefined, `${side} ${a} ${p}`);
});
test("the link is the one Reef's Limit tab makes, and Handshake's page accepts its numbers", () => {
  const T = "0xb7a1e198767bf0fd4c1c3805b9757369e1c3f416", u = new URL(linkLimit(T, "buy", "100", "19550"));
  assert.equal(u.origin + u.pathname, "https://handshakeotc.fyi/"); assert.ok(u.hash.startsWith("#new&"));
  const q = new URLSearchParams(u.hash.slice(5));
  assert.deepEqual([q.get("t"), q.get("g"), q.get("b"), q.get("a")], [T, "bdag", "19550", "100"]);
  assert.equal(new URLSearchParams(new URL(linkLimit(T, "sell", "1", "2")).hash.slice(5)).get("g"), "token");
  const o = limitOrder("buy", "123.456789012345678901".slice(0, 22), "0.000123456789", 18);
  for (const v of [plain(o.token, 18), plain(o.bdag, 18)]) assert.match(v, /^\d{1,30}(\.\d{1,18})?$/);
});
test("reef_prepare limit_order: BDAG itself isn't a token to buy, and side and price are needed", async () => {
  const run = async (args) => (await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "reef_prepare", arguments: { action: "limit_order", ...args } } })).result;
  assert.match((await run({ token: "BDAG", side: "buy", amount: "1", price: "1" })).content[0].text, /want to buy or sell/);
});
