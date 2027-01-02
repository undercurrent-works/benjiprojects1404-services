// Reef Sonar in a project's own group: who may choose the token, what's posted there, and the Monday summary. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/personal.js";
import * as G from "../src/groups.js";
import { weekStart } from "../src/history.js";
import { run } from "../src/index.js";
import { d1 } from "./d1.js";
import { W, PAIR, TOKEN, fakeNet } from "./net.js";

const REEF = "0x" + "11".repeat(20), REEF2 = "0x" + "22".repeat(20), RPAIR = "0x" + "33".repeat(20), e18 = 10n ** 18n;
const POOLS = [{ pair: RPAIR, token: REEF, symbol: "REEF", price: 160, liquidityBDAG: 900_000, lpLockedPct: 82.4 }, { pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 200_000, lpLockedPct: 0, warning: { kind: "crash", text: "Price <crashed>" } }];
const BOSS = 1, GUEST = 2;
function group(db, id = -100, pools = POOLS, extra = {}) {
  const ctx = { db, pools, now: 1000, admin: async (c, u) => u === BOSS }, chat = { id, type: "supergroup" };
  return { id, ctx,
    say: (text, from = BOSS, more = {}) => P.answer({ message: { message_id: 5, chat, from: { id: from }, text, ...extra, ...more } }, ctx),
    tap: (data, from = BOSS) => P.answer({ callback_query: { id: "q", data, from: { id: from }, message: { message_id: 6, chat, text: "", ...extra } } }, ctx),
    event: (o) => P.answer(o, ctx),
    keeps: async () => (await db.prepare("SELECT kind, key, opt FROM follows WHERE chat = ?1").bind(id).all()).results.map((r) => ({ ...r })) };
}

