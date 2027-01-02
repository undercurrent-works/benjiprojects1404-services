// Personal alerts: what someone follows in a private chat with @reefsonar_bot, and what they're told about it.
// They can follow a token with a pool on Reef, any wallet, and prices. A chat is kept as its Telegram number and what it
// follows: no name, no username, no messages. /stop, or blocking the bot, deletes all of it.
// No network here: the chain is read with the rpc() it's given, and index.js calls Telegram.
import { fmt, pct, short, plain, day, LINKS, txLink } from "./alerts.js";
import * as G from "./groups.js"; // the same alerts in a project's own group

export const LIMITS = { t: 10, w: 5, p: 10, WALLETS: 300 }; // per chat; and different wallets followed in all
export const MOVE = 0.05, MOVE_BIG = 0.20; // a price move worth a message, counted from the price in the last one...
export const MOVE_QUIET = 600;             // ...at most one every 10 minutes for a token, unless it's a big one
export const MIN_TRADE = 10;               // BDAG: smaller trades are left out of "every trade"
export const MIN_BALANCE = 1;              // BDAG: smaller changes in a wallet are usually just network fees
export const BALANCE_QUIET = 300;          // seconds between two messages about BDAG coming and going in one wallet
export const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ADDR = /^0x[0-9a-f]{40}$/;

const ready = new WeakSet();
export async function ensureTables(db) {
  if (ready.has(db)) return;
  await db.batch([
    // kind: t = a token, w = a wallet, p = a price (key: token>level or token<level). opt: "all" = every trade.
    db.prepare("CREATE TABLE IF NOT EXISTS follows (chat INTEGER NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, opt TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY (chat, kind, key)) WITHOUT ROWID"),
    db.prepare("CREATE INDEX IF NOT EXISTS follows_key ON follows (kind, key)"),
    // The last BDAG balance read for each followed wallet. known: changes already told as a trade or an offer since that
    // reading. owed: changes seen but not told yet. at: when a balance message about it last went out.
    db.prepare("CREATE TABLE IF NOT EXISTS balances (addr TEXT PRIMARY KEY, bal TEXT NOT NULL, known REAL NOT NULL DEFAULT 0, owed REAL NOT NULL DEFAULT 0, at INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID"),
    // Messages that didn't fit in the minute they were written.
    db.prepare("CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, chat INTEGER NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)"),
  ]);
  ready.add(db);
}
export const forget = async (db, chat) => { await G.ensureGroups(db); await db.batch([db.prepare("DELETE FROM follows WHERE chat = ?1").bind(chat), db.prepare("DELETE FROM outbox WHERE chat = ?1").bind(chat), G.forgetGroup(db, chat)]); };
export const tidy = (db) => db.prepare("DELETE FROM balances WHERE addr NOT IN (SELECT key FROM follows WHERE kind = 'w')").run();

// ---------- words ----------
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const b = (s) => `<b>${esc(s)}</b>`;
const name = (p) => plain(p && p.symbol);
const LF = "\n";
// "200", "1,000", "0.0005", "0,5", "1.5k", "2m" -> a number, or null
export function amount(s) {
  const m = /^([0-9.,]+)([km]?)$/i.exec(String(s || "").trim()); if (!m) return null;
  let x = m[1];
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(x)) x = x.replace(/,/g, ""); // 1,000 is a thousand
  else if (/^\d+,\d+$/.test(x)) x = x.replace(",", ".");                  // 0,5 is a half
  if (!/^(\d+\.?\d*|\.\d+)$/.test(x)) return null;
  const n = Number(x) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1);
  return n > 0 && n < 1e12 ? n : null;
}
export function ago(s) { const m = Math.max(1, Math.round(s / 60)); if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`; const h = Math.round(m / 60); if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`; return `${Math.round(h / 24)} days`; }
// A Telegram button holds 64 bytes, so the level in a price alert stays short.
export const priceKey = (token, up, level) => `${token}${up ? ">" : "<"}${+Number(level).toPrecision(6)}`;
export const readPriceKey = (key) => { const m = /^(0x[0-9a-f]{40})([<>])(.+)$/.exec(key || ""); return m && Number(m[3]) > 0 ? { token: m[1], up: m[2] === ">", level: Number(m[3]) } : null; };

