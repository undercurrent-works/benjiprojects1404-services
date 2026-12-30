// Tests for Cadence's paid (x402) Pro tools. Run: npm test (from arc-mcp/). Everything external is mocked:
// Arc RPC, the Arc explorer, Riptide and Circle's facilitator. Real EIP-712 signatures are used throughout.
import test from "node:test";
import assert from "node:assert/strict";
import { Wallet, verifyTypedData, keccak256, toUtf8Bytes, hexlify, randomBytes } from "ethers";
import worker from "../src/index.js";

const SELLER = Wallet.createRandom();
const BUYER = Wallet.createRandom();
const OTHER = Wallet.createRandom();
const USDC = "0x3600000000000000000000000000000000000000";
const TOKEN = "0xece5ca8bf9220718e5727754026757512212cb3c";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_DOMAIN = { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC };
const USDC_DOMAIN = { name: "USDC", version: "2", chainId: 5042, verifyingContract: USDC };
const AUTH_TYPES = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const PROOF_DOMAIN = { name: "Circle Facilitator Seller Request", version: "1", chainId: 5042 };
const PROOF_TYPES = { SellerRequest: [{ name: "purpose", type: "string" }, { name: "method", type: "string" }, { name: "bodyHash", type: "bytes32" },
  { name: "network", type: "string" }, { name: "payTo", type: "address" }, { name: "nonce", type: "bytes32" }, { name: "issuedAt", type: "uint64" }, { name: "expiresAt", type: "uint64" }] };

let state;
function reset() { state = { settles: [], statuses: 0, settleMode: "success", buyerBalance: 10_000000n, baseBalance: 10_000000n, baseCalls: [], baseDown: [] }; }
const word = v => "0x" + BigInt(v).toString(16).padStart(64, "0");
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.startsWith("https://api.circle.com/v1/facilitator/x402/settle")) {
    state.settles.push({ headers: init.headers, body: init.body });
    if (state.settleMode === "success") return json({ success: true, payer: BUYER.address, transaction: "0xsettled", network: JSON.parse(init.body).paymentRequirements.network, amount: "5000" });
    if (state.settleMode === "pending") return json({ success: false, errorReason: "settlement_pending", transaction: "", extensions: { "settlement-status": { status: "pending", paymentId: "pay_123" } } });
    return json({ success: false, errorReason: "insufficient_funds" }, 400);
  }
  if (url.startsWith("https://api.circle.com/v1/facilitator/x402/status/")) {
    state.statuses++; state.statusHeaders = init.headers;
    return json({ paymentId: "pay_123", status: state.statuses >= 2 ? "completed" : "pending", transaction: "0xlater", network: "eip155:5042", payer: BUYER.address });
  }
  if (url.startsWith("https://explorer.arc.io/api/v2/")) {
    const p = url.slice("https://explorer.arc.io/api/v2".length);
    if (p.startsWith(`/tokens/${TOKEN}/holders`)) return json({ items: [
      { address: { hash: "0x000000000000000000000000000000000000dEaD", is_contract: false }, value: "500000000000000000000000000" },
      { address: { hash: "0x6A3bAcAa6493734c1Ac221EBF42CF530A96C1e02", is_contract: true, name: "UniswapV3Pool" }, value: "200000000000000000000000000" },
      { address: { hash: "0x1111111111111111111111111111111111111111", is_contract: false }, value: "50000000000000000000000000" },
      ...(state.v4 ? [{ address: { hash: "0x8366a39CC670B4001A1121B8F6A443A643e40951", is_contract: true, name: "PoolManager" }, value: "36783725898145546097287993" }] : [])] });
    if (p.startsWith(`/tokens/${TOKEN}`)) return json({ name: "Argus", symbol: "ARGUS", decimals: "18", total_supply: "1000000000000000000000000000", holders_count: "20323", volume_24h: "1478824", reputation: "ok" });
    if (p.includes("/tokens?type=ERC-20")) return json({ items: [{ token: { address_hash: USDC, symbol: "USDC", name: "USDC", decimals: "6", exchange_rate: "1" }, value: "22250000" },
      { token: { address_hash: TOKEN, symbol: "ARGUS", name: "Argus", decimals: "18", exchange_rate: "0.002" }, value: "1000000000000000000000" }] });
    if (p.includes("/token-transfers")) return json({ items: [{ timestamp: "2026-11-12T05:41:33Z", from: { hash: "0x112a05D335c36881887568Ce924CcaEB0c52F097", name: "ChordOTC" }, to: { hash: BUYER.address },
      token: { symbol: "USDC", decimals: "6" }, total: { value: "22250000", decimals: "6" }, transaction_hash: "0xabc", method: "fillOffer" }] });
    if (p.startsWith("/addresses/")) return json({ is_contract: false, reputation: "ok", is_scam: false });
    return json({}, 404);
  }
  if (/base/.test(url)) {
    state.baseCalls.push(url);
    if (state.baseDown.some(d => url.includes(d))) return json({ error: "down" }, 503);
    const q = JSON.parse(init.body).params[0];
    assert.equal(q.to, BASE_USDC); assert.ok(q.data.startsWith("0x70a08231"));
    return json({ jsonrpc: "2.0", id: 1, result: word(state.baseBalance) });
  }
  // Arc JSON-RPC
  const body = JSON.parse(init.body || "{}");
  if (Array.isArray(body)) return json(state.batch ? state.batch(body) : { error: "no batches here" });
  const [arg0] = body.params || [];
  let result = "0x";
  if (body.method === "eth_call") {
    const d = arg0.data;
    if (arg0.to.toLowerCase() === USDC && d.startsWith("0x70a08231")) result = word(state.buyerBalance);
    else if (d === "0x5f5d0655") result = word(1); // Chord nextOfferId: no offers
    else if (d === "0x95d89b41") result = "0x" + "0".repeat(62) + "20" + "0".repeat(63) + "5" + Buffer.from("ARGUS").toString("hex").padEnd(64, "0");
    else if (d === "0x313ce567") result = word(18);
    else result = word(0);
  } else if (body.method === "eth_getCode") result = "0x6080604052";
  else if (body.method === "eth_getStorageAt") result = word(0);
  else if (body.method === "eth_blockNumber") result = "0x10";
  else if (body.method === "eth_getBlockByNumber" && state.block) result = state.block;
  return json({ jsonrpc: "2.0", id: 1, result });
};

