import * as C from "./checks.js";
// Reef Sonar: alerts for BlockDAG chain 1404 (community side), posted to Telegram and Discord.
// Every minute it reads the chain and posts: rug signals on Reef pools (price crash, liquidity pulled), new Reef pools
// and Kitchen launches, big swaps, Handshake offers made and filled, Reef Lock locks, unlock warnings and withdrawals,
// and chain stalls. Read-only: no keys, nothing signed or sent on-chain. State is one row in D1.
// People can also get their own alerts in a private chat with the bot (personal.js), and a project in its own group (groups.js).
//
// Secrets (npx wrangler secret put …):
//   TELEGRAM_BOT_TOKEN  from @BotFather (the same bot posts to the channel and answers in private chats)
//   TELEGRAM_CHAT_ID    the channel, e.g. @reefsonar (the bot must be an admin of it)
//   DISCORD_WEBHOOKS    one or more Discord webhook URLs, comma-separated (each server's admin makes one)
import * as A from "./alerts.js";
import * as H from "./history.js";
import * as P from "./personal.js";
import * as G from "./groups.js";
import * as S from "./swell.js";

const VERSION = "0.9.0";
const RPCS = ["https://rpc.community.bdag-us.org", "https://rpc.capedag.com", "https://rpc.bdagexplorer.com", "https://rpc.dvdmining.com", "https://rpc.escrowhubs.io"];
const API = "https://reefdex.fyi/api/v1";
const WBDAG = "0x62ba5c4f067989a7f6644488c875bea69bfa1fba";
const ROUTER = "0xbd6fba41ab84292163a599510a12d6bf8b7ccc76";
const FACTORY = "0x9603042044b6b1a1637c508f731ba01219142239";
const KITCHENS = ["0xf30f5e4f46acae803815b82cfec5cd8fc77ef394", "0x0e331686ee029efaffc3a5cfda0ee3c7006f8a98"];
const HANDSHAKE = "0xdf55ac60f6436cd06b221b4fd7252990efc5c040";
const LOCK = "0xd999d2e6efc1d30143e23c3cc736adedff95c2a1";
const T = {
  PairCreated: "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9",
  Swap: "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822",
  TokenServed: "0xff17228b7fc0a2d4e3c5db5c9a3e02116175958aa8574b161e386d21d3aa6a7e",
  OfferCreated: "0x78aafe8103d6a38623bcbbd50b0c559915c7ffe513d6ce81ef0d15ced8855ebd",
  OfferFilled: "0xd5f3552d5f96296cf317f1ff0718c8430d2e840d3f949d1605e153e8f583a958",
  Locked: "0x8304b8c1ad220f367b10eb7062c3c2e5d5568a59cad020b216ff3d168766af17",
  Withdrawn: "0xcf7d23a3cbe4e8b36ff82fd1b05b1b17373dc7804b4ebbd6e2356716ef202372",
};
const SEL = { getOffer: "0x4579268a", getLock: "0xd68f4dd1", locksForToken: "0x75b99371", token0: "0x0dfe1681", getReserves: "0x0902f1ac",
  totalSupply: "0x18160ddd", symbol: "0x95d89b41", decimals: "0x313ce567", name: "0x06fdde03", token1: "0xd21220a7",
  allPairsLength: "0x574f2ba3", allPairs: "0x1e3dd18b" };
const MAX_SPAN = 3000;        // blocks per eth_getLogs (about 25 minutes at 0.5 s a block)
const MAX_BEHIND = 6000;      // if further behind than this (Worker down), skip ahead rather than flood the channel
const MAX_PER_RUN = 25;       // never post more than this many alerts in one run
const MAX_CALLS = 46;         // Cloudflare's free plan allows 50 outside requests a run; messages over that wait a minute
const HOOK = "https://data.reefdex.fyi/telegram", HOOK_V = 3; // where Telegram delivers messages to the bot; raise V to send its settings again
// Reef's own contracts, for "went to Handshake" instead of an address, and so nobody follows one by mistake
const NAMES = { [ROUTER]: "Reef", [FACTORY]: "Reef", [WBDAG]: "wrapped BDAG", [HANDSHAKE]: "Handshake", [LOCK]: "Reef Lock", [KITCHENS[0]]: "the Kitchen", [KITCHENS[1]]: "the Kitchen" };
const BF_SPAN = 5000, BF_CHUNKS = 8; // backfill: 40,000 old blocks a minute, newest first, down to Reef's first block

// ---------- ABI words (no library: every value here is a fixed-size word or a simple string) ----------
export const words = (hex) => { const h = (hex || "0x").slice(2); const out = []; for (let i = 0; i + 64 <= h.length; i += 64) out.push(h.slice(i, i + 64)); return out; };
export const big = (w) => BigInt("0x" + (w || "0"));
export const addr = (w) => "0x" + w.slice(24).toLowerCase();
export const units = (v, dec) => Number(v) / 10 ** dec;
export function str(hex, i = 0) { // the i-th word of hex is an offset to a string
  const h = hex.slice(2), off = Number(big(h.slice(i * 64, i * 64 + 64))) * 2, len = Number(big(h.slice(off, off + 64))) * 2;
  const bytes = h.slice(off + 64, off + 64 + len); let s = "";
  try { s = new TextDecoder().decode(Uint8Array.from(bytes.match(/../g) || [], (b) => parseInt(b, 16))); } catch {}
  return s.replace(/[\u0000-\u001f]/g, "").trim();
}
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const addrWord = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

