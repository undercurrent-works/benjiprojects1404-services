// The Reef MCP tools. Read-and-prepare only: every tool reads public chain 1404 data or builds a link that fills in
// Reef, Nodal or Handshake for the person to check and confirm in their own wallet.
import { ADDR, IF, EXPLORER, KITCHEN_FACTORIES, RPCS, batch, ethCall, decode, one, api, pairs, explorer, rpcHeights } from "./chain.js";
import { isAddr, toUnits, fromUnits, plain, num, priceImpactPct, depth, round, fmtNum, linkSwap, linkAddLiquidity, linkPools, linkOffer, linkHandshake, linkLimit, limitOrder, linkLock, STATUS, GAS_UNITS } from "./lib.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const BURN = new Set([ZERO, "0x000000000000000000000000000000000000dead"]);
const lc = (a) => String(a || "").toLowerCase();
const BDAG = { native: true, address: ADDR.WBDAG, symbol: "BDAG", decimals: 18, ref: "BDAG" };
const NOTE = "Read from BlockDAG chain 1404 (community side). Prices move every block; nothing here is advice.";

// ---------- admin powers (same rules as reefdex.fyi's token check and safety report) ----------
// Standard ERC-20 functions any holder can call on their own tokens, matched by full signature. A function that
// reuses a standard name with other inputs (say burn(address,uint256), which could burn anyone's tokens) counts as
// an admin power instead of being waved through by its name.
export const STD_SIGS = new Set(["approve(address,uint256)", "transfer(address,uint256)", "transferFrom(address,address,uint256)",
  "increaseAllowance(address,uint256)", "decreaseAllowance(address,uint256)", "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
  "burn(uint256)", "burnFrom(address,uint256)", "delegate(address)", "delegateBySig(address,uint256,uint256,uint8,bytes32,bytes32)"]);
