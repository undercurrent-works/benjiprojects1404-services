// Big Swell: the rules, the ways someone might try to get round them, and reading the chain.
import test from "node:test";
import assert from "node:assert/strict";
import worker, { run } from "../src/index.js";
import { SWELL as R, liquidity, card, potFor, share, results, decodeMoves, minute, OUT } from "../src/swell.js";
import * as H from "../src/history.js";
import { d1 } from "./d1.js";
import { fakeNet, W, AW, PAIR } from "./net.js";

const DAY = 86400, at = (d) => R.start + Math.round(d * DAY), A = "0x" + "a1".repeat(20), B = "0x" + "b2".repeat(20);
const add = (d, bdag, lp = bdag, pair = "p") => ({ pair, ts: at(d), lp, bdag }), take = (d, lp, pair = "p") => ({ pair, ts: at(d), lp: -lp, bdag: 0 });
const buy = (d, pair, bdag = 500) => ({ pair, ts: at(d), bdag });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${a} is not ${b}`);

test("dates: four whole weeks, from the minute the LP reward ends", () => {
  assert.equal(new Date(R.start * 1000).toISOString(), "2027-01-11T02:00:00.000Z"); assert.equal(R.end - R.start, 28 * DAY);
  assert.equal(new Date(R.end * 1000).toISOString(), "2027-02-08T02:00:00.000Z");
});
test("stamp 1 and 2: three pools, three weeks, 500 BDAG or more", () => {
  const c = (t, up = R.end) => card(t, [], up);
  assert.deepEqual(c([buy(0, "a"), buy(1, "b"), buy(2, "c")]).stamps, [true, false, false]);
  assert.deepEqual(c([buy(0, "a"), buy(7, "a"), buy(21, "a")]).stamps, [false, true, false]);
  assert.deepEqual(c([buy(0, "a"), buy(1, "a"), buy(6.99, "a")]).weeks, [0]); // one week is one week
  assert.equal(c([buy(0, "a", 499), buy(1, "b", 494), buy(2, "c")]).pools.length, 2); // 1% off is fine, more isn't
  assert.equal(c([buy(-0.01, "a"), buy(28, "b")]).pools.length, 0); // before and after don't count
  assert.equal(c([buy(1, "a"), buy(9, "b")], at(5)).pools.length, 1); // nothing from the future
});
test("stamp 3: 10,000 BDAG, 14 days in a row", () => {
  const l = (m, up = R.end) => liquidity(m, up);
  assert.equal(l([add(0, 10000)], at(13.9)).done, null); assert.equal(l([add(0, 10000)], at(14)).done, at(14));
  assert.equal(l([add(14, 10000)]).done, R.end); assert.equal(l([add(14.01, 10000)]).done, null); // the last moment to start
  assert.equal(l([add(0, 9950)]).done, at(14)); assert.equal(l([add(0, 9800)]).done, null);
  assert.equal(l([add(0, 6000), add(3, 4000, 4000, "q")]).done, at(17)); // two pools together
  assert.equal(l([add(0, 10000), take(13, 1000), add(13, 1000)]).done, at(27)); // taking some out starts the 14 days again
  near(l([add(0, 10000), take(13, 1000)]).days, 13);
  near(l([add(0, 10000), take(7, 10000)]).bdagDays, 70000); near(l([add(0, 10000), take(7, 5000)]).bdagDays, 70000 + 21 * 5000);
  assert.equal(l([add(0, 10000), take(7, 10000)]).value, 0);
});
test("old liquidity taken out and put back earns nothing", () => {
  near(liquidity([take(0, 50000), add(0.01, 50000)], R.end).bdagDays, 0);
  near(liquidity([take(0, 50000), add(1, 60000)], at(2)).value, 10000); // only what's new
  near(liquidity([add(0, 10000), take(1, 30000), add(2, 20000)], at(3)).value, 0); // out: 10,000 new and 20,000 old
});
test("your own token's pool never counts for you", () => {
  const c = card([buy(0, "mine"), buy(1, "b"), buy(2, "c")], [add(0, 90000, 1, "mine")], R.end, (p) => p === "mine");
  assert.deepEqual(c.stamps, [false, false, false]); assert.equal(c.bdagDays, 0);
});
test("the pot grows at 5, 10 and 20 full cards", () => {
  assert.deepEqual([0, 4, 5, 9, 10, 19, 20, 300].map((n) => potFor(n)), [0, 0, 1500, 1500, 2500, 2500, 4000, 4000]);
});
test("sharing: by size and time, 25% at most, never more than the pot", () => {
  const s = share(new Map([["a", 1000], ["b", 10], ["c", 10], ["d", 10], ["e", 10]]), 1500);
  assert.equal(s.get("a"), 375); for (const k of "bcde") assert.equal(s.get(k), 281.25);
  for (let i = 0; i < 300; i++) {
    const n = 5 + Math.floor(Math.random() * 40), w = new Map(Array.from({ length: n }, (_, k) => ["w" + k, Math.random() ** 6 * 1e9])), pot = potFor(n), o = share(w, pot), sum = [...o.values()].reduce((x, y) => x + y, 0);
    assert.ok(sum <= pot + 1e-6 && sum > pot - n * 0.011, `${sum} of ${pot}`); assert.ok([...o.values()].every((v) => v <= pot * R.cap + 1e-9));
  }
  assert.equal(share(new Map(), 1500).size, 0); assert.equal([...share(new Map([["a", 5]]), 1500).values()][0], 375);
});
const fullCard = (w, size = 10000, d = 0) => ({ trades: [[d, "a"], [d + 7, "b"], [d + 14, "c"]].map(([x, p]) => ({ trader: w, ...buy(x, p) })), moves: [{ wallet: w, ...add(d, size) }] });
const many = (list) => ({ trades: list.flatMap((x) => x.trades), moves: list.flatMap((x) => x.moves), now: R.end });
test("everyone together: order, 10 REEF for the first 100, team wallets out", () => {
  const w = (i) => "0x" + i.toString(16).padStart(40, "0");
  const r = results(many(Array.from({ length: 103 }, (_, i) => fullCard(w(i + 1), 10000, i / 1000))));
  assert.equal(r.full, 103); assert.equal(r.pot, 4000); assert.equal(r.cards.reduce((s, c) => s + c.card, 0), 1000); assert.equal(r.cards[99].card, 10); assert.equal(r.cards[100].card, 0); assert.ok(r.cards[100].pot > 0);
  assert.ok(r.cards.reduce((s, c) => s + c.card + c.pot, 0) <= 5000); assert.equal(r.next, null);
  const team = [...OUT][0]; assert.equal(OUT.size, 27); assert.equal(results(many([fullCard(team), fullCard(A)])).cards.length, 1);
  assert.deepEqual(results(many([fullCard(A)])).next, { cards: 5, pot: 1500 });
  for (const x of ["0x000000000000000000000000000000000000dead", ZERO, LOCK]) assert.equal(results({ trades: [], moves: [{ wallet: x, ...add(0, 70000) }], now: R.end }).started, 0); // burned or locked: nobody's card
});
test("splitting liquidity over many wallets doesn't get a bigger share", () => {
  const w = (i) => "0x" + i.toString(16).padStart(40, "0"), others = Array.from({ length: 20 }, (_, i) => fullCard(w(i + 1), 50000));
  const one = results(many([...others, fullCard(A, 100000)])).cards.find((c) => c.wallet === A).pot;
  const ten = results(many([...others, ...Array.from({ length: 10 }, (_, i) => fullCard(w(500 + i), 10000))])).cards.filter((c) => c.liq < 50000).reduce((s, c) => s + c.pot, 0);
  assert.ok(ten <= one + 0.11, `${ten} against ${one}`);
});

const TR = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", MI = "0x4c209b5fc8ad50758f13e2e1088ba56a560dff690a1c6fef26394f4c03821c4f";
const E = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 12n, ZERO = "0x" + "0".repeat(40), LOCK = "0xd999d2e6efc1d30143e23c3cc736adedff95c2a1", FEE = "0x" + "fe".repeat(20);
let n = 0; const tr = (tx, block, from, to, lp) => ({ address: PAIR, transactionHash: "0x" + tx, blockNumber: "0x" + block.toString(16), logIndex: "0x" + (++n).toString(16), topics: [TR, "0x" + AW(from), "0x" + AW(to)], data: "0x" + W(E(lp)) });
const mi = (tx, block, a0, a1) => ({ address: PAIR, transactionHash: "0x" + tx, blockNumber: "0x" + block.toString(16), logIndex: "0x" + (++n).toString(16), topics: [MI, "0x" + AW(FEE)], data: "0x" + W(E(a0)) + W(E(a1)) });
test("reading the pool's events", () => {
  const logs = [tr("01", 1, ZERO, FEE, 3), tr("01", 1, ZERO, A, 70), mi("01", 1, 5000, 999), // adding: the protocol's fee comes first
    tr("02", 2, A, PAIR, 20), tr("02", 2, ZERO, FEE, 1), tr("02", 2, PAIR, ZERO, 20),         // taking out
    tr("03", 3, A, LOCK, 50), tr("04", 4, LOCK, A, 50), tr("05", 5, A, B, 10)];               // locking, unlocking, sending on
  const by = { [PAIR]: { bdagIs0: true } }, r = decodeMoves(logs.reverse(), by).map((x) => [x.wallet, x.lp, x.bdag]);
  assert.deepEqual(r, [[A, 70, 10000], [A, -20, 0], [A, -10, 0]]);
  assert.equal(decodeMoves(logs, { [PAIR]: { bdagIs0: false } })[0].bdag, 1998);
});

// A chain where block b happens at R.start + (b - 1000) * 60 seconds.
const chain = (events, world = {}) => {
  const asked = []; const rpc = async (calls) => calls.map((c) => {
    asked.push(c);
    if (c.method === "eth_getLogs") { const f = c.params[0], a = parseInt(f.fromBlock, 16), b = parseInt(f.toBlock, 16); if (world.fail && world.fail(a, b)) return null;
      if (f.address === "factory") return [{ transactionHash: "0xmade", data: "0x" + AW(PAIR) + W(1) }];
      return events.filter((l) => { const k = parseInt(l.blockNumber, 16); return k >= a && k <= b; }); }
    if (c.method === "eth_getBlockByNumber") return { timestamp: "0x" + (R.start + (parseInt(c.params[0], 16) - 1000) * 60).toString(16) };
    if (c.method === "eth_getTransactionByHash") return { from: c.params[0] === "0xmade" ? B : A };
  });
  return { rpc, asked };
};
const pairs = [{ pair: PAIR }], byPair = { [PAIR]: { bdagIs0: true } };
test("minute by minute: quiet before the start, catches up after an outage, stops after the last count", async () => {
  const db = d1(); await H.ensureSchema(db); db.raw.exec(`INSERT INTO pools VALUES ('${PAIR}', 5, 1)`);
  const events = [tr("0a", 990, ZERO, A, 9), mi("0a", 990, 9000, 1), tr("0b", 1001, ZERO, A, 7), mi("0b", 1001, 5000, 1), tr("0c", 9000, ZERO, B, 7), mi("0c", 9000, 5000, 1)];
  const { rpc, asked } = chain(events), sw = {}, go = (now, top) => minute(db, rpc, { sw, pairs, byPair, factory: "factory", top, now });
  assert.equal(await go(R.start - 1, 999), null); assert.equal(asked.length, 0); assert.deepEqual(sw, {});
  let r = await go(at(0) + 120, 1002); assert.equal(r.cards.length, 1); assert.equal(r.cards[0].liq, 10000); assert.equal(r.full, 0); // the one before the start isn't there
  assert.equal(await go(at(0) + 180, 1003), null); // worked out every five minutes
  r = await go(at(14.1), 21304); assert.equal(sw.last, 21304); assert.equal(r.cards.length, 1); assert.deepEqual(r.cards[0].stamps, [false, false, true]); // B made this pool: it's their own token
  assert.equal(sw.makers[PAIR], B); assert.equal(r.final, false);
  while (!(r && r.final)) { r = await go(R.end + 4000, 1000 + 28 * 1440 + 66); }
  assert.equal(sw.done, true); const before = asked.length; assert.equal(await go(R.end + 9000, 99999), null); assert.equal(asked.length, before);
});
test("a node that fails: no gap, the same blocks are read again", async () => {
  const db = d1(); await H.ensureSchema(db); let down = true;
  const { rpc } = chain([tr("0d", 5000, ZERO, A, 7), mi("0d", 5000, 5000, 1)], { fail: (a) => down && a > 3000 }), sw = { last: 1000, makers: { [PAIR]: B } }, go = (now = at(4)) => minute(db, rpc, { sw, pairs, byPair, factory: "factory", top: 6000, now });
  let r = await go(); assert.equal(sw.last, 4000); assert.equal(r.behind, 2000); assert.equal(r.cards.length, 0);
  await assert.rejects(go); assert.equal(sw.last, 4000); down = false; r = await go(at(4) + 300); assert.equal(r.cards[0].liq, 10000); assert.equal(r.behind, 0);
});
test("a long outage: the trades the alerts skipped are read too, and only then", async () => {
  const db = d1(); await H.ensureSchema(db); const sw = { last: 1000, makers: { [PAIR]: B } }, SW = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
  const swap = { address: PAIR, transactionHash: "0x0e", blockNumber: "0x7d0", logIndex: "0x1", topics: [SW, "0x" + AW(FEE), "0x" + AW(FEE)], data: "0x" + W(E(700)) + W(0) + W(0) + W(E(70)) };
  const { rpc, asked } = chain([swap]), go = (top, now) => minute(db, rpc, { sw, pairs: [{ pair: PAIR }], byPair: { [PAIR]: { bdagIs0: true, decimals: 18 } }, factory: "factory", top, now });
  const r = await go(9000, at(6)); assert.equal(r.cards[0].wallet, A); assert.deepEqual(r.cards[0].pools, [PAIR]);
  asked.length = 0; await go(9100, at(6) + 60); assert.ok(!JSON.stringify(asked).includes(SW));
});
test("inside Reef Sonar: nothing before the start, and the page's address always answers", async () => {
  const env = { DB: d1() }, posts = fakeNet({ height: 5000, rB: 10n ** 24n, rT: 10n ** 24n, events: [], swaps: [] });
  await run(env, R.start - 100); const r = await run(env, R.start - 40); assert.deepEqual(r.errors, []);
  assert.ok(!posts.asked.some((c) => c.method === "eth_getLogs" && JSON.stringify(c).includes(TR)));
  const g = async () => (await worker.fetch(new Request("https://data.reefdex.fyi/api/swell"), env)).json();
  assert.deepEqual((await g()).next, { cards: 5, pot: 1500 });
  const during = await run(env, R.start + 60); assert.deepEqual(during.errors, []); assert.equal((await g()).updated, R.start + 60);
  assert.ok(posts.asked.some((c) => c.method === "eth_getLogs" && JSON.stringify(c).includes(TR)));
});
