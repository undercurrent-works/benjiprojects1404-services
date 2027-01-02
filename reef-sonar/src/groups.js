// Reef Sonar in a project's own Telegram group: one token for each group, chosen by one of its admins with /sonar NAME.
// A group is a follower like any other (the table follows, with the group's number, which is below zero), so it hears what
// the people who follow that token hear. Only /sonar is answered: the bot doesn't read the rest of the chat.
// Kept for a group: its number, the topic the alerts go to, the token and its setting. No names, no members, no messages.
import { fmt, pct, short, plain, LINKS, BOT } from "./alerts.js";
import { esc, sides } from "./personal.js";
import { weekStart } from "./history.js";

export const MAX_GROUPS = 200;         // in all: a minute can send about 40 messages
export const WEEKLY_AT = 9 * 3600;     // the weekly summary: Mondays from 09:00 UTC
const QUIET = 20;                      // seconds between two answers to a plain /sonar in one group
const ADDR = /^0x[0-9a-f]{40}$/, LF = "\n";
export const ADD = (token) => `${BOT}?startgroup=${token ? "t_" + token : "sonar"}`; // opens Telegram's "add to a group"
export const isGroup = (chat) => !!chat && (chat.type === "group" || chat.type === "supergroup");

const ready = new WeakSet();
export async function ensureGroups(db) {
  if (ready.has(db)) return;
  // thread: the topic /sonar was sent in, in a group with topics. week: the last week a summary was due for. said: last plain answer.
  await db.prepare("CREATE TABLE IF NOT EXISTS groups (chat INTEGER PRIMARY KEY, thread INTEGER, week INTEGER NOT NULL DEFAULT 0, said INTEGER NOT NULL DEFAULT 0)").run();
  ready.add(db);
}
export const forgetGroup = (db, chat) => db.prepare("DELETE FROM groups WHERE chat = ?1").bind(chat);
export const dropThread = (db, chat) => db.prepare("UPDATE groups SET thread = NULL WHERE chat = ?1").bind(chat).run();

const b = (s) => `<b>${esc(s)}</b>`, name = (p) => plain(p && p.symbol, 20), btn = (text, data) => ({ text, callback_data: data }), url = (text, u) => ({ text, url: u });
const say = (text, rows) => ({ text, ...(rows ? { markup: { inline_keyboard: rows } } : {}) });
export const WELCOME = () => say(["👋 <b>Hi, I'm Reef Sonar.</b>", "", "I post a token's trades, price moves, locks and OTC offers here as they happen on BlockDAG (chain 1404), and a short summary every Monday. It's free.", "",
  "An admin chooses the token: send <code>/sonar REEF</code>, or <code>/sonar</code> and the token's address.", "", "I only answer to /sonar. I never ask anyone to connect a wallet or to sign, and I never write to your members first."].join(LF));
const facts = (p) => [`${fmt(p.price)} BDAG each. Pool ${fmt(p.liquidityBDAG)} BDAG${p.lpLockedPct > 0 ? `, ${Math.round(p.lpLockedPct)}% of LP locked or burned` : ""}.`, ...(p.warning ? [`⚠️ ${esc(p.warning.text)}`] : [])];
export const card = (p, all, fresh) => say([`🔔 ${fresh ? "This group now follows" : "This group follows"} ${b(name(p))}`, ...facts(p), "",
  all ? "I post <b>every trade</b> from 10 BDAG, price moves of 5% or more, liquidity pulled, locks and OTC offers. Every Monday there's a short summary."
    : "I post big trades, price moves of 5% or more, liquidity pulled, locks and OTC offers. Every Monday there's a short summary.", "",
  "<i>Read from the chain. It isn't advice, and it doesn't mean Reef has checked or approved this token.</i>"].join(LF),
  [[btn(all ? "🔕 Big moves only" : "🔔 Every trade", "g:a"), btn("✕ Stop", "g:x")], [url("📈 Chart and safety", LINKS.token(p.token)), url("🔄 Trade on Reef", LINKS.swap(p.token))]]);
const ADMINS = () => say("Only an admin of this group can change that.");
const NONE = (q) => say(`I can't find ${b(q.slice(0, 44))} with a pool on Reef. If it's brand new, try again in a few minutes, or send its address: <code>/sonar 0x…</code>`);

