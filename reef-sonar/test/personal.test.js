// Personal alerts: the chat, and one minute after another on a pretend chain. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/personal.js";
import * as A from "../src/alerts.js";
import worker, { run } from "../src/index.js";
import { d1 } from "./d1.js";
import { W, AW, WBDAG, PAIR, TOKEN, fakeNet } from "./net.js";

const REEF = "0x" + "11".repeat(20), REEF2 = "0x" + "22".repeat(20), RPAIR = "0x" + "33".repeat(20), ME = "0x" + "ab".repeat(20), YOU = "0x" + "cd".repeat(20);
const HANDSHAKE = "0xdf55ac60f6436cd06b221b4fd7252990efc5c040", LOCK = "0xd999d2e6efc1d30143e23c3cc736adedff95c2a1";
const POOLS = [{ pair: RPAIR, token: REEF, symbol: "REEF", price: 160, liquidityBDAG: 900_000 }, { pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 200_000 }];
const e18 = 10n ** 18n;

// A person in a private chat: say() and tap() give back what the bot does, and the follows it keeps.
function person(db, id = 77, pools = POOLS) {
  const ctx = { db, pools, own: { [HANDSHAKE]: "Handshake" }, now: 1000 };
  return { id,
    say: (text) => P.answer({ message: { message_id: 5, chat: { id, type: "private" }, text } }, ctx),
    tap: (data, text = "") => P.answer({ callback_query: { id: "q", data, message: { message_id: 6, chat: { id, type: "private" }, text } } }, ctx),
    keeps: async () => (await db.prepare("SELECT kind, key, opt FROM follows WHERE chat = ?1 ORDER BY kind, key").bind(id).all()).results.map((r) => ({ ...r })) };
}
const last = (calls) => calls[calls.length - 1];

