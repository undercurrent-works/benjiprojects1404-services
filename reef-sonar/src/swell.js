// Big Swell (11 Jan to 8 Feb 2027): Reef's four-week REEF reward for trading, coming back and providing liquidity.
// The first half of this file is the rules, as plain functions with no network or database, so anyone can check them.
// The second half reads the chain once a minute while it runs, and keeps the result in one row for the page to show.
// Read-only: nothing here can pay anyone. The final list is checked by hand before any REEF moves.

import * as H from "./history.js";

export const SWELL = {
  start: 1799632800,        // Mon 11 Jan 2027, 09:00 Bangkok (02:00 UTC): the minute the REEF/BDAG LP reward ends
  end: 1802052000,          // Mon 8 Feb 2027, 09:00 Bangkok
  trade: 500,               // BDAG: the smallest trade that counts
  pools: 3,                 // stamp 1: different pools traded
  weeks: 3,                 // stamp 2: different weeks (of the four) with a trade
  liquidity: 10000,         // stamp 3: BDAG of liquidity added, both sides together
  days: 14,                 // stamp 3: days in a row it has to stay in
  slack: 0.99,              // 1% off the two BDAG amounts, so rounding never costs anyone a stamp
  perCard: 10, maxCards: 100,               // REEF for each full card, for the first 100
  pot: [[5, 1500], [10, 2500], [20, 4000]], // full cards needed -> REEF in the shared pot
  cap: 0.25,                // most of the pot one wallet can get
};
const WEEK = 7 * 86400, DAY = 86400;

// Our own wallets don't take part: the same public list every REEF reward leaves out
// (contracts/scripts/airdrop/config.json in reef-dex-site).
export const OUT = new Set([
  "0xa07c0993e37e50e6dd4cfd0f190a4c976b273418", "0xdfa06ae38addc9aa11df033be457cd6d00153942", "0xc87ac8fddb6ef32a2fee40500fbb24e4ea54acc6",
  "0xafb7f412de83978188fac2248e3a5f9a71dcf386", "0x134c6025c234d7e3847bda9e4ad794df9a805510", "0x306208aa25a5bbab22bd9208c4178b9f2dd929fd",
  "0x33d599dd7c9e1c11b6dc4a48ae209d0f066cf91a", "0xa874ff1255379e01f6596cdb0ee631891fe27767", "0xca8358ebbd82ad678ffb288d5a9b4915f24799b5",
  "0xbe7ee8e66082d81ec9ae5c4e30d29a44edab3ae7", "0x556fffc7831388061b8603d2790c0162b13e1156", "0x5667383e4739f300ec387c172e4af3f52df88b8b",
  "0x953893949d31904dc472a270596310fecde117ec", "0x96845d7f89773f6f1d36403d82c31ff61bdf7994", "0x26bdba7b184df8b88965bed46aed6ea0e60ff940",
  "0xb96de24b0990ec9b34300ac1f10d69ff733c8ba5", "0x8a8f4e1d70f889c5aa2579e8ff2826e4fe8b2127", "0xed2704878a60411ca248102c5c31d37c9e4961da",
  "0x9e0a2178147972ff9acba7f5f05e963e07047815", "0x1b8985f6fe74c738452b41bb3f445d7e0c62bf17", "0xecc48bca8c28caa8e980e308dfb08b8defe86267",
  "0x6524e89e094a0646c7e35bf18ea530c4967f80d8", "0x2226d86703bdcdf1029c4a9fb0a0851a999a3e94", "0x6da9bdb6522678ee7fd7eea184b3744cfd9e91c8",
  "0xb2cdb0f34e192450fb1525c0932aec326a597367", "0xa13d0843e518dff29422139a0293a60fdc860803", "0x0d0a0932c8d63b9bffe97a517171b5d6c5283006",
]);

// Not people: burned liquidity (every Kitchen launch burns its own) and Reef Lock.
const ZERO = "0x" + "0".repeat(40), DEAD = "0x000000000000000000000000000000000000dead", LOCK = "0xd999d2e6efc1d30143e23c3cc736adedff95c2a1";
const NOBODY = new Set([ZERO, DEAD, LOCK]);