const STD_NAMES = new Set([...STD_SIGS].map((s) => s.slice(0, s.indexOf("("))));
// Ownership plumbing (OpenZeppelin Ownable): moving or giving up ownership isn't a power over holders by itself.
const OWNERSHIP_SIGS = new Set(["transferOwnership(address)", "renounceOwnership()"]);
// Tokens whose extra functions were read by hand (Reef's own launches), with what was found.
const REVIEWED = { "0xd95c548b144682f4ef49728944505d8506861b1b": "COOKED: setPool and openPool can only be called by its launch curve, once each (checked by hand)" };
// Names that usually let someone change the rules. Broad on purpose: any setter, role, upgrade or freeze-type function.
const RISKY = /^_?(mint|pause|unpause|freeze|unfreeze|blacklist|blocklist|block|unblock|ban|bot|set|update|change|enable|disable|add|remove|exclude|include|grant|revoke|upgrade|diamondCut|rescue|withdraw|clawback|seize|confiscate|wipe|destroy|recover|sweep|transfer|airdrop|openTrading|lock|unlock|burn)/i;
// Signs of control that a renounced owner() doesn't remove: access roles, a pending owner, upgrade or diamond controls.
const ADMIN_CONTROL = /^(grantRole|revokeRole|getRoleAdmin|DEFAULT_ADMIN_ROLE|pendingOwner|acceptOwnership|upgradeTo|upgradeToAndCall|proxiableUUID|changeAdmin|setImplementation|diamondCut)$/;
const fnSig = (x) => `${x.name}(${(x.inputs || []).map((i) => i.type).join(",")})`;
// Where a proxy keeps the address of its real code: the standard slots (EIP-1967, its beacon and EIP-1822) and
// OpenZeppelin's older one, which Circle's own tokens still use. A value in any of them means an upgradeable proxy.
const PROXY_SLOTS = ["0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  "0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7", "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3"];
// What a contract's own code says about the code it runs. null: it has its own transfer(), or never hands its calls to
// other code. Otherwise it's a proxy: { to } when the address is written into its code and nothing is looked up, so it can
// never change (every shape of minimal clone too), or {} when it has to look the address up somewhere.
function proxyOf(code) {
  let h = (code || "0x").slice(2).toLowerCase();
  if (h.includes("a9059cbb")) return null; // transfer(address,uint256)
  const clone = h.length < 1000 && /73([0-9a-f]{40})5af4/.exec(h); // PUSH20 address, GAS, DELEGATECALL
  if (clone) return { to: "0x" + clone[1] };
  const tail = parseInt(h.slice(-4), 16) * 2 + 4; // the compiler's note at the end is data, not code
  if (tail < h.length && /^a[1-4]/.test(h.slice(-tail))) h = h.slice(0, -tail);
  let hands = false, looks = false;
  const at = new Set();
  for (let i = 0; i < h.length;) {
    const op = parseInt(h.substr(i, 2), 16), n = op >= 0x60 && op <= 0x7f ? (op - 0x5f) * 2 : 0, v = h.substr(i + 2, n);
    i += 2 + n;
    if (op === 0xf4) hands = true; // DELEGATECALL
    if ([0x54, 0x5c, 0xf1, 0xf2, 0xfa].includes(op)) looks = true; // reads storage, or asks another contract
    if (/^(0{24})?[0-9a-f]{40}$/.test(v) && !/f{40}$/.test(v) && BigInt("0x" + v) > 2n ** 80n) at.add(v.slice(-40));
  }
  return !hands ? null : !looks && at.size === 1 ? { to: "0x" + [...at][0] } : {};
}
// true = its code can be replaced, false = it can't, "hidden" = a proxy whose real code we can't find, null = a node didn't
// answer. implementation(addr) returns the address the token says it runs, or null.
export async function proxyState(a, getCode, getSlot, implementation) {
  const [code, ...vals] = await Promise.all([getCode(a), ...PROXY_SLOTS.map((sl) => getSlot(a, sl))]);
  if (!code || vals.some((v) => !v)) return null;
  const own = proxyOf(code);
  if (own && own.to) return false;
  if (vals.some((v) => BigInt(v) !== 0n)) return true;
  if (!own) return false;
  const to = await implementation(a).catch(() => null);
  return to && BigInt(to) !== 0n ? true : "hidden";
}
// abi: verified ABI; owner / pendingOwner: addresses read from the chain or null; proxy: true, false, or null (couldn't read);
// token: the token's address, for the hand-reviewed list.
// Returns [state, text] lines. Wording says only what was checked: a clean result is "none found", not "none exist".
export function adminLines(abi, owner, pendingOwner, proxy, burnSet, token) {
  const lines = [];
  const fns = (abi || []).filter((x) => x.type === "function");
  if (proxy === true) lines.push(["warn", "Upgradeable contract: whoever controls the upgrade can change its code"]);
  else if (proxy === null) lines.push(["na", "Upgradeable or not: couldn't check"]);
  else if (proxy === "hidden") lines.push(["bad", "Proxy with hidden code: it runs another contract's code that can't be found, so nobody can check what it does"]);
  if (!fns.length) { lines.push(["na", "Admin powers: the verified code lists no functions, so they couldn't be checked"]); return lines; }
  const extra = fns.filter((x) => x.stateMutability !== "view" && x.stateMutability !== "pure" && !STD_SIGS.has(fnSig(x)) && !OWNERSHIP_SIGS.has(fnSig(x)));
  const risky = [...new Set(extra.filter((x) => (STD_NAMES.has(x.name) || RISKY.test(x.name)) && !/^renounce/i.test(x.name)).map((x) => x.name))];
  const control = [...new Set(fns.filter((x) => ADMIN_CONTROL.test(x.name)).map((x) => x.name))];
  const isBurn = (a) => !!a && burnSet.has(a.toLowerCase());
  const renounced = isBurn(owner) && !(pendingOwner && !isBurn(pendingOwner));
  const list = (a, n) => a.slice(0, n).join(", ") + (a.length > n ? "…" : "");
  const reviewed = token && REVIEWED[String(token).toLowerCase()];
  if (reviewed && !control.length && proxy === false) lines.push(["ok", reviewed]);
  else if (!risky.length) lines.push(["ok", extra.length ? "No mint, pause, blocklist, fee or other admin functions found" : "Plain token: only standard ERC-20 functions found"]);
  else if (renounced && !control.length) lines.push(["ok", `Owner renounced: owner-only functions (${list(risky, 3)}) can't be used. Functions anyone can call aren't covered by this check`]);
  else if (control.length) lines.push(["warn", `Admin roles or upgrade controls (${list(control, 3)}): someone may still change the rules${renounced ? ", even with owner renounced" : ""}`]);
  else lines.push(["warn", `${owner ? "Owner can call" : "Admin functions, check who can call them"}: ${list(risky, 4)}`]);
  return lines;
}

// ---------- tokens ----------
async function tokenMeta(addr) {
  const a = lc(addr);
  const [s, d] = await batch([ethCall(a, IF.erc20, "symbol"), ethCall(a, IF.erc20, "decimals")]);
  const sym = decode(IF.erc20, "symbol", s)?.[0];
  const dec = decode(IF.erc20, "decimals", d)?.[0];
  if (dec === undefined || dec === null) throw new Error(`${addr} doesn't look like a token on chain 1404 (no decimals())`);
  return { native: false, address: a, symbol: sym || a.slice(0, 8), decimals: Number(dec), ref: a };
}
export async function resolveToken(ref) {
  const r = String(ref || "").trim();
  if (!r) throw new Error("token is required: BDAG, a symbol listed on Reef (e.g. REEF), or a 0x address");
  const l = r.toLowerCase();
  if (l === "bdag" || l === "native") return { ...BDAG };
  if (l === "wbdag" || l === ADDR.WBDAG) return { native: false, address: ADDR.WBDAG, symbol: "WBDAG", decimals: 18, ref: ADDR.WBDAG };
  const list = await pairs().catch(() => []);
  if (isAddr(r)) {
    const p = list.find((x) => lc(x.token) === l);
    return p ? { native: false, address: l, symbol: p.symbol, decimals: Number(p.decimals), ref: l } : tokenMeta(l);
  }
  const hits = list.filter((x) => lc(x.symbol) === l);
  if (hits.length === 1) return { native: false, address: lc(hits[0].token), symbol: hits[0].symbol, decimals: Number(hits[0].decimals), ref: hits[0].symbol };
  if (hits.length > 1) throw new Error(`More than one Reef token is called ${r}: ${hits.map((h) => h.token).join(", ")}. Use the address.`);
  throw new Error(`No token called "${r}" has a pool on Reef. Use its 0x address, or reef_top_pools to see what's listed.`);
}

async function getPairs(list) { // list of [a, b] → pair address or null
  const res = await batch(list.map(([a, b]) => ethCall(ADDR.FACTORY, IF.factory, "getPair", [a, b])));
  return res.map((h) => { const p = decode(IF.factory, "getPair", h)?.[0]; return p && lc(p) !== ZERO ? lc(p) : null; });
}
async function reserves(pairAddrs) { // → [{ pair, token0, r0, r1, supply }]
  const calls = [];
  for (const p of pairAddrs) calls.push(ethCall(p, IF.pair, "token0"), ethCall(p, IF.pair, "getReserves"), ethCall(p, IF.pair, "totalSupply"));
  const res = await batch(calls);
  return pairAddrs.map((p, i) => {
    const t0 = decode(IF.pair, "token0", res[i * 3])?.[0], rs = decode(IF.pair, "getReserves", res[i * 3 + 1]), ts = decode(IF.pair, "totalSupply", res[i * 3 + 2])?.[0];
    return { pair: p, token0: lc(t0), r0: rs ? rs[0] : 0n, r1: rs ? rs[1] : 0n, supply: ts ?? 0n };
  });
}
const sideReserves = (rv, tokenIn) => (lc(tokenIn) === rv.token0 ? [rv.r0, rv.r1] : [rv.r1, rv.r0]);

// Best Reef path: direct pool, else through WBDAG.
async function reefPath(a, b) {
  if (lc(a) === lc(b)) throw new Error("from and to are the same token");
  const [direct, viaA, viaB] = await getPairs([[a, b], [a, ADDR.WBDAG], [ADDR.WBDAG, b]]);
  if (direct) return { path: [a, b], pools: [direct] };
  if (lc(a) !== ADDR.WBDAG && lc(b) !== ADDR.WBDAG && viaA && viaB) return { path: [a, ADDR.WBDAG, b], pools: [viaA, viaB] };
  return null;
}

// ---------- tool bodies ----------
async function reefQuote({ from, to, amount }) {
  const [tin, tout] = await Promise.all([resolveToken(from), resolveToken(to)]);
  if (tin.native && tout.native) throw new Error("from and to are both BDAG");
  if ((tin.native && tout.address === ADDR.WBDAG) || (tout.native && tin.address === ADDR.WBDAG)) return { note: "BDAG and WBDAG are 1:1: wrapping or unwrapping, no pool and no price impact.", you_pay: `${amount} ${tin.symbol}`, you_get: `${amount} ${tout.symbol}` };
  const amt = toUnits(amount, tin.decimals);
  const route = await reefPath(tin.address, tout.address);
  if (!route) return { found: false, message: `Reef has no pool route from ${tin.symbol} to ${tout.symbol}. Try nodal_route (it also checks other exchanges on chain 1404).`, reef_pools: linkPools() };
  const [amountsHex] = await batch([ethCall(ADDR.ROUTER, IF.router, "getAmountsOut", [amt, route.path])]);
  const amounts = decode(IF.router, "getAmountsOut", amountsHex)?.[0];
  if (!amounts) throw new Error("Reef's router couldn't quote this (the amount may be larger than the pool)");
  const out = amounts[amounts.length - 1];
  const rvs = await reserves(route.pools);
  const decs = [tin.decimals, ...(route.path.length === 3 ? [18] : []), tout.decimals];
  const hops = rvs.map((rv, i) => { const [ri, ro] = sideReserves(rv, route.path[i]); return { reserveIn: num(ri, decs[i]), reserveOut: num(ro, decs[i + 1]) }; });
  const impact = priceImpactPct(num(amt, tin.decimals), num(out, tout.decimals), hops);
  const minOut = (out * 995n) / 1000n;
  const warn = impact === null ? null : impact >= 15 ? "Very high price impact: this trade moves the pool a lot. Consider a smaller amount or a Handshake OTC offer." : impact >= 5 ? "High price impact: consider a smaller amount." : null;
  return {
    venue: "Reef DEX (chain 1404)", route: [tin.symbol, ...(route.path.length === 3 ? ["WBDAG"] : []), tout.symbol].join(" → "),
    you_pay: `${fromUnits(amt, tin.decimals)} ${tin.symbol}`, you_get: `${fromUnits(out, tout.decimals)} ${tout.symbol}`,
    minimum_at_0_5pct_slippage: `${fromUnits(minOut, tout.decimals)} ${tout.symbol}`,
    price: `1 ${tin.symbol} ≈ ${fmtNum(num(out, tout.decimals) / num(amt, tin.decimals), 8)} ${tout.symbol}`,
    price_impact_pct: impact === null ? null : round(impact, 3), pool_fee: `0.30% per pool (${route.pools.length} pool${route.pools.length > 1 ? "s" : ""})`,
    ...(warn ? { warning: warn } : {}),
    open_in_reef: linkSwap("reef", tin.ref, tout.ref, plain(amt, tin.decimals)), note: NOTE,
  };
}

async function topPools({ sort = "liquidity", limit = 10 }) {
  const [pl, tk] = await Promise.all([api("/pairs"), api("/tickers", 120000).catch(() => null)]);
  const ticks = new Map((tk?.tickers || []).map((t) => [lc(t.pair), t]));
  let rows = (pl.pairs || []).map((p) => {
    const t = ticks.get(lc(p.pair)) || {};
    return { symbol: p.symbol, name: p.name, token: p.token, pool: p.pair, liquidity_bdag: Number(p.liquidityBDAG), volume_24h_bdag: t.volume24hBDAG != null ? Number(t.volume24hBDAG) : null,
      swaps_24h: t.swaps24h ?? null, price_bdag: p.priceBDAG, change_24h_pct: t.change24hPct ?? null, lp_locked_or_burned_pct: p.lpLockedOrBurnedPct, swap: linkSwap("reef", "BDAG", p.token) };
  });
  const key = sort === "volume" ? "volume_24h_bdag" : sort === "change" ? "change_24h_pct" : "liquidity_bdag";
  rows.sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity));
  const n = Math.max(1, Math.min(50, Number(limit) || 10));
  const total = rows.reduce((s, r) => s + (r.liquidity_bdag || 0), 0);
  rows = rows.slice(0, n).map((r, i) => ({ rank: i + 1, ...r, liquidity_bdag: round(r.liquidity_bdag, 6), volume_24h_bdag: r.volume_24h_bdag === null ? null : round(r.volume_24h_bdag, 6) }));
  return { sorted_by: key, pools_on_reef: (pl.pairs || []).length, total_liquidity_bdag: round(total, 6), data_updated: pl.updated, pools: rows,
    note: "BDAG pools only. Liquidity counts both sides in BDAG. 24h volume is the BDAG side of each swap. " + NOTE };
}

