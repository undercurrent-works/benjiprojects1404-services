// Reef Sonar tests. Run: npm test (from reef-sonar/). Chain 1404, Reef's API, Telegram and Discord are all mocked.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../src/alerts.js";
import { run, str } from "../src/index.js";
import { d1 } from "./d1.js";

const POOL = { pair: "0xpair", token: "0xtok", symbol: "SHARK", decimals: 18 };

test("liquidity pulled: both sides down 50%+, once an hour", () => {
  const cool = {};
  const a = A.poolAlarm(POOL, { bdag: 100_000, token: 1e9, price: 1e-4 }, { bdag: 20_000, token: 2e8, price: 1e-4 }, cool, 1000);
  assert.equal(a.kind, "rug"); assert.match(a.title, /Liquidity pulled: SHARK/); assert.match(a.lines[0], /80%/);
  assert.equal(A.poolAlarm(POOL, { bdag: 20_000, token: 2e8, price: 1e-4 }, { bdag: 5_000, token: 5e7, price: 1e-4 }, cool, 1500), null, "cooldown");
});

test("a big sell is a price crash, not liquidity pulled", () => {
  const a = A.poolAlarm(POOL, { bdag: 100_000, token: 1e9, price: 1e-4 }, { bdag: 70_000, token: 1.43e9, price: 0.49e-4 }, {}, 1000);
  assert.match(a.title, /Price crash: SHARK down 51%/);
});

test("small moves and dust pools stay quiet", () => {
  assert.equal(A.poolAlarm(POOL, { bdag: 100_000, token: 1e9, price: 1e-4 }, { bdag: 95_000, token: 1.05e9, price: 0.9e-4 }, {}, 1), null);
  assert.equal(A.poolAlarm(POOL, { bdag: 2_000, token: 1e9, price: 1e-4 }, { bdag: 0, token: 0, price: 0 }, {}, 1), null);
});

test("big swaps: 5% of the pool (min 10k BDAG) or 250k BDAG", () => {
  assert.equal(A.bigSwap(POOL, { bdagIn: 9_000, bdagOut: 0, tokIn: 0, tokOut: 1 }, 50_000, "0xt"), null, "under the 10k floor");
  const buy = A.bigSwap(POOL, { bdagIn: 12_000, bdagOut: 0, tokIn: 0, tokOut: 1e8 }, 100_000, "0xt");
  assert.match(buy.title, /Big buy: 100M SHARK/); assert.match(buy.lines[1], /12% of the pool/);
  const sell = A.bigSwap(POOL, { bdagIn: 0, bdagOut: 300_000, tokIn: 5e9, tokOut: 0 }, 60_000_000, "0xt");
  assert.match(sell.title, /Big sell/);
  assert.equal(A.bigSwap(POOL, { bdagIn: 20_000, bdagOut: 0, tokIn: 0, tokOut: 1 }, 60_000_000, "0xt"), null, "tiny share of a deep pool");
});

test("chain health: stalled after 5 minutes, then recovered", () => {
  const st = {};
  assert.equal(A.health(st, 100, 0), null);
  assert.equal(A.health(st, 100, 200), null);
  assert.match(A.health(st, null, 320).title, /stalled/);
  assert.equal(A.health(st, null, 400), null, "said once");
  assert.match(A.health(st, 101, 500).title, /again/);
});