// ---------- the rules ----------
// Liquidity a wallet has ADDED since the start, valued at the BDAG it put in (twice the BDAG side).
//   - Taking liquidity out uses up what was added last. Taking out more than was added means older liquidity is leaving,
//     and that has to go back before anything new counts: taking old liquidity out and putting it back earns nothing.
//   - Adding: + with its value. Removing, or sending LP to another wallet: -. Locking LP in Reef Lock changes nothing.
// moves: one wallet's [{ pair, ts, lp, bdag }], in chain order; lp > 0 is added, lp < 0 is taken out.
export function liquidity(moves, upTo, R = SWELL) {
  const pools = new Map(), need = R.liquidity * R.slack;
  let value = 0, bdagDays = 0, last = R.start, since = null, best = 0, done = null;
  const upto = (ts) => { // count the time from the last change until ts
    bdagDays += value * (ts - last) / DAY;
    if (since !== null) { best = Math.max(best, ts - since); if (done === null && best >= R.days * DAY) done = since + R.days * DAY; }
    last = ts;
  };
  const stop = Math.min(upTo, R.end);
  for (const m of moves) {
    if (m.ts < R.start || m.ts >= stop) continue;
    upto(m.ts);
    const p = pools.get(m.pair) || { lots: [], old: 0 }; pools.set(m.pair, p);
    if (m.lp > 0) {
      const back = Math.min(p.old, m.lp), fresh = m.lp - back; p.old -= back;
      if (fresh > m.lp * 1e-9) { const v = m.bdag * fresh / m.lp; p.lots.push([fresh, v]); value += v; }
    } else {
      let left = -m.lp;
      while (left > 0 && p.lots.length) {
        const lot = p.lots[p.lots.length - 1], take = Math.min(left, lot[0]), v = lot[1] * take / lot[0];
        value -= v; left -= take;
        if (lot[0] - take <= lot[0] * 1e-9) p.lots.pop(); else { lot[0] -= take; lot[1] -= v; }
      }
      p.old += left;
    }
    if (![...pools.values()].some((x) => x.lots.length)) value = 0; // no crumbs from rounding
    if (value >= need) { if (since === null) since = m.ts; } else since = null;
  }
  if (stop > last) upto(stop);
  return { value, bdagDays, days: Math.min(R.days, best / DAY), done };
}

// One wallet's card. trades: its [{ pair, ts, bdag }] in time order; moves as above.
// `mine` says whether a pool is the wallet's own token (it made the pool): those never count.
export function card(trades, moves, upTo, mine = () => false, R = SWELL) {
  const pools = [], weeks = []; let d1 = null, d2 = null;
  for (const t of trades) {
    if (t.ts < R.start || t.ts >= R.end || t.ts > upTo || t.bdag < R.trade * R.slack || mine(t.pair)) continue;
    if (!pools.includes(t.pair)) { pools.push(t.pair); if (pools.length === R.pools) d1 = t.ts; }
    const w = Math.floor((t.ts - R.start) / WEEK);
    if (!weeks.includes(w)) { weeks.push(w); if (weeks.length === R.weeks) d2 = t.ts; }
  }
  const l = liquidity(moves.filter((m) => !mine(m.pair)), upTo, R);
  const at = [d1, d2, l.done], full = at.every((x) => x !== null) ? Math.max(...at) : null;
  return { pools, weeks: weeks.sort(), liq: l.value, days: l.days, bdagDays: l.bdagDays, stamps: at.map((x) => x !== null), full };
}

export const potFor = (full, R = SWELL) => R.pot.reduce((v, [n, reef]) => (full >= n ? reef : v), 0);

// Shares the pot by weight, no wallet over the cap: what a capped wallet can't have goes to the others.
export function share(weights, pot, cap = SWELL.cap) {
  const most = pot * cap, out = new Map(); let open = [...weights].filter(([, w]) => w > 0), left = pot;
  while (open.length) {
    const sum = open.reduce((s, [, w]) => s + w, 0), over = open.filter(([, w]) => left * w / sum > most + 1e-9);
    if (!over.length) { for (const [a, w] of open) out.set(a, left * w / sum); break; }
    for (const [a] of over) { out.set(a, most); left -= most; }
    open = open.filter(([a]) => !out.has(a));
  }
  for (const [a, v] of out) out.set(a, Math.floor(v * 100 + 1e-6) / 100); // whole hundredths, rounded down
  return out;
}