const env = () => ({ SELLER_PRIVATE_KEY: SELLER.privateKey, RIPTIDE: { fetch: async () => json({ rows: [{ ts: 1795300000, pair: "ARGUS/USDC v3", kind: "liquidity", change: -0.6 }] }) } });
const mcp = async (e, message) => (await (await worker.fetch(new Request("https://cadence.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(message) }), e)).json());

async function pay(required, { signer = BUYER, value, to, validBefore, accepted, domain } = {}) {
  const a = accepted || required.accepts[0];
  const now = Math.floor(Date.now() / 1000);
  const authorization = { from: BUYER.address, to: to || a.payTo, value: value || a.amount, validAfter: "0", validBefore: String(validBefore ?? now + 300), nonce: hexlify(randomBytes(32)) };
  const signature = await signer.signTypedData(domain || (a.network === "eip155:8453" ? BASE_DOMAIN : USDC_DOMAIN), AUTH_TYPES, authorization);
  return { x402Version: 2, resource: required.resource, accepted: a, payload: { signature, authorization } };
}
const call = (name, args, payment) => ({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args, ...(payment ? { _meta: { "x402/payment": payment } } : {}) } });

test("tools/list shows 11 free tools and the Pro tools with their price", async () => {
  reset();
  const r = await mcp(env(), { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const names = r.result.tools.map(t => t.name);
  assert.equal(names.filter(n => !n.startsWith("pro_")).length, 11);
  const pro = r.result.tools.find(t => t.name === "pro_token_report");
  assert.deepEqual(pro._meta["x402/price"], { amount: "5000", asset: "USDC", network: "eip155:5042", networks: ["eip155:5042", "eip155:8453"] });
  assert.ok(!("price" in pro) && !("run" in pro));
});

test("no payment: PaymentRequired in structuredContent and content[0].text (x402 MCP spec)", async () => {
  reset();
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result;
  assert.equal(r.isError, true);
  const pr = r.structuredContent;
  assert.equal(pr.x402Version, 2);
  assert.deepEqual(JSON.parse(r.content[0].text), pr);
  assert.deepEqual(pr.accepts[0], { scheme: "exact", network: "eip155:5042", amount: "5000", asset: USDC, payTo: SELLER.address, maxTimeoutSeconds: 300, extra: { name: "USDC", version: "2" } });
  assert.equal(pr.resource.url, "https://cadence.test/mcp#pro_token_report");
  assert.equal(state.settles.length, 0);
});

test("valid payment: tool runs, Circle settles once with a valid seller proof, settlement in _meta", async () => {
  reset();
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result;
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.holders_count, 20323);
  assert.equal(r.structuredContent.top_holders[0].kind, "burn");
  assert.equal(r.structuredContent.top_holders[1].kind, "liquidity pool");
  assert.equal(r.structuredContent.concentration.top10_outside_burn_and_pools_pct, 5);
  assert.equal(r.structuredContent.riptide_rug_alarms_30d.length, 1);
  assert.deepEqual(r._meta["x402/payment-response"], { success: true, transaction: "0xsettled", network: "eip155:5042", payer: BUYER.address });
  assert.equal(state.settles.length, 1);
  const { headers, body } = state.settles[0];
  const sent = JSON.parse(body);
  assert.equal(sent.x402Version, 2);
  assert.deepEqual(sent.paymentRequirements, pr.accepts[0]);
  assert.equal(sent.paymentPayload.payload.authorization.from, BUYER.address);
  assert.ok(!headers.authorization, "no API key header unless CIRCLE_API_KEY is set");
  const env2 = JSON.parse(Buffer.from(headers["Facilitator-Seller-Proof"], "base64url").toString());
  assert.equal(env2.version, 1); assert.equal(env2.network, "eip155:5042"); assert.equal(env2.payTo, SELLER.address);
  assert.ok(env2.expiresAt - env2.issuedAt === 300);
  const signer = verifyTypedData(PROOF_DOMAIN, PROOF_TYPES, { purpose: "settle", method: "POST", bodyHash: keccak256(toUtf8Bytes(body)), network: "eip155:5042",
    payTo: SELLER.address, nonce: env2.nonce, issuedAt: env2.issuedAt, expiresAt: env2.expiresAt }, env2.signature);
  assert.equal(signer, SELLER.address, "seller proof recovers to payTo over the exact body sent");
});

test("token report: supply and balances come from the chain at one named block, not from the explorer", async () => {
  reset();
  const HOLDER = "1111111111111111111111111111111111111111", POOL = "6a3bacaa6493734c1ac221ebf42cf530a96c1e02";
  state.block = { number: "0x2466a5c", timestamp: "0x694cd2e0" };
  const e18 = 10n ** 18n, asked = [];
  state.batch = calls => calls[0].params[1] === "latest" ? poolAnswers(calls) : calls.map(c => { asked.push(c.params[1]); const d = c.params[0].data;
    // The wallet sold half since the explorer looked, and it now holds less than before; the node skips one answer.
    if (d.includes(POOL)) return { jsonrpc: "2.0", id: c.id, error: { message: "busy" } };
    return { jsonrpc: "2.0", id: c.id, result: word(d === "0x18160ddd" ? 1_000_000_000n * e18 : d.includes(HOLDER) ? 25_000_000n * e18 : 500_000_000n * e18) }; }).reverse();
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result.structuredContent;
  assert.deepEqual(r.read_at, { block: 38169180, time: new Date(0x694cd2e0 * 1000).toISOString() });
  assert.ok(asked.length === 4 && asked.every(b => b === "0x2466a5c"), "every read names the same block");
  assert.equal(r.total_supply, "1000000000");
  assert.equal(r.top_holders.find(h => h.address.toLowerCase().includes(HOLDER)).pct_of_supply, 2.5);
  assert.equal(r.concentration.top10_outside_burn_and_pools_pct, 2.5);
  assert.equal(r.concentration.largest_single_holder_pct, 2.5);
  assert.equal(r.upgradeable, false);
  assert.match(r.sources.total_supply_and_top_holder_balances, /block 38169180/);
  assert.ok(r.top_holders.every(h => !("value" in h)));
});

// What the chain says about the mocked holder 0x6A3b…1e02: a Uniswap v3 pool (USDC and TOKEN, 1%) that the real factory made.
const V3_FACTORY = "0xf0db7b58379503491d857db50ac9ece64c653918", V3_POOL = "0x6a3bacaa6493734c1ac221ebf42cf530a96c1e02";
const poolAnswers = (calls, real = true) => calls.map(c => { const { to, data } = c.params[0];
  const v = to === V3_FACTORY ? (real ? V3_POOL : OTHER.address) : { "0xc45a0155": V3_FACTORY, "0x0dfe1681": USDC, "0xd21220a7": TOKEN, "0xddca3f43": "0x2710" }[data];
  return v ? { jsonrpc: "2.0", id: c.id, result: word(v) } : { jsonrpc: "2.0", id: c.id, error: { code: 3, message: "execution reverted" } }; });

test("token report: a pool counts because its factory says so, and one that lies is a plain contract", async () => {
  for (const real of [true, false]) {
    reset();
    state.batch = calls => poolAnswers(calls, real);
    const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
    const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result.structuredContent;
    assert.equal(r.top_holders[1].kind, real ? "liquidity pool" : "contract");
    assert.equal(r.concentration.top10_outside_burn_and_pools_pct, real ? 5 : 25, "a pretend pool can't hide what it holds");
    assert.match(r.sources.which_holders_are_pools, /factory confirms/);
  }
});

test("token report: Uniswap v4's PoolManager is shown as shared, not as one pool, and stays out of the concentration", async () => {
  reset();
  state.v4 = true;
  state.batch = calls => poolAnswers(calls);
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result.structuredContent;
  const h = r.top_holders.find(x => /^0x8366/i.test(x.address));
  assert.equal(h.kind, "shared pool contract");
  assert.match(h.about, /isn't one pool/);
  assert.equal(r.concentration.top10_outside_burn_and_pools_pct, 5);
});

test("token report: without the chain it uses the explorer's numbers and says so", async () => {
  reset();
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result.structuredContent;
  assert.equal(r.read_at, null);
  assert.match(r.sources.total_supply_and_top_holder_balances, /explorer/);
  assert.equal(r.top_holders[1].kind, "liquidity pool");
  assert.match(r.sources.which_holders_are_pools, /explorer's names/);
  assert.equal(r.concentration.top10_outside_burn_and_pools_pct, 5);
});

test("wallet report runs and pays the same way", async () => {
  reset();
  const pr = (await mcp(env(), call("pro_wallet_report", { address: BUYER.address }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_wallet_report", { address: BUYER.address }, await pay(pr)))).result;
  assert.equal(r.isError, false);
  assert.equal(r.structuredContent.kind, "wallet");
  assert.equal(r.structuredContent.holdings[0].symbol, "USDC");
  assert.equal(r.structuredContent.total_usd_estimate, 24.25);
  assert.equal(r.structuredContent.latest_transfers[0].direction, "in");
  assert.equal(state.settles.length, 1);
});

for (const [label, opts, msg] of [
  ["too little", { value: "4999" }, /amount/],
  ["pays someone else", { to: OTHER.address }, /wrong address/],
  ["expired", { validBefore: Math.floor(Date.now() / 1000) - 5 }, /expired/],
  ["signed by another key", { signer: OTHER }, /signed by the payer|invalid/],
]) {
  test(`rejected before any work: ${label}`, async () => {
    reset();
    const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
    const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr, opts)))).result;
    assert.equal(r.isError, true);
    assert.match(r.structuredContent.error, /Payment invalid/);
    assert.match(r.structuredContent.error, msg);
    assert.equal(state.settles.length, 0);
  });
}

test("accepted terms changed by the client (cheaper price) are refused", async () => {
  reset();
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const cheap = { ...pr.accepts[0], amount: "1" };
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr, { accepted: cheap, value: "1" })))).result;
  assert.match(r.structuredContent.error, /doesn't match the price/);
  assert.equal(state.settles.length, 0);
});

test("payer without enough USDC is refused before settling", async () => {
  reset(); state.buyerBalance = 100n;
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result;
  assert.match(r.structuredContent.error, /enough USDC/);
  assert.equal(state.settles.length, 0);
});

test("tool fails: nothing is charged", async () => {
  reset();
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: "not-an-address" }, await pay(pr)))).result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /nothing was charged/);
  assert.equal(state.settles.length, 0);
});

