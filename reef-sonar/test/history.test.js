// Trade history: decoding swaps with the pool price from Sync, terminal stats, candles and trades, on a real SQLite.
import test from "node:test";
import assert from "node:assert/strict";
import * as H from "../src/history.js";
import { d1 } from "./d1.js";

const W = (n) => BigInt(n).toString(16).padStart(64, "0");
const e18 = 10n ** 18n;
const PAIR = "0x00000000000000000000000000000000000000aa";
const SWAP = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
const byPair = { [PAIR]: { bdagIs0: true, decimals: 18 } };
const sync = (tx, block, i, rB, rT) => ({ address: PAIR, transactionHash: tx, blockNumber: "0x" + block.toString(16), logIndex: "0x" + i.toString(16), topics: [H.SYNC], data: "0x" + W(rB) + W(rT) });
const swap = (tx, block, i, bIn, tOut, bOut = 0n, tIn = 0n) => ({ address: PAIR, transactionHash: tx, blockNumber: "0x" + block.toString(16), logIndex: "0x" + i.toString(16),
  topics: [SWAP, "0x" + "0".repeat(24) + "1".repeat(40), "0x" + "0".repeat(24) + "2".repeat(40)], data: "0x" + W(bIn) + W(tIn) + W(bOut) + W(tOut) });

test("decodeSwaps: buy and sell, priced from the Sync just before each Swap", () => {
  const rows = H.decodeSwaps([
    sync("0xa", 10, 0, 110_000n * e18, 9_000_000n * e18), swap("0xa", 10, 1, 10_000n * e18, 1_000_000n * e18),
    sync("0xb", 11, 3, 100_000n * e18, 10_000_000n * e18), swap("0xb", 11, 4, 0n, 0n, 10_000n * e18, 1_000_000n * e18),
  ], byPair);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].buy, 1); assert.equal(rows[0].bdag, 10_000); assert.equal(rows[0].tok, 1_000_000);
  assert.ok(Math.abs(rows[0].price - 110_000 / 9_000_000) < 1e-12, "price after the trade, not the trade's average");
  assert.equal(rows[1].buy, 0); assert.ok(Math.abs(rows[1].price - 0.01) < 1e-12);
  assert.equal(rows[0].trader, "0x" + "2".repeat(40));
  assert.equal(rows[0].id, "0xa:1");
});

async function seeded(now) {
  const db = d1(); await H.ensureSchema(db);
  // one trade every 10 minutes over the last 30 hours, price climbing from 0.010 to about 0.0118
  const rows = [];
  for (let k = 0; k < 180; k++) rows.push({ id: "0x" + k + ":1", pair: PAIR, block: 1000 + k, logi: 1, ts: now - 30 * 3600 + k * 600, buy: k % 3 ? 1 : 0, bdag: 100, tok: 10_000, price: 0.01 * (1 + k / 1000), trader: null });
  await H.store(db, rows);
  return { db, rows };
}

test("terminal: change, volume and buy/sell counts per window", async () => {
  const now = 2_000_000_000, { db, rows } = await seeded(now);
  const last = rows[rows.length - 1].price;
  const t = await H.terminal(db, [{ pair: PAIR, token: "0xtok", symbol: "FISH", name: "Fish", liquidityBDAG: 50_000, fdvBDAG: 1e6, lpLockedOrBurnedPct: 99.5 }], { [PAIR]: { price: last } }, now);
  const p = t.pools[0];
  assert.equal(p.symbol, "FISH"); assert.equal(p.price, last); assert.equal(p.lpLockedPct, 99.5);
  assert.equal(p.vol.d1, 144 * 100);          // 144 trades in the last 24 hours
  assert.equal(p.txns.h1[0] + p.txns.h1[1], 6); // 6 in the last hour
  const ref24 = rows.filter((r) => r.ts < now - 86400).pop().price;
  assert.equal(p.change.d1, +(((last / ref24) - 1) * 100).toFixed(2));
  assert.ok(p.change.d1 > 0 && p.change.m5 !== undefined);
  assert.equal(p.lastTrade, rows[rows.length - 1].ts);
});

test("candles: OHLC per bucket, each opening at the previous close", async () => {
  const now = 2_000_000_000, { db } = await seeded(now);
  const c = (await H.candles(db, PAIR, "1h", 48, now)).candles;
  assert.ok(c.length >= 29 && c.length <= 31);
  for (let i = 1; i < c.length; i++) { assert.equal(c[i].o, c[i - 1].c); assert.ok(c[i].h >= Math.max(c[i].o, c[i].c) && c[i].l <= Math.min(c[i].o, c[i].c)); }
  assert.equal(c.reduce((s, x) => s + x.n, 0), 180);
});