// Everyone's card, the pot and what each full card gets as things stand at `now`.
// makers: { pair: the wallet that made the pool }.
export function results({ trades, moves, makers = {}, now, out = OUT }, R = SWELL) {
  const by = new Map(), of = (w) => { if (!by.has(w)) by.set(w, { t: [], m: [] }); return by.get(w); };
  for (const t of trades) if (t.trader && !out.has(t.trader)) of(t.trader).t.push(t);
  for (const m of moves) if (!out.has(m.wallet) && !NOBODY.has(m.wallet)) of(m.wallet).m.push(m);
  let cards = [];
  for (const [wallet, x] of by) {
    const c = card(x.t, x.m, now, (pair) => makers[pair] === wallet, R);
    if (c.pools.length || c.liq > 0 || c.bdagDays > 0) cards.push({ wallet, ...c });
  }
  const full = cards.filter((c) => c.full !== null).sort((a, b) => a.full - b.full || (a.wallet < b.wallet ? -1 : 1));
  const pot = potFor(full.length, R), got = share(new Map(full.map((c) => [c.wallet, c.bdagDays])), pot, R.cap);
  full.forEach((c, i) => { c.place = i + 1; c.card = i < R.maxCards ? R.perCard : 0; c.pot = got.get(c.wallet) || 0; });
  cards = [...full, ...cards.filter((c) => c.full === null).sort((a, b) => b.stamps.filter(Boolean).length - a.stamps.filter(Boolean).length || (a.wallet < b.wallet ? -1 : 1))];
  const next = R.pot.find(([n]) => full.length < n) || null;
  return { full: full.length, started: cards.length, pot, next: next && { cards: next[0], pot: next[1] }, cards };
}

// ---------- reading the chain ----------
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const MINT = "0x4c209b5fc8ad50758f13e2e1088ba56a560dff690a1c6fef26394f4c03821c4f"; // Mint(address sender, uint256 amount0, uint256 amount1)
const SWAP = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822";
const PAIR_CREATED = "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9";
const SPAN = 3000, CHUNKS = 8;      // blocks per request, and requests' worth of blocks a minute when catching up
const LATE = 6000;                  // further behind than this, the alerts have skipped blocks: read the trades in them here too
const topicAddr = (t) => "0x" + (t || "").slice(26).toLowerCase(), int = (h) => parseInt(h, 16);

// LP Transfer and Mint logs -> what each wallet added or took out. The pair sends the new LP just before it says how much
// went in (Mint), so a Mint belongs to the last LP made before it in the same transaction. LP made with no Mint
// after it is the protocol fee.
export function decodeMoves(logs, byPair) {
  const rows = [], fresh = new Map();
  for (const l of [...logs].sort((a, b) => int(a.blockNumber) - int(b.blockNumber) || int(a.logIndex) - int(b.logIndex))) {
    const pair = (l.address || "").toLowerCase(), p = byPair[pair]; if (!p) continue;
    const id = `${l.transactionHash}:${int(l.logIndex)}`, at = { id, pair, block: int(l.blockNumber), logi: int(l.logIndex) }, key = `${l.transactionHash}:${pair}`;
    if (l.topics[0] === MINT) {
      const f = fresh.get(key), h = l.data.slice(2); fresh.delete(key);
      if (f) rows.push({ ...f, bdag: 2 * Number(BigInt("0x" + (p.bdagIs0 ? h.slice(0, 64) : h.slice(64, 128)))) / 1e18 });
    } else if (l.topics[0] === TRANSFER) {
      const from = topicAddr(l.topics[1]), to = topicAddr(l.topics[2]), lp = Number(BigInt(l.data)) / 1e18;
      if (!(lp > 0)) continue;
      if (from === ZERO) fresh.set(key, { ...at, wallet: to, lp });
      else if (from !== pair && from !== LOCK && to !== LOCK && from !== to) rows.push({ ...at, wallet: from, lp: -lp, bdag: 0 });
    }
  }
  return rows;
}