test("settlement refused: no report is released", async () => {
  reset(); state.settleMode = "fail";
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result;
  assert.equal(r.isError, true);
  assert.match(r.structuredContent.error, /could not be settled/);
  assert.ok(!JSON.stringify(r).includes("000000000000000000000000000000000000dEaD")) // no real report data (the 402 carries only the made-up example);
});

test("pending settlement is polled via /status (signed GET proof) until completed", async () => {
  reset(); state.settleMode = "pending";
  const pr = (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  const r = (await mcp(env(), call("pro_token_report", { token: TOKEN }, await pay(pr)))).result;
  assert.equal(r.isError, false);
  assert.equal(r._meta["x402/payment-response"].transaction, "0xlater");
  const p = JSON.parse(Buffer.from(state.statusHeaders["Facilitator-Seller-Proof"], "base64url").toString());
  const signer = verifyTypedData(PROOF_DOMAIN, PROOF_TYPES, { purpose: "status", method: "GET", bodyHash: keccak256("0x"), network: "eip155:5042",
    payTo: SELLER.address, nonce: p.nonce, issuedAt: p.issuedAt, expiresAt: p.expiresAt }, p.signature);
  assert.equal(signer, SELLER.address, "status proof: purpose status, GET, hash of empty body");
});

test("CIRCLE_API_KEY, when set, is sent as a Bearer token alongside the proof", async () => {
  reset();
  const e = { ...env(), CIRCLE_API_KEY: "LIVE_API_KEY:abc:def" };
  const pr = (await mcp(e, call("pro_token_report", { token: TOKEN }))).result.structuredContent;
  await mcp(e, call("pro_token_report", { token: TOKEN }, await pay(pr)));
  assert.equal(state.settles[0].headers.authorization, "Bearer LIVE_API_KEY:abc:def");
});

test("plain HTTP x402: 402 with PAYMENT-REQUIRED, then 200 with PAYMENT-RESPONSE", async () => {
  reset();
  const u = `https://cadence.test/x402/pro_token_report?token=${TOKEN}`;
  const r1 = await worker.fetch(new Request(u), env());
  assert.equal(r1.status, 402);
  const pr = JSON.parse(Buffer.from(r1.headers.get("payment-required"), "base64").toString());
  assert.equal(pr.accepts[0].payTo, SELLER.address);
  assert.equal(pr.resource.url, "https://cadence.test/x402/pro_token_report");
  const sig = Buffer.from(JSON.stringify(await pay(pr))).toString("base64");
  const r2 = await worker.fetch(new Request(u, { headers: { "PAYMENT-SIGNATURE": sig } }), env());
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).symbol, "ARGUS");
  assert.equal(JSON.parse(Buffer.from(r2.headers.get("payment-response"), "base64").toString()).transaction, "0xsettled");
});

