// chord_stats on a fake chain: two contracts' worth of offers, fills from logs, months, repeat wallets, exclusions.
import test from "node:test"; import assert from "node:assert/strict";
import { chordStats, CONTRACTS } from "../src/stats.js";
const W = (n) => BigInt(n).toString(16).padStart(64, "0"), A = (c) => "0x" + c.repeat(40), AW = (a) => a.slice(2).padStart(64, "0");
const T = Date.UTC(2026, 10, 20) / 1000, D = Date.UTC(2026, 11, 3) / 1000;
// offers per contract: [maker, usdc, status(2=filled), createdAt]
const world = {
  [CONTRACTS[1][1]]: [[A("a"), 500, 2, T], [A("b"), 200, 1, T]],
  [CONTRACTS[2][1]]: [[A("a"), 1000, 2, D], [A("c"), 300, 2, D], [A("e"), 50, 2, D]],
};
const fills = { [CONTRACTS[1][1]]: { 1: [A("b"), 100] }, [CONTRACTS[2][1]]: { 1: [A("b"), 200], 2: [A("a"), 200], 3: [A("f"), 300] } };
const deps = {
  async call(to, data) {
    const o = world[to] || [];
    if (data === "0x5f5d0655") return "0x" + W(o.length + 1);
    const id = Number(BigInt("0x" + data.slice(10))), x = o[id - 1];
    return "0x" + AW(x[0]) + W(0) + AW(A("9")) + W(BigInt(x[1]) * 1000000n) + W(1) + W(0) + W(x[2]) + W(x[3]) + W(0) + W(0);
  },
  async rpc(m, p) { return { timestamp: "0x" + (Number(p[0]) >= 200 ? D + 60 : T + 60).toString(16) }; },
  async explorer(path) {
    const c = path.split("/")[2], f = fills[c] || {};
    return { items: Object.entries(f).map(([id, [tk, blk]]) => ({ topics: ["0xd5f3552d5f96296cf317f1ff0718c8430d2e840d3f949d1605e153e8f583a958", "0x" + W(id), "0x" + AW(tk), null], block_number: blk, transaction_hash: "0xt" + id })), next_page_params: null };
  },
};
test("totals, months and repeats", async () => {
  const s = await chordStats(deps);
  assert.equal(s.totals.fills, 4); assert.equal(s.totals.volume_usdc, 1850); assert.equal(s.totals.offers_made, 5);
  // a: 3 trades, b: 2 → repeat wallets 2; pair a-b traded twice → 1 repeat counterparty
  assert.equal(s.totals.repeat_wallets, 2); assert.equal(s.totals.repeat_counterparties, 1);
  assert.deepEqual(s.by_month.map((m) => [m.month, m.fills, m.volume_usdc]), [["2026-11", 1, 500], ["2026-12", 3, 1350]]);
  assert.equal(s.fills[0].tx.startsWith("0xt"), true);
});
test("excluded wallets drop out everywhere", async () => {
  const s = await chordStats(deps, { exclude: [A("a")] });
  assert.equal(s.totals.fills, 1); assert.equal(s.totals.volume_usdc, 50); assert.equal(s.totals.offers_made, 3);
});