const btn = (text, data) => ({ text, callback_data: data });
const url = (text, u) => ({ text, url: u });
const rowsOf = (list, n) => list.reduce((rows, x, i) => (i % n ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []);
const LIST = () => btn("⚙️ My alerts", "l");

export function hello(pools) {
  const top = [...pools].sort((x, y) => y.liquidityBDAG - x.liquidityBDAG).slice(0, 6);
  return { text: ["🔔 <b>Your own alerts from Reef</b>", "", "I watch BlockDAG chain 1404 and message you when something you follow happens.", "",
    "• <b>A token:</b> tap one below, or send me its name", "• <b>Your wallet:</b> send me its address, and I'll say when BDAG or tokens come in, or an offer of yours is filled", "• <b>A price:</b> send me something like <code>REEF 200</code>", "",
    "I never ask for a password, a recovery phrase or a signature. Anyone who does isn't me.", "", "I keep your chat number and what you follow, nothing else. /stop deletes it."].join(LF),
  markup: { inline_keyboard: [...rowsOf(top.map((p) => btn(name(p), "f:" + p.token)), 3), [LIST()], [url("➕ Add me to your group", G.ADD())]] } };
}
const every = (opt) => opt === "all";
export function tokenCard(p, opt, already) {
  const lines = [`🔔 ${already ? "You follow" : "You're now following"} ${b(name(p))}`, `${fmt(p.price)} BDAG each. Pool ${fmt(p.liquidityBDAG)} BDAG.`];
  if (p.warning) lines.push(`⚠️ ${esc(p.warning.text)}`);
  lines.push("", every(opt) ? "I'll tell you about <b>every trade</b>, price moves of 5% or more, liquidity added, pulled or locked, and OTC offers for it." : "I'll tell you about price moves of 5% or more, big trades, liquidity added, pulled or locked, and OTC offers for it.");
  if (p.price > 0) lines.push("", `Waiting for a price? Send me <code>${esc(name(p))} ${fmt(Number((p.price * 1.25).toPrecision(2))).replace(/,/g, "")}</code>`);
  return { text: lines.join(LF), markup: { inline_keyboard: [[btn(every(opt) ? "🔕 Big moves only" : "🔔 Every trade", "a:" + p.token), url("📈 Chart", LINKS.token(p.token))], [btn("✕ Stop " + name(p), "u:t:" + p.token), LIST()]] } };
}
export function walletCard(w, already) {
  return { text: [`👛 ${already ? "You follow" : "You're now following"} <b>${short(w)}</b>`, "", "I'll tell you when it trades on Reef, when BDAG or a token comes in or goes out, when one of its Handshake offers or limit orders is filled, when someone sends it a counter-offer or a private offer, and a day before one of its locks opens.", "",
    "Only tokens with a pool on Reef count, and changes worth less than 1 BDAG are left out."].join(LF),
  markup: { inline_keyboard: [[btn("✕ Stop " + short(w), "u:w:" + w), LIST()]] } };
}
export function priceCard(p, up, level) {
  return { text: `⏰ I'll tell you when ${b(name(p))} goes ${up ? "above" : "below"} <b>${fmt(level)} BDAG</b>. It's ${fmt(p.price)} now.`,
    markup: { inline_keyboard: [[btn("✕ Cancel", "u:p:" + priceKey(p.token, up, level)), LIST()]] } };
}
export function listCard(rows, pools) {
  const P = Object.fromEntries(pools.map((p) => [p.token, p]));
  if (!rows.length) return { ...hello(pools), text: "You don't follow anything yet. Tap a token, or send me a token's name, your wallet address or a price like <code>REEF 200</code>." };
  const line = {
    t: (r) => { const p = P[r.key], n = p ? name(p) : short(r.key); return [`🔔 ${b(n)}${p ? `: ${fmt(p.price)} BDAG` : ""}${every(r.opt) ? ", every trade" : ""}`, n]; },
    w: (r) => [`👛 <b>${short(r.key)}</b>`, short(r.key)],
    p: (r) => { const k = readPriceKey(r.key), n = k && P[k.token] ? name(P[k.token]) : "?", l = k ? fmt(k.level) : "?"; return [`⏰ ${b(n)} ${k && k.up ? "above" : "below"} ${l} BDAG`, `${n} ${k && k.up ? ">" : "<"} ${l}`]; } };
  const order = { t: 0, w: 1, p: 2 }, all = [...rows].sort((x, y) => order[x.kind] - order[y.kind] || x.at - y.at).map((r) => [r, line[r.kind](r)]);
  return { text: ["<b>Your alerts</b>", "", ...all.map(([, l]) => l[0]), "", "Tap one to stop it."].join(LF),
    markup: { inline_keyboard: rowsOf(all.map(([r, l]) => btn("✕ " + l[1], `u:${r.kind}:${r.key}`)), 2) } };
}
const say = (text, markup) => ({ text, ...(markup ? { markup } : {}) });
const HELP = (first) => say([...(first ? [first, ""] : []), "Send me:", "", "• a token's name, like <code>REEF</code>", "• a wallet address, to hear about payments, trades and filled offers", "• a token and a price, like <code>REEF 200</code>", "", "/list shows what you follow. /stop deletes everything, and <code>/stop REEF</code> just that token."].join(LF),
  { inline_keyboard: [[LIST(), url("📖 Reef's guide", "https://reefdex.fyi/docs/")], [url("➕ Add me to your group", G.ADD())]] });

// Telegram asks bots to say this. /developer_info is the name its standard privacy policy for bots uses.
const PRIVACY = () => say(["<b>What I keep</b>", "", "Your chat's number, what you follow and since when. I need them to send you the messages. Not your name, your username or what you write.", "", "In a group: the group's number and the token it follows. Nothing about its members or its chat.", "", "They're stored with Cloudflare. Nobody else gets them, and they're used for nothing else. /list shows all of it. /stop, or blocking me, deletes it at once.", "", "I'm run by Undercurrent Works, the studio behind Reef. Any question about your data, write to us on X."].join(LF),
  { inline_keyboard: [[url("✉️ Write on X", "https://x.com/undercurrent107"), url("📄 Telegram's policy for bots", "https://telegram.org/privacy-tpa")], [LIST()]] }); // no @name in the text: Telegram would link it to whoever has that name there

// Something no one should ever send to a bot: a private key, or a recovery phrase (12 to 24 plain words of 3 to 8
// letters). A transaction's number looks just like a private key with 0x in front, so that one is said differently.
export function secret(t) {
  t = t.trim();
  if (/^[0-9a-f]{64}$/i.test(t)) return "key";
  if (/^0x[0-9a-f]{64}$/i.test(t)) return "maybe";
  const w = t.toLowerCase().split(/\s+/);
  return [12, 15, 18, 21, 24].includes(w.length) && w.every((x) => /^[a-z]{3,8}$/.test(x)) ? "key" : "";
}
const SECRET = (s) => say(s === "maybe" ? "That's a transaction's number, or a private key. I can't use either, so I've deleted it.\n\n⚠️ If it was a private key, treat that wallet as seen: move what's in it to a new one. Never send a key or a recovery phrase to anyone, me included."
  : "⚠️ <b>That looks like a private key or a recovery phrase.</b> I've deleted your message and kept nothing, but treat that wallet as seen: move what's in it to a new one.\n\nNever send those words to anyone. No real service asks for them, and neither do I.");

// The bot's menu, and what it says about itself before someone presses Start (512 characters at most; 120 on its profile).
export const PROFILE = [
  ["setMyCommands", { scope: { type: "all_private_chats" }, commands: [{ command: "start", description: "Follow a token, a wallet or a price" }, { command: "list", description: "What you follow, and how to stop it" }, { command: "help", description: "What you can send me" }, { command: "stop", description: "Stop everything and delete it" }, { command: "privacy", description: "What I keep, and how to delete it" }] }],
  ["setMyCommands", { scope: { type: "all_group_chats" }, commands: [{ command: "sonar", description: "This group's token alerts from Reef" }] }],
  ["setMyDescription", { description: "Your own alerts from Reef, the DEX on BlockDAG (chain 1404, community network).\n\nFollow a token, your own wallet or a price, and get a message when something happens: a big move, a trade, a payment, a filled offer.\n\nIt only reads the chain. It never asks for a password, a recovery phrase or a signature." }],
  ["setMyShortDescription", { short_description: "Your own alerts for tokens, wallets and prices on Reef (BlockDAG chain 1404). Reads the chain, never asks you to sign." }],
];

// ---------- the chat ----------
// One Telegram update in, a list of Telegram calls out: { method, ...fields }.
// ctx: { db, pools, own, now }. pools: the Terminal's rows. own: addresses that are Reef's contracts, not wallets.
export async function answer(update, { db, pools, own = {}, now, admin = async () => false }) {
  const gone = update.my_chat_member;
  if (gone && G.joined(gone)) return G.hello(gone);
  if (gone) { if (gone.chat && ["kicked", "left"].includes((gone.new_chat_member || {}).status)) { await ensureTables(db); await forget(db, gone.chat.id); } return []; }
  const cb = update.callback_query, msg = cb ? cb.message : update.message;
  if (!msg || !msg.chat) return [];
  if (G.isGroup(msg.chat)) { await ensureTables(db); return G.answerGroup(update, { db, pools, now, admin }); }
  if (msg.chat.type !== "private") return []; // not in channels
  const chat = msg.chat.id; await ensureTables(db);
  const send = (m) => ({ method: "sendMessage", chat_id: chat, text: m.text, parse_mode: "HTML", disable_web_page_preview: true, ...(m.markup ? { reply_markup: m.markup } : {}) });
  const P = new Map(pools.map((p) => [p.token, p])), byPair = new Map(pools.map((p) => [p.pair, p]));
  const mine = async () => (await db.prepare("SELECT kind, key, opt, at FROM follows WHERE chat = ?1").bind(chat).all()).results || [];
  const drop = (kind, key) => db.prepare("DELETE FROM follows WHERE chat = ?1 AND kind = ?2 AND key = ?3").bind(chat, kind, key).run();
  const put = (kind, key, opt = "") => db.prepare("INSERT INTO follows (chat, kind, key, opt, at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(chat, kind, key) DO UPDATE SET opt = excluded.opt").bind(chat, kind, key, opt, now).run();
  const full = (kind) => say(`That's the most I can keep for one chat: ${LIMITS[kind]} ${{ t: "tokens", w: "wallets", p: "prices" }[kind]}. Stop one first.`, { inline_keyboard: [[LIST()]] });

  const followToken = async (token) => {
    const rows = await mine(), had = rows.find((r) => r.kind === "t" && r.key === token);
    if (!had && rows.filter((r) => r.kind === "t").length >= LIMITS.t) return full("t");
    if (!had) await put("t", token);
    return tokenCard(P.get(token), had ? had.opt : "", !!had);
  };
  const followWallet = async (w) => {
    if (own[w]) return say(`That's the address of ${esc(own[w])}: a contract, not a wallet. Send me your own wallet's address.`);
    const rows = await mine(), had = rows.find((r) => r.kind === "w" && r.key === w);
    if (!had) {
      if (rows.filter((r) => r.kind === "w").length >= LIMITS.w) return full("w");
      const n = await db.prepare("SELECT COUNT(DISTINCT key) AS n, COALESCE(SUM(key = ?1), 0) AS here FROM follows WHERE kind = 'w'").bind(w).first();
      if (!n.here && n.n >= LIMITS.WALLETS) return say("I'm watching as many wallets as I can right now, sorry. Tokens and prices still work.");
      if (!n.here) await db.prepare("DELETE FROM balances WHERE addr = ?1").bind(w).run(); // an old balance would look like a payment
      await put("w", w);
    }
    return walletCard(w, !!had);
  };
  const setPrice = async (p, level, dir) => {
    if (!(p.price > 0)) return say(`${b(name(p))} has no price at the moment.`);
    if (Math.abs(level / p.price - 1) < 1e-4) return say(`${b(name(p))} is at ${fmt(p.price)} BDAG now. Send me a price above or below that.`);
    const up = level > p.price;
    if (dir && (dir === "up") !== up) return say(`${b(name(p))} is at ${fmt(p.price)} BDAG, so it's already ${up ? "below" : "above"} ${fmt(level)}. Send me a price it hasn't reached yet.`);
    const rows = await mine(), key = priceKey(p.token, up, level);
    if (!rows.some((r) => r.kind === "p" && r.key === key) && rows.filter((r) => r.kind === "p").length >= LIMITS.p) return full("p");
    await put("p", key);
    return priceCard(p, up, readPriceKey(key).level);
  };
  // a token by address or by name; more than one can have the same name, and then they choose, by address and pool size
  const find = (q) => { const s = q.trim().toLowerCase().replace(/^\$/, ""); return ADDR.test(s) ? [P.get(s)].filter(Boolean) : pools.filter((p) => name(p).toLowerCase() === plain(s).toLowerCase()); };
  const which = (list) => say("More than one token has that name. Which one?", { inline_keyboard: list.slice(0, 8).map((p) => [btn(`${name(p)} ${short(p.token)}, pool ${fmt(p.liquidityBDAG)} BDAG`, "f:" + p.token)]) });

  if (cb) {
    const [, op, arg = ""] = /^([a-z]+):?(.*)$/s.exec(cb.data || "") || [], done = (text) => ({ method: "answerCallbackQuery", callback_query_id: cb.id, ...(text ? { text } : {}) });
    const swap = (m) => ({ ...send(m), method: "editMessageText", message_id: msg.message_id }), back = /^Stopped/.test(msg.text || "") ? swap : send; // "Follow again" turns the message back into the card
    if (op === "l") return [done(), send(listCard(await mine(), pools))];
    if (op === "f" && P.has(arg)) return [done(), back(await followToken(arg))];
    if (op === "w" && ADDR.test(arg)) return [done(), back(await followWallet(arg))];
    const again = op === "p" && readPriceKey(arg); if (again && P.has(again.token)) return [done(), back(await setPrice(P.get(again.token), again.level, again.up ? "up" : "down"))];
    if (op === "a" && P.has(arg)) {
      const had = (await mine()).find((r) => r.kind === "t" && r.key === arg); if (!had) return [done(), send(await followToken(arg))];
      const opt = every(had.opt) ? "" : "all"; await put("t", arg, opt);
      return [done(every(opt) ? "Every trade: on" : "Big moves only"), swap(tokenCard(P.get(arg), opt, true))];
    }
    const u = op === "u" && /^([twp]):(.+)$/.exec(arg);
    if (u) {
      await drop(u[1], u[2]);
      if (/^Your alerts/.test(msg.text || "")) return [done("Stopped"), swap(listCard(await mine(), pools))];
      const k = u[1] === "p" && readPriceKey(u[2]), t = P.get(k ? k.token : u[2]), what = k ? `${name(t)} ${k.up ? "above" : "below"} ${fmt(k.level)} BDAG` : t ? name(t) : short(u[2]);
      return [done("Stopped"), swap(say(`Stopped. I won't message you about ${b(what)} any more.`, { inline_keyboard: [[...(t || u[1] === "w" ? [btn("↩️ Follow again", `${{ t: "f", w: "w", p: "p" }[u[1]]}:${u[2]}`)] : []), LIST()]] }))];
    }
    return [done("That button is out of date. Send /list")];
  }

  const text = String(msg.text || "").trim().slice(0, 400);
  if (!text) return [send(HELP())];
  const s = secret(text); if (s) return [{ method: "deleteMessage", chat_id: chat, message_id: msg.message_id }, send(SECRET(s))];
  const cmd = /^\/([a-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]+))?$/i.exec(text), c = cmd ? cmd[1].toLowerCase() : "", rest = (cmd ? cmd[2] || "" : text).replace(/\s+/g, " ").trim().slice(0, 120), low = rest.toLowerCase();
  if (c === "stop" && rest) { // just one token or wallet
    const t = find(rest), rows = await mine(), off = rows.filter((r) => r.key === low || t.some((p) => r.key === p.token || (readPriceKey(r.key) || {}).token === p.token));
    for (const r of off) await drop(r.kind, r.key);
    return [send(say(off.length ? `Stopped ${ADDR.test(low) ? short(low) : b(rest.slice(0, 40))}.` : `You weren't following ${b(rest.slice(0, 40))}.`, { inline_keyboard: [[LIST()]] }))];
  }
  if (c === "stop") { await forget(db, chat); return [send(say("Done. Everything you followed is deleted, and I won't message you again. Send /start if you change your mind."))]; }
  if (c === "list") return [send(listCard(await mine(), pools))];
  if (c === "help") return [send(HELP())];
  if (/^\/(privacy|developer_info)\b/i.test(text)) return [send(PRIVACY())];
  if (c === "start") { // from a button on the site: t_0x… follows a token, w_0x… a wallet, p_0x…_0-5 waits for a price (- is the dot)
    const m = /^([twp])_(0x[0-9a-f]{40})(?:_(\d+(?:-\d+)?))?$/.exec(low);
    if (m && m[1] === "w") return [send(await followWallet(m[2]))];
    if (m && P.has(m[2])) { const level = m[1] === "p" && amount((m[3] || "").replace("-", ".")); return [send(level ? await setPrice(P.get(m[2]), level) : await followToken(m[2]))]; }
    return m ? [send(say("I can't find a pool on Reef for that token yet. If it's brand new, try again in a few minutes.")), send(hello(pools))] : [send(hello(pools))];
  }
  if (!rest) { const l = find(c); return [send(l.length === 1 ? await followToken(l[0].token) : HELP())]; } // "/reef" works too
  if (ADDR.test(low)) {
    if (P.has(low) || byPair.has(low)) return [send(await followToken((P.get(low) || byPair.get(low)).token))];
    return [send(await followWallet(low))];
  }
  const m = /^(.+?)\s*(?:\b(at|to|is|hits|reaches|above|over|below|under)\b|([<>=]))?\s*([0-9.,]+[km]?)(?:\s*bdag)?$/i.exec(rest), level = m && amount(m[4]);
  if (level && !find(rest).length) { // "REEF 200", "REEF > 200", "REEF below 0.5"
    const word = (m[2] || m[3] || "").toLowerCase(), dir = ["above", "over", ">"].includes(word) ? "up" : ["below", "under", "<"].includes(word) ? "down" : "";
    const l = find(m[1]);
    if (l.length === 1) return [send(await setPrice(l[0], level, dir))];
    if (l.length > 1) return [send(say(`More than one token is called ${b(m[1].slice(0, 20))}. Send me its full address and the price instead.`))];
  }
  const l = find(rest);
  if (l.length === 1) return [send(await followToken(l[0].token))];
  if (l.length > 1) return [send(which(l))];
  return [send(HELP(`I don't know a token called ${b(rest.slice(0, 40))} with a pool on Reef.`))];
}