test("without a seller key, Pro tools say they're off and never ask for money", async () => {
  reset();
  const r = (await mcp({}, call("pro_token_report", { token: TOKEN }))).result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /aren't switched on/);
  const h = await worker.fetch(new Request("https://cadence.test/"), {});
  assert.equal((await h.json()).payments.enabled, false);
});

test("root lists Pro tools, prices and the receive address", async () => {
  reset();
  const j = await (await worker.fetch(new Request("https://cadence.test/"), env())).json();
  assert.equal(j.name, "cadence");
  assert.equal(j.payments.pay_to, SELLER.address);
  assert.deepEqual(j.pro_tools.map(t => t.price_usdc), [0.005, 0.005]);
});

test("openapi.json lists the Pro tools with price, x402 terms and schemas", async () => {
  for (const path of ["/openapi.json", "/.well-known/openapi.json"]) {
    const r = await worker.fetch(new Request("https://cadence.test" + path), env());
    assert.equal(r.status, 200);
    const o = await r.json();
    assert.equal(o.openapi, "3.1.0");
    assert.equal(o.servers[0].url, "https://cadence.test");
    for (const name of ["pro_wallet_report", "pro_token_report"]) {
      const op = o.paths["/x402/" + name].post;
      assert.equal(op.operationId, name);
      assert.equal(op["x-payment-info"].price.amount, "0.005000");
      assert.equal(op["x-payment-info"].protocols[0].x402.network, "eip155:5042");
      assert.equal(op["x-payment-info"].protocols[0].x402.payTo, SELLER.address);
      assert.ok(op.requestBody.content["application/json"].schema.required.length);
      assert.ok(op.responses[402]);
    }
  }
  const d = await (await worker.fetch(new Request("https://cadence.test/.well-known/x402"), env())).json();
  assert.deepEqual(d.resources, ["https://cadence.test/x402/pro_wallet_report", "https://cadence.test/x402/pro_token_report"]);
});