test("Telegram text escapes and links; Discord embed", () => {
  const a = A.kitchenLaunch({ token: "0xabc", creator: "0x1234567890abcdef1234567890abcdef12345678", name: "Fish <&> Chips", symbol: "FISH", supply: 1e9, poolBDAG: 50_000 }, "0xhash");
  const t = A.telegramText(a);
  assert.match(t, /^🍳 <b>New Kitchen launch: Fish &lt;&amp;&gt; Chips \(FISH\)<\/b>/);
  assert.match(t, /<a href="https:\/\/reefdex.fyi\/\?from=bdag&amp;to=0xabc">Trade on Reef<\/a>/);
  const e = A.discordEmbed(a);
  assert.equal(e.color, 0xe8a33d); assert.match(e.description, /\[Transaction\]\(https:\/\/explorer/);
});

test("Telegram buttons for a new pool", () => {
  const a = A.newPool({ token: "0x5d76aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa92d2", symbol: "RTFL" }, "0xhash");
  assert.match(A.telegramText(a, true), /^🆕 <b>NEW POOL: RTFL \/ BDAG<\/b>/);
  assert.doesNotMatch(A.telegramText(a, true), /<a href/, "links move into buttons");
  const row = A.telegramButtons(a).inline_keyboard[0];
  assert.deepEqual(row.map((b) => b.text), ["🛡️ Safety report", "⚡ Trade on Reef", "🔍 Explorer"]);
  assert.match(A.telegramText(a), /<a href/, "plain-link fallback for joined batches");
});

test("poolWarning: 7 days after a rug alarm, or while drained below a quarter of the peak", () => {
  const day = 86400;
  assert.equal(A.poolWarning({ at: 0, what: "price crash" }, 0, { bdag: 1 }, 2 * day).text, "Price crashed");
  assert.equal(A.poolWarning({ at: 0, what: "price crash" }, 0, { bdag: 1 }, 8 * day), null);
  assert.equal(A.poolWarning(null, 20000, { bdag: 4000 }, 0).kind, "drained");
  assert.equal(A.poolWarning(null, 20000, { bdag: 6000 }, 0), null);
  assert.equal(A.poolWarning(null, 2000, { bdag: 10 }, 0), null, "too small to judge");
});

test("poolFunded: only when an empty pool gets real liquidity", () => {
  const pool = { pair: "0xp", token: "0xt", symbol: "RTFL", lpLockedOrBurnedPct: 0 };
  const a = A.poolFunded(pool, { bdag: 0, token: 0, price: 0 }, { bdag: 1812.5, token: 1106000, price: 0.0016388 });
  assert.match(a.title, /POOL FUNDED: RTFL \/ BDAG/);
  assert.match(a.lines[0], /BDAG and .* RTFL added/);
  assert.match(a.lines[1], /0% so far/);
  assert.equal(A.poolFunded(pool, { bdag: 5000, token: 1, price: 1 }, { bdag: 6000, token: 1, price: 1 }), null, "already funded");
  assert.equal(A.poolFunded(pool, undefined, { bdag: 6000, token: 1, price: 1 }), null, "first ever reading: no alert");
  assert.equal(A.poolFunded(pool, { bdag: 0, token: 0, price: 0 }, { bdag: 5, token: 1, price: 5 }), null, "dust");
});

test("fmt", () => {
  assert.equal(A.fmt(67654315), "67.65M"); assert.equal(A.fmt(12345.6), "12,346"); assert.equal(A.fmt(0.000748), "0.000748"); assert.equal(A.fmt(2.5), "2.5");
});

test("ABI string decoding", () => {
  // two strings "Fish" and "FISH" as event data (offsets 0x40 and 0x80)
  const w = (n) => BigInt(n).toString(16).padStart(64, "0"), s = (x) => w(x.length) + Buffer.from(x).toString("hex").padEnd(64, "0");
  const data = "0x" + w(0x40) + w(0x80) + s("Fish") + s("FISH");
  assert.equal(str(data, 0), "Fish"); assert.equal(str(data, 1), "FISH");
});

// ---------- one full run against a fake chain ----------
const W = (n) => BigInt(n).toString(16).padStart(64, "0"), AW = (a) => a.toLowerCase().slice(2).padStart(64, "0");
const WBDAG = "0x62ba5c4f067989a7f6644488c875bea69bfa1fba", PAIR = "0x00000000000000000000000000000000000000aa", TOKEN = "0x00000000000000000000000000000000000000bb";
const KITCHEN = "0xf30f5e4f46acae803815b82cfec5cd8fc77ef394";
function fakeDb() { return d1(); }
function fakeNet(world) {
  const posts = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
    if (u.startsWith("https://reefdex.fyi/api/v1/pairs")) return json({ pairs: [{ pair: PAIR, token: TOKEN, symbol: "SHARK", decimals: 18 }] });
    if (u.startsWith("https://api.telegram.org/")) { posts.push({ to: "tg", body: JSON.parse(init.body) }); return json({ ok: true }); }
    if (u.startsWith("https://discord.com/")) { posts.push({ to: "dc", body: JSON.parse(init.body) }); return new Response("{}"); }
    if (!init.body) throw new Error("unexpected fetch " + u);
    const body = JSON.parse(init.body);
    const one = (c) => {
      if (c.method === "eth_blockNumber") return "0x" + world.height.toString(16);
      if (c.method === "eth_getLogs") return c.params[0].topics ? world.swaps : world.events;
      if (c.method === "eth_getBlockByNumber") return { timestamp: "0x" + (1_000_000 + parseInt(c.params[0], 16)).toString(16) };
      if (c.method === "eth_getTransactionByHash") return { from: "0x" + "9".repeat(40) };
      if (c.method === "eth_getBalance") return c.params[0] === WBDAG ? "0x" + W(10n ** 24n) : "0x0"; // WBDAG backed, Router empty
      const { to, data } = c.params[0];
      if (data.startsWith("0x70a08231")) return data.slice(34) === "bd6fba41ab84292163a599510a12d6bf8b7ccc76" ? "0x" + W(0) // Router holds no WBDAG
        : "0x" + W(10n ** 30n);                                                                  // pools hold plenty
      if (data === "0x0dfe1681") return "0x" + AW(WBDAG);                                   // token0
      if (data === "0x0902f1ac") return "0x" + W(world.rB) + W(world.rT) + W(0);           // getReserves
      if (data.startsWith("0x75b99371")) return "0x" + W(32) + W(0);                       // locksForToken: none
      if (data === "0x18160ddd") return "0x" + W(10n ** 24n);
      return null;
    };
    return json(Array.isArray(body) ? body.map((c) => ({ jsonrpc: "2.0", id: c.id, result: one(c) })) : { jsonrpc: "2.0", id: 1, result: one(body) });
  };
  return posts;
}

