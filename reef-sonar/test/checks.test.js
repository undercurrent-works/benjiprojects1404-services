import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, ROUTER_DUST } from "../src/checks.js";

const ok = { wbdagSupply: 100n, wbdagBacking: 100n, routerBdag: 0n, routerWbdag: 0n, pools: [{ pair: "0xp", symbol: "REEF", r0: 10n, r1: 20n, b0: 10n, b1: 25n }] };

test("all rules hold, including a pool holding more than its reserves", () => {
  assert.deepEqual(evaluate(ok), { ok: true, fails: [], pools: 1 });
});
test("WBDAG under-backed", () => {
  assert.match(evaluate({ ...ok, wbdagSupply: 101n }).fails[0], /WBDAG not fully backed/);
});
test("Router holding BDAG or WBDAG above dust", () => {
  assert.equal(evaluate({ ...ok, routerBdag: ROUTER_DUST }).ok, true, "dust ignored");
  assert.match(evaluate({ ...ok, routerWbdag: ROUTER_DUST + 1n }).fails[0], /Router holds/);
});
test("pool holding less than recorded", () => {
  assert.match(evaluate({ ...ok, pools: [{ ...ok.pools[0], b1: 19n }] }).fails[0], /REEF pool 0xp holds less/);
});