async function poolDepth({ token }) {
  const t = await resolveToken(token);
  if (t.native || t.address === ADDR.WBDAG) throw new Error("give the other token of a BDAG pool, e.g. REEF");
  const [pair] = await getPairs([[t.address, ADDR.WBDAG]]);
  if (!pair) return { found: false, message: `${t.symbol} has no BDAG pool on Reef.` };
  const [rv] = await reserves([pair]);
  const [rB, rT] = rv.token0 === ADDR.WBDAG ? [rv.r0, rv.r1] : [rv.r1, rv.r0];
  const x = num(rB, 18), y = num(rT, t.decimals);
  const price = x / y;
  const levels = [0.01, 0.02, 0.05, 0.1].map((p) => {
    const d = depth(x, y, p);
    return { move_pct: p * 100, buy_to_push_price_up: `${fmtNum(d.buyBdag, 2)} BDAG`, sell_to_push_price_down: `${fmtNum(d.sellToken, 4)} ${t.symbol} (≈ ${fmtNum(d.sellToken * price, 2)} BDAG)` };
  });
  return { pool: pair, pair: `${t.symbol} / BDAG`, reserves: { BDAG: fromUnits(rB, 18, 4), [t.symbol]: fromUnits(rT, t.decimals, 6) },
    price: `1 ${t.symbol} ≈ ${fmtNum(price, 8)} BDAG`, liquidity_bdag: fmtNum(2 * x, 2), depth: levels,
    explain: "How much a single trade must be to move this pool's price by each amount, including Reef's 0.30% fee.", open_in_reef: linkSwap("reef", "BDAG", t.ref), note: NOTE };
}