test("402 carries Bazaar discovery metadata; tools/list doesn't leak it", async () => {
  const r = await worker.fetch(new Request("https://cadence.test/x402/pro_token_report", { method: "POST", body: JSON.stringify({ token: TOKEN }) }), env());
  assert.equal(r.status, 402);
  const req = JSON.parse(Buffer.from(r.headers.get("payment-required"), "base64").toString());
  assert.equal(req.extensions.bazaar.info.input.type, "http");
  assert.equal(req.extensions.bazaar.info.input.method, "POST");
  assert.equal(req.extensions.bazaar.info.output.type, "json");
  assert.equal(req.resource.serviceName, "Cadence");
  assert.ok(req.resource.tags.length <= 5);
  assert.equal(req.accepts[0].extensions, undefined);
  const l = await mcp(env(), { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const pro = l.result.tools.find(t => t.name === "pro_token_report");
  assert.equal(pro.example, undefined); assert.equal(pro.outputExample, undefined);
});

const askPrice = async () => (await mcp(env(), call("pro_token_report", { token: TOKEN }))).result.structuredContent;
const payWith = async (p) => (await mcp(env(), call("pro_token_report", { token: TOKEN }, p))).result;

test("Base: the 402 offers it second, and a Base payment settles on Base with a Base seller proof", async () => {
  reset();
  const pr = await askPrice();
  assert.equal(pr.accepts.length, 2);
  assert.deepEqual(pr.accepts[1], { scheme: "exact", network: "eip155:8453", amount: "5000", asset: BASE_USDC, payTo: SELLER.address, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } });
  const r = await payWith(await pay(pr, { accepted: pr.accepts[1] }));
  assert.equal(r.isError, false);
  assert.equal(r._meta["x402/payment-response"].network, "eip155:8453");
  const { headers, body } = state.settles[0];
  assert.deepEqual(JSON.parse(body).paymentRequirements, pr.accepts[1]);
  const p = JSON.parse(Buffer.from(headers["Facilitator-Seller-Proof"], "base64url").toString());
  assert.equal(p.network, "eip155:8453");
  assert.equal(verifyTypedData({ ...PROOF_DOMAIN, chainId: 8453 }, PROOF_TYPES, { purpose: "settle", method: "POST", bodyHash: keccak256(toUtf8Bytes(body)), network: "eip155:8453",
    payTo: SELLER.address, nonce: p.nonce, issuedAt: p.issuedAt, expiresAt: p.expiresAt }, p.signature), SELLER.address);
});

test("Base over plain HTTP", async () => {
  reset();
  const u = `https://cadence.test/x402/pro_token_report?token=${TOKEN}`;
  const pr = JSON.parse(Buffer.from((await worker.fetch(new Request(u), env())).headers.get("payment-required"), "base64").toString());
  const sig = Buffer.from(JSON.stringify(await pay(pr, { accepted: pr.accepts[1] }))).toString("base64");
  const r = await worker.fetch(new Request(u, { headers: { "PAYMENT-SIGNATURE": sig } }), env());
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(Buffer.from(r.headers.get("payment-response"), "base64").toString()).network, "eip155:8453");
});