// ---------- the minute: from what happened to who hears about it ----------
// Lines are { kind: "t" | "w", key, text, only?: "all" | "moves", chart?: token, tx?, offer? }.

// The channel's own alerts, for the people who follow that token, and the wallets in an offer or a lock.
export function fromAlerts(alerts) {
  const out = [];
  for (const a of alerts) {
    if (a.about && !a.quiet) out.push({ kind: "t", key: a.about.token, chart: a.about.token, ...(a.kind === "swap" ? { only: "moves" } : {}), text: [`${a.emoji} ${b(a.title)}`, ...a.lines.map(esc)].join(LF) });
    const o = a.offer; if (o) {
      const deal = `${fmt(o.bdag)} BDAG ⇄ ${fmt(o.tok)} ${esc(plain(o.symbol))}`, line = (w, text, rest = deal) => out.push({ kind: "w", key: w, offer: o.id, tx: a.tx, text: `${text}${LF}${rest}` });
      if (a.filled) { if (o.maker) line(o.maker, `✅ <b>${short(o.maker)}</b>: its offer #${o.id} was filled`); if (o.taker) line(o.taker, `🤝 <b>${short(o.taker)}</b> filled offer #${o.id}`); }
      else if (o.taker) { // a private offer, a counter-offer included: what this wallet would give and get
        const tok = `${fmt(o.tok)} ${esc(plain(o.symbol))}`, net = o.bdag * (1 - (o.feeBps || 0) / 10000);
        line(o.taker, `🤝 <b>${short(o.taker)}</b> got a private offer, #${o.id}`, [`You'd give ${o.makerGivesNative ? tok : `${fmt(o.bdag)} BDAG`} and get ${o.makerGivesNative ? `${fmt(net)} BDAG after the fee` : tok}.`,
          `Only this wallet can accept it${o.endsAt ? `, until ${day(o.endsAt, true)}` : ""}.`, ...(a.about ? [] : ["⚠️ This token has no pool on Reef. Check it before you accept."])].join(LF));
      }
    }
    if (a.soon && a.owner) out.push({ kind: "w", key: a.owner, text: [`⏳ ${b(a.title)}`, ...a.lines.map(esc)].join(LF) });
  }
  return out;
}
// How the BDAG in a wallet changes with a filled offer: the maker's side and the taker's.
export const offerFlow = (o) => (o.makerGivesNative ? { [o.maker]: -o.bdag, [o.taker]: o.bdag } : { [o.maker]: o.bdag, [o.taker]: -o.bdag });

