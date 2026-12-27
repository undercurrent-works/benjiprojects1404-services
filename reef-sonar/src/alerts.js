// Reef Sonar: the pure part. Turns chain readings into alerts and alerts into Telegram and Discord messages.
// No network here, so every rule can be unit-tested.

export const RULES = {
  PRICE_DROP: 0.20,       // price falls 20%+ between two readings (about a minute apart)
  LIQ_DROP: 0.50,         // both sides of a pool fall 50%+ between two readings: liquidity pulled
  MIN_POOL_BDAG: 10_000,  // pools smaller than this (both sides, in BDAG) are too small to alarm on
  COOLDOWN_S: 3600,       // one alarm of a kind per pool per hour
  BIG_SWAP_PCT: 0.05,     // a swap moving 5%+ of the pool's BDAG side is "big"...
  BIG_SWAP_MIN_BDAG: 10_000, // ...as long as it's at least this much BDAG
  BIG_SWAP_BDAG: 250_000, // and any swap of this much BDAG or more is big, whatever the pool
  STALL_S: 300,           // no new block for 5 minutes: the chain looks stalled
  UNLOCK_WARN_S: 86_400,  // warn 24 hours before a Reef Lock unlocks
  FUNDED_MIN_BDAG: 100,   // an empty pool that gets at least this much BDAG: "pool funded"
};

export const LINKS = {
  explorer: "https://explorer.east.bdag-us.org",
  token: (t) => `https://reefdex.fyi/token/?a=${t}`,
  swap: (t) => `https://reefdex.fyi/?from=bdag&to=${t}`,
  offer: (id) => `https://handshakeotc.fyi/#c=4.1&offer=${id}`,
  lock: "https://reefdex.fyi/lock/",
  kitchen: "https://cookedmeme.fyi/",
};
export const txLink = (h) => `${LINKS.explorer}/tx/${h}`;
export const BOT = "https://t.me/reefsonar_bot"; // private chat: personal alerts (personal.js)

// Anyone can name a token anything, and Telegram turns "scam.com" or "@someone" inside a message into a link by itself.
// So a name loses the characters that make links, and the invisible ones that make one name look like another.
export function plain(s, n = 40) {
  return String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "").replace(/[.:/\\@\u2024\u3002\uff0e\uff61]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n).trim() || "?";
}

