// ReefGuard (21 Dec 2026, Leirza): checks that couldn't run are never shown as passes, admin powers are matched by
// full signature, and positions only list locks the address still owns. The chain, Reef's API and the explorer
// are mocked here, so these run offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Interface } from "ethers";
import { TOOLS, adminLines } from "../src/tools.js";
import { RPCS, IF } from "../src/chain.js";

const BURN = new Set(["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]);
const fn = (sig, mut = "nonpayable") => {
  const name = sig.slice(0, sig.indexOf("(")), args = sig.slice(sig.indexOf("(") + 1, -1);
  return { type: "function", name, stateMutability: mut, inputs: args ? args.split(",").map((type) => ({ type })) : [] };
};
const STD = ["transfer(address,uint256)", "approve(address,uint256)", "transferFrom(address,address,uint256)"].map((s) => fn(s));
const OWNER = "0x1111111111111111111111111111111111111111", DEAD = "0x000000000000000000000000000000000000dead";
const states = (lines) => lines.map((x) => x[0]);

test("admin check: plain token and standard burn are fine", () => {
  assert.deepEqual(states(adminLines([...STD, fn("burn(uint256)")], null, null, false, BURN)), ["ok"]);
});
test("admin check: burn(address,uint256) is an admin power, not a standard burn", () => {
  const l = adminLines([...STD, fn("burn(address,uint256)")], OWNER, null, false, BURN);
  assert.equal(l[0][0], "warn"); assert.match(l[0][1], /burn/);
});
test("admin check: synonyms the old list missed are caught", () => {
  for (const s of ["setSellFee(uint256)", "setBuyFee(uint256)", "freeze(address)", "addBlacklist(address)", "grantRole(bytes32,address)", "clawback(address)", "setPool(address)"])
    assert.equal(adminLines([...STD, fn(s)], OWNER, null, false, BURN).at(-1)[0], "warn", s);
});
test("admin check: renounced owner doesn't clear roles or a pending owner", () => {
  assert.equal(adminLines([...STD, fn("mint(address,uint256)"), fn("grantRole(bytes32,address)")], DEAD, null, false, BURN).at(-1)[0], "warn");
  assert.equal(adminLines([...STD, fn("mint(address,uint256)"), fn("pendingOwner()", "view")], DEAD, OWNER, false, BURN).at(-1)[0], "warn");
  const ok = adminLines([...STD, fn("mint(address,uint256)")], DEAD, null, false, BURN).at(-1);
  assert.equal(ok[0], "ok"); assert.match(ok[1], /owner-only/); assert.match(ok[1], /anyone can call/);
});
test("admin check: empty ABI and proxies", () => {
  assert.deepEqual(states(adminLines([], null, null, false, BURN)), ["na"]);
  assert.equal(adminLines(STD, null, null, true, BURN)[0][0], "warn");
  assert.equal(adminLines(STD, null, null, null, BURN)[0][0], "na");
});

// ---------- a tiny fake chain ----------
const T = "0x2222222222222222222222222222222222222222", P = "0x3333333333333333333333333333333333333333";
const A = "0x4444444444444444444444444444444444444444", B = "0x5555555555555555555555555555555555555555";
const pad = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
const lockIf = IF.lock;
function mockFetch({ rpcDown = false, explorerDown = false, apiPairDown = false, abi = STD, ownerAddr = null } = {}) {
  return async (url, opts) => {
    url = String(url);
    const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (RPCS.includes(url)) {
      const body = JSON.parse(opts.body), many = Array.isArray(body), calls = many ? body : [body];
      const res = calls.map((c) => {
        if (c.method === "eth_blockNumber") return { id: c.id, result: "0x100" };
        if (rpcDown) return { id: c.id, error: { message: "request timed out" } };
        if (c.method === "eth_getBalance") return { id: c.id, result: "0x0" };
        if (c.method === "eth_getStorageAt") return { id: c.id, result: pad(0) };
        const { to, data } = c.params[0], sel = data.slice(0, 10);
        if (sel === "0x18160ddd") return { id: c.id, result: pad(10n ** 24n) }; // totalSupply
        if (sel === "0x8da5cb5b" && ownerAddr) return { id: c.id, result: pad(ownerAddr) };
        if (to.toLowerCase() === "0xd999d2e6efc1d30143e23c3cc736adedff95c2a1") {
          if (sel === lockIf.getFunction("locksForOwner").selector) return { id: c.id, result: lockIf.encodeFunctionResult("locksForOwner", [[1n, 1n, 2n]]) };
          const id = Number(lockIf.decodeFunctionData("getLock", data)[0]);
          return { id: c.id, result: lockIf.encodeFunctionResult("getLock", [[T, id === 1 ? A : B, 10n ** 18n, 1n, 9999999999n, false]]) };
        }
        if (sel === IF.erc20.getFunction("balanceOf").selector) return to.toLowerCase() === T ? { id: c.id, error: { message: "timeout" } } : { id: c.id, result: pad(0) };
        if (sel === IF.hs.getFunction("totalOffers").selector) return { id: c.id, result: pad(0) };
        if (sel === IF.pair.getFunction("totalSupply").selector) return { id: c.id, result: pad(10n ** 18n) };
        return { id: c.id, error: { message: "execution reverted" } };
      });
      return json(many ? res : res[0]);
    }
    if (url.includes("reefdex.fyi/api/v1/pairs/")) return apiPairDown ? json({}, 500) : json(null, 404);
    if (url.includes("reefdex.fyi/api/v1/pairs")) return json({ pairs: [{ token: T, symbol: "TST", decimals: 18, pair: P, priceBDAG: 1, reserveBDAG: 1, reserveToken: 1 }] });
    if (url.includes("/smart-contracts/")) return explorerDown ? json({}, 500) : json({ is_verified: true, abi });
    return json({}, 404);
  };
}
const run = (name, args) => TOOLS.find((t) => t.name === name).run(args);

test("token safety: explorer, API and node errors give 'incomplete', never 'ok'", async () => {
  globalThis.fetch = mockFetch({ rpcDown: true, explorerDown: true, apiPairDown: true });
  const r = await run("reef_token_safety", { token: T });
  assert.equal(r.summary, "incomplete");
  assert.ok(r.checks.some((c) => c.status === "na" && /Transfer tax/.test(c.text)), "tax must say it couldn't check");
});
test("token safety: hostile burn(address,uint256) is flagged", async () => {
  globalThis.fetch = mockFetch({ abi: [...STD, fn("burn(address,uint256)")], ownerAddr: OWNER });
  const r = await run("reef_token_safety", { token: T });
  assert.equal(r.summary, "caution");
});
test("token safety: a busy node that refuses the owner read is not an answer (31 Dec 2026)", async () => {
  const world = { abi: [...STD, fn("mint(address,uint256)"), fn("owner()", "view")], ownerAddr: OWNER }, well = mockFetch(world);
  globalThis.fetch = well; const right = await run("reef_token_safety", { token: T });
  let refusals = 0;
  globalThis.fetch = async (url, opts) => {
    const r = await well(url, opts); if (!RPCS.includes(String(url)) || refusals >= 3) return r;
    const j = await r.json(), asked = [].concat(JSON.parse(opts.body)); if (!Array.isArray(j)) return new Response(JSON.stringify(j));
    return new Response(JSON.stringify(j.map((x) => (asked[x.id] && asked[x.id].method === "eth_call" && asked[x.id].params[0].data.startsWith("0x8da5cb5b") ? (refusals++, { id: x.id, error: { code: -32005, message: "rate limit exceeded" } }) : x))));
  };
  const busy = await run("reef_token_safety", { token: T });
  assert.ok(refusals > 0); assert.deepEqual(busy.checks, right.checks); assert.ok(right.checks.some((c) => /Owner can call/.test(c.text)), JSON.stringify(right.checks));
});
test("token safety: verified but empty ABI is not a 'Plain token'", async () => {
  globalThis.fetch = mockFetch({ abi: [] });
  const r = await run("reef_token_safety", { token: T });
  assert.equal(r.summary, "incomplete");
  assert.ok(!r.checks.some((c) => /Plain token/.test(c.text)));
});
test("positions: only locks the address still owns, once each; failed reads are listed", async () => {
  globalThis.fetch = mockFetch();
  const r = await run("reef_positions", { address: A });
  assert.deepEqual(r.reef_lock.map((l) => l.id), [1]);
  assert.equal(r.complete, false);
  assert.ok(r.could_not_read.includes("TST balance"));
});
