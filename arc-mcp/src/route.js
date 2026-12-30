// Best price across Arc's exchanges, from the public quote API of Peach's aggregator (no key, no fee of ours). Read only:
// the amounts are used and the transaction that comes with them is ignored. The address is a burn address, because a
// quote needs one; nothing is ever signed or sent.
const API = "https://api.peach.ag/arc/router/allowance/swap";

export async function bestRoute(from, to, amountIn) {
  const q = new URLSearchParams({ chain_id: 5042, from, target: to, amount: String(amountIn), executor: "0x000000000000000000000000000000000000dEaD", by_amount_in: "true", slippage_bps: "50", deadline_secs: "120" });
  const r = await fetch(`${API}?${q}`, { signal: AbortSignal.timeout(9000) }), j = await r.json(), d = j && j.data;
  if (j.code !== 200 || !d || !/^[1-9]\d*$/.test(d.expect_amount_out)) throw new Error(`no route for that amount right now (${String((j && j.msg) || "http " + r.status).slice(0, 80)})`);
  if (d.amount_in !== String(amountIn)) throw new Error("Arc's pools can't take that whole amount right now; try a smaller one"); // a part fill isn't a quote
  const off = parseFloat(d.deviation_ratio); // how far this price is from the market's, when Peach knows it: -0.16 is 16% worse
  return { out: BigInt(d.expect_amount_out), worse: Number.isFinite(off) && off < 0 ? -off : null, venues: [...new Set((d.paths || []).map((p) => String(p.provider).replace(/[^A-Za-z0-9_.]/g, "").slice(0, 24)))].slice(0, 8) };
}