test("added to a group it says hello once; in a channel or on a change of rights it says nothing", async () => {
  const g = group(d1()), m = (type, was, is) => ({ my_chat_member: { chat: { id: -100, type }, old_chat_member: { status: was }, new_chat_member: { status: is } } });
  const [hi] = await g.event(m("supergroup", "left", "member")); assert.equal(hi.chat_id, -100); assert.match(hi.text, /\/sonar REEF/); assert.match(hi.text, /never ask anyone to connect a wallet/);
  assert.deepEqual(await g.event(m("supergroup", "member", "administrator")), []); assert.deepEqual(await g.event(m("channel", "left", "administrator")), []); assert.deepEqual(await g.event(m("private", "kicked", "member")), []);
});
test("an admin chooses the token, others can only look", async () => {
  const g = group(d1());
  assert.match((await g.say("/sonar REEF", GUEST))[0].text, /Only an admin/); assert.deepEqual(await g.keeps(), []);
  const [c] = await g.say("/sonar reef"); assert.match(c.text, /This group now follows <b>REEF<\/b>/); assert.match(c.text, /160 BDAG each. Pool 900,000 BDAG, 82% of LP locked or burned/); assert.match(c.text, /doesn't mean Reef has checked or approved/);
  assert.deepEqual(await g.keeps(), [{ kind: "t", key: REEF, opt: "all" }]);
  assert.match((await g.say("/sonar", GUEST))[0].text, /This group follows <b>REEF/); assert.deepEqual(await g.say("/sonar", GUEST), [], "not again within 20 seconds");
  const [s] = await g.say("/sonar@reefsonar_bot " + PAIR.toUpperCase().replace("0X", "0x")); assert.match(s.text, /now follows <b>SHARK/); assert.match(s.text, /⚠️ Price &lt;crashed&gt;/); assert.ok(!/0% of LP/.test(s.text));
  assert.deepEqual((await g.keeps()).map((k) => k.key), [TOKEN], "one token for each group");
  assert.match((await g.say("/sonar NOPE <i>"))[0].text, /can't find <b>NOPE &lt;i&gt;<\/b>/); assert.equal((await g.keeps()).length, 1);
});
test("an anonymous admin writes as the group; a linked channel or someone else's channel doesn't count", async () => {
  const g = group(d1()); assert.match((await g.say("/sonar REEF", 1087968824, { sender_chat: { id: -100 } }))[0].text, /now follows/);
  assert.match((await g.say("/sonar SHARK", BOSS, { sender_chat: { id: -555 } }))[0].text, /Only an admin/);
});
test("Telegram not answering about admins means no", async () => {
  const g = group(d1()); g.ctx.admin = async () => { throw new Error("busy"); }; assert.match((await g.say("/sonar REEF"))[0].text, /Only an admin/); assert.deepEqual(await g.keeps(), []);
});
test("everything else in the chat is left alone", async () => {
  const g = group(d1()); for (const t of ["REEF", "hello", "/start", "/start sonar", "/help", "/stop", "/price REEF", "/sonar@otherbot REEF", "0x" + "ab".repeat(32), "/sonarish", ""]) assert.deepEqual(await g.say(t), [], t); assert.deepEqual(await g.keeps(), []);
});
test("a token's own button: added and set in one go, by an admin", async () => {
  const g = group(d1()); assert.equal(G.ADD(REEF), "https://t.me/reefsonar_bot?startgroup=t_" + REEF); assert.ok(("t_" + REEF).length <= 64);
  assert.match((await g.say("/start@reefsonar_bot t_" + REEF, GUEST))[0].text, /Only an admin/); assert.match((await g.say("/start@reefsonar_bot t_" + REEF))[0].text, /now follows <b>REEF/);
  assert.match((await g.say("/start@reefsonar_bot t_0x" + "77".repeat(20)))[0].text, /can't find/);
});
test("buttons: admins only, big moves or every trade, stop, and two tokens with one name", async () => {
  const g = group(d1(), -100, [...POOLS, { pair: "0x" + "44".repeat(20), token: REEF2, symbol: "Reef", price: 1, liquidityBDAG: 50 }]);
  const [q] = await g.say("/sonar REEF"); assert.match(q.text, /More than one token/); const data = q.reply_markup.inline_keyboard[1][0].callback_data; assert.ok(data.length <= 64);
  assert.match((await g.tap(data, GUEST))[0].text, /Only an admin/); assert.deepEqual(await g.keeps(), []);
  assert.equal((await g.tap(data))[1].method, "editMessageText"); assert.equal((await g.keeps())[0].key, REEF2);
  const off = await g.tap("g:a"); assert.match(off[1].text, /I post big trades/); assert.equal((await g.keeps())[0].opt, ""); await g.tap("g:a"); assert.equal((await g.keeps())[0].opt, "all");
  assert.match((await g.tap("g:x"))[1].text, /won't post here any more/); assert.deepEqual(await g.keeps(), []); assert.match((await g.tap("g:a"))[0].text, /Send \/sonar/); assert.equal((await g.tap("u:t:" + REEF)).length, 1);
});
test("stopping, being removed, and a group that gets a new number", async () => {
  const db = d1(), g = group(db); await g.say("/sonar REEF"); await g.event({ message: { message_id: 9, chat: { id: -100, type: "group" }, migrate_to_chat_id: -900 } });
  const n = group(db, -900); assert.deepEqual(await g.keeps(), []); assert.equal((await n.keeps())[0].key, REEF); assert.match((await n.say("/sonar off"))[0].text, /Stopped/); assert.deepEqual(await n.keeps(), []);
  await n.say("/sonar REEF"); await n.event({ my_chat_member: { chat: { id: -900, type: "supergroup" }, old_chat_member: { status: "member" }, new_chat_member: { status: "kicked" } } }); assert.deepEqual(await n.keeps(), []); assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM groups").first()).n, 0);
});

// ---------- minutes ----------
const SWAP = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
const buy = (block, bdag, tok, tx) => ({ address: PAIR, blockNumber: "0x" + block.toString(16), logIndex: "0x1", transactionHash: tx, topics: [SWAP], data: "0x" + W(BigInt(bdag) * e18) + W(0) + W(0) + W(BigInt(tok) * e18) });
const SH = [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 200_000, lpLockedPct: 52 }];
async function start(at = 6000, more = {}) {
  const env = { DB: d1(), TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "@reefsonar" }, world = { height: 1000, rB: 100_000n * e18, rT: 200_000_000n * e18, events: [], swaps: [], ...more }; fakeNet(world); await run(env, at); let t = at;
  const minute = async (change = {}, secs = 60) => { Object.assign(world, { events: [], swaps: [] }, change); world.height += 120; const posts = fakeNet(world), r = await run(env, (t += secs)); assert.deepEqual(r.errors, []); return posts.filter((p) => p.to === "tg" && p.body.chat_id !== "@reefsonar"); };
  return { env, minute, world };
}
test("a trade is posted in the group, in its topic, with links anyone can use; a person's message keeps its own buttons", async () => {
  const { env, minute } = await start(), g = group(env.DB, -100, SH, { is_topic_message: true, message_thread_id: 42 }); assert.equal((await g.say("/sonar SHARK"))[0].message_thread_id, 42);
  const me = { say: (text) => P.answer({ message: { message_id: 1, chat: { id: 77, type: "private" }, text } }, { db: env.DB, pools: SH, now: 1000 }) }; await me.say("SHARK");
  const posts = await minute({ swaps: [buy(1050, 500, 1_000_000, "0xaaa")] }); assert.equal(posts.length, 1, "500 BDAG: every trade for the group, not for someone who follows big moves");
  const m = posts[0].body; assert.equal(m.chat_id, -100); assert.equal(m.message_thread_id, 42); assert.match(m.text, /🟢 <b>1M SHARK bought<\/b> for 500 BDAG/); assert.deepEqual(m.reply_markup.inline_keyboard[0].map((b) => b.text), ["📈 Chart", "🔄 Trade on Reef"]); assert.ok(m.reply_markup.inline_keyboard[0].every((b) => b.url));
  const both = await minute({ rB: 110_000n * e18 }, 700); const mine = both.find((p) => p.body.chat_id === 77); assert.ok(mine && !("message_thread_id" in mine.body)); assert.ok(mine.body.reply_markup.inline_keyboard[0].some((b) => b.callback_data === "l"));
});
test("a topic that was deleted: the group itself from then on. Removed from the group: forgotten", async () => {
  let gone = false; const { env, minute } = await start(6000, { telegram: (m, b) => (m !== "sendMessage" || b.chat_id === "@reefsonar" ? 200 : gone ? 403 : b.message_thread_id ? 400 : 200) }), g = group(env.DB, -100, SH, { is_topic_message: true, message_thread_id: 42 }); await g.say("/sonar SHARK");
  const a = await minute({ swaps: [buy(1050, 500, 1_000_000, "0xaaa")] }); assert.deepEqual(a.map((p) => p.status), [400, 200]); const b = await minute({ swaps: [buy(1170, 500, 1_000_000, "0xbbb")] }); assert.deepEqual(b.map((p) => p.status), [200]);
  gone = true; await minute({ swaps: [buy(1290, 500, 1_000_000, "0xccc")] }); assert.deepEqual(await g.keeps(), []); assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM groups").first()).n, 0);
});
test("Mondays from 09:00 UTC: last week's trades, once; nothing after a week without any", async () => {
  const monday = weekStart(1_799_000_000) + 7 * 86400, env = { DB: d1(), TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "@reefsonar" }, world = { height: 1000, rB: 100_000n * e18, rT: 200_000_000n * e18, events: [], swaps: [] };
  const go = async (t) => { const posts = fakeNet(world); const r = await run(env, t); assert.deepEqual(r.errors, []); return posts.filter((p) => p.to === "tg" && p.body.chat_id === -100); };
  await go(monday - 3 * 86400); const g = group(env.DB, -100, SH); g.ctx.now = monday - 3 * 86400; await g.say("/sonar SHARK");
  const put = (id, ts, isBuy, bdag, price, trader) => env.DB.prepare("INSERT INTO swaps (id, pair, block, logi, ts, buy, bdag, tok, price, trader) VALUES (?1, ?2, ?3, 0, ?3, ?4, ?5, 1, ?6, ?7)").bind(id, PAIR, ts, isBuy, bdag, price, trader).run();
  await put("a", monday - 9 * 86400, 1, 50, 0.0004, "x"); await put("b", monday - 5 * 86400, 1, 1000, 0.00045, "x"); await put("c", monday - 2 * 86400, 1, 2000, 0.00052, "y"); await put("d", monday - 60, 0, 300, 0.0005, "x"); await put("e", monday + 60, 1, 9999, 0.0009, "z");
  assert.equal((await go(monday + 8 * 3600)).length, 0, "too early"); const [p] = await go(monday + 9 * 3600 + 30);
  assert.equal(p.body.text, "📊 <b>SHARK: last week on Reef</b>\n\n3 trades by 2 wallets\n2 buys for 3,000 BDAG, 1 sale for 300 BDAG\nPrice 0.0005 BDAG, up 25% in the week\nPool 200,000 BDAG now"); assert.equal((await go(monday + 9 * 3600 + 90)).length, 0, "once");
  assert.equal((await go(monday + 7 * 86400 + 10 * 3600)).filter((x) => /last week/.test(x.body.text)).length, 1); assert.equal((await go(monday + 14 * 86400 + 10 * 3600)).filter((x) => /last week/.test(x.body.text)).length, 0);
});
test("no more groups than it can serve, and the status page counts them apart from people", async () => {
  const db = d1(); await P.ensureTables(db); for (let i = 0; i < G.MAX_GROUPS; i++) await db.prepare("INSERT INTO follows (chat, kind, key, opt, at) VALUES (?1, 't', ?2, 'all', 1)").bind(-1000 - i, REEF).run();
  const g = group(db); assert.match((await g.say("/sonar REEF"))[0].text, /as many groups as I can/); await db.prepare("INSERT INTO follows (chat, kind, key, opt, at) VALUES (5, 't', ?1, '', 1)").bind(REEF).run();
  const c = await P.counts(db); assert.equal(c.groups, 200); assert.equal(c.people, 1);
});
