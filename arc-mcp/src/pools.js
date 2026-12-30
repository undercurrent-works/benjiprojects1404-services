// Which of a token's biggest holders are liquidity pools. Used by pro_token_report.
//
// A contract's name proves nothing: anyone can call theirs "Pool", and Uniswap v4's PoolManager isn't one pool. So a holder
// only counts as a pool when an exchange's own factory answers that it made it, for a pair with this token in it.
export const V4_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
export const V4_NOTE = "Uniswap v4's PoolManager. One contract holds the tokens of every v4 pool, so this balance isn't one pool.";
// The factories on Arc, each checked on the chain: their code is verified on the explorer and they confirm their own pools.
export const FACTORIES = {
  "0x89e5db8b5aa49aa85ac63f691524311aeb649eba": { get: "0xe6a43905" }, // Uniswap v2, getPair(a,b)
  "0xf0db7b58379503491d857db50ac9ece64c653918": { get: "0x1698ee82", by: "0xddca3f43" }, // Uniswap v3, getPool(a,b,fee)
  "0x7f83235643181e440433400a027618cd50879751": { get: "0x28af8d0b", by: "0xd0c93a7c" }, // CLFactory, getPool(a,b,tickSpacing)
  "0xc481038c013fe96f38ce7a2dc417b2b1b78b16a4": { get: "0x28af8d0b", by: "0xd0c93a7c" },
  "0xb89df768af2cfe637ceb352c587fe8edaf491d03": { get: "0x28af8d0b", by: "0xd0c93a7c" },
};
const FACTORY = "0xc45a0155", TOKEN0 = "0x0dfe1681", TOKEN1 = "0xd21220a7";
const adr = w => typeof w === "string" && /^0x0{24}[0-9a-fA-F]{40}/.test(w) ? "0x" + w.slice(26, 66).toLowerCase() : null;
const pad = a => a.slice(2).toLowerCase().padStart(64, "0");

// read(calls) answers a list of eth_calls ({ to, data }) in order: the result, false when the contract has no such answer,
// or null when no node answered.
// Returns { [address]: true | false | "v4" | null }; null means it couldn't be checked just now.
export async function findPools(read, token, contracts) {
  const t = token.toLowerCase(), out = {}, ask = [];
  for (const c of contracts.map(x => x.toLowerCase())) { if (c === V4_MANAGER) out[c] = "v4"; else ask.push(c); }
  if (!ask.length) return out;
  // First only "who made you?", so contracts that aren't pools cost one question each.
  const made = await read(ask.map(to => ({ to, data: FACTORY })));
  const maybe = [];
  ask.forEach((c, i) => { const f = adr(made[i]); if (FACTORIES[f]) maybe.push({ c, f, F: FACTORIES[f] }); else out[c] = made[i] === null ? null : false; });
  if (!maybe.length) return out;
  const facts = await read(maybe.flatMap(({ c, F }) => [TOKEN0, TOKEN1, ...(F.by ? [F.by] : [])].map(data => ({ to: c, data }))));
  const confirm = [];
  let at = 0;
  for (const { c, f, F } of maybe) {
    const t0 = facts[at++], t1 = facts[at++], by = F.by ? facts[at++] : "0x", a = adr(t0), b = adr(t1);
    if ([t0, t1, by].includes(null)) out[c] = null;
    else if (!a || !b || by === false || (a !== t && b !== t)) out[c] = false;
    else confirm.push({ c, call: { to: f, data: F.get + pad(a) + pad(b) + by.slice(2, 66) } });
  }
  if (confirm.length) (await read(confirm.map(x => x.call))).forEach((r, i) => { out[confirm[i].c] = r === null ? null : adr(r) === confirm[i].c; });
  return out;
}