export const moveLine = (p, from, to, pool, secs) => { const x = to / from - 1; return { kind: "t", key: p.token, chart: p.token, text: `${x > 0 ? "📈" : "📉"} ${b(`${name(p)} ${x > 0 ? "up" : "down"} ${pct(Math.abs(x))}`)} in ${ago(secs)}${LF}${fmt(from)} → ${fmt(to)} BDAG. Pool ${fmt(pool)} BDAG.` }; };
const total = (l) => l.reduce((n, r) => n + r.bdag, 0);
export const sides = ({ buys, bought, sells, sold }) => [buys ? `${buys} ${buys === 1 ? "buy" : "buys"} for ${fmt(bought)} BDAG` : "", sells ? `${sells} ${sells === 1 ? "sale" : "sales"} for ${fmt(sold)} BDAG` : ""].filter(Boolean).join(", ");
const sidesOf = (rows) => { const buys = rows.filter((r) => r.buy), sells = rows.filter((r) => !r.buy); return sides({ buys: buys.length, bought: total(buys), sells: sells.length, sold: total(sells) }); };
export function tradesLine(p, rows, price) {
  const big = rows.filter((r) => r.bdag >= MIN_TRADE); if (!big.length) return null;
  const head = big.length === 1 ? `${big[0].buy ? "🟢" : "🔴"} ${b(`${fmt(big[0].tok)} ${name(p)} ${big[0].buy ? "bought" : "sold"}`)} for ${fmt(big[0].bdag)} BDAG` : `🔁 ${b(`${name(p)}: ${big.length} trades`)}${LF}${sidesOf(big)}`;
  return { kind: "t", key: p.token, only: "all", chart: p.token, text: `${head}${LF}Price now ${fmt(price)} BDAG.` };
}
export function walletTrades(w, rows, byPair) {
  if (rows.length > 4) return [{ kind: "w", key: w, text: `👛 <b>${short(w)}</b> made ${rows.length} trades on Reef${LF}${sidesOf(rows)}` }];
  return rows.map((r) => ({ kind: "w", key: w, tx: r.id.split(":")[0], text: `👛 <b>${short(w)}</b> ${r.buy ? "bought" : "sold"} ${fmt(r.tok)} ${esc(name(byPair[r.pair]))} for ${fmt(r.bdag)} BDAG` }));
}
export const balanceLine = (w, d, bal) => ({ kind: "w", key: w, text: `${d > 0 ? "💰" : "📤"} <b>${short(w)}</b>: ${fmt(Math.abs(d))} BDAG ${d > 0 ? "came in" : "went out"}. It holds ${fmt(bal)} BDAG now.` });
// moves: [{ w, came, amt, symbol, other, tx }]
export function transferLines(w, moves) {
  const out = moves.slice(0, 4).map((m) => ({ kind: "w", key: w, tx: m.tx, text: `${m.came ? "💰" : "📤"} <b>${short(w)}</b>: ${fmt(m.amt)} ${esc(plain(m.symbol))} ${m.other ? `${m.came ? "came in from" : "went to"} ${esc(m.other)}` : m.came ? "came in, newly made" : "burned"}` }));
  if (moves.length > 4) out.push({ kind: "w", key: w, text: `👛 <b>${short(w)}</b>: and ${moves.length - 4} more token transfers` });
  return out;
}

