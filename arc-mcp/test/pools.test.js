// Which big holders are pools: the exchange's factory decides, never the contract's name.
import test from "node:test";
import assert from "node:assert/strict";
import { findPools, FACTORIES, V4_MANAGER } from "../src/pools.js";

const TOKEN = "0xece5ca8bf9220718e5727754026757512212cb3c", USDC = "0x3600000000000000000000000000000000000000", OTHER = "0xaef4b506c532b217cf7b40fa22c508ac175ea761";
const [V2, V3, CL] = Object.keys(FACTORIES);
const w = a => "0x" + a.replace(/^0x/, "").padStart(64, "0");
const addr = n => "0x" + String(n).repeat(40);
// A pretend chain: contracts by address, and the pools each factory really made.
const chain = (contracts, made, down = () => false) => async calls => calls.map(({ to, data }) => {
  if (down(to, data)) return null;
  const c = contracts[to], sel = data.slice(0, 10);
  if (c) return { "0xc45a0155": c.factory && w(c.factory), "0x0dfe1681": c.t0 && w(c.t0), "0xd21220a7": c.t1 && w(c.t1), "0xddca3f43": c.fee && w(c.fee), "0xd0c93a7c": c.ts && w(c.ts) }[sel] || false;
  const hit = (made[to] || []).find(m => data === FACTORIES[to].get + w(m.t0).slice(2) + w(m.t1).slice(2) + (m.by ? w(m.by).slice(2) : ""));
  return w(hit ? hit.pool : "0x0");
});

test("real v2, v3 and concentrated pools are confirmed by their factory", async () => {
  const contracts = { [addr(1)]: { factory: V2, t0: USDC, t1: TOKEN }, [addr(2)]: { factory: V3, t0: USDC, t1: TOKEN, fee: "2710", ts: "c8" }, [addr(3)]: { factory: CL, t0: TOKEN, t1: OTHER, fee: "64", ts: "a" } };
  const made = { [V2]: [{ t0: USDC, t1: TOKEN, pool: addr(1) }], [V3]: [{ t0: USDC, t1: TOKEN, by: "2710", pool: addr(2) }], [CL]: [{ t0: TOKEN, t1: OTHER, by: "a", pool: addr(3) }] };
  assert.deepEqual(await findPools(chain(contracts, made), TOKEN, Object.keys(contracts)), { [addr(1)]: true, [addr(2)]: true, [addr(3)]: true });
});

test("a contract that only pretends to be a pool isn't one", async () => {
  const contracts = {
    [addr(4)]: { factory: V3, t0: USDC, t1: TOKEN, fee: "2710" }, // names the real factory, which made another pool for this pair
    [addr(5)]: { factory: OTHER, t0: USDC, t1: TOKEN, fee: "2710" }, // its own factory
    [addr(6)]: { factory: V2, t0: USDC, t1: OTHER }, // a real pool, for other tokens
    [addr(7)]: {} }; // answers nothing
  const made = { [V3]: [{ t0: USDC, t1: TOKEN, by: "2710", pool: addr(2) }], [V2]: [{ t0: USDC, t1: OTHER, pool: addr(6) }] };
  assert.deepEqual(await findPools(chain(contracts, made), TOKEN, Object.keys(contracts)), { [addr(4)]: false, [addr(5)]: false, [addr(6)]: false, [addr(7)]: false });
});

test("Uniswap v4's shared contract is its own kind, whatever the capitals, and needs no question", async () => {
  assert.deepEqual(await findPools(async () => assert.fail("nothing to ask"), TOKEN, ["0x8366A39cc670B4001A1121B8F6A443A643e40951"]), { [V4_MANAGER]: "v4" });
});

test("no answer isn't a no", async () => {
  const contracts = { [addr(1)]: { factory: V2, t0: USDC, t1: TOKEN } }, made = { [V2]: [{ t0: USDC, t1: TOKEN, pool: addr(1) }] };
  assert.deepEqual(await findPools(chain(contracts, made, () => true), TOKEN, [addr(1)]), { [addr(1)]: null });
  assert.deepEqual(await findPools(chain(contracts, made, to => to === V2), TOKEN, [addr(1)]), { [addr(1)]: null });
});

test("a contract that isn't a pool costs one question", async () => {
  let n = 0;
  const read = chain({ [addr(7)]: {}, [addr(8)]: {} }, {});
  await findPools(async calls => { n += calls.length; return read(calls); }, TOKEN, [addr(7), addr(8)]);
  assert.equal(n, 2);
});
