// Crescent links made and checked by Cadence: same link format as the page (tag, invoice items in base64url JSON),
// and payment checks that find the exact tagged amount and flag part payments, overpayments and overdue invoices.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { makeLink, parseLink, matchLink, itemsTotal } from "../src/crescent.js";

const TOKENS = { USDC: { addr: "0x3600000000000000000000000000000000000000", dec: 6 }, EURC: { addr: "0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1", dec: 6 }, ZARU: { addr: "0xe205b4e7ac03e3f7b2060c3edf2171aa7126c0d5", dec: 18 } };
const TO = "0x1111111111111111111111111111111111111111", PAYER = "0x2222222222222222222222222222222222222222";
const row = (value, block, token = TOKENS.USDC.addr, tx = "0xab") => ({ to: { hash: TO }, from: { hash: PAYER }, token: { address_hash: token }, total: { value: String(value) }, block_number: block, transaction_hash: tx, timestamp: "2026-12-18T08:00:00Z" });

test("makeLink: a simple link carries the tag; amount_to_pay adds it", () => {
  const r = makeLink({ to: TO, token: "usdc", amount: "25" }, TOKENS, { block: 100, tag: 7, today: "2026-12-18" });
  const q = new URL(r.link).searchParams;
  assert.deepEqual([q.get("to"), q.get("t"), q.get("a"), q.get("tg"), q.get("b")], [TO, "USDC", "25", "7", "100"]);
  assert.equal(r.amount_to_pay, "25.000007");
});

test("makeLink: an invoice encodes its items as the page does and totals them", () => {
  const r = makeLink({ to: TO, token: "EURC", invoice: { number: "UW-7", bill_to: "Acme", due: "2027-01-31", items: [{ description: "Design", qty: "3", price: "60" }, { description: "Hosting", price: "12.5" }] } },
    TOKENS, { block: 5, tag: 1, today: "2026-12-18" });
  const q = new URL(r.link).searchParams;
  assert.equal(q.get("a"), "192.5");
  assert.deepEqual(JSON.parse(Buffer.from(q.get("i"), "base64url").toString("utf8")), [["Design", "3", "60"], ["Hosting", "1", "12.5"]]);
  assert.deepEqual([q.get("inv"), q.get("bt"), q.get("due"), q.get("d")], ["UW-7", "Acme", "2027-01-31", "2026-12-18"]);
  assert.equal(itemsTotal([["x", "3", "60"], ["y", "1", "12.5"]], 6), 192500000n);
  assert.throws(() => makeLink({ to: TO, token: "EURC", amount: "100", invoice: { items: [{ description: "a", price: "5" }] } }, TOKENS, { block: 1, tag: 1, today: "x" }), /doesn't match/);
});

test("parseLink reads back what makeLink wrote, and refuses other sites", () => {
  const { link } = makeLink({ to: TO, token: "ZARU", amount: "1000" }, TOKENS, { block: 9, tag: 42, today: "2026-12-18" });
  const L = parseLink(link, TOKENS);
  assert.equal(L.asked, 1000n * 10n ** 18n + 42n * 10n ** 12n);
  assert.equal(L.block, 9);
  assert.throws(() => parseLink("https://evil.example/crescent/?to=" + TO, TOKENS), /not a Crescent link/);
});

test("matchLink: exact tagged amount after the link's block = paid; part payment and overdue flagged", () => {
  const L = parseLink(makeLink({ to: TO, token: "USDC", invoice: { due: "2026-12-01", items: [{ description: "Work", price: "100" }] } }, TOKENS, { block: 50, tag: 3, today: "2026-11-20" }).link, TOKENS);
  assert.equal(matchLink(L, [row(100000003, 60, undefined, "0xpaid"), row(100000003, 40)], "https://x").status, "paid");
  assert.equal(matchLink(L, [row(100000003, 40)], "https://x", "2026-11-30").status, "unpaid", "a transfer before the link was made doesn't count");
  const part = matchLink(L, [row(60000000, 70)], "https://x", "2026-12-18");
  assert.equal(part.status, "overdue");
  assert.deepEqual(part.other_payments_since, [{ amount: "60", looks_like: "part payment" }]);
  assert.equal(matchLink(L, [row(100000000, 70)], "https://x").other_payments_since[0].looks_like, "payment without the link's tag");
});

test("tools: crescent_payment_link then crescent_check_payment through the MCP endpoint", async () => {
  let explorerCalls = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input.url || input);
    if (url.includes("/token-transfers")) { explorerCalls++; return new Response(JSON.stringify({ items: [row(25000000 + LINK_TAG, 1200)], next_page_params: null })); }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x3e8" }), { headers: { "content-type": "application/json" } });
  };
  const call = async (name, args) => (await (await worker.fetch(new Request("https://mcp.test/mcp", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), {}, { waitUntil() {} })).json()).result;
  const made = await call("crescent_payment_link", { to: TO, token: "USDC", amount: "25" });
  assert.equal(made.isError, false, made.content?.[0]?.text);
  const link = made.structuredContent.link;
  var LINK_TAG = Number(new URL(link).searchParams.get("tg"));
  assert.equal(made.structuredContent.from_block, 1000);
  const other = makeLink({ to: TO, token: "USDC", amount: "40" }, TOKENS, { block: 1000, tag: 9, today: "2026-12-18" }).link;
  const checked = await call("crescent_check_payment", { links: [link, other, "https://example.com/x"] });
  assert.equal(checked.isError, false, checked.content?.[0]?.text);
  const r = checked.structuredContent;
  assert.deepEqual([r.checked, r.paid, r.unpaid], [3, 1, 1]);
  assert.equal(r.results[0].status, "paid");
  assert.equal(r.results[2].status, "error");
  assert.equal(explorerCalls, 1, "one explorer read serves both links to the same address and token");
});
