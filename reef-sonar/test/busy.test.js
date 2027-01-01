// A busy day: many visitors must not mean many reads of the database.
import test from "node:test";
import assert from "node:assert/strict";
import worker, { question, board, trim } from "../src/index.js";
import * as H from "../src/history.js";
import { d1 } from "./d1.js";

const P = "0x" + "aa".repeat(20), Q = "0x" + "bb".repeat(20), now = Math.floor(Date.now() / 1000);
async function seeded(n = 400) {
  const db = d1(); await H.ensureSchema(db);
  await db.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL)").run();
  await H.store(db, Array.from({ length: n }, (_, i) => ({ id: "0x" + i + ":1", pair: i % 4 ? P : Q, block: 5000 + i, logi: 1, ts: now - (n - i) * 900, buy: i % 2, bdag: 10, tok: 5, price: 2, trader: "0x" + (i % 9) })));
  return db;
}
const get = async (env, path, ctx) => { const r = await worker.fetch(new Request("https://data.reefdex.fyi" + path), env, ctx); return { status: r.status, cache: r.headers.get("cache-control"), j: await r.json() }; };

test("one question for the same thing, however it's asked", () => {
  const q = (p) => { const u = question("https://data.reefdex.fyi" + p); return u && u.pathname + u.search; };
  assert.equal(q("/api/terminal?cb=1234"), "/api/terminal");
  assert.equal(q("/api/candles?x=1&limit=300&tf=1H&pair=" + P.toUpperCase().replace("0X", "0x")), `/api/candles?pair=${P}&tf=1h&limit=300`);
  assert.equal(q(`/api/trades?pair=${P}&limit=11`), `/api/trades?pair=${P}&limit=25`); assert.equal(q(`/api/trades?pair=${P}&limit=1e9`), `/api/trades?pair=${P}&limit=200`);
  assert.equal(q("/api/scoreboard?days=7"), "/api/scoreboard?days=7"); assert.equal(q("/"), null);
});
test("the scoreboard comes from the copy the minute job keeps", async () => {
  const db = await seeded(), env = { DB: db }, live = await H.scoreboard(db, now, 30);
  assert.deepEqual(await board(env, now, 30), live); // nothing kept yet: counted
  await db.prepare("INSERT INTO state (k, v) VALUES ('scoreboard', ?1)").bind(JSON.stringify(live)).run();
  db.raw.exec("DELETE FROM swaps"); // the kept copy no longer needs them
  const week = await board(env, now + 60, 7);
  assert.equal(week.reef.total.swaps, 400); assert.equal(week.days, 7); assert.deepEqual(week.reef.daily, live.reef.daily.slice(-7));
  assert.equal((await board(env, now + 60, 30)).reef.daily.length, 30);
  assert.equal((await board(env, now + 4000, 30)).reef.total.swaps, 0); // too old: counted again
  assert.equal((await board(env, now, 90)).reef.daily.length, 90); // more days than are kept: counted
});
test("trades: only the rows shown are read, newest first", async () => {
  const db = await seeded(), t = (await H.trades(db, P, 25)).trades;
  assert.equal(t.length, 25); assert.ok(t.every((x, i) => !i || x.ts <= t[i - 1].ts)); assert.equal(t[0].block, 5399);
  const plan = db.raw.prepare("EXPLAIN QUERY PLAN SELECT id FROM swaps WHERE pair = ? ORDER BY ts DESC, block DESC, logi DESC LIMIT 25").all(P).map((r) => r.detail).join(" | ");
  assert.match(plan, /swaps_pair_ts/); assert.ok(!/USE TEMP B-TREE FOR ORDER BY/.test(plan), plan); // sorted by the index, not by reading everything
});
test("a hundred visitors, one read of the database", async () => {
  const db = await seeded(); let reads = 0; const env = { DB: { ...db, prepare: (s) => { if (/FROM swaps/.test(s)) reads++; return db.prepare(s); } } };
  const kept = new Map(), jobs = [], ctx = { waitUntil: (p) => jobs.push(p) };
  globalThis.caches = { default: { match: async (k) => kept.get(k)?.clone(), put: async (k, r) => { kept.set(k, r); } } };
  try {
    const a = await get(env, `/api/trades?pair=${P}&limit=25`, ctx); await Promise.all(jobs); const first = reads; assert.ok(first > 0);
    for (let i = 0; i < 100; i++) assert.deepEqual((await get(env, `/api/trades?pair=${P}&limit=25&v=${i}`, ctx)).j, a.j);
    assert.equal(reads, first);
    const ten = await get(env, `/api/trades?pair=${P}&limit=10`, ctx); assert.equal(ten.j.trades.length, 10); assert.deepEqual(ten.j.trades, a.j.trades.slice(0, 10)); assert.equal(reads, first); assert.match(ten.cache, /max-age=15/);
    const bad = await get(env, "/api/trades?pair=0x1", ctx); assert.equal(bad.status, 400); assert.equal(kept.size, 1); // mistakes aren't kept
  } finally { delete globalThis.caches; }
});
test("asked for fewer candles or days than are kept", async () => {
  const db = await seeded(), all = await H.candles(db, P, "1h", 168, now), few = trim("/api/candles", all, 24, now);
  assert.deepEqual(few.candles, (await H.candles(db, P, "1h", 24, now)).candles.map((c, i) => ({ ...c, o: few.candles[i].o }))); assert.ok(few.candles.length < all.candles.length);
  assert.equal(trim("/api/scoreboard", await H.scoreboard(db, now, 30), 10, now).reef.daily.length, 10);
});
test("a kept answer goes out with its own cache time, not the domain's four hours", async () => {
  const db = await seeded(), env = { DB: db }, kept = new Map(), jobs = [], ctx = { waitUntil: (p) => jobs.push(p) };
  // what Cloudflare does on the real domain: a kept answer comes back with the domain's browser cache time
  globalThis.caches = { default: { match: async (k) => { const r = kept.get(k)?.clone(); if (!r) return; const h = new Headers(r.headers); h.set("cache-control", "public, max-age=14400"); return new Response(r.body, { status: r.status, headers: h }); }, put: async (k, r) => { kept.set(k, r); } } };
  try {
    for (const [path, age] of [[`/api/trades?pair=${P}&limit=25`, 15], [`/api/trades?pair=${P}&limit=10`, 15], [`/api/candles?pair=${P}&tf=1h&limit=168`, 60], ["/api/race", 120]]) for (let i = 0; i < 3; i++) {
      const r = await worker.fetch(new Request("https://data.reefdex.fyi" + path), env, ctx); await Promise.all(jobs);
      assert.equal(r.headers.get("cache-control"), `public, max-age=${age}`, path + " " + i); assert.equal(r.headers.get("x-keep"), null); assert.ok(await r.json());
    }
    // a copy from before this fix, without its own rule, is made again
    for (const [k, r] of kept) { const h = new Headers(r.headers); h.delete("x-keep"); kept.set(k, new Response('{"old":1}', { headers: h })); }
    assert.equal((await (await worker.fetch(new Request("https://data.reefdex.fyi/api/race"), env, ctx)).json()).old, undefined);
  } finally { delete globalThis.caches; }
});