const ready = new WeakSet();
export async function schema(db) {
  if (ready.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS swell_lp (id TEXT PRIMARY KEY, pair TEXT NOT NULL, block INTEGER NOT NULL, logi INTEGER NOT NULL,
      ts INTEGER NOT NULL, wallet TEXT NOT NULL, lp REAL NOT NULL, bdag REAL NOT NULL)`),
    db.prepare("CREATE INDEX IF NOT EXISTS swell_lp_order ON swell_lp (block, logi)"),
  ]);
  ready.add(db);
}

// Once a minute. It keeps its own place in the chain (sw.last), so a slow minute here never holds up the alerts, and an
// outage is caught up afterwards instead of skipped. sw is kept in Reef Sonar's state.
export async function minute(db, rpc, { sw, pairs, byPair, factory, top, now }, R = SWELL) {
  if (now < R.start || sw.done || !pairs.length) return null;
  await schema(db);
  if (!sw.last) sw.last = Math.max(0, top - Math.ceil((now - R.start) * 4) - 600); // (a block takes about 0.4 s) a little before the start; older events are dropped below
  const late = top - sw.last > LATE, topics = [[TRANSFER, MINT, ...(late ? [SWAP, H.SYNC] : [])]];
  const got = []; let from = sw.last + 1, to = sw.last;
  const ranges = []; for (let k = 0; k < CHUNKS && from <= top; k++) { const b = Math.min(top, from + SPAN - 1); ranges.push([from, b]); from = b + 1; }
  const res = await rpc(ranges.map(([a, b]) => ({ method: "eth_getLogs", params: [{ fromBlock: "0x" + a.toString(16), toBlock: "0x" + b.toString(16),
    address: pairs.map((p) => p.pair), topics }] })));
  for (let k = 0; k < ranges.length; k++) { if (!Array.isArray(res[k])) break; got.push(...res[k]); to = ranges[k][1]; } // stop at the first range that failed
  if (to === sw.last && ranges.length) throw new Error("no liquidity events could be read");
  const decoded = decodeMoves(got, byPair), rows = await H.stamp(decoded, rpc);
  if (rows.length !== decoded.length) throw new Error("a block time could not be read"); // try the same blocks again next minute
  const q = db.prepare("INSERT OR IGNORE INTO swell_lp (id, pair, block, logi, ts, wallet, lp, bdag) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)");
  const keep = rows.filter((r) => r.ts >= R.start && r.ts < R.end);
  for (let i = 0; i < keep.length; i += 50) await db.batch(keep.slice(i, i + 50).map((r) => q.bind(r.id, r.pair, r.block, r.logi, r.ts, r.wallet, r.lp, r.bdag)));
  if (late) { // the same rows as the alerts store, so one that's already there is left alone
    const trades = H.decodeSwaps(got, byPair), known = await H.stamp(trades, rpc);
    if (known.length !== trades.length) throw new Error("a trade's time could not be read");
    await H.store(db, known);
  }
  sw.last = to;
  const behind = top - to;
  if (behind === 0 && now - (sw.at || 0) < 290 && now < R.end) return null; // work everything out every five minutes
  await makers(db, rpc, sw, pairs, factory);
  const [t, m] = await db.batch([
    db.prepare("SELECT trader, pair, ts, bdag FROM swaps WHERE ts >= ?1 AND ts < ?2 AND bdag >= ?3 AND trader IS NOT NULL ORDER BY ts, logi").bind(R.start, R.end, R.trade * R.slack),
    db.prepare("SELECT wallet, pair, ts, lp, bdag FROM swell_lp ORDER BY block, logi"),
  ]);
  sw.at = now;
  if (now >= R.end + 3600 && behind === 0) sw.done = true; // an hour after the end, with everything read: this is the last count
  return { name: "Big Swell", chain: 1404, start: R.start, end: R.end, updated: now, behind, final: !!sw.done,
    ...results({ trades: t.results || [], moves: m.results || [], makers: sw.makers, now: Math.min(now, R.end) }, R) };
}

// Who made each pool: a pool of your own token doesn't count for you. Asked once for each pool.
async function makers(db, rpc, sw, pairs, factory) {
  sw.makers = sw.makers || {};
  const want = pairs.map((p) => p.pair).filter((p) => !sw.makers[p]).slice(0, 40); if (!want.length) return;
  const known = new Map(((await db.prepare("SELECT pair, block FROM pools").all()).results || []).map((r) => [r.pair, r.block]));
  const ask = want.filter((p) => known.get(p) != null); if (!ask.length) return;
  const logs = await rpc(ask.map((p) => { const b = "0x" + Number(known.get(p)).toString(16); return { method: "eth_getLogs", params: [{ fromBlock: b, toBlock: b, address: factory, topics: [PAIR_CREATED] }] }; }));
  const tx = ask.map((p, i) => ((logs[i] || []).find((l) => "0x" + l.data.slice(26, 66).toLowerCase() === p) || {}).transactionHash);
  const have = ask.map((p, i) => [p, tx[i]]).filter(([, h]) => h), from = await rpc(have.map(([, h]) => ({ method: "eth_getTransactionByHash", params: [h] })));
  have.forEach(([p], i) => { if (from[i] && from[i].from) sw.makers[p] = from[i].from.toLowerCase(); });
}