// 1234567.8 -> "1.23M", 0.000748 -> "0.000748"
export function fmt(n) {
  const x = Number(n);
  if (!isFinite(x)) return "?";
  const a = Math.abs(x);
  if (a >= 1e9) return +(x / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return +(x / 1e6).toFixed(2) + "M";
  if (a >= 1e4) return Math.round(x).toLocaleString("en-US");
  if (a >= 1) return (+x.toFixed(2)).toLocaleString("en-US");
  if (a === 0) return "0";
  return x.toPrecision(3).replace(/\.?0+$/, "");
}
export const pct = (x) => (x * 100 >= 10 ? Math.round(x * 100) : +(x * 100).toFixed(1)) + "%";

const sym = (p) => plain(p.symbol, 20);
// What an alert is about, for the people who follow that token.
const about = (p) => ({ token: p.token, symbol: sym(p) });

// ---------- pool funded (an empty pool gets its first liquidity) ----------
export function poolFunded(pool, prev, now) {
  if (!prev || prev.bdag >= 1 || !(now.bdag >= RULES.FUNDED_MIN_BDAG)) return null;
  const lp = pool.lpLockedOrBurnedPct;
  return { about: about(pool), kind: "pool", emoji: "💧", title: `POOL FUNDED: ${sym(pool)} / BDAG`,
    lines: [`${fmt(now.bdag)} BDAG and ${fmt(now.token)} ${sym(pool)} added. Starting price ${fmt(now.price)} BDAG.`,
      lp === null || lp === undefined ? "LP lock: see the safety report." : `LP locked or burned: ${fmt(lp)}% so far.`],
    link: { label: "Safety report", url: LINKS.token(pool.token) }, extra: { label: "Trade on Reef", url: LINKS.swap(pool.token) } };
}

// ---------- Terminal warning badge ----------
// A pool gets a warning for 7 days after a rug alarm (price crash or liquidity pulled), or while its BDAG side is
// below a quarter of the most it has held (pools that once held at least MIN_POOL_BDAG in total). Returns null or
// { kind: "crash" | "drained", text, at }.
export const WARN_DAYS = 7, DRAIN_LEFT = 0.25;
export function poolWarning(rug, peakBdag, nowPool, t) {
  if (rug && t - rug.at < WARN_DAYS * 86400) return { kind: "crash", text: rug.what === "liquidity pulled" ? "Liquidity pulled" : "Price crashed", at: rug.at };
  const b = nowPool && nowPool.bdag;
  if (peakBdag * 2 >= RULES.MIN_POOL_BDAG && b >= 0 && b < peakBdag * DRAIN_LEFT)
    return { kind: "drained", text: `Drained: ${Math.round((1 - b / peakBdag) * 100)}% of its BDAG gone`, at: null };
  return null;
}

// ---------- pool alarms (from two reserve readings of the same pool) ----------
// prev/now: { bdag, token, price } where price = BDAG per token. Returns an alert or null.
export function poolAlarm(pool, prev, now, cool, t) {
  if (!prev || !(prev.bdag > 0) || prev.bdag * 2 < RULES.MIN_POOL_BDAG) return null;
  const k = (kind) => `${pool.pair}:${kind}`;
  const cooled = (kind) => !(cool[k(kind)] && t - cool[k(kind)] < RULES.COOLDOWN_S);
  const bdagFall = 1 - now.bdag / prev.bdag, tokFall = prev.token > 0 ? 1 - now.token / prev.token : 0;
  if (bdagFall >= RULES.LIQ_DROP && tokFall >= RULES.LIQ_DROP && cooled("liq")) {
    cool[k("liq")] = t;
    return { about: about(pool), kind: "rug", emoji: "🚨", title: `Liquidity pulled: ${sym(pool)}/BDAG`,
      lines: [`${pct(bdagFall)} of the pool removed in about a minute.`, `Pool now ${fmt(now.bdag * 2)} BDAG (was ${fmt(prev.bdag * 2)}).`],
      link: { label: "Pool on Reef", url: LINKS.token(pool.token) } };
  }
  const priceFall = prev.price > 0 ? 1 - now.price / prev.price : 0;
  if (priceFall >= RULES.PRICE_DROP && cooled("price")) {
    cool[k("price")] = t;
    return { about: about(pool), kind: "rug", emoji: "📉", title: `Price crash: ${sym(pool)} down ${pct(priceFall)}`,
      lines: [`${fmt(prev.price)} → ${fmt(now.price)} BDAG in about a minute.`, `Pool ${fmt(now.bdag * 2)} BDAG.`],
      link: { label: "Pool on Reef", url: LINKS.token(pool.token) } };
  }
  return null;
}

// ---------- big swaps (from a decoded Reef Swap log) ----------
// s: { bdagIn, bdagOut, tokIn, tokOut } in whole units; poolBdag: the pool's BDAG side before the swap.
export function bigSwap(pool, s, poolBdag, tx) {
  const buy = s.bdagIn > 0;
  const bdag = buy ? s.bdagIn : s.bdagOut, tok = buy ? s.tokOut : s.tokIn;
  const share = poolBdag > 0 ? bdag / poolBdag : 0;
  const big = bdag >= RULES.BIG_SWAP_BDAG || (bdag >= RULES.BIG_SWAP_MIN_BDAG && share >= RULES.BIG_SWAP_PCT);
  if (!big) return null;
  return { about: about(pool), kind: "swap", emoji: "🐋", title: `Big ${buy ? "buy" : "sell"}: ${fmt(tok)} ${sym(pool)}`,
    lines: [buy ? `${fmt(bdag)} BDAG in → ${fmt(tok)} ${sym(pool)} out` : `${fmt(tok)} ${sym(pool)} in → ${fmt(bdag)} BDAG out`,
      share > 0 ? `${pct(share)} of the pool's BDAG side.` : ""].filter(Boolean),
    link: { label: "Transaction", url: txLink(tx) } };
}

// ---------- launches, pools, offers, locks (from decoded logs) ----------
export const kitchenLaunch = (e, tx) => ({ kind: "launch", emoji: "🍳", title: `New Kitchen launch: ${plain(e.name)} (${plain(e.symbol, 20)})`,
  lines: [`Supply ${fmt(e.supply)}. Pool seeded with ${fmt(e.poolBDAG)} BDAG.`, `Creator ${short(e.creator)}.`],
  link: { label: "Trade on Reef", url: LINKS.swap(e.token) }, extra: { label: "Transaction", url: txLink(tx) } });

export const newPool = (e, tx) => ({ kind: "pool", emoji: "🆕", title: `NEW POOL: ${e.symbol.split("/").map((x) => plain(x, 20)).join("/")} / BDAG`,
  lines: [`Token ${short(e.token)}. The pool starts empty: Reef Sonar posts again when liquidity is added.`],
  link: { label: "Safety report", url: LINKS.token(e.token) }, extra: { label: "Trade on Reef", url: LINKS.swap(e.token) }, extra2: { label: "Explorer", url: txLink(tx) } });

// o: { id, makerGivesNative, bdag, tok, symbol, private }
export const offerCreated = (o) => ({ kind: "offer", emoji: "🤝", title: `New Handshake offer #${o.id}`,
  lines: [o.makerGivesNative ? `Selling ${fmt(o.bdag)} BDAG for ${fmt(o.tok)} ${plain(o.symbol, 20)}` : `Selling ${fmt(o.tok)} ${plain(o.symbol, 20)} for ${fmt(o.bdag)} BDAG`,
    o.private ? "Private: only one wallet can fill it." : ""].filter(Boolean),
  link: { label: "Open the offer", url: LINKS.offer(o.id) } });

export const offerFilled = (o, tx) => ({ kind: "offer", emoji: "✅", title: `Handshake offer #${o.id} filled`,
  lines: [o.symbol ? `${fmt(o.bdag)} BDAG ⇄ ${fmt(o.tok)} ${plain(o.symbol, 20)}` : ""].filter(Boolean),
  link: { label: "Transaction", url: txLink(tx) } });

// l: { id, label, pctOfLp, amount, unlockTime }
export const lockCreated = (l, tx) => ({ kind: "lock", emoji: "🔒", title: `New Reef Lock: ${l.label}`,
  lines: [l.pctOfLp != null ? `${pct(l.pctOfLp)} of the pool's LP locked until ${day(l.unlockTime)}.` : `${fmt(l.amount)} locked until ${day(l.unlockTime)}.`],
  link: { label: "Reef Lock", url: LINKS.lock }, extra: { label: "Transaction", url: txLink(tx) } });

export const unlockSoon = (l, t) => ({ kind: "lock", emoji: "⏳", title: `Reef Lock #${l.id} unlocks in ${hours(l.unlockTime - t)}`,
  lines: [`${l.label}${l.pctOfLp != null ? `: ${pct(l.pctOfLp)} of the pool's LP` : ""}, unlocking ${day(l.unlockTime, true)}.`],
  link: { label: "Reef Lock", url: LINKS.lock } });

export const lockWithdrawn = (l, tx) => ({ kind: "lock", emoji: "🔓", title: `Reef Lock #${l.id} withdrawn: ${l.label}`,
  lines: [l.pctOfLp != null ? `${pct(l.pctOfLp)} of the pool's LP is back with its owner and can be removed.` : `${fmt(l.amount)} returned to its owner.`],
  link: { label: "Transaction", url: txLink(tx) } });

// ---------- chain health ----------
// st: { top, topAt, stalled } is updated in place. Returns an alert or null.
export function health(st, height, t) {
  if (height != null && (!st.top || height > st.top)) {
    st.top = height; st.topAt = t;
    if (st.stalled) { st.stalled = false; return { kind: "chain", emoji: "🟢", title: "Chain 1404 is producing blocks again", lines: [`Latest block #${height.toLocaleString("en-US")}.`] }; }
    return null;
  }
  if (st.topAt != null && !st.stalled && t - st.topAt >= RULES.STALL_S) {
    st.stalled = true;
    return { kind: "chain", emoji: "⛓️", title: "Chain 1404 looks stalled",
      lines: [`No new block for ${Math.round((t - st.topAt) / 60)} minutes (last #${(st.top || 0).toLocaleString("en-US")}).`, "Trades and transfers may not go through until it recovers."] };
  }
  return null;
}

// ---------- rendering ----------
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const linksOf = (a) => [a.link, a.extra, a.extra2].filter(Boolean);
const btnIcon = (l) => (l.url.startsWith(LINKS.explorer) ? "🔍 " : /Safety/.test(l.label) ? "🛡️ " : "⚡ ");
// Inline buttons under the message: tidy, tappable, and they travel with a forward
// A second row opens the bot's private chat, already set up to follow this token.
export const telegramButtons = (a) => {
  const ls = linksOf(a), rows = ls.length ? [ls.map((l) => ({ text: btnIcon(l) + l.label, url: l.url }))] : [];
  if (a.about) rows.push([{ text: `🔔 My own alerts for ${a.about.symbol}`, url: `${BOT}?start=t_${a.about.token}` }]);
  return rows.length ? { inline_keyboard: rows } : null;
};
export function telegramText(a, withButtons) {
  const links = withButtons ? "" : linksOf(a).map((l) => `<a href="${esc(l.url)}">${esc(l.label)}</a>`).join(" · ");
  return [`${a.emoji} <b>${esc(a.title)}</b>`, ...a.lines.map(esc), links].filter(Boolean).join("\n");
}
export function discordEmbed(a) {
  const COLORS = { rug: 0xe0524a, swap: 0x3fa7d6, launch: 0xe8a33d, pool: 0x5cc28d, offer: 0x9aa7b8, lock: 0xd9b45a, chain: 0x8a8f98 };
  const links = linksOf(a).map((l) => `[${l.label}](${l.url})`).join(" · ");
  return { title: `${a.emoji} ${a.title}`.slice(0, 256), description: [...a.lines, links].filter(Boolean).join("\n").slice(0, 4000),
    color: COLORS[a.kind] || 0x8a8f98, ...(a.link ? { url: a.link.url } : {}) };
}

// ---------- small helpers ----------
export const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "?");
function day(unix, withTime) {
  const d = new Date(unix * 1000);
  return withTime ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : d.toISOString().slice(0, 10);
}
function hours(s) { const h = Math.max(1, Math.round(s / 3600)); return h >= 24 ? "1 day" : `${h} hour${h === 1 ? "" : "s"}`; }