test("Base: the balance is read on Base, not Arc", async () => {
  reset(); state.baseBalance = 100n;
  const pr = await askPrice();
  assert.match((await payWith(await pay(pr, { accepted: pr.accepts[1] }))).structuredContent.error, /enough USDC on Base/);
  assert.equal(state.settles.length, 0);
});

test("Base: a second node is asked when the first is down; with both down nothing is charged", async () => {
  reset(); state.baseDown = ["mainnet.base.org"];
  const pr = await askPrice();
  assert.equal((await payWith(await pay(pr, { accepted: pr.accepts[1] }))).isError, false);
  assert.equal(state.baseCalls.length, 2);
  reset(); state.baseDown = ["base"];
  assert.match((await payWith(await pay(pr, { accepted: pr.accepts[1] }))).structuredContent.error, /couldn't read Base/);
  assert.equal(state.settles.length, 0);
});

test("networks can't be mixed: signature, USDC address or chain from another network is refused", async () => {
  reset();
  const pr = await askPrice(), [arc, base] = pr.accepts;
  for (const p of [await pay(pr, { accepted: base, domain: USDC_DOMAIN }), await pay(pr, { accepted: arc, domain: BASE_DOMAIN }),
    await pay(pr, { accepted: { ...base, asset: arc.asset } }), await pay(pr, { accepted: { ...arc, network: "eip155:1" } })])
    assert.match((await payWith(p)).structuredContent.error, /Payment invalid/);
  assert.equal(state.settles.length, 0);
});

test("openapi.json and the root list both networks", async () => {
  reset();
  const get = async (p) => (await worker.fetch(new Request("https://cadence.test" + p), env())).json();
  assert.deepEqual((await get("/openapi.json")).paths["/x402/pro_token_report"].post["x-payment-info"].protocols.map(p => p.x402.network), ["eip155:5042", "eip155:8453"]);
  assert.deepEqual((await get("/")).payments.networks, ["eip155:5042", "eip155:8453"]);
});

// ---------- the weekly sweep ----------
import { sweep, SAFE } from "../src/x402.js";
import { Transaction } from "ethers";
async function runSweep({ arc = 0n, base = 0n, eth = 0n, hang = [] }) {
  const sent = [], real = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((res, rej) => {
    if (hang.some(h => url.includes(h))) { init.signal.addEventListener("abort", () => rej(init.signal.reason)); return; }
    const { method, params } = JSON.parse(init.body), isBase = url.includes("base");
    const v = { eth_call: () => word(isBase ? base : arc), eth_getBalance: () => "0x" + eth.toString(16), eth_getTransactionCount: () => "0x7", eth_estimateGas: () => "0xc350", eth_gasPrice: () => "0x3b9aca00",
      eth_sendRawTransaction: () => { sent.push(Transaction.from(params[0])); return "0xok"; } }[method]();
    res(json({ jsonrpc: "2.0", id: 1, result: v }));
  });
  try { return { out: await sweep(env(), ["https://arc.test", "https://arc2.test"]), sent }; } finally { globalThis.fetch = real; }
}
test("sweep: under 1 USDC nothing moves", async () => {
  const { out, sent } = await runSweep({ arc: 5000n });
  assert.equal(out.Arc.swept, false); assert.equal(out.Base.swept, false); assert.equal(sent.length, 0);
});
test("sweep: each network's USDC goes to the Safe on that network, signed by the payment wallet", async () => {
  const { out, sent } = await runSweep({ arc: 3_000000n, base: 2_000000n, eth: 10n ** 15n });
  assert.ok(out.Arc.swept && out.Base.swept);
  assert.deepEqual(sent.map(t => [Number(t.chainId), t.to.toLowerCase(), t.from, t.nonce, t.value]), [[5042, USDC, SELLER.address, 7, 0n], [8453, BASE_USDC, SELLER.address, 7, 0n]]);
  const args = t => [t.data.slice(0, 10), "0x" + t.data.slice(34, 74), BigInt("0x" + t.data.slice(74))];
  assert.deepEqual(args(sent[0]), ["0xa9059cbb", SAFE.toLowerCase(), 2_980000n]);
  assert.deepEqual(args(sent[1]), ["0xa9059cbb", SAFE.toLowerCase(), 2_000000n]);
  assert.equal(out.Arc.tx, sent[0].hash);
});
test("sweep: Base waits while the wallet has no ETH there", async () => {
  const { out, sent } = await runSweep({ base: 2_000000n });
  assert.match(out.Base.reason, /needs a little ETH on Base/); assert.equal(sent.length, 0);
});
test("sweep: a node that never answers can't hang it, and the next node is used", async () => {
  const t0 = Date.now(), awake = setInterval(() => {}, 500); // Node doesn't wait for AbortSignal.timeout by itself
  const { out } = await runSweep({ arc: 5000n, hang: ["mainnet.base.org"] });
  assert.match(out.Base.reason, /below/);
  clearInterval(awake);
  assert.ok(Date.now() - t0 < 9000);
});