test("trades: newest first, with side and tx", async () => {
  const now = 2_000_000_000, { db } = await seeded(now);
  const t = (await H.trades(db, PAIR, 5)).trades;
  assert.equal(t.length, 5); assert.equal(t[0].block, 1179); assert.equal(t[0].tx, "0x179"); assert.ok(["buy", "sell"].includes(t[0].side));
});

test("scoreboard: swaps, traders, volume, fees and new pools per UTC day, plus this week vs last", async () => {
  const now = Date.UTC(2026, 11, 14, 12) / 1000, db = d1(); await H.ensureSchema(db);
  const day = (d, h) => Date.UTC(2026, 11, d, h) / 1000;
  await H.store(db, [
    { id: "0xa:1", pair: PAIR, block: 1, logi: 1, ts: day(14, 1), buy: 1, bdag: 1000, tok: 1, price: 1, trader: "0x1" },
    { id: "0xb:1", pair: PAIR, block: 2, logi: 1, ts: day(14, 2), buy: 0, bdag: 500, tok: 1, price: 1, trader: "0x1" },
    { id: "0xc:1", pair: PAIR, block: 3, logi: 1, ts: day(13, 9), buy: 1, bdag: 200, tok: 1, price: 1, trader: "0x2" },
    { id: "0xd:1", pair: PAIR, block: 4, logi: 1, ts: day(3, 9), buy: 1, bdag: 300, tok: 1, price: 1, trader: "0x3" },
  ]);
  await db.prepare("INSERT INTO pools (pair, block, ts) VALUES (?1, 1, ?2)").bind(PAIR, day(13, 5)).run();
  const s = await H.scoreboard(db, now, 30);
  assert.equal(s.reef.daily.length, 30);
  const d14 = s.reef.daily.at(-1), d13 = s.reef.daily.at(-2);
  assert.deepEqual(d14, { day: "2026-12-14", swaps: 2, traders: 1, volumeBDAG: 1500, feesBDAG: 4.5, newPools: 0 });
  assert.equal(d13.newPools, 1); assert.equal(d13.traders, 1);
  assert.deepEqual(s.reef.total, { swaps: 4, traders: 3, volumeBDAG: 2000, feesBDAG: 6, pools: 1, since: day(3, 9) });
  assert.equal(s.reef.week.this.swaps, 3); assert.equal(s.reef.week.last.swaps, 1);
  assert.equal(s.reef.week.this.traders, 2);
});

test("scoreboard: the most traded pools of the last 30 days, by BDAG traded", async () => {
  const now = 2_000_000_000, db = d1(), B = "0x" + "b".repeat(40), C = "0x" + "c".repeat(40); await H.ensureSchema(db);
  const row = (id, pair, ago, bdag, trader) => ({ id, pair, block: 1, logi: 1, ts: now - ago * 86400, buy: 1, bdag, tok: 1, price: 1, trader });
  await H.store(db, [row("0x1:1", PAIR, 1, 100, "0xa"), row("0x2:1", PAIR, 29, 50, "0xa"), row("0x3:1", B, 2, 400, "0xa"), row("0x4:1", B, 3, 1, "0xb"), row("0x5:1", PAIR, 31, 9999, "0xc"), row("0x6:1", C, 40, 9999, "0xc")]);
  for (const days of [7, 30, 90]) assert.deepEqual((await H.scoreboard(db, now, days)).reef.pairs, { days: 30, rows: [{ pair: B, swaps: 2, traders: 2, volumeBDAG: 401 }, { pair: PAIR, swaps: 2, traders: 1, volumeBDAG: 150 }] });
  const none = d1(); await H.ensureSchema(none); assert.deepEqual((await H.scoreboard(none, now)).reef.pairs.rows, []);
});

test("early: wallets that bought in the pool's first blocks, block 0 = the pool's own block", async () => {
  const db = d1(); await H.ensureSchema(db);
  await db.prepare("INSERT INTO pools (pair, block, ts) VALUES (?1, ?2, ?3)").bind(PAIR, 100, 1000).run();
  const row = (id, block, buy, bdag, trader) => ({ id, pair: PAIR, block, logi: 1, ts: 1000 + block, buy, bdag, tok: bdag * 10, price: 0.1, trader });
  await H.store(db, [row("0x1:1", 100, 1, 500, "0xbot"), row("0x2:1", 101, 1, 50, "0xbot"), row("0x3:1", 104, 1, 20, "0xa"),
    row("0x4:1", 103, 0, 99, "0xs"), row("0x5:1", 120, 1, 70, "0xlate")]);
  const r = await H.early(db, PAIR, 10);
  assert.deepEqual(r.pool, { block: 100, ts: 1000 });
  assert.equal(r.sameBlock, 1);
  assert.deepEqual(r.buyers.map((b) => [b.trader, b.block, b.buys, b.bdag]), [["0xbot", 0, 2, 550], ["0xa", 4, 1, 20]], "sells and later buys are left out");
  assert.deepEqual((await H.early(db, "0x" + "b".repeat(40))).buyers, []);
});