async function hsOffers(ids) {
  const calls = []; for (const id of ids) calls.push(ethCall(ADDR.HANDSHAKE, IF.hs, "getOffer", [id]), ethCall(ADDR.HANDSHAKE, IF.hs, "offerReady", [id]));
  const res = await batch(calls);
  return ids.map((id, i) => { const o = decode(IF.hs, "getOffer", res[i * 2])?.[0]; const ready = decode(IF.hs, "offerReady", res[i * 2 + 1])?.[0]; return o ? { id, o, ready: ready ?? null } : null; }).filter(Boolean);
}
async function describeOffers(list) {
  const toks = [...new Set(list.map((x) => lc(x.o.token)))];
  const metas = new Map(await Promise.all(toks.map(async (a) => [a, await resolveToken(a).catch(() => ({ symbol: a.slice(0, 8), decimals: 18, address: a }))])));
  const now = Date.now() / 1000;
  return list.map(({ id, o, ready }) => {
    const m = metas.get(lc(o.token)); const tokAmt = fromUnits(o.amountToken, m.decimals), bdag = fromUnits(o.amountNative, 18);
    const status = STATUS[Number(o.status)] || "None"; const expired = Number(o.expiresAt) > 0 && Number(o.expiresAt) < now;
    return { id, status: status === "Open" && expired ? "Expired" : status, maker: o.maker,
      maker_gives: o.makerGivesNative ? `${bdag} BDAG` : `${tokAmt} ${m.symbol}`, maker_wants: o.makerGivesNative ? `${tokAmt} ${m.symbol}` : `${bdag} BDAG`,
      token: o.token, price: `1 ${m.symbol} = ${fmtNum(num(o.amountNative, 18) / num(o.amountToken, m.decimals), 8)} BDAG`,
      who_can_fill: lc(o.taker) === ZERO ? "anyone" : `only ${o.taker}`, expires: Number(o.expiresAt) ? new Date(Number(o.expiresAt) * 1000).toISOString() : "never",
      maker_still_funded_and_approved: status === "Open" && !expired ? ready : null, fee_bps: Number(o.feeBpsAtCreation), open_in_handshake: linkOffer(id) };
  });
}

async function positions({ address }) {
  if (!isAddr(address)) throw new Error("address must be a 0x address on chain 1404");
  const a = lc(address);
  const list = await pairs();
  const calls = [{ method: "eth_getBalance", params: [a, "latest"] }, ethCall(ADDR.WBDAG, IF.erc20, "balanceOf", [a]), ethCall(ADDR.HANDSHAKE, IF.hs, "totalOffers"), ethCall(ADDR.LOCK, IF.lock, "locksForOwner", [a])];
  for (const p of list) calls.push(ethCall(p.token, IF.erc20, "balanceOf", [a]), ethCall(p.pair, IF.pair, "balanceOf", [a]), ethCall(p.pair, IF.pair, "totalSupply"));
  const res = await batch(calls);
  // A read that came back empty is a gap, not a zero balance: it's listed in could_not_read.
  const unread = [];
  const got = (v, what) => { if (v === undefined || v === null) { unread.push(what); return 0n; } return v; };
  const bdag = res[0] ? BigInt(res[0]) : got(null, "BDAG balance");
  const wbdag = got(decode(IF.erc20, "balanceOf", res[1])?.[0], "WBDAG balance");
  const offersRead = decode(IF.hs, "totalOffers", res[2])?.[0];
  if (offersRead === undefined) unread.push("Handshake offers");
  const totalOffers = Number(offersRead ?? 0n);
  const locksRead = decode(IF.lock, "locksForOwner", res[3])?.[0];
  if (locksRead === undefined) unread.push("Reef Lock locks");
  // The lock contract keeps old ids in a previous owner's list after a transfer, so ids are deduped here and each
  // lock is checked against its current owner below.
  const lockIds = [...new Map((locksRead || []).map((id) => [String(id), id])).values()];
  const tokens = [], lp = [];
  list.forEach((p, i) => {
    const bal = got(decode(IF.erc20, "balanceOf", res[4 + i * 3])?.[0], `${p.symbol} balance`);
    const lpBal = got(decode(IF.pair, "balanceOf", res[5 + i * 3])?.[0], `${p.symbol} / BDAG LP balance`);
    const sup = decode(IF.pair, "totalSupply", res[6 + i * 3])?.[0] ?? 0n;
    const dec = Number(p.decimals);
    if (bal > 0n) tokens.push({ symbol: p.symbol, token: p.token, balance: fromUnits(bal, dec), value_bdag_at_pool_price: p.priceBDAG ? round(num(bal, dec) * p.priceBDAG, 6) : null });
    if (lpBal > 0n && sup > 0n) {
      const share = num(lpBal, 18) / num(sup, 18);
      lp.push({ pool: `${p.symbol} / BDAG`, pair: p.pair, share_pct: round(share * 100, 4), bdag_side: fmtNum(Number(p.reserveBDAG) * share, 4), token_side: `${fmtNum(Number(p.reserveToken) * share, 4)} ${p.symbol}`, remove: linkPools() });
    }
  });
  // Handshake: offers made by this address that are still open, and private offers waiting for it.
  const ids = []; for (let id = totalOffers; id >= 1 && ids.length < 400; id--) ids.push(id);
  const offers = (await hsOffers(ids)).filter(({ o }) => Number(o.status) === 1 && (lc(o.maker) === a || lc(o.taker) === a));
  const desc = await describeOffers(offers);
  // Reef Lock
  const lockRes = await batch(lockIds.map((id) => ethCall(ADDR.LOCK, IF.lock, "getLock", [id])));
  const now = Date.now() / 1000;
  const locks = [];
  for (let i = 0; i < lockIds.length; i++) {
    const L = decode(IF.lock, "getLock", lockRes[i])?.[0];
    if (!L) { unread.push(`Reef Lock #${lockIds[i]}`); continue; }
    if (L.withdrawn || lc(L.owner) !== a) continue; // withdrawn, or since passed to someone else
    const isLp = list.find((p) => lc(p.pair) === lc(L.token)); const tok = isLp ? null : list.find((p) => lc(p.token) === lc(L.token));
    const dec = isLp ? 18 : tok ? Number(tok.decimals) : 18;
    locks.push({ id: Number(lockIds[i]), what: isLp ? `${isLp.symbol} / BDAG LP` : tok ? tok.symbol : L.token, amount: fromUnits(L.amount, dec), unlocks: new Date(Number(L.unlockTime) * 1000).toISOString(), withdrawable_now: Number(L.unlockTime) <= now, manage: linkLock(L.token) });
  }
  return { address: a, bdag: fromUnits(bdag, 18, 4), wbdag: fromUnits(wbdag, 18, 4), tokens, liquidity_positions: lp,
    handshake_open_offers: desc.filter((d) => lc(d.maker) === a), handshake_offers_waiting_for_you: desc.filter((d) => lc(d.maker) !== a), reef_lock: locks,
    complete: !unread.length, could_not_read: unread,
    explorer: `${EXPLORER}/address/${address}`, note: (unread.length ? "Some reads failed (see could_not_read): those items may be missing or shown as zero, so this is not a full picture. " : "") +
      "Tokens listed are those with a BDAG pool on Reef. Handshake: the 400 most recent v4.1 offers. " + NOTE };
}

