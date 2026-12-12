// Live contract checks: the same rules Reef's fuzz tests prove, read from the real chain once an hour.
//   1. Every WBDAG is backed by BDAG: WBDAG.totalSupply() <= the BDAG the WBDAG contract holds.
//   2. The Router holds nothing between trades: no BDAG and no WBDAG.
//   3. Every pool holds at least what it has recorded: balanceOf(pair) >= reserves, for both tokens.
//      (More is fine: anyone can send tokens to a pool. Less would mean tokens left without a trade being recorded.)
// A failure is never posted to the public channels: it is shown on the status page and in Reef Sonar's root reply,
// for Benjamin to look at. Router dust under ROUTER_DUST wei is ignored (someone sending BDAG to it by mistake).
export const ROUTER_DUST = 10n ** 12n; // 0.000001 BDAG

// reads: { wbdagSupply, wbdagBacking, routerBdag, routerWbdag, pools: [{ pair, symbol, r0, r1, b0, b1 }] } (BigInt)
export function evaluate(reads) {
  const fails = [];
  if (reads.wbdagSupply > reads.wbdagBacking)
    fails.push(`WBDAG not fully backed: supply ${reads.wbdagSupply} > BDAG held ${reads.wbdagBacking}`);
  if (reads.routerBdag > ROUTER_DUST) fails.push(`Router holds ${reads.routerBdag} wei of BDAG (should hold none)`);
  if (reads.routerWbdag > ROUTER_DUST) fails.push(`Router holds ${reads.routerWbdag} wei of WBDAG (should hold none)`);
  for (const p of reads.pools) {
    if (p.b0 < p.r0 || p.b1 < p.r1) fails.push(`${p.symbol} pool ${p.pair} holds less than its recorded reserves`);
  }
  return { ok: fails.length === 0, fails, pools: reads.pools.length };
}