test("full run: hello on first run, then a Kitchen launch, a big buy and liquidity pulled", async () => {
  const env = { DB: fakeDb(), TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "@reefsonar", DISCORD_WEBHOOKS: "https://discord.com/api/webhooks/123/abc" };
  const e18 = 10n ** 18n;
  const world = { height: 1000, rB: 100_000n * e18, rT: 1_000_000_000n * e18, events: [], swaps: [] };
  let posts = fakeNet(world);
  let r = await run(env, 10_000);
  assert.deepEqual(r.errors, []);
  assert.equal(posts.length, 2, "hello to Telegram and Discord");
  assert.match(posts[0].body.text, /Reef Sonar is now posting here/);

  // next minute: a Kitchen launch, a 20k BDAG buy, and the pool drained
  const s = (x) => W(x.length) + Buffer.from(x).toString("hex").padEnd(64, "0");
  world.height = 1120;
  world.events = [{ address: KITCHEN, blockNumber: "0x450", logIndex: "0x0", transactionHash: "0xlaunch",
    topics: ["0xff17228b7fc0a2d4e3c5db5c9a3e02116175958aa8574b161e386d21d3aa6a7e", "0x" + AW("0x" + "c".repeat(40)), "0x" + AW("0x" + "d".repeat(40)), "0x" + AW("0x" + "e".repeat(40))],
    data: "0x" + W(0xa0) + W(0xe0) + W(10n ** 27n) + W(0) + W(50_000n * e18) + s("Fish") + s("FISH") }];
  world.swaps = [{ address: PAIR, blockNumber: "0x451", logIndex: "0x1", transactionHash: "0xswap",
    topics: ["0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822"], data: "0x" + W(20_000n * e18) + W(0) + W(0) + W(150_000_000n * e18) }];
  world.rB = 10_000n * e18; world.rT = 100_000_000n * e18;
  posts = fakeNet(world);
  r = await run(env, 10_060);
  assert.deepEqual(r.errors, []);
  const tg = posts.filter((p) => p.to === "tg").map((p) => p.body.text).join("\n");
  assert.match(tg, /Liquidity pulled: SHARK\/BDAG/);
  assert.match(tg, /New Kitchen launch: Fish \(FISH\)/);
  assert.match(tg, /Big buy: 150M SHARK/);
  const dc = posts.find((p) => p.to === "dc").body;
  assert.equal(dc.username, "Reef Sonar"); assert.equal(dc.embeds.length, 3);
  // the same run stored the swap and worked out the terminal
  const worker = (await import("../src/index.js")).default;
  const get = async (u) => (await worker.fetch(new Request("https://data.test" + u), env)).json();
  const tr = await get("/api/trades?pair=" + PAIR);
  assert.equal(tr.trades.length, 1); assert.equal(tr.trades[0].side, "buy"); assert.equal(tr.trades[0].bdag, 20_000); assert.equal(tr.trades[0].trader, "0x" + "9".repeat(40));
  const term = await get("/api/terminal");
  assert.equal(term.pools.length, 1); assert.equal(term.pools[0].symbol, "SHARK"); assert.equal(term.pools[0].vol.d1, 20_000);
  assert.equal((await get("/api/candles?pair=nope")).error.startsWith("pair="), true);
});

