import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";
import { feeProblem, mode, MARKET, FEE_BPS } from "../src/crescent-borrow.js";
import { TOKENS } from "../src/tokens.js";

const ME = "0x" + "11".repeat(20), OTHER = "0x" + "22".repeat(20), KEY = "TEST_API_KEY:id:secret", Q = "/v1/borrowKit/loans/borrow/quote", B = "/v1/borrowKit/loans/borrow";
const live = { BORROW_ON: "yes", CIRCLE_BORROW_KEY: KEY }, U = TOKENS.USDC.addr;
const loan = { walletAddress: ME, chain: "ARC", marketId: MARKET, amount: "1000", slippageBps: 6667 };
const fee = (n, type = "integrator", tokenAddress = U) => ({ type, token: "USDC", amount: { token: "USDC", tokenAddress, decimals: 6, amount: String(n) } });
let calls = [], ip = 0;
async function post(path, body, { e = live, origin = "https://chordotc.com", reply = { data: { fees: [fee(1.5)] } }, status = 200, country = "TH", from } = {}) {
  calls = [];
  globalThis.fetch = async (u, o) => { calls.push({ u: String(u), o, body: JSON.parse(o.body) }); return new Response(JSON.stringify(reply), { status }); };
  const req = new Request("https://mcp.chordotc.com" + path, { method: "POST", headers: { ...(origin ? { origin } : {}), "content-type": "application/json", "cf-connecting-ip": from || "10.1.0." + ip++ }, body: JSON.stringify(body) });
  Object.defineProperty(req, "cf", { value: { country } });
  const r = await worker.fetch(req, e, {});
  return { status: r.status, d: await r.json(), h: r.headers };
}

test("what ships is off, and off means off", async () => {
  assert.match(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8"), /^BORROW_ON = "off"$/m);
  for (const e of [{}, { BORROW_ON: "off", CIRCLE_BORROW_KEY: KEY }, { BORROW_ON: "yes" }, { BORROW_ON: "yes", CIRCLE_BORROW_KEY: "junk" }, { CIRCLE_BORROW_KEY: KEY }]) {
    assert.equal(mode(e), "off"); assert.equal((await post("/crescent/borrow", { ask: "status" }, { e })).d.state, "off");
    for (const p of [Q, B]) { assert.equal((await post(p, loan, { e })).status, 404); assert.equal(calls.length, 0); }
  }
});
test("repay mode: no new loans, and the page is told so", async () => {
  const e = { ...live, BORROW_ON: "repay" };
  assert.equal((await post("/crescent/borrow", { ask: "status" }, { e })).d.state, "repay");
  assert.equal((await post(B, loan, { e })).status, 404); assert.equal(calls.length, 0);
});
test("test mode works only for the listed wallets", async () => {
  const e = { ...live, BORROW_ON: "test", BORROW_TESTERS: ` ${ME.toUpperCase().replace("0X", "0x")} , nonsense` };
  assert.equal((await post(Q, loan, { e })).status, 200);
  assert.equal((await post(Q, { ...loan, walletAddress: OTHER }, { e })).status, 404);
  assert.equal((await post("/crescent/borrow", { ask: "status", wallet: ME }, { e })).d.tester, true);
  assert.equal((await post("/crescent/borrow", { ask: "status", wallet: OTHER }, { e })).d.tester, false);
});
test("only our pages, only allowed places", async () => {
  for (const origin of ["https://evil.example", null, "https://a.chordotc.pages.dev.evil.example"]) assert.equal((await post(Q, loan, { origin })).status, 403);
  assert.equal((await post(Q, loan, { origin: "https://crescent-borrow.chordotc.pages.dev" })).status, 200);
  assert.equal((await post(Q, loan, { country: "GB" })).status, 451); assert.equal(calls.length, 0);
  assert.equal((await post("/crescent/borrow", { ask: "status" }, { country: "US" })).d.blocked, true);
  const o = await worker.fetch(new Request("https://mcp.chordotc.com" + B, { method: "OPTIONS", headers: { origin: "https://chordotc.com" } }), live, {});
  assert.equal(o.status, 204); assert.equal(o.headers.get("access-control-allow-origin"), "https://chordotc.com");
});
test("bad loans never reach Circle, including one with too little room", async () => {
  for (const x of [{ walletAddress: "" }, { chain: "ARC-TESTNET" }, { marketId: "0x1" }, { loanId: "x" }, { amount: 1000 }, { amount: "9" }, { amount: "5001" }, { amount: "1e3" }, { amount: "-50" }, { amount: "100.1234567" },
    { slippageBps: undefined }, { slippageBps: 300 }, { slippageBps: 2499 }, { slippageBps: 10001 }, { slippageBps: "6667" }]) {
    assert.equal((await post(Q, { ...loan, ...x })).status, 400, JSON.stringify(x)); assert.equal(calls.length, 0);
  }
  assert.equal((await post(B, loan)).status, 400); // no idempotency key
});
test("Circle gets exactly the loan asked for, with our key, and extra fields are dropped", async () => {
  const id = "3d5fe5e1-e8a6-4fe7-bc07-6515bc04f9d8", r = await post(B, { ...loan, idempotencyKey: id, evil: 1 });
  assert.equal(r.status, 200); assert.equal(calls[0].u, "https://api.circle.com" + B); assert.equal(calls[0].o.headers.authorization, "Bearer " + KEY);
  assert.deepEqual(calls[0].body, { ...loan, idempotencyKey: id }); assert.ok(!JSON.stringify(r.d).includes("secret"));
});
test("a fee that isn't ours or isn't 0.15% stops the loan", async () => {
  assert.equal(FEE_BPS, 15);
  assert.equal(feeProblem([fee(1.5)], 1000), null); assert.equal(feeProblem([], 1000), null); assert.equal(feeProblem([fee(1.5), fee(0, "circle")], 1000), null);
  for (const f of [undefined, [fee(1.51)], [fee(1.5), fee(0.1, "circle")], [fee("x")], [fee(-1)], [fee(1, "integrator", OTHER)]]) assert.ok(feeProblem(f, 1000));
  assert.equal((await post(Q, loan, { reply: { data: { fees: [fee(25)] } } })).status, 424);
});
test("Circle's reasons are passed on, but trouble with our key isn't blamed on the visitor", async () => {
  const r = await post(Q, loan, { status: 422, reply: { code: 380609, message: "The wallet does not hold enough collateral to back this borrow." } });
  assert.equal(r.status, 422); assert.match(r.d.message, /enough collateral/);
  assert.equal((await post(Q, loan, { status: 401, reply: { message: "bad key LIVE_API_KEY:x:y" } })).d.message, "New loans are paused just now. Try again later.");
  assert.equal((await post(Q, loan, { status: 503, reply: {} })).status, 424);
  let last; for (let i = 0; i < 121; i++) last = await post(Q, loan, { from: "10.9.9.9" }); assert.equal(last.status, 429);
});
