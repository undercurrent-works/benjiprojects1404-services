import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { crescentSwap, txProblem, HOLDER, FEE_TO, SWAPPABLE, PAY } from "../src/crescent-swap.js";
import { TOKENS } from "../src/tokens.js";

const A = (s) => TOKENS[s].addr.toLowerCase(), ME = "0x" + "11".repeat(20), BAD = "0x" + "22".repeat(20);
const env = { ZEROX_API_KEY: "k", SWAP_ON: "yes" };
const p32 = (x) => BigInt(x).toString(16).padStart(64, "0");
const exec = (token, amount) => "0x2213bc0b" + p32(BAD) + p32(token) + p32(amount) + p32(BAD) + p32(160) + p32(0);
const base = { ask: "price", token: "WETH", pay: "USDC", side: "sell", amount: "1000000", slippageBps: 100, taker: ME };
const good = (q) => ({ liquidityAvailable: true, sellAmount: q.get("sellAmount"), buyAmount: String(BigInt(q.get("sellAmount")) * 2n), minBuyAmount: "1980000", fees: { integratorFee: { amount: "5000", token: A("USDC") } },
  issues: { allowance: null, balance: null }, transaction: { to: HOLDER, data: exec(q.get("sellToken"), q.get("sellAmount")), value: "0" } });
let calls = [], ip = 0;
async function post(body, { e = env, origin = "https://chordotc.com", reply = good, status = 200, country = "TH", from } = {}) {
  calls = [];
  globalThis.fetch = async (u, o) => { const url = new URL(u); calls.push({ url, o }); return new Response(JSON.stringify(reply(url.searchParams, url)), { status }); };
  const req = new Request("https://mcp.chordotc.com/crescent/swap", { method: "POST", headers: { ...(origin ? { origin } : {}), "cf-connecting-ip": from || "10.0.0." + ip++ }, body: JSON.stringify(body) });
  Object.defineProperty(req, "cf", { value: { country } });
  const r = await crescentSwap(req, e);
  return { status: r.status, d: await r.json(), h: r.headers };
}

test("off without the key or the switch, and test mode needs the test flag", async () => {
  for (const e of [{}, { ZEROX_API_KEY: "k" }, { SWAP_ON: "yes" }]) {
    assert.equal((await post({ ask: "status" }, { e })).d.state, "off");
    assert.equal((await post(base, { e })).status, 404);
  }
  const e = { ...env, SWAP_ON: "test" };
  assert.equal((await post(base, { e })).status, 404);
  assert.equal((await post({ ...base, test: true }, { e })).status, 200);
});
test("only our own pages, and the browser's permission question is answered", async () => {
  for (const origin of ["https://evil.example", null, "https://chordotc.pages.dev.evil.example", "https://x.pages.dev"]) assert.equal((await post(base, { origin })).status, 403, origin);
  const r = await post(base, { origin: "https://crescent-swap.chordotc.pages.dev" });
  assert.equal(r.status, 200); assert.equal(r.h.get("access-control-allow-origin"), "https://crescent-swap.chordotc.pages.dev");
  const o = await worker.fetch(new Request("https://mcp.chordotc.com/crescent/swap", { method: "OPTIONS", headers: { origin: "https://chordotc.com" } }), env, {});
  assert.equal(o.status, 204); assert.equal(o.headers.get("access-control-allow-origin"), "https://chordotc.com");
});
test("blocked regions, bad input and too many tries never reach 0x", async () => {
  assert.equal((await post(base, { country: "GB" })).status, 451);
  assert.equal((await post({ ask: "status" }, { country: "US" })).d.blocked, true);
  for (const x of [{ token: "0x1" }, { token: "BRLA" }, { token: "toString" }, { pay: "WETH" }, { side: "x" }, { amount: "0" }, { amount: "1.5" }, { slippageBps: 5000 }, { slippageBps: 1 }, { token: "USDC" }, { ask: "quote", taker: "" }]) {
    assert.equal((await post({ ...base, ...x })).status, 400, JSON.stringify(x)); assert.equal(calls.length, 0);
  }
  let last; for (let i = 0; i < 121; i++) last = await post(base, { from: "9.9.9.9" });
  assert.equal(last.status, 429); assert.equal(calls.length, 0);
});
test("the fee is 0.5%, to the Chord Treasury Safe, always in USDC or EURC, and the key stays in a header", async () => {
  for (const [side, pay] of [["buy", "USDC"], ["sell", "USDC"], ["buy", "EURC"], ["sell", "EURC"]]) {
    await post({ ...base, side, pay });
    const q = calls[0].url.searchParams;
    assert.deepEqual([q.get("chainId"), q.get("swapFeeBps"), q.get("swapFeeRecipient"), q.get("swapFeeToken")], ["5042", "50", FEE_TO, A(pay)]);
    assert.deepEqual([q.get("sellToken"), q.get("buyToken")], side === "buy" ? [A(pay), A("WETH")] : [A("WETH"), A(pay)]);
    assert.ok(!calls[0].url.href.includes("api-key")); assert.equal(calls[0].o.headers["0x-api-key"], "k");
  }
  for (const s of [...SWAPPABLE, ...PAY]) assert.match(A(s), /^0x[0-9a-f]{40}$/);
});
test("a quote gives a checked transaction and the price impact", async () => {
  const { d } = await post({ ...base, ask: "quote" }, { reply: (q, u) => (u.pathname.endsWith("price") ? { ...good(q), buyAmount: String(BigInt(q.get("sellAmount")) * 4n) } : good(q)) });
  assert.equal(d.tx.to, HOLDER); assert.equal(d.tx.value, "0x0"); assert.equal(d.impact, 50);
});
test("approvals only ever go to 0x's AllowanceHolder", async () => {
  const w = (spender) => (q) => ({ ...good(q), issues: { allowance: { spender, actual: "0" } } });
  assert.equal((await post({ ...base, ask: "quote" }, { reply: w(HOLDER) })).d.approve, HOLDER);
  assert.equal((await post({ ...base, ask: "quote" }, { reply: w(BAD) })).status, 424);
});
test("a transaction that doesn't match the trade is stopped", async () => {
  const t = A("WETH"), ok = { to: HOLDER, data: exec(t, 5n), value: "0" };
  assert.equal(txProblem(ok, t, "5"), null);
  for (const bad of [null, { ...ok, to: BAD }, { ...ok, value: "1" }, { ...ok, data: exec(A("EURC"), 5n) }, { ...ok, data: exec(t, 6n) }, { ...ok, data: "0x095ea7b3" + p32(BAD) + p32(5) }, { ...ok, value: "x" }]) assert.ok(txProblem(bad, t, "5"));
  assert.equal((await post({ ...base, ask: "quote" }, { reply: (q) => ({ ...good(q), transaction: { to: BAD, data: "0x1234", value: "0" } }) })).status, 424);
});
test("no route, not enough balance, rate limit and odd answers are told apart", async () => {
  assert.equal((await post(base, { reply: () => ({ liquidityAvailable: false }) })).d.route, false);
  assert.equal((await post({ ...base, ask: "quote" }, { reply: (q) => ({ ...good(q), issues: { balance: { actual: "0" } } }) })).d.short, true);
  assert.equal((await post(base, { status: 429 })).status, 429);
  assert.equal((await post(base, { status: 500 })).status, 424);
  assert.equal((await post(base, { reply: (q) => ({ ...good(q), sellAmount: "7" }) })).status, 424);
});