test("decodes a real TokenServed log from chain 1404 (S2Rtokens, Kitchen v2)", async () => {
  const { words, big, units } = await import("../src/index.js");
  const data = "0x00000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000e000000000000000000000000000000000000000000000d3c21bcecceda10000000000000000000000000000000000000000000000000069e10de76676d080000000000000000000000000000000000000000000000000d3c21bcecceda1000000000000000000000000000000000000000000000000000000000000000000000c73747564696f32726f636b7300000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000009533252746f6b656e730000000000000000000000000000000000000000000000";
  const w = words(data);
  assert.equal(str(data, 0), "studio2rocks"); assert.equal(str(data, 1), "S2Rtokens");
  assert.equal(units(big(w[2]), 18), 1_000_000); assert.equal(units(big(w[4]), 18), 1_000_000);
});

test("chainWide: explorer counts, flagged out of sync when far behind the chain", async () => {
  const { chainWide } = await import("../src/index.js"), { SYNC_SLACK } = await import("../src/history.js");
  const fake = (blocks) => async () => ({ ok: true, json: async () => ({ total_blocks: String(blocks), total_transactions: "7659818", total_addresses: "155969", average_block_time: 98.0 }) });
  const ok = await chainWide(34_000_000, fake(34_000_000 - 100));
  assert.equal(ok.inSync, true); assert.equal(ok.totalTransactions, 7659818); assert.equal(ok.avgBlockTimeMs, 98);
  const lag = await chainWide(34_394_997, fake(33_936_121));
  assert.equal(lag.inSync, false); assert.equal(lag.behindBlocks, 458876); assert.ok(lag.behindBlocks > SYNC_SLACK);
  assert.deepEqual(await chainWide(1, async () => { throw new Error("down"); }), { source: "https://explorer.east.bdag-us.org", available: false });
});

test("weekly race: different buyers this week, Monday to Monday UTC; repeat buys and sells don't add", async () => {
  const H = await import("../src/history.js");
  // Wed 16 Dec 2026 12:00 UTC; that week starts Mon 14 Dec 00:00 UTC
  const now = Date.UTC(2026, 11, 16, 12) / 1000, mon = Date.UTC(2026, 11, 14) / 1000;
  assert.equal(H.weekStart(now), mon);
  assert.equal(H.weekStart(mon), mon, "Monday midnight starts its own week");
  const db = d1(); await H.ensureSchema(db);
  let i = 0;
  const sw = (pair, trader, ts, buy = 1, bdag = 100) => ({ id: "0xt" + i++ + ":0", pair, block: i, logi: 0, ts, buy, bdag, tok: 1, price: 1, trader });
  await H.store(db, [
    sw("0xaaa", "0x1", mon + 10), sw("0xaaa", "0x1", mon + 20), sw("0xaaa", "0x1", mon + 30, 1, 9_999), // one wallet, three buys
    sw("0xbbb", "0x2", mon + 10), sw("0xbbb", "0x3", mon + 20), sw("0xbbb", "0x4", mon + 30, 0),       // two buyers and a seller
    sw("0xccc", "0x5", mon - 100), sw("0xccc", "0x6", mon - 200),                                       // last week only
  ]);
  const r = await H.race(db, now);
  assert.equal(r.week.from, mon);
  assert.deepEqual(r.week.rows.map((x) => [x.pair, x.buyers]), [["0xbbb", 2], ["0xaaa", 1]]);
  assert.equal(r.week.rows[1].buys, 3); assert.equal(r.week.rows[1].boughtBDAG, 10_199);
  assert.deepEqual(r.lastWeek.rows.map((x) => [x.pair, x.buyers]), [["0xccc", 2]]);
});
