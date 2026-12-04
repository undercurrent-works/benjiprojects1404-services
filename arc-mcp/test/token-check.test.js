// chord_token_check on Argus launchpad tokens: minimal clones are followed to the real code, the three Argus token
// kinds are told apart by their portal, and their pool-trade taxes are read. Arc RPC is mocked with values read from
// mainnet on 4 Dec 2026 (ARGUS, DIVIDEND, UNB).
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const w = v => BigInt(v).toString(16).padStart(64, "0");
const aw = a => a.toLowerCase().slice(2).padStart(64, "0");
const clone = impl => "0x363d3d373d3d3d363d73" + impl.slice(2) + "5af43d82803e903d91602b57fd5bf3";
const push4 = (...s) => "0x" + s.map(x => "63" + x).join("") + "00";

const P3 = "0x0f1c7cb26d6cd36bd4189e41947658b39437587a", P4 = "0xb021be536808f551b31789422fd28a6c9c6e97da", P5 = "0xeed7559b8a6abf64427dc41cb5cc6400109c5d93";
const V3 = "0x1111111111111111111111111111111111111111", IMPL3 = "0x122c82cfca7a3a2227285cc21f4522e8f551db3a";
const V4 = "0x2222222222222222222222222222222222222222", IMPL4 = "0x1b74922c01ddfd9c77b37d02c0a236611e8fe500";
const V5 = "0x3333333333333333333333333333333333333333", HOOK = "0x05e803544851e2c9ab0157360173b047eb5820cc";
const OTHER = "0x4444444444444444444444444444444444444444";
const CREATOR = "0x7d613c6316ede9d257f3bf512777cb4ea4a6bee4";

const CODE = {
  [V3]: clone(IMPL3), [IMPL3]: push4("6425666b", "eb1e7387", "f2865b43", "b15be2f5", "8da5cb5b"),
  [V4]: clone(IMPL4), [IMPL4]: push4("6425666b", "5293fc6f", "8da5cb5b"),
  [V5]: push4("6425666b", "7f5a7c7b", "e2fdcc17"),
  [OTHER]: push4("6425666b", "8da5cb5b"),
};
const CALLS = {
  [V3]: { "0x6425666b": "0x" + aw(P3), "0xeb1e7387": "0x" + w(100) + w(100), "0xe7c2b772": "0x" + w(1), "0x9963b6a4": "0x" + w(0), "0x8da5cb5b": "0x" + aw(CREATOR) },
  [V4]: { "0x6425666b": "0x" + aw(P4), "0x8da5cb5b": "0x" + aw(CREATOR) },
  [P4]: { ["0x9b5973ed" + aw(V4)]: "0x" + w(1100) },
  [V5]: { "0x6425666b": "0x" + aw(P5), "0x7f5a7c7b": "0x" + aw(HOOK) },
  [HOOK]: { "0xc473413a": "0x" + w(400), "0xcffd129c": "0x" + w(400) },
  [OTHER]: { "0x6425666b": "0x" + aw("0x9999999999999999999999999999999999999999"), "0x8da5cb5b": "0x" + aw(CREATOR) },
};

globalThis.fetch = async (input, init = {}) => {
  const { method, params } = JSON.parse(init.body);
  let result = "0x";
  if (method === "eth_getCode") result = CODE[params[0].toLowerCase()] || "0x";
  else if (method === "eth_getStorageAt") result = "0x" + w(0);
  else if (method === "eth_call") {
    const { to, data } = params[0];
    result = (CALLS[to.toLowerCase()] || {})[data];
    if (result === undefined) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "execution reverted" } }));
  }
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { headers: { "content-type": "application/json" } });
};

async function check(token) {
  const req = new Request("https://mcp.test/mcp", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chord_token_check", arguments: { token } } }) });
  const res = await (await worker.fetch(req, {}, { waitUntil() {} })).json();
  assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
  return res.result.structuredContent;
}

test("Argus v3 tax token: clone followed, 1%/1% pool tax, no transfer-tax flag", async () => {
  const r = await check(V3);
  assert.match(r.code, /minimal clone of 0x122c82cf.*can't be upgraded/);
  assert.equal(r.argus.type, "Argus tax token (Uniswap v3)");
  assert.deepEqual(r.argus.pool_trade_tax, { buy_pct: 1, sell_pct: 1 });
  assert.equal(r.argus.graduated, true);
  assert.match(r.argus.wallet_to_wallet_tax, /none/);
  assert.deepEqual(r.flags, []);
  assert.equal(r.clean, true);
});

test("Argus v4 launch token: fee read from its portal, owner has no powers", async () => {
  const r = await check(V4);
  assert.equal(r.argus.type, "Argus launch token (Uniswap v4)");
  assert.equal(r.argus.pool_trade_fee_pct, 11);
  assert.match(r.argus.owner_can, /^nothing/);
});

test("Argus v5 rewarded token: buy/sell tax read from its hook", async () => {
  const r = await check(V5);
  assert.equal(r.argus.type, "Argus rewarded token (Uniswap v4 hook)");
  assert.equal(r.argus.hook, HOOK);
  assert.deepEqual(r.argus.pool_trade_tax, { buy_pct: 4, sell_pct: 4 });
  assert.equal(r.code, undefined);
});

test("a portal() from an unknown launchpad isn't called Argus", async () => {
  const r = await check(OTHER);
  assert.equal(r.argus, undefined);
});