async function tokenSafety({ token }) {
  const t = await resolveToken(token);
  if (t.native) return { token: "BDAG", summary: "ok", checks: [["ok", "BDAG is the chain's own coin, not a token contract"]] };
  const a = t.address;
  const [pool, sc] = await Promise.all([
    api("/pairs/" + a).catch(() => undefined),
    explorer(`/smart-contracts/${a}`).catch(() => undefined),
  ]);
  const kit = await batch(KITCHEN_FACTORIES.map((k) => ({ method: "eth_call", params: [{ to: k.addr, data: "0x5819ad16" + a.slice(2).padStart(64, "0") }, "latest"] }))).catch(() => []);
  const kitchen = KITCHEN_FACTORIES.find((k, i) => kit[i] && kit[i] !== "0x" && BigInt(kit[i]) === 1n);
  const items = [];
  const verified = sc === undefined ? null : !!(sc && sc.is_verified);
  if (kitchen) { items.push(["ok", `Made by ${kitchen.name}: standard verified token code`], ["ok", "No mint, pause, blocklist or fee functions"]); }
  else if (verified === null) items.push(["na", "Source code: the explorer didn't answer"]);
  else if (!verified) items.push(["bad", "Source code not verified: nobody can check what it does"]);
  else {
    const abi = sc.abi || [];
    const has = (n) => abi.some((x) => x.name === n && x.type === "function");
    const reads = await batch([
      { method: "eth_call", params: [{ to: a, data: "0x8da5cb5b" }, "latest"] },
      { method: "eth_call", params: [{ to: a, data: "0xe30c3978" }, "latest"] },
    ]).catch(() => null);
    const addrOf = (o) => (o && o.length === 66 ? "0x" + o.slice(26) : null);
    const owner = has("owner") && reads ? addrOf(reads[0]) : null;
    const pending = has("pendingOwner") && reads ? addrOf(reads[1]) : null;
    const one = async (method, params) => (await batch([{ method, params }]))[0];
    // The code and the four slots go out as one request.
    const pre = await batch([{ method: "eth_getCode", params: [a, "latest"] }, ...PROXY_SLOTS.map((sl) => ({ method: "eth_getStorageAt", params: [a, sl, "latest"] }))]).catch(() => null);
    const proxy = !pre ? null : await proxyState(a, async () => pre[0], async (x, sl) => pre[1 + PROXY_SLOTS.indexOf(sl)],
      async (x) => addrOf(await one("eth_call", [{ to: x, data: "0x5c60da1b" }, "latest"]))).catch(() => null);
    items.push(["ok", "Source code verified"], ...adminLines(abi, owner, pending, proxy, BURN, a));
  }
  // Transfer tax settings
  const NO_TAX = new Set(["0xb7a1e198767bf0fd4c1c3805b9757369e1c3f416", "0x17aee3eeda0d12e3a6a9a6078d028b88f9c91752", "0xd95c548b144682f4ef49728944505d8506861b1b"]);
  if (!NO_TAX.has(a) && !kitchen) {
    const G = ["taxFee", "_taxFee", "buyTax", "sellTax", "_buyTax", "_sellTax", "buyFee", "sellFee", "transferTax", "transferFee", "totalFees", "buyTotalFees", "sellTotalFees", "_liquidityFee", "liquidityFee", "marketingFee", "taxRate", "feePercent",
      "buyFeeBps", "sellFeeBps", "feeBps", "taxBps", "buyTaxBps", "sellTaxBps", "transferFeeBps", "transferTaxBps"];
    const { Interface } = await import("ethers");
    const ti = new Interface(G.map((n) => `function ${n}() view returns (uint256)`));
    // totalSupply() goes first as a probe: every token has it, so no answer means the node isn't answering, and the
    // empty results that follow can't be read as "no tax".
    const rr = await batch([{ method: "eth_call", params: [{ to: a, data: "0x18160ddd" }, "latest"] },
      ...G.map((n) => ({ method: "eth_call", params: [{ to: a, data: ti.encodeFunctionData(n) }, "latest"] }))]).catch(() => null);
    const r = rr && rr[0] && rr[0].length === 66 ? rr.slice(1) : null;
    if (!r) items.push(["na", "Transfer tax: couldn't check"]);
    else {
      const val = (i) => (r[i] && r[i].length === 66 ? BigInt(r[i]) : 0n);
      const hit = G.find((n, i) => val(i) > 0n && val(i) < 10n ** 6n), odd = G.find((n, i) => val(i) >= 10n ** 6n);
      items.push(hit ? ["bad", `Transfer tax setting found (${hit}): you may get less than quoted, and selling through Reef can fail`]
        : odd ? ["warn", `Fee setting with an unusual value (${odd}): it may be a transfer tax on another scale, so test with a small amount`]
        : ["ok", "Transfer tax 0% (no fee settings found)"]);
    }
  } else items.push(["ok", "Transfer tax 0%"]);
  // LP lock
  if (pool && pool.token) {
    const pct = Number(pool.lpLockedOrBurnedPct || 0);
    const until = (pool.lpHolders || []).map((h) => Number(h.until || 0)).filter((d) => d > Date.now() / 1000).sort((x, y) => x - y)[0];
    const day = until ? new Date(until * 1000).toISOString().slice(0, 10) : "";
    const p = pct >= 10 ? pct.toFixed(0) : pct.toFixed(1);
    items.push(pct >= 50 ? ["ok", `LP ${p}% locked or burned${day ? `, first unlock ${day}` : ""}`] : pct > 0 ? ["warn", `Only ${p}% of the LP locked or burned: the rest can be pulled`] : ["bad", "LP not locked: the liquidity can be removed at any time"]);
    items.push(["info", `Reef pool: ${fmtNum(Number(pool.liquidityBDAG), 2)} BDAG liquidity, 24h volume ${pool.volume24hBDAG != null ? fmtNum(Number(pool.volume24hBDAG), 2) : "?"} BDAG`]);
  } else if (pool === null) items.push(["info", "No BDAG pool on Reef, so no LP lock to check"]);
  else items.push(["na", "LP lock: couldn't check just now"]);
  // "ok" only when every check ran: a check that couldn't run makes the summary "incomplete", never a pass.
  const summary = items.some((x) => x[0] === "bad") ? "bad" : items.some((x) => x[0] === "warn") ? "caution" : items.some((x) => x[0] === "na") ? "incomplete" : "ok";
  return { token: t.symbol, address: a, summary, checks: items.map(([status, text]) => ({ status, text })), full_report: `https://reefdex.fyi/pairs/?token=${a}`, explorer: `${EXPLORER}/token/${a}`,
    note: "Automated checks only: they can miss things. Not a security audit and not advice." };
}