const IN = (n) => Array.from({ length: n }, (_, i) => "?" + (i + 1)).join(",");
export const chunk = (l, n) => { const o = []; for (let i = 0; i < l.length; i += n) o.push(l.slice(i, i + n)); return o; };

// Who gets which lines, and whose price has been reached. prices: { token: price } for the tokens to check now.
// Returns one message per chat: [{ chat, body }].
export async function messages(db, lines, prices, pools) {
  const P = Object.fromEntries(pools.map((p) => [p.token, p])), per = new Map();
  const add = (chat, l) => { if (!per.has(chat)) per.set(chat, []); per.get(chat).push(l); };
  for (const kind of ["t", "w"]) {
    const keys = [...new Set(lines.filter((l) => l.kind === kind).map((l) => l.key))];
    for (const some of chunk(keys, 50)) {
      const r = await db.prepare(`SELECT chat, key, opt FROM follows WHERE kind = '${kind}' AND key IN (${IN(some.length)})`).bind(...some).all();
      for (const f of r.results || []) for (const l of lines) if (l.kind === kind && l.key === f.key && (!l.only || (l.only === "all") === every(f.opt))) add(f.chat, l);
    }
  }
  if (Object.keys(prices).length) {
    const r = await db.prepare("SELECT chat, key FROM follows WHERE kind = 'p'").all(), reached = [];
    for (const f of r.results || []) {
      const k = readPriceKey(f.key), x = k && prices[k.token]; if (!(x > 0) || (k.up ? x < k.level : x > k.level)) continue;
      reached.push(f);
      add(f.chat, { kind: "p", chart: k.token, text: `⏰ ${b(`${name(P[k.token])} is ${k.up ? "above" : "below"} ${fmt(k.level)} BDAG`)}: ${fmt(x)} now.${LF}That alert is used up. Send me another price to set a new one.` });
    }
    for (const some of chunk(reached, 50)) await db.batch(some.map((f) => db.prepare("DELETE FROM follows WHERE chat = ?1 AND kind = 'p' AND key = ?2").bind(f.chat, f.key)));
  }
  const topics = [...per.keys()].some((c) => c < 0) ? await G.threads(db) : new Map();
  return [...per].map(([chat, ls]) => {
    const seen = new Set(), own = ls.filter((l) => !seen.has(l.text) && seen.add(l.text)); // the same thing once, however it reached them
    let text = ""; for (const l of own) { if (text.length + l.text.length > 3500) { text += `${LF}${LF}…and more.`; break; } text += (text ? LF + LF : "") + l.text; }
    const one = (k) => { const v = [...new Set(own.map((l) => l[k]).filter(Boolean))]; return v.length === 1 ? v[0] : null; };
    const act = one("offer") ? url("🤝 The offer", LINKS.offer(one("offer"))) : one("tx") && url("🔍 Transaction", txLink(one("tx")));
    const row = chat < 0 ? G.groupRow(one("chart"), act) : [one("chart") && url("📈 Chart", LINKS.token(one("chart"))), act, LIST()].filter(Boolean);
    return { chat, body: { chat_id: chat, ...(topics.has(chat) ? { message_thread_id: topics.get(chat) } : {}), text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { inline_keyboard: [row] } } };
  });
}

