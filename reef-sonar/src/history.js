// Reef Sonar, part two: Reef's trade history, for the Reef Terminal and token charts.
// Every Reef swap is stored with the pool's price right after it (read from the Sync event the pair emits just
// before each Swap), so candles show real pool prices. Stats for the terminal are worked out once a minute and kept
// as one row; candles and trades are read straight from the table, by pool and time (both indexed).

export const SYNC = "0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1";
export const START_BLOCK = 22286446; // Reef's factory was deployed here (24 Sep 2026): there is nothing to backfill before it
// How far (in blocks, about half an hour) the explorer may be behind before its counts are shown as catching up. It lives
// here because Cloudflare refuses a Worker whose first file exports anything but functions.
export const SYNC_SLACK = 20000;
export const TF = { "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
const WINDOWS = { m5: 300, h1: 3600, h4: 14400, d1: 86400 };

const ready = new WeakSet(); // once per database binding per isolate
export async function ensureSchema(db) {
  if (ready.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS swaps (id TEXT PRIMARY KEY, pair TEXT NOT NULL, block INTEGER NOT NULL, logi INTEGER NOT NULL,
      ts INTEGER NOT NULL, buy INTEGER NOT NULL, bdag REAL NOT NULL, tok REAL NOT NULL, price REAL NOT NULL, trader TEXT)`),
    db.prepare("CREATE INDEX IF NOT EXISTS swaps_pair_ts ON swaps (pair, ts)"),
    db.prepare("CREATE INDEX IF NOT EXISTS swaps_ts ON swaps (ts)"),
    db.prepare("CREATE TABLE IF NOT EXISTS pools (pair TEXT PRIMARY KEY, block INTEGER, ts INTEGER)"),
  ]);
  ready.add(db);
}

const words = (hex) => { const h = (hex || "0x").slice(2); const o = []; for (let i = 0; i + 64 <= h.length; i += 64) o.push(h.slice(i, i + 64)); return o; };
const big = (w) => BigInt("0x" + (w || "0"));
const num = (v, dec) => Number(v) / 10 ** dec;

// Swap logs → rows (without ts). byPair: { pair: { bdagIs0, decimals } }. The price is the pool's price after the
// trade, from the Sync the same pair emitted just before this Swap in the same transaction.
export function decodeSwaps(logs, byPair) {
  const rows = [], lastSync = new Map(); // `${tx}:${pair}` -> sync log seen most recently (logs are in order)
  const sorted = [...logs].sort((a, b) => parseInt(a.blockNumber, 16) - parseInt(b.blockNumber, 16) || parseInt(a.logIndex, 16) - parseInt(b.logIndex, 16));
  for (const l of sorted) {
    const pair = (l.address || "").toLowerCase(), p = byPair[pair]; if (!p) continue;
    const key = `${l.transactionHash}:${pair}`;
    if (l.topics[0] === SYNC) { lastSync.set(key, l); continue; }
    if (l.topics[0] !== "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822") continue;
    const [a0, a1, o0, o1] = words(l.data).slice(0, 4).map(big);
    const [bIn, bOut, tIn, tOut] = p.bdagIs0 ? [a0, o0, a1, o1] : [a1, o1, a0, o0];
    const buy = bIn > 0n;
    const bdag = num(buy ? bIn : bOut, 18), tok = num(buy ? tOut : tIn, p.decimals);
    let price = tok > 0 ? bdag / tok : 0;
    const s = lastSync.get(key);
    if (s) { const [r0, r1] = words(s.data).map(big); const rb = num(p.bdagIs0 ? r0 : r1, 18), rt = num(p.bdagIs0 ? r1 : r0, p.decimals); if (rt > 0) price = rb / rt; }
    if (!(price > 0) || !isFinite(price)) continue;
    rows.push({ id: `${l.transactionHash}:${parseInt(l.logIndex, 16)}`, pair, block: parseInt(l.blockNumber, 16), logi: parseInt(l.logIndex, 16), buy: buy ? 1 : 0,
      bdag, tok, price, trader: l.topics[2] ? "0x" + l.topics[2].slice(26).toLowerCase() : null });
  }
  return rows;
}

// Give each row its block's timestamp. rpc(calls) is the batched JSON-RPC helper.
// Also sets the trader to the wallet that sent the transaction (the Swap's own "to" is often Reef's router).
export async function stamp(rows, rpc) {
  const blocks = [...new Set(rows.map((r) => r.block))];
  if (!blocks.length) return rows;
  const txs = [...new Set(rows.filter((r) => r.id && r.id.includes(":")).map((r) => r.id.split(":")[0]))];
  const res = await rpc([...blocks.map((b) => ({ method: "eth_getBlockByNumber", params: ["0x" + b.toString(16), false] })),
    ...txs.map((h) => ({ method: "eth_getTransactionByHash", params: [h] }))]);
  const ts = new Map(blocks.map((b, i) => [b, res[i] && res[i].timestamp ? parseInt(res[i].timestamp, 16) : null]));
  const from = new Map(txs.map((h, i) => { const t = res[blocks.length + i]; return [h, t && t.from ? t.from.toLowerCase() : null]; }));
  for (const r of rows) { r.ts = ts.get(r.block); if (r.id && from.get(r.id.split(":")[0])) r.trader = from.get(r.id.split(":")[0]); }
  return rows.filter((r) => r.ts);
}

export async function store(db, rows) {
  if (!rows.length) return 0;
  const q = db.prepare("INSERT OR IGNORE INTO swaps (id, pair, block, logi, ts, buy, bdag, tok, price, trader) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)");
  for (let i = 0; i < rows.length; i += 50) await db.batch(rows.slice(i, i + 50).map((r) => q.bind(r.id, r.pair, r.block, r.logi, r.ts, r.buy, r.bdag, r.tok, r.price, r.trader)));
  return rows.length;
}

// PairCreated logs from the factory → when each pool was made (for "age" and "New").
export async function storePools(db, created, rpc) {
  if (!created.length) return;
  const rows = created.map((l) => ({ pair: "0x" + words(l.data)[0].slice(24).toLowerCase(), block: parseInt(l.blockNumber, 16) }));
  const stamped = await stamp(rows.map((r) => ({ ...r })), rpc);
  const q = db.prepare("INSERT OR IGNORE INTO pools (pair, block, ts) VALUES (?1, ?2, ?3)");
  await db.batch(stamped.map((r) => q.bind(r.pair, r.block, r.ts)));
}

// ---------- terminal stats, worked out once a minute ----------
// pools: Reef API rows ({ pair, token, symbol, name, decimals, liquidityBDAG, fdvBDAG, lpLockedOrBurnedPct, priceBDAG })
// spot: { pair: { price } } from this minute's reserves.
export async function terminal(db, pools, spot, now) {
  const cut = Object.fromEntries(Object.entries(WINDOWS).map(([k, s]) => [k, now - s]));
  const agg = await db.prepare(`SELECT pair,
      SUM(CASE WHEN ts >= ?1 THEN bdag ELSE 0 END) v_m5, SUM(CASE WHEN ts >= ?2 THEN bdag ELSE 0 END) v_h1,
      SUM(CASE WHEN ts >= ?3 THEN bdag ELSE 0 END) v_h4, SUM(bdag) v_d1,
      SUM(CASE WHEN ts >= ?1 AND buy = 1 THEN 1 ELSE 0 END) b_m5, SUM(CASE WHEN ts >= ?1 AND buy = 0 THEN 1 ELSE 0 END) s_m5,
      SUM(CASE WHEN ts >= ?2 AND buy = 1 THEN 1 ELSE 0 END) b_h1, SUM(CASE WHEN ts >= ?2 AND buy = 0 THEN 1 ELSE 0 END) s_h1,
      SUM(CASE WHEN ts >= ?3 AND buy = 1 THEN 1 ELSE 0 END) b_h4, SUM(CASE WHEN ts >= ?3 AND buy = 0 THEN 1 ELSE 0 END) s_h4,
      SUM(CASE WHEN buy = 1 THEN 1 ELSE 0 END) b_d1, SUM(CASE WHEN buy = 0 THEN 1 ELSE 0 END) s_d1, MAX(ts) last
    FROM swaps WHERE ts >= ?4 GROUP BY pair`).bind(cut.m5, cut.h1, cut.h4, cut.d1).all();
  const A = Object.fromEntries((agg.results || []).map((r) => [r.pair, r]));
  // price at each window's start: the last trade before it (or, for a pool with no trade before it, the first trade in it)
  const before = db.prepare("SELECT price FROM swaps WHERE pair = ?1 AND ts < ?2 ORDER BY ts DESC, logi DESC LIMIT 1");
  const after = db.prepare("SELECT price FROM swaps WHERE pair = ?1 AND ts >= ?2 ORDER BY ts ASC, logi ASC LIMIT 1");
  const lastAny = db.prepare("SELECT ts FROM swaps WHERE pair = ?1 ORDER BY ts DESC LIMIT 1");
  const keys = Object.keys(WINDOWS), stmts = [];
  for (const p of pools) { for (const k of keys) stmts.push(before.bind(p.pair, cut[k]), after.bind(p.pair, cut[k])); stmts.push(lastAny.bind(p.pair)); }
  const res = stmts.length ? await db.batch(stmts) : [];
  const ages = await db.prepare("SELECT pair, ts FROM pools").all();
  const AGE = Object.fromEntries((ages.results || []).map((r) => [r.pair, r.ts]));
  const per = keys.length * 2 + 1;
  const rows = pools.map((p, i) => {
    const price = (spot[p.pair] && spot[p.pair].price) || Number(p.priceBDAG) || 0;
    const a = A[p.pair] || {}, change = {};
    keys.forEach((k, j) => {
      const r0 = res[i * per + j * 2], r1 = res[i * per + j * 2 + 1];
      const ref = (r0 && r0.results[0] && r0.results[0].price) || (r1 && r1.results[0] && r1.results[0].price) || null;
      change[k] = ref && price ? +(((price / ref) - 1) * 100).toFixed(2) : null;
    });
    const lr = res[i * per + per - 1];
    return { pair: p.pair, token: p.token, symbol: p.symbol, name: p.name, price, change,
      vol: { m5: a.v_m5 || 0, h1: a.v_h1 || 0, h4: a.v_h4 || 0, d1: a.v_d1 || 0 },
      txns: { m5: [a.b_m5 || 0, a.s_m5 || 0], h1: [a.b_h1 || 0, a.s_h1 || 0], h4: [a.b_h4 || 0, a.s_h4 || 0], d1: [a.b_d1 || 0, a.s_d1 || 0] },
      liquidityBDAG: Number(p.liquidityBDAG) || 0, fdvBDAG: Number(p.fdvBDAG) || 0, lpLockedPct: p.lpLockedOrBurnedPct ?? null,
      created: AGE[p.pair] || null, lastTrade: (lr && lr.results[0] && lr.results[0].ts) || null };
  });
  return { chain: 1404, unit: "BDAG", updated: now, pools: rows };
}

// ---------- candles and trades, read on request ----------
export async function candles(db, pair, tf, limit, now) {
  const step = TF[tf] || 3600, n = Math.max(10, Math.min(1000, limit || 300));
  const from = Math.floor((now - step * n) / step) * step;
  const [prev, rows] = await db.batch([
    db.prepare("SELECT price FROM swaps WHERE pair = ?1 AND ts < ?2 ORDER BY ts DESC, logi DESC LIMIT 1").bind(pair, from),
    db.prepare("SELECT ts, price, bdag FROM swaps WHERE pair = ?1 AND ts >= ?2 ORDER BY ts ASC, logi ASC LIMIT 20000").bind(pair, from),
  ]);
  let last = prev.results[0] ? prev.results[0].price : null;
  const out = [], byT = new Map();
  for (const r of rows.results || []) {
    const t = Math.floor(r.ts / step) * step;
    let c = byT.get(t);
    if (!c) { const open = last ?? r.price; c = { t, o: open, h: Math.max(open, r.price), l: Math.min(open, r.price), c: r.price, v: 0, n: 0 }; byT.set(t, c); out.push(c); }
    c.h = Math.max(c.h, r.price); c.l = Math.min(c.l, r.price); c.c = r.price; c.v += r.bdag; c.n++;
    last = r.price;
  }
  return { pair, tf: tf in TF ? tf : "1h", unit: "BDAG", candles: out };
}

// Ordered by time first, which is what the index holds: only the rows shown are read, not the pool's whole history.
export async function trades(db, pair, limit) {
  const n = Math.max(1, Math.min(200, limit || 50));
  const r = await db.prepare("SELECT id, block, ts, buy, bdag, tok, price, trader FROM swaps WHERE pair = ?1 ORDER BY ts DESC, block DESC, logi DESC LIMIT ?2").bind(pair, n).all();
  return { pair, unit: "BDAG", trades: (r.results || []).map((x) => ({ tx: x.id.split(":")[0], block: x.block, ts: x.ts, side: x.buy ? "buy" : "sell", bdag: x.bdag, tok: x.tok, price: x.price, trader: x.trader })) };
}

// ---------- scoreboard: real use, day by day (no prices) ----------
// Days are UTC calendar days. Volume is the BDAG side of each Reef swap; fees are Reef's 0.30% of that.
export const FEE = 0.003;
const PAIR_DAYS = 30;
export async function scoreboard(db, now, days = 30) {
  const n = Math.max(7, Math.min(90, days || 30)), today = Math.floor(now / 86400), from = (today - n + 1) * 86400;
  const [perDay, poolsPerDay, total, totalPools, wk, byPair] = await db.batch([
    db.prepare("SELECT ts / 86400 AS d, COUNT(*) AS swaps, COUNT(DISTINCT trader) AS traders, SUM(bdag) AS vol FROM swaps WHERE ts >= ?1 GROUP BY d").bind(from),
    db.prepare("SELECT ts / 86400 AS d, COUNT(*) AS pools FROM pools WHERE ts >= ?1 GROUP BY d").bind(from),
    db.prepare("SELECT COUNT(*) AS swaps, COUNT(DISTINCT trader) AS traders, SUM(bdag) AS vol, MIN(ts) AS since FROM swaps"),
    db.prepare("SELECT COUNT(*) AS pools FROM pools"),
    db.prepare(`SELECT CASE WHEN ts >= ?1 THEN 'this' ELSE 'last' END AS w, COUNT(*) AS swaps, COUNT(DISTINCT trader) AS traders, SUM(bdag) AS vol
      FROM swaps WHERE ts >= ?2 GROUP BY w`).bind(now - 7 * 86400, now - 14 * 86400),
    // the most traded pools over the last 30 days, whatever number of days was asked for
    db.prepare("SELECT pair, COUNT(*) AS swaps, COUNT(DISTINCT trader) AS traders, SUM(bdag) AS vol FROM swaps WHERE ts >= ?1 GROUP BY pair ORDER BY vol DESC, pair LIMIT 30").bind(now - PAIR_DAYS * 86400),
  ]);
  const P = new Map((poolsPerDay.results || []).map((r) => [Number(r.d), r.pools]));
  const S = new Map((perDay.results || []).map((r) => [Number(r.d), r]));
  const r2 = (x) => Math.round((x || 0) * 100) / 100;
  const series = [];
  for (let d = today - n + 1; d <= today; d++) {
    const s = S.get(d) || {};
    series.push({ day: new Date(d * 86400000).toISOString().slice(0, 10), swaps: s.swaps || 0, traders: s.traders || 0,
      volumeBDAG: r2(s.vol), feesBDAG: r2((s.vol || 0) * FEE), newPools: P.get(d) || 0 });
  }
  const W = Object.fromEntries((wk.results || []).map((r) => [r.w, { swaps: r.swaps, traders: r.traders, volumeBDAG: r2(r.vol), feesBDAG: r2((r.vol || 0) * FEE) }]));
  const zero = { swaps: 0, traders: 0, volumeBDAG: 0, feesBDAG: 0 };
  const t = (total.results || [])[0] || {};
  return {
    chain: 1404, unit: "BDAG", updated: now, days: n,
    reef: {
      total: { swaps: t.swaps || 0, traders: t.traders || 0, volumeBDAG: r2(t.vol), feesBDAG: r2((t.vol || 0) * FEE),
        pools: ((totalPools.results || [])[0] || {}).pools || 0, since: t.since || null },
      week: { this: W.this || zero, last: W.last || zero },
      daily: series,
      pairs: { days: PAIR_DAYS, rows: (byPair.results || []).map((r) => ({ pair: r.pair, swaps: r.swaps, traders: r.traders, volumeBDAG: r2(r.vol) })) },
    },
  };
}

// ---------- weekly Kitchen race (Dec 2026) ----------
// Weeks run Monday 00:00 UTC to Monday 00:00 UTC. A pool's score is how many DIFFERENT wallets bought it that
// week (the wallet that sent the transaction), so one wallet buying again and again only counts once; BDAG spent
// on buys breaks ties. Sells don't count. The site keeps only Kitchen tokens.
export function weekStart(now) { const d = Math.floor(now / 86400); return (d - ((d + 3) % 7)) * 86400; } // 1 Jan 1970 was a Thursday
export async function race(db, now, limit = 30) {
  const n = Math.max(1, Math.min(100, limit || 30)), from = weekStart(now), prev = from - 7 * 86400;
  const q = db.prepare(`SELECT pair, COUNT(DISTINCT trader) AS buyers, COUNT(*) AS buys, SUM(bdag) AS bought FROM swaps
    WHERE buy = 1 AND trader IS NOT NULL AND ts >= ?1 AND ts < ?2 GROUP BY pair ORDER BY buyers DESC, bought DESC LIMIT ?3`);
  const [cur, last] = await db.batch([q.bind(from, now + 1, n), q.bind(prev, from, n)]);
  const r2 = (x) => Math.round((x || 0) * 100) / 100;
  const rows = (r) => (r.results || []).map((x) => ({ pair: x.pair, buyers: x.buyers, buys: x.buys, boughtBDAG: r2(x.bought) }));
  return { chain: 1404, unit: "BDAG", updated: now, rule: "different wallets that bought this week; BDAG bought breaks ties",
    week: { from, to: from + 7 * 86400, rows: rows(cur) }, lastWeek: { from: prev, to: from, rows: rows(last) } };
}

// ---------- early buyers (Dec 2026) ----------
// Wallets that bought a pool in its first few blocks: the pool's own block (block 0, the same block it was made,
// usually a bundled or bot buy) and the next `span - 1` blocks (about half a second each). One row per wallet,
// with what it bought in that window. The Kitchen shows this on token pages so buyers can see who got in first.
export async function early(db, pair, span = 10) {
  const n = Math.max(1, Math.min(100, span || 10));
  const pool = await db.prepare("SELECT block, ts FROM pools WHERE pair = ?1").bind(pair).first();
  if (!pool || pool.block == null) return { pair, pool: null, span: n, buyers: [] };
  const r = await db.prepare(`SELECT trader, MIN(block) AS first, COUNT(*) AS buys, SUM(bdag) AS bdag, SUM(tok) AS tok FROM swaps
    WHERE pair = ?1 AND buy = 1 AND trader IS NOT NULL AND block >= ?2 AND block < ?3 GROUP BY trader ORDER BY first, bdag DESC LIMIT 50`)
    .bind(pair, pool.block, pool.block + n).all();
  const r2 = (x) => Math.round((x || 0) * 100) / 100;
  const buyers = (r.results || []).map((x) => ({ trader: x.trader, block: x.first - pool.block, buys: x.buys, bdag: r2(x.bdag), tok: x.tok }));
  return { pair, unit: "BDAG", pool: { block: pool.block, ts: pool.ts }, span: n,
    rule: `buys in the pool's first ${n} blocks; block 0 is the block the pool was made`,
    sameBlock: buyers.filter((b) => b.block === 0).length, buyers };
}