async function nodalRoute({ from, to, amount }) {
  const [tin, tout] = await Promise.all([resolveToken(from), resolveToken(to)]);
  if (tin.address === tout.address) throw new Error("from and to are the same token");
  const amt = toUnits(amount, tin.decimals);
  const paths = [[tin.address, tout.address]];
  if (tin.address !== ADDR.WBDAG && tout.address !== ADDR.WBDAG) paths.push([tin.address, ADDR.WBDAG, tout.address]);
  const res = await batch([ethCall(ADDR.NODAL, IF.nodal, "feeBps"), ethCall(ADDR.NODAL, IF.nodal, "paused"), ...paths.map((p) => ethCall(ADDR.NODAL, IF.nodal, "quoteAll", [amt, p]))]);
  const feeBps = Number(decode(IF.nodal, "feeBps", res[0])?.[0] ?? 0), paused = decode(IF.nodal, "paused", res[1])?.[0] ?? null;
  const quotes = [];
  paths.forEach((p, i) => { const q = decode(IF.nodal, "quoteAll", res[2 + i]); if (!q) return; q.ids.forEach((id, k) => { if (q.netOuts[k] > 0n) quotes.push({ id, path: p, gross: q.grossOuts[k], fee: q.fees[k], net: q.netOuts[k] }); }); });
  if (!quotes.length) return { found: false, message: `No exchange on Nodal can route ${tin.symbol} → ${tout.symbol} for that amount.`, nodal: linkSwap("nodal", tin.ref, tout.ref, plain(amt, tin.decimals)) };
  const ids = [...new Set(quotes.map((q) => q.id))];
  const names = await batch(ids.map((id) => ethCall(ADDR.NODAL, IF.nodal, "sources", [id])));
  const nameOf = new Map(ids.map((id, i) => [id, decode(IF.nodal, "sources", names[i])?.name || id.slice(0, 10)]));
  quotes.sort((a, b) => (b.net > a.net ? 1 : b.net < a.net ? -1 : 0));
  const best = quotes[0];
  return { best: { exchange: nameOf.get(best.id), route: best.path.length === 3 ? `${tin.symbol} → WBDAG → ${tout.symbol}` : `${tin.symbol} → ${tout.symbol}`, you_get: `${fromUnits(best.net, tout.decimals)} ${tout.symbol}` },
    all_routes: quotes.map((q) => ({ exchange: nameOf.get(q.id), hops: q.path.length - 1, you_get: `${fromUnits(q.net, tout.decimals)} ${tout.symbol}`, nodal_fee: `${fromUnits(q.fee, tout.decimals)} ${tout.symbol}` })),
    you_pay: `${fromUnits(amt, tin.decimals)} ${tin.symbol}`, nodal_fee_bps: feeBps, router_paused: paused, open_in_nodal: linkSwap("nodal", tin.ref, tout.ref, plain(amt, tin.decimals)), note: NOTE };
}

async function handshakeOffers({ id, token, limit = 20, include_closed = false }) {
  const [tot, fee, paused] = await batch([ethCall(ADDR.HANDSHAKE, IF.hs, "totalOffers"), ethCall(ADDR.HANDSHAKE, IF.hs, "feeBps"), ethCall(ADDR.HANDSHAKE, IF.hs, "paused")]);
  const total = Number(decode(IF.hs, "totalOffers", tot)?.[0] ?? 0n);
  const meta = { contract: ADDR.HANDSHAKE, version: "v4.1 (offers never hold funds; both sides settle in one transaction)", fee_bps: Number(decode(IF.hs, "feeBps", fee)?.[0] ?? 0), paused: decode(IF.hs, "paused", paused)?.[0] ?? null, total_offers: total };
  if (id !== undefined && id !== null && id !== "") {
    const n = Number(id); if (!Number.isInteger(n) || n < 1 || n > total) throw new Error(`offer id must be between 1 and ${total}`);
    const [d] = await describeOffers(await hsOffers([n]));
    return { ...meta, offer: d };
  }
  let tf = null; if (token) tf = (await resolveToken(token)).address;
  const ids = []; for (let k = total; k >= 1 && ids.length < 300; k--) ids.push(k);
  let list = (await hsOffers(ids)).filter(({ o }) => (include_closed || Number(o.status) === 1) && (!tf || lc(o.token) === tf));
  list = list.slice(0, Math.max(1, Math.min(50, Number(limit) || 20)));
  const offers = (await describeOffers(list)).filter((d) => include_closed || d.status === "Open");
  return { ...meta, showing: offers.length, offers, note: "Most recent first. maker_still_funded_and_approved=false means the maker no longer holds or has approved their side, so a fill would fail." };
}