const pad = (a) => "0x" + a.slice(2).padStart(64, "0"), hex = (n) => "0x" + n.toString(16);
const units = (v, dec = 18) => Number(v) / 10 ** dec;
const NOBODY = /^0x0{40}$|^0x0{36}dead$/, SPAN = 3000; // blocks per eth_getLogs

// One minute: what happened to the tokens and wallets people follow, as messages to send.
// st.told: { token: [price, when] } in the last message about its price. span: the blocks read this minute, or null.
export async function minute(db, rpc, { st, alerts, trades, span, before, pairs, byPair, names, wbdag, now, errors }) {
  await ensureTables(db);
  const lines = fromAlerts(alerts), prices = {}, rugs = new Set(alerts.filter((a) => a.kind === "rug" && a.about).map((a) => a.about.token));
  for (const p of pairs) {
    const is = st.pools[p.pair], was = before[p.pair]; if (!is || !(is.price > 0)) continue;
    const rows = trades.filter((r) => r.pair === p.pair), t = rows.length ? tradesLine(p, rows, is.price) : null; if (t) lines.push(t);
    if (!was || was.price !== is.price || Math.floor(now / 60) % 10 === 0) prices[p.token] = is.price; // and all of them now and then, in case a minute was missed
    const told = st.told[p.token], x = told ? Math.abs(is.price / told[0] - 1) : 0, pool = is.bdag * 2;
    if (!told || rugs.has(p.token)) st.told[p.token] = [is.price, now]; // the alarm already gave the price
    else if (x >= MOVE && (now - told[1] >= MOVE_QUIET || (x >= MOVE_BIG && pool >= 10_000))) { lines.push(moveLine(p, told[0], is.price, pool, now - told[1])); st.told[p.token] = [is.price, now]; }
  }
  if (span) await wallets(db, rpc, lines, { st, alerts, trades, span, pairs, byPair, names, wbdag, now }).catch((e) => errors.push("wallets: " + (e && e.message))); // the tokens' messages still go out
  if (now - (st.tidyAt || 0) >= 3600) { await tidy(db); st.personal = await counts(db); st.tidyAt = now; }
  return [...await messages(db, lines, prices, pairs), ...await G.weekly(db, { pairs, pools: st.pools, now }).catch((e) => { errors.push("weekly: " + (e && e.message)); return []; })];
}