// One Telegram update from a group. admin(chat, user) asks Telegram whether that person is an admin there.
export async function answerGroup(update, { db, pools, now, admin }) {
  await ensureGroups(db);
  const cb = update.callback_query, msg = cb ? cb.message : update.message, chat = msg.chat.id, P = new Map(pools.map((p) => [p.token, p]));
  if (msg.migrate_to_chat_id) { // the group became a supergroup: Telegram gives it a new number
    const to = msg.migrate_to_chat_id;
    await db.batch([...["follows", "groups"].map((t) => db.prepare(`DELETE FROM ${t} WHERE chat = ?1`).bind(to)), ...["follows", "groups", "outbox"].map((t) => db.prepare(`UPDATE ${t} SET chat = ?1 WHERE chat = ?2`).bind(to, chat)), db.prepare("DELETE FROM outbox WHERE chat = ?1").bind(to)]);
    return [];
  }
  const thread = msg.is_topic_message ? msg.message_thread_id : null;
  const send = (m) => ({ method: "sendMessage", chat_id: chat, ...(thread ? { message_thread_id: thread } : {}), text: m.text, parse_mode: "HTML", disable_web_page_preview: true, ...(m.markup ? { reply_markup: m.markup } : {}) });
  const now_ = async () => db.prepare("SELECT key, opt FROM follows WHERE chat = ?1 AND kind = 't'").bind(chat).first();
  const allowed = async (who) => (msg.sender_chat && !cb ? msg.sender_chat.id === chat : !!who && await admin(chat, who.id).catch(() => false)); // an admin who stays anonymous writes as the group itself
  const set = async (token, opt) => {
    const had = await now_();
    if (!had && (await db.prepare("SELECT COUNT(DISTINCT chat) AS n FROM follows WHERE chat < 0").first()).n >= MAX_GROUPS) return say("I'm in as many groups as I can serve right now, sorry. Your own alerts still work in a private chat with me.");
    await db.batch([db.prepare("DELETE FROM follows WHERE chat = ?1").bind(chat), db.prepare("INSERT INTO follows (chat, kind, key, opt, at) VALUES (?1, 't', ?2, ?3, ?4)").bind(chat, token, opt, now),
      db.prepare("INSERT INTO groups (chat, thread, week) VALUES (?1, ?2, ?3) ON CONFLICT(chat) DO UPDATE SET thread = excluded.thread, week = excluded.week").bind(chat, thread, weekStart(now))]);
    return card(P.get(token), opt === "all", !had || had.key !== token);
  };
  const off = async () => { const had = await now_(); await db.batch([db.prepare("DELETE FROM follows WHERE chat = ?1").bind(chat), db.prepare("DELETE FROM outbox WHERE chat = ?1").bind(chat), forgetGroup(db, chat)]);
    return say(had ? "Stopped. I won't post here any more. <code>/sonar NAME</code> starts again." : "This group doesn't follow a token."); };

  if (cb) {
    const done = (text) => ({ method: "answerCallbackQuery", callback_query_id: cb.id, ...(text ? { text, show_alert: text.length > 30 } : {}) });
    const swap = (m) => { const { message_thread_id, ...x } = send(m); return { ...x, method: "editMessageText", message_id: msg.message_id }; };
    const [, op, arg] = /^g:([afx]):?(.*)$/.exec(cb.data || "") || []; if (!op) return [done()];
    if (!(await allowed(cb.from))) return [done("Only an admin of this group can change that.")];
    if (op === "x") return [done("Stopped"), swap(await off())];
    const had = await now_(), token = op === "f" ? arg : had && had.key;
    if (!P.has(token)) return [done("Send /sonar and the token's name first.")];
    if (op === "f") return [done(), swap(await set(token, "all"))];
    const opt = had.opt === "all" ? "" : "all"; await db.prepare("UPDATE follows SET opt = ?1 WHERE chat = ?2 AND kind = 't'").bind(opt, chat).run();
    return [done(opt ? "Every trade: on" : "Big moves only"), swap(card(P.get(token), !!opt, false))];
  }

  const m = /^\/(sonar|start)(?:@(\w+))?(?:\s+([\s\S]+))?$/i.exec(String(msg.text || "").trim().slice(0, 200)); if (!m) return [];
  if (m[2] && m[2].toLowerCase() !== "reefsonar_bot") return []; // for another bot
  const start = m[1].toLowerCase() === "start", q = (m[3] || "").replace(/\s+/g, " ").trim(), low = q.toLowerCase().replace(/^\$/, "");
  if (start) { const t = /^t_(0x[0-9a-f]{40})$/.exec(low); if (!t) return []; return [send(!(await allowed(msg.from)) ? ADMINS() : P.has(t[1]) ? await set(t[1], "all") : NONE(t[1]))]; } // added with a token's own button
  if (!q) {
    const g = await db.prepare("SELECT said FROM groups WHERE chat = ?1").bind(chat).first(); if (g && now - g.said < QUIET) return [];
    const had = await now_(); if (g) await db.prepare("UPDATE groups SET said = ?1 WHERE chat = ?2").bind(now, chat).run();
    return [send(had && P.has(had.key) ? card(P.get(had.key), had.opt === "all", false) : WELCOME())];
  }
  if (!(await allowed(msg.from))) return [send(ADMINS())];
  if (["off", "stop"].includes(low)) return [send(await off())];
  const list = ADDR.test(low) ? pools.filter((p) => p.token === low || p.pair === low) : pools.filter((p) => name(p).toLowerCase() === plain(low, 20).toLowerCase());
  if (!list.length) return [send(NONE(q))];
  if (list.length > 1) return [send(say("More than one token has that name. Which one?", list.slice(0, 8).map((p) => [btn(`${name(p)} ${short(p.token)}, pool ${fmt(p.liquidityBDAG)} BDAG`, "g:f:" + p.token)])))];
  return [send(await set(list[0].token, "all"))];
}