async function chainStatus() {
  const hs = await rpcHeights(5000);
  const top = Math.max(...hs.map((x) => x.height ?? -1));
  let age = null, ts = null;
  if (top > 0) { const b = await one("eth_getBlockByNumber", ["0x" + top.toString(16), false]).catch(() => null); if (b) { ts = Number(BigInt(b.timestamp)); age = Math.round(Date.now() / 1000 - ts); } }
  const gp = await one("eth_gasPrice", []).catch(() => null);
  const state = top < 0 ? "down" : age !== null && age > 180 ? "stalled" : hs.filter((x) => x.height !== null).length < 2 ? "degraded" : "ok";
  return { chain: "BlockDAG chain 1404 (community side)", status: state, latest_block: top > 0 ? top : null, latest_block_time: ts ? new Date(ts * 1000).toISOString() : null, seconds_since_last_block: age,
    gas_price_gwei: gp ? round(Number(BigInt(gp)) / 1e9, 6) : null,
    rpcs: hs.map((x) => ({ url: x.url, answering: x.height !== null, behind_by_blocks: x.height !== null && top > 0 ? top - x.height : null, ms: x.ms })),
    advice: state === "stalled" ? "No new block for a few minutes: transactions will wait. Better not to trade until blocks resume." : state === "down" ? "No public node is answering." : state === "degraded" ? "Only one node is answering; results may be stale." : "Chain looks healthy." };
}

async function prepare({ action, from, to, amount, token, offer_id, side, price }) {
  const gp = await one("eth_gasPrice", []).catch(() => null);
  const gas = (k) => (gp ? `about ${fmtNum((Number(BigInt(gp)) * GAS_UNITS[k]) / 1e18, 8)} BDAG in gas` : "gas: tiny on chain 1404");
  const sign = "Nothing is signed or sent: the link opens the app with the form filled in. Check it, then confirm in your own wallet.";
  switch (action) {
    case "swap": case "nodal_swap": {
      const [tin, tout] = await Promise.all([resolveToken(from), resolveToken(to)]);
      if (amount !== undefined) toUnits(amount, tin.decimals);
      const site = action === "swap" ? "reef" : "nodal";
      return { action, url: linkSwap(site, tin.ref, tout.ref, amount), steps: [`Open the link (${site === "reef" ? "Reef" : "Nodal"}) and connect your wallet on chain 1404`, ...(tin.native ? [] : [`Approve ${tin.symbol} for the exact amount if asked`]), "Check the quote, price impact and minimum received", "Confirm the swap in your wallet"], estimated_cost: gas(action), safety: sign };
    }
    case "add_liquidity": {
      const t = await resolveToken(token); if (t.native) throw new Error("token is the non-BDAG side of the pool, e.g. REEF");
      return { action, url: linkAddLiquidity(t.address), steps: ["Open the link: Reef's Add liquidity opens with BDAG and " + t.symbol + " filled in", "Enter one amount; Reef fills the other at the pool price", `Approve ${t.symbol} if asked, then confirm`], estimated_cost: gas("add_liquidity"), risk: "Providing liquidity can lose value against holding (impermanent loss).", safety: sign };
    }
    case "remove_liquidity": {
      const t = token ? await resolveToken(token) : null;
      return { action, url: linkPools(), steps: ["Open Reef's Pools tab and choose Remove", t ? `Pick the ${t.symbol} / BDAG pool` : "Pick the pool", "Choose how much (25 / 50 / 100%), approve the LP token if asked, then confirm"], estimated_cost: gas("remove_liquidity"), safety: sign };
    }
    case "fill_offer": {
      const n = Number(offer_id); if (!Number.isInteger(n) || n < 1) throw new Error("offer_id must be a Handshake offer number");
      const { offer } = await handshakeOffers({ id: n });
      const warning = offer.status !== "Open" ? `This offer is ${offer.status}: it can't be filled.` : offer.maker_still_funded_and_approved === false ? "The maker no longer holds or has approved their side, so a fill would fail right now." : null;
      return { action, offer, ...(warning ? { warning } : {}), url: linkOffer(n), steps: ["Open the link: Handshake shows this offer at the top", "Check both amounts and the maker", "Approve the token if you pay in a token, then press Fill and confirm"], estimated_cost: gas("fill_offer"), safety: sign };
    }
    case "create_offer":
      return { action, url: linkHandshake(), steps: ["Open Handshake and connect your wallet", "Choose what you give and what you want, the amounts, and optionally a private taker and expiry", "Your side stays in your wallet (covered by an approval) until someone fills", "Share the offer link it gives you"], estimated_cost: gas("create_offer"), safety: sign };
    case "limit_order": {
      const t = await resolveToken(token); if (t.native || t.address === ADDR.WBDAG) throw new Error("token is the one you want to buy or sell for BDAG, e.g. REEF");
      const o = limitOrder(side, amount, price, t.decimals), tok = plain(o.token, t.decimals), bdag = plain(o.bdag, 18);
      // The pool's price now, so the person can see how far away their price is. No pool, or no answer: left out.
      const pool = await (async () => {
        const [pair] = await getPairs([[t.address, ADDR.WBDAG]]); if (!pair) return null;
        const [rv] = await reserves([pair]), [rB, rT] = rv.token0 === ADDR.WBDAG ? [rv.r0, rv.r1] : [rv.r1, rv.r0];
        const now = num(rB, 18) / num(rT, t.decimals); return now > 0 && Number.isFinite(now) ? now : null;
      })().catch(() => null);
      const off = pool ? (Number(price) / pool - 1) * 100 : null, worse = off !== null && (side === "buy" ? off > 0.5 : off < -0.5);
      return { action, you_give: side === "buy" ? `${bdag} BDAG` : `${tok} ${t.symbol}`, you_get: side === "buy" ? `${tok} ${t.symbol}` : `${bdag} BDAG`,
        limit_price: `1 ${t.symbol} = ${price} BDAG`, ...(pool ? { pool_price_now: `1 ${t.symbol} ≈ ${fmtNum(pool, 8)} BDAG`, your_price_vs_pool: `${Math.abs(off) < 0.05 ? "the same" : `${Math.abs(off).toFixed(1)}% ${off > 0 ? "above" : "below"}`}` } : {}),
        ...(worse ? { warning: side === "buy" ? "This price is above the pool's: a plain swap on Reef buys it cheaper right now." : "This price is below the pool's: a plain swap on Reef sells it for more right now." } : {}),
        url: linkLimit(t.address, side, tok, bdag), steps: ["Open the link: Handshake opens with both amounts filled in", "Check them and connect your wallet on chain 1404", ...(side === "sell" ? [`Approve ${t.symbol} for the exact amount if asked`] : ["Handshake turns your BDAG into WBDAG in one click if needed (always 1 for 1), then approve the exact amount"]), "Press Create offer and confirm"],
        how_it_fills: "Another trader has to take it. It doesn't fill by itself when the pool reaches this price, and it may never fill. It stays open until you cancel it, unless you pick an end date. Handshake's fee is shown before you sign.",
        estimated_cost: gas("create_offer"), safety: sign };
    }
    case "lock": {
      const t = token ? await resolveToken(token).catch(() => null) : null;
      const addr = t && !t.native ? t.address : isAddr(token) ? lc(token) : null;
      return { action, url: linkLock(addr), steps: ["Open Reef Lock", "Pick the LP or token and the amount", "Choose an unlock date (30 days to 10 years); the lock can be extended but never shortened", "Approve, then confirm"], estimated_cost: gas("lock"), safety: sign };
    }
    default: throw new Error("action must be one of: swap, nodal_swap, add_liquidity, remove_liquidity, fill_offer, create_offer, limit_order, lock");
  }
}