// ---------- RPC: the freshest public node first ----------
let used = 0; // outside requests made in this run
const net = (url, init) => { used++; return fetch(url, init); };
async function post(url, body, ms = 10000) {
  const r = await net(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  return r.json();
}
async function heights() {
  return Promise.all(RPCS.map(async (url) => { try { const j = await post(url, { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }, 4000); return { url, h: j.result ? Number(BigInt(j.result)) : null }; } catch { return { url, h: null }; } }));
}
let nodes = RPCS;
const small = new Set(); // nodes that only take small batches: learned from their own answer
// A busy node refuses some reads. That is not an answer (least of all "this contract has no such function"), so ask the next node.
const refused = (e) => !!e && (e.code === 429 || e.code === -32005 || e.code === -32029 || /rate limit|too many requests|request limit/i.test(e.message || ""));
async function rpc(calls, ms = 10000) {
  if (!calls.length) return [];
  let last;
  for (const url of nodes) {
    try {
      const out = [];
      for (let i = 0; i < calls.length;) {
        const part = calls.slice(i, i + (small.has(url) ? 20 : 50));
        const j = await post(url, part.map((c, id) => ({ jsonrpc: "2.0", id, ...c })), ms);
        if (!Array.isArray(j)) {
          if (part.length > 20 && /batch/i.test((j && j.error && j.error.message) || "")) { small.add(url); continue; }
          throw new Error("bad batch reply");
        }
        if (j.some((x) => x && refused(x.error))) throw new Error("busy, some reads refused");
        const res = Array(part.length).fill(null); for (const x of j) res[x.id] = x.error ? null : x.result; out.push(...res);
        i += part.length;
      }
      return out;
    } catch (e) { last = e; }
  }
  throw new Error("no 1404 node answered: " + (last && last.message));
}
const tg = (token, method, body) => net(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
const call = (to, data) => ({ method: "eth_call", params: [{ to, data }, "latest"] });
const logs = (filter) => ({ method: "eth_getLogs", params: [filter] });

// ---------- state: one JSON row in D1 ----------
async function load(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL)").run();
  const r = await env.DB.prepare("SELECT v FROM state WHERE k = 'main'").first();
  return r ? JSON.parse(r.v) : {};
}
const saveKey = (env, k, v) => env.DB.prepare("INSERT INTO state (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, JSON.stringify(v)).run();
const loadKey = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM state WHERE k = ?1").bind(k).first(); return r ? JSON.parse(r.v) : null; };
const save = (env, st) => env.DB.prepare("INSERT INTO state (k, v) VALUES ('main', ?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(st)).run();

// The pool list read straight from Reef's factory (fallback when Reef's API is down): same fields as the API,
// except the LP lock share, which is left unknown. Pair index 1 is the test pair the site hides.
async function chainPairs() {
  const [n] = await rpc([call(FACTORY, SEL.allPairsLength)]);
  const count = Number(big(words(n)[0] || "0"));
  if (!count) return [];
  const idx = [...Array(count).keys()].filter((i) => i !== 1);
  const pairsHex = await rpc(idx.map((i) => call(FACTORY, SEL.allPairs + word(i))));
  const pairs = pairsHex.map((h) => (h ? addr(words(h)[0]) : null)).filter(Boolean);
  const t = await rpc(pairs.flatMap((p) => [call(p, SEL.token0), call(p, SEL.token1), call(p, SEL.getReserves)]));
  const rows = [];
  pairs.forEach((pair, i) => {
    const t0 = t[i * 3] && addr(words(t[i * 3])[0]), t1 = t[i * 3 + 1] && addr(words(t[i * 3 + 1])[0]), rs = words(t[i * 3 + 2]);
    if (!t0 || !t1 || rs.length < 2 || (t0 !== WBDAG && t1 !== WBDAG)) return;
    const bdagIs0 = t0 === WBDAG;
    rows.push({ pair, token: bdagIs0 ? t1 : t0, bdagIs0, r0: big(rs[0]), r1: big(rs[1]) });
  });
  const info = await rpc(rows.flatMap((r) => [call(r.token, SEL.symbol), call(r.token, SEL.name), call(r.token, SEL.decimals), call(r.token, SEL.totalSupply)]));
  return rows.map((r, i) => {
    const dec = info[i * 4 + 2] ? Number(big(words(info[i * 4 + 2])[0])) : 18;
    const bdag = units(r.bdagIs0 ? r.r0 : r.r1, 18), tok = units(r.bdagIs0 ? r.r1 : r.r0, dec);
    const price = tok > 0 ? bdag / tok : 0, supply = info[i * 4 + 3] ? units(big(words(info[i * 4 + 3])[0]), dec) : 0;
    let symbol = "?", name = "";
    try { symbol = info[i * 4] ? str(info[i * 4]) || "?" : "?"; } catch (_) {}
    try { name = info[i * 4 + 1] ? str(info[i * 4 + 1]) : ""; } catch (_) {}
    return { pair: r.pair, token: r.token, symbol, name, decimals: dec, liquidityBDAG: bdag * 2, priceBDAG: price, fdvBDAG: price * supply, lpLockedOrBurnedPct: null };
  });
}

// ---------- the minute ----------
export async function run(env, now = Math.floor(Date.now() / 1000)) {
  used = 0;
  const st = await load(env);
  st.health = st.health || {}; st.pools = st.pools || {}; st.cool = st.cool || {}; st.locks = st.locks || {}; st.tokens = st.tokens || {};
  // Pool warnings for the Terminal: the highest BDAG side seen for each pool, and rug alarms raised. Seeded with
  // MBSTAC's pool, drained on 9 Dec 2026 before this tracking existed (Reef Sonar posted "Price crash: MBSTAC").
  st.peaks = st.peaks || {}; st.rugs = st.rugs || { "0x9510b3507ef693e5abda2a3a9482987f6cb50366": { at: 1796858732, what: "price crash" } };
  st.told = st.told || {}; // token: [price, when] in the last message about its price, for personal alerts
  const out = [], errors = [];
  let trades = [], span = null, people = []; // this minute's swaps, the blocks they came from, and the personal messages
  const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(name + ": " + (e && e.message || e)); } };

  // 1. chain health and the freshest nodes
  const hs = await heights();
  const top = Math.max(...hs.map((x) => x.h ?? -1));
  if (top >= 0) nodes = hs.filter((x) => x.h !== null && x.h >= top - 20).sort((a, b) => b.h - a.h).map((x) => x.url);
  const ha = A.health(st.health, top >= 0 ? top : null, now); if (ha) out.push(ha);

  if (top >= 0) {
    // 2. the pool list (Reef's API, refreshed every 10 minutes), with which side is BDAG
    await step("pools", async () => {
      if (st.pairs && now - (st.pairsAt || 0) < 120) return; // Reef's API caches for 2 minutes
      // Reef's API first; if it fails or comes back empty (it reads the chain too, and can fail while nodes are
      // being upgraded), read the pool list straight from the factory. Never replace a good list with an empty one.
      let list = [];
      try {
        const r = await net(API + "/pairs", { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
        if (r.ok) list = (await r.json()).pairs || [];
      } catch (_) {}
      if (!list.length) {
        list = await chainPairs().catch((e) => { errors.push("pools: chain fallback failed: " + (e.message || e)); return []; });
        if (list.length) errors.push("pools: Reef API gave no pools, read them from the chain");
      }
      if (!list.length) { if (!st.pairs || !st.pairs.length) throw new Error("no pool list from Reef's API or the chain"); return; }
      const t0 = await rpc(list.map((p) => call(p.pair, SEL.token0)));
      const known = st.pairs ? new Set(st.pairs.map((p) => p.pair)) : null;
      st.pairs = list.map((p, i) => ({ pair: p.pair.toLowerCase(), token: p.token.toLowerCase(), symbol: p.symbol || "?", name: String(p.name || "").slice(0, 40), decimals: p.decimals ?? 18,
        bdagIs0: t0[i] ? addr(words(t0[i])[0]) === WBDAG : p.token.toLowerCase() > WBDAG,
        liquidityBDAG: Number(p.liquidityBDAG) || 0, fdvBDAG: Number(p.fdvBDAG) || 0, priceBDAG: Number(p.priceBDAG) || 0, lpLockedOrBurnedPct: p.lpLockedOrBurnedPct ?? null }));
      for (const p of st.pairs) st.tokens[p.token] = { symbol: p.symbol, decimals: p.decimals };
      // A pool that appears after the first run starts as empty, so the reserves step can post "pool funded"
      // even when the first liquidity landed before we first read it.
      if (known) for (const p of st.pairs) if (!known.has(p.pair) && !st.pools[p.pair]) st.pools[p.pair] = { bdag: 0, token: 0, price: 0 };
      st.pairsAt = now;
    });
    const pairs = st.pairs || [], byPair = Object.fromEntries(pairs.map((p) => [p.pair, p]));
    const before = { ...st.pools };

    // 3. reserves: liquidity pulled, price crash
    await step("reserves", async () => {
      const rs = await rpc(pairs.map((p) => call(p.pair, SEL.getReserves)));
      pairs.forEach((p, i) => {
        const w = words(rs[i]); if (w.length < 2) return;
        const r0 = big(w[0]), r1 = big(w[1]);
        const bdag = units(p.bdagIs0 ? r0 : r1, 18), token = units(p.bdagIs0 ? r1 : r0, p.decimals);
        const now_ = { bdag, token, price: token > 0 ? bdag / token : 0 };
        const f = A.poolFunded(p, st.pools[p.pair], now_); if (f) out.push(f);
        const a = A.poolAlarm(p, st.pools[p.pair], now_, st.cool, now);
        if (a) { out.push(a); st.rugs[p.pair] = { at: now, what: a.title.startsWith("Liquidity") ? "liquidity pulled" : "price crash" }; }
        st.pools[p.pair] = now_;
        st.peaks[p.pair] = Math.max(st.peaks[p.pair] || 0, bdag);
      });
    });

    // 4. events since the last run
    await step("events", async () => {
      if (!st.lastBlock) { st.lastBlock = top; return; } // first run: start from now, nothing old
      let from = st.lastBlock + 1;
      if (top - from > MAX_BEHIND) { errors.push(`skipped ${top - MAX_BEHIND - from} blocks after a gap`); from = top - MAX_BEHIND; }
      const found = [];
      for (let a = from; a <= top; a += MAX_SPAN) {
        const b = Math.min(top, a + MAX_SPAN - 1), range = { fromBlock: "0x" + a.toString(16), toBlock: "0x" + b.toString(16) };
        const [mine, swaps] = await rpc([logs({ ...range, address: [FACTORY, ...KITCHENS, HANDSHAKE, LOCK] }),
          ...(pairs.length ? [logs({ ...range, address: pairs.map((p) => p.pair), topics: [[T.Swap, H.SYNC]] })] : [])]);
        if (!mine || (pairs.length && !swaps)) throw new Error("eth_getLogs failed for blocks " + a + "-" + b);
        found.push(...mine, ...(swaps || []));
      }
      found.sort((x, y) => parseInt(x.blockNumber, 16) - parseInt(y.blockNumber, 16) || parseInt(x.logIndex, 16) - parseInt(y.logIndex, 16));
      out.push(...await eventsToAlerts(found, byPair, before, st, now));
      if (!st.bf) st.bf = { to: st.lastBlock, done: false }; // history before this point comes from the backfill
      await H.ensureSchema(env.DB);
      trades = await H.stamp(H.decodeSwaps(found, byPair), rpc);
      await H.store(env.DB, trades);
      await H.storePools(env.DB, found.filter((l) => l.topics[0] === T.PairCreated && (l.address || "").toLowerCase() === FACTORY), rpc);
      st.lastBlock = top; span = [from, top];
    });

    // 5. history: walk old blocks backwards to Reef's first block (a few hours after the first deploy, then done)
    await step("backfill", async () => {
      if (!st.bf || st.bf.done || !pairs.length) return;
      await H.ensureSchema(env.DB);
      const ranges = [];
      for (let k = 0, to = st.bf.to; k < BF_CHUNKS && to >= H.START_BLOCK; k++) { const from = Math.max(H.START_BLOCK, to - BF_SPAN + 1); ranges.push([from, to]); to = from - 1; }
      if (!ranges.length) { st.bf.done = true; return; }
      const res = await rpc(ranges.map(([a, b]) => logs({ fromBlock: "0x" + a.toString(16), toBlock: "0x" + b.toString(16),
        address: [...pairs.map((p) => p.pair), FACTORY], topics: [[T.Swap, H.SYNC, T.PairCreated]] })), 25000);
      const got = [];
      for (let k = 0; k < ranges.length; k++) { if (!res[k]) break; got.push(...res[k]); st.bf.to = ranges[k][0] - 1; } // stop at the first failed range; retry next minute
      await H.store(env.DB, await H.stamp(H.decodeSwaps(got, byPair), rpc));
      await H.storePools(env.DB, got.filter((l) => l.topics[0] === T.PairCreated), rpc);
      if (st.bf.to < H.START_BLOCK) st.bf.done = true;
    });

    // 6. terminal stats for reefdex.fyi/terminal, worked out once a minute
    await step("terminal", async () => {
      await H.ensureSchema(env.DB);
      const t = await H.terminal(env.DB, pairs, st.pools, now);
      for (const r of t.pools) r.warning = A.poolWarning(st.rugs[r.pair], st.peaks[r.pair], st.pools[r.pair], now);
      await saveKey(env, "terminal", { ...t, block: st.lastBlock || null }); // block: the latest block indexed
    });

    // 7. the scoreboard, every five minutes: it counts every swap there has been, so it's done here once instead of on
    // every visit to Reef's home page
    await step("scoreboard", async () => {
      if (now - (st.boardAt || 0) < 290) return;
      await H.ensureSchema(env.DB);
      await saveKey(env, "scoreboard", await H.scoreboard(env.DB, now, BOARD_DAYS));
      st.boardAt = now;
    });

    // 8. Live contract checks, hourly: the fuzz-tested rules, read from the real chain (see checks.js)
    await step("live checks", async () => {
      if (now - ((st.checks && st.checks.at) || 0) < 3600 || !pairs.length) return;
      const bal = (tok, who) => call(tok, "0x70a08231" + who.slice(2).padStart(64, "0"));
      const base = [call(WBDAG, SEL.totalSupply), { method: "eth_getBalance", params: [WBDAG, "latest"] },
        { method: "eth_getBalance", params: [ROUTER, "latest"] }, bal(WBDAG, ROUTER)];
      const per = pairs.flatMap((p) => [call(p.pair, SEL.getReserves), bal(WBDAG, p.pair), bal(p.token, p.pair)]);
      const r = await rpc(base.concat(per));
      if (r.slice(0, 4).some((x) => !x)) throw new Error("a check read failed");
      const n = (h) => big(words(h)[0] || "0");
      const pools = [];
      pairs.forEach((p, i) => {
        const [rs, bw, bt] = r.slice(4 + i * 3, 7 + i * 3);
        if (!rs || !bw || !bt) return;
        const w = words(rs), rBdag = big(p.bdagIs0 ? w[0] : w[1]), rTok = big(p.bdagIs0 ? w[1] : w[0]);
        pools.push({ pair: p.pair, symbol: p.symbol, r0: rBdag, r1: rTok, b0: n(bw), b1: n(bt) });
      });
      const res = C.evaluate({ wbdagSupply: n(r[0]), wbdagBacking: BigInt(r[1]), routerBdag: BigInt(r[2]), routerWbdag: n(r[3]), pools });
      st.checks = { at: now, ok: res.ok, pools: res.pools, fails: res.fails };
      if (!res.ok) errors.push("live checks: " + res.fails.join("; "));
    });

    // 9. Reef Lock: refresh the list hourly, then warn a day before each unlock
    await step("locks", async () => {
      if (now - (st.locksAt || 0) >= 3600) { await refreshLocks(st, pairs, now); st.locksAt = now; }
      for (const [id, l] of Object.entries(st.locks)) {
        if (l.unlockTime <= now) { delete st.locks[id]; continue; }
        if (!l.warned && l.unlockTime - now <= A.RULES.UNLOCK_WARN_S) { l.warned = true; out.push({ ...A.unlockSoon({ id, ...l }, now), ...lockAbout(l, byPair), soon: true }); }
      }
    });

    // 10. Big Swell (11 Jan to 8 Feb 2027): cards and the shared pot, see swell.js. It does nothing outside those dates.
    await step("big swell", async () => {
      st.swell = st.swell || {};
      const r = await S.minute(env.DB, rpc, { sw: st.swell, pairs, byPair, factory: FACTORY, top, now });
      if (r) await saveKey(env, "swell", r);
    });

    // 11. personal alerts: what happened this minute, for the people who follow it in a private chat with the bot
    await step("personal", async () => { if (env.TELEGRAM_BOT_TOKEN) people = await P.minute(env.DB, rpc, { st, alerts: out, trades, span, before, pairs, byPair, names: NAMES, wbdag: WBDAG, now, errors }); });
  }

  // 12. post (and say hello to any new destination)
  const dests = destinations(env), sig = dests.map((d) => d.key).join("|");
  if (sig && sig !== st.dests) {
    out.unshift({ kind: "chain", emoji: "🔊", title: "Reef Sonar is now posting here", lines: ["Alerts for BlockDAG chain 1404: rug signals on Reef pools, new pools and Kitchen launches, big swaps, Handshake offers, Reef Lock and chain health.", "Read-only: Reef Sonar never asks you to sign anything."] });
    st.dests = sig;
  }
  const loud = out.filter((a) => !a.quiet), posted = await deliver(dests, loud.slice(0, MAX_PER_RUN), errors);
  await step("telegram setup", () => setUpBot(env, st));
  await step("personal messages", () => sendPersonal(env, st, people, now));
  st.lastRun = { at: now, alerts: loud.length, posted, errors };
  await save(env, st);
  return st.lastRun;
}

const NOBODY = /^0x0{40}$/;
// Which token an alert is about, when that token has a pool on Reef: people can follow it.
const aboutToken = (token, byPair) => { const p = token && Object.values(byPair).find((x) => x.token === token); return p ? { about: { token, symbol: A.plain(p.symbol, 20) } } : {}; };
const lockAbout = (l, byPair) => ({ ...aboutToken(l.token, byPair), owner: l.owner }); // the pool's token (LP), or the locked token itself
async function eventsToAlerts(found, byPair, before, st, now) {
  const out = [], served = new Set();
  const meta = async (token) => {
    token = token.toLowerCase();
    if (st.tokens[token]) return st.tokens[token];
    const [s, d] = await rpc([call(token, SEL.symbol), call(token, SEL.decimals)]);
    let symbol = "?"; try { symbol = s && s.length > 130 ? str(s) || "?" : "?"; } catch {}
    const m = { symbol: symbol.slice(0, 20), decimals: d ? Number(big(words(d)[0])) : 18 };
    st.tokens[token] = m; return m;
  };
  const lockLabel = async (token, amount) => {
    const p = byPair[token.toLowerCase()];
    if (p) { const [ts] = await rpc([call(p.pair, SEL.totalSupply)]); const sup = ts ? big(words(ts)[0]) : 0n; return { token: p.token, label: `${A.plain(p.symbol, 20)}/BDAG LP`, pctOfLp: sup > 0n ? Number((amount * 100000n) / sup) / 100000 : null, amount: units(amount, 18) }; }
    const m = await meta(token); return { token: token.toLowerCase(), label: A.plain(m.symbol, 20), pctOfLp: null, amount: units(amount, m.decimals) };
  };
  for (const l of found) {
    const t0 = l.topics[0], at = (l.address || "").toLowerCase(), w = words(l.data), tx = l.transactionHash;
    try {
      if (t0 === T.TokenServed && KITCHENS.includes(at)) {
        const token = addr(l.topics[1].slice(2)), creator = addr(l.topics[2].slice(2)), pair = addr(l.topics[3].slice(2));
        served.add(pair);
        out.push(A.kitchenLaunch({ token, creator, name: str(l.data, 0).slice(0, 40), symbol: str(l.data, 1).slice(0, 20), supply: units(big(w[2]), 18), poolBDAG: units(big(w[4]), 18) }, tx));
      } else if (t0 === T.PairCreated && at === FACTORY) {
        const a = addr(l.topics[1].slice(2)), b = addr(l.topics[2].slice(2)), pair = addr(w[0]);
        if (served.has(pair)) continue;
        const token = a === WBDAG ? b : a, m = await meta(token);
        out.push(A.newPool({ token, symbol: a === WBDAG || b === WBDAG ? m.symbol : `${m.symbol}/${(await meta(b)).symbol}` }, tx));
        st.pairsAt = 0; // pick the new pool up on the next run
      } else if (t0 === T.Swap && byPair[at]) {
        const p = byPair[at], [a0, a1, o0, o1] = w.slice(0, 4).map(big);
        const [bIn, bOut, tIn, tOut] = p.bdagIs0 ? [a0, o0, a1, o1] : [a1, o1, a0, o0];
        const a = A.bigSwap(p, { bdagIn: units(bIn, 18), bdagOut: units(bOut, 18), tokIn: units(tIn, p.decimals), tokOut: units(tOut, p.decimals) }, (before[at] || {}).bdag || 0, tx);
        if (a) out.push(a);
      } else if (t0 === T.OfferCreated && at === HANDSHAKE) {
        const id = Number(big(l.topics[1].slice(2))), taker = addr(l.topics[3].slice(2)), token = addr(w[0]), m = await meta(token);
        const o = { id, makerGivesNative: big(w[3]) === 1n, bdag: units(big(w[1]), 18), tok: units(big(w[2]), m.decimals), symbol: m.symbol, private: !NOBODY.test(taker), maker: addr(l.topics[2].slice(2)), taker: NOBODY.test(taker) ? null : taker, endsAt: Number(big(w[4])), feeBps: Number(big(w[5])) };
        // An offer for one wallet (a counter-offer on Handshake is one) is told to that wallet, not to the channel or the token's followers.
        out.push({ ...A.offerCreated(o), ...aboutToken(token, byPair), offer: o, tx, ...(o.private ? { quiet: true } : {}) });
      } else if (t0 === T.OfferFilled && at === HANDSHAKE) {
        const id = Number(big(l.topics[1].slice(2)));
        const [g] = await rpc([call(HANDSHAKE, SEL.getOffer + word(id))]); const ow = words(g);
        const m = ow.length >= 6 ? await meta(addr(ow[2])) : null;
        const o = { id, bdag: m ? units(big(ow[3]), 18) : 0, tok: m ? units(big(ow[4]), m.decimals) : 0, symbol: m && m.symbol, ...(m ? { maker: addr(ow[0]), taker: addr(l.topics[2].slice(2)), makerGivesNative: big(ow[5]) === 1n } : {}) };
        out.push({ ...A.offerFilled(o, tx), ...(m ? { ...aboutToken(addr(ow[2]), byPair), offer: o, filled: true, tx } : {}) });
      } else if (t0 === T.Locked && at === LOCK) {
        const id = Number(big(l.topics[1].slice(2))), token = addr(l.topics[2].slice(2)), amount = big(w[0]), unlockTime = Number(big(w[1]));
        const lab = { ...await lockLabel(token, amount), owner: addr(l.topics[3].slice(2)) };
        st.locks[id] = { ...lab, unlockTime, warned: unlockTime - now <= A.RULES.UNLOCK_WARN_S };
        out.push({ ...A.lockCreated({ id, ...lab, unlockTime }, tx), ...lockAbout(lab, byPair) });
      } else if (t0 === T.Withdrawn && at === LOCK) {
        const id = Number(big(l.topics[1].slice(2)));
        const [g] = await rpc([call(LOCK, SEL.getLock + word(id))]); const gw = words(g);
        const lab = gw.length >= 3 ? await lockLabel(addr(gw[0]), big(gw[2])) : { label: "lock #" + id, pctOfLp: null, amount: units(big(w[0]), 18) };
        delete st.locks[id];
        out.push({ ...A.lockWithdrawn({ id, ...lab }, tx), ...lockAbout(lab, byPair) });
      }
    } catch (e) { /* one odd log never stops the rest */ }
  }
  return out;
}

async function refreshLocks(st, pairs, now) {
  const lists = await rpc(pairs.map((p) => call(LOCK, SEL.locksForToken + addrWord(p.pair))));
  const ids = [];
  pairs.forEach((p, i) => { const w = words(lists[i]); const n = w.length >= 2 ? Number(big(w[1])) : 0; for (let k = 0; k < n && k < 200; k++) ids.push([p, Number(big(w[2 + k]))]); });
  const [locks, sups] = await Promise.all([rpc(ids.map(([, id]) => call(LOCK, SEL.getLock + word(id)))), rpc(pairs.map((p) => call(p.pair, SEL.totalSupply)))]);
  const supply = Object.fromEntries(pairs.map((p, i) => [p.pair, sups[i] ? big(words(sups[i])[0]) : 0n]));
  const fresh = {};
  ids.forEach(([p, id], i) => {
    const w = words(locks[i]); if (w.length < 6) return;
    const amount = big(w[2]), unlockTime = Number(big(w[4])), withdrawn = big(w[5]) === 1n;
    if (withdrawn || unlockTime <= now) return;
    const sup = supply[p.pair];
    fresh[id] = { token: p.token, owner: addr(w[1]), label: `${A.plain(p.symbol, 20)}/BDAG LP`, pctOfLp: sup > 0n ? Number((amount * 100000n) / sup) / 100000 : null, amount: units(amount, 18), unlockTime,
      warned: st.locks[id] ? !!st.locks[id].warned : unlockTime - now <= A.RULES.UNLOCK_WARN_S && !!st.locksAt };
  });
  st.locks = fresh;
}

// ---------- delivery ----------
function destinations(env) {
  const d = [];
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) d.push({ type: "telegram", key: "tg:" + env.TELEGRAM_CHAT_ID, token: env.TELEGRAM_BOT_TOKEN, chat: env.TELEGRAM_CHAT_ID });
  for (const u of String(env.DISCORD_WEBHOOKS || "").split(",").map((s) => s.trim()).filter(Boolean)) d.push({ type: "discord", key: "dc:" + u.split("/").slice(-2, -1)[0], url: u });
  return d;
}
async function deliver(dests, alerts, errors) {
  if (!alerts.length || !dests.length) return 0;
  let posted = 0;
  for (const d of dests) {
    try {
      if (d.type === "telegram") {
        // Telegram allows about 20 messages a minute in a channel: one message per alert, joined up when there are many
        const few = alerts.length <= 8; // one message each, with buttons; a big batch is joined up with plain links
        const texts = alerts.map((a) => A.telegramText(a, few));
        const msgs = few ? texts.map((text, i) => ({ text, markup: A.telegramButtons(alerts[i]) })) : [texts.join("\n\n")].flatMap((t) => t.match(/[\s\S]{1,3900}(\n\n|$)/g) || [t]).map((text) => ({ text }));
        for (const { text, markup } of msgs) {
          const r = await tg(d.token, "sendMessage", { chat_id: d.chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
          if (!r.ok) throw new Error("Telegram " + r.status + " " + (await r.text()).slice(0, 120));
        }
      } else {
        for (let i = 0; i < alerts.length; i += 10) {
          const r = await net(d.url + "?wait=true", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ username: "Reef Sonar", embeds: alerts.slice(i, i + 10).map(A.discordEmbed), allowed_mentions: { parse: [] } }) });
          if (!r.ok) throw new Error("Discord " + r.status);
        }
      }
      posted++;
    } catch (e) { errors.push(d.type + ": " + e.message); } // never put a webhook URL or bot token in the error
  }
  return posted;
}

// ---------- personal alerts: the bot's private chats (who follows what, and the words, are in personal.js) ----------
// Tells Telegram where to deliver what people send the bot, with a secret only Telegram and this Worker know. Done once.
async function setUpBot(env, st) {
  if (!env.TELEGRAM_BOT_TOKEN || st.hook === HOOK_V) return;
  let kept = await loadKey(env, "hook");
  if (!kept) { kept = { secret: [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("") }; await saveKey(env, "hook", kept); }
  const r = await tg(env.TELEGRAM_BOT_TOKEN, "setWebhook", { url: HOOK, secret_token: kept.secret, allowed_updates: ["message", "callback_query", "my_chat_member"], max_connections: 10 });
  if (!r.ok) throw new Error("setWebhook " + r.status);
  st.hook = HOOK_V;
  for (const [method, body] of P.PROFILE) await tg(env.TELEGRAM_BOT_TOKEN, method, body).catch(() => {}); // the menu and the bot's own description
  await wearChannelPicture(env).catch((e) => console.log("picture", e && e.message));
}
// The bot wears the channel's picture, so people see it's the same Reef Sonar. Telegram only takes a new upload, so the
// picture is read from the channel and sent back. Without one, the bot keeps what it has.
async function wearChannelPicture(env) {
  const token = env.TELEGRAM_BOT_TOKEN, get = async (method, body) => (await (await tg(token, method, body)).json()).result || {};
  const photo = env.TELEGRAM_CHAT_ID && (await get("getChat", { chat_id: env.TELEGRAM_CHAT_ID })).photo; if (!photo) return;
  const file = await get("getFile", { file_id: photo.big_file_id }); if (!file.file_path) return;
  const pic = await net(`https://api.telegram.org/file/bot${token}/${file.file_path}`); if (!pic.ok) return;
  const form = new FormData();
  form.set("photo", JSON.stringify({ type: "static", photo: "attach://pic" }));
  form.set("pic", new Blob([await pic.arrayBuffer()], { type: "image/jpeg" }), "reef-sonar.jpg");
  const r = await net(`https://api.telegram.org/bot${token}/setMyProfilePhoto`, { method: "POST", body: form });
  if (!r.ok) console.log("picture", r.status);
}

// What people send the bot: one Telegram update a request.
async function telegram(req, env) {
  const hook = await loadKey(env, "hook").catch(() => null);
  if (!env.TELEGRAM_BOT_TOKEN || !hook || req.headers.get("x-telegram-bot-api-secret-token") !== hook.secret) return new Response("Not found", { status: 404 });
  let update = {};
  const admin = async (chat, user) => ["creator", "administrator"].includes(((await (await tg(env.TELEGRAM_BOT_TOKEN, "getChatMember", { chat_id: chat, user_id: user })).json()).result || {}).status);
  try {
    update = await req.json();
    const pools = ((await loadKey(env, "terminal")) || {}).pools || [];
    for (const { method, ...body } of await P.answer(update, { db: env.DB, pools, own: NAMES, now: Math.floor(Date.now() / 1000), admin })) await tg(env.TELEGRAM_BOT_TOKEN, method, body);
  } catch (e) {
    console.log("telegram", e && e.message);
    const m = update.message; // say so, rather than leave them waiting
    if (m && m.chat && m.chat.type === "private") await tg(env.TELEGRAM_BOT_TOKEN, "sendMessage", { chat_id: m.chat.id, text: "Something went wrong on my side. Please try again in a minute." }).catch(() => {});
  }
  return new Response("ok"); // always: anything else makes Telegram send the same update again
}

// Sends the minute's personal messages. What doesn't fit in this run's outside requests waits in the outbox, an hour at most.
async function sendPersonal(env, st, msgs, now) {
  if (!msgs.length && !st.queued) return;
  const db = env.DB, room = Math.max(0, MAX_CALLS - used), later = [], sent = [], gone = new Set();
  const old = st.queued && room ? (await db.prepare("SELECT id, chat, body FROM outbox WHERE at > ?1 ORDER BY id LIMIT ?2").bind(now - 3600, room).all()).results : [];
  const all = [...old.map((r) => ({ id: r.id, chat: r.chat, body: JSON.parse(r.body) })), ...msgs];
  later.push(...all.slice(room));
  for (const some of P.chunk(all.slice(0, room), 5)) await Promise.all(some.map(async (m) => {
    let status = await tg(env.TELEGRAM_BOT_TOKEN, "sendMessage", m.body).then((r) => r.status, () => 0);
    if (status === 400 && m.body.message_thread_id) { // the topic is gone: post in the group itself from now on
      const { message_thread_id, ...body } = m.body; await G.dropThread(db, m.chat); status = await tg(env.TELEGRAM_BOT_TOKEN, "sendMessage", body).then((r) => r.status, () => 0);
    }
    if (status === 403) gone.add(m.chat);                                      // they blocked the bot
    if (!status || status === 429 || status >= 500) { if (!m.id) later.push(m); } // again next minute
    else if (m.id) sent.push(m.id);
  }));
  for (const some of P.chunk(later.filter((m) => !m.id), 50)) await db.batch(some.map((m) => db.prepare("INSERT INTO outbox (chat, body, at) VALUES (?1, ?2, ?3)").bind(m.chat, JSON.stringify(m.body), now)));
  if (sent.length) await db.prepare(`DELETE FROM outbox WHERE id IN (${sent.map((_, i) => "?" + (i + 1)).join(",")})`).bind(...sent).run();
  for (const chat of gone) await P.forget(db, chat);
  if (st.queued || later.length) {
    await db.prepare("DELETE FROM outbox WHERE at <= ?1").bind(now - 3600).run();
    st.queued = (await db.prepare("SELECT COUNT(*) AS n FROM outbox").first()).n;
  }
}

// Chain-wide counts from the BlockDAG explorer, with how far behind the chain it is. When it's well behind, its
// counts aren't today's, so the scoreboard shows them as "catching up" rather than as current.
const EXPLORER = "https://explorer.east.bdag-us.org";
export async function chainWide(chainBlock, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(EXPLORER + "/api/v2/stats", { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return { source: EXPLORER, available: false };
    const j = await r.json(), indexed = Number(j.total_blocks) || null;
    const behind = chainBlock && indexed ? Math.max(0, chainBlock - indexed) : null;
    return { source: EXPLORER, available: true, indexedBlock: indexed, chainBlock, behindBlocks: behind,
      inSync: behind !== null && behind <= H.SYNC_SLACK,
      totalTransactions: Number(j.total_transactions) || null, totalAddresses: Number(j.total_addresses) || null,
      avgBlockTimeMs: Number(j.average_block_time) || null };
  } catch (_) { return { source: EXPLORER, available: false }; }
}

const BOARD_DAYS = 30, BOARD_STALE = 1800; // days kept ready, and how old (seconds) they may be before a visitor's request counts again
export async function board(env, now, days) {
  const n = Math.max(7, Math.min(90, days || BOARD_DAYS));
  const kept = n <= BOARD_DAYS ? await loadKey(env, "scoreboard").catch(() => null) : null;
  if (!kept || now - kept.updated > BOARD_STALE) return H.scoreboard(env.DB, now, n);
  return { ...kept, days: n, reef: { ...kept.reef, daily: kept.reef.daily.slice(-n) } };
}

// Every answer is the same for everyone, so it's kept at Cloudflare for as long as its own cache-control says, and a busy
// day doesn't read the database once per visitor. Only the settings each address understands count, rounded to a few sizes:
// otherwise made-up settings would each be a new question for the database.
const SETTINGS = { "/api/terminal": [], "/api/candles": ["pair", "tf", "limit"], "/api/trades": ["pair", "limit"], "/api/early": ["pair", "blocks"], "/api/race": ["limit"], "/api/scoreboard": ["days"], "/api/swell": [] };
const SIZES = { "/api/candles": [168, 300, 1000], "/api/trades": [8, 25, 50, 200], "/api/early": [10, 100], "/api/race": [30, 40, 100], "/api/scoreboard": [7, 30, 90] };
const sizeFor = (path, v) => { const all = SIZES[path], n = Number(v); return !(n > 0) ? null : all.find((x) => x >= n) ?? all[all.length - 1]; };
// Asked for fewer than the size that's kept: give exactly what was asked for.
export function trim(path, j, n, now) {
  if (path === "/api/trades" && j.trades) return { ...j, trades: j.trades.slice(0, Math.max(1, n)) };
  if (path === "/api/race" && j.week) return { ...j, week: { ...j.week, rows: j.week.rows.slice(0, n) }, lastWeek: { ...j.lastWeek, rows: j.lastWeek.rows.slice(0, n) } };
  if (path === "/api/scoreboard" && j.reef) { const d = Math.max(7, n); return { ...j, days: d, reef: { ...j.reef, daily: j.reef.daily.slice(-d) } }; }
  if (path === "/api/candles" && j.candles) { const step = H.TF[j.tf], from = Math.floor((now - step * Math.max(10, n)) / step) * step; return { ...j, candles: j.candles.filter((c) => c.t >= from) }; }
  return j;
}
export function question(u) {
  const url = new URL(u), keep = SETTINGS[url.pathname], out = new URL(url.pathname, "https://data.reefdex.fyi");
  if (!keep) return null;
  for (const k of keep) {
    const v = (url.searchParams.get(k) || "").toLowerCase().slice(0, 60); if (!v) continue;
    const sized = ["limit", "blocks", "days"].includes(k) ? sizeFor(url.pathname, v) : v;
    if (sized) out.searchParams.set(k, sized);
  }
  return out;
}

export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(run(env).then((r) => console.log("run", JSON.stringify(r)))); },
  async fetch(req, env, ctx) {
    if (req.method === "POST" && new URL(req.url).pathname === "/telegram") return telegram(req, env);
    const ask = req.method === "GET" ? question(req.url) : null, store = ask && typeof caches !== "undefined" ? caches.default : null;
    // Cloudflare changes the cache-control of a kept answer to the domain's own setting (4 hours), and browsers then held on
    // to old prices. So the answer's own rule travels with it as x-keep, and is put back before it's sent (1 Jan 2027).
    const kept = store && (await store.match(ask.href).catch(() => null)), rule = kept && kept.headers.get("x-keep");
    let res;
    if (rule) { const h = new Headers(kept.headers); h.set("cache-control", rule); h.delete("x-keep"); h.delete("expires"); res = new Response(kept.body, { status: kept.status, headers: h }); }
    else {
      res = await answer(ask ? new Request(ask.href) : req, env);
      if (store && res.ok && ctx) { const h = new Headers(res.headers); h.set("x-keep", h.get("cache-control")); ctx.waitUntil(store.put(ask.href, new Response(res.clone().body, { status: res.status, headers: h })).catch(() => {})); }
    }
    const k = ask && ["limit", "days"].find((x) => ask.searchParams.has(x)), n = k && Math.floor(Number(new URL(req.url).searchParams.get(k)));
    if (!k || !res.ok || !(n < Number(ask.searchParams.get(k)))) return res;
    return new Response(JSON.stringify(trim(ask.pathname, await res.json(), n, Math.floor(Date.now() / 1000))), { headers: res.headers });
  },
};

async function answer(req, env) {
  const url = new URL(req.url), q = url.searchParams, now = Math.floor(Date.now() / 1000);
  const J = (body, maxAge = 30, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json",
    "access-control-allow-origin": "*", "cache-control": `public, max-age=${maxAge}` } });
  const okPair = (p) => /^0x[0-9a-f]{40}$/.test(p || "");
  try {
    if (url.pathname === "/api/terminal") return J((await loadKey(env, "terminal")) || { pools: [] }, 30);
    if (url.pathname === "/api/candles") {
      const pair = (q.get("pair") || "").toLowerCase(); if (!okPair(pair)) return J({ error: "pair=0x… (a Reef pool address)" }, 60, 400);
      await H.ensureSchema(env.DB); return J(await H.candles(env.DB, pair, q.get("tf") || "1h", Number(q.get("limit")) || 300, now), 60);
    }
    if (url.pathname === "/api/trades") {
      const pair = (q.get("pair") || "").toLowerCase(); if (!okPair(pair)) return J({ error: "pair=0x… (a Reef pool address)" }, 60, 400);
      await H.ensureSchema(env.DB); return J(await H.trades(env.DB, pair, Number(q.get("limit")) || 50), 15);
    }
    if (url.pathname === "/api/early") {
      const pair = (q.get("pair") || "").toLowerCase(); if (!okPair(pair)) return J({ error: "pair=0x… (a Reef pool address)" }, 60, 400);
      await H.ensureSchema(env.DB); return J(await H.early(env.DB, pair, Number(q.get("blocks")) || 10), 120);
    }
    if (url.pathname === "/api/race") {
      await H.ensureSchema(env.DB);
      const [r, term] = await Promise.all([H.race(env.DB, now, Number(q.get("limit")) || 30), loadKey(env, "terminal").catch(() => null)]);
      const T = Object.fromEntries(((term && term.pools) || []).map((p) => [p.pair, p]));
      const add = (x) => ({ ...x, token: (T[x.pair] || {}).token || null, symbol: (T[x.pair] || {}).symbol || null });
      r.week.rows = r.week.rows.map(add); r.lastWeek.rows = r.lastWeek.rows.map(add);
      return J(r, 120);
    }
    if (url.pathname === "/api/swell") return J((await loadKey(env, "swell")) || { name: "Big Swell", chain: 1404, start: S.SWELL.start, end: S.SWELL.end, updated: now, full: 0, started: 0, pot: 0, next: { cards: S.SWELL.pot[0][0], pot: S.SWELL.pot[0][1] }, cards: [] }, 60);
    if (url.pathname === "/api/scoreboard") {
      await H.ensureSchema(env.DB);
      const [b, st0] = await Promise.all([board(env, now, Number(q.get("days"))), load(env).catch(() => ({}))]);
      return J({ ...b, chainWide: await chainWide(st0.lastBlock || null) }, 300);
    }
  } catch (e) { return J({ error: "data not ready yet" }, 10, 503); }
  const st = await load(env).catch(() => ({}));
  const d = destinations(env);
  return new Response(JSON.stringify({ name: "Reef Sonar", version: VERSION, chain: 1404, lastBlock: st.lastBlock || null, lastRun: st.lastRun || null, liveChecks: st.checks ? { at: st.checks.at, ok: st.checks.ok, pools: st.checks.pools, fails: st.checks.fails } : null,
    pools: (st.pairs || []).length, locksWatched: Object.keys(st.locks || {}).length,
    history: st.bf ? { backfill: st.bf.done ? "done" : `${Math.max(0, st.bf.to - H.START_BLOCK).toLocaleString("en-US")} blocks to go` } : null,
    api: ["/api/swell", "/api/scoreboard?days=30", "/api/race", "/api/terminal", "/api/candles?pair=0x…&tf=5m|15m|1h|4h|1d", "/api/trades?pair=0x…", "/api/early?pair=0x…&blocks=10"],
    personal_alerts: st.personal || null,
    posting_to: { telegram: d.some((x) => x.type === "telegram"), discord: d.filter((x) => x.type === "discord").length } }, null, 2),
    { headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}
