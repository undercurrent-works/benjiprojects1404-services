// Where a token's real code is, and whether that code can be replaced. Used by chord_token_check and pro_token_report.
//
// The standard slots (EIP-1967) aren't enough on Arc: Circle's EURC and cirBTC are proxies that keep their implementation
// in OpenZeppelin's older slot, and WETH asks a factory where its code is. So this checks, in order: minimal clones, every
// known slot, and then any contract that forwards its calls instead of having its own transfer().
export const SLOTS = {
  eip1967: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  openzeppelin_old: "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3", // keccak256("org.zeppelinos.proxy.implementation")
  eip1822: "0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7", // keccak256("PROXIABLE")
};
const IMPLEMENTATION = "0x5c60da1b";
const adr = w => typeof w === "string" && /^0x[0-9a-fA-F]{64,}$/.test(w) && BigInt(w.slice(0, 66)) > 0n && BigInt("0x" + w.slice(2, 26)) === 0n ? "0x" + w.slice(26, 66).toLowerCase() : null;

// The function selectors a contract's code compares against.
export function scan(code) {
  const sels = new Set(), h = (code || "0x").slice(2);
  for (let i = 0; i < h.length;) {
    const op = parseInt(h.substr(i, 2), 16); i += 2;
    if (op >= 0x60 && op <= 0x7f) { if (op === 0x63) sels.add(h.substr(i, 8)); else if (op === 0x62) sels.add("00" + h.substr(i, 6)); i += (op - 0x5f) * 2; }
  }
  return { sels };
}

// What a contract's own code says about the code it runs. null: it has its own transfer(), or never hands its calls to
// other code. Otherwise it's a proxy: { to } when the address is written into its code and nothing is looked up, so it can
// never change (every shape of minimal clone too), or {} when it has to look the address up somewhere.
export function proxyOf(code) {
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

// read(method, params) is one JSON-RPC call that throws when no node answers.
// Returns null when there is no contract, or { code, logic, kind, implementation, upgradeable }:
//   upgradeable  true, false, or null when it is a proxy whose real code can't be found
//   logic        the code that decides what the token does (its own, or the one it points at)
export async function findCode(read, a) {
  const code = await read("eth_getCode", [a, "latest"]);
  if (!code || code === "0x") return null;
  const at = x => read("eth_getCode", [x, "latest"]);
  const own = proxyOf(code);
  if (own && own.to) return { code, logic: await at(own.to), kind: "clone", implementation: own.to, upgradeable: false };
  const names = Object.keys(SLOTS), words = await Promise.all(names.map(n => read("eth_getStorageAt", [a, SLOTS[n], "latest"])));
  const slot = Object.fromEntries(names.map((n, i) => [n, adr(words[i])]));
  const direct = ["eip1967", "openzeppelin_old", "eip1822"].find(n => slot[n]);
  if (direct) return { code, logic: await at(slot[direct]), kind: direct, implementation: slot[direct], upgradeable: true };
  const ask = async to => { try { return adr(await read("eth_call", [{ to, data: IMPLEMENTATION }, "latest"])); } catch { return null; } };
  if (slot.beacon) { const t = await ask(slot.beacon); return { code, logic: t ? await at(t) : code, kind: "beacon", implementation: t, upgradeable: true }; }
  if (own) {
    const t = await ask(a), logic = t ? await at(t) : null;
    if (!logic || logic === "0x") return { code, logic: code, kind: "unknown", implementation: null, upgradeable: null };
    return { code, logic, kind: "custom", implementation: t, upgradeable: true };
  }
  return { code, logic: code, kind: null, implementation: null, upgradeable: false };
}