test("Start says what it does and offers the biggest pools; a button on the site follows one thing", async () => {
  const db = d1(), me = person(db);
  const [hi] = await me.say("/start");
  assert.equal(hi.method, "sendMessage"); assert.equal(hi.chat_id, 77); assert.match(hi.text, /never ask for a password, a recovery phrase or a signature/);
  assert.deepEqual(hi.reply_markup.inline_keyboard[0].map((x) => x.text), ["REEF", "SHARK"]);
  assert.deepEqual(await me.keeps(), [], "Start alone follows nothing");
  assert.match(last(await me.say("/start t_" + TOKEN)).text, /You're now following <b>SHARK<\/b>/);
  assert.match(last(await me.say("/start w_" + ME.toUpperCase().replace("0X", "0x"))).text, /You're now following <b>0xabab…abab<\/b>/);
  assert.deepEqual(await me.keeps(), [{ kind: "t", key: TOKEN, opt: "" }, { kind: "w", key: ME, opt: "" }]);
  assert.match(last(await me.say(`/start p_${REEF}_200`)).text, /when <b>REEF<\/b> goes above <b>200 BDAG/); assert.match(last(await me.say(`/start p_${TOKEN}_0-00035`)).text, /goes below <b>0.00035 BDAG/);
  assert.deepEqual((await me.keeps()).filter((k) => k.kind === "p").map((k) => k.key), [TOKEN + "<0.00035", REEF + ">200"]);
  const none = await me.say("/start t_" + YOU); assert.match(none[0].text, /can't find a pool/); assert.equal(none.length, 2);
});
test("a token by its name, its address or its pool's address, in any case", async () => {
  const db = d1(), me = person(db);
  for (const t of ["reef", "$REEF", "/reef", "/follow Reef", REEF, RPAIR]) assert.match(last(await me.say(t)).text, /follow(ing)? <b>REEF<\/b>/, t);
  assert.equal((await me.keeps()).length, 1);
  const no = await me.say("NOTHING <b>"); assert.match(no[0].text, /I don't know a token called <b>NOTHING &lt;b&gt;<\/b>/);
});
test("two tokens with one name: they choose, by address and pool size", async () => {
  const db = d1(), me = person(db, 77, [...POOLS, { pair: "0x" + "44".repeat(20), token: REEF2, symbol: "Reef", price: 1, liquidityBDAG: 50 }]);
  const [q] = await me.say("REEF"); assert.match(q.text, /More than one token/);
  assert.deepEqual(q.reply_markup.inline_keyboard.map((r) => r[0].text), ["REEF 0x1111…1111, pool 900,000 BDAG", "Reef 0x2222…2222, pool 50 BDAG"]);
  assert.deepEqual(await me.keeps(), []);
  assert.match((await me.say("REEF 200"))[0].text, /More than one token is called/);
  await me.tap(q.reply_markup.inline_keyboard[1][0].callback_data); assert.equal((await me.keeps())[0].key, REEF2);
  await me.say(REEF + " 200"); assert.equal((await me.keeps())[0].key, REEF + ">200");
});
test("prices: above or below comes from where the price is now", async () => {
  const db = d1(), me = person(db);
  assert.match((await me.say("REEF 200"))[0].text, /when <b>REEF<\/b> goes above <b>200 BDAG<\/b>. It's 160 now/);
  assert.match((await me.say("reef 0,5"))[0].text, /goes below <b>0.5 BDAG/); assert.match((await me.say("SHARK above 0.001 bdag"))[0].text, /goes above <b>0.001 BDAG/);
  assert.match((await me.say("SHARK < 0.0004"))[0].text, /goes below <b>0.0004/); assert.match((await me.say("/price reef 1.5k"))[0].text, /goes above <b>1,500/);
  assert.match((await me.say("REEF above 100"))[0].text, /already above 100/); assert.match((await me.say("REEF below 1,000"))[0].text, /already below 1,000/);
  assert.match((await me.say("REEF 160"))[0].text, /is at 160 BDAG now/);
  assert.equal((await me.keeps()).length, 5);
  assert.deepEqual(["1,000", "1,000.5", "0,5", "2m", ".5", "1.2.3", "abc", "-5", "0", "1,2,3"].map(P.amount), [1000, 1000.5, 0.5, 2e6, 0.5, null, null, null, null, null]);
  for (const k of await me.keeps()) assert.ok(Buffer.byteLength("u:p:" + k.key) <= 64, "fits in a Telegram button");
});
test("the list, every trade on and off, and stopping one thing or everything", async () => {
  const db = d1(), me = person(db), you = person(db, 88);
  await me.say("REEF"); await me.say(ME); await me.say("REEF 200"); await you.say("REEF");
  const [list] = await me.say("/list"); assert.match(list.text, /🔔 <b>REEF<\/b>: 160 BDAG\n👛 <b>0xabab…abab<\/b>\n⏰ <b>REEF<\/b> above 200 BDAG/);
  const buttons = list.reply_markup.inline_keyboard.flat(); assert.deepEqual(buttons.map((x) => x.text), ["✕ REEF", "✕ 0xabab…abab", "✕ REEF > 200"]);
  for (const x of buttons) assert.ok(Buffer.byteLength(x.callback_data) <= 64);
  const on = await me.tap("a:" + REEF); assert.equal(on[1].method, "editMessageText"); assert.match(on[1].text, /every trade/); assert.equal((await me.keeps()).find((k) => k.kind === "t").opt, "all");
  await me.tap("a:" + REEF); assert.equal((await me.keeps()).find((k) => k.kind === "t").opt, "");
  const off = await me.tap(buttons[1].callback_data, "Your alerts\n\n…"); assert.equal(off[0].text, "Stopped"); assert.match(off[1].text, /^<b>Your alerts/); assert.equal((await me.keeps()).length, 2);
  assert.match((await me.say("/stop reef"))[0].text, /Stopped <b>reef<\/b>/); assert.deepEqual(await me.keeps(), [], "the token and its price alert");
  assert.match((await me.say("/stop SHARK"))[0].text, /weren't following/);
  await me.say(ME); assert.match((await me.say("/stop"))[0].text, /Everything you followed is deleted/); assert.deepEqual(await me.keeps(), []);
  assert.equal((await you.keeps()).length, 1, "other people's stay");
  assert.match((await me.tap("zzz"))[0].text, /out of date/);
});
test("stopping says what was stopped, and one press follows it again", async () => {
  const db = d1(), me = person(db); await me.say("REEF"); await me.say(ME); await me.say("REEF 200");
  for (const [stop, what, again, kind] of [["u:t:" + REEF, "REEF", "f:" + REEF, "t"], ["u:w:" + ME, "0xabab…abab", "w:" + ME, "w"], [`u:p:${REEF}>200`, "REEF above 200 BDAG", `p:${REEF}>200`, "p"]]) {
    const [, off] = await me.tap(stop); assert.equal(off.method, "editMessageText"); assert.equal(off.text, `Stopped. I won't message you about <b>${what}</b> any more.`); assert.ok(!(await me.keeps()).some((k) => k.kind === kind));
    const b = off.reply_markup.inline_keyboard[0][0]; assert.equal(b.text, "↩️ Follow again"); assert.equal(b.callback_data, again); assert.ok(Buffer.byteLength(again) <= 64);
    const [, on] = await me.tap(again, "Stopped. I won't…"); assert.equal(on.method, "editMessageText"); assert.ok((await me.keeps()).some((k) => k.kind === kind));
  }
  assert.equal((await me.keeps()).length, 3); assert.equal(last(await me.tap("f:" + REEF, "Your own alerts")).method, "sendMessage", "from the list of tokens it's a new message");
});
test("/privacy and /developer_info say what's kept and who runs it", async () => {
  const me = person(d1()); for (const t of ["/privacy", "/developer_info", "/privacy@reefsonar_bot"]) { const [r] = await me.say(t); assert.match(r.text, /What I keep/); assert.match(r.text, /Undercurrent Works/); assert.match(r.text, /\/stop, or blocking me, deletes it/); assert.ok(!r.text.includes("@"), "a name with @ would link to a stranger on Telegram"); } assert.deepEqual(await me.keeps(), []);
});
test("a private key or a recovery phrase is deleted and never kept", async () => {
  const db = d1(), me = person(db), words = "ocean ladder puzzle velvet candle orbit marble tunnel garden silver window rocket";
  for (const t of ["f".repeat(64), words, words.toUpperCase()]) { const r = await me.say(t); assert.equal(r[0].method, "deleteMessage"); assert.equal(r[0].message_id, 5); assert.match(r[1].text, /private key or a recovery phrase/); assert.ok(!r[1].text.includes("ocean")); }
  assert.match((await me.say("0x" + "f".repeat(64)))[1].text, /transaction's number, or a private key/);
  assert.equal(P.secret("can you tell me when the price of reef goes above two please"), "", "an ordinary sentence of 12 words");
  assert.deepEqual(await me.keeps(), []);
});
test("limits, contracts, groups, stickers and blocking the bot", async () => {
  const db = d1(), many = Array.from({ length: 12 }, (_, i) => ({ pair: "0x" + (i + 500).toString(16).padStart(40, "0"), token: "0x" + (i + 900).toString(16).padStart(40, "0"), symbol: "T" + i, price: 1, liquidityBDAG: 1 }));
  const me = person(db, 77, many);
  for (let i = 0; i < 10; i++) await me.say("T" + i); assert.match((await me.say("T10"))[0].text, /most I can keep for one chat: 10 tokens/); assert.match((await me.say("T3"))[0].text, /You follow <b>T3/);
  for (let i = 0; i < 5; i++) await me.say("0x" + (i + 1).toString(16).padStart(40, "f")); assert.match((await me.say(YOU))[0].text, /5 wallets/);
  assert.match((await person(db, 99).say(HANDSHAKE))[0].text, /address of Handshake: a contract, not a wallet/);
  assert.deepEqual(await P.answer({ message: { chat: { id: -5, type: "group" }, text: "/start" } }, { db, pools: POOLS, now: 1 }), []);
  assert.match((await P.answer({ message: { chat: { id: 77, type: "private" }, sticker: {} } }, { db, pools: POOLS, now: 1 }))[0].text, /Send me:/);
  assert.equal((await me.keeps()).length, 15); await P.answer({ my_chat_member: { chat: { id: 77, type: "private" }, new_chat_member: { status: "kicked" } } }, { db, pools: POOLS, now: 1 }); assert.equal((await me.keeps()).length, 0);
});
test("names can't become links or hide what they are", () => {
  assert.equal(A.plain("claim-bdag.com"), "claim-bdag com"); assert.equal(A.plain("t.me/scam"), "t me scam"); assert.equal(A.plain("@support"), "support"); assert.equal(A.plain("RE\u200bEF\u202e"), "REEF"); assert.equal(A.plain(" "), "?"); assert.equal(A.plain("S2R tokens"), "S2R tokens");
  const a = A.kitchenLaunch({ token: TOKEN, creator: ME, name: "Free BDAG at claim.example", symbol: "t.me/x", supply: 1, poolBDAG: 1 }, "0x1"); assert.ok(!/claim\.example|t\.me/.test(a.title));
});
test("channel alerts about a token carry a button to follow it", () => {
  const a = A.poolAlarm({ pair: PAIR, token: TOKEN, symbol: "SHARK" }, { bdag: 1e5, token: 1e9, price: 1e-4 }, { bdag: 2e4, token: 2e8, price: 1e-4 }, {}, 1), k = A.telegramButtons(a).inline_keyboard;
  assert.deepEqual(k[1], [{ text: "🔔 My own alerts for SHARK", url: "https://t.me/reefsonar_bot?start=t_" + TOKEN }]); assert.ok(k[1][0].url.split("start=")[1].length <= 64);
});

// ---------- minutes ----------
const SWAP = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
const buy = (block, bdag, tok, tx, pair = PAIR) => ({ address: pair, blockNumber: "0x" + block.toString(16), logIndex: "0x1", transactionHash: tx, topics: [SWAP], data: "0x" + W(BigInt(bdag) * e18) + W(0) + W(0) + W(BigInt(tok) * e18) });
const move = (from, to, amt, tx, token = TOKEN) => ({ address: token, blockNumber: "0x1", logIndex: "0x0", transactionHash: tx, topics: [P.TRANSFER, "0x" + AW(from), "0x" + AW(to)], data: "0x" + W(BigInt(amt) * e18) });
// Transfers answered the way a node does: only those from (or to) the wallets asked about.
const transfers = (list) => (f) => { if (!f.topics || f.topics[0] !== P.TRANSFER) return null; const side = f.topics.length === 3 ? 2 : 1; return list().filter((l) => f.topics[side].includes(l.topics[side]) && f.address.includes(l.address)); };
async function start(more = {}) {
  const env = { DB: d1(), TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "@reefsonar" }, tx = { list: [] };
  const world = { height: 1000, rB: 100_000n * e18, rT: 200_000_000n * e18, events: [], swaps: [], logsFor: transfers(() => tx.list), ...more };
  fakeNet(world); await run(env, 6000);
  const me = person(env.DB, 77, [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 200_000 }]);
  let t = 6000;
  const minute = async (change = {}, secs = 60) => { Object.assign(world, { events: [], swaps: [] }, change); world.height += 120; const posts = fakeNet(world); const r = await run(env, (t += secs)); assert.deepEqual(r.errors, []); const mine = posts.filter((p) => p.to === "tg" && p.body.chat_id !== "@reefsonar"); return { posts, text: mine.map((p) => p.body.text).join("\n---\n"), mine }; };
  return { env, world, me, minute, tx, now: () => t };
}

test("a followed token: price moves count from the last message, at most one in 10 minutes", async () => {
  const { me, minute, world } = await start(); await me.say("SHARK");
  assert.equal((await minute({ rB: 102_000n * e18 })).text, "", "2% says nothing");
  const up = await minute({ rB: 106_000n * e18 }, 3600); assert.match(up.text, /📈 <b>SHARK up 6%<\/b> in 1 hour\n0.0005 → 0.00053 BDAG. Pool 212,000 BDAG./);
  assert.equal(up.mine[0].body.reply_markup.inline_keyboard[0][0].url, "https://reefdex.fyi/token/?a=" + TOKEN);
  assert.equal((await minute({ rB: 113_000n * e18 })).text, "", "6.6% more a minute later: waits"); assert.match((await minute({}, 600)).text, /up 6\.6%<\/b> in 11 minutes/);
  assert.match((await minute({ rB: 82_000n * e18, rT: 240_000_000n * e18 })).text, /Price crash: SHARK down 40%/, "the channel's alarm reaches them too");
  assert.equal((await minute()).text, "", "and the move isn't told twice"); assert.ok(world);
});
test("every trade only for those who asked; big trades for the others", async () => {
  const { env, me, minute } = await start(), other = person(env.DB, 88, [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 200_000 }]);
  await me.say("SHARK"); await me.tap("a:" + TOKEN); await other.say("SHARK");
  const small = await minute({ swaps: [buy(1050, 500, 990_000, "0xs1")] }); assert.equal(small.mine.length, 1); assert.equal(small.mine[0].body.chat_id, 77); assert.match(small.text, /🟢 <b>990,000 SHARK bought<\/b> for 500 BDAG\nPrice now 0.0005 BDAG/);
  assert.equal((await minute({ swaps: [buy(1170, 5, 9_900, "0xs2")] })).text, "", "5 BDAG is too small");
  const big = await minute({ swaps: [buy(1290, 20_000, 33_000_000, "0xs3"), buy(1291, 100, 190_000, "0xs4")] });
  assert.match(big.mine.find((p) => p.body.chat_id === 88).body.text, /🐋 <b>Big buy: 33M SHARK/); const mine = big.mine.find((p) => p.body.chat_id === 77).body.text; assert.match(mine, /SHARK: 2 trades<\/b>\n2 buys for 20,100 BDAG/); assert.doesNotMatch(mine, /Big buy/);
});
test("a price alert fires once, when it's reached", async () => {
  const { me, minute } = await start(); await me.say("SHARK 0.0006"); await me.say("SHARK 0.0004");
  assert.equal((await minute({ rB: 119_000n * e18 })).text, ""); const hit = await minute({ rB: 121_000n * e18 });
  assert.match(hit.text, /⏰ <b>SHARK is above 0.0006 BDAG<\/b>: 0.000605 now/); assert.deepEqual((await me.keeps()).map((k) => k.key), [TOKEN + "<0.0004"]);
  assert.equal((await minute({ rB: 125_000n * e18 })).text, "");
});
test("a followed wallet: payments in and out, less what its own trades explain", async () => {
  const bal = { [ME]: 1000n * e18 }, { me, minute, tx, world } = await start({ balance: (a) => bal[a], trader: ME }); await me.say(ME);
  assert.equal((await minute()).text, "", "the first reading is the starting point"); assert.ok(world);
  bal[ME] = 1500n * e18; assert.match((await minute()).text, /^💰 <b>0xabab…abab<\/b>: 500 BDAG came in. It holds 1,500 BDAG now.$/);
  bal[ME] = 1499n * e18 + e18 / 2n; assert.equal((await minute({}, 600)).text, "", "half a BDAG of fees");
  bal[ME] = 1199n * e18; const t = await minute({ swaps: [buy(1000 + 120 * 4 - 5, 300, 590_000, "0xmine")] }, 600); assert.equal(t.text, "👛 <b>0xabab…abab</b> bought 590,000 SHARK for 300 BDAG"); assert.match(t.mine[0].body.reply_markup.inline_keyboard[0][0].url, /tx\/0xmine$/);
  bal[ME] = 999n * e18; assert.match((await minute({ swaps: [buy(1000 + 120 * 5 - 5, 300, 590_000, "0xm2")] }, 600)).text, /bought 590,000 SHARK for 300 BDAG\n\n💰 <b>0xabab…abab<\/b>: 100 BDAG came in/, "a payment in the same minute as a trade");
  tx.list = [move(YOU, ME, 1_000_000, "0xp1"), move(ME, HANDSHAKE, 40_000, "0xp2"), move(YOU, ME, 0, "0xpoison"), move(YOU, ME, 3, "0xdust"), move(ME, "0x" + "0".repeat(40), 50_000, "0xburn"), move(PAIR, ME, 60_000, "0xlp")];
  const tok = (await minute()).text; assert.match(tok, /💰 <b>0xabab…abab<\/b>: 1M SHARK came in from 0xcdcd…cdcd/); assert.match(tok, /📤 .*: 40,000 SHARK went to Handshake/); assert.match(tok, /50,000 SHARK burned/); assert.match(tok, /60,000 SHARK came in from the SHARK pool/); assert.equal(tok.split("\n\n").length, 4, "nothing sent, or worth under 1 BDAG: left out");
  const asked = (await minute()).posts.asked.filter((c) => c.method === "eth_getLogs" && c.params[0].topics && c.params[0].topics[0] === P.TRANSFER).length; assert.equal(asked, 2);
  tx.list = [move(PAIR, ME, 590_000, "0xm3")]; bal[ME] = 699n * e18; assert.equal((await minute({ swaps: [buy(1000 + 120 * 8 - 5, 300, 590_000, "0xm3")] }, 600)).text.split("\n\n").length, 1, "the tokens of a trade already told");
});
test("BDAG coming in again and again is added up for 5 minutes", async () => {
  const bal = { [ME]: 0n }, { me, minute } = await start({ balance: (a) => bal[a] }); await me.say(ME); await minute();
  bal[ME] = 10n * e18; assert.match((await minute()).text, /10 BDAG came in/); bal[ME] = 20n * e18; assert.equal((await minute()).text, ""); bal[ME] = 30n * e18; assert.equal((await minute()).text, ""); assert.match((await minute({}, 200)).text, /20 BDAG came in. It holds 30 BDAG now/);
});
test("following a wallet again after stopping starts from its balance then", async () => {
  const bal = { [ME]: 100n * e18 }, { me, minute } = await start({ balance: (a) => bal[a] }); await me.say(ME); await minute(); await me.say("/stop"); bal[ME] = 900n * e18; await me.say(ME);
  assert.equal((await minute()).text, ""); bal[ME] = 950n * e18; assert.match((await minute()).text, /50 BDAG came in/);
});
test("offers: the maker hears it was filled, the taker of a private one what it would give and get, token followers only the fill", async () => {
  const bal = { [ME]: 0n }, offer = (id) => "0x" + AW(ME) + AW(YOU) + AW(TOKEN) + W(2_000n * e18) + W(4_000_000n * e18) + W(0) + W(2) + W(1) + W(0) + W(25);
  const { env, me, minute } = await start({ balance: (a) => bal[a] || 0n, offer }); const you = person(env.DB, 88), fan = person(env.DB, 99, [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 1 }]);
  await me.say(ME); await you.say(YOU); await fan.say("SHARK"); await minute();
  const made = { address: HANDSHAKE, blockNumber: "0x500", logIndex: "0x0", transactionHash: "0xmade", topics: ["0x78aafe8103d6a38623bcbbd50b0c559915c7ffe513d6ce81ef0d15ced8855ebd", "0x" + W(12), "0x" + AW(ME), "0x" + AW(YOU)], data: "0x" + AW(TOKEN) + W(2_000n * e18) + W(4_000_000n * e18) + W(0) + W(1_798_448_400) + W(25) };
  const a = await minute({ events: [made] }), to = (r, id) => r.mine.filter((p) => p.body.chat_id === id).map((p) => p.body);
  assert.match(to(a, 88)[0].text, /🤝 <b>0xcdcd…cdcd<\/b> got a private offer, #12\nYou'd give 2,000 BDAG and get 4M SHARK\.\nOnly this wallet can accept it, until 2026-12-28 09:00 UTC\.$/); assert.match(to(a, 88)[0].reply_markup.inline_keyboard[0][0].url, /offer=12$/); assert.equal(to(a, 99).length, 0); assert.ok(!a.posts.some((p) => /offer #12/.test(p.body.text || "")), "not in the channel"); assert.equal(to(a, 77).length, 0);
  // the other way round (a counter to someone buying), with no end date and a token that has no pool
  const sells = await minute({ events: [{ ...made, transactionHash: "0xmade2", topics: [made.topics[0], "0x" + W(13), made.topics[2], made.topics[3]], data: "0x" + AW("0x" + "9".repeat(40)) + W(2_000n * e18) + W(4n * e18) + W(1) + W(0) + W(25) }] });
  assert.match(to(sells, 88)[0].text, /#13\nYou'd give 4 \S+ and get 1,995 BDAG after the fee\.\nOnly this wallet can accept it\.\n⚠️ This token has no pool on Reef/);
  // an open offer is still for everyone
  const open = await minute({ events: [{ ...made, transactionHash: "0xmade3", topics: [made.topics[0], "0x" + W(14), made.topics[2], "0x" + W(0)] }] });
  assert.match(to(open, 99)[0].text, /New Handshake offer #14/); assert.equal(to(open, 88).length, 0); assert.ok(open.posts.some((p) => /offer #14/.test(p.body.text || "")));
  bal[ME] = 1995n * e18; const b = await minute({ events: [{ ...made, transactionHash: "0xfill", topics: ["0xd5f3552d5f96296cf317f1ff0718c8430d2e840d3f949d1605e153e8f583a958", "0x" + W(12), "0x" + AW(YOU)], data: "0x" + W(5) }] });
  assert.equal(to(b, 77)[0].text, "✅ <b>0xabab…abab</b>: its offer #12 was filled\n2,000 BDAG ⇄ 4M SHARK", "and the BDAG it brought isn't told again"); assert.match(to(b, 99)[0].text, /offer #12 filled/);
});
test("locks: token followers hear about them, and the owner a day before one opens", async () => {
  const open = 6000 + 90_000, lock = () => "0x" + AW(PAIR) + AW(ME) + W(5n * 10n ** 23n) + W(1) + W(open) + W(0), { env, me, minute } = await start({ lock, locks: () => [3], balance: (a) => (a === ME ? 1n : null) }); const fan = person(env.DB, 99, [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 1, liquidityBDAG: 1 }]);
  await me.say(ME); await fan.say("SHARK"); assert.equal((await minute()).text, ""); const r = await minute({}, 3700);
  assert.equal(r.mine.length, 2); for (const p of r.mine) assert.match(p.body.text, /⏳ <b>Reef Lock #3 unlocks in 1 day<\/b>\nSHARK\/BDAG LP: 50% of the pool's LP/);
});
test("a node that can't answer about wallets doesn't stop the tokens' messages", async () => {
  const { env, me, world } = await start({ balance: () => null }); await me.say("SHARK"); await me.say(ME);
  world.rB = 120_000n * e18; world.height += 120; const posts = fakeNet(world), real = globalThis.fetch;
  globalThis.fetch = async (u, i) => { if (String(i && i.body).includes(P.TRANSFER)) throw new Error("down"); return real(u, i); };
  const r = await run(env, 9000); assert.equal(r.errors.length, 1); assert.match(r.errors[0], /^wallets: no 1404 node answered/); assert.ok(!/77/.test(r.errors[0])); assert.match(posts.find((p) => p.body.chat_id === 77).body.text, /SHARK up 20%/);
});
test("long and odd messages are answered quickly", async () => {
  const me = person(d1()); for (const t of ["a" + " ".repeat(390) + "x", "1".repeat(400) + "x", ",".repeat(400), "9 ".repeat(200), "/" + "a".repeat(399), "REEF " + ".".repeat(300) + "1", "< > = ".repeat(60)]) { const at = performance.now(); const r = await me.say(t); assert.ok(performance.now() - at < 25, t.slice(0, 20)); assert.ok(r.length); for (const x of r) assert.ok(x.text.length < 1500); }
});
test("one message a minute for each person, and the queue when there are more than fit", async () => {
  const { env, minute, world } = await start(); const ps = []; for (let i = 0; i < 70; i++) { const p = person(env.DB, 1000 + i, [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 0.0005, liquidityBDAG: 1 }]); ps.push(p); await p.say("SHARK"); }
  const a = await minute({ rB: 110_000n * e18 }, 700); assert.ok(a.mine.length > 20 && a.mine.length < 46, String(a.mine.length)); assert.ok(a.posts.calls <= 50, "outside requests: " + a.posts.calls);
  const b = await minute(); const ids = new Set([...a.mine, ...b.mine].map((p) => p.body.chat_id)); assert.ok(b.posts.calls <= 50); const c = ids.size < 70 ? await minute() : { mine: [] }; for (const p of c.mine) ids.add(p.body.chat_id);
  assert.equal(ids.size, 70, "everyone, once"); assert.equal(a.mine.length + b.mine.length + c.mine.length, 70); assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox").first()).n, 0); assert.ok(world);
});
test("Telegram trouble: try again when it's busy, forget people who blocked the bot", async () => {
  let busy = true; const { env, me, minute } = await start({ telegram: (m, b) => (m !== "sendMessage" || b.chat_id === "@reefsonar" ? 200 : b.chat_id === 88 ? 403 : busy ? 429 : 200) }); const gone = person(env.DB, 88, [{ pair: PAIR, token: TOKEN, symbol: "SHARK", price: 1, liquidityBDAG: 1 }]);
  await me.say("SHARK"); await gone.say("SHARK"); await minute({ rB: 110_000n * e18 }, 700); assert.deepEqual(await gone.keeps(), []); assert.equal((await me.keeps()).length, 1);
  busy = false; const again = await minute(); assert.equal(again.mine.length, 1); assert.match(again.text, /up 10%/); assert.equal((await minute()).mine.length, 0);
});
test("300 wallets: about 100 a minute, in batches the nodes accept", async () => {
  const bal = {}, { env, minute, world } = await start({ balance: (a) => (a === WBDAG ? null : bal[a] || 0n), maxBatch: (u) => (u.includes("escrowhubs") ? 20 : 50) }), all = Array.from({ length: 300 }, (_, i) => "0xaa" + (i + 1).toString(16).padStart(38, "0"));
  for (let i = 0; i < 60; i++) { const p = person(env.DB, 2000 + i); for (const w of all.slice(i * 5, i * 5 + 5)) await p.say(w); }
  assert.match((await person(env.DB, 5000).say(ME))[0].text, /as many wallets as I can/); assert.match((await person(env.DB, 5000).say(all[7]))[0].text, /now following/, "one that's followed already costs nothing");
  for (let i = 0; i < 3; i++) { const r = await minute(); assert.ok(r.posts.calls <= 50, String(r.posts.calls)); assert.ok(r.posts.asked.filter((c) => c.method === "eth_getBalance" && all.includes(c.params[0])).length <= 100); }
  bal[all[250]] = 77n * e18; let text = ""; for (let i = 0; i < 3; i++) text += (await minute()).text; assert.equal((text.match(/77 BDAG came in/g) || []).length, 1); assert.ok(world);
});

test("a node that refuses part of a batch isn't believed: the next one is asked (31 Dec 2026)", async () => {
  let no = 0; const { me, minute } = await start({ refuses: (u) => /community|england/.test(u) && ++no > 0 }); await me.say("SHARK");
  assert.match((await minute({ rB: 110_000n * e18 }, 3600)).text, /SHARK up 10%/); assert.ok(no > 0, "the busy node was asked");
});

// ---------- the Worker's address for Telegram ----------
test("the bot wears the channel's picture, set once", async () => {
  const env = { DB: d1(), TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "@reefsonar" }, world = { height: 1000, rB: 1n, rT: 1n, events: [], swaps: [], picture: true };
  const posts = fakeNet(world); assert.deepEqual((await run(env, 6000)).errors, []); const set = posts.filter((p) => p.method === "setMyProfilePhoto"); assert.equal(set.length, 1);
  assert.deepEqual(JSON.parse(set[0].body.photo), { type: "static", photo: "attach://pic" }); assert.equal(set[0].body.pic.type, "image/jpeg"); assert.equal(set[0].body.pic.size, 3); assert.ok(posts.calls <= 50);
  assert.equal(fakeNet(world).filter(() => true).length, 0); const next = fakeNet(world); await run(env, 6060); assert.equal(next.filter((p) => p.to === "bot").length, 0);
});
test("only Telegram can talk to the bot's address, and it sets itself up once", async () => {
  const { env, minute } = await start(); const hook = JSON.parse((await env.DB.prepare("SELECT v FROM state WHERE k = 'hook'").first()).v); assert.match(hook.secret, /^[0-9a-f]{64}$/);
  assert.equal((await minute()).posts.filter((p) => p.to === "bot").length, 0, "not again");
  const posts = fakeNet({ height: 1, events: [], swaps: [], rB: 1n, rT: 1n }), ask = (headers, body, method = "POST") => worker.fetch(new Request("https://data.reefdex.fyi/telegram", { method, headers, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil() {} });
  const update = { message: { message_id: 1, chat: { id: 5, type: "private" }, text: "SHARK" } };
  assert.equal((await ask({}, update)).status, 404); assert.equal((await ask({ "x-telegram-bot-api-secret-token": "x" }, update)).status, 404); assert.equal(posts.length, 0);
  assert.equal((await ask({ "x-telegram-bot-api-secret-token": hook.secret }, update)).status, 200); assert.equal(posts[0].method, "sendMessage"); assert.match(posts[0].body.text, /now following <b>SHARK/);
  env.DB.raw.exec("DROP TABLE follows"); assert.equal((await ask({ "x-telegram-bot-api-secret-token": hook.secret }, update)).status, 200); assert.match(posts[posts.length - 1].body.text, /Something went wrong on my side/);
  const page = await (await worker.fetch(new Request("https://data.reefdex.fyi/"), env, { waitUntil() {} })).text(); assert.ok(!page.includes(hook.secret)); assert.match(page, /"personal_alerts": \{\s*"people": 0/);
});