// Followed wallets: their trades on Reef, tokens in and out, and BDAG in and out.
async function wallets(db, rpc, lines, { st, alerts, trades, span, pairs, byPair, names, wbdag, now }) {
  const W = ((await db.prepare("SELECT DISTINCT key FROM follows WHERE kind = 'w' ORDER BY key").all()).results || []).map((r) => r.key);
  if (!W.length) return;
  const set = new Set(W), said = new Set(), known = {}; // said: "wallet:tx" already in a line. known: BDAG those lines account for.
  const flow = (w, x) => { if (set.has(w)) known[w] = (known[w] || 0) + x; };
  for (const a of alerts) if (a.filled && a.offer) for (const [w, x] of Object.entries(offerFlow(a.offer))) { flow(w, x); said.add(`${w}:${a.tx}`); }
  for (const w of new Set(trades.map((r) => r.trader))) if (set.has(w)) {
    const rows = trades.filter((r) => r.trader === w); lines.push(...walletTrades(w, rows, byPair));
    for (const r of rows) { flow(w, r.buy ? -r.bdag : r.bdag); said.add(`${w}:${r.id.split(":")[0]}`); }
  }

  // Tokens: every transfer to or from a followed wallet, of a token with a pool on Reef. Nothing sent (a trick to get a
  // stranger's address into your history) and amounts worth less than 1 BDAG are left out.
  const T = Object.fromEntries(pairs.map((p) => [p.token, { symbol: p.symbol, decimals: p.decimals, price: (st.pools[p.pair] || {}).price || 0 }])); T[wbdag] = { symbol: "WBDAG", decimals: 18, price: 1 };
  const topics = W.map(pad), asks = [];
  for (let a = span[0]; a <= span[1]; a += SPAN) for (const t of [[TRANSFER, topics], [TRANSFER, null, topics]]) asks.push({ method: "eth_getLogs", params: [{ fromBlock: hex(a), toBlock: hex(Math.min(span[1], a + SPAN - 1)), address: Object.keys(T), topics: t }] });
  const found = await rpc(asks);
  const who = (a) => names[a] || (byPair[a] ? `the ${name(byPair[a])} pool` : NOBODY.test(a) ? "" : short(a)), moves = {};
  for (const [i, logs] of found.entries()) for (const l of logs || []) { // asked in twos: tokens going out, then coming in
    const isIn = i % 2 === 1; if (l.topics.length !== 3) continue;
    const from = "0x" + l.topics[1].slice(26).toLowerCase(), to = "0x" + l.topics[2].slice(26).toLowerCase(), w = isIn ? to : from, t = T[(l.address || "").toLowerCase()];
    if (!t || from === to || said.has(`${w}:${l.transactionHash}`)) continue;
    const amt = units(BigInt(l.data && l.data !== "0x" ? l.data : 0), t.decimals); if (!(amt > 0) || (t.price > 0 && amt * t.price < MIN_BALANCE)) continue;
    (moves[w] = moves[w] || []).push({ w, came: isIn, amt, symbol: t.symbol, other: who(isIn ? from : to), tx: l.transactionHash });
  }
  for (const [w, m] of Object.entries(moves)) lines.push(...transferLines(w, m));

  // BDAG: the balance now against the one read before, less what the lines above account for. About 100 wallets a minute.
  const turns = Math.ceil(W.length / 100), turn = Math.floor(now / 60) % turns, ask = W.filter((_, i) => i % turns === turn);
  const read = await rpc(ask.map((w) => ({ method: "eth_getBalance", params: [w, hex(span[1])] }))), bal = new Map(ask.map((w, i) => [w, read[i]]));
  const kept = new Map(((await db.prepare("SELECT addr, bal, known, owed, at FROM balances").all()).results || []).map((r) => [r.addr, r])), writes = [];
  const keep = (w, v) => writes.push(db.prepare("INSERT INTO balances (addr, bal, known, owed, at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(addr) DO UPDATE SET bal = excluded.bal, known = excluded.known, owed = excluded.owed, at = excluded.at").bind(w, v.bal, v.known, v.owed, v.at));
  for (const w of W) {
    const k = kept.get(w), told = (k ? k.known : 0) + (known[w] || 0), x = bal.get(w);
    if (!x) { if (k && known[w]) keep(w, { ...k, known: told }); continue; } // not its turn, or the node didn't answer
    const is = BigInt(x), next = { bal: is.toString(), known: 0, owed: k ? k.owed : 0, at: k ? k.at : 0 };
    if (k) {
      const d = units(is - BigInt(k.bal)); let rest = Math.abs(d - told) < Math.abs(d) ? d - told : d; // a trade paid in wrapped BDAG doesn't move the balance
      if (Math.abs(rest) < Math.max(MIN_BALANCE, 0.01 * Math.abs(told))) rest = 0;                      // network and router fees
      next.owed += rest;
      if (Math.abs(next.owed) >= MIN_BALANCE && now - next.at >= BALANCE_QUIET) { lines.push(balanceLine(w, next.owed, units(is))); next.owed = 0; next.at = now; }
      if (next.bal === k.bal && next.owed === k.owed && next.at === k.at && !k.known) continue;
    }
    keep(w, next);
  }
  for (const some of chunk(writes, 50)) await db.batch(some);
}

// How many people use this, for the status page. Numbers only.
export async function counts(db) {
  const r = await db.prepare("SELECT COUNT(DISTINCT CASE WHEN chat > 0 THEN chat END) AS people, COUNT(DISTINCT CASE WHEN chat < 0 THEN chat END) AS groups, COUNT(DISTINCT CASE WHEN kind = 't' THEN key END) AS tokens, COUNT(DISTINCT CASE WHEN kind = 'w' THEN key END) AS wallets, COALESCE(SUM(kind = 'p'), 0) AS prices FROM follows").first();
  return { people: r.people, groups: r.groups, tokens: r.tokens, wallets: r.wallets, prices: r.prices };
}