// Added to a group: say hello once. A channel, or a change of rights, says nothing.
export const joined = (m) => isGroup(m.chat) && ["member", "administrator"].includes((m.new_chat_member || {}).status) && ["left", "kicked", undefined].includes((m.old_chat_member || {}).status);
export const hello = (m) => { const w = WELCOME(); return [{ method: "sendMessage", chat_id: m.chat.id, text: w.text, parse_mode: "HTML", disable_web_page_preview: true }]; };

// A group's messages: the links anyone there can use, and the right topic.
export const groupRow = (token, tx) => [url("📈 Chart", LINKS.token(token)), url("🔄 Trade on Reef", LINKS.swap(token)), ...(tx ? [tx] : [])];
export async function threads(db) { await ensureGroups(db); return new Map(((await db.prepare("SELECT chat, thread FROM groups WHERE thread IS NOT NULL").all()).results || []).map((r) => [r.chat, r.thread])); }

// Mondays from 09:00 UTC: last week's trades of each group's token. A week without trades says nothing.
export async function weekly(db, { pairs, pools, now }) {
  const monday = weekStart(now); if (now < monday + WEEKLY_AT) return [];
  await ensureGroups(db);
  const due = (await db.prepare("SELECT g.chat, g.thread, f.key FROM groups g JOIN follows f ON f.chat = g.chat AND f.kind = 't' WHERE g.week < ?1 LIMIT 40").bind(monday).all()).results || [];
  if (!due.length) return [];
  const told = {}, out = [];
  for (const g of due) {
    const p = pairs.find((x) => x.token === g.key); if (!p) continue;
    if (told[g.key] === undefined) told[g.key] = await summary(db, p, pools[p.pair], monday);
    if (told[g.key]) out.push({ chat: g.chat, body: { chat_id: g.chat, ...(g.thread ? { message_thread_id: g.thread } : {}), text: told[g.key], parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: [groupRow(g.key)] } } });
  }
  await db.batch(due.map((g) => db.prepare("UPDATE groups SET week = ?1 WHERE chat = ?2").bind(monday, g.chat)));
  return out;
}
async function summary(db, p, pool, monday) {
  const from = monday - 7 * 86400;
  const [w, was, end] = await Promise.all([db.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT trader) AS who, COALESCE(SUM(buy), 0) AS buys, COALESCE(SUM(CASE WHEN buy THEN bdag END), 0) AS bought, COALESCE(SUM(CASE WHEN NOT buy THEN bdag END), 0) AS sold FROM swaps WHERE pair = ?1 AND ts >= ?2 AND ts < ?3").bind(p.pair, from, monday).first(),
    db.prepare("SELECT price FROM swaps WHERE pair = ?1 AND ts < ?2 ORDER BY ts DESC, block DESC, logi DESC LIMIT 1").bind(p.pair, from).first(), db.prepare("SELECT price FROM swaps WHERE pair = ?1 AND ts < ?2 ORDER BY ts DESC, block DESC, logi DESC LIMIT 1").bind(p.pair, monday).first()]);
  if (!w.n) return null;
  const x = was && was.price > 0 && end ? end.price / was.price - 1 : null, lp = p.lpLockedOrBurnedPct;
  return [`📊 ${b(`${name(p)}: last week on Reef`)}`, "", `${w.n} ${w.n === 1 ? "trade" : "trades"} by ${w.who} ${w.who === 1 ? "wallet" : "wallets"}`, sides({ buys: w.buys, bought: w.bought, sells: w.n - w.buys, sold: w.sold }),
    `Price ${fmt(end.price)} BDAG${x === null ? "" : Math.abs(x) < 0.0005 ? ", the same as a week before" : `, ${x > 0 ? "up" : "down"} ${pct(Math.abs(x))} in the week`}`,
    ...(pool && pool.bdag > 0 ? [`Pool ${fmt(pool.bdag * 2)} BDAG now${lp > 0 ? `, ${Math.round(lp)}% of LP locked or burned` : ""}`] : [])].join(LF);
}
