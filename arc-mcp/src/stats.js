// Chord OTC usage stats, built from the chain: every offer on v1, v2 and v2.1 (getOffer), who filled each one and
// when (OfferFilled logs via Arc's explorer, block times via RPC). Monthly fills, USDC volume, offers made, active
// wallets, and repeat wallets/counterparties, which is what grant reviewers ask for. Wallets passed in `exclude`
// (e.g. your own test wallets) are left out of every count, so the numbers can be shown as they are.
export const CONTRACTS = [
  ["v1", "0x112a05d335c36881887568ce924ccaeb0c52f097"],
  ["v2", "0x41a2bb48a9271c7dc4cf3e36d70f497abf2878e8"],
  ["v2.1", "0xcdaa3e1a661b59f7ea9d8804c971c12d2a0de5c4"],
];
const FILLED_TOPIC = "0xd5f3552d5f96296cf317f1ff0718c8430d2e840d3f949d1605e153e8f583a958"; // OfferFilled(uint256,address,uint256)
const NEXT_ID = "0x5f5d0655", GET_OFFER = "0x4579268a";
const words = (hex) => (hex || "0x").slice(2).match(/.{64}/g) || [];
const addr = (w) => ("0x" + w.slice(24)).toLowerCase();
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const month = (ts) => new Date(ts * 1000).toISOString().slice(0, 7);

// deps: { call(to, data) -> hex, rpc(method, params) -> result, explorer(path) -> json|null }
export async function chordStats(deps, { exclude = [] } = {}) {
  const ex = new Set(exclude.map((a) => a.toLowerCase()));
  const fills = [], made = [];
  for (const [ver, c] of CONTRACTS) {
    const next = Number(BigInt(await deps.call(c, NEXT_ID)));
    const ids = Array.from({ length: Math.max(0, next - 1) }, (_, i) => i + 1);
    const offers = [];
    for (let i = 0; i < ids.length; i += 20) {
      const part = await Promise.all(ids.slice(i, i + 20).map(async (id) => {
        const w = words(await deps.call(c, GET_OFFER + word(id)));
        return { id, maker: addr(w[0]), amountUsdc: Number(BigInt("0x" + w[3])) / 1e6, status: Number(BigInt("0x" + w[6])), createdAt: Number(BigInt("0x" + w[7])) };
      }));
      offers.push(...part);
    }
    for (const o of offers) if (!ex.has(o.maker)) made.push({ ver, ...o });
    if (!offers.some((o) => o.status === 2)) continue;
    // Who filled, from the OfferFilled logs (the taker isn't stored in the offer).
    const takers = new Map();
    let params = "";
    for (let page = 0; page < 20; page++) {
      const j = await deps.explorer(`/addresses/${c}/logs${params}`);
      if (!j || !j.items) break;
      for (const l of j.items) {
        const t = (l.topics || []).filter(Boolean);
        if (t[0] !== FILLED_TOPIC) continue;
        takers.set(Number(BigInt(t[1])), { taker: addr(t[2].slice(2)), block: Number(l.block_number), tx: l.transaction_hash });
      }
      if (!j.next_page_params) break;
      params = "?" + new URLSearchParams(j.next_page_params).toString();
    }
    for (const o of offers) {
      if (o.status !== 2) continue;
      const f = takers.get(o.id) || {};
      fills.push({ ver, id: o.id, maker: o.maker, taker: f.taker || null, usdc: o.amountUsdc, block: f.block || null, tx: f.tx || null, ts: null, createdAt: o.createdAt });
    }
  }
  // Fill times from the blocks (one lookup per block).
  const blocks = [...new Set(fills.map((f) => f.block).filter(Boolean))];
  const times = new Map(await Promise.all(blocks.map(async (b) => [b, Number(BigInt((await deps.rpc("eth_getBlockByNumber", ["0x" + b.toString(16), false])).timestamp))])));
  for (const f of fills) f.ts = f.block ? times.get(f.block) : f.createdAt;
  const real = fills.filter((f) => !ex.has(f.maker) && !(f.taker && ex.has(f.taker)));

  const months = {};
  const m = (k) => (months[k] ||= { month: k, fills: 0, volume_usdc: 0, offers_made: 0, wallets: new Set() });
  for (const o of made) m(month(o.createdAt)).offers_made++;
  const trades = new Map(), pairs = new Map();
  for (const f of real) {
    const r = m(month(f.ts));
    r.fills++; r.volume_usdc += f.usdc;
    for (const w of [f.maker, f.taker]) if (w) { r.wallets.add(w); trades.set(w, (trades.get(w) || 0) + 1); }
    if (f.taker) { const k = [f.maker, f.taker].sort().join("-"); pairs.set(k, (pairs.get(k) || 0) + 1); }
  }
  const round = (x) => Math.round(x * 100) / 100;
  return {
    as_of: new Date().toISOString(),
    contracts: Object.fromEntries(CONTRACTS),
    excluded_wallets: [...ex],
    totals: {
      fills: real.length, volume_usdc: round(real.reduce((s, f) => s + f.usdc, 0)), offers_made: made.length,
      wallets: trades.size, repeat_wallets: [...trades.values()].filter((n) => n >= 2).length,
      repeat_counterparties: [...pairs.values()].filter((n) => n >= 2).length,
    },
    by_month: Object.values(months).sort((a, b) => a.month.localeCompare(b.month))
      .map((r) => ({ month: r.month, fills: r.fills, volume_usdc: round(r.volume_usdc), offers_made: r.offers_made, active_wallets: r.wallets.size })),
    fills: real.sort((a, b) => b.ts - a.ts).map((f) => ({ contract: f.ver, offer: f.id, usdc: f.usdc, maker: f.maker, taker: f.taker, at: f.ts ? new Date(f.ts * 1000).toISOString() : null, tx: f.tx })),
    notes: "Volume is the USDC side of each filled offer. Repeat wallets traded 2+ times (either side); repeat counterparties are maker/taker pairs that traded 2+ times. Wallets in excluded_wallets are left out of every count.",
  };
}