// ---------- tool list ----------
const tokenProp = (d) => ({ type: "string", description: d + ": BDAG, a symbol with a Reef pool (e.g. REEF, NOCAP), or a 0x token address" });
const RO = { readOnlyHint: true, openWorldHint: true };
export const TOOLS = [
  { name: "reef_quote", description: "Live swap quote on Reef DEX (BlockDAG chain 1404): amount out, minimum at 0.5% slippage, price impact and the route (direct or through WBDAG), plus a link that opens Reef with the trade filled in. Nothing is traded.",
    inputSchema: { type: "object", properties: { from: tokenProp("Token you pay"), to: tokenProp("Token you get"), amount: { type: "string", description: "Amount of `from`, as a decimal, e.g. 1000" } }, required: ["from", "to", "amount"] }, annotations: RO, run: reefQuote },
  { name: "reef_top_pools", description: "What's on Reef right now: BDAG pools ranked by liquidity, 24h volume or 24h price change, with price, LP lock % and a swap link.",
    inputSchema: { type: "object", properties: { sort: { type: "string", enum: ["liquidity", "volume", "change"], description: "Rank by (default liquidity)" }, limit: { type: "integer", minimum: 1, maximum: 50, description: "How many (default 10)" } } }, annotations: RO, run: topPools },
  { name: "reef_pool_depth", description: "How deep a token's BDAG pool on Reef is: reserves, price, and how big a trade moves the price by 1%, 2%, 5% and 10% in each direction.",
    inputSchema: { type: "object", properties: { token: tokenProp("The pool's token") }, required: ["token"] }, annotations: RO, run: poolDepth },
  { name: "reef_positions", description: "Everything a wallet holds across Reef, Nodal's chain and Handshake in one call: BDAG and token balances, Reef liquidity positions (share and underlying amounts), open Handshake offers (made by it or waiting for it), and Reef Lock locks. complete is false and could_not_read lists anything that failed to load.",
    inputSchema: { type: "object", properties: { address: { type: "string", description: "Wallet address on chain 1404, 0x…" } }, required: ["address"] }, annotations: RO, run: positions },
  { name: "reef_token_safety", description: "Pre-trade safety checks on a chain-1404 token (the same ones Reef and Nodal run before swapping): verified code or made by The Kitchen, admin powers (mint, pause, blocklist, fees, roles, upgradeable proxy), transfer tax, and how much of its Reef LP is locked or burned. summary is bad, caution, incomplete (a check couldn't run: treat as not checked) or ok.",
    inputSchema: { type: "object", properties: { token: tokenProp("Token to check") }, required: ["token"] }, annotations: RO, run: tokenSafety },
  { name: "nodal_route", description: "Best route for a swap across every exchange Nodal aggregates on chain 1404 (Reef and others), ranked by what you'd receive after Nodal's fee, with a link that opens Nodal filled in.",
    inputSchema: { type: "object", properties: { from: tokenProp("Token you pay"), to: tokenProp("Token you get"), amount: { type: "string", description: "Amount of `from`, decimal" } }, required: ["from", "to", "amount"] }, annotations: RO, run: nodalRoute },
  { name: "handshake_offers", description: "Handshake OTC offers on chain 1404 (v4.1: fixed-price, peer-to-peer, both sides settle in one transaction, funds never held). List open offers (optionally for one token) or get one offer by id, with a fill link.",
    inputSchema: { type: "object", properties: { id: { type: "integer", description: "One offer by number (optional)" }, token: tokenProp("Only offers for this token (optional)"), limit: { type: "integer", minimum: 1, maximum: 50 }, include_closed: { type: "boolean", description: "Also show filled, cancelled and expired offers" } } }, annotations: RO, run: handshakeOffers },
  { name: "chain_status", description: "Is BlockDAG chain 1404 (community side) healthy right now? Latest block and how long ago it was made, which public nodes answer and how far behind each is, and the gas price. Check this before acting if anything looks stuck.",
    inputSchema: { type: "object", properties: {} }, annotations: RO, run: chainStatus },
  { name: "reef_prepare", description: "Prepare an action as a link that opens Reef, Nodal or Handshake with everything filled in, plus the steps and a rough gas cost. Actions: swap (Reef), nodal_swap, add_liquidity, remove_liquidity, fill_offer (Handshake), create_offer (Handshake), limit_order (buy or sell a token at your own price in BDAG, posted as a Handshake offer that another trader fills), lock (Reef Lock). Never signs or sends: the person confirms in their own wallet.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["swap", "nodal_swap", "add_liquidity", "remove_liquidity", "fill_offer", "create_offer", "limit_order", "lock"] }, from: tokenProp("swap: token you pay"), to: tokenProp("swap: token you get"), amount: { type: "string", description: "swap: amount of `from`. limit_order: how much of `token` to buy or sell" }, side: { type: "string", enum: ["buy", "sell"], description: "limit_order: buy or sell `token`" }, price: { type: "string", description: "limit_order: your price, in BDAG for one token, e.g. 195.5" }, token: tokenProp("limit_order, add/remove liquidity or lock: the token (or LP address for lock)"), offer_id: { type: "integer", description: "fill_offer: Handshake offer number" } }, required: ["action"] },
    annotations: { readOnlyHint: true, openWorldHint: false }, run: prepare },
];
